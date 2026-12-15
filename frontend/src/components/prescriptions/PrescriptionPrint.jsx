import { useAuth } from '../../context/AuthContext.jsx';
import { dateInfo, displayDate, isoToJalaliInput } from '../../utils/jalaliClient.js';
import PrintLetterhead from '../common/PrintLetterhead.jsx';
import './PrescriptionPrint.css';

// «نسخهٔ پزشکی» — the formal printable prescription sheet.
//
// The sheet follows the house print convention (styles/print.css, the same
// technique as FinanceScreen): its root carries dc-print-only, so it lives in
// the DOM as the print preview but is hidden on screen, and on paper it is
// the ONLY thing this screen contributes — PrescriptionPrint.css scopes every
// other section of .dc-rx-screen away inside @media print. The letterhead is
// the shared PrintLetterhead (clinic identity from Settings «مشخصات مطب»).
//
// DOCTRINE — what may appear on paper: this is a formal clinical document, so
// it carries ONLY the prescription itself (ACTIVE drugs, patient identity,
// prescriber, dates). Clinical decision support — interaction warnings,
// allergies, conditions — is intentionally NEVER passed into this component
// and never rendered here: warnings stay on-screen only (they guide the
// physician's decision; they are not part of the formal document, and that
// safety context must not leak onto a printout that leaves the clinic).

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// The DATE a drug was started. The list rows carry the backend's Jalali
// display string (startedAtDisplay) — started_at itself is a plain ISO
// 'YYYY-MM-DD' that would print Gregorian — shown through the same
// calendar-aware displayDate as the on-screen table. Legacy shapes fall back
// to the stamp's date part ({ date, time } Jalali stamp, or an ISO string).
function startDateLabel(row) {
  if (row.startedAtDisplay) return displayDate(row.startedAtDisplay);
  const stamp = row.startedAt;
  const raw = typeof stamp === 'string' ? stamp : stamp?.date;
  if (!raw) return '—';
  return displayDate(ISO_DATE.test(raw) ? isoToJalaliInput(raw) : raw);
}

export default function PrescriptionPrint({ patient, rows }) {
  // The prescriber of record is whoever PRESCRIBED the drugs — prescribedByName
  // rides on the list rows the screen passes through — not whoever happens to
  // be printing. Mixed prescribers get a per-row column and are all named on
  // the signer line; only legacy rows with no recorded prescriber fall back to
  // the signed-in clinician (useAuth), paired with the blank «مهر و امضا» box.
  const { user } = useAuth();
  const rowPrescribers = [...new Set(rows.map((r) => r.prescribedByName).filter(Boolean))];
  const showRowPrescriber = rowPrescribers.length > 1;
  const prescriberName = rowPrescribers.length > 0
    ? rowPrescribers.join('، ')
    : user?.name || user?.displayName || user?.username || '—';
  const today = dateInfo(new Date());

  return (
    <div className="dc-print-only dc-rx-sheet">
      <PrintLetterhead title="نسخهٔ پزشکی" />

      <div className="dc-rx-sheet-meta">
        <span>نام بیمار: <strong>{patient.name}</strong></span>
        <span>کد بیمار: <strong>{patient.code || '—'}</strong></span>
      </div>

      <table className="dc-table dc-rx-sheet-table">
        <thead>
          <tr>
            <th>دارو</th>
            <th>دوز</th>
            <th>بسامد مصرف</th>
            <th>مدت</th>
            <th>تاریخ شروع</th>
            {showRowPrescriber && <th>تجویزکننده</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id ?? i}>
              {/* The row number shares the drug cell (a formal sheet numbers
                  its items) so the printed drug text stays distinct from the
                  on-screen table's bare name. */}
              <td className="dc-rx-sheet-drug">{`${i + 1}. ${r.drugName}`}</td>
              <td>{r.dose || '—'}</td>
              <td>{r.frequency || '—'}</td>
              <td>{r.durationDays ? `${r.durationDays} روز` : '—'}</td>
              <td>{startDateLabel(r)}</td>
              {showRowPrescriber && <td>{r.prescribedByName || '—'}</td>}
            </tr>
          ))}
        </tbody>
      </table>

      <div className="dc-rx-sheet-sign">
        <div className="dc-rx-sheet-prescriber">
          <span className="dc-rx-sheet-prescriber-label">تجویزکننده:</span>
          <strong className="dc-rx-sheet-prescriber-name">{prescriberName}</strong>
        </div>
        <div className="dc-rx-sheet-stamp">مهر و امضا</div>
      </div>

      <footer className="dc-rx-sheet-foot">
        <span>تاریخ چاپ: {today.display}</span>
        <span>این نسخه توسط نرم‌افزار مدیریت مطب صادر شده است</span>
      </footer>
    </div>
  );
}
