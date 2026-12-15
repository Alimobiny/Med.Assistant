import { useState } from 'react';
import PageHeader from '../common/PageHeader.jsx';
import FormField from '../common/FormField.jsx';
import AccountCard from './AccountCard.jsx';
import PasswordCard from './PasswordCard.jsx';
import AppearanceCard from './AppearanceCard.jsx';
import PreferencesCard from './PreferencesCard.jsx';
import BackupCard from './BackupCard.jsx';
import SmsCard from './SmsCard.jsx';
import ClinicLanCard from './ClinicLanCard.jsx';
import ClinicProfileCard from './ClinicProfileCard.jsx';
import ReportExportCard from './ReportExportCard.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { usePreferences, CLINIC_INFO_FIELDS } from '../../context/PreferencesContext.jsx';
import './SettingsScreen.css';

// «مشخصات مطب» — the clinic identity every printed sheet carries on its
// letterhead (common/PrintLetterhead.jsx). A local preference like the
// currency/calendar card: saved in this browser only, empty by default.
function ClinicInfoCard() {
  const { clinicInfo, setClinicInfo } = usePreferences();
  const { showToast } = useToast();
  const [form, setForm] = useState(clinicInfo);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const changed = CLINIC_INFO_FIELDS.some((key) => form[key].trim() !== clinicInfo[key]);

  const submit = (e) => {
    e.preventDefault();
    if (!changed) return;
    setClinicInfo(form);
    showToast('مشخصات مطب ذخیره شد', 'success');
  };

  return (
    <section className="dc-card dc-settings-card">
      <h3>مشخصات مطب</h3>
      <p className="dc-settings-hint">
        نام، تلفن و نشانی مطب در سربرگ همهٔ برگه‌های چاپی (نسخه، ارجاع، گواهی، خلاصهٔ پرونده، جواب آزمایش و رسید)
        می‌آید. این مشخصات روی همین دستگاه ذخیره می‌شود.
      </p>
      <form onSubmit={submit}>
        <FormField label="نام مطب / درمانگاه">
          <input
            className="dc-input"
            aria-label="نام مطب"
            value={form.clinicName}
            onChange={set('clinicName')}
            maxLength={120}
            placeholder="مثلاً: مطب دکتر احمدی"
          />
        </FormField>
        <FormField label="تلفن">
          <input
            className="dc-input"
            aria-label="تلفن مطب"
            value={form.clinicPhone}
            onChange={set('clinicPhone')}
            maxLength={40}
            inputMode="tel"
            dir="ltr"
          />
        </FormField>
        <FormField label="نشانی">
          <textarea
            className="dc-textarea"
            aria-label="نشانی مطب"
            rows={2}
            value={form.clinicAddress}
            onChange={set('clinicAddress')}
            maxLength={240}
          />
        </FormField>
        <button type="submit" className="dc-btn dc-btn--primary" disabled={!changed}>
          ذخیرهٔ مشخصات مطب
        </button>
      </form>
    </section>
  );
}

export default function SettingsScreen() {
  const { user, can } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <div>
      <PageHeader title="تنظیمات" subtitle="حساب کاربری، ظاهر برنامه و پشتیبان‌گیری" />

      <div className="dc-settings-grid">
        <AccountCard />
        <PasswordCard />
        <AppearanceCard />
        <PreferencesCard />
        <ClinicInfoCard />
        {can('reports', 'view') && (
          <div className="dc-settings-wide">
            <ReportExportCard />
          </div>
        )}
        {isAdmin && (
          <div className="dc-settings-wide">
            <BackupCard />
          </div>
        )}
        {/* Dormant SMS seam — admin-only on the server too (GET /api/sms/*). */}
        {isAdmin && (
          <div className="dc-settings-wide">
            <SmsCard />
          </div>
        )}
        {/* «حالت مطب (Wi-Fi)» — admin-only on the server too (GET/PUT /api/clinic-lan). */}
        {isAdmin && (
          <div className="dc-settings-wide">
            <ClinicLanCard />
          </div>
        )}
        {/* «پروفایل مطب» (M17) — which specialty surfaces are shown; the write
            is admin-only on the server (PUT /api/clinic-profile). */}
        {isAdmin && (
          <div className="dc-settings-wide">
            <ClinicProfileCard />
          </div>
        )}
      </div>
    </div>
  );
}
