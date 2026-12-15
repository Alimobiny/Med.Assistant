import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import FinanceScreen from '../../FinanceScreen.jsx';
import { fmtMoneyUnit } from '../../../../utils/format.js';

// «رسید پرداخت» — a FinanceScreen row action opens ONE transaction's receipt
// (receipt number = transaction id) inline; while it is open the screen root
// carries .dc-fin-screen--receipt so PaymentReceiptPrint.css keeps the report
// header/table off paper. A view-only finance user may print receipts too.

const { transactionsApi, dashboardApi, toast, confirm, auth, CLINIC } = vi.hoisted(() => ({
  transactionsApi: { list: vi.fn(), remove: vi.fn() },
  dashboardApi: { summary: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
  confirm: vi.fn(),
  auth: { canEdit: false },
  CLINIC: { clinicName: 'مطب دکتر سپهری', clinicPhone: '021-22223333', clinicAddress: 'تهران، خیابان آزادی' },
}));

vi.mock('../../../../api/resources.js', () => ({ transactionsApi, dashboardApi }));
vi.mock('../../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../../context/ConfirmContext.jsx', () => ({ useConfirm: () => confirm }));
vi.mock('../../../../context/PreferencesContext.jsx', () => ({ useClinicInfo: () => CLINIC }));
vi.mock('../../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => auth.canEdit, user: { role: 'reception', name: 'منشی مالی' } }),
}));

const TXNS = [
  {
    id: 12, patientId: 7, patientName: 'بیمار آزمایشی', treatmentName: null, doctorName: null,
    description: 'پیش‌پرداخت ویزیت', method: 'کارتخوان', amount: 4500000, type: 'in',
    date: '2026-10-12', dateDisplay: '1405/07/20',
  },
  {
    id: 13, patientId: 9, patientName: 'بیمار دیگر', treatmentName: null, doctorName: null,
    description: 'برگشت وجه', method: 'نقدی', amount: 200000, type: 'out',
    date: '2026-10-13', dateDisplay: '1405/07/21',
  },
];

const getSheet = () => document.querySelector('.dc-doc-sheet');
const root = () => document.querySelector('.dc-fin-screen');

const renderScreen = () =>
  render(
    <MemoryRouter>
      <FinanceScreen />
    </MemoryRouter>
  );

const openReceipt = async (id = 12) => {
  renderScreen();
  fireEvent.click(await screen.findByRole('button', { name: `رسید پرداخت ${id}` }));
};

beforeEach(() => {
  auth.canEdit = false;
  confirm.mockResolvedValue(true);
  transactionsApi.remove.mockResolvedValue({});
  transactionsApi.list.mockResolvedValue(TXNS);
  dashboardApi.summary.mockResolvedValue({ revenueMonth: 0, outstandingBalance: 0, insuranceOutstanding: 0, materialCostMonth: 0 });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('PaymentReceiptPrint (رسید پرداخت)', () => {
  it('every row offers a receipt, even to a view-only user; nothing is open by default', async () => {
    renderScreen();
    expect(await screen.findByRole('button', { name: 'رسید پرداخت 12' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'رسید پرداخت 13' })).toBeTruthy();
    expect(screen.queryByTitle('ویرایش')).toBeNull();
    expect(root().className).not.toContain('dc-fin-screen--receipt');
    expect(getSheet()).toBeNull();
  });

  it('prints the receipt: number = transaction id, patient, amount (fmtMoneyUnit), method, date, description', async () => {
    await openReceipt(12);
    const sheet = getSheet();
    expect(sheet.className).toContain('dc-print-only');
    const text = sheet.textContent;

    expect(text).toContain('رسید پرداخت');
    expect(sheet.querySelector('.dc-fin-receipt-no').textContent).toBe('12');
    expect(text).toContain('شمارهٔ رسید: 12');
    expect(text).toContain('بیمار آزمایشی');
    expect(sheet.querySelector('.dc-fin-receipt-amount').textContent).toBe(fmtMoneyUnit(4500000));
    expect(text).toContain('کارتخوان');
    expect(text).toContain('دریافتی');
    expect(text).toContain('1405/07/20');
    expect(text).toContain('پیش‌پرداخت ویزیت');
    // Letterhead + issuer.
    expect(text).toContain('مطب دکتر سپهری');
    expect(text).toContain('021-22223333');
    expect(sheet.querySelector('.dc-doc-signer-name').textContent).toBe('منشی مالی');
  });

  it('PHI: the receipt carries only its own transaction', async () => {
    await openReceipt(12);
    const text = getSheet().textContent;
    expect(text).not.toContain('بیمار دیگر');
    expect(text).not.toContain('برگشت وجه');
    expect(text).not.toContain(fmtMoneyUnit(200000));
  });

  it('scoped isolation: root modifier on, sheet outside the denied report header/table', async () => {
    await openReceipt(12);
    expect(root().className).toContain('dc-fin-screen--receipt');

    const reportHead = document.querySelector('.dc-print-only.dc-print-head');
    expect(reportHead.className).toContain('dc-fin-report-head');
    expect(document.querySelector('.dc-fin-report table')).not.toBeNull();

    const sheet = getSheet();
    for (const sel of ['.dc-fin-report', '.dc-fin-report-head', '.dc-page-header', '.dc-doc-panel']) {
      expect(sheet.closest(sel)).toBeNull();
    }
  });

  it('«چاپ رسید» calls window.print(); the report print waits until the receipt is closed', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    await openReceipt(12);

    const reportPrint = screen.getByRole('button', { name: 'چاپ' });
    expect(reportPrint.disabled).toBe(true);
    expect(reportPrint.title).toBe('برای چاپ گزارش، ابتدا پیش‌نمایش رسید را ببندید');

    fireEvent.click(screen.getByRole('button', { name: 'چاپ رسید' }));
    expect(printSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
    expect(getSheet()).toBeNull();
    expect(root().className).not.toContain('dc-fin-screen--receipt');
    expect(reportPrint.disabled).toBe(false);
  });

  it('a refund row prints with its own type label; edit/delete stay permission-gated beside it', async () => {
    auth.canEdit = true;
    await openReceipt(13);
    const text = getSheet().textContent;
    expect(text).toContain('شمارهٔ رسید: 13');
    expect(text).toContain('پرداختی / برگشتی');
    expect(text).toContain('نقدی');
    expect(screen.getAllByTitle('ویرایش')).toHaveLength(2);
  });

  it('the open receipt follows the live list: a reload refreshes it, a deleted row closes it', async () => {
    auth.canEdit = true; // can('finance', 'full') → the delete action exists
    await openReceipt(12);
    const deleteIn = (id) =>
      screen.getByRole('button', { name: `رسید پرداخت ${id}` }).closest('tr').querySelector('[title="حذف"]');

    // Deleting ANOTHER row reloads the list, where row 12 now has a new amount.
    transactionsApi.list.mockResolvedValue([{ ...TXNS[0], amount: 5000000 }]);
    fireEvent.click(deleteIn(13));
    await waitFor(() => expect(transactionsApi.remove).toHaveBeenCalledWith(13));
    await waitFor(() =>
      expect(getSheet().querySelector('.dc-fin-receipt-amount').textContent).toBe(fmtMoneyUnit(5000000))
    );

    // Deleting the receipt's own row closes it (and lifts the print scope).
    transactionsApi.list.mockResolvedValue([]);
    fireEvent.click(deleteIn(12));
    await waitFor(() => expect(getSheet()).toBeNull());
    expect(root().className).not.toContain('dc-fin-screen--receipt');
  });
});
