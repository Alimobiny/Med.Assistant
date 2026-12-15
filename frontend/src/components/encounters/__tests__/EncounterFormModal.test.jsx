import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EncounterFormModal from '../EncounterFormModal.jsx';

// OD-S11-02 (UI slice): the patient of a saved visit never changes — in edit
// mode the form shows the bound patient as a disabled read-only input (no
// active <select>) and the PUT payload omits patientId entirely. Create keeps
// the conscious picker (or the fixed patient's read-only display) and still
// sends patientId. The API layer is mocked; the 400-on-changed-patientId side
// of the contract lives in the backend encounter-identity tests.

const { encountersApi, patientsApi, staffApi, patientResource, toast } = vi.hoisted(() => ({
  encountersApi: { create: vi.fn(), update: vi.fn() },
  patientsApi: { list: vi.fn(() => Promise.resolve([{ id: 7, name: 'بیمار آزمایشی', code: '1207' }])) },
  staffApi: { doctors: vi.fn(() => Promise.resolve([])) },
  // The patient roster now flows through the shared query cache (RULES.md #6);
  // the resource module is mocked so its module-level cache never leaks
  // between tests. useResource itself runs real against this stub.
  patientResource: {
    read: vi.fn(() => Promise.resolve([{ id: 7, name: 'بیمار آزمایشی', code: '1207' }])),
    invalidate: vi.fn(),
    prefetch: vi.fn(),
  },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({
  encountersApi,
  patientsApi,
  staffApi,
  medicalHistoryApi: { get: vi.fn(() => Promise.resolve({ data: null })) },
}));

vi.mock('../../../api/patientResource.js', () => ({ patientResource }));

vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

// The full detail shape GET /api/encounters/:id returns (serializeFull).
const ENCOUNTER = {
  id: 3,
  patientId: 7,
  patientName: 'بیمار آزمایشی',
  patientCode: '1207',
  appointmentId: null,
  date: '2026-10-15',
  time: '11:30',
  chiefComplaint: 'درد و حساسیت دندان',
  status: 'draft',
  clinicalNote: '',
  examFindings: '',
  assessment: '',
  plan: '',
  followUp: '',
  doctorId: null,
};

const renderModal = (props = {}) =>
  render(
    <MemoryRouter>
      <EncounterFormModal onClose={vi.fn()} onSaved={vi.fn()} {...props} />
    </MemoryRouter>
  );

// The active patient picker is the one <select> whose options carry patient
// rows (the time/doctor/status/date selects never do).
const patientCombos = () =>
  screen
    .getAllByRole('combobox')
    .filter((el) => [...el.options].some((o) => o.textContent === 'بیمار آزمایشی — 1207'));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('EncounterFormModal — patient identity (OD-S11-02)', () => {
  it('edit mode: bound patient shown disabled read-only, no picker, PUT payload omits patientId', async () => {
    encountersApi.update.mockResolvedValue(ENCOUNTER);
    renderModal({ encounter: ENCOUNTER });

    const input = screen.getByDisplayValue('بیمار آزمایشی — 1207');
    expect(input.disabled).toBe(true);
    expect(patientCombos().length).toBe(0);
    // No picker → the shared patient resource is not even read for a saved visit.
    expect(patientResource.read).not.toHaveBeenCalled();

    fireEvent.change(screen.getByDisplayValue('درد و حساسیت دندان'), { target: { value: 'درد کاهش یافته است' } });
    fireEvent.click(screen.getByText('ذخیره'));

    await waitFor(() => expect(encountersApi.update).toHaveBeenCalledTimes(1));
    expect(encountersApi.update.mock.calls[0][0]).toBe(3);
    const payload = encountersApi.update.mock.calls[0][1];
    expect(Object.prototype.hasOwnProperty.call(payload, 'patientId')).toBe(false);
    expect(payload.chiefComplaint).toBe('درد کاهش یافته است');
    expect(encountersApi.create).not.toHaveBeenCalled();
  });

  it('create mode without a fixed patient: active picker rendered and payload carries the chosen patientId', async () => {
    encountersApi.create.mockResolvedValue({ ...ENCOUNTER, id: 99 });
    renderModal();

    await waitFor(() => expect(patientResource.read).toHaveBeenCalledTimes(1));
    let picker;
    await waitFor(() => {
      expect(patientCombos().length).toBe(1);
      picker = patientCombos()[0];
    });
    expect(screen.queryByDisplayValue('بیمار آزمایشی — 1207')).toBe(null);

    fireEvent.change(picker, { target: { value: '7' } });
    fireEvent.change(screen.getByPlaceholderText(/سردرد و تب از دو روز پیش/), { target: { value: 'درد شدید هنگام جویدن' } });
    fireEvent.click(screen.getByText('ثبت ویزیت'));

    await waitFor(() => expect(encountersApi.create).toHaveBeenCalledTimes(1));
    expect(encountersApi.create.mock.calls[0][0]).toEqual(
      expect.objectContaining({ patientId: '7', chiefComplaint: 'درد شدید هنگام جویدن', status: 'draft' })
    );
    expect(encountersApi.update).not.toHaveBeenCalled();
  });

  it('create mode with a fixed patient: disabled read-only display and payload still carries the fixed patientId', async () => {
    encountersApi.create.mockResolvedValue({ ...ENCOUNTER, id: 99 });
    renderModal({ fixedPatient: { id: 7, name: 'بیمار ویزیت آزمونی', code: '1207' } });

    const input = screen.getByDisplayValue('بیمار ویزیت آزمونی — 1207');
    expect(input.disabled).toBe(true);
    expect(
      screen.getAllByRole('combobox').every((el) => ![...el.options].some((o) => o.textContent === '— انتخاب بیمار —'))
    ).toBe(true);
    expect(patientResource.read).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText(/سردرد و تب از دو روز پیش/), { target: { value: 'شکایت ساختگی' } });
    fireEvent.click(screen.getByText('ثبت ویزیت'));

    await waitFor(() => expect(encountersApi.create).toHaveBeenCalledTimes(1));
    expect(encountersApi.create.mock.calls[0][0]).toEqual(
      expect.objectContaining({ patientId: '7', chiefComplaint: 'شکایت ساختگی' })
    );
  });

  it('edit mode opened from the patient record (encounter + fixedPatient): read-only display, PUT omits patientId', async () => {
    encountersApi.update.mockResolvedValue(ENCOUNTER);
    renderModal({
      encounter: ENCOUNTER,
      fixedPatient: { id: 7, name: 'بیمار ویزیت آزمونی', code: '1207' },
    });

    expect(screen.getByDisplayValue('بیمار ویزیت آزمونی — 1207').disabled).toBe(true);
    expect(patientCombos().length).toBe(0);

    fireEvent.click(screen.getByText('ذخیره'));
    await waitFor(() => expect(encountersApi.update).toHaveBeenCalledTimes(1));
    const payload = encountersApi.update.mock.calls[0][1];
    expect(Object.prototype.hasOwnProperty.call(payload, 'patientId')).toBe(false);
  });
});

// P1-4: the vitals strip is a labeled mini-grid — tiny name + unit per field,
// placeholder reduced to an example value. P1-5: submit problems render under
// their own field and the first one scrolls into view.
describe('EncounterFormModal — vitals grid & field-level submit errors', () => {
  const FIXED = { id: 7, name: 'بیمار ویزیت آزمونی', code: '1207' };

  it('labels every vitals field with name + unit; placeholders are example values', () => {
    renderModal({ fixedPatient: FIXED });

    // Each field keeps its aria-label and gains a visible name + unit cell.
    for (const [aria, mini, unit] of [
      ['فشار خون سیستولیک', 'سیستول', 'mmHg'],
      ['فشار خون دیاستولیک', 'دیاستول', 'mmHg'],
      ['نبض', 'نبض', 'bpm'],
      ['تنفس', 'تنفس', 'در دقیقه'],
      ['دما (درجهٔ سلسیوس)', 'دما', '°C'],
      ['اشباع اکسیژن (درصد)', 'SpO2', '٪'],
      ['شدت درد (۰ تا ۱۰)', 'درد', '۰-۱۰'],
    ]) {
      const input = screen.getByLabelText(aria);
      expect(input).toBeTruthy();
      const cell = input.closest('label');
      expect(cell.textContent).toContain(mini);
      expect(cell.textContent).toContain(unit);
    }
    // The placeholder is now only an example…
    expect(screen.getByLabelText('فشار خون سیستولیک').placeholder).toBe('120');
    expect(screen.getByLabelText('نبض').placeholder).toBe('72');
  });

  it('parses Persian/Latin digits from the labeled grid exactly as before', async () => {
    encountersApi.create.mockResolvedValue({ ...ENCOUNTER, id: 99 });
    renderModal({ fixedPatient: FIXED });

    fireEvent.change(screen.getByLabelText('فشار خون سیستولیک'), { target: { value: '۱۵۰' } });
    fireEvent.change(screen.getByLabelText('فشار خون دیاستولیک'), { target: { value: '95' } });
    fireEvent.change(screen.getByLabelText('نبض'), { target: { value: '۸۸' } });
    fireEvent.change(screen.getByLabelText('دما (درجهٔ سلسیوس)'), { target: { value: '37.5' } });
    fireEvent.change(screen.getByPlaceholderText(/سردرد و تب از دو روز پیش/), { target: { value: 'شکایت ساختگی' } });
    fireEvent.click(screen.getByText('ثبت ویزیت'));

    await waitFor(() => expect(encountersApi.create).toHaveBeenCalledTimes(1));
    expect(encountersApi.create.mock.calls[0][0].vitals).toEqual({ bpSys: 150, bpDia: 95, hr: 88, temp: 37.5 });
  });

  it('empty complaint on submit → error under that field, first error scrolled into view, no request', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderModal({ fixedPatient: FIXED });

    fireEvent.click(screen.getByText('ثبت ویزیت'));

    const err = await screen.findByText('شکایت اصلی را بنویسید.');
    // The message sits INSIDE the complaint field's wrapper — not under patient.
    const field = err.closest('.dc-field');
    expect(field.querySelector('input').getAttribute('placeholder')).toBe('مثلاً: سردرد و تب از دو روز پیش');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(encountersApi.create).not.toHaveBeenCalled();

    // Typing in the field clears its error.
    fireEvent.change(screen.getByPlaceholderText(/سردرد و تب از دو روز پیش/), { target: { value: 'شکایت جدید' } });
    expect(screen.queryByText('شکایت اصلی را بنویسید.')).toBeNull();
  });
});
