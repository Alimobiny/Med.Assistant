import { useEffect, useRef, useState } from 'react';
import { messagesApi } from '../../api/resources.js';
import Icon from '../common/Icon.jsx';

// Topbar notification bell. It only appears when the current user has unread
// messages (or while its panel is open); otherwise it renders nothing. Opening
// the panel marks everything read, which makes the sender's tick turn double.
export default function NotificationBell() {
  const [count, setCount] = useState(0);   // unread → red badge
  const [recent, setRecent] = useState(0); // received in the last 24h → bell stays visible
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(null);
  const ref = useRef(null);

  const refresh = () =>
    messagesApi
      .unreadCount()
      .then((r) => { setCount(r.count); setRecent(r.recent ?? r.count); })
      .catch(() => {});

  useEffect(() => {
    refresh();
    // No websockets — poll. 40s is frequent enough for reminders without noise.
    const t = setInterval(refresh, 40000);
    return () => clearInterval(t);
  }, []);

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const openPanel = async () => {
    setOpen(true);
    try {
      const list = await messagesApi.inbox();
      setItems(list);
      // Reading clears the unread badge, but the bell (and the messages) remain
      // for the 24h `recent` window so nothing vanishes the moment it's seen.
      if (count > 0) { await messagesApi.readAll(); setCount(0); }
    } catch {
      setItems([]);
    }
  };

  // Hide the bell only when there's neither an unread message nor one from the
  // last 24 hours (and the panel isn't open).
  if (count === 0 && recent === 0 && !open) return null;

  return (
    <div className="dc-notif" ref={ref}>
      <button
        className="dc-topbar-icon dc-notif-btn"
        onClick={() => (open ? setOpen(false) : openPanel())}
        title="پیام‌ها"
        aria-label="پیام‌ها"
      >
        <Icon name="notifications" />
        {count > 0 && <span className="dc-notif-badge">{count > 9 ? '9+' : count}</span>}
      </button>

      {open && (
        <div className="dc-notif-panel">
          <div className="dc-notif-head">
            <Icon name="mail" /> پیام‌های شما
          </div>
          {items === null ? (
            <p className="dc-notif-empty">در حال بارگذاری…</p>
          ) : items.length === 0 ? (
            <p className="dc-notif-empty">پیامی ندارید.</p>
          ) : (
            <ul className="dc-notif-list">
              {items.map((m) => (
                <li key={m.id} className={m.isRead ? '' : 'unread'}>
                  <div className="dc-notif-msg-head">
                    <strong>{m.fromName || 'مدیر مطب'}</strong>
                    <span>{m.created?.date} · {m.created?.time}</span>
                  </div>
                  <p>{m.body}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
