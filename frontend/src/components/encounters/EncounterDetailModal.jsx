import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { labFollowupApi } from '../../api/resources.js';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';
import ClinicalSummary from './ClinicalSummary.jsx';
import { ENCOUNTER_STATUS, LAB_REQUEST_STATUS, LAB_CATEGORY } from '../../utils/constants.js';

// Read-only view of one saved visit — the full record as returned by
// GET /api/encounters/:id, plus the clinical-summary digest of the patient's
// structured history and the orders/results attached to THIS visit.
function stampLabel(stamp) {
  if (!stamp?.at) return '—';
  return stamp.time ? `${stamp.date} - ${stamp.time}` : stamp.date;
}

function Section({ icon, title, children }) {
  return (
    <div className="dc-enc-sec">
      <div className="dc-enc-sec-head">
        <Icon name={icon} />
        <strong>{title}</strong>
      </div>
      <div className="dc-enc-sec-body">{children}</div>
    </div>
  );
}

export default function EncounterDetailModal({ encounter, canEdit, onClose, onEdit, onOrder, onRemind }) {
  const navigate = useNavigate();
  const [orders, setOrders] = useState(undefined); // undefined loading | {requests, results}
  const [ordersError, setOrdersError] = useState(null);

  // Orders and their results for THIS visit. Result bodies require edit-level
  // access server-side, so view-only roles see the request list only.
  useEffect(() => {
    let live = true;
    setOrders(undefined);
    setOrdersError(null);
    labFollowupApi
      .listRequests({ encounterId: encounter.id })
      .then((requests) => {
        if (!live) return;
        if (!canEdit) {
          setOrders({ requests, results: [] });
          return;
        }
        labFollowupApi
          .listResults({ encounterId: encounter.id })
          .then((results) => live && setOrders({ requests, results }))
          .catch((err) => live && setOrders({ requests, results: [], resultsDenied: err }));
      })
      .catch((err) => live && setOrdersError(err));
    return () => { live = false; };
  }, [encounter.id, canEdit]);

  const resultsByRequest = new Map();
  for (const r of orders?.results || []) {
    if (!resultsByRequest.has(r.requestId)) resultsByRequest.set(r.requestId, []);
    resultsByRequest.get(r.requestId).push(r);
  }

  const st = ENCOUNTER_STATUS[encounter.status] || { label: encounter.status, tone: 'muted' };
  return (
    <Modal
      title={`ویزیت «${encounter.patientName}»`}
      onClose={onClose}
      width={640}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>بستن</button>
          {canEdit && onOrder && (
            <button className="dc-btn" onClick={onOrder}>
              <Icon name="add_circle" /> درخواست آزمایش/اقدام
            </button>
          )}
          {canEdit && onRemind && (
            <button className="dc-btn" onClick={onRemind}>
              <Icon name="alarm" /> یادآوری پیگیری
            </button>
          )}
          {canEdit && (
            <button className="dc-btn dc-btn--primary" onClick={onEdit}>
              <Icon name="edit" /> ویرایش پیش‌نویس
            </button>
          )}
        </>
      }
    >
      <div className="dc-enc-detail-meta">
        <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
        <span className="dc-enc-detail-date">
          <Icon name="event" /> {encounter.dateDisplay}{encounter.time ? ` — ${encounter.time}` : ''}
        </span>
        {encounter.doctorName && (
          <span className="dc-enc-detail-doctor"><Icon name="person" /> {encounter.doctorName}</span>
        )}
        {encounter.appointmentId && (
          <span className="dc-badge dc-badge--muted">متصل به نوبت</span>
        )}
      </div>

      <Section icon="hearing" title="شکایت اصلی">
        <p>{encounter.chiefComplaint || '—'}</p>
      </Section>
      <Section icon="notes" title="شرح حال بیماری فعلی">
        <p>{encounter.clinicalNote || '—'}</p>
      </Section>
      <Section icon="personal_injury" title="یافته‌های معاینه">
        <p>{encounter.examFindings || '—'}</p>
      </Section>
      <Section icon="psychology" title="ارزیابی">
        <p>{encounter.assessment || '—'}</p>
      </Section>
      <Section icon="medical_services" title="برنامه/اقدام درمانی">
        <p>{encounter.plan || '—'}</p>
      </Section>
      <Section icon="event_repeat" title="پیگیری">
        <p>{encounter.followUp || '—'}</p>
      </Section>

      <div className="dc-enc-detail-stamps">
        <span>ایجاد: {stampLabel(encounter.createdAt)}</span>
        <span>آخرین به‌روزرسانی: {stampLabel(encounter.updatedAt)}</span>
      </div>

      {/* 036: the visit's OWN measurements ride along as neutral chips above
          the history digest — a past visit must show its own vitals, not just
          the patient's structured history (ClinicalSummary renders the chips
          whenever a vitals object is given). */}
      <ClinicalSummary patientId={encounter.patientId} vitals={encounter.vitals || null} />

      <Section icon="lab_profile" title="درخواست‌ها و نتایج این ویزیت">
        {ordersError ? (
          <p className="dc-empty">بارگذاری درخواست‌ها ناموفق بود ({ordersError.message || 'خطای ارتباط'}).</p>
        ) : orders === undefined ? (
          <p className="dc-empty">در حال بارگذاری…</p>
        ) : orders.requests.length === 0 ? (
          <p className="dc-empty">برای این ویزیت درخواستی ثبت نشده است.</p>
        ) : (
          <div className="dc-enc-orders">
            {orders.requests.map((r) => {
              const rst = LAB_REQUEST_STATUS[r.status] || { label: r.status, tone: 'muted' };
              const results = resultsByRequest.get(r.id) || [];
              return (
                <div key={r.id} className="dc-enc-order">
                  <div className="dc-enc-order-head">
                    <strong>{r.title}</strong>
                    <span className="dc-badge dc-badge--muted">{LAB_CATEGORY[r.category]?.label || r.category}</span>
                    <span className={`dc-badge dc-badge--${rst.tone}`}>{rst.label}</span>
                  </div>
                  {results.length === 0 ? (
                    <p className="dc-enc-order-note">نتیجه‌ای ثبت نشده است — ثبت نتیجه از صف «پیگیری نتایج».</p>
                  ) : (
                    <ul className="dc-enc-results">
                      {results.map((res) => (
                        <li key={res.id} className={res.isAbnormal ? 'abnormal' : ''}>
                          <span className="dc-enc-res-text">{res.valueText}</span>
                          <span className="dc-enc-res-meta">
                            {res.isAbnormal && <span className="dc-badge dc-badge--danger">غیرطبیعی</span>}
                            {res.reviewedAt ? (
                              <span className="dc-badge dc-badge--success">بررسی‌شده توسط پزشک</span>
                            ) : (
                              <span className="dc-badge dc-badge--warn">نتیجه ثبت‌شده — بررسی‌نشده</span>
                            )}
                            <small>دریافت: {stampLabel(res.receivedAt)}</small>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
            {orders.resultsDenied && (
              <p className="dc-enc-order-note">متن نتایج نیازمند دسترسی ویرایش است — وضعیت درخواست‌ها نمایش داده شد.</p>
            )}
            {canEdit && (
              <button className="dc-btn" onClick={() => navigate('/lab-followup')}>
                <Icon name="lab_profile" /> ثبت/بازبینی نتیجه در صف پیگیری نتایج
              </button>
            )}
          </div>
        )}
      </Section>
    </Modal>
  );
}
