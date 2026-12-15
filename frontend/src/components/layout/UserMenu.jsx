import { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import Avatar from '../common/Avatar.jsx';
import Icon from '../common/Icon.jsx';

// Account dropdown in the top header: profile, settings and logout open on click.
export default function UserMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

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

  const go = (path) => { setOpen(false); navigate(path); };
  const role = user?.roleLabel || user?.role;

  return (
    <div className="dc-usermenu" ref={ref}>
      <button
        className={`dc-usermenu-trigger${open ? ' open' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Avatar name={user?.name} seed={user?.colorId} src={user?.avatarUrl} size={30} />
        <span className="dc-usermenu-id">
          <strong>{user?.name}</strong>
          <small>{role}</small>
        </span>
        <Icon name="expand_more" className="dc-usermenu-chevron" />
      </button>

      {open && (
        <div className="dc-usermenu-pop" role="menu">
          <div className="dc-usermenu-head">
            <span className="dc-usermenu-head-avatar">
              <Avatar name={user?.name} seed={user?.colorId} src={user?.avatarUrl} size={46} />
            </span>
            <div className="dc-usermenu-head-info">
              <strong>{user?.name}</strong>
              <span>{role}</span>
              {user?.username && <small>@{user.username}</small>}
            </div>
          </div>

          <button className="dc-usermenu-item" role="menuitem" onClick={() => go('/profile')}>
            <Icon name="account_circle" />
            <span>پروفایل من</span>
          </button>
          <button className="dc-usermenu-item" role="menuitem" onClick={() => go('/settings')}>
            <Icon name="settings" />
            <span>تنظیمات</span>
          </button>

          <div className="dc-usermenu-sep" />

          <button className="dc-usermenu-item danger" role="menuitem" onClick={() => { setOpen(false); logout(); }}>
            <Icon name="logout" />
            <span>خروج از حساب</span>
          </button>
        </div>
      )}
    </div>
  );
}
