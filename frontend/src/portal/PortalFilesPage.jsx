import { useEffect, useState } from 'react';
import { portalApi } from '../api/portal.js';
import { useToast } from '../context/ToastContext.jsx';
import Icon from '../components/common/Icon.jsx';
import { PortalErrorBox, PortalLoading } from './PortalLayout.jsx';
import { usePortalAuth } from './PortalApp.jsx';
import { faDigits } from './fa.js';

// «فایل‌ها» (M13) — the patient's own reference files for the doctor: a photo
// of an old X-ray, an insurance form… The patient uploads (PNG/JPEG/WebP/PDF,
// ≤12MB — the client mirrors the server's whitelist so a wrong pick is caught
// before any byte leaves the phone), can view what they sent, and can delete
// their own files. Deleting is forever, so the confirm is inline and explicit.
// M13 doctrine: these files never land in the official chart by themselves —
// the doctor files them deliberately.

const ACCEPT = '.png,.jpg,.jpeg,.webp,.pdf';
const MAX_SIZE = 12 * 1024 * 1024;
const NAME_MAX = 200;
const NOTE_MAX = 200;
// SVG is intentionally excluded (the server's whitelist — inline-SVG XSS risk).
const OK_EXT = /\.(png|jpe?g|webp|pdf)$/i;

function fileError(file) {
  if (!file) return 'یک فایل تصویر (PNG/JPEG/WebP) یا PDF انتخاب کنید.';
  if (!OK_EXT.test(file.name || '')) return 'فرمت مجاز: تصویر PNG/JPEG/WebP یا PDF.';
  if (file.size > MAX_SIZE) return 'حجم فایل باید کمتر از ۱۲ مگابایت باشد.';
  return '';
}

function fileIcon(mime) {
  return mime === 'application/pdf' ? 'picture_as_pdf' : 'image';
}

export default function PortalFilesPage() {
  const { showToast, showError } = useToast();
  const { onAuthError } = usePortalAuth();
  const [file, setFile] = useState(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState(null);
  const [rowsError, setRowsError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [confirmId, setConfirmId] = useState(null); // upload id awaiting «بله، حذف شود»
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let alive = true;
    setRowsError(null);
    portalApi
      .uploads()
      .then((list) => alive && setRows(Array.isArray(list) ? list : []))
      .catch((err) => {
        if (!alive || onAuthError(err)) return;
        setRowsError(err);
      });
    return () => {
      alive = false;
    };
  }, [reloadKey, onAuthError]);

  const pickFile = (f) => {
    setFile(f ?? null);
    setFormError(f ? fileError(f) : null);
    // The name starts as the filename (without extension) and stays editable.
    if (f && !name.trim()) setName(f.name.replace(/\.[^.]+$/, ''));
  };

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const err = fileError(file);
    if (err) {
      setFormError(err);
      return;
    }
    if (name.trim().length > NAME_MAX) {
      setFormError('نام فایل بیش از حد طولانی است.');
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const saved = await portalApi.uploadFile(file, { name: name.trim(), note: note.trim() });
      showToast('فایل شما برای مطب ارسال شد.', 'success');
      setName('');
      setNote('');
      setFile(null);
      // Prepend like the vitals history: the patient immediately sees what
      // they just sent, without waiting for the list refetch.
      if (saved && typeof saved === 'object') setRows((prev) => [saved, ...(prev ?? [])]);
    } catch (err2) {
      if (!onAuthError(err2)) showError(err2);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id) => {
    if (deleting) return;
    setDeleting(true);
    try {
      await portalApi.deleteUpload(id);
      setRows((prev) => (prev ?? []).filter((r) => r?.id !== id));
      setConfirmId(null);
      showToast('فایل حذف شد.', 'success');
    } catch (err) {
      if (!onAuthError(err)) showError(err);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <h2 className="dc-portal-page-title">فایل‌ها</h2>

      <form className="dc-card dc-portal-form" onSubmit={submit}>
        <h3><Icon name="attach_file" /> ارسال فایل برای مطب</h3>
        <div className="dc-field">
          <label>فایل (تصویر یا PDF)</label>
          <input
            type="file"
            className="dc-input"
            aria-label="انتخاب فایل"
            accept={ACCEPT}
            onChange={(e) => pickFile(e.target.files?.[0])}
          />
        </div>
        <div className="dc-portal-form-grid">
          <div className="dc-field">
            <label>نام فایل (اختیاری)</label>
            <input
              className="dc-input"
              aria-label="نام فایل"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={NAME_MAX}
              placeholder="مثلاً: عکس رادیوگرافی"
            />
          </div>
          <div className="dc-field">
            <label>توضیح (اختیاری)</label>
            <input
              className="dc-input"
              aria-label="توضیح فایل"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={NOTE_MAX}
              placeholder="مثلاً: رادیوگرافی ماه پیش"
            />
          </div>
        </div>
        {formError && <div className="dc-portal-error" role="alert">{formError}</div>}
        <div className="dc-portal-form-actions">
          <button type="submit" className="dc-btn dc-btn--primary" disabled={busy}>
            <Icon name="upload" /> {busy ? 'در حال ارسال…' : 'ارسال فایل'}
          </button>
          <span className="dc-portal-hint">تصویر PNG/JPEG/WebP یا PDF — حداکثر ۱۲ مگابایت.</span>
        </div>
      </form>

      <section className="dc-card dc-portal-card" aria-label="فایل‌های ارسالی">
        <h3 className="dc-portal-card-title"><Icon name="folder" /> فایل‌های من</h3>
        {rowsError && rows === null ? (
          <PortalErrorBox error={rowsError} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : rows === null ? (
          <PortalLoading />
        ) : rows.length === 0 ? (
          <p className="dc-portal-empty">هنوز فایلی نفرستاده‌اید.</p>
        ) : (
          <ul className="dc-portal-list">
            {rows.map((f) => (
              <li key={f?.id}>
                <div className="dc-portal-row">
                  <div className="dc-portal-req-head">
                    <strong>
                      <Icon name={fileIcon(f?.mime)} /> {f?.name || 'فایل'}
                    </strong>
                    <span className="dc-portal-row-sub">
                      <bdi>{faDigits(f?.sizeLabel ?? '')}</bdi>
                      {f?.createdAt?.date ? <> · <bdi>{faDigits(f.createdAt.date)}</bdi></> : null}
                    </span>
                  </div>
                  {f?.note ? <span className="dc-portal-row-sub">{f.note}</span> : null}
                  {confirmId === f?.id ? (
                    <div className="dc-portal-confirm" role="alert">
                      <span>این فایل برای همیشه حذف می‌شود.</span>
                      <div className="dc-portal-inline-actions">
                        <button
                          type="button"
                          className="dc-btn dc-btn--danger"
                          onClick={() => remove(f.id)}
                          disabled={deleting}
                        >
                          <Icon name="delete" /> بله، حذف شود
                        </button>
                        <button type="button" className="dc-btn" onClick={() => setConfirmId(null)}>
                          انصراف
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="dc-portal-file-actions">
                      <a
                        className="dc-btn"
                        href={portalApi.uploadContentUrl(f?.id)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Icon name="visibility" /> دیدن
                      </a>
                      <button
                        type="button"
                        className="dc-btn"
                        onClick={() => setConfirmId(f?.id)}
                      >
                        <Icon name="delete" /> حذف
                      </button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
