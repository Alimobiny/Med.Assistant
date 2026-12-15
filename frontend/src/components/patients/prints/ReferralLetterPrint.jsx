import { useState } from 'react';
import { useAuth } from '../../../context/AuthContext.jsx';
import FormField from '../../common/FormField.jsx';
import PrintLetterhead, {
  PrintDocPanel, PrintFooter, PrintPatientFields, PrintSignature,
} from '../../common/PrintLetterhead.jsx';

// «برگ ارجاع» — a referral letter written from the patient record.
//
// Modal-free (print.css hides .dc-modal-overlay on paper): the editor fields
// and a live paper preview sit inline under the record header (PatientPrints
// hosts it), and the .dc-print-only sheet is what window.print() puts on
// paper. PHI: the letter carries the identity allow-list (PrintPatientFields)
// plus ONLY what the physician types here — no record data (conditions,
// medications, contact details, balances) is pulled onto it.
//
// The referring doctor defaults to the signed-in user but stays editable: a
// letter prepared at the front desk is still signed by the physician.

const BLANK_LINE = '..................................................';

export default function ReferralLetterPrint({ patient, onClose }) {
  const { user } = useAuth();
  const [destination, setDestination] = useState('');
  const [reason, setReason] = useState('');
  const [doctor, setDoctor] = useState(user?.name || '');
  const canPrint = reason.trim() !== '';

  return (
    <PrintDocPanel
      title="برگ ارجاع"
      printLabel="چاپ برگ ارجاع"
      canPrint={canPrint}
      printHint="برای چاپ، متن یا دلیل ارجاع را بنویسید"
      onClose={onClose}
      sheetClassName="dc-pt-referral-sheet"
      editor={(
        <>
          <FormField label="مقصد ارجاع">
            <input
              className="dc-input"
              aria-label="مقصد ارجاع"
              value={destination}
              maxLength={200}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="مثلاً: متخصص قلب و عروق — درمانگاه تخصصی …"
            />
          </FormField>
          <FormField label="پزشک ارجاع‌دهنده">
            <input
              className="dc-input"
              aria-label="پزشک ارجاع‌دهنده"
              value={doctor}
              maxLength={120}
              onChange={(e) => setDoctor(e.target.value)}
            />
          </FormField>
          <FormField label="متن / دلیل ارجاع">
            <textarea
              className="dc-textarea"
              aria-label="متن ارجاع"
              rows={4}
              value={reason}
              maxLength={2000}
              onChange={(e) => setReason(e.target.value)}
              placeholder="شرح مختصر وضعیت بیمار و آنچه از همکار محترم درخواست می‌شود…"
            />
          </FormField>
        </>
      )}
    >
      <PrintLetterhead title="برگ ارجاع" />
      <div className="dc-doc-fields">
        <span>
          به: <strong>{destination.trim() || BLANK_LINE}</strong>
        </span>
      </div>
      <PrintPatientFields patient={patient} />
      <p className="dc-doc-text">با سلام و احترام،</p>
      <p className="dc-doc-text">بیمار با مشخصات فوق جهت بررسی و اقدام لازم به حضورتان ارجاع می‌گردد.</p>
      <h4 className="dc-doc-section-title">دلیل ارجاع</h4>
      <p className="dc-doc-text dc-pt-referral-reason">{reason.trim() || '—'}</p>
      <p className="dc-doc-text">با تشکر</p>
      <PrintSignature label="پزشک ارجاع‌دهنده:" name={doctor.trim()} />
      <PrintFooter />
    </PrintDocPanel>
  );
}
