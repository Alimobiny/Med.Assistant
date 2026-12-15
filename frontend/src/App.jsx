import { Routes, Route, Navigate } from 'react-router-dom';
import AppLayout from './components/layout/AppLayout.jsx';
import { RequireAuth, RequireModule, RequireAdmin } from './components/layout/ProtectedRoute.jsx';
import LoginScreen from './components/auth/LoginScreen.jsx';
import DashboardScreen from './components/dashboard/DashboardScreen.jsx';
import PatientsScreen from './components/patients/PatientsScreen.jsx';
import AppointmentsScreen from './components/appointments/AppointmentsScreen.jsx';
// «ویزیت‌های بالینی» — clinical visit records, patients-module gated.
import EncountersScreen from './components/encounters/EncountersScreen.jsx';
// «پیگیری نتایج» — lab/imaging follow-up queues (blueprint stage 2).
import LabFollowupScreen from './components/lab-followup/LabFollowupScreen.jsx';
// «دارو و نسخه» — prescriptions + the curated drug-interaction warning engine
// (M4). Warnings inform, never block: the physician decides.
import PrescriptionsScreen from './components/prescriptions/PrescriptionsScreen.jsx';
// «بستری و تحویل شیفت» — admissions board + append-only shift handover ledger
// (migration 045, the last planned sidebar item — activated 2026-11-08).
import InpatientScreen from './components/inpatient/InpatientScreen.jsx';
// «میز کار بالینی» — the multi-patient board: several patients at once, with
// per-patient attention counts and the task/responsibility workflow.
import WorkstationScreen from './components/workstation/WorkstationScreen.jsx';
import FinanceScreen from './components/finance/FinanceScreen.jsx';
import InsuranceScreen from './components/insurance/InsuranceScreen.jsx';
import ServicesScreen from './components/services/ServicesScreen.jsx';
import InventoryScreen from './components/inventory/InventoryScreen.jsx';
import StaffScreen from './components/staff/StaffScreen.jsx';
import UsersScreen from './components/users/UsersScreen.jsx';
import ReportsScreen from './components/reports/ReportsScreen.jsx';
import SettingsScreen from './components/settings/SettingsScreen.jsx';
import ProfileScreen from './components/profile/ProfileScreen.jsx';
import AboutScreen from './components/about/AboutScreen.jsx';
import ClinicalDeskScreen from './components/clinical-desk/ClinicalDeskScreen.jsx';
import KnowledgeScreen from './components/knowledge/KnowledgeScreen.jsx';
import RoadmapScreen from './components/roadmap/RoadmapScreen.jsx';
// «دارونامه» — the browsable drug reference (M15): the same datasets the
// warning engine reasons on, read-only. Login-only guard like the knowledge
// library — static pharmacology reference, no patient data.
import PharmacopoeiaScreen from './components/pharmacopoeia/PharmacopoeiaScreen.jsx';
// M11 patient portal — a standalone mini-app (own auth: access code → dc_pat
// cookie), mounted OUTSIDE RequireAuth/AppLayout: patients open /portal on
// their phone over the clinic Wi-Fi; the SPA fallback serves it same-origin.
import PortalApp from './portal/PortalApp.jsx';
// «پرتال بیمار» — the staff-side inbox for what patients send in: messages,
// appointment requests, and self-reported vitals (M11).
import PortalInboxScreen from './components/portal/PortalInboxScreen.jsx';
// «پروفایل مطب» — the clinic's specialty as app-wide state. Mounted once
// inside the authed app: every screen that gates a specialty surface reads it
// through useClinicProfile(). GENERAL until the server answers.
import { ClinicProfileProvider } from './context/ClinicProfileContext.jsx';

function guarded(module, level, Component) {
  return (
    <RequireModule module={module} level={level}>
      <Component />
    </RequireModule>
  );
}

export default function App() {
  return (
    <>
    <div className="dc-bg-layer" aria-hidden="true" />
    <Routes>
      <Route path="/login" element={<LoginScreen />} />
      {/* The patient portal lives outside the staff app chrome and the staff
          auth guard entirely — it authenticates with its own access-code
          session (dc_pat), never dc_at. */}
      <Route path="/portal/*" element={<PortalApp />} />
      <Route
        element={
          <RequireAuth>
            <ClinicProfileProvider>
              <AppLayout />
            </ClinicProfileProvider>
          </RequireAuth>
        }
      >
        <Route path="/" element={guarded('dashboard', 'view', DashboardScreen)} />
        {/* The multi-patient clinical board — patients-module gated like the
            other clinical surfaces. */}
        <Route path="/workstation" element={guarded('patients', 'view', WorkstationScreen)} />
        <Route path="/patients/*" element={guarded('patients', 'view', PatientsScreen)} />
        <Route path="/appointments" element={guarded('appointments', 'view', AppointmentsScreen)} />
        {/* Staff-side patient portal inbox — patients-module gated like the
            other patient-facing clinical surfaces. */}
        <Route path="/patient-portal" element={guarded('patients', 'view', PortalInboxScreen)} />
        {/* Clinical encounters: visit records — gated on the patients module
            like the tooth chart and treatment plans inside the patient file. */}
        <Route path="/encounters" element={guarded('patients', 'view', EncountersScreen)} />
        {/* Lab/imaging follow-up queues — patients-module gated. */}
        <Route path="/lab-followup" element={guarded('patients', 'view', LabFollowupScreen)} />
        <Route path="/prescriptions" element={guarded('patients', 'view', PrescriptionsScreen)} />
        {/* Inpatient admissions + shift handovers — patients-module gated. */}
        <Route path="/inpatient" element={guarded('patients', 'view', InpatientScreen)} />
        <Route path="/finance" element={guarded('finance', 'view', FinanceScreen)} />
        <Route path="/insurance" element={guarded('insurance', 'view', InsuranceScreen)} />
        <Route path="/services" element={guarded('services', 'view', ServicesScreen)} />
        <Route path="/inventory" element={guarded('inventory', 'view', InventoryScreen)} />
        <Route path="/staff" element={guarded('staff', 'view', StaffScreen)} />
        <Route path="/users" element={guarded('users', 'view', UsersScreen)} />
        <Route path="/reports" element={guarded('reports', 'view', ReportsScreen)} />
        {/* The personal workspace: guarded by login only — no RequireModule,
            it belongs to the user, not to a clinic permission. */}
        <Route path="/desk" element={<ClinicalDeskScreen />} />
        {/* The personal clinical knowledge library: same login-only guard. */}
        <Route path="/knowledge/*" element={<KnowledgeScreen />} />
        {/* دارونامه — drug reference; login-only, no module permission (the
            knowledge-library contract: reference material, not clinic data). */}
        <Route path="/pharmacopoeia" element={<PharmacopoeiaScreen />} />
        {/* نقشهٔ محصول — the honest module-status map (static, informational):
            login only, like the personal workspace. */}
        <Route path="/roadmap" element={<RoadmapScreen />} />
        <Route path="/profile" element={<ProfileScreen />} />
        <Route path="/settings" element={<SettingsScreen />} />
        <Route path="/about" element={<RequireAdmin><AboutScreen /></RequireAdmin>} />
        {/* Any unknown URL (a stale bookmark, a typo) rendered an empty layout
            shell with no way out. Send it to the dashboard instead. */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
    </>
  );
}
