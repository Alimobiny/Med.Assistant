import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { patientsApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import Avatar from '../common/Avatar.jsx';
import Icon from '../common/Icon.jsx';
import { fmtMoney, fmtMoneyUnit } from '../../utils/format.js';
import PatientFormModal from './PatientFormModal.jsx';
import InfoTab from './tabs/InfoTab.jsx';
import MedicalTab from './tabs/MedicalTab.jsx';
import MedicalHistoryTab from './tabs/MedicalHistoryTab.jsx';
import VisitsTab from './tabs/VisitsTab.jsx';
import FilesTab from './tabs/FilesTab.jsx';
import ProblemsTab from './tabs/ProblemsTab.jsx';
// M17 — specialty surfaces. The dental chart and the treatment plans belong
// to a DENTAL clinic: the clinic profile decides whether they are shown at
// all (Settings → «پروفایل مطب»). A general clinic never sees a 32-tooth
// chart or a «طرح درمان» tab; nothing is deleted when they are hidden.
import ChartTab from './tabs/ChartTab.jsx';
import TreatmentTab from './tabs/TreatmentTab.jsx';
import ReferralsTab from './tabs/ReferralsTab.jsx';
import PatientPrints from './prints/PatientPrints.jsx';
import { useClinicProfile } from '../../context/ClinicProfileContext.jsx';

// General-medical profile (2026-10, completed M16): ارجاع‌ها (E10.2) tracks
// outbound referrals; the structured «شرح حال پزشکی» and the connected visit
// flow stay as they were.
const TABS = [
  { id: 'info', label: 'اطلاعات', icon: 'person' },
  { id: 'visits', label: 'ویزیت‌ها و پیگیری‌ها', icon: 'event_note' },
  { id: 'problems', label: 'مسائل و سیر', icon: 'timeline' },
  { id: 'medical', label: 'سوابق پزشکی', icon: 'medical_information' },
  { id: 'history', label: 'شرح حال پزشکی', icon: 'assignment' },
  { id: 'referrals', label: 'ارجاع‌ها', icon: 'outbound' },
  { id: 'files', label: 'فایل‌ها', icon: 'folder' },
];
// Mounted only in a dental clinic (see above). TreatmentTab had been written
// but never mounted — the plan pickers in the payment and claim forms were
// the only way to reach treatment plans.
const DENTAL_TABS = [
  { id: 'chart', label: 'نمودار دندان', icon: 'dentistry' },
  { id: 'treatment', label: 'طرح درمان', icon: 'assignment_turned_in' },
];

// «2 نسخه، 1 شرح حال پزشکی» — the server supplies label and count per chapter.
const chapterList = (chapters) => chapters.map((c) => `${c.count} ${c.label}`).join('، ');

export default function PatientDetail({ patientId, onChanged }) {
  const { showError, showToast } = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { can } = useAuth();
  const { isDental } = useClinicProfile();
  const canEdit = can('patients', 'edit');
  const canDelete = can('patients', 'full');
  const [patient, setPatient] = useState(null);
  const [tab, setTab] = useState('info');
  const [showEdit, setShowEdit] = useState(false);

  const tabs = isDental ? [...TABS, ...DENTAL_TABS] : TABS;
  // The profile can flip while this file is open (the admin, another tab): a
  // tab that just went away must not leave an empty panel behind.
  const activeTab = tabs.some((t) => t.id === tab) ? tab : 'info';

  const removePatient = async () => {
    // M17: the SERVER says what this delete would do — the chapters that block
    // it, what goes with the patient, and what stays detached — each with its
    // count. The dialog repeats that answer verbatim; it never guesses with a
    // generic sentence, and a blocked record is never offered a «تأیید» at all.
    let impact;
    try {
      impact = await patientsApi.deletionImpact(patient.id);
    } catch (err) {
      showError(err);
      return;
    }
    if (impact.blocked.length > 0) {
      showError(`این پرونده قابل حذف نیست: ${chapterList(impact.blocked)} ثبت‌شده دارد. سابقهٔ بالینی بدون بررسی از بین نمی‌رود.`);
      return;
    }
    const removed = impact.removed.length ? ` ${chapterList(impact.removed)} هم با آن پاک می‌شود.` : '';
    // «سوابق مالی و حسابرسی» — not just the money: the kept list also names
    // the audit trail, the assistant log and the SMS outbox (M17 reviewer fix).
    const kept = impact.kept.length ? ` ${chapterList(impact.kept)} برای حفظ سوابق مالی و حسابرسی می‌ماند ولی دیگر به بیماری متصل نیست.` : '';
    const ok = await confirm(`پروندهٔ «${patient.name}» برای همیشه حذف شود؟${removed}${kept} این کار قابل بازگشت نیست.`, 'حذف پروندهٔ بیمار');
    if (!ok) return;
    try {
      await patientsApi.remove(patient.id);
      showToast(`پروندهٔ «${patient.name}» حذف شد.`);
      onChanged?.();
      navigate('/patients', { replace: true });
    } catch (err) {
      showError(err);
    }
  };

  // Guards the patient-switch race: a slow response for the previous patient
  // must not land on top of the one now on screen.
  const liveId = useRef(patientId);
  liveId.current = patientId;
  const reload = useCallback(() => {
    const id = patientId;
    patientsApi
      .get(id)
      .then((p) => {
        if (String(id) === String(liveId.current)) setPatient(p);
      })
      .catch(showError);
  }, [patientId, showError]);

  useEffect(() => {
    setPatient(null);
    setTab('info');
    reload();
  }, [patientId, reload]);

  if (!patient) return <div className="dc-card dc-patient-detail dc-empty-panel">در حال بارگذاری…</div>;

  const balance = patient.balance;

  return (
    <section className="dc-card dc-patient-detail">
      <div className="dc-patient-header">
        <Avatar name={patient.name} seed={patient.id} size={56} />
        <div className="dc-patient-header-info">
          <h2>{patient.name}</h2>
          <span>
            کد {patient.code} · {patient.sex} {patient.age != null ? `· ${patient.age} ساله` : ''}
          </span>
        </div>
        {balance != null && (
          <div className="dc-patient-header-balance">
            <span>مانده حساب</span>
            <strong className={balance > 0 ? 'due' : ''}>{fmtMoneyUnit(balance)}</strong>
          </div>
        )}
        {canEdit && (
          <button className="dc-btn" onClick={() => setShowEdit(true)}>
            <Icon name="edit" /> ویرایش
          </button>
        )}
        {canDelete && (
          <button className="dc-btn dc-btn--danger" onClick={removePatient} title="حذف پروندهٔ بیمار">
            <Icon name="delete" /> حذف
          </button>
        )}
      </div>

      {/* «برگه‌های چاپی» — برگ ارجاع / گواهی / خلاصهٔ پرونده open inline
          here (never in a modal) with their own print isolation. */}
      <PatientPrints patient={patient} />

      <div className="dc-tabs">
        {tabs.map((t) => (
          <button key={t.id} className={`dc-tab${activeTab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
            <Icon name={t.icon} /> {t.label}
          </button>
        ))}
      </div>

      <div className="dc-tab-panel">
        {activeTab === 'info' && <InfoTab patient={patient} />}
        {activeTab === 'visits' && <VisitsTab patient={patient} canEdit={canEdit} onGoHistory={setTab} />}
        {activeTab === 'problems' && <ProblemsTab patient={patient} canEdit={canEdit} />}
        {activeTab === 'medical' && <MedicalTab patient={patient} canEdit={canEdit} onChanged={reload} />}
        {activeTab === 'history' && <MedicalHistoryTab patient={patient} canEdit={canEdit} />}
        {activeTab === 'referrals' && <ReferralsTab patientId={patient.id} canEdit={canEdit} />}
        {activeTab === 'files' && <FilesTab patientId={patient.id} canEdit={canEdit} />}
        {isDental && activeTab === 'chart' && <ChartTab patientId={patient.id} canEdit={canEdit} />}
        {isDental && activeTab === 'treatment' && (
          <TreatmentTab patientId={patient.id} canEdit={canEdit} canDelete={canDelete} onChanged={reload} />
        )}
      </div>

      {showEdit && (
        <PatientFormModal
          patient={patient}
          onClose={() => setShowEdit(false)}
          onSaved={() => {
            setShowEdit(false);
            reload();
            onChanged?.();
          }}
        />
      )}
    </section>
  );
}
