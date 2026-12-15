import { useEffect, useState } from 'react';
import { inpatientApi } from '../../api/resources.js';
import { useResource } from '../../api/useResource.js';
import { patientResource } from '../../api/patientResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import FormField from '../common/FormField.jsx';
import DateField from '../common/DateField.jsx';
import Modal from '../common/Modal.jsx';
import { displayDate, isoToJalaliInput } from '../../utils/jalaliClient.js';
import './InpatientScreen.css';

// «بستری و تحویل شیفت» — v1, honest scope for a GP/dental clinic that
// occasionally holds a patient under observation. Two tabs: the ACTIVE board
// (cards with patient/ward/reason/doctor/admission date/handover count and
// the two actions — «تحویل‌گفت» opens the shift-handover panel, «ترخیص» the
// discharge modal) and the discharged history (with the discharge summary).
// The handover ledger is append-only and the lifecycle is one-way: once
// discharged, an episode only ever READS (its timeline stays open without the
// new-note form) — a fresh admission records the next episode. Reads are
// gated on the patients module at the route level; writes are clinician-gated
// here with can('patients', 'edit'), exactly as PrescriptionsScreen does.

const SHIFTS = [
  { value: 'morning', label: 'صبح' },
  { value: 'evening', label: 'عصر' },
  { value: 'night', label: 'شب' },
];

const SHIFT_BADGE = { morning: 'info', evening: 'warn', night: 'purple' };

// Common ward labels for a clinic that observes rather than hospitalizes —
// free text stays valid (a datalist, not a closed list).
const WARD_PRESETS = ['تحت نظر', 'اورژانس', 'بستری کوتاه', 'مراقبت ویژه'];

const EMPTY_ADMIT = { patientId: '', reason: '', ward: '', dateIso: '' };

function HandoverModal({ row, canAppend, onClose, onChanged }) {
  const { showError, showToast } = useToast();
  const [notes, setNotes] = useState(null);
  const [shift, setShift] = useState('morning');
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  const reload = () => {
    inpatientApi
      .handovers(row.id)
      .then(setNotes)
      .catch((err) => {
        showError(err);
        setNotes([]);
      });
  };

  useEffect(() => { reload(); }, [row.id]);

  const submit = async () => {
    if (!note.trim()) { setError('یادداشت تحویل شیفت را بنویسید.'); return; }
    setError(null);
    setSaving(true);
    try {
      await inpatientApi.addHandover(row.id, { shift, note: note.trim() });
      showToast('یادداشت تحویل شیفت ثبت شد.', 'success');
      setNote('');
      reload(); // the timeline grows inside the modal…
      onChanged(); // …and the board's handover count follows
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={`تحویل شیفت — ${row.patientName ?? ''}`} onClose={onClose} width={560}>
      <div className="dc-ip-handover-meta">
        <span className="dc-badge dc-badge--muted">{row.ward || 'بدون بخش'}</span>
        <span>پذیرش: {displayDate(row.admittedAtDisplay)}</span>
        <span>{row.handoverCount.toLocaleString('en-US')} یادداشت شیفت</span>
      </div>

      <div className="dc-ip-timeline">
        {notes === null ? (
          <p className="dc-empty">در حال بارگذاری…</p>
        ) : notes.length === 0 ? (
          <p className="dc-empty">هنوز یادداشدی ثبت نشده است.</p>
        ) : (
          notes.map((n) => (
            <div key={n.id} className="dc-ip-note">
              <div className="dc-ip-note-head">
                <span className={`dc-badge dc-badge--${SHIFT_BADGE[n.shift] || 'muted'}`}>{n.shiftDisplay}</span>
                <strong>{n.authorName || '—'}</strong>
                <span className="dc-ip-note-stamp">
                  {n.createdAt ? `${n.createdAt.date} ${n.createdAt.time || ''}`.trim() : '—'}
                </span>
              </div>
              <p className="dc-ip-note-body">{n.note}</p>
            </div>
          ))
        )}
      </div>

      {canAppend ? (
        <div className="dc-ip-note-form">
          <div className="dc-ip-note-form-row">
            <FormField label="شیفت">
              <select className="dc-select" aria-label="شیفت" value={shift} onChange={(e) => setShift(e.target.value)}>
                {SHIFTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </FormField>
          </div>
          <FormField label="یادداشت تحویل" error={error}>
            <textarea
              className="dc-input dc-ip-note-input"
              aria-label="یادداشت تحویل"
              maxLength={1000}
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="وضعیت فعلی بیمار، اقدامات این شیفت و توصیهٔ شیفت بعد…"
            />
          </FormField>
          <div className="dc-ip-note-form-buttons">
            <button type="button" className="dc-btn dc-btn--primary" onClick={submit} disabled={saving}>
              <Icon name="add_notes" /> ثبت یادداشت
            </button>
            <span className="dc-ip-caption">یادداشت‌ها فقط اضافه می‌شوند؛ ویرایش و حذف ندارند.</span>
          </div>
        </div>
      ) : (
        <p className="dc-ip-caption dc-ip-caption--closed">
          {row.status === 'discharged'
            ? 'این بستری ترخیص شده است؛ سابقهٔ شیفت‌ها فقط خواندنی است.'
            : 'ثبت یادداشت شیفت نیازمند دسترسی ویرایش پروندهٔ این بیمار است.'}
        </p>
      )}
    </Modal>
  );
}

function DischargeModal({ row, onClose, onChanged }) {
  const { showError, showToast } = useToast();
  const [summary, setSummary] = useState('');
  const [dateIso, setDateIso] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setSaving(true);
    try {
      await inpatientApi.discharge(row.id, {
        dischargeSummary: summary.trim(),
        // The wire is Jalali; an empty date lets the server stamp today.
        ...(dateIso ? { dischargedDate: isoToJalaliInput(dateIso) } : {}),
      });
      showToast('ترخیص ثبت شد.', 'success');
      onChanged();
      onClose();
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={`ترخیص — ${row.patientName ?? ''}`} onClose={onClose} width={520}
      footer={
        <>
          <button type="button" className="dc-btn" onClick={onClose}>انصراف</button>
          <button type="button" className="dc-btn dc-btn--danger" onClick={submit} disabled={saving}>
            <Icon name="logout" /> ثبت ترخیص
          </button>
        </>
      }
    >
      <div className="dc-ip-handover-meta">
        <span className="dc-badge dc-badge--muted">{row.ward || 'بدون بخش'}</span>
        <span>پذیرش: {displayDate(row.admittedAtDisplay)}</span>
        <span>{row.handoverCount.toLocaleString('en-US')} یادداشت شیفت</span>
      </div>
      <FormField label="خلاصهٔ ترخیص (وضعیت هنگام خروج و توصیه‌ها)">
        <textarea
          className="dc-input dc-ip-note-input"
          aria-label="خلاصهٔ ترخیص"
          maxLength={2000}
          rows={4}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          placeholder="وضعیت هنگام خروج، داروها و قرار بعدی…"
        />
      </FormField>
      <FormField label="تاریخ ترخیص (خالی = امروز)">
        <DateField value={dateIso} onChange={setDateIso} />
      </FormField>
      <p className="dc-ip-caption">ترخیص یک‌طرفه است؛ فعال‌سازی دوباره در نسخهٔ فعلی نیست — بستری جدید ثبت کنید.</p>
    </Modal>
  );
}

export default function InpatientScreen() {
  const { showError, showToast } = useToast();
  const { can } = useAuth();
  const canEdit = can('patients', 'edit');
  // RULES.md #6: the patient roster feeding the admit form's picker comes from
  // the shared query cache (same resource as the insurance/appointment
  // pickers); the board itself stays screen-local reload() data.
  const { data: patientsData, error: patientsError } = useResource(patientResource);
  const patients = patientsData || [];

  const [tab, setTab] = useState('active'); // 'active' | 'history'
  const [rows, setRows] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_ADMIT);
  const [formError, setFormError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [handoverId, setHandoverId] = useState(null);
  const [dischargeId, setDischargeId] = useState(null);
  // M16 — the printed daily round: active admissions + each one's LAST
  // handover note (fetched on demand, then window.print()).
  const [roundData, setRoundData] = useState(null);
  const [roundBusy, setRoundBusy] = useState(false);

  const printRound = async () => {
    if (roundBusy) return;
    const active = rows?.filter((r) => r.status === 'active') ?? [];
    if (active.length === 0) { showToast('بستری فعالی برای چاپ راند وجود ندارد.', 'error'); return; }
    setRoundBusy(true);
    try {
      const withNotes = await Promise.all(
        active.map(async (r) => {
          try {
            const notes = await inpatientApi.handovers(r.id);
            return { ...r, lastNote: Array.isArray(notes) ? notes[notes.length - 1] ?? null : null };
          } catch { return { ...r, lastNote: null }; }
        })
      );
      setRoundData(withNotes);
      setTimeout(() => window.print(), 60);
    } finally {
      setRoundBusy(false);
    }
  };

  useEffect(() => { if (patientsError) showError(patientsError); }, [patientsError]);

  const reload = () => {
    inpatientApi
      .list(tab === 'active' ? 'active' : 'discharged')
      .then(setRows)
      .catch((err) => {
        showError(err);
        setRows([]);
      });
  };

  useEffect(() => { setRows(null); reload(); }, [tab]);

  const admit = async () => {
    if (!form.patientId) { setFormError('بیمار را انتخاب کنید.'); return; }
    if (!form.reason.trim()) { setFormError('علت بستری را بنویسید.'); return; }
    setFormError(null);
    setSaving(true);
    try {
      await inpatientApi.admit({
        patientId: Number(form.patientId),
        reason: form.reason.trim(),
        ward: form.ward.trim(),
        // The wire is Jalali; an empty date lets the server stamp today.
        ...(form.dateIso ? { admittedDate: isoToJalaliInput(form.dateIso) } : {}),
      });
      showToast('بستری ثبت شد.', 'success');
      setForm(EMPTY_ADMIT);
      setShowForm(false);
      if (tab !== 'active') setTab('active'); // reload() runs on the tab change
      else reload();
    } catch (err) {
      showError(err);
    } finally {
      setSaving(false);
    }
  };

  const byId = (id) => (rows || []).find((r) => r.id === id);
  const handoverRow = handoverId != null ? byId(handoverId) : null;
  const dischargeRow = dischargeId != null ? byId(dischargeId) : null;

  const renderCard = (row) => (
    <div key={row.id} className="dc-card dc-ip-card">
      <div className="dc-ip-card-head">
        <div className="dc-ip-card-title">
          <Icon name="personal_injury" className="dc-ip-card-icon" />
          <strong>{row.patientName ?? `بیمار #${row.patientId}`}</strong>
          <span className="dc-ip-code">{row.patientCode ?? ''}</span>
        </div>
        <span className="dc-badge dc-badge--muted">{row.ward || 'بدون بخش'}</span>
      </div>

      <p className="dc-ip-reason">{row.reason}</p>

      <div className="dc-ip-meta">
        <span><Icon name="stethoscope" /> {row.admittingDoctorName || 'پزشک پذیرش ثبت نشده'}</span>
        <span><Icon name="event" /> پذیرش: {displayDate(row.admittedAtDisplay)}</span>
        <span><Icon name="add_notes" /> {row.handoverCount.toLocaleString('en-US')} یادداشت شیفت</span>
        {row.status === 'discharged' && (
          <span><Icon name="logout" /> ترخیص: {displayDate(row.dischargedAtDisplay) || '—'}</span>
        )}
      </div>

      {row.status === 'discharged' && row.dischargeSummary && (
        <p className="dc-ip-summary"><strong>خلاصهٔ ترخیص:</strong> {row.dischargeSummary}</p>
      )}

      <div className="dc-ip-actions">
        <button
          type="button"
          className="dc-btn dc-ip-action"
          onClick={() => setHandoverId(row.id)}
          title="یادداشت‌های تحویل شیفت"
        >
          <Icon name="add_notes" /> {row.status === 'active' ? 'تحویل‌گفت' : 'یادداشت‌های شیفت'}
        </button>
        {canEdit && row.status === 'active' && (
          <button
            type="button"
            className="dc-btn dc-ip-action dc-ip-action--discharge"
            onClick={() => setDischargeId(row.id)}
            title="ثبت ترخیص"
          >
            <Icon name="logout" /> ترخیص
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="dc-ip-screen">
      <PageHeader
        title="بستری و تحویل شیفت"
        subtitle="پذیرش تحت نظر، یادداشت‌های تحویل شیفت و ترخیص — برای مطبی که گاهی بیمار را نگه می‌دارد"
        actions={
          <>
            <button type="button" className="dc-btn" onClick={printRound} disabled={roundBusy}>
              <Icon name="print" /> {roundBusy ? 'در حال آماده‌سازی…' : 'راند چاپی امروز'}
            </button>
            {canEdit && (
              <button type="button" className="dc-btn dc-btn--primary" onClick={() => setShowForm((v) => !v)}>
                <Icon name="local_hotel" /> {showForm ? 'بستن فرم' : 'ثبت بستری جدید'}
              </button>
            )}
          </>
        }
      />

      {canEdit && showForm && (
        <div className="dc-card dc-ip-form">
          <h3 className="dc-ip-form-title">پذیرش بیمار</h3>
          <div className="dc-ip-form-grid">
            <FormField label="بیمار">
              <select
                className="dc-select"
                aria-label="انتخاب بیمار"
                value={form.patientId}
                onChange={(e) => setForm((s) => ({ ...s, patientId: e.target.value }))}
              >
                <option value="">— انتخاب بیمار —</option>
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} — {p.code}</option>
                ))}
              </select>
            </FormField>
            <FormField label="بخش (اختیاری)">
              <input
                className="dc-input"
                aria-label="بخش"
                maxLength={80}
                list="dc-ip-wards"
                value={form.ward}
                onChange={(e) => setForm((s) => ({ ...s, ward: e.target.value }))}
                placeholder="مثلاً: تحت نظر"
              />
              <datalist id="dc-ip-wards">
                {WARD_PRESETS.map((w) => <option key={w} value={w} />)}
              </datalist>
            </FormField>
          </div>
          <FormField label="علت بستری" error={formError}>
            <textarea
              className="dc-input dc-ip-note-input"
              aria-label="علت بستری"
              maxLength={500}
              rows={2}
              value={form.reason}
              onChange={(e) => setForm((s) => ({ ...s, reason: e.target.value }))}
              placeholder="چرا بیمار تحت نظر نگه داشته می‌شود…"
            />
          </FormField>
          <FormField label="تاریخ پذیرش (خالی = امروز)">
            <DateField value={form.dateIso} onChange={(iso) => setForm((s) => ({ ...s, dateIso: iso }))} />
          </FormField>
          <div className="dc-ip-form-buttons">
            <button type="button" className="dc-btn dc-btn--primary" onClick={admit} disabled={saving}>
              <Icon name="local_hotel" /> ثبت بستری
            </button>
          </div>
        </div>
      )}

      <div className="dc-ip-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'active'}
          className={`dc-ip-tab${tab === 'active' ? ' active' : ''}`}
          onClick={() => setTab('active')}
        >
          بستری‌های فعال
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'history'}
          className={`dc-ip-tab${tab === 'history' ? ' active' : ''}`}
          onClick={() => setTab('history')}
        >
          سوابق ترخیص
        </button>
      </div>

      {rows === null ? (
        <p className="dc-empty">در حال بارگذاری…</p>
      ) : rows.length === 0 ? (
        <div className="dc-card dc-ip-empty">
          <Icon name="local_hotel" />
          <p>{tab === 'active' ? 'هیچ بستری فعالی در دامنهٔ شما ثبت نشده است.' : 'سابقهٔ ترخیصی در دامنهٔ شما ثبت نشده است.'}</p>
        </div>
      ) : (
        <div className="dc-ip-board">{rows.map(renderCard)}</div>
      )}

      {handoverRow && (
        <HandoverModal
          row={handoverRow}
          canAppend={canEdit && handoverRow.status === 'active'}
          onClose={() => setHandoverId(null)}
          onChanged={reload}
        />
      )}
      {dischargeRow && (
        <DischargeModal row={dischargeRow} onClose={() => setDischargeId(null)} onChanged={reload} />
      )}

      {/* M16 — راند روزانهٔ چاپی: active admissions + the last handover note
          each, paper-only (InpatientScreen.css hides the on-screen chrome while
          this sheet exists). */}
      {roundData && (
        <div className="dc-ip-roundsheet" aria-hidden="true">
          <h2>راند روزانهٔ بستری — {displayDate(new Date())}</h2>
          <table className="dc-table">
            <thead>
              <tr>
                <th scope="col">بیمار</th>
                <th scope="col">بخش</th>
                <th scope="col">علت بستری</th>
                <th scope="col">پذیرش</th>
                <th scope="col">آخرین تحویل شیفت</th>
              </tr>
            </thead>
            <tbody>
              {roundData.map((r) => (
                <tr key={r.id}>
                  <td>{r.patientName ?? `بیمار #${r.patientId}`}</td>
                  <td>{r.ward || 'بدون بخش'}</td>
                  <td>{r.reason || '—'}</td>
                  <td>{r.admittedDateDisplay || '—'}</td>
                  <td>
                    {r.lastNote
                      ? `${r.lastNote.shiftDisplay ?? r.lastNote.shift ?? ''} — ${(r.lastNote.note ?? '').slice(0, 120)}`
                      : 'بدون یادداشت'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="dc-ip-roundfoot">امضأ پزشک: ....................</p>
        </div>
      )}
    </div>
  );
}
