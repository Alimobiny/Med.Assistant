import { usePreferences } from '../../context/PreferencesContext.jsx';
import Icon from '../common/Icon.jsx';

const CURRENCY_OPTIONS = [
  { id: 'toman', label: 'تومان', icon: 'payments' },
  { id: 'rial', label: 'ریال', icon: 'universal_currency_alt' },
];

const DATE_OPTIONS = [
  { id: 'jalali', label: 'شمسی (هجری)', icon: 'event' },
  { id: 'gregorian', label: 'میلادی', icon: 'calendar_month' },
];

export default function PreferencesCard() {
  const { currency, dateSystem, setCurrency, setDateSystem } = usePreferences();

  return (
    <section className="dc-card dc-settings-card">
      <h3>واحد نمایش قیمت و تاریخ</h3>
      <p className="dc-settings-hint">واحد پول و نوع تقویم برای نمایش قیمت‌ها و تاریخ‌ها در کل برنامه.</p>

      <div className="dc-pref-group">
        <span className="dc-pref-label">واحد پول</span>
        <div className="dc-theme-options">
          {CURRENCY_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`dc-theme-option${currency === opt.id ? ' active' : ''}`}
              onClick={() => setCurrency(opt.id)}
            >
              <Icon name={opt.icon} />
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="dc-pref-group">
        <span className="dc-pref-label">تقویم تاریخ‌ها</span>
        <div className="dc-theme-options">
          {DATE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`dc-theme-option${dateSystem === opt.id ? ' active' : ''}`}
              onClick={() => setDateSystem(opt.id)}
            >
              <Icon name={opt.icon} />
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <p className="dc-settings-hint dc-pref-note">
        <Icon name="info" /> پس از تغییر، برای به‌روزرسانی همهٔ صفحات یک‌بار بین بخش‌ها جابه‌جا شوید.
      </p>
    </section>
  );
}
