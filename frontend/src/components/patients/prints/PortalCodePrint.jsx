import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import Icon from '../../common/Icon.jsx';
import PrintLetterhead, { PrintFooter, PrintPatientFields } from '../../common/PrintLetterhead.jsx';
import { clinicLanApi } from '../../../api/resources.js';

// «برگ دسترسی پرتال بیمار» (M11 WS2) — the printed hand-out for a
// JUST-ISSUED one-time access code. Doctrine: the sheet exists ONLY while
// the plaintext code is in hand — the parent renders it exclusively under
// the issued state (no code → no sheet, the warnings-never-print
// discipline), and the code itself never persists anywhere else (the server
// keeps only its sha256; PortalCodeCard holds it in local state).
//
// Why not the shared PrintDocPanel: the panel renders its .dc-print-only
// sheet twin right next to itself — but this sheet's host (PortalCodeCard)
// lives INSIDE the patients tab panel, whose on-screen content must never
// reach paper and is print-deny-listed below. An in-place sheet twin would
// be hidden by that deny-list forever. So this component keeps the panel
// PATTERN (title/print/close + WYSIWYG paper preview, never in a Modal) and
// portals the single real sheet twin to <body>, outside every hidden
// ancestor; PortalCodeCard.css scopes the deny-list via the body class
// added while the sheet is mounted (the PatientPrints.css pattern).
//
// The QR: the clinic-LAN state is fetched ONCE per sheet — and only when
// there is a code to print. GET /api/clinic-lan is open to every staff role
// with patients view (M11.2 — the code issuer is usually a doctor, not the
// admin), so a doctor's sheet gets the URL too; a backend without LAN mode
// (or a failed probe) still degrades the QR block to its hint and the sheet
// never waits on that network call to become printable.

export const PORTAL_CODE_PRINT_SCOPE = 'dc-print-portal-code';

const GUIDE_LINES = [
  '۱. در گوشی خود به Wi-Fi مطب وصل شوید و آدرس پایین را باز کنید.',
  '۲. شماره موبایل بالا و همین کد را وارد کنید.',
];
const QR_HINT = 'برای QR، حالت مطب را در تنظیمات فعال کنید';

// '87654321' → '8765 4321' — codeDisplay arrives pre-grouped from the server;
// a raw code groups 4+4 so the digits stay unambiguous on paper.
function groupedCode(issued) {
  const display = issued?.codeDisplay ?? issued?.code ?? '';
  const raw = String(display).replace(/\s+/g, '');
  if (/^\d{8}$/.test(raw)) return `${raw.slice(0, 4)} ${raw.slice(4)}`;
  return display;
}

export default function PortalCodePrint({ patient, issued, onClose }) {
  const [portalUrl, setPortalUrl] = useState(null);
  const [qrSrc, setQrSrc] = useState(null);

  // Fetch the portal URL once — only when there is actually a code in hand
  // (see the header comment for the patients-view/degradation story).
  useEffect(() => {
    if (!issued) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const data = await clinicLanApi.get();
        const url = Array.isArray(data?.urls) && data.urls.length > 0 ? data.urls[0] : null;
        if (cancelled || !url) return;
        setPortalUrl(url);
        try {
          setQrSrc(await QRCode.toDataURL(url, { margin: 1, width: 200 }));
        } catch {
          setQrSrc(null); // a QR that fails to render is skipped gracefully
        }
      } catch {
        /* no URL available — the hint replaces the QR block */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Print isolation scope (added on mount, removed on unmount — issuing a new
  // code or revoking unmounts the sheet and lifts the deny-list with it).
  useEffect(() => {
    document.body.classList.add(PORTAL_CODE_PRINT_SCOPE);
    return () => document.body.classList.remove(PORTAL_CODE_PRINT_SCOPE);
  }, []);

  // No code in hand → no sheet, ever (belt and braces: the parent gates this
  // component on `issued` already).
  if (!issued) return null;

  const phone = issued.phone || patient?.phone || '';

  const sheetBody = (
    <>
      <PrintLetterhead title="برگ دسترسی پرتال بیمار" />
      <PrintPatientFields patient={patient} fields={['name', 'code']} />
      <p className="dc-doc-text">
        شماره موبایل برای ورود: <bdi dir="ltr" className="dc-ptportal-phone">{phone || '—'}</bdi>
      </p>
      <div className="dc-ptportal-code-box">
        <span className="dc-ptportal-code-label">کد دسترسی پرتال</span>
        <span className="dc-ptportal-code" dir="ltr">{groupedCode(issued) || '—'}</span>
        <span className="dc-ptportal-code-note">این کد فقط یک بار نمایش داده می‌شود و اعتبار آن تا تاریخ زیر است.</span>
      </div>
      {issued.expiresAtDisplay?.date && (
        <p className="dc-doc-text">
          اعتبار کد تا: <bdi>{issued.expiresAtDisplay.date}</bdi>
        </p>
      )}
      <h4 className="dc-doc-section-title">راهنمای ورود</h4>
      {GUIDE_LINES.map((line) => (
        <p key={line} className="dc-doc-text">{line}</p>
      ))}
      <div className="dc-ptportal-qr">
        {portalUrl && qrSrc ? (
          <>
            <img src={qrSrc} alt="QR آدرس پرتال" width={200} height={200} />
            <bdi dir="ltr">{portalUrl}</bdi>
          </>
        ) : (
          <p className="dc-doc-note">{QR_HINT}</p>
        )}
      </div>
      <PrintFooter />
    </>
  );

  return (
    <>
      {/* The on-screen panel (the PrintDocPanel pattern: title + print/close
          + WYSIWYG paper preview; never in a Modal). Its .dc-doc-panel class
          is hidden on paper by the shared print kit. */}
      <section className="dc-card dc-doc-panel" aria-label="برگ دسترسی پرتال">
        <div className="dc-doc-panel-head">
          <h3>
            <Icon name="print" /> برگ دسترسی پرتال
          </h3>
          <div className="dc-doc-panel-actions">
            <button type="button" className="dc-btn dc-btn--primary" onClick={() => window.print()}>
              <Icon name="print" /> چاپ برگ دسترسی
            </button>
            <button type="button" className="dc-btn" onClick={onClose}>
              <Icon name="close" /> بستن
            </button>
          </div>
        </div>
        <div className="dc-doc-paper">{sheetBody}</div>
      </section>
      {/* The one real print sheet — at <body> level, outside every hidden
          ancestor (see the header comment). */}
      {createPortal(
        <div className="dc-print-only dc-doc-sheet dc-ptportal-sheet">{sheetBody}</div>,
        document.body
      )}
    </>
  );
}
