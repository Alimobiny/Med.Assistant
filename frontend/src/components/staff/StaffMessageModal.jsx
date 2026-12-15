import { useEffect, useRef, useState } from 'react';
import { messagesApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';

// Admin-only conversation with one staff member: the history of messages sent to
// them (each with a Telegram-style delivered/seen tick) plus a box to send a new
// one. A single gray tick = sent; a double teal tick = the staff member has read
// it (read_at was set when they opened their notifications).
export default function StaffMessageModal({ staff, onClose }) {
  const { showError, showToast } = useToast();
  const [messages, setMessages] = useState(null);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef(null);

  const load = () => messagesApi.forStaff(staff.id).then(setMessages).catch(showError);
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [staff.id]);

  // Keep the newest message in view.
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages]);

  const send = async () => {
    const text = body.trim();
    if (!text) return;
    setBusy(true);
    try {
      await messagesApi.send(staff.id, text);
      setBody('');
      showToast('پیام ارسال شد');
      await load();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e) => {
    // Ctrl/Cmd+Enter sends; plain Enter keeps a newline.
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); }
  };

  const hasLogin = !!staff.login;

  return (
    <Modal title={`پیام به ${staff.name}`} onClose={onClose} width={520}>
      {!hasLogin ? (
        <p className="dc-empty" style={{ padding: 20 }}>
          این کارمند حساب کاربری ندارد. ابتدا از همین صفحه برایش «دسترسی ورود» بسازید تا بتواند پیام‌ها را ببیند.
        </p>
      ) : (
        <>
          <div className="dc-msg-thread" ref={listRef}>
            {messages === null ? (
              <p className="dc-empty">در حال بارگذاری…</p>
            ) : messages.length === 0 ? (
              <p className="dc-empty">هنوز پیامی به این کارمند ارسال نشده است.</p>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="dc-msg-bubble">
                  <p>{m.body}</p>
                  <span className="dc-msg-meta">
                    {m.created?.date} · {m.created?.time}
                    <Icon
                      name={m.isRead ? 'done_all' : 'done'}
                      className={`dc-msg-tick${m.isRead ? ' seen' : ''}`}
                    />
                  </span>
                  {m.isRead && (
                    <span className="dc-msg-seen">خوانده‌شده {m.read?.date} · {m.read?.time}</span>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="dc-msg-compose">
            <textarea
              className="dc-textarea"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="متن پیام برای پیگیری یا یادآوری…"
              rows={3}
            />
            <button className="dc-btn dc-btn--primary" onClick={send} disabled={busy || !body.trim()}>
              <Icon name="send" /> {busy ? 'در حال ارسال…' : 'ارسال پیام'}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
