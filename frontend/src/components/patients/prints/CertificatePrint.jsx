import { useState } from 'react';
import { useAuth } from '../../../context/AuthContext.jsx';
import FormField from '../../common/FormField.jsx';
import PrintLetterhead, {
  hasPrintValue, PrintDocPanel, PrintFooter, PrintPatientFields, PrintSignature,
} from '../../common/PrintLetterhead.jsx';
import { dateInfo } from '../../../utils/jalaliClient.js';

// «گواهی» — a medical certificate from the patient record, same inline
// pattern as «برگ ارجاع»: an editable text (prefilled with the standard
// wording) + a live paper preview, then window.print(). PHI: identity
// allow-list (name / code / national id) plus the editable text only — the
// record's clinical data never lands on a certificate unless the physician
// writes it in.

function honorificOf(sex) {
  if (sex === 'مرد') return 'آقای';
  if (sex === 'زن') return 'خانم';
  return 'آقای/خانم';
}

// The standard wording — «گواهی می‌شود آقای/خانم … به تاریخ … جهت ارائه به
// مراجع مربوطه» — dated today in the user's calendar; freely editable.
export function defaultCertificateText(patient, today = dateInfo(new Date())) {
  const nationalId = hasPrintValue(patient.nationalId) ? ` به کد ملی ${patient.nationalId}` : '';
  return (
    `گواهی می‌شود ${honorificOf(patient.sex)} ${patient.name}${nationalId} به تاریخ ${today.display} ` +
    'به این مطب مراجعه نموده است. این گواهی بنا به درخواست ایشان جهت ارائه به مراجع مربوطه صادر می‌گردد.'
  );
}

export default function CertificatePrint({ patient, onClose }) {
  const { user } = useAuth();
  const [text, setText] = useState(() => defaultCertificateText(patient));
  const [doctor, setDoctor] = useState(user?.name || '');
  const canPrint = text.trim() !== '';

  return (
    <PrintDocPanel
      title="گواهی"
      printLabel="چاپ گواهی"
      canPrint={canPrint}
      printHint="برای چاپ، متن گواهی را بنویسید"
      onClose={onClose}
      sheetClassName="dc-pt-certificate-sheet"
      editor={(
        <>
          <FormField label="پزشک">
            <input
              className="dc-input"
              aria-label="پزشک گواهی‌دهنده"
              value={doctor}
              maxLength={120}
              onChange={(e) => setDoctor(e.target.value)}
            />
          </FormField>
          <FormField label="متن گواهی">
            <textarea
              className="dc-textarea"
              aria-label="متن گواهی"
              rows={5}
              value={text}
              maxLength={2000}
              onChange={(e) => setText(e.target.value)}
            />
          </FormField>
        </>
      )}
    >
      <PrintLetterhead title="گواهی پزشکی" />
      <PrintPatientFields patient={patient} fields={['name', 'code', 'nationalId']} />
      <p className="dc-doc-text dc-pt-certificate-text">{text.trim() || '—'}</p>
      <PrintSignature label="پزشک:" name={doctor.trim()} />
      <PrintFooter />
    </PrintDocPanel>
  );
}
