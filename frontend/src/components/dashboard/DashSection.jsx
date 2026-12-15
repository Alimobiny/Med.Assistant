import { useEffect, useState } from 'react';
import Icon from '../common/Icon.jsx';
import './DashSection.css';

// Collapsible dashboard section — the dashboard's answer to the same idiom as
// MedicalHistoryTab's Section / Sidebar groups (button header + aria-expanded
// + expand_less/expand_more caret), but dashboard-scoped. Open/closed state
// persists PER SECTION in localStorage, ThemeContext-style: key
// `dc-dash-collapse` holds a JSON map {sectionId: collapsed}. A missing key,
// corrupted JSON, or a non-object value falls back to `defaultOpen` — storage
// is a cache, never a source of truth.

const STORAGE_KEY = 'dc-dash-collapse';

function readMap() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {}; // corrupted JSON → behave as if nothing was saved
  }
}

function writeMap(map) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* storage unavailable (private mode) — collapse just won't persist */
  }
}

function collapsedFor(map, id, defaultOpen) {
  const saved = map[id];
  if (saved === true) return true;
  if (saved === false) return false;
  return !defaultOpen;
}

// Tiny shared store so the PageHeader «بازکردن همه / بستن همه» button can
// rewrite every section at once: mounted sections re-sync from storage on
// each broadcast. No React context needed — the map IS the state.
const listeners = new Set();
function broadcast() {
  listeners.forEach((sync) => sync());
}

// True when every given section id is explicitly collapsed in storage
// (sections default to open, so "no saved state" counts as open).
function allSectionsCollapsed(ids) {
  const map = readMap();
  return ids.length > 0 && ids.every((id) => map[id] === true);
}

/** Rewrite the WHOLE collapse map at once (the toggle-all header button). */
export function setAllSectionsCollapsed(ids, collapsed) {
  writeMap(Object.fromEntries(ids.map((id) => [id, collapsed])));
  broadcast();
}

/**
 * Live "are all of these sections collapsed?" — re-evaluated on every
 * collapse change (single header toggles included) and whenever the id list
 * changes (e.g. the inventory section appears once the summary loads), so the
 * toggle-all label always matches what is on screen.
 */
export function useAllSectionsCollapsed(ids) {
  const key = ids.join('|');
  const [all, setAll] = useState(() => allSectionsCollapsed(ids));
  useEffect(() => {
    const current = key ? key.split('|') : [];
    const sync = () => setAll(allSectionsCollapsed(current));
    sync();
    listeners.add(sync);
    return () => listeners.delete(sync);
  }, [key]);
  return all;
}

export default function DashSection({ id, title, icon, badge, defaultOpen = true, children }) {
  const [collapsed, setCollapsed] = useState(() => collapsedFor(readMap(), id, defaultOpen));

  useEffect(() => {
    const sync = () => setCollapsed(collapsedFor(readMap(), id, defaultOpen));
    listeners.add(sync);
    return () => listeners.delete(sync);
  }, [id, defaultOpen]);

  const toggle = () => {
    const next = !collapsedFor(readMap(), id, defaultOpen);
    writeMap({ ...readMap(), [id]: next }); // other sections keep their state
    broadcast();
  };

  return (
    <section className="dc-card dc-dash-sec">
      <h3 className="dc-dash-sec-heading">
        <button
          type="button"
          className="dc-dash-sec-head"
          aria-expanded={!collapsed}
          aria-controls={`dc-dash-sec-${id}`}
          onClick={toggle}
        >
          {icon && <Icon name={icon} className="dc-dash-sec-icon" />}
          <span className="dc-dash-sec-title">{title}</span>
          {badge != null && badge !== false && <span className="dc-dash-sec-badge">{badge}</span>}
          <Icon name={collapsed ? 'expand_more' : 'expand_less'} className="dc-dash-sec-caret" />
        </button>
      </h3>
      {!collapsed && (
        <div className="dc-dash-sec-body" id={`dc-dash-sec-${id}`}>
          {children}
        </div>
      )}
    </section>
  );
}
