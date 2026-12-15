import { NavLink, useLocation } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { NAV_GROUPS } from '../../utils/constants.js';
import { APP_NAME, APP_ICON } from '../../utils/branding.js';
import { useAuth } from '../../context/AuthContext.jsx';
import Icon from '../common/Icon.jsx';
import './Sidebar.css';

// The grouped sidebar (M11/WS4: seven product domains, regrouped by daily
// workflow). Clinical work sits at the top; «مطب و مالی» is visually separated
// below it. Groups collapse/expand — the group containing the current page
// stays open. Planned items render muted with a «به‌زودی» chip and NEVER link
// anywhere.
//
// «فشرده‌سازی تک‌آیتمی‌ها»: a group whose VISIBLE item count (after permission
// filtering) is exactly 1 and that has no planned items renders compactly —
// the single item as a direct link, no collapsible header/chevron. The old
// single-item «دانش» group is gone structurally (merged into «دستیار و دانش»);
// this rule keeps any group that permission filtering shrinks to one item from
// carrying a pointless header too.

export default function Sidebar({ open, onClose }) {
  const { can, user } = useAuth();
  const location = useLocation();
  const isAdmin = user?.role === 'admin';

  const visibleGroups = NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((item) => item.module == null || can(item.module, 'view')),
  })).filter((g) => g.items.length > 0 || g.planned.length > 0);

  const activeGroupId = visibleGroups.find((g) =>
    g.items.some((item) => (item.path === '/' ? location.pathname === '/' : location.pathname.startsWith(item.path)))
  )?.id;

  const [openGroups, setOpenGroups] = useState(() =>
    Object.fromEntries(visibleGroups.map((g) => [g.id, g.id === activeGroupId]))
  );

  // Following the active route: opening its group (the user never loses the
  // current page when navigating) — manual toggles on other groups stay.
  useEffect(() => {
    if (activeGroupId) setOpenGroups((prev) => (prev[activeGroupId] ? prev : { ...prev, [activeGroupId]: true }));
  }, [activeGroupId]);

  const toggle = (id) => setOpenGroups((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <>
      <div className={`dc-sidebar-backdrop${open ? ' open' : ''}`} onClick={onClose} />
      <aside className={`dc-sidebar${open ? ' open' : ''}`}>
        <div className="dc-sidebar-brand">
          <Icon name={APP_ICON} className="dc-tooth-logo" />
          <span>{APP_NAME}</span>
          <button className="dc-sidebar-close" onClick={onClose} aria-label="بستن منو">
            <Icon name="close" />
          </button>
        </div>

        <nav className="dc-sidebar-nav">
          {visibleGroups.map((g) => {
            const compact = g.items.length === 1 && g.planned.length === 0;
            const groupClass = `dc-nav-group${compact ? ' dc-nav-group--single' : ''}${g.separated ? ' dc-nav-group--separated' : ''}${activeGroupId === g.id ? ' active' : ''}`;
            if (compact) {
              const item = g.items[0];
              return (
                <div key={g.id} className={groupClass}>
                  <NavLink
                    to={item.path}
                    end={item.path === '/'}
                    onClick={onClose}
                    className={({ isActive }) => `dc-sidebar-link${isActive ? ' active' : ''}`}
                  >
                    <Icon name={item.icon} />
                    <span>{item.label}</span>
                  </NavLink>
                </div>
              );
            }
            return (
              <div key={g.id} className={groupClass}>
                <button
                  type="button"
                  className="dc-nav-group-head"
                  onClick={() => toggle(g.id)}
                  aria-expanded={!!openGroups[g.id]}
                >
                  <span>{g.title}</span>
                  <Icon name={openGroups[g.id] ? 'expand_less' : 'expand_more'} className="dc-nav-group-caret" />
                </button>
                {openGroups[g.id] && (
                  <div className="dc-nav-group-items">
                    {g.items.map((item) => (
                      <NavLink
                        key={item.id}
                        to={item.path}
                        end={item.path === '/'}
                        onClick={onClose}
                        className={({ isActive }) => `dc-sidebar-link${isActive ? ' active' : ''}`}
                      >
                        <Icon name={item.icon} />
                        <span>{item.label}</span>
                      </NavLink>
                    ))}
                    {g.planned.map((p) => (
                      <span key={p.id} className="dc-sidebar-link dc-sidebar-link--planned" title="در نقشهٔ محصول — هنوز ساخته نشده">
                        <Icon name={p.icon} />
                        <span>{p.label}</span>
                        <em className="dc-nav-soon">به‌زودی</em>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {isAdmin && (
          <NavLink to="/about" onClick={onClose} className="dc-sidebar-about">
            <Icon name="info" />
            <span>درباره</span>
          </NavLink>
        )}
      </aside>
    </>
  );
}
