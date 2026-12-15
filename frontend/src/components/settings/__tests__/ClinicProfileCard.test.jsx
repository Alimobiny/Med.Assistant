import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import ClinicProfileCard from '../ClinicProfileCard.jsx';
import { GENERAL_PROFILE, DENTAL_PROFILE, withProfile } from '../../../test/clinicProfileTesting.jsx';

// M17 «پروفایل مطب» — the Settings card. Honesty rules under test: the
// «فعلی» badge is the SERVER's answer (never the form's), no form exists to
// submit blind while loading or after a failed read, and the options are the
// server's own list.

const { clinicProfileApi, toast } = vi.hoisted(() => ({
  clinicProfileApi: { get: vi.fn(), save: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ clinicProfileApi }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

// What the card says each choice changes.
const EFFECT_GENERAL = 'نمودار دندان، طرح درمان، انتخابگر درمان در فرم دریافت وجه و ثبتِ مطالبهٔ بیمه پنهان می‌شود.';
const EFFECT_DENTAL = 'تب‌های «نمودار دندان» و «طرح درمان»، انتخابگر درمان در فرم دریافت وجه و «ثبت مطالبه» نمایش داده می‌شود.';

const renderCard = (profile = null) =>
  render(profile ? withProfile(profile, <ClinicProfileCard />) : <ClinicProfileCard />);
const specialtySelect = () => screen.getByRole('combobox', { name: 'تخصص مطب' });

beforeEach(() => {
  clinicProfileApi.save.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ClinicProfileCard — states render', () => {
  it('without a loaded profile there is nothing to submit — no badge, no form', () => {
    renderCard();
    expect(screen.getByText('پروفایل مطب (تخصص)')).toBeTruthy();
    expect(screen.getByText('در حال بارگذاری…')).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText(/فعلی:/)).toBeNull();
  });

  it('a failed read is a neutral «در دسترس نیست» note — still no form', () => {
    renderCard({ ...GENERAL_PROFILE, loaded: false, error: new Error('down') });
    expect(screen.getByText(/پروفایل مطب در دسترس نیست/)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('the badge is the saved value and the options are the server list; save stays disabled until a change', () => {
    renderCard(GENERAL_PROFILE);
    expect(screen.getByText('فعلی: مطب عمومی')).toBeTruthy();
    const select = specialtySelect();
    expect([...select.options].map((o) => o.value)).toEqual(['general', 'dental']);
    expect(screen.getByRole('button', { name: 'ذخیرهٔ پروفایل مطب' }).disabled).toBe(true);
    expect(screen.getByText(EFFECT_GENERAL)).toBeTruthy();
  });

  it('choosing the other profile says what it will change', () => {
    renderCard(GENERAL_PROFILE);
    fireEvent.change(specialtySelect(), { target: { value: 'dental' } });
    expect(screen.getByText(EFFECT_DENTAL)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ذخیرهٔ پروفایل مطب' }).disabled).toBe(false);
  });
});

describe('ClinicProfileCard — saving', () => {
  it('saves the choice, tells the admin, and asks the app to re-read', async () => {
    const refresh = vi.fn();
    renderCard({ ...GENERAL_PROFILE, refresh });
    fireEvent.change(specialtySelect(), { target: { value: 'dental' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ پروفایل مطب' }));

    await waitFor(() => expect(clinicProfileApi.save).toHaveBeenCalledWith({ specialty: 'dental' }));
    expect(toast.showToast).toHaveBeenCalledWith('پروفایل مطب ذخیره شد: «مطب دندان‌پزشکی».', 'success');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('a failed save is shown as an error and the badge still tells the truth', async () => {
    clinicProfileApi.save.mockRejectedValue(new Error('فقط مدیر مطب می‌تواند تخصص مطب را تغییر دهد.'));
    const refresh = vi.fn();
    renderCard({ ...GENERAL_PROFILE, refresh });
    fireEvent.change(specialtySelect(), { target: { value: 'dental' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ پروفایل مطب' }));

    await waitFor(() => expect(toast.showError).toHaveBeenCalledTimes(1));
    expect(toast.showToast).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByText('فعلی: مطب عمومی')).toBeTruthy();
  });

  it('a dental clinic can flip back the same way', async () => {
    renderCard({ ...DENTAL_PROFILE, refresh: vi.fn() });
    expect(screen.getByText('فعلی: مطب دندان‌پزشکی')).toBeTruthy();
    fireEvent.change(specialtySelect(), { target: { value: 'general' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ پروفایل مطب' }));
    await waitFor(() => expect(clinicProfileApi.save).toHaveBeenCalledWith({ specialty: 'general' }));
  });
});
