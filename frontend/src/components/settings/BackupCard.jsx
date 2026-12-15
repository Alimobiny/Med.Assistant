import { useRef, useState } from 'react';
import { backupApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import Icon from '../common/Icon.jsx';

const SUMMARY_ROWS = [
  { key: 'patients', label: 'بیماران', icon: 'group' },
  { key: 'appointments', label: 'نوبت‌ها', icon: 'event' },
  { key: 'treatments', label: 'درمان‌ها', icon: 'clinical_notes' },
  { key: 'transactions', label: 'تراکنش‌های مالی', icon: 'payments' },
  { key: 'inventory', label: 'اقلام انبار', icon: 'inventory_2' },
  { key: 'services', label: 'خدمات', icon: 'medical_services' },
  { key: 'insurers', label: 'بیمه‌ها', icon: 'verified_user' },
  { key: 'staff', label: 'پرسنل', icon: 'badge' },
  { key: 'users', label: 'کاربران', icon: 'manage_accounts' },
  { key: 'files', label: 'فایل‌ها و تصاویر', icon: 'image' },
];

function fmtDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return iso;
  }
}

// Full-data backup: download an encrypted-at-rest-free gzipped snapshot of every
// table + uploaded file, and restore one back. Restore is a two-step flow —
// upload → preview the contents → confirm → replace everything.
export default function BackupCard() {
  const { showToast, showError } = useToast();
  const confirm = useConfirm();
  const fileInputRef = useRef(null);

  const [downloading, setDownloading] = useState(false);
  const [pending, setPending] = useState(null); // { uploadId, summary }
  const [previewing, setPreviewing] = useState(false);
  const [progress, setProgress] = useState(0); // upload fraction 0..1 while previewing
  const [restoring, setRestoring] = useState(false);

  const runExport = async () => {
    setDownloading(true);
    try {
      const { blob, filename } = await backupApi.export();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('نسخهٔ پشتیبان دانلود شد');
    } catch (err) {
      showError(err);
    } finally {
      setDownloading(false);
    }
  };

  const pickFile = () => fileInputRef.current?.click();

  const onFileSelected = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPending(null);
    setProgress(0);
    setPreviewing(true);
    try {
      const { uploadId, summary } = await backupApi.preview(file, setProgress);
      setPending({ uploadId, summary });
    } catch (err) {
      showError(err);
    } finally {
      setPreviewing(false);
    }
  };

  const cancelPending = () => {
    if (pending) backupApi.abort(pending.uploadId);
    setPending(null);
  };

  const runRestore = async () => {
    if (!pending) return;
    const ok = await confirm(
      'با بازگردانی، همهٔ داده‌های فعلی برنامه پاک و با داده‌های این فایل پشتیبان جایگزین می‌شوند. این عمل قابل بازگشت نیست. ادامه می‌دهید؟',
      'بازگردانی نسخهٔ پشتیبان'
    );
    if (!ok) return;
    setRestoring(true);
    try {
      await backupApi.restore(pending.uploadId);
      showToast('بازگردانی با موفقیت انجام شد؛ برنامه بازخوانی می‌شود…');
      setTimeout(() => window.location.reload(), 1500);
    } catch (err) {
      showError(err);
      setRestoring(false);
    }
  };

  return (
    <section className="dc-card dc-settings-card dc-backup-card">
      <h3>پشتیبان‌گیری و بازگردانی</h3>
      <p className="dc-settings-hint">
        یک نسخهٔ پشتیبان کامل از همهٔ داده‌های برنامه (بیماران، مالی، انبار، فایل‌ها و…) تهیه کنید و در صورت نیاز آن را بازگردانید.
      </p>

      <div className="dc-backup-block">
        <div className="dc-backup-block-head">
          <Icon name="cloud_download" />
          <div>
            <strong>تهیهٔ نسخهٔ پشتیبان</strong>
            <span>یک فایل فشرده از کل داده‌های برنامه دانلود می‌شود.</span>
          </div>
        </div>
        <button type="button" className="dc-btn dc-btn--primary" onClick={runExport} disabled={downloading}>
          <Icon name="download" /> {downloading ? 'در حال آماده‌سازی…' : 'دانلود بکاپ کامل'}
        </button>
      </div>

      <div className="dc-backup-block">
        <div className="dc-backup-block-head">
          <Icon name="cloud_upload" />
          <div>
            <strong>بازگردانی از فایل پشتیبان</strong>
            <span>فایل پشتیبان را آپلود کنید؛ پس از تأیید، داده‌ها جایگزین می‌شوند.</span>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".dcbak,application/octet-stream"
          hidden
          onChange={onFileSelected}
        />

        {!pending ? (
          <button type="button" className="dc-btn" onClick={pickFile} disabled={previewing}>
            <Icon name="upload_file" />{' '}
            {previewing
              ? progress < 1
                ? `در حال آپلود… ${Math.round(progress * 100)}٪`
                : 'در حال بررسی فایل…'
              : 'انتخاب فایل پشتیبان'}
          </button>
        ) : (
          <div className="dc-backup-preview">
            <div className="dc-backup-preview-title">
              <Icon name="fact_check" />
              <span>محتوای فایل پشتیبان</span>
            </div>
            <div className="dc-backup-preview-date">
              تاریخ تهیه: <strong>{fmtDate(pending.summary.createdAt)}</strong>
            </div>
            <ul className="dc-backup-preview-list">
              {SUMMARY_ROWS.map((row) => (
                <li key={row.key}>
                  <Icon name={row.icon} />
                  <span>{row.label}</span>
                  <b>{(pending.summary[row.key] || 0).toLocaleString('en-US')}</b>
                </li>
              ))}
            </ul>
            <p className="dc-backup-warning">
              <Icon name="warning" /> با تأیید، همهٔ داده‌های فعلی حذف و با موارد بالا جایگزین می‌شوند.
            </p>
            <div className="dc-backup-preview-actions">
              <button type="button" className="dc-btn dc-btn--danger" onClick={runRestore} disabled={restoring}>
                <Icon name="restore" /> {restoring ? 'در حال بازگردانی…' : 'تأیید و بازگردانی'}
              </button>
              <button type="button" className="dc-btn" onClick={cancelPending} disabled={restoring}>
                انصراف
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
