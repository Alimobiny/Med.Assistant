import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { reportExportApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Icon from '../common/Icon.jsx';
import DateField from '../common/DateField.jsx';
import PrintLetterhead, { PrintFooter } from '../common/PrintLetterhead.jsx';
import { dateInfo, isoToDate } from '../../utils/jalaliClient.js';
import './ReportExportCard.css';

// Excel report builder: tick the sections you want, optionally bound them to a
// date range, and download one .xlsx with a sheet per section. The section list
// comes from the server already filtered by the caller's permissions, so what is
// shown here is exactly what the download can contain.

// «پیش‌نمایش چاپ (PDF)» (M11.2) — the same report as a print-preview sheet the
// user prints to PDF from the browser's own dialog. The repo's PDF doctrine:
// no PDF library (Persian RTL in real PDF generation is high-risk and against
// the codebase grain) — print CSS is the export path. The data is format=json
// of the SAME export as the xlsx (one server-side builder, same gates), so
// what gets previewed is exactly what the Excel file holds.
//
// Why the sheet is portaled to <body> instead of living in this card: the card
// sits inside the settings grid, whose other cards must never reach paper.
// While the preview is open, <body> carries REPORT_PRINT_SCOPE and
// ReportExportCard.css deny-lists the settings screen under that class (the
// PatientPrints.css pattern); the portaled sheet lives outside every hidden
// ancestor, so only it reaches paper.
export const REPORT_PRINT_SCOPE = 'dc-print-reports';

function ReportPrintPreview({ preview, loading, error, onClose }) {
  // Print isolation scope (added on mount, removed on unmount — closing the
  // preview or leaving the screen lifts the deny-list with it).
  useEffect(() => {
    document.body.classList.add(REPORT_PRINT_SCOPE);
    return () => document.body.classList.remove(REPORT_PRINT_SCOPE);
  }, []);

  // The server echoes the (normalized) range it actually filtered by; ISO
  // halves may be missing when only one end was given.
  const range = preview?.range;
  const rangeLabel = !range?.from && !range?.to
    ? 'کل تاریخچه'
    : `از ${range?.from ? dateInfo(isoToDate(range.from)).display : 'ابتدا'} تا ${range?.to ? dateInfo(isoToDate(range.to)).display : 'امروز'}`;

  const sheetBody = preview && (
    <>
      <PrintLetterhead title="گزارش جامع">
        <div className="dc-letterhead-meta">تاریخ گزارش: {preview.generatedAt?.date || '—'}</div>
        <div className="dc-letterhead-meta">بازه: {rangeLabel}</div>
      </PrintLetterhead>
      {preview.sections.map((s) => (
        <section key={s.id} className="dc-report-block">
          <h4 className="dc-doc-section-title">{s.title}</h4>
          {(s.rows?.length ?? 0) === 0 ? (
            <p className="dc-doc-note">بدون داده</p>
          ) : (
            <table className="dc-table">
              <thead>
                <tr>
                  {(s.columns || []).map((c, i) => (
                    <th key={i}>{c ?? ''}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(s.rows || []).map((row, r) => (
                  <tr key={r}>
                    {(row || []).map((cell, ci) => (
                      <td key={ci}>{cell ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}
      <PrintFooter note="این گزارش توسط نرم‌افزار مدیریت مطب صادر شده است" />
    </>
  );

  return (
    <>
      {/* The on-screen panel (the kit's dc-doc-panel pattern: title +
          print/close + WYSIWYG paper preview; never in a Modal). The panel
          class itself never prints — PrintLetterhead.css hides it. */}
      <section className="dc-doc-panel dc-report-preview" aria-label="پیش‌نمایش چاپ گزارش">
        <div className="dc-doc-panel-head">
          <h3>
            <Icon name="print" /> پیش‌نمایش چاپ گزارش جامع
          </h3>
          <div className="dc-doc-panel-actions">
            <button
              type="button"
              className="dc-btn dc-btn--primary"
              onClick={() => window.print()}
              disabled={!preview}
              title={preview ? undefined : 'گزارش هنوز آماده نیست'}
            >
              <Icon name="print" /> چاپ
            </button>
            <button type="button" className="dc-btn" onClick={onClose}>
              <Icon name="close" /> بستن
            </button>
          </div>
        </div>
        <div className="dc-doc-paper">
          {loading ? (
            <p className="dc-settings-hint" style={{ margin: 0 }}>در حال آماده‌سازی گزارش…</p>
          ) : error ? (
            <p className="dc-backup-warning" style={{ margin: 0 }}>
              <Icon name="info" /> {error}
            </p>
          ) : (
            sheetBody
          )}
        </div>
      </section>
      {/* The one real print sheet — at <body> level, outside every hidden
          ancestor (see the header comment). It exists ONLY with data in hand:
          not even Ctrl+P can put an unfinished report on paper. */}
      {preview &&
        createPortal(<div className="dc-print-only dc-doc-sheet dc-report-sheet">{sheetBody}</div>, document.body)}
    </>
  );
}

export default function ReportExportCard() {
  const { showToast, showError } = useToast();

  const [sections, setSections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(() => new Set());
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [downloading, setDownloading] = useState(false);
  // The print-preview state: data once fetched, a loading flag, and an inline
  // error (the preview fails in place — a toast alone would leave no context
  // next to the print button it belongs to).
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState(null);

  useEffect(() => {
    reportExportApi
      .sections()
      .then((data) => {
        setSections(data.sections);
        // Start with everything ticked: "give me a report of the whole clinic"
        // is the common case, and un-ticking is easier than hunting for sections.
        setSelected(new Set(data.sections.map((s) => s.id)));
      })
      .catch(showError)
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allSelected = sections.length > 0 && selected.size === sections.length;
  const rangeApplies = useMemo(
    () => sections.some((s) => s.dated && selected.has(s.id)),
    [sections, selected]
  );

  const toggle = (id) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(sections.map((s) => s.id)));
  };

  const clearRange = () => {
    setFrom('');
    setTo('');
  };

  // Both exports share one param builder — the preview request and the xlsx
  // download can never disagree about what was asked for.
  const buildParams = () => {
    const params = { sections: sections.filter((s) => selected.has(s.id)).map((s) => s.id).join(',') };
    if (from) params.from = from;
    if (to) params.to = to;
    return params;
  };

  const runExport = async () => {
    if (selected.size === 0) return;
    setDownloading(true);
    try {
      const { blob, filename } = await reportExportApi.download(buildParams());
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('فایل گزارش اکسل دانلود شد');
    } catch (err) {
      showError(err);
    } finally {
      setDownloading(false);
    }
  };

  const runPreview = async () => {
    if (selected.size === 0) return;
    setPreviewing(true);
    setPreviewError(null);
    try {
      setPreview(await reportExportApi.previewJson(buildParams()));
    } catch (err) {
      setPreview(null);
      setPreviewError(err?.message || 'ساخت گزارش ناموفق بود.');
    } finally {
      setPreviewing(false);
    }
  };

  const closePreview = () => {
    setPreview(null);
    setPreviewError(null);
  };

  return (
    <section className="dc-card dc-settings-card dc-report-card">
      <h3>گزارش‌گیری و خروجی اکسل</h3>
      <p className="dc-settings-hint">
        بخش‌های مورد نیاز را انتخاب کنید و یک فایل اکسل بگیرید؛ هر بخش در یک برگهٔ جداگانه قرار می‌گیرد.
      </p>

      <div className="dc-backup-block">
        <div className="dc-backup-block-head">
          <Icon name="table_view" />
          <div>
            <strong>انتخاب بخش‌های گزارش</strong>
            <span>هر بخش یک برگه (Sheet) در فایل اکسل خواهد بود.</span>
          </div>
        </div>

        {loading ? (
          <p className="dc-settings-hint" style={{ margin: 0 }}>در حال بارگذاری بخش‌ها…</p>
        ) : sections.length === 0 ? (
          <p className="dc-settings-hint" style={{ margin: 0 }}>بخش قابل گزارش‌گیری برای شما وجود ندارد.</p>
        ) : (
          <>
            <button type="button" className="dc-report-selectall" onClick={toggleAll}>
              <Icon name={allSelected ? 'check_box' : 'check_box_outline_blank'} />
              {allSelected ? 'برداشتن همه' : 'انتخاب همه'}
            </button>

            <div className="dc-report-sections">
              {sections.map((s) => {
                const on = selected.has(s.id);
                return (
                  <label key={s.id} className={`dc-report-section${on ? ' active' : ''}`}>
                    <input type="checkbox" checked={on} onChange={() => toggle(s.id)} />
                    <Icon name={on ? 'check_box' : 'check_box_outline_blank'} className="dc-report-check" />
                    <Icon name={s.icon} className="dc-report-section-icon" />
                    <span>{s.label}</span>
                  </label>
                );
              })}
            </div>
          </>
        )}
      </div>

      <div className="dc-backup-block">
        <div className="dc-backup-block-head">
          <Icon name="date_range" />
          <div>
            <strong>بازهٔ زمانی (اختیاری)</strong>
            <span>
              خالی بگذارید تا کل تاریخچه گزارش شود. بازه فقط روی بخش‌های تاریخ‌دار (نوبت‌ها، مالی، درمان‌ها و…)
              اعمال می‌شود؛ فهرست‌هایی مثل خدمات و پرسنل همیشه کامل خروجی می‌گیرند.
            </span>
          </div>
        </div>

        <div className="dc-report-range">
          <div className="dc-report-range-field">
            <span className="dc-pref-label">از تاریخ</span>
            <DateField value={from} onChange={setFrom} />
          </div>
          <div className="dc-report-range-field">
            <span className="dc-pref-label">تا تاریخ</span>
            <DateField value={to} onChange={setTo} />
          </div>
        </div>

        {(from || to) && (
          <button type="button" className="dc-btn dc-report-clear" onClick={clearRange}>
            <Icon name="close" /> پاک کردن بازه
          </button>
        )}

        {(from || to) && !rangeApplies && (
          <p className="dc-backup-warning" style={{ margin: 0 }}>
            <Icon name="info" /> هیچ‌یک از بخش‌های انتخاب‌شده تاریخ‌دار نیست، بنابراین بازهٔ زمانی روی این گزارش اثری ندارد.
          </p>
        )}
      </div>

      <div className="dc-report-actions">
        <button
          type="button"
          className="dc-btn dc-btn--primary"
          onClick={runExport}
          disabled={downloading || previewing || selected.size === 0}
        >
          <Icon name="download" />
          {downloading ? 'در حال ساخت فایل…' : 'دریافت خروجی اکسل'}
        </button>
        <button
          type="button"
          className="dc-btn"
          onClick={runPreview}
          disabled={downloading || previewing || selected.size === 0}
        >
          <Icon name="print" />
          {previewing ? 'در حال آماده‌سازی…' : 'پیش‌نمایش چاپ (PDF)'}
        </button>
        <span className="dc-report-count">
          {selected.size > 0
            ? `${selected.size.toLocaleString('en-US')} بخش انتخاب شده است`
            : 'حداقل یک بخش را انتخاب کنید'}
        </span>
      </div>

      {(previewing || preview || previewError) && (
        <ReportPrintPreview preview={preview} loading={previewing} error={previewError} onClose={closePreview} />
      )}
    </section>
  );
}
