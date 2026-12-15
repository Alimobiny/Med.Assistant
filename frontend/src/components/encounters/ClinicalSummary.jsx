import { useEffect, useRef, useState } from 'react';
import { medicalHistoryApi } from '../../api/resources.js';
import { toFaDigits } from '../../utils/format.js';
import Icon from '../common/Icon.jsx';
import {
  PM_GROUPS, MED_KINDS, ALLERGY_CATEGORIES, ALLERGY_REACTIONS, SEVERITIES,
  PREGNANCY_STATUS, HISTORY_SOURCE, HISTORY_RELIABILITY,
} from '../../utils/medicalHistoryOptions.js';
import './ClinicalSummary.css';

// «خلاصهٔ بالینی بیمار» — a READ-ONLY digest of the structured medical
// history, shown while the physician documents a visit. It always reads from
// the single source of truth (GET /api/patients/:id/medical-history) — editing
// stays in the شرح حال tab, so no duplicate copy of the data is ever created.
//
// Three-way honesty per section: recorded positives / an EXPLICIT negative the
// patient or clinician stated («ثبت صریح») / not recorded yet («ثبت نشده» —
// never displayed as a medical negative). The footer shows the history's
// source, reliability and last-update stamp, or states the limitation when
// none exists.

const PM_LABELS = new Map(PM_GROUPS.flatMap((g) => g.items.map((i) => [i.key, i.label])));
const MED_KIND_LABELS = new Map(MED_KINDS.map((k) => [k.key, k.label]));
const ALG_CAT_LABELS = new Map(ALLERGY_CATEGORIES.map((k) => [k.key, k.label]));
const ALG_REACT_LABELS = new Map(ALLERGY_REACTIONS.map((k) => [k.key, k.label]));
const SEV_LABELS = new Map(SEVERITIES.map((k) => [k.key, k.label]));
const PREG_LABELS = new Map(PREGNANCY_STATUS.map((k) => [k.key, k.label]));
const SRC_LABELS = new Map(HISTORY_SOURCE.map((k) => [k.key, k.label]));
const REL_LABELS = new Map(HISTORY_RELIABILITY.map((k) => [k.key, k.label]));

function stampLabel(stamp) {
  return stamp?.date ? (stamp.time ? `${stamp.date} - ${stamp.time}` : stamp.date) : null;
}

function Row({ label, tone, children }) {
  return (
    <div className="dc-cs-row">
      <span className="dc-cs-label">{label}</span>
      <span className={`dc-cs-value dc-cs-value--${tone}`}>{children}</span>
    </div>
  );
}

// 036 «علائم حیاتی» — the visit's recorded measurements as NEUTRAL chips:
// number + unit, nothing more. Doctrine: the software never interprets a
// measurement — no range is evaluated here, no chip is colored high/low and
// no value is compared against a threshold; «118/76» is a recorded fact, not
// a finding. Blood pressure is one chip because it is one measurement.
// Numbers flow through toFaDigits like every other numeric display in the
// app (today a passthrough to Latin digits — the trends use the same call, so
// the chip idiom stays in step if that decision ever changes).
const VITAL_CHIP_DEFS = [
  {
    label: 'فشار خون',
    unit: 'mmHg',
    text: (v) => (v.bpSys !== undefined || v.bpDia !== undefined
      ? `${toFaDigits(v.bpSys ?? '؟')}/${toFaDigits(v.bpDia ?? '؟')}`
      : null),
  },
  { label: 'نبض', unit: 'ضربان در دقیقه', text: (v) => (typeof v.hr === 'number' ? toFaDigits(v.hr) : null) },
  { label: 'تنفس', unit: 'در دقیقه', text: (v) => (typeof v.rr === 'number' ? toFaDigits(v.rr) : null) },
  { label: 'دما', unit: 'درجهٔ سلسیوس', text: (v) => (typeof v.temp === 'number' ? toFaDigits(v.temp) : null) },
  { label: 'SpO2', unit: 'درصد', text: (v) => (typeof v.spo2 === 'number' ? toFaDigits(v.spo2) : null) },
  { label: 'شدت درد', unit: 'از ۱۰', text: (v) => (typeof v.pain === 'number' ? toFaDigits(v.pain) : null) },
];

function VitalsBadges({ vitals }) {
  if (!vitals || typeof vitals !== 'object') return null;
  const chips = VITAL_CHIP_DEFS.map((def) => {
    const text = def.text(vitals);
    return text === null ? null : (
      <span key={def.label} className="dc-cs-chip">{def.label}: {text} {def.unit}</span>
    );
  });
  if (vitals.note) chips.push(<span key="note" className="dc-cs-chip">یادداشت: {vitals.note}</span>);
  if (chips.every((c) => c === null)) return null;
  return <div className="dc-cs-vitals">{chips}</div>;
}

export default function ClinicalSummary({ patientId, vitals = null, defaultOpen = false, showHint }) {
  const [doc, setDoc] = useState(undefined); // undefined = loading, null = none
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(defaultOpen);
  const liveId = useRef(patientId);
  liveId.current = patientId;

  const load = () => {
    setError(null);
    medicalHistoryApi
      .get(patientId)
      .then((res) => {
        if (String(patientId) !== String(liveId.current)) return;
        setDoc(res.data ? res : null);
      })
      .catch((err) => {
        if (String(patientId) === String(liveId.current)) setError(err);
      });
  };
  useEffect(() => { setDoc(undefined); load(); }, [patientId]);

  // The vitals chips belong to the VISIT, not to the history below — they stay
  // visible while the history is still loading (or even when none exists).
  if (error) {
    return (
      <>
        <VitalsBadges vitals={vitals} />
        <div className="dc-cs dc-cs--limited">
          <Icon name="error" /> خلاصهٔ شرح حال بارگذاری نشد ({error.message || 'خطای ارتباط'}) — مسیر معتبر ویرایش: تب «شرح حال پزشکی».
        </div>
      </>
    );
  }

  if (doc === undefined) {
    return (
      <>
        <VitalsBadges vitals={vitals} />
        <div className="dc-cs dc-cs--limited">در حال بارگذاری خلاصهٔ شرح حال…</div>
      </>
    );
  }

  if (doc === null) {
    return (
      <>
        <VitalsBadges vitals={vitals} />
        <div className="dc-cs dc-cs--limited">
          <Icon name="info" /> شرح حال ساختاریافته‌ای برای این بیمار ثبت نشده است — پاسخ ثبت‌نشده به معنای پاسخ منفی نیست. تکمیل از تب «شرح حال پزشکی» پرونده.
          {showHint}
        </div>
      </>
    );
  }

  const d = doc.data;
  const historyStamp = doc.updatedAt;
  const alg = d.allergies || {};
  const med = d.medications || {};
  const pm = d.pastMedical || {};
  const meta = d.historyMeta || {};
  const wh = d.womensHealth || {};

  return (
    <>
      <VitalsBadges vitals={vitals} />
      <div className="dc-cs">
      <button type="button" className="dc-cs-head" onClick={() => setOpen((o) => !o)}>
        <Icon name="clinical_notes" />
        <strong>خلاصهٔ شرح‌حال بیمار (فقط‌خواندنی — ویرایش از تب شرح حال)</strong>
        <Icon name={open ? 'expand_less' : 'expand_more'} className="dc-cs-caret" />
      </button>
      {open && (
        <div className="dc-cs-body">
          {alg.status === 'has' ? (
            <Row label="آلرژی" tone="danger">
              {alg.entries.map((a, i) => (
                <span key={i} className="dc-cs-chip dc-cs-chip--danger">
                  {a.allergen}
                  {a.reaction ? ` (${ALG_REACT_LABELS.get(a.reaction) || a.reaction})` : ''}
                  {a.severity ? ` — ${SEV_LABELS.get(a.severity) || a.severity}` : ''}
                </span>
              ))}
            </Row>
          ) : (
            <Row label="آلرژی" tone={alg.status === 'none' ? 'ok' : 'muted'}>
              {alg.status === 'none' ? 'بدون آلرژی شناخته‌شده (ثبت صریح)' : alg.status === 'unclear' ? 'نامشخص' : alg.status === 'not_asked' ? 'پرسیده نشده' : 'ثبت نشده'}
            </Row>
          )}

          {med.status === 'yes' ? (
            <Row label="داروها">
              {med.entries.map((m, i) => (
                <span key={i} className="dc-cs-chip">
                  {m.name}{m.dose ? ` ${m.dose}` : ''}{m.frequency ? `، ${m.frequency}` : ''}
                  {m.kind ? ` (${MED_KIND_LABELS.get(m.kind) || m.kind})` : ''}
                </span>
              ))}
            </Row>
          ) : (
            <Row label="داروها" tone={med.status === 'no' ? 'ok' : 'muted'}>
              {med.status === 'no' ? 'بدون داروی مصرفی (ثبت صریح)' : med.status === 'unclear' ? 'نامشخص' : 'ثبت نشده'}
            </Row>
          )}

          {pm.items?.length > 0 ? (
            <Row label="سوابق پزشکی">
              {pm.items.map((k) => (
                <span key={k} className="dc-cs-chip">{PM_LABELS.get(k) || k}</span>
              ))}
            </Row>
          ) : (
            <Row label="سوابق پزشکی" tone={pm.noneKnown ? 'ok' : 'muted'}>
              {pm.noneKnown ? 'هیچ‌کدام شناخته‌شده نیست (ثبت صریح)' : pm.unclear ? 'نامشخص' : 'ثبت نشده'}
            </Row>
          )}

          {wh.pregnancyStatus && (
            <Row label="بارداری (حساس)" tone="warn">
              {PREG_LABELS.get(wh.pregnancyStatus) || wh.pregnancyStatus}{wh.lmpApprox ? ` — آخرین قاعدگی: ${wh.lmpApprox}` : ''}
            </Row>
          )}

          <div className="dc-cs-foot">
            <Icon name="schedule" />
            {stampLabel(historyStamp)
              ? `آخرین به‌روزرسانی شرح حال: ${stampLabel(historyStamp)}`
              : 'زمان آخرین به‌روزرسانی شرح حال در دسترس نیست — اطلاعات ممکن است قدیمی باشند'}
            {meta.source && ` · منبع: ${SRC_LABELS.get(meta.source) || meta.source}`}
            {meta.reliability && ` · اعتبار: ${REL_LABELS.get(meta.reliability) || meta.reliability}`}
            {!meta.reliability && ' · اعتبار اطلاعات ارزیابی نشده'}
          </div>
        </div>
      )}
      </div>
    </>
  );
}
