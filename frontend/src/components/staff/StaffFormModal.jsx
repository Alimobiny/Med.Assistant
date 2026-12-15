import { useState } from 'react';
import { staffApi } from '../../api/resources.js';
import { doctorResource } from '../../api/staffResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import { parseMoney, parseCount, fmtMoney, moneyUnit, validatePhone, validateNationalId } from '../../utils/format.js';
import { EMPLOYMENT_TYPES, STAFF_STATUS, STAFF_ROLE_TITLES } from '../../utils/constants.js';

const clean = (v) => (v === '—' ? '' : v || '');

export default function StaffFormModal({ staff, onClose, onSaved }) {
  const { showError } = useToast();
  const [form, setForm] = useState(
    staff
      ? {
          name: staff.name,
          role: staff.role,
          isDoctor: !!staff.isDoctor,
          specialty: clean(staff.specialty),
          nationalId: clean(staff.nationalId),
          phone: clean(staff.phone),
          employmentType: staff.employmentType || EMPLOYMENT_TYPES[0],
          status: staff.status || 'active',
          hireDate: clean(staff.hireDate),
          hours: clean(staff.hours),
          salary: staff.salary ? fmtMoney(staff.salary) : '',
          performance: String(staff.performance ?? 85),
        }
      : {
          name: '',
          role: 'دستیار پزشک',
          isDoctor: false,
          specialty: '',
          nationalId: '',
          phone: '',
          employmentType: EMPLOYMENT_TYPES[0],
          status: 'active',
          hireDate: '',
          hours: '۰۹:۰۰ - ۱۷:۰۰',
          salary: '',
          performance: '85',
        }
  );
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const phoneError = validatePhone(form.phone);
  const nationalIdError = validateNationalId(form.nationalId);

  const submit = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) { setError('نام کارمند را وارد کنید.'); return; }
    if (nationalIdError || phoneError) return;
    setBusy(true);
    const payload = {
      name: form.name.trim(),
      role: form.role.trim() || 'دستیار',
      isDoctor: form.isDoctor,
      specialty: form.specialty.trim(),
      nationalId: form.nationalId.trim(),
      phone: form.phone.trim(),
      employmentType: form.employmentType,
      status: form.status,
      hireDate: form.hireDate.trim(),
      hours: form.hours.trim(),
      salary: parseMoney(form.salary),
      // A percentage, not money — parseMoney would divide it by 10 in Rial mode.
      // (Leave is no longer here; it's recorded in the accounting/leave panel.)
      performance: parseCount(form.performance),
    };
    try {
      if (staff) await staffApi.update(staff.id, payload);
      else await staffApi.create(payload);
      // RULES.md #6: the doctor pickers (finance/appointment/encounter forms)
      // read the shared cache — drop it so the just-saved staff shows up there.
      doctorResource.invalidate();
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={staff ? `ویرایش «${staff.name}»` : 'افزودن کارمند جدید'}
      onClose={onClose}
      width={620}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy || !!phoneError || !!nationalIdError}>ثبت</button>
        </>
      }
    >
      <form onSubmit={submit} className="dc-form-grid">
        <FormField label="نام و نام خانوادگی" error={error}>
          <input className="dc-input" value={form.name} onChange={set('name')} autoFocus />
        </FormField>
        <FormField label="سمت">
          <input className="dc-input" list="dc-staff-roles" value={form.role} onChange={set('role')} />
          <datalist id="dc-staff-roles">
            {STAFF_ROLE_TITLES.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </FormField>
        <FormField label="تخصص / حوزهٔ کاری">
          <input className="dc-input" value={form.specialty} onChange={set('specialty')} placeholder="مثلاً داخلی، اطفال، رادیولوژی…" />
        </FormField>
        <FormField label="نقش درمانی">
          <label className="dc-check">
            <input
              type="checkbox"
              checked={form.isDoctor}
              onChange={(e) => setForm((f) => ({ ...f, isDoctor: e.target.checked }))}
            />
            <span>این شخص پزشک است (کارکرد و درآمدش جداگانه محاسبه شود)</span>
          </label>
        </FormField>
        <FormField label="کد ملی" error={nationalIdError}>
          <input className="dc-input" value={form.nationalId} onChange={set('nationalId')} inputMode="numeric" placeholder="۱۰ رقم" />
        </FormField>
        <FormField label="شماره تماس" error={phoneError}>
          <input className="dc-input" value={form.phone} onChange={set('phone')} inputMode="numeric" placeholder="۰۹xxxxxxxxx" />
        </FormField>
        <FormField label="نوع همکاری">
          <select className="dc-select" value={form.employmentType} onChange={set('employmentType')}>
            {EMPLOYMENT_TYPES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </FormField>
        <FormField label="وضعیت">
          <select className="dc-select" value={form.status} onChange={set('status')}>
            {Object.entries(STAFF_STATUS).map(([key, cfg]) => (
              <option key={key} value={key}>{cfg.label}</option>
            ))}
          </select>
        </FormField>
        <FormField label="تاریخ استخدام (مثال ۱۴۰۲/۰۳/۱۵)">
          <input className="dc-input" value={form.hireDate} onChange={set('hireDate')} />
        </FormField>
        <FormField label="ساعت کاری">
          <input className="dc-input" value={form.hours} onChange={set('hours')} />
        </FormField>
        <FormField label={`حقوق (${moneyUnit()})`}>
          <input className="dc-input" value={form.salary} onChange={set('salary')} />
        </FormField>
        <FormField label="عملکرد (٪)">
          <input className="dc-input" value={form.performance} onChange={set('performance')} />
        </FormField>
      </form>
    </Modal>
  );
}
