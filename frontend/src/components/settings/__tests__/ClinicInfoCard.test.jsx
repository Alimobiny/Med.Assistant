import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import SettingsScreen from '../SettingsScreen.jsx';
import PrintLetterhead, { CLINIC_NAME_PLACEHOLDER } from '../../common/PrintLetterhead.jsx';
import { PreferencesProvider, setClinicInfoPref } from '../../../context/PreferencesContext.jsx';

// «مشخصات مطب» — the Settings card that feeds every printed letterhead. The
// REAL PreferencesProvider runs here: saving must persist to localStorage
// (like the currency preference) and reach a mounted letterhead at once.

const { toast } = vi.hoisted(() => ({ toast: { showError: vi.fn(), showToast: vi.fn() } }));

vi.mock('../../../api/resources.js', () => ({ authApi: {}, backupApi: {}, reportExportApi: {} }));
vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));
vi.mock('../../../context/ThemeContext.jsx', () => ({ useTheme: () => ({ theme: 'light', setTheme: vi.fn() }) }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  // Non-admin without reports access: only the self-service cards render.
  useAuth: () => ({ user: { role: 'doctor', name: 'دکتر تنظیمات', username: 'dr' }, can: () => false, updateUser: vi.fn() }),
}));

const renderSettings = () =>
  render(
    <PreferencesProvider>
      <SettingsScreen />
      <PrintLetterhead title="برگهٔ آزمایشی" />
    </PreferencesProvider>
  );

afterEach(() => {
  cleanup();
  setClinicInfoPref({ clinicName: '', clinicPhone: '', clinicAddress: '' });
  localStorage.clear();
  vi.clearAllMocks();
});

describe('SettingsScreen — «مشخصات مطب»', () => {
  it('starts empty; the save button waits for a change', () => {
    renderSettings();
    expect(screen.getByText('مشخصات مطب')).toBeTruthy();
    expect(screen.getByLabelText('نام مطب').value).toBe('');
    expect(screen.getByLabelText('تلفن مطب').value).toBe('');
    expect(screen.getByLabelText('نشانی مطب').value).toBe('');
    expect(screen.getByRole('button', { name: 'ذخیرهٔ مشخصات مطب' }).disabled).toBe(true);
    expect(document.querySelector('.dc-letterhead').textContent).toContain(CLINIC_NAME_PLACEHOLDER);
  });

  it('saves name/phone/address to localStorage and the letterhead picks them up', () => {
    renderSettings();
    fireEvent.change(screen.getByLabelText('نام مطب'), { target: { value: 'مطب دکتر سپهری ' } });
    fireEvent.change(screen.getByLabelText('تلفن مطب'), { target: { value: '021-22223333' } });
    fireEvent.change(screen.getByLabelText('نشانی مطب'), { target: { value: 'تهران، خیابان آزادی' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ مشخصات مطب' }));

    expect(toast.showToast).toHaveBeenCalledWith('مشخصات مطب ذخیره شد', 'success');
    expect(JSON.parse(localStorage.getItem('dentclinic_clinic_info'))).toEqual({
      clinicName: 'مطب دکتر سپهری',
      clinicPhone: '021-22223333',
      clinicAddress: 'تهران، خیابان آزادی',
    });

    const head = document.querySelector('.dc-letterhead').textContent;
    expect(head).toContain('مطب دکتر سپهری');
    expect(head).toContain('021-22223333');
    expect(head).toContain('تهران، خیابان آزادی');
    expect(head).not.toContain(CLINIC_NAME_PLACEHOLDER);
  });

  it('a saved value comes back on the next mount (the form is prefilled)', () => {
    setClinicInfoPref({ clinicName: 'درمانگاه شفا', clinicPhone: '', clinicAddress: '' });
    renderSettings();
    expect(screen.getByLabelText('نام مطب').value).toBe('درمانگاه شفا');
    expect(screen.getByRole('button', { name: 'ذخیرهٔ مشخصات مطب' }).disabled).toBe(true);
  });
});
