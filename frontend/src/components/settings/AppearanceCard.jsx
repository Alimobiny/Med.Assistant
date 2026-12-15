import { useTheme } from '../../context/ThemeContext.jsx';
import Icon from '../common/Icon.jsx';

const OPTIONS = [
  { id: 'light', label: 'حالت روز', icon: 'light_mode' },
  { id: 'dark', label: 'حالت شب', icon: 'dark_mode' },
];

export default function AppearanceCard() {
  const { theme, setTheme } = useTheme();

  return (
    <section className="dc-card dc-settings-card">
      <h3>ظاهر برنامه</h3>
      <p className="dc-settings-hint">تم رنگی برنامه را متناسب با محیط کار خود انتخاب کنید.</p>
      <div className="dc-theme-options">
        {OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={`dc-theme-option${theme === opt.id ? ' active' : ''}`}
            onClick={() => setTheme(opt.id)}
          >
            <Icon name={opt.icon} />
            {opt.label}
          </button>
        ))}
      </div>
    </section>
  );
}
