import { useEffect, useRef, useState } from 'react';
import { portalStaffApi } from '../../api/resources.js';
import { useResource } from '../../api/useResource.js';
import { patientResource } from '../../api/patientResource.js';
import { doctorResource } from '../../api/staffResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import DateField from '../common/DateField.jsx';
import PortalInboxFilesTab from './PortalInboxFilesTab.jsx';
import './PortalInboxScreen.css';

// «پرتال بیمار» — the staff inbox. Four tabs (state only, no sub-routes):
//   * پیام‌ها — the conversation list and one thread; opening a thread marks
//     the patient's messages as read server-side (the badge clears on the
//     follow-up list refresh — keep-simple: a refresh button + refresh after
//     open/send, no polling);
//   * درخواست‌های نوبت — the request queue by status. Accept opens a small
//     inline form (date/time/doctor) and PATCHes; the server creates the REAL
//     appointment and messages the patient (409 = slot clash or already
//     handled). Decline records a reason (required) and messages the patient.
//   * علائم بیمار — the patient's own home measurements, display-only.
//   * فایل‌های بیمار (M13) — the patient-uploaded reference files, read-only
//     (own component file: PortalInboxFilesTab.jsx).
// Reads are guarded by the route; the two writes are gated here with
// can('patients', 'edit'), exactly like the other clinical surfaces.

const TABS = [
  { id: 'messages', label: 'پیام‌ها', icon: 'chat' },
  { id: 'requests', label: 'درخواست‌های نوبت', icon: 'event_available' },
  { id: 'vitals', label: 'علائم بیمار', icon: 'monitor_heart' },
  { id: 'files', label: 'فایل‌های بیمار', icon: 'attach_file' },
];

const REQ_FILTERS = [
  { value: 'pending', label: 'در انتظار' },
  { value: 'accepted', label: 'تأیید شده' },
  { value: 'declined', label: 'رد شده' },
];

const REQ_STATUS = {
  pending: { label: 'در انتظار', tone: 'warn' },
  accepted: { label: 'تأیید شد', tone: 'success' },
  declined: { label: 'رد شد', tone: 'danger' },
};

// createdAt/handledAt/lastAt are the backend utcStamp shape {at, date, time}.
function stampText(stamp) {
  if (!stamp?.date) return '—';
  return `${stamp.date}${stamp.time ? ` ${stamp.time}` : ''}`.trim();
}

/* --- پیام‌ها ------------------------------------------------------------------ */

function MessagesTab() {
  const { showError } = useToast();
  const [conversations, setConversations] = useState(null);
  const [convError, setConvError] = useState(null);
  const [selected, setSelected] = useState(null); // { patientId, patientName }
  const [thread, setThread] = useState(null);
  const [threadError, setThreadError] = useState(null);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef(null);

  const loadConversations = () => {
    setConvError(null);
    portalStaffApi
      .conversations()
      .then((rows) => setConversations(Array.isArray(rows) ? rows : []))
      .catch((err) => setConvError(err));
  };

  useEffect(() => {
    loadConversations();
  }, []);

  const openConversation = async (conv) => {
    setSelected({ patientId: conv.patientId, patientName: conv.patientName });
    setThread(null);
    setThreadError(null);
    try {
      // GET marks the patient's messages as read server-side; refreshing the
      // list afterwards clears the unread badge.
      const rows = await portalStaffApi.conversations(conv.patientId);
      setThread(Array.isArray(rows) ? rows : []);
      loadConversations();
    } catch (err) {
      setThreadError(err);
    }
  };

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [thread]);

  const send = async () => {
    const text = body.trim();
    if (!text || busy || !selected) return;
    setBusy(true);
    try {
      const sent = await portalStaffApi.reply(selected.patientId, text);
      if (sent && typeof sent === 'object') setThread((prev) => [...(prev ?? []), sent]);
      setBody('');
      loadConversations();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      send();
    }
  };

  return (
    <div className="dc-pinbox-msg-layout">
      <section className="dc-card dc-pinbox-conv-card" aria-label="فهرست گفتگوها">
        <div className="dc-pinbox-conv-title">
          <strong>گفتگوها</strong>
          <button type="button" className="dc-btn dc-btn-icon dc-btn-icon--sm" onClick={loadConversations} aria-label="به‌روزرسانی فهرست" title="به‌روزرسانی">
            <Icon name="refresh" />
          </button>
        </div>
        {convError && conversations === null ? (
          <p className="dc-pinbox-empty">
            <Icon name="cloud_off" /> فهرست گفتگوها دریافت نشد.
            <button type="button" className="dc-btn" onClick={loadConversations}>تلاش دوباره</button>
          </p>
        ) : conversations === null ? (
          <p className="dc-pinbox-empty">در حال بارگذاری…</p>
        ) : conversations.length === 0 ? (
          <p className="dc-pinbox-empty"><Icon name="forum" /> هنوز بیماری پیامی نفرستاده است.</p>
        ) : (
          <ul className="dc-pinbox-conv-list">
            {conversations.map((c) => (
              <li key={c.patientId}>
                <button
                  type="button"
                  className={`dc-pinbox-conv${selected?.patientId === c.patientId ? ' active' : ''}`}
                  onClick={() => openConversation(c)}
                >
                  <span className="dc-pinbox-conv-head">
                    <strong>{c.patientName ?? `بیمار #${c.patientId}`}</strong>
                    {(c.unreadCount ?? 0) > 0 && <span className="dc-pinbox-unread">{c.unreadCount}</span>}
                  </span>
                  <span className="dc-pinbox-conv-body">{c.lastMessageBody || '—'}</span>
                  <span className="dc-pinbox-conv-foot">
                    <span>{stampText(c.lastAt)}</span>
                    {c.patientCode ? <span>کد {c.patientCode}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="dc-card dc-pinbox-thread-card" aria-label="گفتگوی منتخب">
        {!selected ? (
          <p className="dc-pinbox-empty"><Icon name="mark_chat_unread" /> یک گفتگو را از فهرست باز کنید.</p>
        ) : threadError && thread === null ? (
          <p className="dc-pinbox-empty">
            <Icon name="cloud_off" /> پیام‌ها دریافت نشد.
            <button type="button" className="dc-btn" onClick={() => openConversation(selected)}>تلاش دوباره</button>
          </p>
        ) : (
          <>
            <div className="dc-pinbox-thread-head">
              <h3>{selected.patientName ?? `بیمار #${selected.patientId}`}</h3>
              <button
                type="button"
                className="dc-btn dc-btn-icon dc-btn-icon--sm"
                onClick={() => openConversation(selected)}
                aria-label="به‌روزرسانی گفتگو"
                title="به‌روزرسانی"
              >
                <Icon name="refresh" />
              </button>
            </div>
            <div className="dc-pinbox-thread" ref={listRef}>
              {thread === null ? (
                <p className="dc-pinbox-empty">در حال بارگذاری…</p>
              ) : thread.length === 0 ? (
                <p className="dc-pinbox-empty">این گفتگو خالی است؛ اولین پاسخ را بنویسید.</p>
              ) : (
                thread.map((m) => (
                  <div key={m?.id} className={m?.sender === 'staff' ? 'dc-pinbox-msg dc-pinbox-msg--me' : 'dc-pinbox-msg'}>
                    <p>{m?.body ?? ''}</p>
                    <span className="dc-pinbox-msg-meta">
                      {stampText(m?.createdAt)}
                      {m?.sender === 'patient' && <Icon name={m.readByStaff ? 'done_all' : 'done'} />}
                    </span>
                  </div>
                ))
              )}
            </div>
            <div className="dc-pinbox-compose">
              <textarea
                className="dc-textarea"
                aria-label="متن پاسخ"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                onKeyDown={onKeyDown}
                maxLength={2000}
                rows={3}
                placeholder="پاسخ به بیمار…"
              />
              <div className="dc-pinbox-compose-row">
                <span className="dc-pinbox-vitals-note">پاسخ شما در پرتال بیمار نمایش داده می‌شود.</span>
                <button type="button" className="dc-btn dc-btn--primary" onClick={send} disabled={busy || !body.trim()}>
                  <Icon name="send" /> {busy ? 'در حال ارسال…' : 'ارسال پاسخ'}
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

/* --- درخواست‌های نوبت ------------------------------------------------------------ */

function AcceptForm({ req, onDone, onCancel }) {
  const { showError, showToast } = useToast();
  // RULES.md #6: the doctor roster comes from the shared query cache (the
  // same resource the appointment/payment pickers read).
  const { data: doctorsData } = useResource(doctorResource);
  const doctors = doctorsData || [];
  const [date, setDate] = useState(req?.preferredDate || '');
  const [time, setTime] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [doctorText, setDoctorText] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    if (!date) { setError('تاریخ نوبت را انتخاب کنید.'); return; }
    if (!time) { setError('ساعت نوبت را وارد کنید.'); return; }
    setBusy(true);
    setError(null);
    try {
      await portalStaffApi.patchRequest(req.id, {
        action: 'accept',
        date,
        time,
        ...(doctorId ? { doctorId: Number(doctorId) } : {}),
        ...(doctors.length === 0 && doctorText.trim() ? { doctor: doctorText.trim() } : {}),
      });
      showToast('نوبت ثبت شد و برای بیمار پیام رفت.', 'success');
      onDone();
    } catch (err) {
      // 409 = slot clash («این ساعت برای این پزشک قبلاً رزرو شده است.») or
      // another colleague already handled the request — both stay visible on
      // the form so the staff member picks again.
      setError(err?.message || 'ثبت نوبت انجام نشد.');
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dc-pinbox-inline-form">
      <h4><Icon name="event_add" /> ثبت نوبت</h4>
      <div className="dc-pinbox-accept-grid">
        <div className="dc-field">
          <label>تاریخ نوبت</label>
          <DateField value={date} onChange={setDate} />
        </div>
        <div className="dc-field">
          <label>ساعت نوبت</label>
          <input
            type="time"
            className="dc-input dc-input--time"
            dir="ltr"
            aria-label="ساعت نوبت"
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </div>
        <div className="dc-field">
          <label>پزشک</label>
          {doctors.length > 0 ? (
            <select className="dc-select" aria-label="پزشک" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
              <option value="">— انتخاب پزشک —</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>{d.name}{d.role ? ` (${d.role})` : ''}</option>
              ))}
            </select>
          ) : (
            <input
              className="dc-input"
              aria-label="نام پزشک"
              value={doctorText}
              onChange={(e) => setDoctorText(e.target.value)}
              placeholder="دکتر احمدی"
            />
          )}
        </div>
      </div>
      {error && <div className="dc-pinbox-error" role="alert">{error}</div>}
      <div className="dc-pinbox-inline-actions">
        <button type="button" className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>
          <Icon name="check" /> {busy ? 'در حال ثبت…' : 'ثبت نوبت'}
        </button>
        <button type="button" className="dc-btn" onClick={onCancel}>انصراف</button>
      </div>
    </div>
  );
}

function DeclineForm({ req, onDone, onCancel }) {
  const { showError, showToast } = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    if (reason.trim().length < 2) { setError('دلیل رد درخواست را بنویسید.'); return; }
    setBusy(true);
    setError(null);
    try {
      await portalStaffApi.patchRequest(req.id, { action: 'decline', reason: reason.trim() });
      showToast('درخواست رد شد و برای بیمار پیام رفت.', 'success');
      onDone();
    } catch (err) {
      setError(err?.message || 'ثبت رد انجام نشد.');
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dc-pinbox-inline-form">
      <h4><Icon name="event_busy" /> رد درخواست</h4>
      <div className="dc-field">
        <label>دلیل رد (برای بیمار پیام می‌شود)</label>
        <textarea
          className="dc-textarea"
          aria-label="دلیل رد درخواست"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={300}
          rows={2}
          placeholder="مثلاً: آن هفته مطب تعطیل است."
        />
      </div>
      {error && <div className="dc-pinbox-error" role="alert">{error}</div>}
      <div className="dc-pinbox-inline-actions">
        <button type="button" className="dc-btn dc-btn--danger" onClick={submit} disabled={busy}>
          <Icon name="event_busy" /> {busy ? 'در حال ثبت…' : 'ثبت رد'}
        </button>
        <button type="button" className="dc-btn" onClick={onCancel}>انصراف</button>
      </div>
    </div>
  );
}

function RequestsTab() {
  const { can } = useAuth();
  const canEdit = can('patients', 'edit');
  const [status, setStatus] = useState('pending');
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [openForm, setOpenForm] = useState(null); // `${id}:accept` | `${id}:decline`

  const reload = () => {
    setError(null);
    portalStaffApi
      .requests(status)
      .then((list) => setRows(Array.isArray(list) ? list : []))
      .catch((err) => setError(err));
  };

  useEffect(() => {
    setRows(null);
    setOpenForm(null);
    reload();
  }, [status]);

  return (
    <>
      <div className="dc-pinbox-filter" role="group" aria-label="وضعیت درخواست‌ها">
        {REQ_FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            className={`dc-filter-btn${status === f.value ? ' active' : ''}`}
            onClick={() => setStatus(f.value)}
          >
            {f.label}
          </button>
        ))}
        <button type="button" className="dc-btn dc-btn-icon dc-btn-icon--sm" onClick={reload} aria-label="به‌روزرسانی درخواست‌ها" title="به‌روزرسانی">
          <Icon name="refresh" />
        </button>
      </div>

      {error && rows === null ? (
        <div className="dc-card dc-pinbox-empty">
          <Icon name="cloud_off" /> فهرست درخواست‌ها دریافت نشد.
          <button type="button" className="dc-btn" onClick={reload}>تلاش دوباره</button>
        </div>
      ) : rows === null ? (
        <div className="dc-card dc-pinbox-empty">در حال بارگذاری…</div>
      ) : rows.length === 0 ? (
        <div className="dc-card dc-pinbox-empty">
          <Icon name="event_available" /> درخواستی با این وضعیت نیست.
        </div>
      ) : (
        <div className="dc-pinbox-reqs">
          {rows.map((r) => {
            const st = REQ_STATUS[r?.status] || REQ_STATUS.pending;
            return (
              <div key={r.id} className="dc-card dc-pinbox-req">
                <div className="dc-pinbox-req-head">
                  <span className="dc-pinbox-req-title">
                    <Icon name="person" />
                    <strong>{r.patientName ?? `بیمار #${r.patientId}`}</strong>
                    <span className="dc-pinbox-code">کد {r.patientCode ?? '—'}</span>
                  </span>
                  <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
                </div>
                <div className="dc-pinbox-req-meta">
                  <span><Icon name="calendar_month" /> {r.preferredDateDisplay ?? '—'}</span>
                  <span><Icon name="schedule" /> {r.preferredTime || '—'}</span>
                </div>
                {r.note ? (
                  <p className="dc-pinbox-req-note"><strong>یادداشت بیمار: </strong>{r.note}</p>
                ) : null}
                {r.status === 'accepted' && r.appointment && (
                  <span className="dc-pinbox-appt">
                    <Icon name="event_available" />
                    نوبت: {r.appointment.dateDisplay ?? '—'} ساعت {r.appointment.time ?? '—'}
                    {r.appointment.doctor ? ` — ${r.appointment.doctor}` : ''}
                  </span>
                )}
                {r.status === 'declined' && r.handledAt && (
                  <span className="dc-pinbox-req-meta"><span><Icon name="event_busy" /> پاسخ داده شد: {stampText(r.handledAt)}</span></span>
                )}
                {r.status === 'pending' && canEdit && (
                  <div className="dc-pinbox-req-actions">
                    <button type="button" className="dc-btn dc-btn--primary" onClick={() => setOpenForm(`${r.id}:accept`)}>
                      <Icon name="event_add" /> پذیرش و ثبت نوبت
                    </button>
                    <button type="button" className="dc-btn dc-btn--danger" onClick={() => setOpenForm(`${r.id}:decline`)}>
                      <Icon name="event_busy" /> رد درخواست
                    </button>
                  </div>
                )}
                {openForm === `${r.id}:accept` && (
                  <AcceptForm req={r} onDone={reload} onCancel={() => setOpenForm(null)} />
                )}
                {openForm === `${r.id}:decline` && (
                  <DeclineForm req={r} onDone={reload} onCancel={() => setOpenForm(null)} />
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

/* --- علائم بیمار ------------------------------------------------------------------ */

function VitalsTab() {
  // RULES.md #6: the patient roster comes from the shared query cache — the
  // same resource the appointment/inpatient pickers read.
  const { data: patientsData, error: patientsError } = useResource(patientResource);
  const patients = patientsData || [];
  const [patientId, setPatientId] = useState('');
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const { showError } = useToast();

  useEffect(() => {
    if (patientsError) showError(patientsError);
  }, [patientsError, showError]);

  useEffect(() => {
    if (!patientId) {
      setRows(null);
      setError(null);
      return undefined;
    }
    let alive = true;
    setRows(null);
    setError(null);
    portalStaffApi
      .vitals(Number(patientId))
      .then((list) => alive && setRows(Array.isArray(list) ? list : []))
      .catch((err) => alive && setError(err));
    return () => {
      alive = false;
    };
  }, [patientId, reloadKey]);

  return (
    <>
      <div className="dc-pinbox-vitals-head">
        <div className="dc-field">
          <label>بیمار</label>
          <select
            className="dc-select"
            aria-label="انتخاب بیمار"
            value={patientId}
            onChange={(e) => setPatientId(e.target.value)}
          >
            <option value="">— انتخاب بیمار —</option>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>{p.name} — {p.code}</option>
            ))}
          </select>
        </div>
        <p className="dc-pinbox-vitals-note">اعداد را خودِ بیمار ثبت کرده است؛ فقط خواندنی است.</p>
      </div>

      {!patientId ? (
        <div className="dc-card dc-pinbox-empty"><Icon name="monitor_heart" /> برای دیدن علائم، یک بیمار را انتخاب کنید.</div>
      ) : error && rows === null ? (
        <div className="dc-card dc-pinbox-empty">
          <Icon name="cloud_off" /> علائم دریافت نشد.
          <button type="button" className="dc-btn" onClick={() => setReloadKey((k) => k + 1)}>تلاش دوباره</button>
        </div>
      ) : rows === null ? (
        <div className="dc-card dc-pinbox-empty">در حال بارگذاری…</div>
      ) : rows.length === 0 ? (
        <div className="dc-card dc-pinbox-empty"><Icon name="monitor_heart" /> این بیمار هنوز اندازه‌گیری‌ای ثبت نکرده است.</div>
      ) : (
        <div className="dc-card" style={{ padding: '6px 10px' }}>
          <div className="dc-table-scroll">
            <table className="dc-table dc-table--dense">
              <thead>
                <tr>
                  <th>تاریخ</th>
                  <th>فشار خون</th>
                  <th>نبض</th>
                  <th>وزن (کیلوگرم)</th>
                  <th>قند (mg/dL)</th>
                  <th>یادداشت</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((v) => (
                  <tr key={v.id}>
                    <td>{v.measuredAtDisplay ?? '—'}</td>
                    <td>
                      {v.bpSys == null && v.bpDia == null ? (
                        '—'
                      ) : (
                        <span className="dc-pinbox-vitals-bp">{v.bpSys ?? '—'}/{v.bpDia ?? '—'}</span>
                      )}
                    </td>
                    <td>{v.hr ?? '—'}</td>
                    <td>{v.weight ?? '—'}</td>
                    <td>{v.glucose ?? '—'}</td>
                    <td className="dc-cell-clip" title={v.note || ''}>{v.note || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

/* --- the screen ------------------------------------------------------------------ */

export default function PortalInboxScreen() {
  const [tab, setTab] = useState('messages');

  return (
    <div className="dc-pinbox">
      <PageHeader title="پرتال بیمار" subtitle="پیام‌ها، درخواست‌های نوبت، علائم و فایل‌هایی که بیماران خودشان فرستاده‌اند" />
      <div className="dc-pinbox-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`dc-pinbox-tab${tab === t.id ? ' active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            <Icon name={t.icon} /> {t.label}
          </button>
        ))}
      </div>
      {tab === 'messages' && <MessagesTab />}
      {tab === 'requests' && <RequestsTab />}
      {tab === 'vitals' && <VitalsTab />}
      {tab === 'files' && <PortalInboxFilesTab />}
    </div>
  );
}
