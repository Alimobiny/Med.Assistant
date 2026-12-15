import { useCallback, useEffect, useRef, useState } from 'react';
import { medicalHistoryApi } from '../../../api/resources.js';
import { useToast } from '../../../context/ToastContext.jsx';
import Icon from '../../common/Icon.jsx';
import {
  CC_CATEGORIES, ASSOC_SYMPTOMS, ONSET_OPTIONS, COURSE_OPTIONS, PM_GROUPS,
  TRI_STATE, MED_KINDS, ADHERENCE, ALLERGY_STATUSES, ALLERGY_CATEGORIES,
  ALLERGY_REACTIONS, SEVERITIES, FAM_CONDITIONS, RELATIONS, SMOKING,
  YES_NO_PREF, ACTIVITY, DIET, SLEEP, ROS_SYSTEMS, ROS_STATUS, VACCINATION,
  PREGNANCY_STATUS, HISTORY_SOURCE, HISTORY_RELIABILITY,
  DURATION_UNITS, CC_TIMING, PM_DETAIL_STATUS, MENOPAUSE_STATUS,
  RED_FLAG_CATEGORIES, RED_FLAG_PRESENT, PM_ALL_ITEMS,
  emptyHistory, labelFor, usesV2Fields, toV1Payload,
} from '../../../utils/medicalHistoryOptions.js';
import '../MedicalHistoryTab.css';

// «شرح حال پزشکی» — the structured, checkbox-first baseline history form.
// One document per patient, saved via PUT /api/patients/:id/medical-history
// and rehydrated on open. Every answer starts UNSET; «هیچ‌کدام» is mutually
// exclusive with any selection; ROS groups default to «ثبت نشده» so an
// unanswered system is never faked as negative. The women's-health block
// appears only for female patients (§9 — context-dependent, never required).
// This form documents what the patient reports — it never produces a
// diagnosis or treatment advice.

// --- small building blocks ----------------------------------------------
function Choice({ options, value, onChange, disabled, name }) {
  return (
    <div className="dc-mh-choices" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          disabled={disabled}
          className={`dc-mh-choice${value === o.key ? ' on' : ''}`}
          onClick={() => onChange(value === o.key ? '' : o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function CheckList({ options, value, onChange, disabled, exclusive, onExclusive, exclusiveLabel }) {
  const toggle = (key) => {
    if (value.includes(key)) onChange(value.filter((k) => k !== key));
    else {
      if (exclusive) onExclusive(false); // selecting an item drops «هیچ‌کدام»
      onChange([...value, key]);
    }
  };
  return (
    <div className="dc-mh-checks">
      {options.map((o) => (
        <label key={o.key} className={`dc-mh-check${value.includes(o.key) ? ' on' : ''}`}>
          <input type="checkbox" disabled={disabled} checked={value.includes(o.key)} onChange={() => toggle(o.key)} />
          {o.label}
        </label>
      ))}
      {exclusiveLabel && (
        <label className={`dc-mh-check dc-mh-check--none${exclusive ? ' on' : ''}`}>
          <input
            type="checkbox"
            disabled={disabled}
            checked={!!exclusive}
            onChange={(e) => {
              onExclusive(e.target.checked);
              if (e.target.checked) onChange([]);
            }}
          />
          {exclusiveLabel}
        </label>
      )}
    </div>
  );
}

function Field({ label, children, hint }) {
  return (
    <div className="dc-mh-field">
      <label>{label}</label>
      {children}
      {hint && <small className="dc-mh-hint">{hint}</small>}
    </div>
  );
}

function Section({ icon, title, badge, children, defaultOpen, sensitive }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const muted = badge === 'ثبت نشده';
  return (
    <div className={`dc-mh-section${sensitive ? ' dc-mh-section--sensitive' : ''}`}>
      <button type="button" className="dc-mh-section-head" onClick={() => setOpen((o) => !o)}>
        <Icon name={icon} />
        <strong>{title}</strong>
        {badge ? <span className={`dc-badge dc-badge--${muted ? 'muted' : 'info'}`}>{badge}</span> : null}
        {sensitive ? <span className="dc-badge dc-badge--muted">حساس</span> : null}
        <Icon name={open ? 'expand_less' : 'expand_more'} className="dc-mh-caret" />
      </button>
      {open && <div className="dc-mh-section-body">{children}</div>}
    </div>
  );
}

function EntryRows({ rows, onChange, disabled, blank, fields, addLabel }) {
  return (
    <div className="dc-mh-entries">
      {rows.map((row, i) => (
        <div key={i} className="dc-mh-entry">
          {fields.map((f) => (
            <input
              key={f.key}
              className="dc-input"
              disabled={disabled}
              placeholder={f.placeholder}
              value={row[f.key] || ''}
              onChange={(e) => onChange(rows.map((r, j) => (j === i ? { ...r, [f.key]: e.target.value } : r)))}
            />
          ))}
          {!disabled && (
            <button type="button" className="dc-btn-icon" title="حذف ردیف" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              <Icon name="close" />
            </button>
          )}
        </div>
      ))}
      {!disabled && (
        <button type="button" className="dc-btn" onClick={() => onChange([...rows, blank()])}>
          <Icon name="add" /> {addLabel}
        </button>
      )}
    </div>
  );
}

// ادغام سندِ ذخیره‌شده (شاید v1 — بدون کلیدهای v2) با سند خالی کامل: هر
// ورودی controlled می‌ماند و کلیدهای موجود سند همیشه بر پیش‌فرض مقدم‌اند.
function hydrate(loaded) {
  const base = emptyHistory();
  const out = { ...base, ...loaded };
  for (const key of Object.keys(base)) {
    if (base[key] && typeof base[key] === 'object' && !Array.isArray(base[key]) && key !== 'ros') {
      out[key] = { ...base[key], ...(loaded[key] || {}) };
    }
  }
  out.ros = { ...base.ros, ...(loaded.ros || {}) };
  return out;
}

// --- the tab --------------------------------------------------------------
export default function MedicalHistoryTab({ patient, canEdit }) {
  const patientId = patient?.id;
  const female = patient?.sex === 'زن';
  const { showError, showToast } = useToast();
  const [doc, setDoc] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);

  // Stale-guard: a slow response for the previous patient must not land on
  // the one now on screen (same pattern as the other patient tabs).
  const liveId = useRef(patientId);
  liveId.current = patientId;

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    medicalHistoryApi
      .get(patientId)
      .then((res) => {
        if (String(patientId) !== String(liveId.current)) return;
        setDoc(res.data ? hydrate(res.data) : emptyHistory());
        setUpdatedAt(res.updatedAt || null);
      })
      .catch((err) => {
        // P1-3: a failed load must surface as an error state with a retry —
        // never as the eternal «در حال بارگذاری…» (doc stays null there).
        if (String(patientId) !== String(liveId.current)) return;
        setLoadError(err);
        showError(err);
      })
      .finally(() => setLoading(false));
  }, [patientId, showError]);

  useEffect(() => { load(); }, [load]);

  const set = (section, patch) => setDoc((d) => ({ ...d, [section]: { ...d[section], ...patch } }));
  const setRos = (sys, patch) => setDoc((d) => ({ ...d, ros: { ...d.ros, [sys]: { ...d.ros[sys], ...patch } } }));

  const save = async () => {
    setSaving(true);
    try {
      // نسخهٔ v2 فقط وقتی فرستاده می‌شود که واقعاً فیلد افزوده‌ای پر شده باشد؛
      // سند دست‌نخورده همان v1 تمیز ذخیره می‌شود (بدون ارتقای اجباری).
      const payload = usesV2Fields(doc) ? doc : toV1Payload(doc);
      const res = await medicalHistoryApi.save(patientId, payload);
      setUpdatedAt(res.updatedAt || null);
      showToast('شرح حال پزشکی ذخیره شد.', 'success');
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  if (loadError && !doc) {
    return (
      <div className="dc-empty">
        <p>بارگذاری شرح حال پزشکی ناموفق بود ({loadError.message || 'خطای ارتباط'}). پیش از ثبت، وضعیت واقعی پرونده را با «تلاش دوباره» بررسی کنید.</p>
        <button type="button" className="dc-btn" onClick={load}>تلاش دوباره</button>
      </div>
    );
  }
  if (loading || !doc) return <p className="dc-empty">در حال بارگذاری…</p>;

  // Live summary of what has been selected so far (review before save).
  const pmCount = doc.pastMedical.items.length + (doc.pastMedical.noneKnown ? 1 : 0);
  const medCount = doc.medications.entries.length;
  const algCount = doc.allergies.entries.length;
  const famCount = doc.family.entries.length;
  const rosAnswered = ROS_SYSTEMS.filter((s) => doc.ros[s.key]?.status).length;
  const rosPositive = ROS_SYSTEMS.filter((s) => doc.ros[s.key]?.status === 'positive').length;
  const anyAnswer = pmCount || medCount || algCount || famCount || rosAnswered || doc.chiefComplaint.category;

  // Section completion status (§Phase C): «n پاسخ» when the section holds any
  // recorded value, «ثبت نشده» when untouched — never implying negative.
  const ccAnswered = !!(doc.chiefComplaint.category || doc.chiefComplaint.symptoms.length || doc.chiefComplaint.onset || doc.chiefComplaint.course);
  const answeredBadge = (n) => (n > 0 ? `${n} پاسخ` : 'ثبت نشده');
  const surgeryAnswered = !!(doc.surgical.surgeries || doc.surgical.entries.length || doc.surgical.hospitalizations || doc.surgical.vaccination);
  const medAnswered = !!(doc.medications.status || medCount || doc.medications.adherence);
  const algAnswered = !!doc.allergies.status;
  const socialAnswered = !!(doc.social.smoking || doc.social.alcohol || doc.social.activity || doc.social.diet || doc.social.sleep || doc.social.occupation);
  const metaAnswered = !!(doc.historyMeta.source || doc.historyMeta.reliability);

  return (
    <div className="dc-mh">
      <div className="dc-mh-toolbar">
        <div className="dc-mh-summary">
          <strong>خلاصهٔ انتخاب‌ها:</strong>
          {anyAnswer ? (
            <span className="dc-chip-list">
              {pmCount > 0 && <span className="dc-chip">{pmCount} مورد سابقهٔ بیماری</span>}
              {medCount > 0 && <span className="dc-chip">{medCount} دارو</span>}
              {algCount > 0 && <span className="dc-chip">{algCount} آلرژی</span>}
              {famCount > 0 && <span className="dc-chip">{famCount} سابقهٔ خانوادگی</span>}
              {rosPositive > 0 && <span className="dc-chip">ROS: {rosPositive} سیستم مثبت</span>}
              {doc.chiefComplaint.category && <span className="dc-chip">شکایت: {labelFor(CC_CATEGORIES, doc.chiefComplaint.category)}</span>}
            </span>
          ) : (
            <span className="dc-mh-hint">هنوز موردی ثبت نشده — هیچ پاسخی از پیش انتخاب نشده است.</span>
          )}
        </div>
        {updatedAt?.date && <span className="dc-mh-updated">آخرین ثبت: {updatedAt.date}{updatedAt.time ? ` - ${updatedAt.time}` : ''}</span>}
        {canEdit && (
          <button className="dc-btn dc-btn--primary" onClick={save} disabled={saving}>
            <Icon name="save" /> {saving ? 'در حال ذخیره…' : 'ذخیرهٔ شرح حال'}
          </button>
        )}
      </div>

      <Section icon="hearing" title="شکایت اصلی و مشکل فعلی" badge={answeredBadge(ccAnswered ? 1 : 0)} defaultOpen>
        <Field label="شکایت اصلی">
          <CheckList options={CC_CATEGORIES} value={doc.chiefComplaint.category ? [doc.chiefComplaint.category] : []}
            disabled={!canEdit}
            onChange={(v) => set('chiefComplaint', { category: v[v.length - 1] || '' })} />
        </Field>
        {doc.chiefComplaint.category === 'other' && (
          <Field label="شرح «سایر»">
            <input className="dc-input" disabled={!canEdit} value={doc.chiefComplaint.otherDetail}
              onChange={(e) => set('chiefComplaint', { otherDetail: e.target.value })} />
          </Field>
        )}
        <div className="dc-mh-grid">
          <Field label="شروع">
            <Choice name="شروع" options={ONSET_OPTIONS} value={doc.chiefComplaint.onset} disabled={!canEdit}
              onChange={(v) => set('chiefComplaint', { onset: v })} />
          </Field>
          <Field label="سیر">
            <Choice name="سیر" options={COURSE_OPTIONS} value={doc.chiefComplaint.course} disabled={!canEdit}
              onChange={(v) => set('chiefComplaint', { course: v })} />
          </Field>
          <Field label={`شدت (۰ تا ۱۰)${doc.chiefComplaint.severity != null ? `: ${doc.chiefComplaint.severity}` : ''}`}>
            <input type="range" min="0" max="10" step="1" disabled={!canEdit}
              value={doc.chiefComplaint.severity ?? 0}
              onChange={(e) => set('chiefComplaint', { severity: e.target.value === '0' && doc.chiefComplaint.severity == null ? null : Number(e.target.value) })} />
          </Field>
          <Field label="محل (در صورت کاربرد)">
            <input className="dc-input" disabled={!canEdit} value={doc.chiefComplaint.location}
              onChange={(e) => set('chiefComplaint', { location: e.target.value })} />
          </Field>
        </div>
        <Field label="علائم همراه">
          <CheckList options={ASSOC_SYMPTOMS} value={doc.chiefComplaint.symptoms} disabled={!canEdit}
            onChange={(v) => set('chiefComplaint', { symptoms: v })} />
        </Field>
        <div className="dc-mh-grid">
          <Field label="عوامل تشدیدکننده">
            <input className="dc-input" disabled={!canEdit} value={doc.chiefComplaint.aggravating}
              onChange={(e) => set('chiefComplaint', { aggravating: e.target.value })} />
          </Field>
          <Field label="عوامل تسکین‌دهنده">
            <input className="dc-input" disabled={!canEdit} value={doc.chiefComplaint.relieving}
              onChange={(e) => set('chiefComplaint', { relieving: e.target.value })} />
          </Field>
        </div>
        {/* فیلدهای v2 (2026-11-02) — ردیف فشرده: کیفیت، انتشار، مدت (مقدار+واحد)، زمان‌بندی */}
        <div className="dc-mh-grid">
          <Field label="کیفیت (سوزشی/فشارنده/…)">
            <input className="dc-input" disabled={!canEdit} value={doc.chiefComplaint.character}
              onChange={(e) => set('chiefComplaint', { character: e.target.value })} />
          </Field>
          <Field label="انتشار (در صورت کاربرد)">
            <input className="dc-input" disabled={!canEdit} value={doc.chiefComplaint.radiation}
              onChange={(e) => set('chiefComplaint', { radiation: e.target.value })} />
          </Field>
          <Field label="مدت">
            <div className="dc-mh-entry">
              <input type="number" min="0" className="dc-input" disabled={!canEdit}
                value={doc.chiefComplaint.durationValue ?? ''}
                onChange={(e) => set('chiefComplaint', { durationValue: e.target.value === '' ? null : Number(e.target.value) })} />
              <select className="dc-select" disabled={!canEdit} value={doc.chiefComplaint.durationUnit}
                onChange={(e) => set('chiefComplaint', { durationUnit: e.target.value })}>
                <option value="">— انتخاب واحد —</option>
                {DURATION_UNITS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            </div>
          </Field>
          <Field label="زمان‌بندی">
            <select className="dc-select" disabled={!canEdit} value={doc.chiefComplaint.timing}
              onChange={(e) => set('chiefComplaint', { timing: e.target.value })}>
              <option value="">— انتخاب زمان‌بندی —</option>
              {CC_TIMING.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </Field>
        </div>
      </Section>

      <Section icon="flag" title="پرچم‌های هشدار (چک‌لیست دستهٔ شکایت)" badge={answeredBadge(doc.redFlags.checked.length)}>
        <Field label="دستهٔ شکایت"
          hint="چک‌لیست هشدارِ دستهٔ شکایت، مکمل قضاوت پزشک است — نه جایگزین آن. پاسخ ندادن یعنی «پرسیده نشده»، نه «ندارد».">
          <select className="dc-select" disabled={!canEdit} value={doc.redFlags.category}
            onChange={(e) => set('redFlags', { category: e.target.value })}>
            <option value="">— انتخاب دسته —</option>
            {RED_FLAG_CATEGORIES.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
        </Field>
        <Field label="موارد هشدار (علامت + وضعیت)">
          <div className="dc-mh-entries">
            {doc.redFlags.checked.map((row, i) => (
              <div key={i} className="dc-mh-entry">
                <input className="dc-input" disabled={!canEdit} placeholder="علامت/مورد هشدار" value={row.flag}
                  onChange={(e) => set('redFlags', { checked: doc.redFlags.checked.map((r, j) => (j === i ? { ...r, flag: e.target.value } : r)) })} />
                <select className="dc-select" disabled={!canEdit} value={row.present}
                  onChange={(e) => set('redFlags', { checked: doc.redFlags.checked.map((r, j) => (j === i ? { ...r, present: e.target.value } : r)) })}>
                  <option value="">— انتخاب وضعیت —</option>
                  {RED_FLAG_PRESENT.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </select>
                {!canEdit ? null : (
                  <button type="button" className="dc-btn-icon" title="حذف"
                    onClick={() => set('redFlags', { checked: doc.redFlags.checked.filter((_, j) => j !== i) })}>
                    <Icon name="close" />
                  </button>
                )}
              </div>
            ))}
            {canEdit && (
              <button type="button" className="dc-btn"
                onClick={() => set('redFlags', { checked: [...doc.redFlags.checked, { flag: '', present: '' }] })}>
                <Icon name="add" /> افزودن مورد هشدار
              </button>
            )}
          </div>
        </Field>
      </Section>

      <Section icon="medical_information" title="سابقهٔ بیماری‌های قبلی/مزمن" badge={answeredBadge(pmCount)}>
        {PM_GROUPS.map((g) => (
          <div key={g.title} className="dc-mh-group">
            <label className="dc-mh-group-title">{g.title}</label>
            <CheckList options={g.items} value={doc.pastMedical.items} disabled={!canEdit}
              onChange={(v) => set('pastMedical', { items: v, noneKnown: v.length > 0 ? false : doc.pastMedical.noneKnown })} />
          </div>
        ))}
        <Field label="وضعیت کلی این بخش">
          <div className="dc-mh-checks">
            <label className={`dc-mh-check dc-mh-check--none${doc.pastMedical.noneKnown ? ' on' : ''}`}>
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={doc.pastMedical.noneKnown}
                onChange={(e) => set('pastMedical', { noneKnown: e.target.checked, items: e.target.checked ? [] : doc.pastMedical.items })}
              />
              هیچ‌کدام شناخته‌شده نیست
            </label>
          </div>
        </Field>
        <Field label="نامشخص / هنوز پرسیده نشده">
          <Choice name="نامشخص سابقه" options={[{ key: 'unclear', label: 'نامشخص' }]} value={doc.pastMedical.unclear ? 'unclear' : ''} disabled={!canEdit}
            onChange={() => set('pastMedical', { unclear: !doc.pastMedical.unclear })} />
        </Field>
        <Field label="سابقهٔ مهم دیگر (شرح کوتاه)">
          <input className="dc-input" disabled={!canEdit} value={doc.pastMedical.otherDetail}
            onChange={(e) => set('pastMedical', { otherDetail: e.target.value })} />
        </Field>
        {/* v2 — جزئیات هر مورد: سال تشخیص، وضعیت کنونی، یادداشت کوتاه (اختیاری) */}
        <Field label="جزئیات موارد (سال تشخیص، وضعیت، یادداشت — اختیاری)">
          <div className="dc-mh-entries">
            {doc.pastMedical.itemDetails.map((row, i) => (
              <div key={i} className="dc-mh-entry">
                <select className="dc-select" disabled={!canEdit} value={row.item}
                  onChange={(e) => set('pastMedical', { itemDetails: doc.pastMedical.itemDetails.map((r, j) => (j === i ? { ...r, item: e.target.value } : r)) })}>
                  <option value="">— انتخاب بیماری —</option>
                  {PM_ALL_ITEMS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </select>
                <input className="dc-input" disabled={!canEdit} placeholder="سال تشخیص (۴ رقم)" value={row.yearDiagnosed}
                  onChange={(e) => set('pastMedical', { itemDetails: doc.pastMedical.itemDetails.map((r, j) => (j === i ? { ...r, yearDiagnosed: e.target.value } : r)) })} />
                <select className="dc-select" disabled={!canEdit} value={row.status}
                  onChange={(e) => set('pastMedical', { itemDetails: doc.pastMedical.itemDetails.map((r, j) => (j === i ? { ...r, status: e.target.value } : r)) })}>
                  <option value="">— انتخاب وضعیت —</option>
                  {PM_DETAIL_STATUS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </select>
                <input className="dc-input" disabled={!canEdit} placeholder="یادداشت کوتاه" value={row.note}
                  onChange={(e) => set('pastMedical', { itemDetails: doc.pastMedical.itemDetails.map((r, j) => (j === i ? { ...r, note: e.target.value } : r)) })} />
                {!canEdit ? null : (
                  <button type="button" className="dc-btn-icon" title="حذف ردیف"
                    onClick={() => set('pastMedical', { itemDetails: doc.pastMedical.itemDetails.filter((_, j) => j !== i) })}>
                    <Icon name="close" />
                  </button>
                )}
              </div>
            ))}
            {canEdit && (
              <button type="button" className="dc-btn"
                onClick={() => set('pastMedical', { itemDetails: [...doc.pastMedical.itemDetails, { item: '', yearDiagnosed: '', status: '', note: '' }] })}>
                <Icon name="add" /> افزودن جزئیات
              </button>
            )}
          </div>
        </Field>
      </Section>

      <Section icon="local_hospital" title="جراحی، بستری و رویدادهای مهم" badge={answeredBadge(surgeryAnswered ? 1 : 0)}>
        <Field label="سابقهٔ جراحی">
          <Choice name="جراحی" options={TRI_STATE} value={doc.surgical.surgeries} disabled={!canEdit}
            onChange={(v) => set('surgical', { surgeries: v })} />
        </Field>
        {doc.surgical.surgeries === 'yes' && (
          <Field label="جراحی‌ها (نوع/عضو + سال تقریبی)">
            <EntryRows rows={doc.surgical.entries} disabled={!canEdit} addLabel="افزودن جراحی"
              onChange={(rows) => set('surgical', { entries: rows })}
              blank={() => ({ type: '', year: '' })}
              fields={[{ key: 'type', placeholder: 'نوع/عضو' }, { key: 'year', placeholder: 'سال تقریبی' }]} />
          </Field>
        )}
        <div className="dc-mh-grid">
          <Field label="بستری قبلی">
            <Choice name="بستری" options={TRI_STATE} value={doc.surgical.hospitalizations} disabled={!canEdit}
              onChange={(v) => set('surgical', { hospitalizations: v })} />
          </Field>
          <Field label="آسیب مهم">
            <Choice name="آسیب" options={TRI_STATE} value={doc.surgical.trauma} disabled={!canEdit}
              onChange={(v) => set('surgical', { trauma: v })} />
          </Field>
          <Field label="انتقال خون">
            <Choice name="انتقال خون" options={TRI_STATE} value={doc.surgical.transfusion} disabled={!canEdit}
              onChange={(v) => set('surgical', { transfusion: v })} />
          </Field>
        </div>
        {doc.surgical.hospitalizations === 'yes' && (
          <Field label="علت/سال بستری (کوتاه)">
            <input className="dc-input" disabled={!canEdit} value={doc.surgical.hospNote}
              onChange={(e) => set('surgical', { hospNote: e.target.value })} />
          </Field>
        )}
        <Field label="واکسیناسیون (خلاصه)">
          <Choice name="واکسیناسیون" options={VACCINATION} value={doc.surgical.vaccination} disabled={!canEdit}
            onChange={(v) => set('surgical', { vaccination: v })} />
        </Field>
        {doc.surgical.vaccination === 'recorded' && (
          <Field label="یادداشت واکسیناسیون">
            <input className="dc-input" disabled={!canEdit} value={doc.surgical.vaccinationNote}
              onChange={(e) => set('surgical', { vaccinationNote: e.target.value })} />
          </Field>
        )}
      </Section>

      <Section icon="medication" title="داروها و مکمل‌ها" badge={answeredBadge(medCount || (medAnswered ? 1 : 0))}>
        <Field label="داروی فعلی مصرف می‌کند؟">
          <Choice name="وضعیت دارو" options={TRI_STATE} value={doc.medications.status} disabled={!canEdit}
            onChange={(v) => set('medications', { status: v })} />
        </Field>
        {doc.medications.status === 'yes' && (
          <Field label="فهرست داروها (نام، دوز، دفعات، نوع، علت مصرف، کد ATC)">
            <EntryRows rows={doc.medications.entries} disabled={!canEdit} addLabel="افزودن دارو"
              onChange={(rows) => set('medications', { entries: rows })}
              blank={() => ({ name: '', dose: '', frequency: '', kind: 'prescription', indication: '', atcCode: '' })}
              fields={[
                { key: 'name', placeholder: 'نام دارو' },
                { key: 'dose', placeholder: 'دوز' },
                { key: 'frequency', placeholder: 'دفعات' },
                { key: 'kind', placeholder: 'نوع' },
                { key: 'indication', placeholder: 'علت مصرف' },
                { key: 'atcCode', placeholder: 'کد ATC' },
              ]} />
            <small className="dc-mh-hint">نوع: تجویزی / بدون‌نسخه / مکمل / گیاهی — کد ATC اختیاری است (مثل A10BA02)</small>
          </Field>
        )}
        <Field label="پایبندی مصرف">
          <Choice name="پایبندی" options={ADHERENCE} value={doc.medications.adherence} disabled={!canEdit}
            onChange={(v) => set('medications', { adherence: v })} />
        </Field>
        <Field label="داروی قطع‌شده/عارضهٔ مهم (اختیاری، کوتاه)">
          <input className="dc-input" disabled={!canEdit} value={doc.medications.stoppedNote}
            onChange={(e) => set('medications', { stoppedNote: e.target.value })} />
        </Field>
      </Section>

      <Section icon="warning" title="حساسیت‌ها و عوارض دارویی" badge={answeredBadge(algCount || (algAnswered ? 1 : 0))}>
        <Field label="وضعیت آلرژی">
          <Choice name="وضعیت آلرژی" options={ALLERGY_STATUSES} value={doc.allergies.status} disabled={!canEdit}
            onChange={(v) => set('allergies', { status: v })} />
        </Field>
        {doc.allergies.status === 'has' && (
          <Field label="آلرژی‌ها (آلرژن، دسته، واکنش، شدت)">
            <div className="dc-mh-entries">
              {doc.allergies.entries.map((row, i) => (
                <div key={i} className="dc-mh-entry dc-mh-entry--alg">
                  <input className="dc-input" disabled={!canEdit} placeholder="آلرژن" value={row.allergen}
                    onChange={(e) => set('allergies', { entries: doc.allergies.entries.map((r, j) => (j === i ? { ...r, allergen: e.target.value } : r)) })} />
                  <select className="dc-select" disabled={!canEdit} value={row.category}
                    onChange={(e) => set('allergies', { entries: doc.allergies.entries.map((r, j) => (j === i ? { ...r, category: e.target.value } : r)) })}>
                    {ALLERGY_CATEGORIES.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select>
                  <select className="dc-select" disabled={!canEdit} value={row.reaction}
                    onChange={(e) => set('allergies', { entries: doc.allergies.entries.map((r, j) => (j === i ? { ...r, reaction: e.target.value } : r)) })}>
                    {ALLERGY_REACTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select>
                  <select className="dc-select" disabled={!canEdit} value={row.severity}
                    onChange={(e) => set('allergies', { entries: doc.allergies.entries.map((r, j) => (j === i ? { ...r, severity: e.target.value } : r)) })}>
                    <option value="">— انتخاب شدت —</option>
                    {SEVERITIES.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select>
                  {!canEdit ? null : (
                    <button type="button" className="dc-btn-icon" title="حذف"
                      onClick={() => set('allergies', { entries: doc.allergies.entries.filter((_, j) => j !== i) })}>
                      <Icon name="close" />
                    </button>
                  )}
                </div>
              ))}
              <button type="button" className="dc-btn" disabled={!canEdit}
                onClick={() => set('allergies', { entries: [...doc.allergies.entries, { allergen: '', category: 'drug', reaction: 'urticaria', severity: '', note: '' }] })}>
                <Icon name="add" /> افزودن آلرژی
              </button>
            </div>
          </Field>
        )}
      </Section>

      <Section icon="family_restroom" title="سابقهٔ خانوادگی" badge={answeredBadge(famCount)}>
        <div className="dc-mh-entries">
          {doc.family.entries.map((row, i) => (
            <div key={i} className="dc-mh-entry">
              <select className="dc-select" disabled={!canEdit} value={row.condition}
                onChange={(e) => set('family', { entries: doc.family.entries.map((r, j) => (j === i ? { ...r, condition: e.target.value } : r)) })}>
                <option value="">— انتخاب بیماری —</option>
                {FAM_CONDITIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
              <select className="dc-select" disabled={!canEdit} value={row.relation}
                onChange={(e) => set('family', { entries: doc.family.entries.map((r, j) => (j === i ? { ...r, relation: e.target.value } : r)) })}>
                {RELATIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
              <input className="dc-input" disabled={!canEdit} placeholder="سن تقریبی شروع" value={row.ageAtOnset}
                onChange={(e) => set('family', { entries: doc.family.entries.map((r, j) => (j === i ? { ...r, ageAtOnset: e.target.value } : r)) })} />
              {!canEdit ? null : (
                <button type="button" className="dc-btn-icon" title="حذف"
                  onClick={() => set('family', { entries: doc.family.entries.filter((_, j) => j !== i) })}>
                  <Icon name="close" />
                </button>
              )}
            </div>
          ))}
          {canEdit && (
            <button type="button" className="dc-btn"
              onClick={() => set('family', { entries: [...doc.family.entries, { condition: '', relation: 'parent', ageAtOnset: '' }], noneKnown: false })}>
              <Icon name="add" /> افزودن مورد
            </button>
          )}
        </div>
        <Field label="بدون سابقهٔ شناخته‌شده">
          <Choice name="بدون سابقه خانوادگی" options={[{ key: 'none', label: 'هیچ‌کدام شناخته‌شده نیست' }]}
            value={doc.family.noneKnown ? 'none' : ''} disabled={!canEdit}
            onChange={() => set('family', { noneKnown: !doc.family.noneKnown, entries: doc.family.noneKnown ? doc.family.entries : [] })} />
        </Field>
      </Section>

      <Section icon="nightlife" title="سابقهٔ اجتماعی و سبک زندگی" badge={answeredBadge(socialAnswered ? 1 : 0)}>
        <div className="dc-mh-grid">
          <Field label="دخانیات">
            <Choice name="دخانیات" options={SMOKING} value={doc.social.smoking} disabled={!canEdit}
              onChange={(v) => set('social', { smoking: v })} />
          </Field>
          <Field label="الکل">
            <Choice name="الکل" options={YES_NO_PREF} value={doc.social.alcohol} disabled={!canEdit}
              onChange={(v) => set('social', { alcohol: v })} />
          </Field>
          <Field label="مواد (حساس)" hint="فقط با مجوز مناسب ثبت می‌شود">
            <Choice name="مواد" options={YES_NO_PREF} value={doc.social.substances} disabled={!canEdit}
              onChange={(v) => set('social', { substances: v })} />
          </Field>
        </div>
        {(doc.social.smoking === 'former' || doc.social.smoking === 'current') && (
          <div className="dc-mh-grid">
            <Field label="نوع/میزان دخانیات (کوتاه)">
              <input className="dc-input" disabled={!canEdit} value={doc.social.smokingDetail}
                onChange={(e) => set('social', { smokingDetail: e.target.value })} />
            </Field>
            <Field label="سابقهٔ مصرف سیگار (پک-سال)">
              <input type="number" min="0" max="500" className="dc-input" disabled={!canEdit} value={doc.social.packYears}
                onChange={(e) => set('social', { packYears: e.target.value === '' ? '' : Number(e.target.value) })} />
            </Field>
          </div>
        )}
        <div className="dc-mh-grid">
          <Field label="فعالیت بدنی">
            <Choice name="فعالیت" options={ACTIVITY} value={doc.social.activity} disabled={!canEdit}
              onChange={(v) => set('social', { activity: v })} />
          </Field>
          <Field label="تغذیه">
            <Choice name="تغذیه" options={DIET} value={doc.social.diet} disabled={!canEdit}
              onChange={(v) => set('social', { diet: v })} />
          </Field>
          <Field label="خواب">
            <Choice name="خواب" options={SLEEP} value={doc.social.sleep} disabled={!canEdit}
              onChange={(v) => set('social', { sleep: v })} />
          </Field>
        </div>
        <Field label="شغل/مواجههٔ شغلی (در صورت ارتباط بالینی)">
          <input className="dc-input" disabled={!canEdit} value={doc.social.occupation}
            onChange={(e) => set('social', { occupation: e.target.value })} />
        </Field>
      </Section>

      <Section icon="checklist" title="مرور سیستم‌ها (ROS)" badge={rosAnswered ? `${rosAnswered}/${ROS_SYSTEMS.length} سیستم · ${rosPositive} مثبت` : answeredBadge(0)}>
        {ROS_SYSTEMS.map((sys) => {
          const g = doc.ros[sys.key] || { status: '', symptoms: [] };
          return (
            <div key={sys.key} className="dc-mh-ros">
              <div className="dc-mh-ros-head">
                <label className="dc-mh-group-title">{sys.title}</label>
                <div className="dc-mh-choices">
                  {ROS_STATUS.map((st) => (
                    <button key={st.key} type="button" disabled={!canEdit}
                      className={`dc-mh-choice dc-mh-choice--sm${g.status === st.key ? ' on' : ''}`}
                      onClick={() => setRos(sys.key, { status: g.status === st.key ? '' : st.key, symptoms: st.key === 'positive' ? g.symptoms : [] })}>
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>
              {g.status === 'positive' && (
                <CheckList options={sys.symptoms} value={g.symptoms} disabled={!canEdit}
                  onChange={(v) => setRos(sys.key, { symptoms: v })} />
              )}
            </div>
          );
        })}
      </Section>

      {female && (
        <Section icon="pregnant_woman" title="سلامت زنان (بارداری)" sensitive>
          <Field label="وضعیت بارداری" hint="این بخش فقط برای بیماران زن نمایش داده می‌شود و پاسخ به آن الزامی نیست.">
            <Choice name="وضعیت بارداری" options={PREGNANCY_STATUS} value={doc.womensHealth.pregnancyStatus} disabled={!canEdit}
              onChange={(v) => set('womensHealth', { pregnancyStatus: v })} />
          </Field>
          <Field label="تاریخ تقریبی آخرین قاعدگی (اختیاری)">
            <input className="dc-input" disabled={!canEdit} value={doc.womensHealth.lmpApprox}
              onChange={(e) => set('womensHealth', { lmpApprox: e.target.value })} placeholder="مثلاً: ۲ هفته پیش" />
          </Field>
          {/* v2 — وضعیت یائسگی و سابقهٔ obstetric (همه اختیاری، مثل خود بخش) */}
          <Field label="وضعیت یائسگی">
            <Choice name="وضعیت یائسگی" options={MENOPAUSE_STATUS} value={doc.womensHealth.menopauseStatus} disabled={!canEdit}
              onChange={(v) => set('womensHealth', { menopauseStatus: v })} />
          </Field>
          <div className="dc-mh-grid">
            <Field label="تعداد بارداری (Gravidity)">
              <input type="number" min="0" max="30" className="dc-input" disabled={!canEdit} value={doc.womensHealth.gravidity}
                onChange={(e) => set('womensHealth', { gravidity: e.target.value === '' ? '' : Number(e.target.value) })} />
            </Field>
            <Field label="تعداد زایمان (Parity)">
              <input type="number" min="0" max="30" className="dc-input" disabled={!canEdit} value={doc.womensHealth.parity}
                onChange={(e) => set('womensHealth', { parity: e.target.value === '' ? '' : Number(e.target.value) })} />
            </Field>
          </div>
          <Field label="یادداشت (اختیاری، کوتاه)">
            <textarea className="dc-textarea" rows={2} disabled={!canEdit} value={doc.womensHealth.note}
              onChange={(e) => set('womensHealth', { note: e.target.value })} />
          </Field>
        </Section>
      )}

      <Section icon="fact_check" title="منبع و اعتبار شرح حال" badge={answeredBadge(metaAnswered ? 1 : 0)}>
        <Field label="این شرح حال از چه کسی/منبعی گرفته شده؟">
          <Choice name="منبع شرح حال" options={HISTORY_SOURCE} value={doc.historyMeta.source} disabled={!canEdit}
            onChange={(v) => set('historyMeta', { source: v })} />
        </Field>
        <Field label="میزان اعتبار اطلاعات">
          <Choice name="اعتبار شرح حال" options={HISTORY_RELIABILITY} value={doc.historyMeta.reliability} disabled={!canEdit}
            onChange={(v) => set('historyMeta', { reliability: v })} />
        </Field>
      </Section>

      <Section icon="summarize" title="خلاصهٔ بالینی و یادداشت پزشک">
        <Field label="خلاصه (بازتاب انتخاب‌های بالا — بدون تشخیص/توصیهٔ خودکار)">
          <textarea className="dc-textarea" rows={4} disabled={!canEdit} value={doc.note}
            onChange={(e) => setDoc((d) => ({ ...d, note: e.target.value }))} />
        </Field>
      </Section>
    </div>
  );
}
