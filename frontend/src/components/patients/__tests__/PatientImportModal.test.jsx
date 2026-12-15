import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import * as XLSX from 'xlsx';
import PatientImportModal from '../PatientImportModal.jsx';
import PatientsScreen from '../PatientsScreen.jsx';

// «ورود بیماران از فایل»: the modal drives POST /api/patients/import twice
// over the SAME File — mode=preview on pick (renders the per-row verdicts,
// writes nothing), mode=commit from the «ثبت N بیمار سالم» button (disabled
// when nothing is valid). The API layer is mocked; the shapes below are the
// server's (backend/test/patients-import.test.js pins the real ones). For an
// .xlsx/.xls pick the in-browser conversion (utils/xlsxToCsv.js + SheetJS)
// runs FOR REAL — only the upload is mocked.

const { patientImportApi, patientsApi, patientResource, toast, auth } = vi.hoisted(() => ({
  patientImportApi: { importCsv: vi.fn() },
  patientsApi: { list: vi.fn() },
  patientResource: { invalidate: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  auth: { can: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ patientImportApi, patientsApi }));
vi.mock('../../../api/patientResource.js', () => ({ patientResource }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/AuthContext.jsx', () => ({ useAuth: () => auth }));
// The header is the subject of the screen test — the detail pane (and every
// tab's API surface behind it) stays out of it.
vi.mock('../PatientDetail.jsx', () => ({ default: () => null }));

const WARN_UNKNOWN = 'ستون «رنگ مو» شناخته نشد و مقدار آن نادیده گرفته شد.';
const ERR_NID = 'کد ملی باید ۱۰ رقم باشد.';
const ERR_BIRTH = 'تاریخ تولد معتبر نیست؛ تاریخ شمسی مانند 1368-05-12 بنویسید.';
const ERR_DUP = 'کد ملی قبلاً برای بیمار «رضا رضایی» (پرونده 1001) ثبت شده است.';

const PREVIEW = {
  summary: { total: 3, valid: 1, invalid: 1, duplicates: 1 },
  ignoredColumns: ['رنگ مو'],
  rows: [
    { n: 2, name: 'بیمار سالم', status: 'valid', ok: true, duplicate: false, errors: [], warnings: [WARN_UNKNOWN] },
    { n: 3, name: 'بیمار نامعتبر', status: 'invalid', ok: false, duplicate: false, errors: [ERR_NID, ERR_BIRTH], warnings: [] },
    { n: 4, name: 'بیمار تکراری', status: 'duplicate', ok: false, duplicate: true, errors: [ERR_DUP], warnings: [] },
  ],
};

const COMMIT = {
  created: 1,
  skippedInvalid: 1,
  skippedDuplicate: 1,
  errors: [
    { n: 3, name: 'بیمار نامعتبر', status: 'invalid', ok: false, duplicate: false, errors: [ERR_NID, ERR_BIRTH] },
    { n: 4, name: 'بیمار تکراری', status: 'duplicate', ok: false, duplicate: true, errors: [ERR_DUP] },
  ],
};

const NONE_VALID = {
  summary: { total: 1, valid: 0, invalid: 1, duplicates: 0 },
  ignoredColumns: [],
  rows: [{ n: 2, name: '', status: 'invalid', ok: false, duplicate: false, errors: ['نام بیمار الزامی است.'], warnings: [] }],
};

const csvFile = (name = 'patients.csv') => new File(['نام,کد ملی\nبیمار سالم,0012345678\n'], name, { type: 'text/csv' });

// A real Excel workbook built in-memory with SheetJS. The header uses the
// server's own FIELD_ALIASES strings; the date cell is an integer day serial
// (32722 = 1989-08-02 → Jalali 1368/05/11) — how Excel itself stores dates —
// and the name carries an ASCII comma + quotes to prove RFC 4180 escaping.
const excelFile = (name = 'patients.xlsx', bookType = 'xlsx') => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['نام', 'کد ملی', 'تاریخ تولد'],
    ['بیمار, «سالم»', '0012345678', ''],
  ]);
  ws['C2'] = { t: 'n', v: 32722, z: 'yyyy-mm-dd' };
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const bytes = XLSX.write(wb, { type: 'array', bookType });
  return new File([bytes], name, { type: 'application/vnd.ms-excel' });
};

// jsdom's Blob has neither .text() nor .arrayBuffer() — FileReader it is.
const readAsText = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });

const pick = (file) => fireEvent.change(screen.getByTestId('patient-import-input'), { target: { files: [file] } });
const commitButton = (n) => screen.getByText(`ثبت ${n} بیمار سالم`).closest('button');

const renderModal = () => {
  const spies = { onClose: vi.fn(), onImported: vi.fn() };
  return { ...render(<PatientImportModal {...spies} />), ...spies };
};

beforeEach(() => {
  auth.can.mockImplementation(() => true);
  patientsApi.list.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PatientImportModal — CSV bulk import', () => {
  it('opens on the pick step with the CSV/Excel guidance and no commit action', () => {
    renderModal();
    expect(screen.getByText('ورود بیماران از فایل')).toBeTruthy();
    expect(screen.getByText('برای انتخاب کلیک کنید یا فایل CSV یا اکسل را اینجا رها کنید')).toBeTruthy();
    expect(screen.getByText('فایل CSV یا اکسل (xlsx، xlsm، xls) — حداکثر 2 مگابایت و 500 ردیف')).toBeTruthy();
    // Both formats are spelled out, and Excel is converted in the browser now —
    // no more «Save As» round-trip demanded from the user.
    expect(document.body.textContent).toContain('همین‌جا در مرورگر به CSV');
    expect(screen.getByTestId('patient-import-input').getAttribute('accept')).toBe('.csv,.xlsx,.xlsm,.xls,text/csv');
    expect(screen.queryByText(/^ثبت \d+ بیمار سالم$/)).toBeNull();
    expect(patientImportApi.importCsv).not.toHaveBeenCalled();
  });

  it('picking a file runs mode=preview and renders valid / invalid / duplicate rows', async () => {
    patientImportApi.importCsv.mockResolvedValueOnce(PREVIEW);
    renderModal();
    const file = csvFile();
    pick(file);

    const okRow = await screen.findByTestId('import-row-2');
    expect(patientImportApi.importCsv).toHaveBeenCalledTimes(1);
    expect(patientImportApi.importCsv).toHaveBeenCalledWith(file, 'preview');

    // Green row: «سالم» badge, the unknown-column warning as a warn chip.
    expect(okRow.className).toContain('is-ok');
    expect(within(okRow).getByText('سالم').className).toContain('dc-badge--success');
    expect(within(okRow).getByText(WARN_UNKNOWN).className).toContain('dc-import-chip--warn');

    // Red row with one error chip per validation error.
    const badRow = screen.getByTestId('import-row-3');
    expect(badRow.className).toContain('is-bad');
    expect(within(badRow).getByText('نامعتبر').className).toContain('dc-badge--danger');
    expect(within(badRow).getByText(ERR_NID).className).toContain('dc-import-chip--error');
    expect(within(badRow).getByText(ERR_BIRTH).className).toContain('dc-import-chip--error');

    // Duplicate: red row, «تکراری» badge, the collision reason as a chip.
    const dupRow = screen.getByTestId('import-row-4');
    expect(dupRow.className).toContain('is-bad');
    expect(within(dupRow).getByText('تکراری').className).toContain('dc-badge--warn');
    expect(within(dupRow).getByText(ERR_DUP).className).toContain('dc-import-chip--error');

    // Summary + ignored columns + the commit action sized to the valid rows.
    for (const s of ['کل ردیف‌ها: 3', 'سالم: 1', 'نامعتبر: 1', 'تکراری: 1']) expect(screen.getByText(s)).toBeTruthy();
    expect(screen.getByText('ستون‌های ناشناخته نادیده گرفته می‌شوند: رنگ مو')).toBeTruthy();
    expect(commitButton(1).disabled).toBe(false);
    expect(screen.getByText('patients.csv')).toBeTruthy();
  });

  it('the commit button sends mode=commit with the same file, then shows the result and toasts', async () => {
    patientImportApi.importCsv.mockResolvedValueOnce(PREVIEW).mockResolvedValueOnce(COMMIT);
    const { onImported, onClose } = renderModal();
    const file = csvFile();
    pick(file);
    await screen.findByTestId('import-row-2');

    fireEvent.click(commitButton(1));
    expect(await screen.findByText('1 بیمار ثبت شد.')).toBeTruthy();
    expect(patientImportApi.importCsv.mock.calls).toEqual([
      [file, 'preview'],
      [file, 'commit'],
    ]);
    expect(screen.getByText('1 ردیف نامعتبر و 1 ردیف تکراری ثبت نشد.')).toBeTruthy();
    expect(within(screen.getByTestId('import-skip-3')).getByText(ERR_NID)).toBeTruthy();
    expect(within(screen.getByTestId('import-skip-4')).getByText('تکراری')).toBeTruthy();

    expect(toast.showToast).toHaveBeenCalledWith('1 بیمار از فایل ثبت شد.', 'success');
    expect(patientResource.invalidate).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('بستن'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the commit button is disabled when no row is valid — nothing can be sent', async () => {
    patientImportApi.importCsv.mockResolvedValueOnce(NONE_VALID);
    renderModal();
    pick(csvFile());
    await screen.findByTestId('import-row-2');

    const btn = commitButton(0);
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(patientImportApi.importCsv).toHaveBeenCalledTimes(1); // the preview only
    expect(within(screen.getByTestId('import-row-2')).getByText('نام بیمار الزامی است.')).toBeTruthy();
  });

  it('a file-level server error is shown inline; a corrected file can be picked again', async () => {
    const encodingError = 'کدگذاری فایل UTF-8 نیست. در اکسل با «Save As» قالب «CSV UTF-8» را انتخاب و فایل را دوباره ذخیره کنید.';
    patientImportApi.importCsv.mockRejectedValueOnce(new Error(encodingError)).mockResolvedValueOnce(PREVIEW);
    renderModal();
    pick(csvFile('ansi.csv'));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(encodingError);
    expect(screen.queryByTestId('import-row-2')).toBeNull();

    pick(csvFile('utf8.csv'));
    await screen.findByTestId('import-row-2');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(patientImportApi.importCsv).toHaveBeenCalledTimes(2);
    expect(patientImportApi.importCsv.mock.calls.every(([, mode]) => mode === 'preview')).toBe(true);
  });

  it('client-side guards refuse a non-CSV/Excel pick and a >2 MB file before any upload', async () => {
    renderModal();
    pick(csvFile('patients.txt'));
    expect((await screen.findByRole('alert')).textContent).toContain('فقط فایل CSV یا اکسل');

    const big = csvFile('big.csv');
    Object.defineProperty(big, 'size', { value: 2 * 1024 * 1024 + 1 });
    pick(big);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('حجم فایل نباید بیشتر از 2 مگابایت باشد.'));
    expect(patientImportApi.importCsv).not.toHaveBeenCalled();
  });

  it('an .xlsx pick is converted in the browser: preview uploads a CSV named <original>.csv with the sheet\'s content', async () => {
    patientImportApi.importCsv.mockResolvedValue(PREVIEW);
    renderModal();
    pick(excelFile());

    // The reading state shows while the workbook is being converted…
    expect(screen.getByText('در حال خواندن فایل اکسل…')).toBeTruthy();

    await screen.findByTestId('import-row-2');
    expect(patientImportApi.importCsv).toHaveBeenCalledTimes(1);
    const [sent, mode] = patientImportApi.importCsv.mock.calls[0];
    expect(mode).toBe('preview');
    expect(sent.name).toBe('patients.csv'); // backend sees a normal CSV file
    expect(sent.type).toBe('text/csv');
    await expect(readAsText(sent)).resolves.toBe('نام,کد ملی,تاریخ تولد\n"بیمار, «سالم»",0012345678,1368/05/11');

    // The legacy .xls (BIFF) container rides the same conversion path.
    pick(excelFile('list.xls', 'biff8'));
    await waitFor(() => expect(patientImportApi.importCsv).toHaveBeenCalledTimes(2));
    expect(patientImportApi.importCsv.mock.calls[1][0].name).toBe('list.csv');
  });

  it('an .xlsx conversion failure shows the Persian error inline and uploads nothing', async () => {
    const blank = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(blank, XLSX.utils.aoa_to_sheet([['', '']]), 'خالی');
    const emptyWorkbook = new File([XLSX.write(blank, { type: 'array', bookType: 'xlsx' })], 'empty.xlsx', { type: 'application/vnd.ms-excel' });
    renderModal();
    pick(emptyWorkbook);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('شیفت خالی است');
    expect(screen.queryByTestId('import-row-2')).toBeNull();
    expect(patientImportApi.importCsv).not.toHaveBeenCalled();
  });

  it('commit re-uploads the SAME converted CSV File — the .xlsx itself never leaves the browser', async () => {
    patientImportApi.importCsv.mockResolvedValueOnce(PREVIEW).mockResolvedValueOnce(COMMIT);
    const { onImported } = renderModal();
    pick(excelFile());
    await screen.findByTestId('import-row-2');
    fireEvent.click(commitButton(1));

    await screen.findByText('1 بیمار ثبت شد.');
    expect(patientImportApi.importCsv.mock.calls.map(([f]) => f.name)).toEqual(['patients.csv', 'patients.csv']);
    expect(patientImportApi.importCsv.mock.calls[0][0]).toBe(patientImportApi.importCsv.mock.calls[1][0]);
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it('a commit that creates nothing neither refreshes the roster nor notifies the screen', async () => {
    patientImportApi.importCsv.mockResolvedValueOnce(PREVIEW).mockResolvedValueOnce({ created: 0, skippedInvalid: 1, skippedDuplicate: 2, errors: COMMIT.errors });
    const { onImported } = renderModal();
    pick(csvFile());
    await screen.findByTestId('import-row-2');
    fireEvent.click(commitButton(1));

    expect(await screen.findByText('0 بیمار ثبت شد.')).toBeTruthy();
    expect(toast.showToast).toHaveBeenCalledWith('هیچ بیمار جدیدی ثبت نشد.');
    expect(patientResource.invalidate).not.toHaveBeenCalled();
    expect(onImported).not.toHaveBeenCalled();
  });
});

describe('PatientsScreen header — «ورود از فایل»', () => {
  const renderScreen = () =>
    render(
      <MemoryRouter initialEntries={['/patients']}>
        <Routes>
          <Route path="/patients/*" element={<PatientsScreen />} />
        </Routes>
      </MemoryRouter>
    );

  it('patients:edit sees the button; clicking it opens the import modal', () => {
    renderScreen();
    expect(auth.can).toHaveBeenCalledWith('patients', 'edit');
    fireEvent.click(screen.getByText('ورود از فایل'));
    expect(screen.getByText('ورود بیماران از فایل')).toBeTruthy();
    expect(screen.getByText('برای انتخاب کلیک کنید یا فایل CSV یا اکسل را اینجا رها کنید')).toBeTruthy();
  });

  it('a view-only role gets neither import nor create', () => {
    auth.can.mockImplementation((module, level) => level === 'view');
    renderScreen();
    expect(screen.queryByText('ورود از فایل')).toBeNull();
    expect(screen.queryByText('بیمار جدید')).toBeNull();
  });
});
