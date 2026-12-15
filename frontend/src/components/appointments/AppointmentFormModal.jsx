import { useEffect, useMemo, useState } from 'react';
import { appointmentsApi, staffApi } from '../../api/resources.js';
import { useResource } from '../../api/useResource.js';
import { patientResource } from '../../api/patientResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import { addDays, dateInfo, isoToDate, todayIso } from '../../utils/jalaliClient.js';
import { toEnDigits } from '../../utils/format.js';

// 24-hour time as two selects rather than a native <input type=time>: the native
// picker renders in the OS locale (often 12-hour AM/PM, wrong for Iran) and shows
// a --:-- that reads as "already filled". These start genuinely empty and always
// read 24h. 5-minute steps cover clinic scheduling; an off-step edit value is
// added so an existing appointment is never silently changed.
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));

export default function AppointmentFormModal({ appt, defaultDate, onClose, onSaved }) {
  const { showError } = useToast();
  const editing = !!appt;
  const baseDate = appt?.date || defaultDate || todayIso();
  // RULES.md #6: the patient roster comes from the shared query cache, not a
  // fetch per modal open — the error is toasted here, the hook just surfaces it.
  const { data: patientsData, error: patientsError } = useResource(patientResource);
  const patients = patientsData || [];
  const [patientId, setPatientId] = useState(appt?.patientId ? String(appt.patientId) : '');
  const [date, setDate] = useState(baseDate);
  const [[hour, minute], setHM] = useState(() => {
    const m = toEnDigits(appt?.time || '').match(/^(\d{1,2}):(\d{2})$/);
    return m ? [m[1].padStart(2, '0'), m[2]] : ['', ''];
  });
  const minuteOptions = minute && !MINUTES.includes(minute) ? [...MINUTES, minute].sort() : MINUTES;
  const [treatment, setTreatment] = useState(appt?.treatment || '');
  const [doctors, setDoctors] = useState([]);
  const [doctorId, setDoctorId] = useState(appt?.doctorId ? String(appt.doctorId) : '');
  const [doctor, setDoctor] = useState(editing && !appt.doctorId ? appt.doctor || '' : '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  // A window of days around the base date so past/other days are bookable
  // and the current day is always present in the list.
  const days = useMemo(() => {
    const start = addDays(baseDate, -21);
    const today = todayIso();
    return Array.from({ length: 60 }, (_, i) => {
      const info = dateInfo(isoToDate(addDays(start, i)));
      return { ...info, isToday: info.iso === today };
    });
  }, [baseDate]);

  useEffect(() => {
    staffApi.doctors().then(setDoctors).catch(showError);
  }, []);
  useEffect(() => {
    if (patientsError) showError(patientsError);
  }, [patientsError]);

  const submit = async (e) => {
    e.preventDefault();
    if (!patientId) { setError('بیمار را انتخاب کنید.'); return; }
    if (!hour || !minute) { setError('ساعت نوبت را کامل انتخاب کنید.'); return; }
    setBusy(true);
    const time = `${hour}:${minute}`;
    const payload = { patientId, date, time, treatment: treatment.trim() || 'معاینه', doctorId: doctorId || null, doctor: doctor.trim() };
    try {
      if (editing) await appointmentsApi.update(appt.id, payload);
      else await appointmentsApi.create(payload);
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={editing ? 'ویرایش نوبت' : 'ثبت نوبت جدید'}
      onClose={onClose}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>{editing ? 'ذخیره' : 'ثبت'}</button>
        </>
      }
    >
      <form onSubmit={submit}>
        <FormField label="بیمار" error={error}>
          <select className="dc-select" value={patientId} onChange={(e) => setPatientId(e.target.value)}>
            <option value="">— انتخاب بیمار —</option>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>{p.name} — {p.code}</option>
            ))}
          </select>
        </FormField>
        <FormField label="روز">
          <select className="dc-select" value={date} onChange={(e) => setDate(e.target.value)}>
            {days.map((d) => (
              <option key={d.iso} value={d.iso}>
                {d.weekday} — {d.display}{d.isToday ? ' (امروز)' : ''}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="ساعت نوبت">
          <div className="dc-time-picker">
            <select className="dc-select" value={hour} onChange={(e) => setHM([e.target.value, minute])} aria-label="ساعت">
              <option value="">ساعت</option>
              {HOURS.map((h) => <option key={h} value={h}>{h}</option>)}
            </select>
            <span className="dc-time-colon">:</span>
            <select className="dc-select" value={minute} onChange={(e) => setHM([hour, e.target.value])} aria-label="دقیقه">
              <option value="">دقیقه</option>
              {minuteOptions.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
        </FormField>
        <FormField label="نوع درمان">
          <input className="dc-input" value={treatment} onChange={(e) => setTreatment(e.target.value)} placeholder="معاینه" />
        </FormField>
        <FormField label="پزشک">
          {doctors.length > 0 ? (
            <select className="dc-select" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
              <option value="">— انتخاب پزشک —</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>{d.name}{d.role ? ` (${d.role})` : ''}</option>
              ))}
            </select>
          ) : (
            <input className="dc-input" value={doctor} onChange={(e) => setDoctor(e.target.value)} placeholder="دکتر احمدی" />
          )}
        </FormField>
      </form>
    </Modal>
  );
}
