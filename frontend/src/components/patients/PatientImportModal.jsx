import { useRef, useState } from 'react';
import { patientImportApi } from '../../api/resources.js';
import { patientResource } from '../../api/patientResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';
import { isoOf, isoToJalaliInput } from '../../utils/jalaliClient.js';
import { xlsxToCsv } from '../../utils/xlsxToCsv.js';
import './PatientImportModal.css';

// «ورود بیماران از فایل» — bulk import in two server round-trips over the SAME
// file: picking a file runs mode=preview (parse + validate every row, nothing
// is written), the commit button runs mode=commit (the server re-validates and
// creates only the valid, non-duplicate rows in one transaction). CSV UTF-8 is
// the wire format; .xlsx/.xlsm/.xls workbooks are converted to CSV in the
// browser first (utils/xlsxToCsv.js — date cells become Jalali 'YYYY/MM/DD'),
// so the server pipeline itself stays CSV-only and untouched. The server makes
// the same checks, the client ones below only fail an obviously wrong pick
// before the upload.
const MAX_BYTES = 2 * 1024 * 1024;
const ACCEPT = '.csv,.xlsx,.xlsm,.xls,text/csv';
const EXCEL_RE = /\.(xlsx|xlsm|xls)$/i;
const CSV_RE = /\.csv$/i;
const FORMAT_ERROR = 'فقط فایل CSV یا اکسل (xlsx، xlsm، xls) پذیرفته می‌شود.';
const SIZE_ERROR = 'حجم فایل نباید بیشتر از 2 مگابایت باشد.';

const STATUS_BADGE = {
  valid: ['dc-badge--success', 'سالم'],
  invalid: ['dc-badge--danger', 'نامعتبر'],
  duplicate: ['dc-badge--warn', 'تکراری'],
};

function StatusBadges({ row }) {
  const [tone, label] = STATUS_BADGE[row.status] || STATUS_BADGE.invalid;
  return (
    <>
      <span className={`dc-badge ${tone}`}>{label}</span>
      {row.status === 'invalid' && row.duplicate && <span className="dc-badge dc-badge--warn">تکراری</span>}
    </>
  );
}

function Chips({ errors = [], warnings = [] }) {
  if (!errors.length && !warnings.length) return <span className="dc-import-none">—</span>;
  return (
    <div className="dc-import-chips">
      {errors.map((e, i) => (
        <span key={`e${i}`} className="dc-import-chip dc-import-chip--error">{e}</span>
      ))}
      {warnings.map((w, i) => (
        <span key={`w${i}`} className="dc-import-chip dc-import-chip--warn">{w}</span>
      ))}
    </div>
  );
}

// Excel date cells → Jalali 'YYYY/MM/DD', the same string shape the patients
// forms put on the wire (the server's jalaliToIso accepts 'YYYY/MM/DD').
const excelDateToJalali = (date) => isoToJalaliInput(isoOf(date));

export default function PatientImportModal({ onClose, onImported }) {
  const { showToast } = useToast();
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [readingExcel, setReadingExcel] = useState(false);
  const inputRef = useRef(null);

  const pickFile = async (f) => {
    if (!f || busy) return;
    setFile(null);
    setPreview(null);
    setResult(null);
    setError(null);
    const isExcel = EXCEL_RE.test(f.name);
    if (!isExcel && !CSV_RE.test(f.name)) return setError(FORMAT_ERROR);
    if (f.size > MAX_BYTES) return setError(SIZE_ERROR);
    setBusy(true);
    setReadingExcel(isExcel);
    try {
      // Excel is turned into a normal CSV File here (both phases then upload
      // that same converted file); a CSV goes up untouched.
      let send = f;
      if (isExcel) {
        const csv = await xlsxToCsv(f, excelDateToJalali);
        send = new File([csv], f.name.replace(/\.[^.]+$/, '.csv'), { type: 'text/csv' });
      }
      setFile(send);
      setPreview(await patientImportApi.importCsv(send, 'preview'));
    } catch (err) {
      setError(err?.message || 'بررسی فایل ناموفق بود.');
    } finally {
      setBusy(false);
      setReadingExcel(false);
    }
  };

  const valid = preview?.summary?.valid || 0;

  const commit = async () => {
    if (!file || !valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await patientImportApi.importCsv(file, 'commit');
      setResult(res);
      if (res.created > 0) {
        // RULES.md #6: the roster pickers read the shared cache — drop it so
        // the imported patients show up there too.
        patientResource.invalidate();
        onImported?.();
        showToast(`${res.created} بیمار از فایل ثبت شد.`, 'success');
      } else {
        showToast('هیچ بیمار جدیدی ثبت نشد.');
      }
    } catch (err) {
      setError(err?.message || 'ثبت بیماران ناموفق بود.');
    } finally {
      setBusy(false);
    }
  };

  const openPicker = () => inputRef.current?.click();
  const stage = result ? 'done' : preview ? 'preview' : 'pick';

  const footer =
    stage === 'done' ? (
      <button className="dc-btn dc-btn--primary" onClick={onClose}>بستن</button>
    ) : stage === 'preview' ? (
      <>
        <button className="dc-btn" onClick={onClose}>انصراف</button>
        <button className="dc-btn" onClick={openPicker} disabled={busy}>انتخاب فایل دیگر</button>
        <button className="dc-btn dc-btn--primary" onClick={commit} disabled={busy || valid === 0}>
          {busy ? 'در حال ثبت…' : `ثبت ${valid} بیمار سالم`}
        </button>
      </>
    ) : (
      <button className="dc-btn" onClick={onClose}>انصراف</button>
    );

  return (
    <Modal title="ورود بیماران از فایل" onClose={onClose} width={stage === 'pick' ? 520 : 820} footer={footer}>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        hidden
        data-testid="patient-import-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = ''; // re-picking the same (fixed) file must fire again
          pickFile(f);
        }}
      />

      {stage === 'pick' && (
        <>
          <div className="dc-import-help">
            <p>
              سطر اول فایل باید عنوان ستون‌ها باشد. ستون «نام» الزامی است؛ ستون‌های اختیاری: کد ملی، تلفن، تاریخ تولد
              (شمسی، مثل <bdi dir="ltr">1368-05-12</bdi>)، جنسیت (مرد/زن)، نشانی، شغل، کد بیمه.
            </p>
            <p>
              فایل CSV (با کدگذاری UTF-8) یا اکسل (xlsx، xlsm، xls) پذیرفته می‌شود: فایل اکسل همین‌جا در مرورگر به CSV
              تبدیل می‌شود و سلول‌های تاریخ آن خودکار به شمسی (مانند <bdi dir="ltr">1368/05/11</bdi>) نوشته می‌شوند؛
              دیگر نیازی به «Save As» نیست.
            </p>
          </div>
          <div
            className={`dc-file-drop${busy ? ' has-file' : ''}`}
            onClick={busy ? undefined : openPicker}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              pickFile(e.dataTransfer.files?.[0]);
            }}
          >
            {busy ? (
              <div className="dc-file-drop-doc">
                <Icon name="hourglass_top" />
                <span>{readingExcel ? 'در حال خواندن فایل اکسل…' : 'در حال بررسی فایل…'}</span>
              </div>
            ) : (
              <div className="dc-file-drop-empty">
                <Icon name="upload_file" />
                <span>برای انتخاب کلیک کنید یا فایل CSV یا اکسل را اینجا رها کنید</span>
                <small>فایل CSV یا اکسل (xlsx، xlsm، xls) — حداکثر 2 مگابایت و 500 ردیف</small>
              </div>
            )}
          </div>
        </>
      )}

      {error && (
        <div className="dc-import-error" role="alert">
          <Icon name="error" />
          <span>{error}</span>
        </div>
      )}

      {stage === 'preview' && (
        <>
          <div className="dc-import-file">
            <Icon name="description" />
            <bdi>{file?.name}</bdi>
          </div>
          <div className="dc-import-summary">
            <span className="dc-badge dc-badge--muted">{`کل ردیف‌ها: ${preview.summary.total}`}</span>
            <span className="dc-badge dc-badge--success">{`سالم: ${preview.summary.valid}`}</span>
            <span className="dc-badge dc-badge--danger">{`نامعتبر: ${preview.summary.invalid}`}</span>
            <span className="dc-badge dc-badge--warn">{`تکراری: ${preview.summary.duplicates}`}</span>
          </div>
          {preview.ignoredColumns?.length > 0 && (
            <p className="dc-import-note">{`ستون‌های ناشناخته نادیده گرفته می‌شوند: ${preview.ignoredColumns.join('، ')}`}</p>
          )}
          <p className="dc-import-note">فقط ردیف‌های سالم ثبت می‌شوند؛ ردیف‌های نامعتبر و تکراری کنار گذاشته می‌شوند.</p>
          <div className="dc-import-table-wrap">
            <table className="dc-table dc-table--dense dc-import-table">
              <thead>
                <tr>
                  <th>ردیف</th>
                  <th>نام</th>
                  <th>وضعیت</th>
                  <th>خطاها و هشدارها</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.n} className={r.ok ? 'is-ok' : 'is-bad'} data-testid={`import-row-${r.n}`}>
                    <td>{r.n}</td>
                    <td className="dc-import-name">{r.name || '—'}</td>
                    <td><StatusBadges row={r} /></td>
                    <td><Chips errors={r.errors} warnings={r.warnings} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {stage === 'done' && (
        <>
          <div className={`dc-import-result${result.created > 0 ? ' is-ok' : ''}`} role="status">
            <Icon name={result.created > 0 ? 'task_alt' : 'info'} />
            <div>
              <strong>{`${result.created} بیمار ثبت شد.`}</strong>
              {(result.skippedInvalid > 0 || result.skippedDuplicate > 0) && (
                <p>{`${result.skippedInvalid} ردیف نامعتبر و ${result.skippedDuplicate} ردیف تکراری ثبت نشد.`}</p>
              )}
            </div>
          </div>
          {result.errors?.length > 0 && (
            <div className="dc-import-table-wrap">
              <table className="dc-table dc-table--dense dc-import-table">
                <thead>
                  <tr>
                    <th>ردیف</th>
                    <th>نام</th>
                    <th>وضعیت</th>
                    <th>علت ثبت نشدن</th>
                  </tr>
                </thead>
                <tbody>
                  {result.errors.map((r) => (
                    <tr key={r.n} className="is-bad" data-testid={`import-skip-${r.n}`}>
                      <td>{r.n}</td>
                      <td className="dc-import-name">{r.name || '—'}</td>
                      <td><StatusBadges row={r} /></td>
                      <td><Chips errors={r.errors} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
