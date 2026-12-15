import { toFaDigits } from '../../utils/format.js';

const COLORS = ['#0e9aae', '#1fc9ac', '#7a5cd0', '#279463', '#c2711f', '#d6473e', '#4ec4de', '#a58ee6'];

// Custom RTL bar list — replaces the recharts vertical BarChart, whose category
// labels overlapped the bars in a right-to-left layout. Name sits on the right,
// count on the left, and the fill grows from the right edge.
export default function TopServicesChart({ data }) {
  if (!data.length) return <p className="dc-empty">داده‌ای برای نمایش وجود ندارد.</p>;
  const max = Math.max(...data.map((d) => d.n), 1);
  return (
    <div className="dc-barlist">
      {data.map((d, i) => {
        const pct = Math.max(6, (d.n / max) * 100); // min width so tiny values stay visible
        const color = COLORS[i % COLORS.length];
        return (
          <div className="dc-barlist-row" key={d.name + i}>
            <div className="dc-barlist-head">
              <span className="dc-barlist-name" title={d.name}>{d.name}</span>
              <span className="dc-barlist-val">{toFaDigits(d.n)}</span>
            </div>
            <div className="dc-barlist-track">
              <div
                className="dc-barlist-fill"
                style={{ width: `${pct}%`, background: `linear-gradient(90deg, ${color}, ${color}cc)` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
