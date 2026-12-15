import { useEffect, useState } from 'react';
import Icon from '../../common/Icon.jsx';
import ReferralLetterPrint from './ReferralLetterPrint.jsx';
import CertificatePrint from './CertificatePrint.jsx';
import CaseSummaryPrint from './CaseSummaryPrint.jsx';
import './PatientPrints.css';

// «برگه‌های چاپی پرونده» — the patient record's print actions: برگ ارجاع،
// گواهی، خلاصهٔ پرونده. One sheet at a time opens INLINE under the record
// header (never in a Modal — print.css hides .dc-modal-overlay on paper).
//
// Print isolation: while a sheet is open, <body> carries PATIENT_DOC_SCOPE and
// PatientPrints.css deny-lists every on-screen section of the patients screen
// under it. A scoping class on PatientDetail's own root would not do: the
// page header and the roster column (.dc-patient-list — OTHER patients'
// names) belong to the parent PatientsScreen, outside PatientDetail, and a
// descendant selector cannot reach them without :has().
export const PATIENT_DOC_SCOPE = 'dc-print-patient-doc';

const DOCS = [
  { id: 'referral', label: 'برگ ارجاع', icon: 'forward_to_inbox', Sheet: ReferralLetterPrint },
  { id: 'certificate', label: 'گواهی', icon: 'workspace_premium', Sheet: CertificatePrint },
  { id: 'summary', label: 'خلاصهٔ پرونده', icon: 'summarize', Sheet: CaseSummaryPrint },
];

export default function PatientPrints({ patient }) {
  const [docId, setDocId] = useState(null);

  // A sheet belongs to the patient it was opened for: switching closes it.
  useEffect(() => { setDocId(null); }, [patient.id]);

  useEffect(() => {
    if (!docId) return undefined;
    document.body.classList.add(PATIENT_DOC_SCOPE);
    return () => document.body.classList.remove(PATIENT_DOC_SCOPE);
  }, [docId]);

  const active = DOCS.find((d) => d.id === docId);

  return (
    <>
      <div className="dc-pt-doc-bar" role="group" aria-label="برگه‌های چاپی">
        <span className="dc-pt-doc-bar-label">
          <Icon name="print" /> برگه‌های چاپی:
        </span>
        {DOCS.map((d) => (
          <button
            key={d.id}
            type="button"
            className={`dc-btn${docId === d.id ? ' dc-btn--primary' : ''}`}
            aria-pressed={docId === d.id}
            onClick={() => setDocId(docId === d.id ? null : d.id)}
          >
            <Icon name={d.icon} /> {d.label}
          </button>
        ))}
      </div>
      {active && (
        <active.Sheet key={`${active.id}-${patient.id}`} patient={patient} onClose={() => setDocId(null)} />
      )}
    </>
  );
}
