import { useEffect, useState } from 'react';
import { reportsApi, dashboardApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import { fmtMoney } from '../../utils/format.js';
import { TREATMENT_STATUS, APPT_STATUS } from '../../utils/constants.js';
import RevenueChart from './RevenueChart.jsx';
import StatusDonut from './StatusDonut.jsx';
import TopServicesChart from './TopServicesChart.jsx';
import PatientGrowthChart from './PatientGrowthChart.jsx';
import DoctorPerformance from './DoctorPerformance.jsx';
import './ReportsScreen.css';

const TREATMENT_COLOR_MAP = Object.fromEntries(Object.values(TREATMENT_STATUS).map((v) => [v.label, v.fg]));
const APPT_COLOR_MAP = Object.fromEntries(Object.values(APPT_STATUS).map((v) => [v.label, v.fg]));

export default function ReportsScreen() {
  const { showError } = useToast();
  const { can } = useAuth();
  const canFinance = can('finance', 'view');
  const [summary, setSummary] = useState(null);
  const [revenue, setRevenue] = useState([]);
  const [treatmentStatus, setTreatmentStatus] = useState([]);
  const [topServices, setTopServices] = useState([]);
  const [patientGrowth, setPatientGrowth] = useState([]);
  const [apptStatus, setApptStatus] = useState([]);

  useEffect(() => {
    // Independent fetches: one failing chart must not blank the whole page, and
    // financial endpoints are only called by roles allowed to see them.
    dashboardApi.summary().then(setSummary).catch(showError);
    if (canFinance) reportsApi.revenueByMonth().then(setRevenue).catch(showError);
    reportsApi
      .treatmentStatus()
      .then((t) => setTreatmentStatus(t.map((x) => ({ ...x, label: TREATMENT_STATUS[x.status]?.label || x.status }))))
      .catch(showError);
    reportsApi.topServices().then(setTopServices).catch(showError);
    reportsApi.patientGrowth().then(setPatientGrowth).catch(showError);
    reportsApi
      .appointmentStatus()
      .then((a) => setApptStatus(a.map((x) => ({ ...x, label: APPT_STATUS[x.status]?.label || x.status }))))
      .catch(showError);
  }, []);

  return (
    <div>
      <PageHeader title="گزارش‌گیری مدیریتی" subtitle="تحلیل عملکرد و شاخص‌های کلیدی مطب" />

      <div className="dc-grid dc-stat-grid" style={{ marginBottom: 20 }}>
        {canFinance && (
          <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
            <div className="dc-stat-label">درآمد این ماه</div>
            <div className="dc-stat-value" style={{ color: 'var(--success)' }}>{summary?.revenueMonth != null ? fmtMoney(summary.revenueMonth) : '—'}</div>
          </div>
        )}
        {canFinance && (
          <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
            <div className="dc-stat-label">مطالبات از بیماران</div>
            <div className="dc-stat-value" style={{ color: 'var(--danger)' }}>{summary?.outstandingBalance != null ? fmtMoney(summary.outstandingBalance) : '—'}</div>
          </div>
        )}
        <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
          <div className="dc-stat-label">درمان‌های در جریان</div>
          <div className="dc-stat-value">{summary?.pendingTreatments ?? '—'}</div>
        </div>
        {canFinance && (
          <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
            <div className="dc-stat-label">هزینه مواد مصرفی (این ماه)</div>
            <div className="dc-stat-value">{summary?.materialCostMonth != null ? fmtMoney(summary.materialCostMonth) : '—'}</div>
          </div>
        )}
      </div>

      <div className="dc-grid dc-reports-grid">
        {canFinance && (
          <section className="dc-card dc-report-card" style={{ gridColumn: '1 / -1' }}>
            <h3>روند درآمد (۶ ماه اخیر)</h3>
            <RevenueChart data={revenue} />
          </section>
        )}

        {canFinance && <DoctorPerformance />}

        <section className="dc-card dc-report-card">
          <h3>وضعیت طرح‌های درمان</h3>
          <StatusDonut data={treatmentStatus} labelKey="label" valueKey="n" colorMap={TREATMENT_COLOR_MAP} />
        </section>

        <section className="dc-card dc-report-card">
          <h3>وضعیت نوبت‌ها (۳۰ روز اخیر)</h3>
          <StatusDonut data={apptStatus} labelKey="label" valueKey="n" colorMap={APPT_COLOR_MAP} />
        </section>

        <section className="dc-card dc-report-card">
          <h3>پرتکرارترین خدمات</h3>
          <TopServicesChart data={topServices} />
        </section>

        <section className="dc-card dc-report-card">
          <h3>رشد تعداد بیماران (ماهانه)</h3>
          <PatientGrowthChart data={patientGrowth} />
        </section>
      </div>
    </div>
  );
}
