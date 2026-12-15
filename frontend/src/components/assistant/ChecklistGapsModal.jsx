import { useEffect, useState } from 'react';
import { assistantApi, knowledgeApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';
import AssistantStatusBanner from './AssistantStatusBanner.jsx';
import { useAssistantStatus } from './useAssistantStatus.js';

// «یادآور از قلم‌افتاده» — پروندهٔ بالینی بیمار را با چک‌لیست‌ها/الگوریتم‌های
// انتخابی از کتابخانهٔ دانشِ خودِ پزشک مقایسه می‌کند و «فقط موارد بالقوهٔ
// جاافتاده» را فهرست می‌کند. چیزی ثبت نمی‌شود؛ «دیدم/نادیده» صرفاً حالت
// محلی همین مودال است — اقدام واقعی با پزشک است (در صورت نیاز به‌صورت
// ویزیت/یادآوری از مسیرهای معتبر).

const SEVERITY = {
  high: { label: 'مهم', tone: 'danger' },
  medium: { label: 'متوسط', tone: 'warn' },
  low: { label: 'کم', tone: 'muted' },
};

export default function ChecklistGapsModal({ patient, onClose }) {
  const { showError } = useToast();
  const status = useAssistantStatus();
  const [items, setItems] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [gaps, setGaps] = useState(null);
  const [meta, setMeta] = useState(null);
  const [seen, setSeen] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    knowledgeApi.listItems().then((page) => setItems(page.items || page)).catch(showError);
  }, []);

  const disabled = !status || status.loading || !status.enabled;

  const toggle = (id) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < 8) next.add(id);
      return next;
    });
  };

  const check = async () => {
    if (selected.size === 0) { setError('حداقل یک مطلب دانش انتخاب کنید.'); return; }
    setBusy(true);
    setError(null);
    try {
      const out = await assistantApi.checklistGaps(patient.id, [...selected]);
      setGaps(out.gaps || []);
      setMeta(out);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`دستیار: از قلم‌افتاده‌ها — ${patient.name}`}
      onClose={onClose}
      width={640}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>بستن</button>
          {/* P2-c: from the results view, back to the selection view — the
              checks stay as they were, so only the comparison set changes. */}
          {gaps !== null && (
            <button className="dc-btn" onClick={() => { setGaps(null); setSeen(new Set()); }}>
              <Icon name="undo" /> تغییر انتخاب چک‌لیست‌ها
            </button>
          )}
          <button className="dc-btn dc-btn--primary" onClick={check} disabled={disabled || busy}>
            {busy ? 'در حال بررسی…' : 'بررسی پرونده با موارد انتخابی'}
          </button>
        </>
      }
    >
      <AssistantStatusBanner />

      {gaps === null ? (
        <>
          <p className="dc-visits-hint">
            چک‌لیست‌ها/الگوریتم‌های کتابخانهٔ خودتان را انتخاب کنید (حداکثر ۸). دستیار پروندهٔ این بیمار را
            با آن‌ها مقایسه می‌کند؛ نتیجه فقط «پیشنهاد برای مرور» است.
          </p>
          {items === null ? (
            <p className="dc-empty">در حال بارگذاری کتابچهٔ دانش…</p>
          ) : items.length === 0 ? (
            <p className="dc-empty">
              کتابخانهٔ دانش شما خالی است؛ ابتدا از «کتابخانهٔ دانش» مطلب/چک‌لیست با منبع ثبت کنید.
            </p>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, maxHeight: 280, overflowY: 'auto' }}>
              {items.map((it) => (
                <li key={it.id} style={{ padding: '6px 0' }}>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input type="checkbox" checked={selected.has(it.id)} onChange={() => toggle(it.id)} disabled={selected.size >= 8 && !selected.has(it.id)} />
                    <span>{it.title}</span>
                    {it.type && <span className="dc-badge dc-badge--muted">{it.type}</span>}
                  </label>
                </li>
              ))}
            </ul>
          )}
          {error && <p className="dc-visits-hint" style={{ color: 'var(--dc-danger, #b3261e)' }}>{error}</p>}
        </>
      ) : (
        <>
          {gaps.length === 0 ? (
            <p className="dc-empty">دستیار مورد قابل‌گزارشی از قلم‌افتاده نیافت (مطابق منابع انتخابی شما).</p>
          ) : (
            <>
              <p className="dc-visits-hint">
                {gaps.length} مورد پیشنهادی — با «{meta?.items?.map((i) => i.title).join('، ')}» مقایسه شد.
              </p>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {gaps.map((g, i) => {
                  const sv = SEVERITY[g.severity] || SEVERITY.low;
                  const done = seen.has(i);
                  return (
                    <li key={i} className="dc-card" style={{ padding: 10, marginBottom: 8, opacity: done ? 0.55 : 1 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <span className={`dc-badge dc-badge--${sv.tone}`}>{sv.label}</span>
                        <strong>{g.item}</strong>
                        <button className="dc-btn-icon" title={done ? 'بازگرداندن' : 'دیدم/نادیده'} onClick={() => setSeen((p) => { const n = new Set(p); if (n.has(i)) n.delete(i); else n.add(i); return n; })}>
                          <Icon name={done ? 'undo' : 'check'} />
                        </button>
                      </div>
                      {g.why && <p style={{ margin: '6px 0 0' }}>{g.why}</p>}
                      {g.evidence && <small className="dc-visits-hint">مرجع: {g.evidence}</small>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
