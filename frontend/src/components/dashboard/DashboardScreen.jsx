import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { dashboardApi, activityLogApi, appointmentsApi, labFollowupApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useClinicProfile } from '../../context/ClinicProfileContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import { fmtMoney, moneyUnit } from '../../utils/format.js';
import { todayIso } from '../../utils/jalaliClient.js';
import StatCard from './StatCard.jsx';
import ActivityFeed from './ActivityFeed.jsx';
import InventoryAlerts from './InventoryAlerts.jsx';
import DashSection, { setAllSectionsCollapsed, useAllSectionsCollapsed } from './DashSection.jsx';
import Avatar from '../common/Avatar.jsx';
import { APPT_STATUS } from '../../utils/constants.js';
import { productMapCounts } from '../../utils/productMap.js';
import './DashboardScreen.css';

// Quick-access tiles — only those the current user may view are shown.
const SHORTCUTS = [
  { module: 'patients', path: '/patients', label: 'بیماران', icon: 'groups', tone: 't-teal' },
  { module: 'appointments', path: '/appointments', label: 'نوبت‌دهی', icon: 'calendar_month', tone: 't-blue' },
  { module: 'finance', path: '/finance', label: 'مالی', icon: 'payments', tone: 't-green' },
  { module: 'insurance', path: '/insurance', label: 'بیمه', icon: 'verified_user', tone: 't-purple' },
  { module: 'services', path: '/services', label: 'خدمات و تعرفه', icon: 'request_quote', tone: 't-teal' },
  { module: 'inventory', path: '/inventory', label: 'انبار', icon: 'inventory_2', tone: 't-orange' },
  { module: 'staff', path: '/staff', label: 'پرسنل', icon: 'badge', tone: 't-blue' },
  { module: 'reports', path: '/reports', label: 'گزارش‌ها', icon: 'monitoring', tone: 't-purple' },
];

// The home page is a stack of categorized, collapsible sections (DashSection).
// Each one's open/closed state persists per user-agent; the header button
// opens/closes them all at once.
export default function DashboardScreen() {
  const { showError } = useToast();
  const { can, user } = useAuth();
  const navigate = useNavigate();
  const [summary, setSummary] = useState(null);
  const [activity, setActivity] = useState([]);
  const [todayAppts, setTodayAppts] = useState([]);
  const [lfSummary, setLfSummary] = useState(null);

  useEffect(() => {
    // todayIso() is local-time; new Date().toISOString() is UTC and so asked for
    // yesterday's appointments until 03:30 every morning.
    // Each call stands alone: one failing (e.g. a role without appointments
    // access getting a 403) must not blank the whole home page.
    dashboardApi.summary().then(setSummary).catch(showError);
    activityLogApi.list(8).then(setActivity).catch(showError);
    if (can('appointments', 'view')) {
      appointmentsApi.list({ date: todayIso() }).then(setTodayAppts).catch(showError);
    }
    // «پیگیری نتایج» attention counts — silent on failure (roles without
    // access simply see no card).
    if (can('patients', 'view')) {
      labFollowupApi.summary().then(setLfSummary).catch(() => {});
    }
  }, []);

  const firstName = (user?.name || '').split(/\s+/)[0] || 'کاربر';
  const isAdmin = user?.role === 'admin';
  const shortcuts = SHORTCUTS.filter((s) => can(s.module, 'view'));
  // Specialty modules count only in a clinic of that specialty (M17) — the
  // teaser must agree with the map it links to.
  const { isDental } = useClinicProfile();
  const pmCounts = productMapCounts({ isDental });

  // Permission-aware KPI cards (financial figures hidden without finance access).
  const money = (n) => (summary ? `${fmtMoney(n)}` : '—');
  const kpis = [
    can('appointments', 'view') && { icon: 'calendar_month', label: 'نوبت‌های امروز', value: summary?.appointmentsToday ?? '—', tone: 'primary', to: '/appointments' },
    can('finance', 'view') && { icon: 'payments', label: `درآمد امروز (${moneyUnit()})`, value: money(summary?.revenueToday), tone: 'success', to: '/finance' },
    can('finance', 'view') && { icon: 'account_balance_wallet', label: `مطالبات از بیماران (${moneyUnit()})`, value: money(summary?.outstandingBalance), tone: 'warn', to: '/finance' },
    can('patients', 'view') && { icon: 'clinical_notes', label: 'درمان‌های در جریان', value: summary?.pendingTreatments ?? '—', tone: 'purple', to: '/patients' },
  ].filter(Boolean);
  const canOpenPatient = can('patients', 'view');
  // «خلاصهٔ مطب» — clinic-wide totals the summary endpoint already sends
  // (no extra request). Same gates as the KPIs: money behind finance, stock
  // behind inventory; the patient count is shown to everyone (a link only
  // for those who may open the patient list).
  const clinicStats = [
    { icon: 'groups', label: 'کل بیماران', value: summary?.patientsTotal ?? '—', tone: 'primary', to: canOpenPatient ? '/patients' : undefined },
    can('finance', 'view') && { icon: 'trending_up', label: `درآمد این ماه (${moneyUnit()})`, value: money(summary?.revenueMonth), tone: 'success', to: '/finance' },
    can('finance', 'view') && { icon: 'verified_user', label: `مطالبات بیمه (${moneyUnit()})`, value: money(summary?.insuranceOutstanding), tone: 'purple', to: '/finance' },
    can('finance', 'view') && { icon: 'science', label: `هزینهٔ مواد این ماه (${moneyUnit()})`, value: money(summary?.materialCostMonth), tone: 'warn', to: '/finance' },
    can('inventory', 'view') && { icon: 'inventory_2', label: 'اقلام کم‌موجودی', value: summary?.lowStockCount ?? '—', tone: 'warn', to: '/inventory' },
  ].filter(Boolean);
  // InventoryAlerts renders nothing for an empty list — so the whole section
  // is skipped instead of leaving an empty collapsible shell.
  const invAlerts = can('inventory', 'view') ? summary?.inventoryAlerts ?? [] : [];
  // «پیگیری نتایج» — show the attention card only when something needs eyes.
  const lfAttention =
    lfSummary && (lfSummary.unreviewedResults > 0 || lfSummary.overdueRequests > 0 || lfSummary.overdueTasks > 0)
      ? lfSummary
      : null;

  // Ids of the sections actually on screen — the toggle-all button rewrites
  // exactly these in the persisted collapse map.
  const sectionIds = [
    'today',
    shortcuts.length > 0 && 'shortcuts',
    'summary',
    invAlerts.length > 0 && 'inventory',
    'activity',
    'roadmap',
  ].filter(Boolean);
  const allCollapsed = useAllSectionsCollapsed(sectionIds);
  // Rewrites the whole persisted map; every section (and this label) re-syncs.
  const toggleAll = () => setAllSectionsCollapsed(sectionIds, !allCollapsed);

  return (
    <div>
      <PageHeader
        title={`سلام ${firstName}، خوش آمدید 👋`}
        subtitle="نمای کلی امروز مطب"
        actions={
          <button type="button" className="dc-btn dc-dash-toggle-all" onClick={toggleAll}>
            <Icon name={allCollapsed ? 'unfold_more' : 'unfold_less'} />
            {allCollapsed ? 'بازکردن همه' : 'بستن همه'}
          </button>
        }
      />

      <div className="dc-dash-stack">
        <DashSection id="today" title="امروز" icon="today" badge={todayAppts.length || undefined}>
          <div className="dc-grid dc-stat-grid">
            {kpis.map((k, i) => (
              <StatCard key={i} icon={k.icon} label={k.label} value={k.value} tone={k.tone} to={k.to} />
            ))}
          </div>

          {/* «پیگیری نتایج» attention card — unreviewed/abnormal results and
              overdue follow-ups surface right on the home page (blueprint §2D). */}
          {lfAttention && canOpenPatient && (
            <button className="dc-lf-alert" onClick={() => navigate('/lab-followup')}>
              <Icon name="notification_important" />
              <span>
                {lfAttention.unreviewedResults > 0 && `${lfAttention.unreviewedResults} نتیجهٔ بررسی‌نشده`}
                {lfAttention.abnormalOpen > 0 && ` (${lfAttention.abnormalOpen} غیرطبیعی)`}
                {(lfAttention.unreviewedResults > 0) && (lfAttention.overdueRequests + lfAttention.overdueTasks > 0) && ' · '}
                {lfAttention.overdueRequests > 0 && `${lfAttention.overdueRequests} درخواست عقب‌افتاده`}
                {lfAttention.overdueRequests > 0 && lfAttention.overdueTasks > 0 && ' · '}
                {lfAttention.overdueTasks > 0 && `${lfAttention.overdueTasks} کار عقب‌افتاده`}
              </span>
              <Icon name="chevron_left" />
            </button>
          )}

          <div className="dc-dash-subhead">
            <h4>نوبت‌های امروز</h4>
            {can('appointments', 'view') && (
              <button className="dc-dash-link" onClick={() => navigate('/appointments')}>
                مشاهده تقویم <Icon name="arrow_back" />
              </button>
            )}
          </div>
          {todayAppts.length === 0 ? (
            <p className="dc-empty">نوبتی برای امروز ثبت نشده است.</p>
          ) : (
            <ul className="dc-today-list">
              {todayAppts.map((a) => {
                const st = APPT_STATUS[a.status] || APPT_STATUS.scheduled;
                const Tag = canOpenPatient ? 'button' : 'div';
                return (
                  <li key={a.id}>
                    <Tag
                      className={`dc-today-appt${canOpenPatient ? ' is-link' : ''}`}
                      onClick={canOpenPatient ? () => navigate(`/patients/${a.patientId}`) : undefined}
                      title={canOpenPatient ? `باز کردن پروندهٔ ${a.patientName}` : undefined}
                    >
                      <span className="dc-today-time">{a.time}</span>
                      <Avatar name={a.patientName} seed={a.patientId} size={36} />
                      <span className="dc-today-info">
                        <strong>{a.patientName}</strong>
                        <span>{a.treatment}{a.doctor ? ` · ${a.doctor}` : ''}</span>
                      </span>
                      <span className={`dc-badge dc-badge--${st.tone} dc-today-status`}>{st.label}</span>
                      {canOpenPatient && <Icon name="chevron_left" className="dc-today-go" />}
                    </Tag>
                  </li>
                );
              })}
            </ul>
          )}
        </DashSection>

        {shortcuts.length > 0 && (
          <DashSection id="shortcuts" title="دسترسی سریع" icon="bolt">
            <div className="dc-quick-grid">
              {shortcuts.map((s) => (
                <button key={s.path} type="button" className={`dc-quick-tile ${s.tone}`} onClick={() => navigate(s.path)}>
                  <span className="dc-quick-icon"><Icon name={s.icon} /></span>
                  <span className="dc-quick-label">{s.label}</span>
                  <Icon name="chevron_left" className="dc-quick-go" />
                </button>
              ))}
            </div>
          </DashSection>
        )}

        <DashSection id="summary" title="خلاصهٔ مطب" icon="insights">
          <div className="dc-grid dc-stat-grid">
            {clinicStats.map((k, i) => (
              <StatCard key={i} icon={k.icon} label={k.label} value={k.value} tone={k.tone} to={k.to} />
            ))}
          </div>
        </DashSection>

        {invAlerts.length > 0 && (
          <DashSection id="inventory" title="هشدارهای انبار" icon="warning" badge={invAlerts.length}>
            <InventoryAlerts items={invAlerts} />
          </DashSection>
        )}

        <DashSection id="activity" title="فعالیت‌ها" icon="history" badge={activity.length || undefined}>
          {/* Non-admins only ever receive their own log rows (activityLog route). */}
          {!isAdmin && <p className="dc-dash-caption">فعالیت‌های اخیر شما</p>}
          <ActivityFeed items={activity} />
        </DashSection>

        {/* Honest product map teaser: what is usable today, what waits on the
            commit gate, what is only planned — details on the roadmap screen. */}
        <DashSection id="roadmap" title="نقشهٔ محصول" icon="map">
          <p className="dc-dash-productmap-line">
            {`${pmCounts.ready} ماژول موجود و قابل استفاده · ${pmCounts.staged} کد کامل در Stage — منتظر گیت · ${pmCounts.planned} برنامه‌ریزی‌شده`}
          </p>
          <button className="dc-dash-link dc-dash-productmap-link" onClick={() => navigate('/roadmap')}>
            وضعیت کامل ماژول‌ها <Icon name="arrow_back" />
          </button>
        </DashSection>
      </div>
    </div>
  );
}
