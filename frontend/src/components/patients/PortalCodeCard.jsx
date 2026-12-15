import { useState } from 'react';
import { portalStaffApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import Icon from '../common/Icon.jsx';
import PortalCodePrint from './prints/PortalCodePrint.jsx';
import './PortalCodeCard.css';

// «دسترسی پرتال بیمار» — issuing the one-time access code from the patient's
// record. SECURITY CONTRACT (server-side, pinned there): the 8-digit code is
// returned in plaintext EXACTLY ONCE — there is no endpoint that can bring it
// back. So the issued code lives in this card's local state (`issued`) and
// disappears when the card unmounts; onCodeIssued hands the same one-time
// payload to the parent. Revoking kills every active code for the patient
// immediately.
// M11 WS2: while the code is in hand, «چاپ برگ دسترسی» opens the printable
// access sheet (prints/PortalCodePrint) — the sheet is mounted ONLY under the
// issued state, so a code that is gone (revoked/unmounted) can never reach
// paper.

const VALIDITY_OPTIONS = [
  { days: 30, label: '۱ ماه' },
  { days: 90, label: '۳ ماه' },
  { days: 180, label: '۶ ماه' },
  { days: 365, label: '۱ سال' },
];

const ONCE_WARNING = 'این کد فقط یک بار نمایش داده می‌شود؛ آن را چاپ یا یادداشت کنید.';

function copyText(text) {
  // Clipboard API first; the textarea+execCommand dance is the fallback for
  // contexts where the API is missing or the document isn't focused.
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  return new Promise((resolve, reject) => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy') ? resolve() : reject(new Error('copy failed'));
    } catch (err) {
      reject(err);
    } finally {
      document.body.removeChild(ta);
    }
  });
}

export default function PortalCodeCard({ patient, onCodeIssued }) {
  const { can } = useAuth();
  const { showToast, showError } = useToast();
  const confirm = useConfirm();
  const canEdit = can('patients', 'edit');
  const [validity, setValidity] = useState(180);
  const [issued, setIssued] = useState(null);
  const [showPrint, setShowPrint] = useState(false);
  const [busy, setBusy] = useState(false);

  const phone = patient?.phone || '';

  const issue = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const data = await portalStaffApi.issueCode(patient.id, { expiresInDays: validity });
      setIssued(data);
      setShowPrint(false); // the new code gets a fresh sheet decision
      onCodeIssued?.(data);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await copyText(issued?.code || issued?.codeDisplay || '');
      showToast('کد کپی شد.');
    } catch {
      showToast('کپی نشد؛ کد را از صفحه یادداشت کنید.', 'error');
    }
  };

  const revoke = async () => {
    if (busy) return;
    const ok = await confirm(
      'کدهای دسترسی فعال این بیمار باطل شوند؟ بیمار دیگر نمی‌تواند با کدهای قبلی وارد پرتال شود.',
      'ابطال کدهای دسترسی'
    );
    if (!ok) return;
    setBusy(true);
    try {
      const res = await portalStaffApi.revokeCode(patient.id);
      showToast(`${res?.revoked ?? 0} کد دسترسی باطل شد.`);
      setIssued(null);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="dc-ptcode">
      <h4><Icon name="key" /> دسترسی پرتال بیمار</h4>

      <div className="dc-ptcode-body">
        <div className="dc-ptcode-row">
          <span>شماره موبایل بیمار</span>
          <b><bdi>{phone || 'ثبت نشده'}</bdi></b>
        </div>
        {phone ? (
          <p className="dc-ptcode-hint">بیمار با این شماره و کدی که صادر می‌کنید وارد پرتال می‌شود.</p>
        ) : (
          <p className="dc-ptcode-hint dc-ptcode-hint--warn">
            شماره موبایلی در پرونده ثبت نشده است؛ ابتدا آن را در «ویرایش» اطلاعات بیمار وارد کنید.
          </p>
        )}

        {canEdit && phone && !issued && (
          <div className="dc-ptcode-issue">
            <div className="dc-field">
              <label>مدت اعتبار کد</label>
              <select
                className="dc-select"
                aria-label="مدت اعتبار کد"
                value={validity}
                onChange={(e) => setValidity(Number(e.target.value))}
              >
                {VALIDITY_OPTIONS.map((o) => (
                  <option key={o.days} value={o.days}>{o.label}</option>
                ))}
              </select>
            </div>
            <button type="button" className="dc-btn dc-btn--primary" onClick={issue} disabled={busy}>
              <Icon name="key" /> {busy ? 'در حال صدور…' : 'صدور کد دسترسی'}
            </button>
          </div>
        )}

        {issued && (
          <div className="dc-ptcode-issued">
            <div className="dc-ptcode-issued-warning" role="alert">
              <Icon name="warning" /> {ONCE_WARNING}
            </div>
            <div className="dc-ptcode-issued-main">
              <span className="dc-ptcode-code" dir="ltr">{issued.codeDisplay ?? issued.code ?? '—'}</span>
              <button type="button" className="dc-btn dc-btn-icon" onClick={copy} aria-label="کپی کد" title="کپی کد">
                <Icon name="content_copy" />
              </button>
            </div>
            <div className="dc-ptcode-issued-meta">
              <span>با این شماره وارد می‌شود: <bdi>{issued.phone || phone || '—'}</bdi></span>
              {issued.expiresAtDisplay?.date && (
                <span>اعتبار تا: <bdi>{issued.expiresAtDisplay.date}</bdi></span>
              )}
            </div>
            <button type="button" className="dc-btn dc-ptcode-print-btn" onClick={() => setShowPrint(true)}>
              <Icon name="print" /> چاپ برگ دسترسی
            </button>
          </div>
        )}

        {canEdit && phone && (
          <button type="button" className="dc-btn dc-btn--danger dc-ptcode-revoke" onClick={revoke} disabled={busy}>
            <Icon name="block" /> ابطال کدهای فعال
          </button>
        )}
      </div>

      {/* The printed access sheet — mounted ONLY while the one-time code is
          in hand (revoking clears `issued`, which unmounts the sheet). */}
      {issued && showPrint && (
        <PortalCodePrint patient={patient} issued={issued} onClose={() => setShowPrint(false)} />
      )}
    </section>
  );
}
