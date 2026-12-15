import { useEffect, useRef, useState } from 'react';
import { encountersApi, staffApi } from '../../api/resources.js';
import { useResource } from '../../api/useResource.js';
import { patientResource } from '../../api/patientResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import DateField from '../common/DateField.jsx';
import PhrasePicker from '../common/PhrasePicker.jsx';
import ClinicalSummary from './ClinicalSummary.jsx';
import { jalaliOf, todayIso } from '../../utils/jalaliClient.js';
import { toEnDigits } from '../../utils/format.js';
import { ENCOUNTER_STATUS } from '../../utils/constants.js';

// 24-hour time as two selects rather than a native <input type=time> — same
// reason as the appointment form: the native picker renders in the OS locale
// (often 12-hour AM/PM) and its placeholder reads as "already filled".
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));

// 036 «علائم حیاتی» — the compact input group below. Recording a number is
// documentation ONLY: the app never interprets a measurement (no high/low
// coloring, no flags — the doctrine the backend ranges mirror as typo guards).
// Field order mirrors the printed vitals strip: pressure, pulse, respiration,
// temperature, SpO2, pain. Each field shows its own tiny label + unit
// (P1-4 — a placeholder alone is not a label); the placeholder stays an
// EXAMPLE value only.
const VITALS_FIELDS = [
  { key: 'bpSys', label: 'فشار خون سیستولیک', mini: 'سیستول', unit: 'mmHg', placeholder: '120' },
  { key: 'bpDia', label: 'فشار خون دیاستولیک', mini: 'دیاستول', unit: 'mmHg', placeholder: '80' },
  { key: 'hr', label: 'نبض', mini: 'نبض', unit: 'bpm', placeholder: '72' },
  { key: 'rr', label: 'تنفس', mini: 'تنفس', unit: 'در دقیقه', placeholder: '16' },
  { key: 'temp', label: 'دما (درجهٔ سلسیوس)', mini: 'دما', unit: '°C', placeholder: '37' },
  { key: 'spo2', label: 'اشباع اکسیژن (درصد)', mini: 'SpO2', unit: '٪', placeholder: '98' },
  { key: 'pain', label: 'شدت درد (۰ تا ۱۰)', mini: 'درد', unit: '۰-۱۰', placeholder: '5' },
];

// Numeric vitals accept Persian or Latin digits and decimals — the exact
// parseLabNumber pattern from the lab result form. Empty stays empty (nothing
// is sent); a non-empty value that is not a number is refused client-side.
function parseVitalNumber(raw) {
  const s = toEnDigits(raw).trim().replace(/٫/g, '.').replace(/,/g, '.');
  if (!s) return { empty: true };
  const n = Number(s);
  return Number.isFinite(n) ? { value: n } : { invalid: true };
}

export default function EncounterFormModal({ encounter, fixedPatient, onClose, onSaved }) {
  const { showError } = useToast();
  const editing = !!encounter?.id;
  // RULES.md #6: the roster comes from the shared query cache — and only for a
  // fresh standalone visit; fixed-patient opens and edits never showed a
  // picker, so they never fetch (enabled=false keeps the old guard's contract).
  const { data: patientsData, error: patientsError } = useResource(patientResource, {
    enabled: !fixedPatient && !editing,
  });
  const patients = patientsData || [];
  const [patientId, setPatientId] = useState(
    fixedPatient ? String(fixedPatient.id) : encounter?.patientId ? String(encounter.patientId) : ''
  );
  const [date, setDate] = useState(encounter?.date || todayIso());
  const [[hour, minute], setHM] = useState(() => {
    const m = toEnDigits(encounter?.time || '').match(/^(\d{1,2}):(\d{2})$/);
    return m ? [m[1].padStart(2, '0'), m[2]] : ['', ''];
  });
  const [complaint, setComplaint] = useState(encounter?.chiefComplaint || '');
  const [note, setNote] = useState(encounter?.clinicalNote || '');
  const [examFindings, setExamFindings] = useState(encounter?.examFindings || '');
  const [assessment, setAssessment] = useState(encounter?.assessment || '');
  const [plan, setPlan] = useState(encounter?.plan || '');
  const [followUp, setFollowUp] = useState(encounter?.followUp || '');
  const [doctors, setDoctors] = useState([]);
  const [doctorId, setDoctorId] = useState(encounter?.doctorId ? String(encounter.doctorId) : '');
  const [status, setStatus] = useState(encounter?.status || 'draft');
  const [vitals, setVitals] = useState(() => {
    // Saved values arrive as numbers — the inputs keep them as text so the
    // clinician can edit them like any other field.
    const v = encounter?.vitals || {};
    const init = { note: v.note || '' };
    for (const { key } of VITALS_FIELDS) init[key] = v[key] !== undefined && v[key] !== null ? String(v[key]) : '';
    return init;
  });
  const [vitalsError, setVitalsError] = useState(null);
  // P1-5: submit problems surface AT their field — { patient, complaint, date }.
  const [fieldErrors, setFieldErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const jy = jalaliOf(todayIso()).jy;

  // «عبارات پرکاربرد» — one picker in the header targets the LAST-FOCUSED of
  // the clinical text fields (default: assessment, the field clinicians seed
  // from snippets most). One picker instead of five keeps the form quiet; the
  // remembered element survives the picker click itself (focus moves to the
  // popover, but we track the element, not document.activeElement).
  const complaintRef = useRef(null);
  // P1-5: scroll targets for the first field-level submit error.
  const patientRef = useRef(null);
  const dateRef = useRef(null);
  const examRef = useRef(null);
  const assessmentRef = useRef(null);
  const planRef = useRef(null);
  const followUpRef = useRef(null);
  const lastFocused = useRef(null);
  const trackFocus = (ref) => () => { lastFocused.current = ref.current; };

  useEffect(() => {
    // From the patient record the visit is already bound to one patient; the
    // standalone screen keeps the conscious selection (no auto-pick). A saved
    // visit keeps its bound patient too (OD-S11-02): the edit form shows the
    // name read-only, so the patient list is only needed for a fresh visit.
    if (!fixedPatient) staffApi.doctors().then(setDoctors).catch(showError);
  }, []);
  useEffect(() => {
    if (patientsError) showError(patientsError);
  }, [patientsError]);

  const submit = async () => {
    // P1-5: validation problems render UNDER their own field, and the first
    // one is scrolled into view so it cannot hide below the fold.
    const errs = {};
    if (!editing && !patientId) errs.patient = 'بیمار را انتخاب کنید.';
    if (!complaint.trim()) errs.complaint = 'شکایت اصلی را بنویسید.';
    if (!date) errs.date = 'تاریخ ویزیت را انتخاب کنید.';
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      const firstEl = errs.patient ? patientRef.current : errs.complaint ? complaintRef.current : dateRef.current;
      firstEl?.scrollIntoView?.({ block: 'center' });
      return;
    }
    setFieldErrors({});
    // Only parsed numbers ride along — an empty field was never a measurement.
    // The backend re-checks every value (ranges, dia<sys); this gate only
    // refuses non-numeric text before it can become a wrong request.
    const parsedVitals = {};
    for (const { key, label } of VITALS_FIELDS) {
      const r = parseVitalNumber(vitals[key]);
      if (r.invalid) { setVitalsError(`${label} باید عدد باشد (مثلاً 72).`); return; }
      if (r.value !== undefined) parsedVitals[key] = r.value;
    }
    if (vitals.note.trim()) parsedVitals.note = vitals.note.trim();
    setVitalsError(null);
    setBusy(true);
    // OD-S11-02: an edit never re-sends the patient identity — the backend
    // rejects a changed patientId, so it stays out of the PUT payload entirely.
    const payload = {
      ...(editing ? {} : { patientId }),
      date,
      time: hour && minute ? `${hour}:${minute}` : '',
      chiefComplaint: complaint.trim(),
      clinicalNote: note.trim(),
      examFindings: examFindings.trim(),
      assessment: assessment.trim(),
      plan: plan.trim(),
      followUp: followUp.trim(),
      doctorId: doctorId || null,
      status,
      // A non-empty group rides along as the object; on EDIT an emptied group
      // sends null explicitly (clearing saved measurements — omitting the key
      // would keep them); on create there is nothing to clear, so no key.
      ...(Object.keys(parsedVitals).length > 0
        ? { vitals: parsedVitals }
        : editing ? { vitals: null } : {}),
    };
    try {
      if (editing) await encountersApi.update(encounter.id, payload);
      else await encountersApi.create(payload);
      onSaved();
    } catch (err) {
      showError(err);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={editing ? 'ویرایش ویزیت' : 'ثبت ویزیت جدید'}
      onClose={onClose}
      width={640}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>{editing ? 'ذخیره' : 'ثبت ویزیت'}</button>
        </>
      }
    >
      {patientId ? <ClinicalSummary patientId={patientId} vitals={encounter?.vitals || null} /> : null}
      {fixedPatient ? (
        <div ref={patientRef}>
          <FormField label="بیمار" error={fieldErrors.patient}>
            <input className="dc-input" value={`${fixedPatient.name} — ${fixedPatient.code}`} disabled readOnly />
          </FormField>
        </div>
      ) : editing ? (
        // OD-S11-02: the patient of a saved visit never changes (the backend
        // rejects it with 400 too) — show the bound name read-only, no picker.
        <div ref={patientRef}>
          <FormField label="بیمار" error={fieldErrors.patient}>
            <input
              className="dc-input"
              value={[encounter?.patientName, encounter?.patientCode].filter(Boolean).join(' — ')}
              disabled
              readOnly
            />
          </FormField>
        </div>
      ) : (
        <div ref={patientRef}>
          <FormField label="بیمار" error={fieldErrors.patient}>
            <select className="dc-select" value={patientId} onChange={(e) => setPatientId(e.target.value)}>
              <option value="">— انتخاب بیمار —</option>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>{p.name} — {p.code}</option>
              ))}
            </select>
          </FormField>
        </div>
      )}
      <div className="dc-enc-form-row" ref={dateRef}>
        <FormField label="تاریخ ویزیت" error={fieldErrors.date}>
          <DateField value={date} onChange={(iso) => setDate(iso || '')} fromYear={jy - 5} toYear={jy + 1} />
        </FormField>
        <FormField label="ساعت (اختیاری)">
          <div className="dc-time-picker">
            <select className="dc-select" value={hour} onChange={(e) => setHM([e.target.value, minute])} aria-label="ساعت">
              <option value="">ساعت</option>
              {HOURS.map((h) => <option key={h} value={h}>{h}</option>)}
            </select>
            <span className="dc-time-colon">:</span>
            <select className="dc-select" value={minute} onChange={(e) => setHM([hour, e.target.value])} aria-label="دقیقه">
              <option value="">دقیقه</option>
              {MINUTES.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
        </FormField>
      </div>
      {/* The single phrase-picker row — the picker inserts into the last
          focused clinical text field (assessment by default). */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <PhrasePicker getTextarea={() => lastFocused.current || assessmentRef.current} />
        <small className="dc-visits-hint">متن عبارت در فیلد آخرین تمرکز درج می‌شود (پیش‌فرض: ارزیابی).</small>
      </div>
      <FormField label="شکایت اصلی" error={fieldErrors.complaint}>
        <input
          ref={complaintRef}
          onFocus={trackFocus(complaintRef)}
          className="dc-input"
          value={complaint}
          onChange={(e) => {
            setComplaint(e.target.value);
            if (fieldErrors.complaint) setFieldErrors((fe) => ({ ...fe, complaint: null }));
          }}
          placeholder="مثلاً: سردرد و تب از دو روز پیش"
          autoFocus
        />
      </FormField>
      <FormField label="شرح حال بیماری فعلی">
        <textarea className="dc-textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="شرح حال، سیر بیماری…" />
      </FormField>
      <FormField label="یافته‌های معاینه">
        <textarea
          ref={examRef}
          onFocus={trackFocus(examRef)}
          className="dc-textarea"
          rows={3}
          value={examFindings}
          onChange={(e) => setExamFindings(e.target.value)}
          placeholder="یافته‌های معاینهٔ فعلی…"
        />
      </FormField>
      {/* 036: the compact vitals strip — every field optional, empty means not
          measured (nothing is sent). Numbers accept Persian/Latin digits. Each
          cell carries its own tiny name + unit so the placeholder can stay an
          example (P1-4). */}
      <FormField label="علائم حیاتی (اختیاری)" error={vitalsError}>
        <div className="dc-enc-vitals" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {VITALS_FIELDS.map(({ key, label, mini, unit, placeholder }) => (
            <label key={key} style={{ flex: '1 1 96px', minWidth: 0 }}>
              <small style={{ display: 'block', fontSize: 11, color: 'var(--text-soft, #5c6f78)', margin: '0 0 2px' }}>
                {mini} <span style={{ opacity: 0.8 }}>({unit})</span>
              </small>
              <input
                className="dc-input"
                inputMode="decimal"
                aria-label={label}
                value={vitals[key]}
                onChange={(e) => setVitals((s) => ({ ...s, [key]: e.target.value }))}
                placeholder={placeholder}
              />
            </label>
          ))}
        </div>
      </FormField>
      <FormField label="یادداشت علائم حیاتی (اختیاری)">
        <input
          className="dc-input"
          maxLength={200}
          value={vitals.note}
          onChange={(e) => setVitals((s) => ({ ...s, note: e.target.value }))}
          placeholder="مثلاً: اندازه‌گیری در حالت استراحت"
        />
      </FormField>
      <FormField label="ارزیابی">
        <textarea
          ref={assessmentRef}
          onFocus={trackFocus(assessmentRef)}
          className="dc-textarea"
          rows={2}
          value={assessment}
          onChange={(e) => setAssessment(e.target.value)}
          placeholder="برداشت بالینی از یافته‌ها"
        />
      </FormField>
      <FormField label="برنامه/اقدام درمانی">
        <textarea
          ref={planRef}
          onFocus={trackFocus(planRef)}
          className="dc-textarea"
          rows={2}
          value={plan}
          onChange={(e) => setPlan(e.target.value)}
          placeholder="اقدام انجام‌شده یا برنامهٔ درمان"
        />
      </FormField>
      <FormField label="پیگیری">
        <textarea
          ref={followUpRef}
          onFocus={trackFocus(followUpRef)}
          className="dc-textarea"
          rows={2}
          value={followUp}
          onChange={(e) => setFollowUp(e.target.value)}
          placeholder="مثلاً: کنترل بعد از یک هفته"
        />
      </FormField>
      <div className="dc-enc-form-row">
        <FormField label="پزشک (اختیاری)">
          <select className="dc-select" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
            <option value="">— انتخاب پزشک —</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>{d.name}{d.role ? ` (${d.role})` : ''}</option>
            ))}
          </select>
        </FormField>
        <FormField label="وضعیت">
          <select className="dc-select" value={status} onChange={(e) => setStatus(e.target.value)}>
            {Object.entries(ENCOUNTER_STATUS).map(([key, cfg]) => (
              <option key={key} value={key}>{cfg.label}</option>
            ))}
          </select>
        </FormField>
      </div>
    </Modal>
  );
}
