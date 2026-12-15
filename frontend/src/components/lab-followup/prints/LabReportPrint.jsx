import { useEffect, useState } from 'react';
import { labFollowupApi } from '../../../api/resources.js';
import { useResource } from '../../../api/useResource.js';
import { patientResource } from '../../../api/patientResource.js';
import { useToast } from '../../../context/ToastContext.jsx';
import FormField from '../../common/FormField.jsx';
import PrintLetterhead, {
  PrintDocPanel, PrintFooter, PrintPatientFields, PrintSignature,
} from '../../common/PrintLetterhead.jsx';
import { displayDate } from '../../../utils/jalaliClient.js';
import { formatLabValue, formatRefRange, LAB_FLAG_LABEL, LAB_DOCTRINE_NOTE } from './labPrintFormat.js';
import './LabReportPrint.css';

// «جواب آزمایش» — the per-patient view of «پیگیری نتایج»: pick a patient,
// see ALL of their recorded results (GET /lab-followup/results?patientId=
// &state=all) on a paper preview, then window.print() the formal sheet.
//
// DOCTRINE PIN: the sheet shows the clinician's manual isAbnormal flag ONLY.
// valueNum is never compared with refLow/refHigh here (or anywhere in the
// app); an out-of-range number without the manual flag prints unflagged, and
// the sheet itself says so (LAB_DOCTRINE_NOTE).
//
// PHI: the picker roster is the shared patient cache (RULES.md #6); only rows
// of the chosen patient ever reach the sheet, whatever the response carries.

function LabReportBody({ patient, rows }) {
  return (
    <>
      <PrintLetterhead title="جواب آزمایش" />
      <PrintPatientFields patient={patient} fields={['name', 'code', 'sex', 'age']} />
      {rows === null ? (
        <p className="dc-doc-muted">در حال بارگذاری نتایج…</p>
      ) : rows.length === 0 ? (
        <p className="dc-doc-muted">برای این بیمار نتیجه‌ای ثبت نشده است.</p>
      ) : (
        <table className="dc-table dc-lf-report-table">
          <thead>
            <tr>
              <th>آزمایش</th>
              <th>نتیجه</th>
              <th>مقدار</th>
              <th>محدودهٔ مرجع</th>
              <th>علامت پزشک</th>
              <th>تاریخ دریافت</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-result-id={r.id}>
                <td>{r.requestTitle || '—'}</td>
                <td className="dc-lf-report-text">{r.valueText || '—'}</td>
                <td>{formatLabValue(r.valueNum, r.unit)}</td>
                <td>{formatRefRange(r.refLow, r.refHigh)}</td>
                <td>{r.isAbnormal === true && <span className="dc-doc-flag">{LAB_FLAG_LABEL}</span>}</td>
                <td>{r.receivedAt?.date ? displayDate(r.receivedAt.date) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="dc-doc-note">{LAB_DOCTRINE_NOTE}</p>
      <PrintSignature label="پزشک:" />
      <PrintFooter />
    </>
  );
}

export default function LabReportPrint() {
  const { showError } = useToast();
  const { data: patientsData, error: patientsError } = useResource(patientResource);
  const patients = patientsData || [];
  const [patientId, setPatientId] = useState('');
  const [rows, setRows] = useState(null); // null = loading (or no patient chosen)

  useEffect(() => {
    if (patientsError) showError(patientsError);
  }, [patientsError]);

  useEffect(() => {
    setRows(null);
    if (!patientId) return undefined;
    let live = true;
    labFollowupApi
      .listResults({ patientId, state: 'all' })
      .then((list) => {
        if (!live) return;
        setRows((Array.isArray(list) ? list : []).filter((r) => String(r.patientId) === String(patientId)));
      })
      .catch((err) => {
        if (!live) return;
        setRows([]);
        showError(err);
      });
    return () => { live = false; };
  }, [patientId]);

  const patient = patientId ? patients.find((p) => String(p.id) === String(patientId)) : undefined;
  const canPrint = Boolean(patient) && rows !== null && rows.length > 0;

  return (
    <div className="dc-lf-report">
      {/* .dc-filter-row: print.css already hides the picker on paper. */}
      <div className="dc-filter-row">
        <FormField label="بیمار">
          <select
            className="dc-select"
            aria-label="انتخاب بیمار برای جواب آزمایش"
            value={patientId}
            onChange={(e) => setPatientId(e.target.value)}
          >
            <option value="">— انتخاب بیمار —</option>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>{p.name} — {p.code}</option>
            ))}
          </select>
        </FormField>
      </div>

      {!patient ? (
        <div className="dc-card dc-lf-report-empty">
          <p className="dc-empty">برای دیدن و چاپ جواب آزمایش، یک بیمار را انتخاب کنید.</p>
        </div>
      ) : (
        <PrintDocPanel
          title={`جواب آزمایش — ${patient.name}`}
          printLabel="چاپ جواب آزمایش"
          canPrint={canPrint}
          printHint={rows === null ? 'نتایج در حال بارگذاری است' : 'برای این بیمار نتیجه‌ای ثبت نشده است'}
          onClose={() => setPatientId('')}
          sheetClassName="dc-lf-report-sheet"
        >
          <LabReportBody patient={patient} rows={rows} />
        </PrintDocPanel>
      )}
    </div>
  );
}
