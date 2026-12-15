import { useEffect, useState } from 'react';
import jalaali from 'jalaali-js';
import { jalaliToIsoDate } from '../../utils/jalaliClient.js';
import './DateField.css';

const MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
const CURRENT_JY = jalaali.toJalaali(new Date()).jy;

// A no-free-text Jalali date picker: three selects (year / month / day) that
// emit an ISO 'YYYY-MM-DD' string. Ideal for birth dates (jump across decades)
// and works cleanly inside scrolling modals (no popover to clip). Digits are
// Latin throughout.
export default function DateField({ value, onChange, fromYear = 1300, toYear = CURRENT_JY + 15 }) {
  const parts = value ? jalaali.toJalaali(...value.split('-').map(Number)) : null;
  const [jy, setJy] = useState(parts ? String(parts.jy) : '');
  const [jm, setJm] = useState(parts ? String(parts.jm) : '');
  const [jd, setJd] = useState(parts ? String(parts.jd) : '');

  // Re-sync when the value prop changes from outside (edit load, clear, reset).
  useEffect(() => {
    const p = value ? jalaali.toJalaali(...value.split('-').map(Number)) : null;
    setJy(p ? String(p.jy) : '');
    setJm(p ? String(p.jm) : '');
    setJd(p ? String(p.jd) : '');
  }, [value]);

  const daysInMonth = jy && jm ? jalaali.jalaaliMonthLength(Number(jy), Number(jm)) : 31;

  const emit = (y, m, d) => {
    if (y && m && d) onChange(jalaliToIsoDate(Number(y), Number(m), Number(d)));
    else onChange('');
  };

  const onYear = (e) => { const y = e.target.value; setJy(y); emit(y, jm, jd); };
  const onMonth = (e) => {
    const m = e.target.value;
    setJm(m);
    // Clamp the day if the new month is shorter (e.g. 31 → Esfand).
    let d = jd;
    if (y_m_valid(jy, m) && Number(d) > jalaali.jalaaliMonthLength(Number(jy), Number(m))) {
      d = String(jalaali.jalaaliMonthLength(Number(jy), Number(m)));
      setJd(d);
    }
    emit(jy, m, d);
  };
  const onDay = (e) => { const d = e.target.value; setJd(d); emit(jy, jm, d); };

  const years = [];
  for (let y = toYear; y >= fromYear; y -= 1) years.push(y);

  return (
    <div className="dc-datefield">
      <select className="dc-select dc-datefield-year" value={jy} onChange={onYear}>
        <option value="">سال</option>
        {years.map((y) => <option key={y} value={y}>{y}</option>)}
      </select>
      <select className="dc-select" value={jm} onChange={onMonth}>
        <option value="">ماه</option>
        {MONTHS.map((name, i) => <option key={i} value={i + 1}>{name}</option>)}
      </select>
      <select className="dc-select" value={jd} onChange={onDay}>
        <option value="">روز</option>
        {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((d) => (
          <option key={d} value={d}>{d}</option>
        ))}
      </select>
    </div>
  );
}

function y_m_valid(y, m) {
  return !!y && !!m;
}
