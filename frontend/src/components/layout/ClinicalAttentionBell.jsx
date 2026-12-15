import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '../common/Icon.jsx';
import { notificationsApi } from '../../api/resources.js';

// Topbar chip for clinical reminders. Polls the user's reminder FEED only —
// this is a display refresh, not the scheduler: due-item detection and
// duplicate suppression live in the backend process, and the OS toasts are
// raised by the Electron main process. The chip simply reflects what the
// user hasn't LOOKED at yet, and warns honestly when the OS could not show
// a toast (permission/Focus Assist/unsupported) so the in-app center is the
// visible fallback instead of a silent loss.
export default function ClinicalAttentionBell() {
  const navigate = useNavigate();
  const [state, setState] = useState(null); // null while unknown
  const alive = useRef(true);

  const refresh = () =>
    notificationsApi
      .feed()
      .then((f) => {
        if (alive.current) setState({ unseen: f.unseenCount || 0, failedUnseen: f.failedUnseen || 0 });
      })
      .catch(() => {
        /* logged out or feed unavailable — stay hidden */
        if (alive.current) setState(null);
      });

  useEffect(() => {
    alive.current = true;
    refresh();
    const t = setInterval(refresh, 90_000);
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      alive.current = false;
      clearInterval(t);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  if (!state || (state.unseen === 0 && state.failedUnseen === 0)) return null;

  const title =
    state.failedUnseen > 0
      ? `${state.failedUnseen} اعلان سیستم‌عامل نمایش داده نشد — مرکز پیگیری را ببینید`
      : `${state.unseen} یادآور بالینی دیده‌نشده`;

  return (
    <button
      type="button"
      className="dc-topbar-icon dc-clinbell"
      onClick={() => navigate('/workstation?attention=1')}
      title={title}
      aria-label={title}
      data-testid="clinical-attention-bell"
    >
      <Icon name="notifications_active" />
      <span className={`dc-notif-badge${state.failedUnseen > 0 ? ' dc-clinbell__warn' : ''}`}>
        {state.unseen > 9 ? '9+' : state.unseen}
      </span>
    </button>
  );
}
