import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import {
  PERSIAN_WEEK_LABELS,
  addCalMonths,
  calMonthGrid,
  calMonthName,
  calOf,
  toFaDigits,
  todayIso,
} from '../../utils/jalaliClient.js';

// A full month calendar popover in the active calendar system (Jalali or
// Gregorian). `value` is the selected ISO date; `onSelect(iso)` fires when a day
// is picked; `onClose` closes the popover.
export default function JalaliCalendar({ value, onSelect, onClose }) {
  const ref = useRef(null);
  const start = calOf(value || todayIso());
  const [view, setView] = useState({ y: start.y, m: start.m });
  const weeks = calMonthGrid(view.y, view.m);
  const selected = value ? calOf(value) : null;

  useEffect(() => {
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose?.(); };
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const step = (delta) => setView((v) => addCalMonths(v.y, v.m, delta));

  return (
    <div className="dc-jcal" ref={ref} role="dialog">
      <div className="dc-jcal-head">
        <button type="button" className="dc-jcal-nav" onClick={() => step(1)} title="ماه بعد">
          <Icon name="chevron_left" />
        </button>
        <strong className="dc-jcal-title">{calMonthName(view.m)} {toFaDigits(view.y)}</strong>
        <button type="button" className="dc-jcal-nav" onClick={() => step(-1)} title="ماه قبل">
          <Icon name="chevron_right" />
        </button>
      </div>

      <div className="dc-jcal-weekdays">
        {PERSIAN_WEEK_LABELS.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>

      <div className="dc-jcal-grid">
        {weeks.flat().map((cell, i) =>
          cell === null ? (
            <span key={`e${i}`} className="dc-jcal-empty" />
          ) : (
            <button
              key={cell.iso}
              type="button"
              className={`dc-jcal-day${cell.isToday ? ' today' : ''}${
                selected && selected.y === view.y && selected.m === view.m && selected.d === cell.d ? ' selected' : ''
              }`}
              onClick={() => { onSelect?.(cell.iso); onClose?.(); }}
            >
              {toFaDigits(cell.d)}
            </button>
          )
        )}
      </div>

      <div className="dc-jcal-foot">
        <button type="button" className="dc-jcal-today-btn" onClick={() => { onSelect?.(todayIso()); onClose?.(); }}>
          <Icon name="today" /> امروز
        </button>
      </div>
    </div>
  );
}
