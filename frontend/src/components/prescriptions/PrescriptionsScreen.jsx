import { useEffect, useMemo, useRef, useState } from 'react';
import { prescriptionsApi } from '../../api/resources.js';
import { useResource } from '../../api/useResource.js';
import { patientResource } from '../../api/patientResource.js';
import { drugResource } from '../../api/drugResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import FormField from '../common/FormField.jsx';
import { parseCount } from '../../utils/format.js';
import { displayDate } from '../../utils/jalaliClient.js';
import { matchesSuggestion } from '../../utils/persianMatch.js';
import PrescriptionPrint from './PrescriptionPrint.jsx';
import './PrescriptionsScreen.css';

// «دارو و نسخه» — نسخه‌های دارویی هر بیمار با بررسی تداخل پیش از ثبت.
// The interaction engine ORGANIZES; it never decides: warnings render BEFORE
// saving (بررسی تداخل) and the save button is never blocked by them — the
// decision stays with the physician (هشدارها مانع ثبت نیستند). Reads are
// gated on the patients module at the route level like the other clinical
// surfaces; writes (check/save/status) are clinician-gated here with
// can('patients', 'edit'), exactly as EncountersScreen/LabFollowupScreen do.

const RX_STATUS = {
  active: { label: 'جاری', tone: 'info' },
  completed: { label: 'اتمام‌یافته', tone: 'success' },
  cancelled: { label: 'لغوشده', tone: 'danger' },
};

const RX_SEVERITY = {
  // M7.1 fix: the contraindicated (X) tier was missing from this map, so every
  // «اجتناب از ترکیب» warning fell through to the minor fallback and rendered
  // as a gray «خفیف» card — the exact owner report. It now leads the ladder.
  contraindicated: { label: 'ممنوع (رده X)', tone: 'danger' },
  major: { label: 'شدید', tone: 'danger' },
  moderate: { label: 'متوسط', tone: 'warn' },
  minor: { label: 'خفیف', tone: 'muted' },
};

const RX_KIND = {
  'drug-drug': 'تداخل دارو–دارو',
  'drug-allergy': 'تداخل دارو–حساسیت',
  'drug-condition': 'تداخل دارو–بیماری',
};

function WarningCard({ w }) {
  const sev = RX_SEVERITY[w.severity] || RX_SEVERITY.minor;
  return (
    <div className={`dc-rx-warning dc-rx-warning--${w.severity || 'minor'}`}>
      <div className="dc-rx-warning-head">
        <span className={`dc-badge dc-badge--${sev.tone}`}>{sev.label}</span>
        {w.kind && <span className="dc-rx-warning-kind">{RX_KIND[w.kind] || w.kind}</span>}
        <strong>{w.title}</strong>
      </div>
      {w.detail && <p className="dc-rx-warning-detail">{w.detail}</p>}
      {w.advice && <p className="dc-rx-warning-advice">توصیه: {w.advice}</p>}
    </div>
  );
}

const EMPTY_FORM = { drugName: '', dose: '', frequency: '', durationDays: '', note: '' };

export default function PrescriptionsScreen() {
  const { showError, showToast } = useToast();
  const { can } = useAuth();
  const canEdit = can('patients', 'edit');
  // RULES.md #6: the patient roster feeding the picker comes from the shared
  // query cache (same resource as the insurance/appointment pickers); the
  // screen's own prescriptions stay screen-local reload() data.
  const { data: patientsData, error: patientsError } = useResource(patientResource);
  const patients = patientsData || [];
  // The drug catalog behind the form's name suggestions — same shared-cache
  // idiom. Read lazily, on the first edit of the drug name: a viewer, or a
  // clinician who only opens a chart to read or print it, never needs it.
  const [catalogWanted, setCatalogWanted] = useState(false);
  const { data: drugsData, error: drugsError } = useResource(drugResource, { enabled: catalogWanted });

  const [patientId, setPatientId] = useState('');
  const [data, setData] = useState(null); // list response: prescriptions/activeWarnings/allergies/conditions
  const [form, setForm] = useState(EMPTY_FORM);
  // Result of the last بررسی تداخل — or the warnings echoed by the save.
  const [checkResult, setCheckResult] = useState(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(null);
  // Bumped whenever the last check stops describing what is on screen, so a
  // response still in flight at that moment is dropped, not shown as stale.
  const checkSeq = useRef(0);
  const clearCheck = () => {
    checkSeq.current += 1;
    setCheckResult(null);
  };

  useEffect(() => { if (patientsError) showError(patientsError); }, [patientsError]);
  // The catalog is advisory: a failed read just leaves the drug input as
  // plain free text (no suggestions); the error itself is toasted once like
  // every other resource read.
  useEffect(() => { if (drugsError) showError(drugsError); }, [drugsError]);

  const reload = () => {
    prescriptionsApi
      .list(Number(patientId))
      .then(setData)
      .catch((err) => {
        showError(err);
        setData({ prescriptions: [], activeWarnings: [], allergies: [], conditions: [] });
      });
  };

  useEffect(() => {
    if (!patientId) { setData(null); clearCheck(); return; }
    setData(null);
    clearCheck();
    reload();
  }, [patientId]);

  // Warnings describe one drug for one patient: the engine reads neither dose
  // nor frequency, so only a drug-name edit makes a check stale. Filling in
  // the rest of the form after a check must leave its warnings on screen.
  // (save() resets the form directly, so the warnings it echoes survive too.)
  const setField = (key, value) => {
    setForm((s) => ({ ...s, [key]: value }));
    if (key === 'drugName') clearCheck();
  };

  // «پیشنهاد دارو» — live suggestions under the drug-name input (the
  // dc-ws-addlist idiom). Free text stays valid (the engine's known:false path
  // exists for custom drugs), so nothing is ever auto-selected: no match shows
  // no list, and Enter only picks a row the user moved to with the arrows.
  const [suggestIndex, setSuggestIndex] = useState(-1); // -1 = no row under the cursor
  const [suggestClosed, setSuggestClosed] = useState(false);
  const suggestListRef = useRef(null);
  const doseInputRef = useRef(null);

  // One row per drug, labelled with the name the query actually hit. The
  // catalog files distinct products under one key (co-amoxiclav and Augmentin
  // under amoxicillin, both isosorbide salts), so always filling names[0] would
  // silently rewrite what the prescriber asked for. Every name resolves to the
  // same drug in the engine, so the interaction check is unaffected.
  const suggestions = useMemo(
    () =>
      (drugsData?.drugs || [])
        .filter((d) => matchesSuggestion(form.drugName, d.names))
        .slice(0, 8)
        .map((d) => ({ ...d, label: d.names.find((n) => matchesSuggestion(form.drugName, [n])) })),
    [form.drugName, drugsData]
  );
  const suggestOpen = !suggestClosed && suggestions.length > 0;

  // The list scrolls past its max-height, so keep the keyboard cursor visible.
  useEffect(() => {
    suggestListRef.current?.children[suggestIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [suggestIndex]);

  const onDrugChange = (e) => {
    setCatalogWanted(true);
    setSuggestClosed(false);
    setSuggestIndex(-1);
    setField('drugName', e.target.value);
  };

  const pickSuggestion = (drug) => {
    setField('drugName', drug.label);
    // Prefill the catalog's standard adult dose ONLY into an empty dose field:
    // a dose the prescriber already typed is their decision and is never
    // overwritten. Filling the dose does not clear a check (engine reads only
    // the drug name).
    if (!form.dose.trim() && drug.commonDose) setField('dose', drug.commonDose);
    setSuggestClosed(true);
    doseInputRef.current?.focus();
  };

  // ↓/↑ move the cursor (↑ off the first row returns to the typed text), Enter
  // picks the row under it, Enter with no row or Escape just closes the list
  // and keeps the text. Typing again reopens it.
  const onDrugKeyDown = (e) => {
    if (!suggestOpen) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSuggestIndex((i) => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSuggestIndex((i) => Math.max(i - 1, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (suggestions[suggestIndex]) pickSuggestion(suggestions[suggestIndex]);
      else setSuggestClosed(true);
    } else if (e.key === 'Escape') {
      setSuggestClosed(true);
    }
  };

  const runCheck = async () => {
    if (!form.drugName.trim()) { setFormError('نام دارو را بنویسید.'); return; }
    setFormError(null);
    setChecking(true);
    checkSeq.current += 1;
    const seq = checkSeq.current;
    try {
      const res = await prescriptionsApi.check({
        patientId: Number(patientId),
        drugName: form.drugName.trim(),
        ...(form.dose.trim() ? { dose: form.dose.trim() } : {}),
        ...(form.frequency.trim() ? { frequency: form.frequency.trim() } : {}),
        ...(parseCount(form.durationDays) > 0 ? { durationDays: parseCount(form.durationDays) } : {}),
      });
      if (seq === checkSeq.current) {
        // Keep the engine's resolved key (not the classEffects lookup): the
        // catalog may still be in flight right now, so the lookup happens at
        // render time (checkedClassEffects below) and the box appears whenever
        // the catalog data is there. Unknown drug -> candidateKey null -> no box.
        setCheckResult({
          warnings: res?.warnings || [],
          known: res?.known,
          candidateKey: res?.resolved?.candidate ?? null,
        });
      }
    } catch (err) {
      showError(err);
    } finally {
      setChecking(false);
    }
  };

  const save = async () => {
    if (!form.drugName.trim()) { setFormError('نام دارو را بنویسید.'); return; }
    setFormError(null);
    setSaving(true);
    try {
      const res = await prescriptionsApi.create({
        patientId: Number(patientId),
        drugName: form.drugName.trim(),
        dose: form.dose.trim(),
        frequency: form.frequency.trim(),
        ...(parseCount(form.durationDays) > 0 ? { durationDays: parseCount(form.durationDays) } : {}),
        ...(form.note.trim() ? { note: form.note.trim() } : {}),
      });
      showToast('نسخه ثبت شد.', 'success');
      setForm(EMPTY_FORM);
      // The save echoes the warnings it recorded — keep them on screen so
      // clearing the form never hides what the engine just flagged.
      setCheckResult({ warnings: res?.warnings || [], known: true });
      reload();
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  const setStatus = async (row, status) => {
    try {
      await prescriptionsApi.setStatus(row.id, status);
      showToast(status === 'completed' ? 'نسخه اتمام یافت.' : 'نسخه لغو شد.', 'success');
      reload();
    } catch (err) {
      showError(err);
    }
  };

  // Class-level side-effect summary of the last checked candidate, derived at
  // render time from the shared catalog: the engine resolved the name to a
  // dataset key, the catalog maps that key to {common, serious}|null ({null}
  // for the classes the classEffects dataset honestly does not cover).
  const checkedDrug = checkResult?.candidateKey
    ? (drugsData?.drugs || []).find((d) => d.key === checkResult.candidateKey) || null
    : null;
  const checkedClassEffects = checkedDrug?.classEffects || null;
  // The same catalog entry's «کاربرد» (indication) — the info box's lead line.
  const checkedIndication = typeof checkedDrug?.indication === 'string' ? checkedDrug.indication : '';

  const prescriptions = data?.prescriptions || [];
  const activeRows = prescriptions.filter((r) => r.status === 'active');
  const historyRows = prescriptions.filter((r) => r.status !== 'active');
  // M17: a recorded course that has already run out (`courseEnded`, computed
  // by the backend from started_at + duration_days) is not «current» any more.
  // The row stays listed with its اتمام button — closing it is the
  // clinician's call — but it never reaches the printed sheet, exactly as the
  // backend leaves it out of the interaction engine's active set.
  const printRows = activeRows.filter((r) => !r.courseEnded);
  const allergies = data?.allergies || [];
  const conditions = data?.conditions || [];
  const activeWarnings = data?.activeWarnings || [];

  // «چاپ نسخه» — the formal sheet prints ONLY when a patient is chosen and
  // has at least one ACTIVE prescription; the button's title says why not.
  const selectedPatient = patientId ? patients.find((p) => p.id === Number(patientId)) : undefined;
  const canPrint = Boolean(selectedPatient) && printRows.length > 0;
  const printTitle = !patientId || !selectedPatient
    ? 'برای چاپ نسخه ابتدا یک بیمار را انتخاب کنید'
    : data === null
      ? 'نسخه‌ها در حال بارگذاری است'
      : activeRows.length === 0
        ? 'نسخهٔ جاری برای این بیمار ثبت نشده است'
        : 'چاپ نسخهٔ جاری این بیمار';

  const renderRows = (rows, withActions) =>
    rows.map((r) => {
      const st = RX_STATUS[r.status] || { label: r.status, tone: 'muted' };
      return (
        <tr key={r.id}>
          <td data-label="دارو"><strong>{r.drugName}</strong></td>
          <td data-label="دوز">{r.dose || '—'}</td>
          <td data-label="بسامد">{r.frequency || '—'}</td>
          <td data-label="مدت">{r.durationDays ? `${r.durationDays} روز` : '—'}</td>
          <td data-label="پزشک">{r.prescribedByName || '—'}</td>
          {/* startedAt is raw ISO; startedAtDisplay is the backend's Jalali
              string, which displayDate converts under the Gregorian pref. */}
          <td data-label="شروع">{displayDate(r.startedAtDisplay) || '—'}</td>
          <td data-label="وضعیت">
            <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
            {r.courseEnded && (
              <div className="dc-rx-course-ended" data-testid="dc-rx-course-ended">
                مدت مصرف تمام شده — در بررسی تداخل و نسخهٔ چاپی حساب نمی‌شود
              </div>
            )}
          </td>
          {withActions && (
            <td data-label="">
              {canEdit && (
                <div className="dc-rx-actions">
                  <button className="dc-btn dc-rx-action" onClick={() => setStatus(r, 'completed')} title="اتمام نسخه">
                    <Icon name="check_circle" /> اتمام
                  </button>
                  <button className="dc-btn dc-rx-action dc-rx-action--cancel" onClick={() => setStatus(r, 'cancelled')} title="لغو نسخه">
                    <Icon name="cancel" /> لغو
                  </button>
                </div>
              )}
            </td>
          )}
        </tr>
      );
    });

  return (
    <div className="dc-rx-screen">
      <PageHeader
        title="دارو و نسخه"
        subtitle="نسخه‌های دارویی بیمار و بررسی تداخل پیش از ثبت"
      />

      <div className="dc-filter-row">
        <FormField label="بیمار">
          <select
            className="dc-select"
            value={patientId}
            onChange={(e) => setPatientId(e.target.value)}
            aria-label="انتخاب بیمار"
          >
            <option value="">— انتخاب بیمار —</option>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>{p.name} — {p.code}</option>
            ))}
          </select>
        </FormField>
      </div>

      {/* «چاپ نسخه» — plain window.print() exactly like FinanceScreen. The
          printable sheet itself (PrescriptionPrint) is print-only
          (.dc-print-only) and the ONLY thing this screen sends to paper:
          PrescriptionPrint.css scopes every other section of .dc-rx-screen
          away inside @media print. Disabled with an explanatory title when
          there is no patient / no ACTIVE prescription to print. */}
      <div className="dc-rx-print-bar">
        <button
          type="button"
          className="dc-btn"
          onClick={() => window.print()}
          disabled={!canPrint}
          title={printTitle}
        >
          <Icon name="print" /> چاپ نسخه
        </button>
        <span className="dc-rx-caption">فقط داروهای جاری در نسخهٔ چاپی می‌آیند</span>
      </div>
      {canPrint && <PrescriptionPrint patient={selectedPatient} rows={printRows} />}

      {!patientId ? (
        <div className="dc-card dc-enc-empty">
          <Icon name="prescriptions" />
          <p>برای دیدن نسخه‌ها و ثبت داروی جدید، یک بیمار را انتخاب کنید.</p>
        </div>
      ) : (
        <>
          {(allergies.length > 0 || conditions.length > 0) && (
            <div className="dc-rx-banner">
              {allergies.length > 0 && (
                <div className="dc-rx-banner-row">
                  <span className="dc-rx-banner-label"><Icon name="warning" /> حساسیت‌های ثبت‌شده:</span>
                  <div className="dc-rx-chips">
                    {allergies.map((a) => <span key={a} className="dc-rx-chip dc-rx-chip--allergy">{a}</span>)}
                  </div>
                </div>
              )}
              {conditions.length > 0 && (
                <div className="dc-rx-banner-row">
                  <span className="dc-rx-banner-label"><Icon name="personal_injury" /> بیماری‌ها و وضعیت‌ها:</span>
                  <div className="dc-rx-chips">
                    {conditions.map((c) => <span key={c} className="dc-rx-chip dc-rx-chip--condition">{c}</span>)}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeWarnings.length > 0 && (
            <div className="dc-rx-standing">
              <div className="dc-rx-standing-title"><Icon name="notification_important" /> هشدارهای جاری</div>
              {activeWarnings.map((w, i) => <WarningCard key={i} w={w} />)}
            </div>
          )}

          <div className="dc-card dc-rx-active-card" style={{ padding: 8 }}>
            <div className="dc-table-scroll">
              <table className="dc-table dc-table--cards">
                <thead>
                  <tr>
                    <th>دارو</th>
                    <th>دوز</th>
                    <th>بسامد</th>
                    <th>مدت</th>
                    <th>پزشک</th>
                    <th>شروع</th>
                    <th>وضعیت</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {data === null ? (
                    <tr><td colSpan={8} className="dc-empty">در حال بارگذاری…</td></tr>
                  ) : activeRows.length === 0 ? (
                    <tr><td colSpan={8} className="dc-empty">هیچ نسخهٔ جاری برای این بیمار ثبت نشده است.</td></tr>
                  ) : (
                    renderRows(activeRows, true)
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {historyRows.length > 0 && (
            <div className="dc-card dc-rx-history" style={{ padding: 8 }}>
              <h3 className="dc-rx-history-title">سابقهٔ نسخه‌ها ({historyRows.length})</h3>
              <div className="dc-table-scroll">
                <table className="dc-table dc-table--cards">
                  <thead>
                    <tr>
                      <th>دارو</th>
                      <th>دوز</th>
                      <th>بسامد</th>
                      <th>مدت</th>
                      <th>پزشک</th>
                      <th>شروع</th>
                      <th>وضعیت</th>
                    </tr>
                  </thead>
                  <tbody>{renderRows(historyRows, false)}</tbody>
                </table>
              </div>
            </div>
          )}

          {canEdit && (
            <div className="dc-card dc-rx-form">
              <h3 className="dc-rx-form-title">ثبت نسخهٔ جدید</h3>
              <div className="dc-rx-form-grid">
                <FormField label="نام دارو" error={formError}>
                  <input
                    className="dc-input"
                    aria-label="نام دارو"
                    maxLength={120}
                    autoComplete="off"
                    value={form.drugName}
                    onChange={onDrugChange}
                    onKeyDown={onDrugKeyDown}
                    onBlur={() => setSuggestClosed(true)}
                    placeholder="نام دارو (فارسی یا انگلیسی)..."
                  />
                  {/* Blur closes the list, so a press on it must not blur the
                      input or the click would land on nothing. Rows stay out
                      of the tab order: Tab goes straight on to the dose. */}
                  {suggestOpen && (
                    <div
                      ref={suggestListRef}
                      className="dc-rx-suggest"
                      data-testid="dc-rx-suggest"
                      onMouseDown={(e) => e.preventDefault()}
                    >
                      {suggestions.map((d, i) => (
                        <button
                          key={d.key}
                          type="button"
                          tabIndex={-1}
                          className={`dc-rx-suggest__item${i === suggestIndex ? ' dc-rx-suggest__item--active' : ''}`}
                          onClick={() => pickSuggestion(d)}
                        >
                          <strong>{d.label}</strong>
                          {d.commonDose && <span className="dc-rx-suggest__dose">{d.commonDose}</span>}
                          {d.classLabel && <span className="dc-rx-suggest__class">{d.classLabel}</span>}
                          {/* The drug's «کاربرد» (indication) — full-width muted
                              line truncated with the full text in the tooltip,
                              same pattern as the effects line. */}
                          {d.indication && (
                            <span
                              className="dc-rx-suggest__indication"
                              title={`کاربرد: ${d.indication}`}
                            >
                              کاربرد: {d.indication}
                            </span>
                          )}
                          {/* Third line (full width via flex-basis): the class's
                              common side effects, muted + truncated — the full
                              text rides in the title tooltip. */}
                          {d.classEffects && (
                            <span
                              className="dc-rx-suggest__effects"
                              title={`عوارض شایع دسته: ${d.classEffects.common}`}
                            >
                              عوارض شایع دسته: {d.classEffects.common}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </FormField>
                <FormField label="دوز (اختیاری)">
                  <input
                    ref={doseInputRef}
                    className="dc-input"
                    aria-label="دوز"
                    value={form.dose}
                    onChange={(e) => setField('dose', e.target.value)}
                    placeholder="مثلاً: 500 میلی‌گرم"
                  />
                </FormField>
                <FormField label="بسامد مصرف (اختیاری)">
                  <input
                    className="dc-input"
                    aria-label="بسامد مصرف"
                    value={form.frequency}
                    onChange={(e) => setField('frequency', e.target.value)}
                    placeholder="مثلاً: هر 8 ساعت"
                  />
                </FormField>
                <FormField label="مدت (روز، اختیاری)">
                  <input
                    className="dc-input"
                    aria-label="مدت روز"
                    inputMode="numeric"
                    value={form.durationDays}
                    onChange={(e) => setField('durationDays', e.target.value)}
                    placeholder="مثلاً: 5"
                  />
                </FormField>
              </div>
              <FormField label="یادداشت (اختیاری)">
                <input
                  className="dc-input"
                  aria-label="یادداشت"
                  maxLength={500}
                  value={form.note}
                  onChange={(e) => setField('note', e.target.value)}
                  placeholder="مثلاً: بعد از غذا"
                />
              </FormField>
              <div className="dc-rx-form-buttons">
                <button className="dc-btn" onClick={runCheck} disabled={checking}>
                  <Icon name="science" /> بررسی تداخل
                </button>
                {/* Doctrine pin: warnings NEVER disable the save — only the
                    in-flight submit does. The decision is the physician's. */}
                <button className="dc-btn dc-btn--primary" onClick={save} disabled={saving}>
                  <Icon name="medication" /> ثبت نسخه
                </button>
                <span className="dc-rx-caption">هشدارها مانع ثبت نیستند؛ تصمیم با پزشک است</span>
              </div>

              {checkResult && (
                <div className="dc-rx-check-result">
                  {checkResult.known === false && (
                    <div className="dc-rx-unknown">
                      <Icon name="help" /> این دارو در فهرست شناخته‌شدهٔ موتور تداخل نیست؛ بررسی دستی لازم است.
                    </div>
                  )}
                  {/* Class-level side effects of the CHECKED candidate (from the
                      catalog entry its resolved key maps to): advisory info for
                      the prescriber, never a warning. Only when the catalog
                      covers the class. */}
                  {checkedClassEffects && (
                    <div className="dc-rx-class-effects" data-testid="dc-rx-class-effects">
                      <div className="dc-rx-class-effects-title">
                        <Icon name="info" /> عوارض دارو بر اساس دستهٔ دارویی
                      </div>
                      {/* Lead line: the checked candidate's own indication
                          («کاربرد») — what the drug is FOR, before its class's
                          adverse effects. */}
                      {checkedIndication && (
                        <p className="dc-rx-class-effects-indication">
                          <strong>کاربرد:</strong> {checkedIndication}
                        </p>
                      )}
                      <p className="dc-rx-class-effects-common">
                        <strong>شایع:</strong> {checkedClassEffects.common}
                      </p>
                      <p className="dc-rx-class-effects-serious">
                        <strong>نادر اما مهم:</strong> {checkedClassEffects.serious}
                      </p>
                    </div>
                  )}
                  {checkResult.warnings.length === 0
                    ? checkResult.known !== false && <p className="dc-rx-ok">تداخلی گزارش نشد.</p>
                    : checkResult.warnings.map((w, i) => <WarningCard key={i} w={w} />)}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
