import Icon from '../common/Icon.jsx';
import TrendChart from '../lab-followup/TrendChart.jsx';
import { toFaDigits } from '../../utils/format.js';

// «روند علائم حیاتی» — mini per-vital trend charts inside the patient
// record's visits tab, drawn from the SAME encounter list the timeline uses:
// each row's optional `vitals` object (migration 036) contributes one point
// per vital type, dated by the visit. No extra request is made.
//
// Doctrine (blueprint §5, the same rule the lab trends follow): the software
// ORGANIZES what the clinician recorded, never interprets it. Vital signs
// have NO reference range in this app — every point is synthesized with
// isAbnormal:false (neutral accent dot, no ReferenceArea/band), because
// flagging a temperature or a pressure as «high» would be a clinical
// inference that belongs to the physician, not the chart. A vital type needs
// ≥2 recorded points before a chart appears at all; one measurement is a
// fact on its visit, not a trend — and with no chartable series the whole
// block (header included) vanishes, keeping the tab exactly as it was.

const VITAL_SERIES = [
  { key: 'bpSys', title: 'فشار خون سیستولیک', unit: 'mmHg' },
  { key: 'bpDia', title: 'فشار خون دیاستولیک', unit: 'mmHg' },
  { key: 'hr', title: 'نبض', unit: 'ضربان/دقیقه' },
  { key: 'rr', title: 'تنفس', unit: 'در دقیقه' },
  { key: 'temp', title: 'دما', unit: '°C' },
  { key: 'spo2', title: 'اشباع اکسیژن (SpO2)', unit: '٪' },
  { key: 'pain', title: 'شدت درد', unit: 'از ۱۰' },
];

export default function VitalsTrendSection({ encounters }) {
  const rows = Array.isArray(encounters) ? encounters : [];
  const series = VITAL_SERIES.map(({ key, title, unit }) => {
    // List rows arrive date-DESC (the timeline order); TrendChart plots an
    // ascending axis, so points are re-sorted by date, id breaking ties.
    const points = rows
      .filter((e) => e?.date && typeof e?.vitals?.[key] === 'number' && Number.isFinite(e.vitals[key]))
      .sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1))
      .map((e) => ({ date: e.date, valueNum: e.vitals[key], isAbnormal: false }));
    return { title, unit, points };
  }).filter((s) => s.points.length >= 2);

  if (series.length === 0) return null;

  return (
    <>
      <h4 style={{ marginTop: 16 }}><Icon name="monitor_heart" /> روند علائم حیاتی</h4>
      <div className="dc-visits-trends">
        {series.map((s) => {
          const last = s.points[s.points.length - 1];
          return (
            <div key={s.title} className="dc-visits-trend">
              <div className="dc-visits-trend-head">
                <strong>{s.title}</strong>
                {s.unit && <span className="dc-badge dc-badge--muted">{s.unit}</span>}
                {/* Neutral by doctrine: the last VALUE, never a colored verdict. */}
                <span className="dc-badge dc-badge--muted">
                  آخرین: {toFaDigits(last.valueNum)}{s.unit ? ` ${s.unit}` : ''}
                </span>
              </div>
              <TrendChart trend={s} />
            </div>
          );
        })}
      </div>
    </>
  );
}
