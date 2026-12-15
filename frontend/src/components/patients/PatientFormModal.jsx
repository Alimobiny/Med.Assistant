import { useEffect, useState } from 'react';
import { patientsApi, insurersApi } from '../../api/resources.js';
import { patientResource } from '../../api/patientResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import { validatePhone, validateNationalId, fmtMoney, parseMoney, moneyUnit } from '../../utils/format.js';
import { isoToJalaliInput, jalaliInputToIso } from '../../utils/jalaliClient.js';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import DateField from '../common/DateField.jsx';

const emptyForm = {
  name: '',
  nationalId: '',
  phone: '',
  birthDate: '',
  sex: 'زن',
  job: '',
  insurance: 'آزاد / بدون بیمه',
  insuranceNumber: '',
  insuranceExpiry: '',
  insuranceCeiling: '',
  address: '',
  referrer: '',
  note: '',
};

const clean = (v) => (v === '—' ? '' : v || '');

export default function PatientFormModal({ patient, onClose, onSaved }) {
  const { showError } = useToast();
  const [insurers, setInsurers] = useState([]);
  const [form, setForm] = useState(
    patient
      ? {
          name: patient.name,
          nationalId: clean(patient.nationalId),
          phone: clean(patient.phone),
          birthDate: jalaliInputToIso(clean(patient.birthDate)),
          sex: patient.sex,
          job: clean(patient.job),
          insurance: patient.insurance,
          insuranceNumber: clean(patient.insuranceNumber),
          insuranceExpiry: jalaliInputToIso(clean(patient.insuranceExpiry)),
          insuranceCeiling: patient.ceilingCustom ? fmtMoney(patient.annualCeiling) : '',
          address: clean(patient.address),
          referrer: clean(patient.referrer),
          note: patient.note || '',
        }
      : emptyForm
  );
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    insurersApi.list().then(setInsurers).catch(showError);
  }, []);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const setDate = (key) => (iso) => setForm((f) => ({ ...f, [key]: iso }));

  const phoneError = validatePhone(form.phone);
  const nationalIdError = validateNationalId(form.nationalId);
  const selectedCeiling = insurers.find((i) => i.name === form.insurance)?.annualCeiling || 0;

  const submit = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setError('نام بیمار الزامی است.');
      return;
    }
    if (nationalIdError || phoneError) return;
    setBusy(true);
    const payload = {
      ...form,
      // DateField holds ISO; the API takes/returns Jalali 'YYYY/MM/DD' strings.
      birthDate: form.birthDate ? isoToJalaliInput(form.birthDate) : '',
      insuranceExpiry: form.insuranceExpiry ? isoToJalaliInput(form.insuranceExpiry) : '',
      insuranceCeiling: form.insuranceCeiling === '' ? '' : parseMoney(form.insuranceCeiling),
    };
    try {
      if (patient) await patientsApi.update(patient.id, payload);
      else await patientsApi.create(payload);
      // RULES.md #6: the roster pickers (appointment/encounter/lab forms) read
      // the shared cache — drop it so the just-saved patient shows up there.
      patientResource.invalidate();
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={patient ? 'ویرایش پرونده بیمار' : 'ثبت بیمار جدید'}
      onClose={onClose}
      width={560}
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
        <FormField label="کد ملی" error={nationalIdError}>
          <input className="dc-input" value={form.nationalId} onChange={set('nationalId')} inputMode="numeric" placeholder="10 رقم" />
        </FormField>
        <FormField label="شماره تماس" error={phoneError}>
          <input className="dc-input" value={form.phone} onChange={set('phone')} inputMode="numeric" placeholder="09xxxxxxxxx" />
        </FormField>
        <FormField label="تاریخ تولد">
          <DateField value={form.birthDate} onChange={setDate('birthDate')} placeholder="انتخاب تاریخ تولد" />
        </FormField>
        <FormField label="جنسیت">
          <select className="dc-select" value={form.sex} onChange={set('sex')}>
            <option value="زن">زن</option>
            <option value="مرد">مرد</option>
          </select>
        </FormField>
        <FormField label="شغل">
          <input className="dc-input" value={form.job} onChange={set('job')} />
        </FormField>
        <FormField label="بیمه">
          <select className="dc-select" value={form.insurance} onChange={set('insurance')}>
            <option value="آزاد / بدون بیمه">آزاد / بدون بیمه</option>
            {insurers.map((i) => (
              <option key={i.id} value={i.name}>{i.name}{i.type === 'basic' ? ' (پایه)' : ' (تکمیلی)'}</option>
            ))}
          </select>
        </FormField>
        {form.insurance !== 'آزاد / بدون بیمه' && (
          <>
            <FormField label="شماره بیمه / دفترچه">
              <input className="dc-input" value={form.insuranceNumber} onChange={set('insuranceNumber')} />
            </FormField>
            <FormField label="اعتبار دفترچه">
              <DateField value={form.insuranceExpiry} onChange={setDate('insuranceExpiry')} placeholder="انتخاب تاریخ اعتبار" />
            </FormField>
            <FormField label={`سقف بیمهٔ سالانه این بیمار (${moneyUnit()})`}>
              <input
                className="dc-input"
                value={form.insuranceCeiling}
                onChange={set('insuranceCeiling')}
                inputMode="numeric"
                placeholder={selectedCeiling > 0 ? `خالی = پیش‌فرض بیمه (${fmtMoney(selectedCeiling)})` : 'خالی = بدون سقف'}
              />
            </FormField>
          </>
        )}
        <FormField label="معرف">
          <input className="dc-input" value={form.referrer} onChange={set('referrer')} />
        </FormField>
        <FormField label="آدرس">
          <textarea className="dc-textarea" value={form.address} onChange={set('address')} />
        </FormField>
        <FormField label="یادداشت">
          <textarea className="dc-textarea" value={form.note} onChange={set('note')} />
        </FormField>
      </form>
    </Modal>
  );
}
