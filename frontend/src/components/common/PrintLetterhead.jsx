import Icon from './Icon.jsx';
import { useClinicInfo } from '../../context/PreferencesContext.jsx';
import { dateInfo, displayDate } from '../../utils/jalaliClient.js';
import { toFaDigits } from '../../utils/format.js';
import { APP_NAME } from '../../utils/branding.js';
import './PrintLetterhead.css';

// «سربرگ» — the shared print kit every printable sheet is built from.
//
// House print convention (styles/print.css): a sheet's root carries
// .dc-print-only — hidden on screen, the paper output on print — and each
// screen DENY-LISTS its own on-screen sections inside a scoped @media print
// block (PrescriptionPrint.css is the original). This module holds the parts
// all sheets share:
//   • PrintLetterhead (default) — clinic identity (Settings «مشخصات مطب» via
//     Preferences) + app name + the document title + today's date (dateInfo,
//     Jalali unless the user chose Gregorian).
//   • PrintPatientFields — the patient identity line, an ALLOW-LIST: contact
//     details, insurance and balances have no field here, so they cannot
//     reach paper by accident.
//   • PrintSignature / PrintFooter — the signer line with the blank «مهر و
//     امضا» box, and the print-date footer.
//   • PrintDocPanel — the on-screen, modal-free preview panel (title, print
//     and close buttons, optional editor fields, a WYSIWYG paper preview) plus
//     the .dc-print-only sheet itself. A sheet can never live in a Modal:
//     print.css hides .dc-modal-overlay on paper.
//
// Every sheet is black on white (explicit ink colours, never theme
// variables) so the printout is toner-friendly whatever the app theme.

// Printed while «مشخصات مطب» is still empty in Settings: a visible nudge, and
// the exact placeholder the prescription sheet carried before clinic identity
// existed.
export const CLINIC_NAME_PLACEHOLDER = 'درمانگاه — [نام مطب]';

// Backend summaries use '—' for an unrecorded value (nationalId, birthDate…).
export function hasPrintValue(v) {
  if (v === null || v === undefined) return false;
  const s = String(v).trim();
  return s !== '' && s !== '—';
}

export default function PrintLetterhead({ title, children }) {
  const { clinicName, clinicPhone, clinicAddress } = useClinicInfo();
  const today = dateInfo(new Date());

  return (
    <header className="dc-letterhead">
      <div className="dc-letterhead-clinic">
        <div className="dc-letterhead-name">{clinicName || CLINIC_NAME_PLACEHOLDER}</div>
        {clinicAddress && <div className="dc-letterhead-line">نشانی: {clinicAddress}</div>}
        {clinicPhone && (
          <div className="dc-letterhead-line">
            تلفن: <bdi dir="ltr">{clinicPhone}</bdi>
          </div>
        )}
      </div>
      <div className="dc-letterhead-doc">
        {title && <div className="dc-letterhead-title">{title}</div>}
        <div className="dc-letterhead-date">
          تاریخ: {today.weekday} {today.dayNum} {today.monthName} {today.year}
        </div>
        {children}
        <div className="dc-letterhead-app">{APP_NAME}</div>
      </div>
    </header>
  );
}

const PATIENT_FIELDS = {
  name: { label: 'نام بیمار', value: (p) => p.name },
  code: { label: 'کد بیمار', value: (p) => p.code },
  sex: { label: 'جنسیت', value: (p) => p.sex },
  age: { label: 'سن', value: (p) => (p.age !== null && p.age !== undefined ? `${toFaDigits(p.age)} سال` : null) },
  birthDate: { label: 'تاریخ تولد', value: (p) => (hasPrintValue(p.birthDate) ? displayDate(p.birthDate) : null) },
  nationalId: { label: 'کد ملی', value: (p) => p.nationalId },
};

export function PrintPatientFields({ patient, fields = ['name', 'code', 'sex', 'age', 'nationalId'] }) {
  return (
    <div className="dc-doc-fields">
      {fields.map((key) => {
        const def = PATIENT_FIELDS[key];
        if (!def) return null;
        const value = def.value(patient);
        return (
          <span key={key}>
            {def.label}: <strong>{hasPrintValue(value) ? value : '—'}</strong>
          </span>
        );
      })}
    </div>
  );
}

// The signer of record + the blank stamp box the clinic fills by hand. The box
// lands at the visual LEFT of the RTL row: the conventional corner for مهر و
// امضا on a Persian letterhead. Without a name the signer line stays a blank
// rule to be completed by hand — the sheet never guesses who signs.
export function PrintSignature({ label, name }) {
  return (
    <div className="dc-doc-sign">
      <div className="dc-doc-signer">
        <span className="dc-doc-signer-label">{label}</span>
        {hasPrintValue(name) ? (
          <strong className="dc-doc-signer-name">{name}</strong>
        ) : (
          <span className="dc-doc-signer-blank" aria-hidden="true" />
        )}
      </div>
      <div className="dc-doc-stamp">مهر و امضا</div>
    </div>
  );
}

export function PrintFooter({ note = 'این برگه توسط نرم‌افزار مدیریت مطب صادر شده است' }) {
  const today = dateInfo(new Date());
  return (
    <footer className="dc-doc-foot">
      <span>تاریخ چاپ: {today.display}</span>
      <span>{note}</span>
    </footer>
  );
}

// The on-screen preview panel + the print-only sheet. `children` is the
// document body, rendered twice: in the on-screen paper preview and in the
// .dc-print-only sheet. The sheet only exists while `canPrint` holds, so not
// even Ctrl+P can put an incomplete document on paper. The panel itself
// (.dc-doc-panel) never prints; which OTHER sections of the host screen
// disappear on paper is that screen's own scoped deny-list.
export function PrintDocPanel({
  title,
  printLabel,
  canPrint = true,
  printHint,
  onClose,
  sheetClassName = '',
  editor,
  children,
}) {
  return (
    <>
      <section className="dc-card dc-doc-panel" aria-label={title}>
        <div className="dc-doc-panel-head">
          <h3>
            <Icon name="print" /> {title}
          </h3>
          <div className="dc-doc-panel-actions">
            <button
              type="button"
              className="dc-btn dc-btn--primary"
              onClick={() => window.print()}
              disabled={!canPrint}
              title={canPrint ? undefined : printHint}
            >
              <Icon name="print" /> {printLabel}
            </button>
            <button type="button" className="dc-btn" onClick={onClose}>
              <Icon name="close" /> بستن
            </button>
          </div>
        </div>
        {editor && <div className="dc-form-grid dc-doc-panel-editor">{editor}</div>}
        <div className="dc-doc-paper">{children}</div>
      </section>
      {canPrint && <div className={`dc-print-only dc-doc-sheet ${sheetClassName}`.trim()}>{children}</div>}
    </>
  );
}
