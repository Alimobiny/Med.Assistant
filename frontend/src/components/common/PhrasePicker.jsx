import { useEffect, useRef, useState } from 'react';
import { phrasesApi } from '../../api/resources.js';
import { createResource, useResource } from '../../api/useResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from './Modal.jsx';
import FormField from './FormField.jsx';

// «عبارات پرکاربرد» — the signed-in user's personal quick snippets, inserted
// into a clinical text field AT THE CURSOR. One small «⚡ عبارت» button opens a
// popover (search by title → click → insert); the «مدیریت عبارت‌ها» link at
// the bottom opens the add/edit/delete manager.
//
// Targeting: the host passes `getTextarea: () => element | null` — a direct
// ref for single-field hosts (HpDraftModal) or a last-focused tracker for
// multi-field hosts (EncounterFormModal). Insertion splices the body between
// selectionStart/selectionEnd and fires a NATIVE bubbling 'input' event after
// setting .value through the prototype's own setter — assigning el.value
// directly would be swallowed by React's controlled-component value trap, so
// the form's state would never learn about the text. Inputs (the visit form's
// chief complaint) ride along via the same mechanism on their own prototype.

const TITLE_MAX = 120;
const BODY_MAX = 2000;
const SNIPPET_MAX = 60;

// ONE shared read cache for every mounted picker (RULES.md #6, the
// useAssistantStatus pattern): the first open popover fetches, the rest reuse
// the 30s cache; the management modal invalidates after each write so no
// picker ever offers stale rows. resetPhrasesCache() exists for tests, exactly
// like resetAssistantStatus.
const phrasesResource = createResource(() => phrasesApi.list(), { ttlMs: 30000 });

export function resetPhrasesCache() {
  phrasesResource.invalidate();
}

function setValueNatively(el, value) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

// Splice `text` at the caret (replacing any active selection), move the caret
// after the inserted text and give the field focus back.
function insertAtCursor(el, text) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  setValueNatively(el, el.value.slice(0, start) + text + el.value.slice(end));
  const caret = start + text.length;
  el.setSelectionRange(caret, caret);
  el.focus();
}

function snippet(body) {
  const s = String(body || '').replace(/\s+/g, ' ').trim();
  return s.length > SNIPPET_MAX ? `${s.slice(0, SNIPPET_MAX)}…` : s;
}

export default function PhrasePicker({ getTextarea, onInsert }) {
  const { showError } = useToast();
  const [open, setOpen] = useState(false);
  const [manage, setManage] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef(null);

  // Lazy: the shared phrase list is only read while the popover is open
  // (RULES.md #6 — one resource, cached 30s, invalidated by the manager).
  const { data, error, loading } = useResource(phrasesResource, { enabled: open });
  const phrases = data || [];
  const needle = q.trim();
  const visible = needle ? phrases.filter((p) => p.title.includes(needle)) : phrases;

  // Escape + outside-click close — the UserMenu idiom.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (phrase) => {
    const el = typeof getTextarea === 'function' ? getTextarea() : null;
    if (el) insertAtCursor(el, phrase.body);
    onInsert?.(phrase.body);
    setOpen(false);
  };

  return (
    <span ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      <button
        type="button"
        className="dc-btn"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="درج عبارت پرکاربرد در محل مکان‌نما"
      >
        ⚡ عبارت
      </button>

      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            insetInlineEnd: 0,
            width: 280,
            maxWidth: 'calc(100vw - 32px)',
            background: 'var(--panel)',
            border: '1px solid var(--border)',
            borderRadius: 12,
            boxShadow: 'var(--shadow-lg)',
            padding: 8,
            zIndex: 300,
          }}
        >
          <input
            className="dc-input"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="جستجوی عبارت…"
            aria-label="جستجوی عبارت"
            autoFocus
          />
          <div style={{ maxHeight: 240, overflowY: 'auto', marginTop: 6 }}>
            {error && <p className="dc-error" style={{ margin: '4px 6px' }}>بارگذاری عبارت‌ها ناموفق بود.</p>}
            {!error && loading && phrases.length === 0 && (
              <p className="dc-visits-hint" style={{ margin: '6px' }}>در حال بارگذاری…</p>
            )}
            {!error && !loading && phrases.length === 0 && (
              <p className="dc-visits-hint" style={{ margin: '6px' }}>
                هنوز عبارتی نساخته‌اید؛ از «مدیریت عبارت‌ها» یکی بسازید.
              </p>
            )}
            {visible.map((p) => (
              <button
                key={p.id}
                type="button"
                role="menuitem"
                onClick={() => pick(p)}
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'start',
                  padding: '6px 8px',
                  border: 'none',
                  borderRadius: 8,
                  background: 'transparent',
                  cursor: 'pointer',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--primary-soft)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
              >
                <strong style={{ display: 'block', fontSize: 13 }}>{p.title}</strong>
                {p.body && <small style={{ color: 'var(--text-mute)' }}>{snippet(p.body)}</small>}
              </button>
            ))}
            {needle && visible.length === 0 && phrases.length > 0 && (
              <p className="dc-visits-hint" style={{ margin: '6px' }}>عبارتی با این عنوان پیدا نشد.</p>
            )}
          </div>
          <button
            type="button"
            className="dc-btn"
            style={{ width: '100%', marginTop: 6 }}
            onClick={() => { setOpen(false); setManage(true); }}
          >
            مدیریت عبارت‌ها
          </button>
        </div>
      )}

      {manage && (
        <PhraseManagerModal onClose={() => setManage(false)} onError={showError} />
      )}
    </span>
  );
}

// «مدیریت عبارت‌ها» — the house Modal/FormField list with add/edit/delete.
// Delete asks first (window.confirm — the picker is deliberately provider-free
// so it mounts anywhere, including outside the app's ConfirmProvider).
// Every mutation invalidates the shared phrasesResource so the pickers (here
// or in another open form) never offer stale rows.
function PhraseManagerModal({ onClose, onError }) {
  const [items, setItems] = useState(null);
  // null = list view; {} = new; {id, …} = edit
  const [editing, setEditing] = useState(null);

  const reload = () => {
    phrasesResource.invalidate();
    phrasesResource.read().then(setItems).catch(onError);
  };
  useEffect(() => { reload(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const remove = async (p) => {
    if (!window.confirm(`عبارت «${p.title}» حذف شود؟`)) return;
    try {
      await phrasesApi.remove(p.id);
      reload();
    } catch (err) {
      onError(err);
    }
  };

  if (editing !== null) {
    return (
      <PhraseFormModal
        initial={editing}
        onClose={() => setEditing(null)}
        onSaved={() => { setEditing(null); reload(); }}
        onError={onError}
      />
    );
  }

  return (
    <Modal
      title="مدیریت عبارت‌ها"
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>بستن</button>
          <button className="dc-btn dc-btn--primary" onClick={() => setEditing({})}>عبارت جدید</button>
        </>
      }
    >
      {items === null && <p className="dc-visits-hint">در حال بارگذاری…</p>}
      {items !== null && items.length === 0 && (
        <p className="dc-visits-hint">هنوز عبارتی نساخته‌اید؛ با «عبارت جدید» اولین عبارت را بسازید.</p>
      )}
      {(items || []).map((p) => (
        <div
          key={p.id}
          style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--border-soft)' }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong style={{ display: 'block', fontSize: 13 }}>{p.title}</strong>
            {p.body && <small style={{ color: 'var(--text-mute)' }}>{snippet(p.body)}</small>}
          </div>
          <button className="dc-btn" onClick={() => setEditing(p)}>ویرایش</button>
          <button className="dc-btn" onClick={() => remove(p)}>حذف</button>
        </div>
      ))}
    </Modal>
  );
}

function PhraseFormModal({ initial, onClose, onSaved, onError }) {
  const isNew = !initial?.id;
  const [title, setTitle] = useState(initial?.title || '');
  const [body, setBody] = useState(initial?.body || '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!title.trim()) { setError('عنوان عبارت الزامی است.'); return; }
    setBusy(true);
    try {
      const data = { title: title.trim(), body };
      if (isNew) await phrasesApi.create(data);
      else await phrasesApi.update(initial.id, data);
      onSaved();
    } catch (err) {
      setBusy(false);
      onError(err);
    }
  };

  return (
    <Modal
      title={isNew ? 'عبارت جدید' : `ویرایش عبارت «${initial.title}»`}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={save} disabled={busy}>ذخیره</button>
        </>
      }
    >
      <FormField label="عنوان" error={error}>
        <input
          className="dc-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={TITLE_MAX}
          placeholder="مثلاً: کنترل فشار خون"
          autoFocus
        />
      </FormField>
      <FormField label="متن عبارت">
        <textarea
          className="dc-textarea"
          rows={5}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          maxLength={BODY_MAX}
          placeholder="متنی که زیاد تایپ می‌کنید و در محل مکان‌نما درج می‌شود…"
        />
      </FormField>
    </Modal>
  );
}
