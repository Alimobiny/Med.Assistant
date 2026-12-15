import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  ReferenceArea, ReferenceLine,
} from 'recharts';
import { toFaDigits } from '../../utils/format.js';
import { displayDate } from '../../utils/jalaliClient.js';

// «روند آزمایش‌ها» — one analyte's numeric results over time (GET
// /api/lab-followup/trends groups numeric results by request title). The chart
// ORGANIZES what the clinician recorded: red dots are the physician's own
// isAbnormal flag, the shaded band is the recorded reference range — nothing is
// inferred. Points already arrive ascending by date, so the category axis
// simply keeps that order. No numeric points → renders nothing.

const DANGER = 'var(--danger, #cc3d34)';
const ACCENT = 'var(--accent, #0e9aae)';

const dotRenderer = ({ key, cx, cy, payload }) => (
  <circle
    key={key}
    cx={cx}
    cy={cy}
    r={payload?.isAbnormal ? 4 : 3}
    fill={payload?.isAbnormal ? DANGER : ACCENT}
    stroke="var(--cards, #fff)"
    strokeWidth={1}
  />
);

export default function TrendChart({ trend }) {
  const points = (trend?.points || []).filter(
    (p) => p && typeof p.valueNum === 'number' && Number.isFinite(p.valueNum) && p.date
  );
  if (points.length === 0) return null;

  // Points are sorted ascending server-side; index keeps ties stable on the
  // category axis while the tick label shows the calendar-aware date.
  const data = points.map((p, i) => ({ ...p, idx: i, label: displayDate(p.date) }));

  // The reference band uses the LATEST recorded range (today's reference, not
  // a historical one). Y domain covers values + refs so the band is visible.
  const last = points[points.length - 1];
  const refLow = typeof last.refLow === 'number' ? last.refLow : null;
  const refHigh = typeof last.refHigh === 'number' ? last.refHigh : null;
  const nums = data.map((d) => d.valueNum).concat(refLow !== null ? [refLow] : [], refHigh !== null ? [refHigh] : []);
  let lo = Math.min(...nums);
  let hi = Math.max(...nums);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.12;
  const hasBand = refLow !== null && refHigh !== null && refLow < refHigh;

  const unitSuffix = trend.unit ? ` ${trend.unit}` : '';

  return (
    <ResponsiveContainer width="100%" height={220}>
      <LineChart data={data} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border-soft, #eef2f4)" vertical={false} />
        <XAxis
          dataKey="label"
          tick={{ fontSize: 11, fill: 'var(--text-mute, #8a97a0)' }}
          axisLine={false}
          tickLine={false}
          minTickGap={12}
        />
        <YAxis
          orientation="right"
          width={44}
          domain={[lo - pad, hi + pad]}
          tick={{ fontSize: 11, fill: 'var(--text-mute, #8a97a0)' }}
          axisLine={false}
          tickLine={false}
          tickFormatter={toFaDigits}
        />
        <Tooltip
          formatter={(value) => [`${toFaDigits(value)}${unitSuffix}`, trend.title || '']}
          contentStyle={{ background: 'var(--panel, #fff)', border: '1px solid var(--border, #e5ebee)', borderRadius: 10, fontSize: 12, direction: 'rtl' }}
        />
        {hasBand && (
          <ReferenceArea
            y1={refLow}
            y2={refHigh}
            fill="var(--success-bg, #e7f5ec)"
            fillOpacity={0.7}
            strokeOpacity={0}
            ifOverflow="extendDomain"
          />
        )}
        {refLow !== null && !hasBand && (
          <ReferenceLine y={refLow} stroke="var(--success, #2c8a52)" strokeDasharray="4 4" ifOverflow="extendDomain" label={{ value: `کف ${toFaDigits(refLow)}`, position: 'insideBottomRight', fontSize: 10, fill: 'var(--success, #2c8a52)' }} />
        )}
        {refHigh !== null && !hasBand && (
          <ReferenceLine y={refHigh} stroke="var(--success, #2c8a52)" strokeDasharray="4 4" ifOverflow="extendDomain" label={{ value: `سقف ${toFaDigits(refHigh)}`, position: 'insideTopRight', fontSize: 10, fill: 'var(--success, #2c8a52)' }} />
        )}
        <Line
          type="monotone"
          dataKey="valueNum"
          stroke={ACCENT}
          strokeWidth={2}
          dot={dotRenderer}
          activeDot={{ r: 4 }}
          isAnimationActive={false}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
