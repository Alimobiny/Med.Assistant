import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { useClinicProfile } from '../../context/ClinicProfileContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import { PRODUCT_GROUPS, MODULE_STATUS, productMapCounts, visibleProductGroups } from '../../utils/productMap.js';
import './RoadmapScreen.css';

// A module card offers its link only when the current user can actually open
// the target — the same honesty rule the sidebar follows. Gated targets show
// a muted note instead of a link that would bounce off RequireModule.
function canOpen(mod, { can, isAdmin }) {
  if (!mod.path) return false;
  if (mod.adminOnly) return isAdmin;
  if (mod.module) return can(mod.module, 'view');
  return true;
}

const moduleCount = (groups) => groups.reduce((n, g) => n + g.modules.length, 0);

export default function RoadmapScreen() {
  const { can, user } = useAuth();
  // M17: specialty modules (the dental chart) are listed — and counted — only
  // in a clinic of that specialty. What is hidden is said out loud below.
  const { isDental } = useClinicProfile();
  const isAdmin = user?.role === 'admin';
  const groups = visibleProductGroups({ isDental });
  const counts = productMapCounts({ isDental });
  const hiddenCount = moduleCount(PRODUCT_GROUPS) - moduleCount(groups);

  return (
    <div className="dc-pm">
      <PageHeader
        title="نقشهٔ محصول"
        subtitle="وضعیت صریح حوزه‌های برنامه: چه چیزی امروز قابل استفاده است، چه چیزی کامل شده و منتظر گیت است، و چه چیزی برنامه‌ریزی‌شده."
      />

      <section className="dc-card dc-pm-summary">
        <div className="dc-pm-counts">
          <span className="dc-pm-count dc-pm-count--ready">
            <strong>{counts.ready}</strong> موجود و قابل استفاده
          </span>
          <span className="dc-pm-count dc-pm-count--staged">
            <strong>{counts.staged}</strong> کد کامل در Stage — منتظر گیت
          </span>
          <span className="dc-pm-count dc-pm-count--planned">
            <strong>{counts.planned}</strong> برنامه‌ریزی‌شده
          </span>
        </div>
        <p className="dc-pm-privacy">
          این صفحه فقط وضعیت ماژول‌ها را نشان می‌دهد و هیچ دادهٔ بیمار یا اطلاعات عملیاتی نمایش نمی‌دهد.
        </p>
        {hiddenCount > 0 && (
          <p className="dc-pm-privacy">
            {hiddenCount} ماژولِ تخصصی دندان‌پزشکی در پروفایل «مطب عمومی» پنهان است؛ مدیر می‌تواند آن را از «تنظیمات ← پروفایل مطب» روشن کند.
          </p>
        )}
      </section>

      <div className="dc-pm-legend">
        {Object.values(MODULE_STATUS).map((st) => (
          <span key={st.label} className="dc-pm-legend-item">
            <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
            <small>{st.hint}</small>
          </span>
        ))}
      </div>

      {groups.map((group) => (
        <section key={group.id} className="dc-pm-group">
          <h3 className="dc-pm-group-title">{group.title}</h3>
          <div className="dc-pm-grid">
            {group.modules.map((mod) => {
              const st = MODULE_STATUS[mod.status];
              const openable = canOpen(mod, { can, isAdmin });
              return (
                <article key={mod.id} className={`dc-card dc-pm-card dc-pm-card--${mod.status}`}>
                  <div className="dc-pm-card-head">
                    <Icon name={mod.icon} className="dc-pm-card-icon" />
                    <h4>{mod.title}</h4>
                    <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
                  </div>
                  <p className="dc-pm-note">{mod.note}</p>
                  {openable ? (
                    <Link className="dc-pm-open" to={mod.path}>
                      باز کردن <Icon name="arrow_back" />
                    </Link>
                  ) : mod.path ? (
                    <span className="dc-pm-locked">برای باز کردن، دسترسی لازم است.</span>
                  ) : mod.status === 'ready' ? (
                    // M16: a SHIPPED module can legitimately have no standalone
                    // page (the assistant lives inside the clinical screens).
                    <span className="dc-pm-locked">بخشی از صفحات بالینی است — صفحهٔ مستقل ندارد.</span>
                  ) : (
                    <span className="dc-pm-locked">هنوز صفحه‌ای ندارد — پس از ساخت افزوده می‌شود.</span>
                  )}
                  <code className="dc-pm-evidence" dir="ltr">{mod.evidence}</code>
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
