import { useRef, useState } from 'react';
import { assistantApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import Icon from '../common/Icon.jsx';
import PhrasePicker from '../common/PhrasePicker.jsx';
import DictateButton from '../common/DictateButton.jsx';
import AssistantStatusBanner from './AssistantStatusBanner.jsx';
import { useAssistantStatus } from './useAssistantStatus.js';
import './HpDraftModal.css';

// «شرح‌حال‌ساز» — قابلیت پرچم‌دار M1: متن خام سند بیمارستان (خلاصه‌بالینی،
// پیوست ترخیص، شیت پذیرش) یا PDF متنی را می‌گیرد، پیش‌نویس شبه-SOAP می‌سازد
// و پزشک آن را ویرایش می‌کند؛ ثبت نهایی از مسیر همان فرم ویزیت معتبر
// (EncounterFormModal/POST /api/encounters) انجام می‌شود — دستیار هرگز
// مستقیم چیزی در پرونده نمی‌نویسد.
//
// PDF فقط سمت کلاینت باز می‌شود (pdfjs-dist با import پویا — بسته تا وقتی
// کاربر PDF ندهد بارگیری نمی‌شود). PDFهای اسکن‌شده/تصویری متن ندارند؛
// کاربر پیام روشن می‌بیند.

const FIELDS = [
  ['chiefComplaint', 'شکایت اصلی', 1],
  ['clinicalNote', 'شرح حال بیماری فعلی', 8],
  ['examFindings', 'یافته‌های معاینه', 6],
  ['assessment', 'ارزیابی', 4],
  ['plan', 'برنامه/اقدام درمانی', 4],
  ['followUp', 'پیگیری', 2],
].map(([key, label, rows]) => ({ key, label, rows }));

// v2 (2026-11-02): بخش‌های استخراج‌شدهٔ دیگر — فقط برای مرور چشم پزشک؛
// هیچ‌کدام به onDraft/فرم ویزیت نمی‌روند (قرارداد شش‌فیلدی دست‌نخورده است).
const EXTRA_LISTS = [
  ['pastMedicalHistory', 'سابقهٔ بیماری‌های قبلی'],
  ['medications', 'داروها'],
  ['allergies', 'حساسیت‌ها'],
];
const EXTRA_TEXTS = [
  ['familyHistory', 'سابقهٔ خانوادگی'],
  ['socialHistory', 'سابقهٔ اجتماعی'],
  ['hospitalCourse', 'دورهٔ بستری/اقدامات انجام‌شده'],
];
const HPI_PARTS = [
  ['onset', 'شروع'],
  ['duration', 'دوره'],
  ['character', 'کیفیت'],
  ['location', 'محل'],
  ['radiation', 'انتشار'],
  ['timing', 'زمان‌بندی'],
  ['severity', 'شدت'],
  ['aggravating', 'عوامل تشدیدکننده'],
  ['relieving', 'عوامل تسکین‌دهنده'],
  ['associatedSymptoms', 'علائم همراه'],
];
const UNIT_FA = { hour: 'ساعت', day: 'روز', week: 'هفته', month: 'ماه', year: 'سال' };

function hpiPartLines(extra) {
  const h = extra?.hpi;
  if (!h) return [];
  const out = [];
  for (const [key, label] of HPI_PARTS) {
    if (key === 'duration') {
      if (h.durationValue != null || h.durationUnit) {
        const unit = UNIT_FA[h.durationUnit] || h.durationUnit || '';
        out.push([label, `${h.durationValue != null ? h.durationValue : ''}${unit ? ` ${unit}` : ''}`.trim()]);
      }
    } else if (h[key]) {
      out.push([label, String(h[key])]);
    }
  }
  return out;
}

function extraHasContent(extra) {
  if (!extra) return false;
  return (
    EXTRA_LISTS.some(([k]) => (extra[k] || []).length > 0) ||
    EXTRA_TEXTS.some(([k]) => extra[k]) ||
    extra.sourceGaps?.length > 0 ||
    hpiPartLines(extra).length > 0
  );
}

async function extractPdfText(file) {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buf }).promise;
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    out.push(tc.items.map((it) => it.str).join(' '));
  }
  return out.join('\n');
}

// درج رونوشت دیکته در محل مکان‌نمای همان textarea — همان تکنیک
// PhrasePicker.jsx:37-53 (ست‌کنندهٔ prototype + رویداد input بومی). مقداردهی
// مستقیم el.value توسط تلهٔ مقدارِ کامپوننت کنترل‌شدهٔ React بلعیده می‌شود
// و state فرم از تغییر باخبر نمی‌شد؛ رویداد بومی حباب‌دار راه‌حل است.
function setValueNatively(el, value) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function insertAtCursor(el, text) {
  if (!el) return;
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  setValueNatively(el, el.value.slice(0, start) + text + el.value.slice(end));
  const caret = start + text.length;
  el.setSelectionRange(caret, caret);
  el.focus();
}

export default function HpDraftModal({ onClose, onDraft, patient }) {
  const { showError } = useToast();
  const status = useAssistantStatus();
  const [text, setText] = useState('');
  const [draft, setDraft] = useState(null);
  const [flags, setFlags] = useState([]);
  const [extra, setExtra] = useState(null);
  const [showExtra, setShowExtra] = useState(false);
  const [redaction, setRedaction] = useState(null);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [error, setError] = useState(null);
  const [capNotice, setCapNotice] = useState(false);
  const fileRef = useRef(null);
  // Pristine copy of the generated draft — «بازگشت به متن سند» only asks for
  // confirmation when the physician actually edited something (P2-b).
  const pristineRef = useRef(null);
  // «عبارات پرکاربرد» — one picker next to the source textarea, targeting it
  // directly (single-field host, no last-focused tracking needed).
  const textRef = useRef(null);

  const disabled = !status || status.loading || !status.enabled;

  const pickFile = async (file) => {
    if (!file) return;
    // P2-h: a file replaces the textarea wholesale — with text already in it,
    // make the overwrite an explicit choice instead of a silent loss.
    if (text.trim() && !window.confirm('محتوای فایل جایگزین متن فعلی می‌شود و متن فعلی از دست می‌رود. ادامه می‌دهید؟')) return;
    setError(null);
    setFileName(file.name);
    const apply = (raw) => {
      const t = raw.trim();
      setCapNotice(t.length > 20000);
      setText(t.slice(0, 20000));
    };
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      setPdfBusy(true);
      try {
        const t = await extractPdfText(file);
        if (t.trim().length < 50) {
          setError('از این PDF متنی استخراج نشد (احتمالاً اسکن/تصویری است). متن را دستی بچسبانید.');
        }
        apply(t);
      } catch {
        setError('خواندن PDF ناموفق بود؛ متن را دستی بچسبانید.');
      } finally {
        setPdfBusy(false);
      }
    } else {
      const t = await file.text();
      apply(t);
    }
  };

  const generate = async () => {
    const t = text.trim();
    if (t.length < 50) { setError('متن سند را کامل‌تر بفرستید (حداقل ۵۰ نویسه).'); return; }
    setBusy(true);
    setError(null);
    try {
      // patientId (وقتی از پروندهٔ بیمار باز شده): نام همان بیمار هم پیش از
      // ارسال حذف می‌شود و تماس در ledger به پرونده پیوند می‌خورد.
      const out = await assistantApi.hpDraft(t, patient?.id);
      setDraft(out.draft);
      pristineRef.current = JSON.stringify(out.draft || null);
      setFlags(out.flags || []);
      setExtra(out.extra || null);
      setShowExtra(false);
      setRedaction(out.redaction || null);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const setField = (key, v) => setDraft((d) => ({ ...d, [key]: v }));

  // P2-b: «بازگشت به متن سند» discards the edited draft — only ask when the
  // physician actually changed something since generation.
  const backToText = () => {
    const edited = pristineRef.current !== null && JSON.stringify(draft) !== pristineRef.current;
    if (edited && !window.confirm('پیش‌نویس ویرایش شده است؛ با بازگشت به متن سند، تغییرات شما از دست می‌رود. بازگردید؟')) return;
    setDraft(null);
  };

  // P1-2: the six SOAP keys are the form's contract and stay exactly as they
  // were; `extra` + `flags` ride along ONLY so the caller can keep a review
  // card visible — the visit form itself never reads them, and nothing is
  // auto-written anywhere.
  const proceed = () => {
    if (!draft) return;
    onDraft({
      chiefComplaint: draft.chiefComplaint || '',
      clinicalNote: draft.clinicalNote || '',
      examFindings: draft.examFindings || '',
      assessment: draft.assessment || '',
      plan: draft.plan || '',
      followUp: draft.followUp || '',
      extra: extra || null,
      flags: flags || [],
    });
  };

  return (
    <Modal
      title={patient
        ? `دستیار: شرح‌حال از سند بیمارستان — ${patient.name}`
        : 'دستیار: شرح‌حال از سند بیمارستان (بدون اتصال به بیمار — در فرم ویزیت انتخاب می‌شود)'}
      onClose={onClose}
      width={720}
      footer={
        draft ? (
          <>
            <button className="dc-btn" onClick={backToText}>بازگشت به متن سند</button>
            <button className="dc-btn dc-btn--primary" onClick={proceed}>
              <Icon name="arrow_back" /> ادامه در فرم ویزیت (ویرایش و ثبت)
            </button>
          </>
        ) : (
          <>
            <button className="dc-btn" onClick={onClose}>انصراف</button>
            <button className="dc-btn dc-btn--primary" onClick={generate} disabled={disabled || busy || pdfBusy}>
              {busy ? 'در حال ساخت پیش‌نویس…' : 'ساخت پیش‌نویس شرح‌حال'}
            </button>
          </>
        )
      }
    >
      <AssistantStatusBanner />

      {!draft && (
        <>
          <div className="dc-hp-source">
            <FormField label="متن سند (بچسبانید یا فایل انتخاب کنید)" error={error}>
              <textarea
                ref={textRef}
                className="dc-input"
                rows={10}
                value={text}
                onChange={(e) => { setText(e.target.value); setCapNotice(false); }}
                placeholder="خلاصه‌بالینی/پیوست ترخیص/شرح‌حال بستری را اینجا بچسبانید…"
                disabled={pdfBusy}
              />
            </FormField>
            {capNotice && (
              <p className="dc-visits-hint">
                <Icon name="warning" /> متن فایل از سقف ۲۰٬۰۰۰ نویسه بلندتر بود؛ فقط ۲۰٬۰۰۰ نویسهٔ نخست نگه داشته شد.
              </p>
            )}
          </div>
          <div className="dc-hp-toolbar">
            <input
              ref={fileRef}
              type="file"
              accept=".pdf,.txt"
              style={{ display: 'none' }}
              onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ''; }}
            />
            <PhrasePicker getTextarea={() => textRef.current} />
            {/* «تبدیل گفتار به متن» — رونوشت در همان محل مکان‌نمای سند می‌نشیند؛
                دکمهٔ صوت خودش وضعیت دستیار را می‌خواند (useAssistantStatus مشترک). */}
            <DictateButton onText={(t) => insertAtCursor(textRef.current, t)} />
            <button className="dc-btn" onClick={() => fileRef.current?.click()} disabled={disabled || pdfBusy}>
              <Icon name="upload_file" /> {pdfBusy ? 'در حال خواندن PDF…' : 'انتخاب PDF/متن'}
            </button>
            {fileName && <small className="dc-visits-hint">{fileName}</small>}
          </div>
        </>
      )}

      {draft && (
        <>
          {redaction && (redaction.nationalCode > 0 || redaction.phone > 0 || redaction.name > 0) && (
            <p className="dc-visits-hint">
              <Icon name="shield" /> پیش از ارسال، {redaction.nationalCode + redaction.phone + redaction.name} شناسهٔ هویتی از متن حذف شد.
            </p>
          )}
          <div className="dc-hp-draft">
            {flags.length > 0 && (
              <div className="dc-hp-flags">
                <strong><Icon name="warning" /> نکات هشدار مدل (برای مرور شما):</strong>
                <ul>
                  {flags.map((f, i) => <li key={i}>{f}</li>)}
                </ul>
              </div>
            )}
            {FIELDS.map(({ key, label, rows }) => (
              <div key={key} className="dc-hp-section">
                <div className="dc-hp-section-head"><Icon name="notes" /> {label}</div>
                <textarea
                  className="dc-input"
                  rows={rows}
                  value={draft[key] || ''}
                  onChange={(e) => setField(key, e.target.value)}
                />
              </div>
            ))}
            {extraHasContent(extra) && (
              <div className="dc-hp-extra">
                <button type="button" className="dc-btn" onClick={() => setShowExtra((o) => !o)}>
                  <Icon name={showExtra ? 'expand_less' : 'expand_more'} /> بخش‌های استخراج‌شدهٔ دیگر (برای مرور شما)
                </button>
                {showExtra && (
                  <div style={{ marginTop: 10 }}>
                    {EXTRA_LISTS.filter(([k]) => (extra[k] || []).length > 0).map(([k, label]) => (
                      <div key={k} className="dc-hp-extra-group">
                        <strong>{label}:</strong>
                        <ul>
                          {extra[k].map((item, i) => <li key={i}>{item}</li>)}
                        </ul>
                      </div>
                    ))}
                    {hpiPartLines(extra).length > 0 && (
                      <div className="dc-hp-extra-group">
                        <strong>اجزای شرح حال فعلی (منبعِ شرح حال بالا):</strong>
                        <ul>
                          {hpiPartLines(extra).map(([label, value], i) => <li key={i}>{label}: {value}</li>)}
                        </ul>
                      </div>
                    )}
                    {EXTRA_TEXTS.filter(([k]) => extra[k]).map(([k, label]) => (
                      <p key={k} className="dc-hp-extra-group"><strong>{label}:</strong> {extra[k]}</p>
                    ))}
                    {(extra.sourceGaps || []).length > 0 && (
                      <div className="dc-hp-gaps">
                        <strong><Icon name="warning" /> موارد قابل توجه — در سند نبود:</strong>
                        <ul>
                          {extra.sourceGaps.map((g, i) => (
                            <li key={i}><Icon name="warning" /> {g} <small>(در سند نبود)</small></li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          <p className="dc-visits-hint">
            این پیش‌نویس ساختهٔ مدل است و ممکن است نادرست یا ناقص باشد؛ پیش از ثبت، آن را کامل بازبینی و ویرایش کنید.
          </p>
        </>
      )}
    </Modal>
  );
}
