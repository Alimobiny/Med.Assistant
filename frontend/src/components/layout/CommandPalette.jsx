import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { NAV_GROUPS } from '../../utils/constants.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { patientsApi } from '../../api/resources.js';
import Icon from '../common/Icon.jsx';
import './CommandPalette.css';

// پالت فرمان سراسری (M11/WS4) — Ctrl+K در هر نقطه از میز کار بازش می‌کند
// (AppLayout مالک وضعیت و میان‌بر است). یک ورودی، یک فهرستِ صفحه‌بندی‌نشده با
// چهار بخش: بیماران (جستجوی زندهٔ سرور)، صفحه‌ها (همان منوی سایدبار،
// مجوز-فیلترشده)، اقدام‌ها (ناوبری‌های سریعی که همین امروز ساده کار می‌کنند)
// و جستجوهای اخیر. پرتال بیمارِ خودِ بیماران (/portal) بیرون از AppLayout
// است و این پالت هرگز آنجا وجود ندارد.

const RECENT_KEY = 'dentclinic_palette_recent';
const RECENT_MAX = 5;
const PATIENT_RESULTS_LIMIT = 6;
const EMPTY_PAGES_LIMIT = 8;
const SEARCH_DEBOUNCE_MS = 250;

// نرمال‌سازی متن جستجو: تبدیل حروف عربی (ي/ك)، حذف نیم‌فاصله و چرخ‌کردن
// کوچک/بزرگ — تا «كتاب» و «کتاب» و «کتـاب» همه یک کلمه باشند.
const normalizeText = (value) =>
  String(value ?? '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, '')
    .trim()
    .toLowerCase();

function readRecents() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((q) => typeof q === 'string' && q.trim()) : [];
  } catch {
    return []; // حافظهٔ خراب یا غیرفعال نباید پالت را بشکند
  }
}

function pushRecent(query) {
  const q = String(query || '').trim();
  if (!q) return;
  try {
    const next = [q, ...readRecents().filter((r) => r !== q)].slice(0, RECENT_MAX);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ذخیرهٔ اختیاری است — بی‌صدا رد می‌شویم */
  }
}

// اقدام‌های سریع — فقط مسیرهایی که همین امروز به‌صورت ناوبری ساده کار می‌کنند؛
// هیچ پارامتر کوئری‌ای ساخته نمی‌شود که صفحهٔ مقصد پشتیبانی نکند.
const QUICK_ACTIONS = [
  { id: 'qa-portal', label: 'پیام‌های بیماران', hint: 'پرتال بیمار', icon: 'forum', path: '/patient-portal', module: 'patients' },
  { id: 'qa-appointments', label: 'نوبت‌دهی امروز', hint: 'نوبت‌دهی', icon: 'calendar_month', path: '/appointments', module: 'appointments' },
  { id: 'qa-settings', label: 'تنظیمات', hint: 'تنظیمات و پشتیبان‌گیری', icon: 'settings', path: '/settings', module: null },
];

export default function CommandPalette({ open, onClose }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const [query, setQuery] = useState('');
  const [patients, setPatients] = useState([]);
  const [loadingPatients, setLoadingPatients] = useState(false);
  const [patientError, setPatientError] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [recents, setRecents] = useState([]);
  const inputRef = useRef(null);
  const restoreFocusRef = useRef(null);
  const searchSeqRef = useRef(0);

  const canPatients = can('patients', 'view');
  const trimmed = query.trim();

  // باز شدن: تمرکزِ قبلی را یادمان باش (بعد از بستن برمی‌گردد)، ورودی فوکوس
  // می‌شود و وضعیت جستجوی دفعهٔ قبل پاک می‌شود.
  useEffect(() => {
    if (!open) return undefined;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setPatients([]);
    setLoadingPatients(false);
    setPatientError(false);
    setActiveIndex(0);
    setRecents(readRecents());
    inputRef.current?.focus();
    return () => {
      restoreFocusRef.current?.focus?.();
      restoreFocusRef.current = null;
    };
  }, [open]);

  // جستجوی بیمار — دیبینس ۲۵۰ms؛ فقط با مجوز patients.view و فقط از ۲ حرف به
  // بالا. پاسخِ کهنه (کلیدواژه عوض شده) بی‌صدا دور انداخته می‌شود.
  useEffect(() => {
    searchSeqRef.current += 1;
    const seq = searchSeqRef.current;
    if (trimmed.length < 2 || !canPatients) {
      setPatients([]);
      setLoadingPatients(false);
      setPatientError(false);
      return undefined;
    }
    setLoadingPatients(true);
    setPatientError(false);
    const timer = setTimeout(() => {
      patientsApi
        .list(trimmed)
        .then((res) => {
          if (seq !== searchSeqRef.current) return;
          const rows = Array.isArray(res) ? res : res?.items || [];
          setPatients(rows.slice(0, PATIENT_RESULTS_LIMIT));
        })
        .catch(() => {
          if (seq !== searchSeqRef.current) return;
          setPatientError(true); // پیام آرامِ درون‌خطی — پالت هرگز نمی‌شکند
        })
        .finally(() => {
          if (seq === searchSeqRef.current) setLoadingPatients(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [trimmed, canPatients]);

  // با هر تغییر کلیدواژه/نتیجه، انتخاب به ابتدای فهرست برمی‌گردد.
  useEffect(() => setActiveIndex(0), [trimmed, patients]);

  const sections = useMemo(() => {
    const nq = normalizeText(trimmed);
    const list = [];

    if (trimmed.length >= 2 && canPatients) {
      list.push({
        id: 'patients',
        title: 'بیماران',
        items: patients.map((p) => ({
          kind: 'patient',
          key: `pt-${p.id}`,
          id: p.id,
          label: p.name || 'بدون نام',
          meta: [p.code != null && p.code !== '' ? `کد ${p.code}` : null, p.phone ? String(p.phone) : null]
            .filter(Boolean)
            .join(' · '),
          icon: 'person',
        })),
      });
    }

    const pagesSource = NAV_GROUPS.flatMap((g) =>
      g.items.map((item) => ({ ...item, groupTitle: g.title })).filter((item) => item.module == null || can(item.module, 'view'))
    );
    const matchedPages = nq
      ? pagesSource.filter((item) => normalizeText(item.label).includes(nq))
      : pagesSource.slice(0, EMPTY_PAGES_LIMIT);
    if (matchedPages.length) {
      list.push({
        id: 'pages',
        title: 'صفحه‌ها',
        items: matchedPages.map((item) => ({
          kind: 'page',
          key: `pg-${item.id}`,
          label: item.label,
          meta: item.groupTitle,
          icon: item.icon,
          path: item.path,
        })),
      });
    }

    const actions = QUICK_ACTIONS.filter((a) => a.module == null || can(a.module, 'view')).filter(
      (a) => !nq || normalizeText(a.label).includes(nq)
    );
    if (actions.length) {
      list.push({
        id: 'actions',
        title: 'اقدام‌ها',
        items: actions.map((a) => ({ kind: 'action', key: a.id, label: a.label, meta: a.hint, icon: a.icon, path: a.path })),
      });
    }

    if (!nq && recents.length) {
      list.push({
        id: 'recents',
        title: 'جستجوهای اخیر',
        items: recents.map((q, i) => ({ kind: 'recent', key: `rc-${i}`, label: q, meta: null, icon: 'history' })),
      });
    }

    return list;
  }, [trimmed, canPatients, patients, recents, can]);

  // فهرستِ تخت برای پیمایش کیبورد (↑/↓ همهٔ بخش‌ها را با هم می‌پیمایند).
  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const activeIdx = flat.length ? Math.min(activeIndex, flat.length - 1) : 0;

  const runItem = (item) => {
    if (!item) return;
    if (item.kind === 'recent') {
      setQuery(item.label); // پر کردن ورودی — پالت باز می‌ماند
      return;
    }
    if (item.kind === 'patient') pushRecent(trimmed);
    const target = item.kind === 'patient' ? `/patients/${item.id}` : item.path;
    onClose();
    navigate(target);
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!flat.length) return;
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((i) => (i + delta + flat.length) % flat.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runItem(flat[activeIdx]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  if (!open) return null;

  let runningIndex = 0;
  return (
    <div className="dc-cpalette-overlay" onMouseDown={onClose}>
      <div
        className="dc-cpalette"
        role="dialog"
        aria-modal="true"
        aria-label="پالت فرمان"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="dc-cpalette-inputrow">
          <Icon name="search" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="جستجوی بیمار، صفحه یا اقدام…"
            aria-label="جستجوی بیمار، صفحه یا اقدام"
            role="combobox"
            aria-expanded="true"
            aria-controls="dc-cpalette-list"
            aria-activedescendant={flat.length ? `dc-cpalette-opt-${activeIdx}` : undefined}
            autoComplete="off"
          />
          <kbd className="dc-cpalette-kbd">Esc</kbd>
        </div>

        <div className="dc-cpalette-list" id="dc-cpalette-list" role="listbox" aria-label="نتایج">
          {sections.map((s) => (
            <div key={s.id} className="dc-cpalette-section">
              <div className="dc-cpalette-section-title">{s.title}</div>
              {s.id === 'patients' && loadingPatients && <div className="dc-cpalette-hint">در حال جستجو…</div>}
              {s.id === 'patients' && !loadingPatients && patientError && (
                <div className="dc-cpalette-hint dc-cpalette-hint--err">جستجوی بیمار فعلاً ممکن نیست.</div>
              )}
              {s.id === 'patients' && !loadingPatients && !patientError && s.items.length === 0 && (
                <div className="dc-cpalette-hint">بیماری پیدا نشد</div>
              )}
              {s.items.map((item) => {
                const idx = runningIndex++;
                const active = idx === activeIdx;
                return (
                  <button
                    type="button"
                    key={item.key}
                    id={`dc-cpalette-opt-${idx}`}
                    role="option"
                    aria-selected={active}
                    className={`dc-cpalette-item${active ? ' active' : ''}`}
                    // جلوگیری از دزدیده‌شدن فوکوس ورودی هنگام کلیک — کیبورد زنده می‌ماند
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => runItem(item)}
                  >
                    <Icon name={item.icon} />
                    <span className="dc-cpalette-item-label">{item.label}</span>
                    {item.meta && <span className="dc-cpalette-item-meta">{item.meta}</span>}
                  </button>
                );
              })}
            </div>
          ))}
          {sections.length === 0 && <div className="dc-cpalette-hint">موردی پیدا نشد.</div>}
        </div>

        <div className="dc-cpalette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> جابه‌جایی
          </span>
          <span>
            <kbd>Enter</kbd> انتخاب
          </span>
          <span>
            <kbd>Esc</kbd> بستن
          </span>
        </div>
      </div>
    </div>
  );
}
