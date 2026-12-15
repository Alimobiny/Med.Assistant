import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from 'recharts';
import { toFaDigits } from '../../utils/format.js';

export default function StatusDonut({ data, labelKey, valueKey, colorMap }) {
  if (!data.length || data.every((d) => !d[valueKey])) return <p className="dc-empty">داده‌ای برای نمایش وجود ندارد.</p>;
  const rows = data.filter((d) => d[valueKey]);
  const total = rows.reduce((s, d) => s + d[valueKey], 0);

  return (
    <div className="dc-donut">
      <div className="dc-donut-chart">
        <ResponsiveContainer width="100%" height={200}>
          <PieChart>
            <Pie data={rows} dataKey={valueKey} nameKey={labelKey} innerRadius={58} outerRadius={82} paddingAngle={rows.length > 1 ? 3 : 0} strokeWidth={0}>
              {rows.map((entry, i) => (
                <Cell key={i} fill={colorMap[entry[labelKey]] || '#8a97a0'} />
              ))}
            </Pie>
            <Tooltip
              formatter={(value, name) => [`${toFaDigits(value)} (${Math.round((value / total) * 100)}٪)`, name]}
              contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 12 }}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="dc-donut-center">
          <strong>{toFaDigits(total)}</strong>
          <span>مجموع</span>
        </div>
      </div>
      <ul className="dc-donut-legend">
        {rows.map((entry, i) => (
          <li key={i}>
            <span className="dc-donut-dot" style={{ background: colorMap[entry[labelKey]] || '#8a97a0' }} />
            <span className="dc-donut-legend-label">{entry[labelKey]}</span>
            <span className="dc-donut-legend-val">
              {toFaDigits(entry[valueKey])}
              <em>{Math.round((entry[valueKey] / total) * 100)}٪</em>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
