import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import EncounterFormModal from '../EncounterFormModal.jsx';
import { resetPhrasesCache } from '../../common/PhrasePicker.jsx';

// «عبارات پرکاربرد» در فرم ویزیت: ONE picker in the header targets the
// LAST-FOCUSED of the clinical text fields, defaulting to ارزیابی (assessment)
// when nothing has been focused yet. Insertion must land in the React state
// (the submit payload), not just the DOM.

const PHRASE = { id: 1, title: 'کنترل بعد از عصب‌کشی', body: 'کنترل بعد از یک هفته' };

const { encountersApi, patientsApi, staffApi, phrasesApi, patientResource, toast } = vi.hoisted(() => ({
  encountersApi: { create: vi.fn(), update: vi.fn() },
  patientsApi: { list: vi.fn(() => Promise.resolve([])) },
  staffApi: { doctors: vi.fn(() => Promise.resolve([])) },
  phrasesApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  patientResource: { read: vi.fn(() => Promise.resolve([])), invalidate: vi.fn(), prefetch: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({
  encountersApi,
  patientsApi,
  staffApi,
  phrasesApi,
  medicalHistoryApi: { get: vi.fn(() => Promise.resolve({ data: null })) },
}));
vi.mock('../../../api/patientResource.js', () => ({ patientResource }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const renderModal = (props = {}) =>
  render(<EncounterFormModal onClose={vi.fn()} onSaved={vi.fn()} {...props} />);

async function pickPhrase() {
  fireEvent.click(screen.getByText('⚡ عبارت'));
  fireEvent.click(await screen.findByText(PHRASE.title));
}

beforeEach(() => {
  resetPhrasesCache();
  phrasesApi.list.mockReset();
  phrasesApi.list.mockResolvedValue([PHRASE]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('EncounterFormModal — quick phrases target the last-focused field', () => {
  it('renders the single header picker with the targeting hint', () => {
    renderModal();
    expect(screen.getByText('⚡ عبارت')).toBeTruthy();
    expect(screen.getByText(/متن عبارت در فیلد آخرین تمرکز درج می‌شود/)).toBeTruthy();
    // One picker for the whole form, not one per textarea.
    expect(screen.getAllByText('⚡ عبارت').length).toBe(1);
  });

  it('with nothing focused yet, a pick lands in the default target: ارزیابی', async () => {
    encountersApi.create.mockResolvedValue({ id: 99 });
    // A fixed patient keeps the submit gate (بیمار را انتخاب کنید) satisfied.
    renderModal({ fixedPatient: { id: 7, name: 'بیمار ویزیت آزمونی', code: '1207' } });

    await pickPhrase();

    const assessment = screen.getByPlaceholderText('برداشت بالینی از یافته‌ها');
    expect(assessment.value).toBe(PHRASE.body);
    // The other text fields stay untouched.
    expect(screen.getByPlaceholderText('اقدام انجام‌شده یا برنامهٔ درمان').value).toBe('');
    expect(screen.getByPlaceholderText('یافته‌های معاینهٔ فعلی…').value).toBe('');

    // And the inserted text reaches the form state: it rides the save payload.
    fireEvent.change(screen.getByPlaceholderText(/سردرد و تب از دو روز پیش/), { target: { value: 'درد دندان' } });
    fireEvent.click(screen.getByText('ثبت ویزیت'));
    await vi.waitFor(() => expect(encountersApi.create).toHaveBeenCalledTimes(1));
    expect(encountersApi.create.mock.calls[0][0].assessment).toBe(PHRASE.body);
  });

  it('tracks the last-focused field: focusing برنامه then picking writes there, not ارزیابی', async () => {
    renderModal();

    const plan = screen.getByPlaceholderText('اقدام انجام‌شده یا برنامهٔ درمان');
    fireEvent.focus(plan);
    // Focus a second field afterwards — the LAST one must win.
    const exam = screen.getByPlaceholderText('یافته‌های معاینهٔ فعلی…');
    fireEvent.focus(exam);

    await pickPhrase();

    expect(exam.value).toBe(PHRASE.body);
    expect(plan.value).toBe('');
    expect(screen.getByPlaceholderText('برداشت بالینی از یافته‌ها').value).toBe('');
  });

  it('an <input> clinical field (شکایت اصلی) is tracked and inserted into too', async () => {
    renderModal();

    const complaint = screen.getByPlaceholderText(/سردرد و تب از دو روز پیش/);
    fireEvent.focus(complaint);

    await pickPhrase();

    expect(complaint.value).toBe(PHRASE.body);
    expect(screen.getByPlaceholderText('برداشت بالینی از یافته‌ها').value).toBe('');
  });
});
