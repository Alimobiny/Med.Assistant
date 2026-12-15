import { useEffect, useRef, useState } from 'react';
import { portalApi } from '../api/portal.js';
import { useToast } from '../context/ToastContext.jsx';
import Icon from '../components/common/Icon.jsx';
import { PortalErrorBox, PortalLoading } from './PortalLayout.jsx';
import { usePortalAuth } from './PortalApp.jsx';
import { faDigits } from './fa.js';

// «پیام‌ها» — the chat thread with the clinic. The patient's bubbles sit on
// the right (dc-portal-msg--me), the clinic's on the left; each bubble shows
// its date and time small. The thread loads on mount (which also marks the
// clinic's replies as read, server-side) and after every send — the sent row
// itself is appended immediately so the tap always shows.

const MAX = 2000;
const COUNTER_FROM = 1900;

function stampText(stamp) {
  if (!stamp?.date) return '—';
  return `${faDigits(stamp.date)}${stamp.time ? ` · ${faDigits(stamp.time)}` : ''}`;
}

export default function PortalMessagesPage() {
  const { showError } = useToast();
  const { onAuthError } = usePortalAuth();
  const [messages, setMessages] = useState(null);
  const [error, setError] = useState(null);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const listRef = useRef(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    portalApi
      .messages()
      .then((rows) => alive && setMessages(Array.isArray(rows) ? rows : []))
      .catch((err) => {
        if (!alive || onAuthError(err)) return;
        setError(err);
      });
    return () => {
      alive = false;
    };
  }, [reloadKey, onAuthError]);

  // Keep the newest message in view.
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages]);

  const send = async () => {
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const sent = await portalApi.sendMessage(text);
      if (sent && typeof sent === 'object') setMessages((prev) => [...(prev ?? []), sent]);
      setBody('');
      setReloadKey((k) => k + 1); // refresh flags/thread from the server
    } catch (err) {
      if (!onAuthError(err)) showError(err);
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e) => {
    // Ctrl/Cmd+Enter sends; plain Enter keeps a newline.
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      send();
    }
  };

  return (
    <>
      <div className="dc-portal-titlebar">
        <h2 className="dc-portal-page-title">پیام‌ها</h2>
        <button type="button" className="dc-btn" onClick={() => setReloadKey((k) => k + 1)} disabled={messages === null}>
          <Icon name="refresh" /> به‌روزرسانی
        </button>
      </div>

      {error && messages === null ? (
        <PortalErrorBox error={error} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : messages === null ? (
        <PortalLoading />
      ) : (
        <section className="dc-card dc-portal-card" aria-label="گفتگو با مطب">
          <div className="dc-portal-thread" ref={listRef}>
            {messages.length === 0 ? (
              <p className="dc-portal-empty">هنوز پیامی رد و بدل نشده است؛ اولین پیام را بنویسید.</p>
            ) : (
              messages.map((m) => (
                <div key={m?.id} className={m?.sender === 'patient' ? 'dc-portal-msg dc-portal-msg--me' : 'dc-portal-msg'}>
                  <p>{m?.body ?? ''}</p>
                  <span className="dc-portal-msg-meta">
                    {stampText(m?.createdAt)}
                    {m?.sender === 'patient' && (
                      <Icon
                        name={m.readByStaff ? 'done_all' : 'done'}
                        className={m.readByStaff ? 'seen' : undefined}
                      />
                    )}
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="dc-portal-compose">
            <textarea
              className="dc-textarea"
              aria-label="متن پیام"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={onKeyDown}
              maxLength={MAX}
              rows={3}
              placeholder="پیام خود را بنویسید…"
            />
            <div className="dc-portal-compose-foot">
              {body.length > COUNTER_FROM && (
                <span className="dc-portal-counter">{faDigits(MAX - body.length)} نویسه باقی مانده</span>
              )}
              <button
                type="button"
                className="dc-btn dc-btn--primary dc-portal-send"
                onClick={send}
                disabled={busy || !body.trim()}
              >
                <Icon name="send" /> {busy ? 'در حال ارسال…' : 'ارسال'}
              </button>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
