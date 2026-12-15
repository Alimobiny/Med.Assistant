import { useNavigate } from 'react-router-dom';
import Icon from '../common/Icon.jsx';
import { displayDate } from '../../utils/jalaliClient.js';

// Compact dashboard inventory-alert panel. Renders nothing unless there's at
// least one item that is low on stock, expired, or expiring soon — so a healthy
// inventory adds no noise to the dashboard.
export default function InventoryAlerts({ items }) {
  const navigate = useNavigate();
  if (!items || items.length === 0) return null;

  const severity = (it) => (it.expired ? 'expired' : it.expSoon ? 'soon' : 'low');
  const statusLabel = (it) => {
    if (it.expired) return 'منقضی شده';
    if (it.expSoon) return it.daysLeft <= 0 ? 'امروز منقضی می‌شود' : `${it.daysLeft} روز تا انقضا`;
    return 'کم‌موجودی';
  };
  const statusIcon = (it) => (it.expired ? 'error' : it.expSoon ? 'schedule' : 'inventory_2');

  return (
    <section className="dc-card dc-inv-alerts">
      <header className="dc-inv-alerts-head">
        <h3>
          <Icon name="warning" /> هشدارهای انبار
          <span className="dc-inv-alerts-count">{items.length}</span>
        </h3>
        <button className="dc-inv-alerts-link" onClick={() => navigate('/inventory')}>
          مدیریت انبار <Icon name="arrow_back" />
        </button>
      </header>

      <ul className="dc-inv-alert-list">
        {items.map((it) => (
          <li key={it.id}>
            <button
              type="button"
              className={`dc-inv-alert sev-${severity(it)}`}
              onClick={() => navigate('/inventory')}
              title="مدیریت انبار"
            >
              <span className="dc-inv-alert-chip"><Icon name={statusIcon(it)} /></span>
              <span className="dc-inv-alert-name">
                {it.name}
                <small>{it.category}</small>
              </span>
              <span className={`dc-inv-tag sev-${severity(it)}`}>{statusLabel(it)}</span>
              {it.low && (it.expired || it.expSoon) && <span className="dc-inv-tag sev-low">کم‌موجودی</span>}
              <span className="dc-inv-alert-meta">
                {it.expiry && (
                  <span>انقضا <b>{displayDate(it.expiry)}</b></span>
                )}
                <span>موجودی <b className={it.low ? 'is-low' : ''}>{it.qty.toLocaleString('en-US')} {it.unit}</b></span>
              </span>
              <Icon name="chevron_left" className="dc-inv-alert-go" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
