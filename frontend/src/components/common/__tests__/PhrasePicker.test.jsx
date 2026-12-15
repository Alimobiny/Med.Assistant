import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { useRef, useState } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import PhrasePicker, { resetPhrasesCache } from '../PhrasePicker.jsx';

// «عبارات پرکاربرد» — the personal quick-phrase picker. Only the API layer is
// mocked; the module's own shared resource (createResource/useResource) runs
// real, its cache reset between tests like the assistant status hook. The
// insert-at-cursor contract is asserted against a genuinely React-controlled
// textarea (the native-setter + bubbling input technique must move the form's
// state, not just the DOM value).

const PHRASES = [
  { id: 1, title: 'کنترل بعد از عصب‌کشی', body: 'کنترل بعد از یک هفته' },
  { id: 2, title: 'توضیح جرم‌گیری', body: 'جرم‌گیری با ساینده و پالیش انجام شد.' },
];

const { phrasesApi, toast } = vi.hoisted(() => ({
  phrasesApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ phrasesApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

// A genuinely controlled textarea host: React state is the source of truth and
// mirrored into the DOM so the test can see whether insertion moved it.
function Harness({ onInsert, initial = 'اب' }) {
  const [value, setValue] = useState(initial);
  const taRef = useRef(null);
  return (
    <div>
      <span data-testid="mirror">{value}</span>
      <textarea ref={taRef} value={value} onChange={(e) => setValue(e.target.value)} aria-label="فیلد هدف" />
      <PhrasePicker getTextarea={() => taRef.current} onInsert={onInsert} />
    </div>
  );
}

const openPicker = async () => {
  fireEvent.click(screen.getByText('⚡ عبارت'));
  await screen.findByRole('menu');
};

beforeEach(() => {
  resetPhrasesCache();
  phrasesApi.list.mockReset();
  phrasesApi.list.mockResolvedValue(PHRASES);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('PhrasePicker — popover', () => {
  it('opens on the trigger and lists the shared resource phrases', async () => {
    render(<Harness />);
    await openPicker();
    expect(screen.getByText('کنترل بعد از عصب‌کشی')).toBeTruthy();
    expect(screen.getByText('توضیح جرم‌گیری')).toBeTruthy();
    expect(phrasesApi.list).toHaveBeenCalledTimes(1);
  });

  it('does not read the resource until the popover is opened', () => {
    render(<Harness />);
    expect(phrasesApi.list).not.toHaveBeenCalled();
  });

  it('filters the list by title as you type', async () => {
    render(<Harness />);
    await openPicker();
    fireEvent.change(screen.getByPlaceholderText('جستجوی عبارت…'), { target: { value: 'جرم' } });
    expect(screen.getByText('توضیح جرم‌گیری')).toBeTruthy();
    expect(screen.queryByText('کنترل بعد از عصب‌کشی')).toBe(null);
    // Something still matches → the no-match hint must not show.
    expect(screen.queryByText('عبارتی با این عنوان پیدا نشد.')).toBe(null);

    fireEvent.change(screen.getByPlaceholderText('جستجوی عبارت…'), { target: { value: 'چیزی‌که‌نیست' } });
    expect(screen.getByText('عبارتی با این عنوان پیدا نشد.')).toBeTruthy();
  });

  it('closes on Escape and on an outside mousedown, but not on an inside click', async () => {
    render(<Harness />);
    await openPicker();
    // A click inside the popover is not an outside click — it stays open.
    fireEvent.click(screen.getByPlaceholderText('جستجوی عبارت…'));
    expect(screen.getByRole('menu')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBe(null);

    await openPicker();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBe(null);
  });
});

describe('PhrasePicker — insert at cursor', () => {
  it('splices the phrase body at the caret of the React-controlled target and moves the caret after it', async () => {
    const onInsert = vi.fn();
    render(<Harness onInsert={onInsert} />);

    const ta = screen.getByLabelText('فیلد هدف');
    // Caret between the two characters: 'ا|ب'.
    ta.setSelectionRange(1, 1);

    await openPicker();
    fireEvent.click(screen.getByText('توضیح جرم‌گیری'));

    expect(ta.value).toBe(`ا${PHRASES[1].body}ب`);
    expect(ta.selectionStart).toBe(1 + PHRASES[1].body.length);
    expect(ta.selectionEnd).toBe(1 + PHRASES[1].body.length);
    // The native input event reached React: the controlled state mirrors it.
    expect(screen.getByTestId('mirror').textContent).toBe(`ا${PHRASES[1].body}ب`);
    expect(onInsert).toHaveBeenCalledWith(PHRASES[1].body);
    // A pick closes the popover.
    expect(screen.queryByRole('menu')).toBe(null);
  });

  it('replaces an active selection instead of just inserting', async () => {
    render(<Harness initial="ابج" />);
    const ta = screen.getByLabelText('فیلد هدف');
    ta.setSelectionRange(0, 1); // select the first character
    await openPicker();
    fireEvent.click(screen.getByText('کنترل بعد از عصب‌کشی'));
    expect(ta.value).toBe(`${PHRASES[0].body}بج`);
  });
});

describe('PhrasePicker — مدیریت عبارت‌ها', () => {
  const openManager = async () => {
    await openPicker();
    fireEvent.click(screen.getByText('مدیریت عبارت‌ها'));
    await screen.findByText('عبارت جدید');
  };

  it('creates a phrase through the manager and refreshes the shared list', async () => {
    render(<Harness />);
    await openManager();

    fireEvent.click(screen.getByText('عبارت جدید'));
    // M17: the example is a general-medicine one («کنترل فشار خون»); the old
    // root-canal wording belonged to the dental era.
    fireEvent.change(await screen.findByPlaceholderText(/کنترل فشار خون/), { target: { value: 'عبارت تازه' } });
    fireEvent.change(screen.getByPlaceholderText(/در محل مکان‌نما درج می‌شود/), { target: { value: 'متن تازه' } });
    fireEvent.click(screen.getByText('ذخیره'));

    await waitFor(() => expect(phrasesApi.create).toHaveBeenCalledWith({ title: 'عبارت تازه', body: 'متن تازه' }));
    // Save → back to the list view, and the shared cache was invalidated and
    // re-read (a fresh phrasesApi.list, not the cached copy).
    await screen.findByText('عبارت جدید');
    await waitFor(() => expect(phrasesApi.list.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('edits an existing phrase with the full title+body payload', async () => {
    render(<Harness />);
    await openManager();

    fireEvent.click(screen.getAllByText('ویرایش')[0]);
    const title = await screen.findByDisplayValue(PHRASES[0].title);
    fireEvent.change(title, { target: { value: 'عنوان ویرایش‌شده' } });
    fireEvent.click(screen.getByText('ذخیره'));

    await waitFor(() =>
      expect(phrasesApi.update).toHaveBeenCalledWith(1, { title: 'عنوان ویرایش‌شده', body: PHRASES[0].body })
    );
  });

  it('deletes only after confirmation and leaves rows alone when refused', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<Harness />);
    await openManager();

    fireEvent.click(screen.getAllByText('حذف')[0]);
    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(phrasesApi.remove).not.toHaveBeenCalled();

    confirmSpy.mockReturnValue(true);
    fireEvent.click(screen.getAllByText('حذف')[0]);
    await waitFor(() => expect(phrasesApi.remove).toHaveBeenCalledWith(1));
  });
});
