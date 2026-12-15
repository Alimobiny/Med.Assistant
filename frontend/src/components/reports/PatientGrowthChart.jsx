import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import { toFaDigits } from '../../utils/format.js';
import { displayMonth } from '../../utils/jalaliClient.js';

export default function PatientGrowthChart({ data }) {
  if (!data.length) return <p className="dc-empty">داده‌ای برای نمایش وجود ندارد.</p>;
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} margin={{ top: 10, right: 10, left: 10, bottom: 0 }}>
        <defs>
          <linearGradient id="dc-growth-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" />
            <stop offset="100%" stopColor="var(--primary)" />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border-soft)" vertical={false} />
        <XAxis dataKey="month" tick={{ fontSize: 11, fill: 'var(--text-mute)' }} axisLine={false} tickLine={false} tickFormatter={displayMonth} />
        <YAxis orientation="right" tick={{ fontSize: 11, fill: 'var(--text-mute)' }} axisLine={false} tickLine={false} width={34} allowDecimals={false} tickFormatter={toFaDigits} />
        <Tooltip
          cursor={{ fill: 'var(--primary-soft)' }}
          labelFormatter={displayMonth}
          formatter={(value) => [toFaDigits(value), 'بیمار جدید']}
          contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 12 }}
        />
        <Bar dataKey="n" radius={[6, 6, 0, 0]} barSize={30} maxBarSize={44}>
          {data.map((_, i) => (
            <Cell key={i} fill="url(#dc-growth-fill)" />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
