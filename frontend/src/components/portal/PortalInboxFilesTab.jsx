import { useEffect, useState } from 'react';
import { portalStaffApi } from '../../api/resources.js';
import { useResource } from '../../api/useResource.js';
import { patientResource } from '../../api/patientResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import Icon from '../common/Icon.jsx';
import './PortalInboxScreen.css';

// «فایل‌های بیمار» (M13) — the 4th inbox tab, read-only: the reference files a
// patient uploaded from their portal (photos of old X-rays, insurance forms…).
// The patient picker mirrors the vitals tab verbatim (the shared roster cache,
// RULES.md #6); the rows stream through the permission-checked content route —
// «دیدن» is a plain link, the staff cookie rides the request.

export default function PortalInboxFilesTab() {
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
      .uploads(Number(patientId))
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
        <button
          type="button"
          className="dc-btn dc-btn-icon dc-btn-icon--sm"
          onClick={() => setReloadKey((k) => k + 1)}
          disabled={!patientId}
          aria-label="به‌روزرسانی فایل‌ها"
          title="به‌روزرسانی"
        >
          <Icon name="refresh" />
        </button>
        <p className="dc-pinbox-vitals-note">این فایل‌ها را خودِ بیمار از پرتال ارسال کرده است.</p>
      </div>

      {!patientId ? (
        <div className="dc-card dc-pinbox-empty"><Icon name="attach_file" /> برای دیدن فایل‌ها، یک بیمار را انتخاب کنید.</div>
      ) : error && rows === null ? (
        <div className="dc-card dc-pinbox-empty">
          <Icon name="cloud_off" /> فایل‌ها دریافت نشد.
          <button type="button" className="dc-btn" onClick={() => setReloadKey((k) => k + 1)}>تلاش دوباره</button>
        </div>
      ) : rows === null ? (
        <div className="dc-card dc-pinbox-empty">در حال بارگذاری…</div>
      ) : rows.length === 0 ? (
        <div className="dc-card dc-pinbox-empty"><Icon name="attach_file" /> این بیمار هنوز فایلی نفرستاده است.</div>
      ) : (
        <div className="dc-pinbox-reqs">
          {rows.map((f) => (
            <div key={f.id} className="dc-card dc-pinbox-req">
              <div className="dc-pinbox-req-head">
                <span className="dc-pinbox-req-title">
                  <Icon name={f.mime === 'application/pdf' ? 'picture_as_pdf' : 'image'} />
                  <strong>{f.name ?? 'فایل'}</strong>
                </span>
                <a
                  className="dc-btn"
                  href={portalStaffApi.uploadContentUrl(f.id)}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Icon name="visibility" /> دیدن
                </a>
              </div>
              <div className="dc-pinbox-req-meta">
                <span><Icon name="person" /> {f.patientName ?? '—'}</span>
                <span><Icon name="data_usage" /> {f.sizeLabel ?? '—'}</span>
                <span><Icon name="calendar_month" /> {f.createdAt?.date ?? '—'}</span>
              </div>
              {f.note ? (
                <p className="dc-pinbox-req-note"><strong>توضیح بیمار: </strong>{f.note}</p>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
