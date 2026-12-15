import { useEffect, useState } from 'react';
import { patientsApi, encountersApi, labFollowupApi } from '../../../api/resources.js';
import { useToast } from '../../../context/ToastContext.jsx';
import PrintLetterhead, {
  hasPrintValue, PrintDocPanel, PrintFooter, PrintPatientFields, PrintSignature,
} from '../../common/PrintLetterhead.jsx';
import { displayDate, isoToJalaliInput } from '../../../utils/jalaliClient.js';
import { toFaDigits } from '../../../utils/format.js';
import {
  formatLabValue, formatRefRange, LAB_FLAG_LABEL, LAB_DOCTRINE_NOTE,
} from '../../lab-followup/prints/labPrintFormat.js';

// «خلاصهٔ پرونده» — a one-page case summary from the patient record:
// demographics (identity allow-list — no contact details, insurance or
// balances), the recorded conditions / medications / allergies, the LAST
// visit (chief complaint + vitals) and the latest numeric lab result per
// test. On open it reads the three existing endpoints (VisitsTab pattern):
// GET /patients/:id, GET /encounters?patientId=, GET /lab-followup/trends.
// Each section settles on its own — a failed read is toasted and its section
// says so honestly; the sheet becomes printable once all three settled.
//
// Doctrine (the same rule as ClinicalSummary / VitalsTrendSection / the lab
// trends): recorded values only. An empty list reads «ثبت نشده» — never a
// medical negative — vitals are printed as numbers + units with no verdict,
// and the only «غیرطبیعی» is the clinician's manual lab flag.

const VITALS = [
  {
    label: 'فشار خون',
    text: (v) =>
      typeof v.bpSys === 'number' || typeof v.bpDia === 'number' ? `${v.bpSys ?? '؟'}/${v.bpDia ?? '؟'} mmHg` : null,
  },
  { label: 'نبض', text: (v) => (typeof v.hr === 'number' ? `${toFaDigits(v.hr)} در دقیقه` : null) },
  { label: 'تنفس', text: (v) => (typeof v.rr === 'number' ? `${toFaDigits(v.rr)} در دقیقه` : null) },
  { label: 'دما', text: (v) => (typeof v.temp === 'number' ? `${toFaDigits(v.temp)} درجهٔ سلسیوس` : null) },
  { label: 'SpO2', text: (v) => (typeof v.spo2 === 'number' ? `${toFaDigits(v.spo2)} درصد` : null) },
  { label: 'شدت درد', text: (v) => (typeof v.pain === 'number' ? `${toFaDigits(v.pain)} از ۱۰` : null) },
];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// The record lists arrive as [{ id, value }] (serialize.js); plain strings
// are tolerated too.
function valuesOf(list) {
  return (Array.isArray(list) ? list : [])
    .map((x) => (typeof x === 'string' ? x : x?.value))
    .filter(hasPrintValue);
}

// List rows come date-DESC already; re-sorting keeps «last» honest anyway.
function latestEncounter(rows) {
  return [...rows].sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1))[0] || null;
}

// One row per trend: its latest NUMERIC point (points are ascending by date).
function latestLabRows(trends) {
  return trends
    .map((t) => {
      const numeric = (t.points || []).filter((p) => typeof p?.valueNum === 'number');
      const last = numeric[numeric.length - 1];
      return last ? { ...last, title: t.title, unit: t.unit } : null;
    })
    .filter(Boolean);
}

function labDate(iso) {
  if (!iso) return '—';
  return ISO_DATE.test(iso) ? displayDate(isoToJalaliInput(iso)) : iso;
}

function ValueList({ values }) {
  if (values.length === 0) return <p className="dc-doc-muted">ثبت نشده</p>;
  return (
    <ul className="dc-doc-list">
      {values.map((v, i) => (
        <li key={`${v}-${i}`}>{v}</li>
      ))}
    </ul>
  );
}

function SectionState({ value, children }) {
  if (value === undefined) return <p className="dc-doc-muted">در حال بارگذاری…</p>;
  if (value === null) return <p className="dc-doc-muted">در دسترس نیست (خطا در دریافت اطلاعات)</p>;
  return children;
}

function VitalsLine({ vitals }) {
  const items = vitals && typeof vitals === 'object'
    ? VITALS.map((d) => ({ label: d.label, text: d.text(vitals) })).filter((x) => x.text !== null)
    : [];
  if (hasPrintValue(vitals?.note)) items.push({ label: 'یادداشت', text: vitals.note });
  if (items.length === 0) return <p className="dc-doc-muted">علائم حیاتی در این ویزیت ثبت نشده است.</p>;
  return (
    <div className="dc-doc-fields dc-pt-summary-vitals">
      {items.map((x) => (
        <span key={x.label}>
          {x.label}: <strong>{x.text}</strong>
        </span>
      ))}
    </div>
  );
}

function CaseSummaryBody({ patient, encounters, trends }) {
  const last = Array.isArray(encounters) ? latestEncounter(encounters) : null;
  const labs = Array.isArray(trends) ? latestLabRows(trends) : [];

  return (
    <>
      <PrintLetterhead title="خلاصهٔ پرونده" />
      <PrintPatientFields patient={patient} fields={['name', 'code', 'sex', 'age', 'birthDate', 'nationalId']} />

      <h4 className="dc-doc-section-title">مشکلات فعال / بیماری‌های زمینه‌ای</h4>
      <ValueList values={valuesOf(patient.conditions)} />
      <h4 className="dc-doc-section-title">داروهای مصرفی</h4>
      <ValueList values={valuesOf(patient.medications)} />
      <h4 className="dc-doc-section-title">حساسیت‌ها</h4>
      <ValueList values={valuesOf(patient.allergies)} />

      <h4 className="dc-doc-section-title">آخرین ویزیت</h4>
      <SectionState value={encounters}>
        {!last ? (
          <p className="dc-doc-muted">ویزیتی ثبت نشده است.</p>
        ) : (
          <div className="dc-pt-summary-visit">
            <div className="dc-doc-fields">
              <span>
                تاریخ ویزیت: <strong>{displayDate(last.dateDisplay) || '—'}{last.time ? ` — ${last.time}` : ''}</strong>
              </span>
              <span>
                شکایت اصلی: <strong>{hasPrintValue(last.chiefComplaint) ? last.chiefComplaint : 'ثبت نشده'}</strong>
              </span>
            </div>
            <VitalsLine vitals={last.vitals} />
          </div>
        )}
      </SectionState>

      <h4 className="dc-doc-section-title">آخرین نتایج عددی آزمایش</h4>
      <SectionState value={trends}>
        {labs.length === 0 ? (
          <p className="dc-doc-muted">نتیجهٔ عددی ثبت نشده است.</p>
        ) : (
          <table className="dc-table dc-pt-summary-labs">
            <thead>
              <tr>
                <th>آزمایش</th>
                <th>آخرین مقدار</th>
                <th>محدودهٔ مرجع</th>
                <th>علامت پزشک</th>
                <th>تاریخ</th>
              </tr>
            </thead>
            <tbody>
              {labs.map((l, i) => (
                <tr key={`${l.title}-${i}`}>
                  <td>{l.title}</td>
                  <td>{formatLabValue(l.valueNum, l.unit)}</td>
                  <td>{formatRefRange(l.refLow, l.refHigh)}</td>
                  {/* The clinician's manual flag only — never derived from the range. */}
                  <td>{l.isAbnormal === true && <span className="dc-doc-flag">{LAB_FLAG_LABEL}</span>}</td>
                  <td>{labDate(l.date)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </SectionState>
      <p className="dc-doc-note">
        {LAB_DOCTRINE_NOTE} علائم حیاتی همان‌گونه که ثبت شده‌اند آمده‌اند و تفسیر نمی‌شوند.
      </p>

      <PrintSignature label="پزشک معالج:" />
      <PrintFooter />
    </>
  );
}

export default function CaseSummaryPrint({ patient, onClose }) {
  const { showError } = useToast();
  // undefined = loading, null = the read failed, else the payload.
  const [detail, setDetail] = useState(undefined);
  const [encounters, setEncounters] = useState(undefined);
  const [trends, setTrends] = useState(undefined);

  useEffect(() => {
    let live = true;
    const settle = (setter, shape) => [
      (body) => { if (live) setter(shape(body)); },
      (err) => {
        if (!live) return;
        setter(null);
        showError(err);
      },
    ];
    setDetail(undefined);
    setEncounters(undefined);
    setTrends(undefined);
    patientsApi.get(patient.id).then(...settle(setDetail, (p) => p || null));
    encountersApi.list({ patientId: patient.id }).then(...settle(setEncounters, (rows) => (Array.isArray(rows) ? rows : [])));
    labFollowupApi.trends(patient.id).then(...settle(setTrends, (body) => (Array.isArray(body?.trends) ? body.trends : [])));
    return () => { live = false; };
  }, [patient.id]);

  const loading = detail === undefined || encounters === undefined || trends === undefined;

  return (
    <PrintDocPanel
      title="خلاصهٔ پرونده"
      printLabel="چاپ خلاصهٔ پرونده"
      canPrint={!loading}
      printHint="اطلاعات پرونده در حال بارگذاری است"
      onClose={onClose}
      sheetClassName="dc-pt-summary-sheet"
    >
      {/* Fresh demographics/lists when the re-read succeeded; otherwise the
          record already on screen (the same endpoint, read moments ago). */}
      <CaseSummaryBody patient={detail || patient} encounters={encounters} trends={trends} />
    </PrintDocPanel>
  );
}
