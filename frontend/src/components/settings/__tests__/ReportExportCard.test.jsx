import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, within, fireEvent, waitFor, cleanup } from '@testing-library/react';
import ReportExportCard, { REPORT_PRINT_SCOPE } from '../ReportExportCard.jsx';
import { dateInfo, isoToDate } from '../../../utils/jalaliClient.js';

// «گزارش‌گیری» (M11.2) — the Excel export card and its NEW print preview
// («پیش‌نمایش چاپ (PDF)»):
//   • the preview fetches format=json of the SAME export as the xlsx — pinned
//     at the client layer (client.js is mocked, resources.js is REAL, so the
//     URL itself carries sections + format=json);
//   • the on-screen panel renders the letterhead («گزارش جامع» + generated
//     Jalali date + echoed range), one block per section with its table, and
//     «بدون داده» for empty sections;
//   • the real print sheet is a .dc-print-only twin portaled to <body> (the
//     host card sits inside the print-hidden settings grid) and marks <body>
//     with the dc-print-reports isolation scope while mounted;
//   • چاپ exists, is disabled until data arrives, and calls window.print();
//     بستن clears everything; a failed fetch shows the error INLINE.
//
// Queries are scoped: every sheet text exists TWICE in the document (the
// on-screen paper preview + the body-level print twin), so bare getByText
// calls would (correctly) find multiple matches.

const { api, download, postBytes, toast } = vi.hoisted(() => ({
  api: { get: vi.fn() },
  download: vi.fn(),
  postBytes: vi.fn(),
  toast: { showToast: vi.fn(), showError: vi.fn() },
}));

vi.mock('../../../api/client.js', () => ({ api, download, postBytes }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/PreferencesContext.jsx', () => ({
  useClinicInfo: () => ({ clinicName: 'درمانگاه شفا', clinicPhone: '021-44445555', clinicAddress: '' }),
}));

const SECTIONS_LIST = {
  sections: [
    { id: 'summary', label: 'خلاصهٔ کلی', icon: 'analytics', dated: true },
    { id: 'patients', label: 'بیماران', icon: 'group', dated: true },
  ],
};

const PREVIEW = {
  generatedAt: { at: '2026-11-12 08:30:00', date: '1405/08/21', time: '12:00' },
  range: { from: '2026-01-01', to: '2026-01-31' },
  sections: [
    { id: 'summary', title: 'خلاصهٔ کلی', columns: ['شاخص', 'مقدار'], rows: [['تعداد کل بیماران', '12']] },
    { id: 'patients', title: 'بیماران', columns: ['کد بیمار', 'نام و نام خانوادگی'], rows: [] },
  ],
};

const SCOPE = REPORT_PRINT_SCOPE;

// The portaled .dc-print-only sheet at body level (outside the render
// container — that placement is the whole point).
const bodySheet = () => document.body.querySelector('.dc-print-only.dc-report-sheet');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// sections list on mount; the preview answer is per-test controllable.
function stubApi({ preview = PREVIEW } = {}) {
  api.get.mockImplementation((url) => {
    if (url === '/reports/export/sections') return Promise.resolve(SECTIONS_LIST);
    if (url.startsWith('/reports/export?')) return Promise.resolve(preview);
    return Promise.reject(new Error(`unexpected api.get(${url})`));
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  document.body.classList.remove(SCOPE); // safety: unmount cleanup already does this
});

describe('ReportExportCard — the export actions', () => {
  it('renders the server-filtered sections (all ticked) and both export buttons', async () => {
    stubApi();
    render(<ReportExportCard />);

    expect(await screen.findByRole('checkbox', { name: 'خلاصهٔ کلی' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'بیماران' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'خلاصهٔ کلی' }).checked).toBe(true);
    expect(screen.getByRole('button', { name: 'دریافت خروجی اکسل' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'پیش‌نمایش چاپ (PDF)' })).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/reports/export/sections');
  });

  it('Excel download still goes through download() with the selected sections', async () => {
    stubApi();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    download.mockResolvedValue({ blob: new Blob(['x']), filename: 'dentclinic-report.xlsx' });
    render(<ReportExportCard />);

    await screen.findByRole('checkbox', { name: 'بیماران' });
    fireEvent.click(screen.getByRole('button', { name: 'دریافت خروجی اکسل' }));
    await waitFor(() => expect(download).toHaveBeenCalledWith('/reports/export?sections=summary%2Cpatients'));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('فایل گزارش اکسل دانلود شد'));
  });
});

describe('ReportExportCard — the print preview', () => {
  it('fetches format=json of the SAME export — only the still-selected sections', async () => {
    stubApi();
    const { container } = render(<ReportExportCard />);

    await screen.findByRole('checkbox', { name: 'بیماران' });
    // Untick بیماران: the preview must ask for exactly what is ticked.
    fireEvent.click(screen.getByRole('checkbox', { name: 'بیماران' }));
    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش چاپ (PDF)' }));

    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/reports/export?sections=summary&format=json'));
    // Scoped: the body-level print sheet duplicates the section title.
    await waitFor(() => expect(within(container).getByRole('heading', { name: 'خلاصهٔ کلی', level: 4 })).toBeTruthy());
  });

  it('renders letterhead + generated date + echoed range, tables/rows, and «بدون داده» — on screen AND on the body sheet', async () => {
    stubApi();
    const { container } = render(<ReportExportCard />);
    await screen.findByRole('checkbox', { name: 'بیماران' });
    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش چاپ (PDF)' }));

    const ui = within(container);
    await waitFor(() => expect(ui.getByRole('heading', { name: 'پیش‌نمایش چاپ گزارش جامع' })).toBeTruthy());

    // Letterhead: clinic identity + doc title + generated Jalali date + range.
    expect(ui.getByText('گزارش جامع')).toBeTruthy();
    expect(ui.getByText('درمانگاه شفا')).toBeTruthy();
    expect(ui.getByText('تاریخ گزارش: 1405/08/21')).toBeTruthy();
    const rangeLine = `از ${dateInfo(isoToDate('2026-01-01')).display} تا ${dateInfo(isoToDate('2026-01-31')).display}`;
    expect(ui.getByText(`بازه: ${rangeLine}`)).toBeTruthy();

    // §summary: the compact table with its header row and data cells.
    const table = container.querySelector('.dc-report-block table.dc-table');
    expect(table).toBeTruthy();
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['شاخص', 'مقدار']);
    expect(within(table).getAllByRole('cell').map((td) => td.textContent)).toEqual(['تعداد کل بیماران', '12']);

    // §patients is empty → «بدون داده», and no second table exists.
    expect(ui.getByText('بدون داده')).toBeTruthy();
    expect(container.querySelectorAll('table').length).toBe(1);

    // The print twin lives at <body> level with the same content, and the
    // isolation scope is on <body> while mounted.
    const sheet = bodySheet();
    expect(sheet).toBeTruthy();
    expect(sheet.className).toContain('dc-print-only');
    expect(sheet.textContent).toContain('گزارش جامع');
    expect(sheet.textContent).toContain('تاریخ گزارش: 1405/08/21');
    expect(sheet.textContent).toContain('تعداد کل بیماران');
    expect(sheet.textContent).toContain('بدون داده');
    expect(document.body.classList.contains(SCOPE)).toBe(true);
  });

  it('چاپ is disabled while the fetch is in flight, enabled after; the click calls window.print()', async () => {
    const pending = deferred();
    api.get.mockImplementation((url) =>
      url === '/reports/export/sections' ? Promise.resolve(SECTIONS_LIST) : pending.promise
    );
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    render(<ReportExportCard />);
    await screen.findByRole('checkbox', { name: 'بیماران' });

    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش چاپ (PDF)' }));

    // In flight: the panel exists, چاپ and the trigger are both disabled.
    const printBtn = await screen.findByRole('button', { name: 'چاپ' });
    expect(printBtn.disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'در حال آماده‌سازی…' }).disabled).toBe(true);
    expect(bodySheet()).toBeNull(); // no sheet without data in hand

    pending.resolve(PREVIEW);
    await waitFor(() => expect(printBtn.disabled).toBe(false));
    fireEvent.click(printBtn);
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it('بستن clears the preview: panel, body sheet and the scope class all leave', async () => {
    stubApi();
    render(<ReportExportCard />);
    await screen.findByRole('checkbox', { name: 'بیماران' });
    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش چاپ (PDF)' }));
    await waitFor(() => expect(bodySheet()).toBeTruthy());
    expect(document.body.classList.contains(SCOPE)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
    await waitFor(() => expect(bodySheet()).toBeNull());
    expect(screen.queryByRole('button', { name: 'چاپ' })).toBeNull();
    expect(document.body.classList.contains(SCOPE)).toBe(false);
  });

  it('a failed fetch shows the error inline — no sheet, چاپ stays disabled, no toast', async () => {
    api.get.mockImplementation((url) =>
      url === '/reports/export/sections' ? Promise.resolve(SECTIONS_LIST) : Promise.reject(new Error('خطای سرور (500)'))
    );
    render(<ReportExportCard />);
    await screen.findByRole('checkbox', { name: 'بیماران' });
    fireEvent.click(screen.getByRole('button', { name: 'پیش‌نمایش چاپ (PDF)' }));

    expect(await screen.findByText('خطای سرور (500)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'چاپ' }).disabled).toBe(true);
    expect(bodySheet()).toBeNull();
    expect(toast.showError).not.toHaveBeenCalled();
  });
});
