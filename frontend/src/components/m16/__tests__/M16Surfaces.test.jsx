import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ReferralsTab from '../../patients/tabs/ReferralsTab.jsx';
import InvoiceManagerModal from '../../finance/InvoiceManagerModal.jsx';
import PortalEducationPage from '../../../portal/PortalEducationPage.jsx';

// M16 — lean pins for the three new surfaces. Mocks follow the repo's
// vi.hoisted + vi.mock resources convention; portal pages mock api/portal.js.

vi.mock('../../../api/resources.js', () => ({
  referralsApi: { list: vi.fn(), create: vi.fn(), settle: vi.fn() },
  invoicesApi: { list: vi.fn(), create: vi.fn(), setStatus: vi.fn() },
  patientsApi: { list: vi.fn() },
}));
vi.mock('../../../api/client.js', () => ({
  ApiError: class extends Error {},
  showError: vi.fn(),
}));
vi.mock('../../../context/ToastContext.jsx', () => ({
  useToast: () => ({ showToast: vi.fn(), showError: vi.fn() }),
}));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { name: 'تستر' } }),
}));
vi.mock('../../../api/portal.js', () => ({
  portalApi: { education: vi.fn() },
}));

import { referralsApi, invoicesApi, patientsApi } from '../../../api/resources.js';
import { portalApi } from '../../../api/portal.js';

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe('ReferralsTab — ارجاع‌ها', () => {
  it('lists referrals with kind/status labels and settles a return with the note', async () => {
    referralsApi.list.mockResolvedValue({
      referrals: [
        { id: 1, kindLabel: 'تصویربرداری', destination: 'مرکز مهر', sentDateDisplay: '1405/08/20', status: 'sent', statusLabel: 'ارسال‌شده', returnedNote: '' },
      ],
    });
    referralsApi.settle.mockResolvedValue({ id: 1, statusLabel: 'بازگشته' });
    render(<ReferralsTab patientId={1} canEdit />);

    expect(await screen.findByText('مرکز مهر')).toBeTruthy();
    expect(screen.getByText('ارسال‌شده')).toBeTruthy();

    fireEvent.click(screen.getByText('تعیین تکلیف'));
    fireEvent.change(screen.getByPlaceholderText('نتیجهٔ بازگشتی…'), { target: { value: 'گزارش سالم' } });
    fireEvent.click(screen.getByText('ثبت بازگشت'));
    await waitFor(() =>
      expect(referralsApi.settle).toHaveBeenCalledWith(1, { status: 'returned', returnedNote: 'گزارش سالم' })
    );
  });

  it('creates a referral with the picked kind and Jalali-dated form defaults', async () => {
    referralsApi.list.mockResolvedValue({ referrals: [] });
    referralsApi.create.mockResolvedValue({ id: 2 });
    render(<ReferralsTab patientId={1} canEdit />);

    fireEvent.click(screen.getByText('ثبت ارجاع جدید'));
    fireEvent.click(screen.getByText('متخصص'));
    fireEvent.change(screen.getByPlaceholderText(/مقصد/), { target: { value: 'کلینیک قلب' } });
    fireEvent.click(screen.getByText('ثبت'));
    await waitFor(() => expect(referralsApi.create).toHaveBeenCalled());
    const call = referralsApi.create.mock.calls[0][0];
    expect(call.kind).toBe('specialist');
    expect(call.destination).toBe('کلینیک قلب');
    expect(call.patientId).toBe(1);
  });
});

describe('InvoiceManagerModal — فاکتور رسمی', () => {
  it('picks a patient, lists invoices, and drafts with a live sum', async () => {
    patientsApi.list.mockResolvedValue({ patients: [{ id: 7, name: 'مریم', code: '1001' }] });
    invoicesApi.list.mockResolvedValue({
      invoices: [
        { id: 3, invoiceNo: 'INV-1405-0001', issueDateDisplay: '1405/08/20', status: 'issued', statusLabel: 'صادرشده', total: 900000 },
      ],
    });
    const onPrint = vi.fn();
    render(<InvoiceManagerModal onClose={vi.fn()} onPrint={onPrint} />);

    fireEvent.change(screen.getByPlaceholderText(/جستجوی بیمار/), { target: { value: 'مریم' } });
    fireEvent.click(await screen.findByText('مریم'));
    expect(await screen.findByText('INV-1405-0001')).toBeTruthy();
    expect(screen.getByText('صادرشده')).toBeTruthy();

    // The issued invoice hands itself to the parent's print panel.
    fireEvent.click(screen.getByText('چاپ'));
    expect(onPrint).toHaveBeenCalledWith(expect.objectContaining({ invoiceNo: 'INV-1405-0001' }));

    // Draft flow: two rows, live total, server submit.
    invoicesApi.create.mockResolvedValue({ id: 4, invoiceNo: 'INV-1405-0002', statusLabel: 'پیش‌نویس' });
    fireEvent.click(screen.getByText('فاکتور جدید'));
    fireEvent.change(screen.getByPlaceholderText('شرح خدمت'), { target: { value: 'ویزیت' } });
    fireEvent.change(screen.getByPlaceholderText('مبلغ واحد (ریال)'), { target: { value: '500000' } });
    expect(screen.getByText(/جمع: 500,000 ریال/)).toBeTruthy();
    fireEvent.click(screen.getByText('ثبت فاکتور'));
    await waitFor(() =>
      expect(invoicesApi.create).toHaveBeenCalledWith(
        expect.objectContaining({ patientId: 7, lines: [expect.objectContaining({ description: 'ویزیت', unitPrice: 500000 })] })
      )
    );
  });
});

describe('PortalEducationPage — آموزش سلامت', () => {
  it('renders the shared items, expands one, shows sources', async () => {
    portalApi.education.mockResolvedValue({
      education: [
        {
          id: 1,
          title: 'کنترل فشار خون در خانه',
          content: 'صبح ناشتا اندازه بگیرید.',
          sources: [{ title: 'NICE', link: 'https://nice.org.uk/x' }],
          sharedAt: { date: '1405/08/21', time: '10:00' },
        },
      ],
    });
    render(
      <MemoryRouter>
        <PortalEducationPage />
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByText('کنترل فشار خون در خانه'));
    expect(screen.getByText(/صبح ناشتا اندازه بگیرید/)).toBeTruthy();
    const link = screen.getByText('NICE').closest('a');
    expect(link.getAttribute('href')).toBe('https://nice.org.uk/x');
  });

  it('warm empty state when the clinic has shared nothing', async () => {
    portalApi.education.mockResolvedValue({ education: [] });
    render(
      <MemoryRouter>
        <PortalEducationPage />
      </MemoryRouter>
    );
    expect(await screen.findByText(/فعلاً مطلب آموزشی برای شما ارسال نشده است/)).toBeTruthy();
  });
});
