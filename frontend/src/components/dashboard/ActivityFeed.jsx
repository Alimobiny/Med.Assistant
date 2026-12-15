import Icon from '../common/Icon.jsx';
import { avatarColors } from '../../utils/constants.js';

export default function ActivityFeed({ items = [] }) {
  if (!items.length) return <p className="dc-empty">فعالیتی ثبت نشده است.</p>;
  return (
    <ul className="dc-activity-list">
      {items.map((item) => {
        const [bg, fg] = avatarColors(item.colorId);
        return (
          <li key={item.id}>
            <span className="dc-activity-icon" style={{ background: bg, color: fg }}>
              <Icon name={item.icon} />
            </span>
            <span className="dc-activity-text">
              <strong>{item.user}</strong> {item.action}
            </span>
            <span className="dc-activity-time">{item.time}</span>
          </li>
        );
      })}
    </ul>
  );
}
