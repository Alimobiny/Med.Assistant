import { useEffect, useRef, useState } from 'react';
import { encountersApi, labFollowupApi } from '../../../api/resources.js';
import { useToast } from '../../../context/ToastContext.jsx';
import Icon from '../../common/Icon.jsx';
import DateField from '../../common/DateField.jsx';
import Modal from '../../common/Modal.jsx';
import FormField from '../../common/FormField.jsx';
import EncounterFormModal from '../../encounters/EncounterFormModal.jsx';
import EncounterDetailModal from '../../encounters/EncounterDetailModal.jsx';
import VitalsTrendSection from '../../encounters/VitalsTrendSection.jsx';
import HpDraftModal from '../../assistant/HpDraftModal.jsx';
import ChecklistGapsModal from '../../assistant/ChecklistGapsModal.jsx';
import TrendChart from '../../lab-followup/TrendChart.jsx';
import LabReviewModal from '../../lab-followup/LabReviewModal.jsx';
import FollowupPlansSection from '../../followup-plans/FollowupPlansSection.jsx';
import { ENCOUNTER_STATUS, LAB_REQUEST_STATUS, LAB_CATEGORY, FOLLOWUP_PRIORITY } from '../../../utils/constants.js';
import { jalaliOf, todayIso } from '../../../utils/jalaliClient.js';
import { toFaDigits } from '../../../utils/format.js';
import '../VisitsTab.css';

// «ویزیت‌ها و پیگیری‌ها» — the connected visit flow inside the patient
// record: start/continue a visit, see the visit timeline, and the open
// follow-ups and pending requests of THIS patient. Orders and reminders
// created here are pre-bound to the patient AND the visit they belong to.
// This tab organizes what the physician records — no decision support.

function stampLabel(stamp) {
  if (!stamp?.date) return '—';
  return stamp.time ? `${stamp.date} - ${stamp.time}` : stamp.date;
}

export default function VisitsTab({ patient, canEdit, onGoHistory }) {
  const { showError, showToast } = useToast();
  const [encounters, setEncounters] = useState(null);
  const [tasks, setTasks] = useState(null);
  const [requests, setRequests] = useState(null);
  const [results, setResults] = useState(null); // null = view-only (edit needed) or loading skipped
  const [showNew, setShowNew] = useState(false);
  const [editing, setEditing] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [ordering, setOrdering] = useState(null); // encounter for a new lab request
  const [reminding, setReminding] = useState(null); // encounter for a new reminder
  const [hpDraft, setHpDraft] = useState(false); // assistant: H&P draft → prefilled visit form
  const [draftEncounter, setDraftEncounter] = useState(null); // the prefilled form payload
  // P1-2: dismissible review card for the draft's extra/flags after
  // «ادامه در فرم ویزیت». Dismissal is remembered per exact draft (signature)
  // — re-proceeding the same draft does not resurrect its card.
  const [draftReview, setDraftReview] = useState(null);
  const dismissedDraftSigs = useRef(new Set());
  const [gapsOpen, setGapsOpen] = useState(false); // assistant: checklist-gap review
  const [trendsOpen, setTrendsOpen] = useState(false); // «روند آزمایش‌ها» collapsible
  const [trends, setTrends] = useState(null); // null = not fetched yet (loaded on first expand)
  const [labReviewOpen, setLabReviewOpen] = useState(false); // assistant: lab-trend review

  // A failed fetch must never leave its list in the eternal «در حال
  // بارگذاری…» state — on catch the list settles on [] (the empty state) and
  // the toast still explains what went wrong (P1-3).
  const reload = () => {
    encountersApi.list({ patientId: patient.id })
      .then(setEncounters).catch((err) => { setEncounters([]); showError(err); });
    labFollowupApi.listTasks({ patientId: patient.id, state: 'open' })
      .then(setTasks).catch((err) => { setTasks([]); showError(err); });
    labFollowupApi.listRequests({ patientId: patient.id })
      .then(setRequests).catch((err) => { setRequests([]); showError(err); });
    // Result bodies are edit-level server-side; view-only roles see statuses only.
    if (canEdit) labFollowupApi.listResults({ patientId: patient.id })
      .then(setResults).catch((err) => { setResults([]); showError(err); });
    else setResults(null);
  };

  useEffect(() => { reload(); }, [patient.id, canEdit]);

  // «روند آزمایش‌ها» — trends belong to the open patient; drop them on switch.
  useEffect(() => { setTrends(null); setTrendsOpen(false); }, [patient.id]);

  // Collapsible numeric-trend section. Result values are edit-level
  // server-side, so the whole section only exists for canEdit users, and the
  // series load lazily on the first expand (not on every tab render).
  const toggleTrends = () => {
    const next = !trendsOpen;
    setTrendsOpen(next);
    if (next && trends === null) {
      labFollowupApi.trends(patient.id)
        .then((body) => setTrends(body?.trends || []))
        .catch((err) => { setTrends([]); showError(err); });
    }
  };

  const resultsByRequest = new Map();
  for (const r of results || []) {
    if (!resultsByRequest.has(r.requestId)) resultsByRequest.set(r.requestId, []);
    resultsByRequest.get(r.requestId).push(r);
  }

  const openEncounter = (row) => encountersApi.get(row.id).then(setViewing).catch(showError);
  const openEdit = (enc) => encountersApi.get(enc.id).then(setEditing).catch(showError);

  const openTasks = (tasks || []).filter((t) => t.status === 'open');
  const openRequests = (requests || []).filter((r) => !['closed'].includes(r.status));

  return (
    <div className="dc-visits">
      <div className="dc-visits-toolbar">
        {canEdit && (
          <button className="dc-btn dc-btn--primary" onClick={() => setShowNew(true)}>
            <Icon name="add" /> شروع ویزیت جدید
          </button>
        )}
        {canEdit && (
          <button className="dc-btn" onClick={() => setHpDraft(true)}>
            <Icon name="auto_awesome" /> دستیار: شرح‌حال از سند
          </button>
        )}
        {canEdit && (
          <button className="dc-btn" onClick={() => setGapsOpen(true)}>
            <Icon name="fact_check" /> دستیار: از قلم‌افتاده‌ها
          </button>
        )}
        <button className="dc-btn" onClick={() => onGoHistory?.('history')}>
          <Icon name="assignment" /> مشاهدهٔ شرح حال پزشکی
        </button>
      </div>

      {draftReview && (
        <DraftReviewCard
          review={draftReview}
          onDismiss={() => {
            dismissedDraftSigs.current.add(draftReview.sig);
            setDraftReview(null);
          }}
        />
      )}

      <div className="dc-visits-grid">
        <section className="dc-visits-col">
          <h4><Icon name="event_note" /> ویزیت‌ها</h4>
          {encounters === null ? (
            <p className="dc-empty">در حال بارگذاری…</p>
          ) : encounters.length === 0 ? (
            <p className="dc-empty">هنوز ویزیتی برای این بیمار ثبت نشده است.</p>
          ) : (
            <ul className="dc-visits-list">
              {encounters.map((e) => {
                const st = ENCOUNTER_STATUS[e.status] || { label: e.status, tone: 'muted' };
                return (
                  <li key={e.id} className="dc-visits-item">
                    <button className="dc-visits-main" onClick={() => openEncounter(e)}>
                      <strong>{e.chiefComplaint || 'بدون شکایت ثبت‌شده'}</strong>
                      <small>{e.dateDisplay}{e.time ? ` — ${e.time}` : ''}</small>
                    </button>
                    <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
                    {canEdit && (
                      <button className="dc-btn-icon" title="ادامه/ویرایش" onClick={() => openEdit(e)}>
                        <Icon name="edit" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="dc-visits-col">
          <h4><Icon name="task_alt" /> پیگیری‌های باز</h4>
          {tasks === null ? (
            <p className="dc-empty">در حال بارگذاری…</p>
          ) : openTasks.length === 0 ? (
            <p className="dc-empty">پیگیری بازی برای این بیمار نیست.</p>
          ) : (
            <ul className="dc-visits-list">
              {openTasks.map((t) => (
                <li key={t.id} className={`dc-visits-item${t.overdue ? ' overdue' : ''}`}>
                  <div className="dc-visits-main">
                    <strong>{t.title}</strong>
                    <small>{t.dueDateDisplay ? `سررسید ${t.dueDateDisplay}` : 'بدون سررسید'}</small>
                  </div>
                  {t.overdue && <span className="dc-badge dc-badge--danger">عقب‌افتاده</span>}
                  <span className={`dc-badge dc-badge--${FOLLOWUP_PRIORITY[t.priority]?.tone || 'muted'}`}>
                    {FOLLOWUP_PRIORITY[t.priority]?.label || t.priority}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <h4 style={{ marginTop: 16 }}><Icon name="lab_profile" /> درخواست‌های اخیر</h4>
          {requests === null ? (
            <p className="dc-empty">در حال بارگذاری…</p>
          ) : openRequests.length === 0 ? (
            <p className="dc-empty">درخواستی ثبت نشده است.</p>
          ) : (
            <ul className="dc-visits-list">
              {openRequests.map((r) => {
                const st = LAB_REQUEST_STATUS[r.status] || { label: r.status, tone: 'muted' };
                const reqResults = resultsByRequest.get(r.id) || [];
                return (
                  <li key={r.id} className="dc-visits-item dc-visits-item--col">
                    <div className="dc-visits-item-row">
                      <div className="dc-visits-main">
                        <strong>{r.title}</strong>
                        <small>{LAB_CATEGORY[r.category]?.label || r.category}{r.expectedDateDisplay ? ` · موعد ${r.expectedDateDisplay}` : ''}</small>
                      </div>
                      <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
                    </div>
                    {reqResults.length > 0 && (
                      <ul className="dc-visits-results">
                        {reqResults.map((res) => (
                          <li key={res.id} className={res.isAbnormal ? 'abnormal' : ''}>
                            <span className="dc-visits-res-text">{res.valueText}</span>
                            <span className="dc-visits-res-meta">
                              {res.isAbnormal && <span className="dc-badge dc-badge--danger">غیرطبیعی</span>}
                              {res.reviewedAt ? (
                                <span className="dc-badge dc-badge--success">بررسی‌شده</span>
                              ) : (
                                <span className="dc-badge dc-badge--warn">بررسی‌نشده</span>
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* 036 «روند علائم حیاتی» — mini per-vital trends drawn from the same
              encounter list the timeline above already uses (list rows carry
              their vitals object when one was recorded). View-level data, so
              unlike the lab trends below it needs no edit access; with fewer
              than two recorded points per vital it renders nothing at all. */}
          <VitalsTrendSection encounters={encounters} />

          {canEdit && (
            <>
              <h4 className="dc-visits-trends-bar" style={{ marginTop: 16 }}>
                <button type="button" className="dc-visits-collapse" onClick={toggleTrends} aria-expanded={trendsOpen}>
                  <Icon name={trendsOpen ? 'expand_less' : 'expand_more'} /> روند آزمایش‌ها
                </button>
                <button type="button" className="dc-btn" onClick={() => setLabReviewOpen(true)}>
                  <Icon name="auto_awesome" /> دستیار: تحلیل روند آزمایش‌ها
                </button>
              </h4>
              {trendsOpen && (
                trends === null ? (
                  <p className="dc-empty">در حال بارگذاری…</p>
                ) : trends.length === 0 ? (
                  <p className="dc-empty">مقدار عددی ثبت‌شده‌ای برای رسم روند آزمایش‌ها نیست.</p>
                ) : (
                  <div className="dc-visits-trends">
                    {trends
                      .filter((t) => (t.points || []).some((p) => typeof p?.valueNum === 'number'))
                      .map((t, i) => {
                        const numeric = (t.points || []).filter((p) => typeof p?.valueNum === 'number');
                        const last = numeric[numeric.length - 1];
                        return (
                          <div key={`${t.title}-${i}`} className="dc-visits-trend">
                            <div className="dc-visits-trend-head">
                              <strong>{t.title}</strong>
                              {t.unit && <span className="dc-badge dc-badge--muted">{t.unit}</span>}
                              {last && (
                                <span className={`dc-badge dc-badge--${last.isAbnormal ? 'danger' : 'success'}`}>
                                  آخرین: {toFaDigits(last.valueNum)}{t.unit ? ` ${t.unit}` : ''}
                                </span>
                              )}
                            </div>
                            <TrendChart trend={t} />
                          </div>
                        );
                      })}
                  </div>
                )
              )}
            </>
          )}

          {/* «برنامه‌های چکاپ دوره‌ای» — standing recurring-checkup intent for
              THIS patient; the occasions materialize as ordinary follow-up
              tasks (first one with the plan, the next only when none is
              open). Collapsible and lazy like the trends section above. */}
          <FollowupPlansSection patient={patient} canEdit={canEdit} />
        </section>
      </div>

      {(showNew || editing) && (
        <EncounterFormModal
          encounter={editing}
          fixedPatient={patient}
          onClose={() => { setShowNew(false); setEditing(null); }}
          onSaved={() => {
            setShowNew(false);
            setEditing(null);
            showToast('ویزیت ذخیره شد.', 'success');
            reload();
          }}
        />
      )}
      {hpDraft && (
        <HpDraftModal
          patient={patient}
          onClose={() => setHpDraft(false)}
          onDraft={(values) => {
            // پیش‌نویس دستیار → همان فرم ویزیت معتبر، پیش‌پرشده. پزشک
            // ویرایش می‌کند و ثبت از POST /api/encounters می‌گذرد — دستیار
            // خودش هیچ چیزی ذخیره نکرده است.
            setHpDraft(false);
            setDraftEncounter(values);
            // بخش‌های استخراج‌شدهٔ دیگر فقط برای مرور می‌مانند (کارت
            // زیر) — هیچ‌کدام به فرم یا پرونده نوشته نمی‌شوند.
            const sig = JSON.stringify([values.extra || null, values.flags || []]);
            if (!dismissedDraftSigs.current.has(sig)) {
              setDraftReview({ extra: values.extra || null, flags: values.flags || [], sig });
            }
          }}
        />
      )}
      {draftEncounter && (
        <EncounterFormModal
          encounter={draftEncounter}
          fixedPatient={patient}
          onClose={() => setDraftEncounter(null)}
          onSaved={() => {
            setDraftEncounter(null);
            showToast('ویزیت از پیش‌نویس دستیار ذخیره شد.', 'success');
            reload();
          }}
        />
      )}
      {gapsOpen && <ChecklistGapsModal patient={patient} onClose={() => setGapsOpen(false)} />}
      {labReviewOpen && <LabReviewModal patient={patient} onClose={() => setLabReviewOpen(false)} />}
      {viewing && (
        <EncounterDetailModal
          encounter={viewing}
          canEdit={canEdit}
          onClose={() => setViewing(null)}
          onEdit={() => { setEditing(viewing); setViewing(null); }}
          onOrder={() => { setOrdering(viewing); setViewing(null); }}
          onRemind={() => { setReminding(viewing); setViewing(null); }}
        />
      )}
      {ordering && (
        <OrderModal
          patient={patient}
          encounter={ordering}
          onClose={() => setOrdering(null)}
          onSaved={() => { setOrdering(null); showToast('درخواست ثبت شد.', 'success'); reload(); }}
        />
      )}
      {reminding && (
        <ReminderModal
          patient={patient}
          encounter={reminding}
          onClose={() => setReminding(null)}
          onSaved={() => { setReminding(null); showToast('یادآوری پیگیری ایجاد شد.', 'success'); reload(); }}
        />
      )}
    </div>
  );
}

// P1-2: «از سند استخراج شد — برای مرور شما» — after the assistant draft
// proceeds into the visit form, the sections the form does NOT carry (drugs,
// allergies, past medical / family-social history, source gaps and the model's
// flags) stay visible here. Doctrine: this card never writes anything by
// itself — each list only offers COPY into the valid recording paths (the
// visit form / the structured history tab); the X dismisses it for good.
async function copyToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to the legacy path below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function DraftReviewCard({ review, onDismiss }) {
  const [copiedKey, setCopiedKey] = useState(null);
  const { extra, flags } = review;

  const copy = async (key, text) => {
    const ok = await copyToClipboard(text);
    setCopiedKey(ok ? key : null);
  };

  const listSections = [
    { key: 'medications', title: 'داروها', items: extra?.medications || [] },
    { key: 'allergies', title: 'حساسیت‌ها', items: extra?.allergies || [] },
    { key: 'pastMedicalHistory', title: 'سابقهٔ بیماری‌ها', items: extra?.pastMedicalHistory || [] },
  ].filter((s) => s.items.length > 0);

  const famSoc = [
    extra?.familyHistory ? `سابقهٔ خانوادگی: ${extra.familyHistory}` : '',
    extra?.socialHistory ? `سابقهٔ اجتماعی: ${extra.socialHistory}` : '',
  ].filter(Boolean);
  if (famSoc.length > 0) listSections.push({ key: 'familySocial', title: 'سابقهٔ خانوادگی-اجتماعی', items: famSoc });

  const gaps = extra?.sourceGaps || [];
  if (gaps.length > 0) listSections.push({ key: 'gaps', title: 'موارد غایب', items: gaps });

  return (
    <div className="dc-card dc-visits-review">
      <div className="dc-visits-review-head">
        <strong><Icon name="fact_check" /> از سند استخراج شد — برای مرور شما</strong>
        <button type="button" className="dc-btn-icon" title="بستن" aria-label="بستن کارت مرور" onClick={onDismiss}>
          <Icon name="close" />
        </button>
      </div>
      <p className="dc-visits-hint">
        این موارد در فرم ویزیت ثبت نمی‌شوند؛ برای ثبت، متن هر بخش را کپی کنید و از مسیرهای معتبر (فرم ویزیت / تب «شرح حال پزشکی») وارد پرونده کنید.
      </p>
      {flags.length > 0 && (
        <div className="dc-visits-review-flags">
          <strong><Icon name="warning" /> نکات هشدار مدل:</strong>
          <ul>{flags.map((f, i) => <li key={i}>{f}</li>)}</ul>
        </div>
      )}
      {listSections.map((sec) => (
        <div key={sec.key} className="dc-visits-review-sec">
          <div className="dc-visits-review-sec-head">
            <strong>{sec.title}</strong>
            <button type="button" className="dc-btn" onClick={() => copy(sec.key, sec.items.join('\n'))}>
              <Icon name="content_copy" /> {copiedKey === sec.key ? 'کپی شد' : 'کپی'}
            </button>
          </div>
          <ul>{sec.items.map((it, i) => <li key={i}>{it}</li>)}</ul>
        </div>
      ))}
    </div>
  );
}

// A lab/imaging order bound to THIS patient and THIS visit. Registering an
// order is documentation — it does not mean the test was done or resulted.
function OrderModal({ patient, encounter, onClose, onSaved }) {
  const { showError } = useToast();
  const [category, setCategory] = useState('lab');
  const [title, setTitle] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const jy = jalaliOf(todayIso()).jy;

  const submit = async () => {
    if (!title.trim()) { setError('عنوان درخواست الزامی است.'); return; }
    setBusy(true);
    try {
      await labFollowupApi.createRequest({
        patientId: patient.id,
        encounterId: encounter.id,
        category,
        title: title.trim(),
        orderedDate: todayIso(),
        expectedDate: expectedDate || null,
      });
      onSaved();
    } catch (err) {
      showError(err);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`درخواست آزمایش/اقدام — ${patient.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت درخواست</button>
        </>
      }
    >
      <p className="dc-visits-hint">
        درخواست به بیمار و ویزیت «{encounter.chiefComplaint || encounter.dateDisplay}» متصل می‌شود. ثبت درخواست به معنای انجام آزمایش یا دریافت نتیجه نیست.
      </p>
      <FormField label="نوع">
        <select className="dc-select" value={category} onChange={(e) => setCategory(e.target.value)}>
          {Object.entries(LAB_CATEGORY).map(([key, cfg]) => <option key={key} value={key}>{cfg.label}</option>)}
        </select>
      </FormField>
      <FormField label="عنوان درخواست" error={error}>
        <input className="dc-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="مثلاً: CBC و CRP" autoFocus />
      </FormField>
      <FormField label="موعد مورد انتظار نتیجه (اختیاری)">
        <DateField value={expectedDate} onChange={(iso) => setExpectedDate(iso || '')} fromYear={jy - 1} toYear={jy + 1} />
      </FormField>
    </Modal>
  );
}

// An in-app follow-up reminder bound to THIS patient and THIS visit. This is
// documentation inside the app — no notification/SMS/background job exists.
function ReminderModal({ patient, encounter, onClose, onSaved }) {
  const { showError } = useToast();
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState('normal');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const jy = jalaliOf(todayIso()).jy;

  const submit = async () => {
    if (!title.trim()) { setError('عنوان یادآوری الزامی است.'); return; }
    if (!dueDate) { setError('تاریخ پیگیری را انتخاب کنید.'); return; }
    setBusy(true);
    try {
      await labFollowupApi.createTask({
        patientId: patient.id,
        encounterId: encounter.id,
        title: title.trim(),
        dueDate,
        priority,
      });
      onSaved();
    } catch (err) {
      showError(err);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`یادآوری پیگیری — ${patient.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ایجاد یادآوری</button>
        </>
      }
    >
      <p className="dc-visits-hint">
        یادآوری داخل برنامه به بیمار و همین ویزیت متصل می‌شود و در فهرست «کارهای پیگیری» و داشبورد دیده می‌شود (اعلان بیرونی/پیامک وجود ندارد).
      </p>
      <FormField label="عنوان یادآوری" error={error}>
        <input className="dc-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="مثلاً: تماس برای نتیجهٔ آزمایش" autoFocus />
      </FormField>
      <div className="dc-enc-form-row">
        <FormField label="تاریخ پیگیری">
          <DateField value={dueDate} onChange={(iso) => setDueDate(iso || '')} fromYear={jy - 1} toYear={jy + 2} />
        </FormField>
        <FormField label="اولویت">
          <select className="dc-select" value={priority} onChange={(e) => setPriority(e.target.value)}>
            {Object.entries(FOLLOWUP_PRIORITY).map(([key, cfg]) => <option key={key} value={key}>{cfg.label}</option>)}
          </select>
        </FormField>
      </div>
    </Modal>
  );
}
