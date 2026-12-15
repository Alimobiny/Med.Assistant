import { useNavigate } from 'react-router-dom';
import Icon from '../common/Icon.jsx';

const TONES = {
  primary: { bg: 'var(--primary-soft)', fg: 'var(--primary-dark)' },
  purple: { bg: 'var(--purple-bg)', fg: 'var(--purple)' },
  success: { bg: 'var(--success-bg)', fg: 'var(--success)' },
  warn: { bg: 'var(--warn-bg)', fg: 'var(--warn)' },
};

// `to` makes the whole card a shortcut into the matching screen — quicker access
// straight from the dashboard. Without it the card is plain (non-interactive).
export default function StatCard({ icon, label, value, tone = 'primary', to }) {
  const navigate = useNavigate();
  const t = TONES[tone] || TONES.primary;
  const clickable = !!to;
  return (
    <div
      className={`dc-card dc-card--glass dc-stat-card${clickable ? ' dc-stat-card--link' : ''}`}
      onClick={clickable ? () => navigate(to) : undefined}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onKeyDown={clickable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(to); } } : undefined}
    >
      <div className="dc-stat-icon" style={{ background: t.bg, color: t.fg }}>
        <Icon name={icon} />
      </div>
      <div>
        <div className="dc-stat-value">{value}</div>
        <div className="dc-stat-label">{label}</div>
      </div>
      {clickable && <Icon name="chevron_left" className="dc-stat-go" />}
    </div>
  );
}
