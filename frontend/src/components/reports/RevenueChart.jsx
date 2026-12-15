import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { fmtMoneyUnit, toFaDigits } from '../../utils/format.js';
import { displayMonth } from '../../utils/jalaliClient.js';

export default function RevenueChart({ data }) {
  if (!data.length) return <p className="dc-empty">داده‌ای برای نمایش وجود ندارد.</p>;
  return (
    <ResponsiveContainer width="100%" height={260}>
      <AreaChart data={data} margin={{ top: 10, right: 10, left: 10, bottom: 0 }}>
        <defs>
          <linearGradient id="dc-revenue-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.35} />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border-soft)" vertical={false} />
        {/* chronological left→right; YAxis on the right (RTL-natural) */}
        <XAxis dataKey="month" tick={{ fontSize: 11, fill: 'var(--text-mute)' }} axisLine={false} tickLine={false} tickFormatter={displayMonth} />
        <YAxis
          orientation="right"
          tick={{ fontSize: 11, fill: 'var(--text-mute)' }}
          axisLine={false}
          tickLine={false}
          width={46}
          tickFormatter={(v) => (v >= 1000000 ? `${toFaDigits(Math.round(v / 1000000))}م` : toFaDigits(v))}
        />
        <Tooltip
          labelFormatter={displayMonth}
          formatter={(value) => [fmtMoneyUnit(value), 'درآمد']}
          contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 12 }}
        />
        <Area type="monotone" dataKey="income" stroke="var(--primary)" strokeWidth={2.5} fill="url(#dc-revenue-fill)" dot={{ r: 3, fill: 'var(--primary)', strokeWidth: 0 }} activeDot={{ r: 5 }} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
