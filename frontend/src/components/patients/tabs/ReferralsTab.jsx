import { useEffect, useState } from 'react';
import Icon from '../../common/Icon.jsx';
import DateField from '../../common/DateField.jsx';
import { useToast } from '../../../context/ToastContext.jsx';
import { referralsApi } from '../../../api/resources.js';
import { todayIso } from '../../../utils/jalaliClient.js';
import './ReferralsTab.css';

// «ارجاع‌ها» (M16/E10.2) — the outbound referral ledger tab: what was sent to
// an outside center (lab/imaging/specialist), whether it came back, and what
// came back. The printed referral LETTER stays in PatientPrints (one click
// away in the info tab); this tab is the tracking, not the paper.
// Doctrine on screen: the returned note is reference material — recording the
// formal result into the chart stays a deliberate act (lab-followup/files).

const KINDS = [
  { id: 'lab', label: 'آزمایش', icon: 'science' },
  { id: 'imaging', label: 'تصویربرداری', icon: 'image_search' },
  { id: 'specialist', label: 'متخصص', icon: 'stethoscope' },
  { id: 'other', label: 'سایر', icon: 'outbound' },
];

const STATUS_BADGE = { sent: 'dc-badge', returned: 'dc-badge dc-badge--ok', cancelled: 'dc-badge dc-badge--err' };

export default function ReferralsTab({ patientId, canEdit }) {
  const { showToast, showError } = useToast();
  const [rows, setRows] = useState(null);
  const [creating, setCreating] = useState(false);
  const [kind, setKind] = useState('lab');
  const [destination, setDestination] = useState('');
  const [note, setNote] = useState('');
  const [sentDate, setSentDate] = useState(todayIso());
  const [settling, setSettling] = useState(null); // the referral being returned/cancelled
  const [returnedNote, setReturnedNote] = useState('');

  const load = async () => {
    try {
      const data = await referralsApi.list(patientId);
      setRows(data.referrals ?? []);
    } catch (e) {
      showError(e);
      setRows([]);
    }
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId]);

  const submit = async () => {
    if (!destination.trim()) return showToast('مقصد ارجاع را بنویسید.', 'error');
    try {
      await referralsApi.create({ patientId, kind, destination: destination.trim(), note: note.trim(), sentDate });
      setCreating(false);
      setDestination('');
      setNote('');
      setSentDate(todayIso());
      showToast('ارجاع ثبت شد.', 'success');
      load();
    } catch (e) {
      showError(e);
    }
  };

  const settle = async (status) => {
    try {
      await referralsApi.settle(settling.id, { status, returnedNote: returnedNote.trim() });
      setSettling(null);
      setReturnedNote('');
      showToast(status === 'returned' ? 'بازگشت ثبت شد.' : 'ارجاع لغو شد.', 'success');
      load();
    } catch (e) {
      showError(e);
    }
  };

  return (
    <div className="dc-referrals">
      {canEdit && !creating && (
        <button type="button" className="dc-btn dc-btn--primary" onClick={() => setCreating(true)}>
          <Icon name="outbound" /> ثبت ارجاع جدید
        </button>
      )}

      {creating && (
        <div className="dc-card dc-referrals__form">
          <div className="dc-referrals__kinds" role="group" aria-label="نوع ارجاع">
            {KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                className={`dc-ref-chip ${kind === k.id ? 'dc-ref-chip--active' : ''}`}
                onClick={() => setKind(k.id)}
              >
                <Icon name={k.icon} /> {k.label}
              </button>
            ))}
          </div>
          <input className="dc-input" placeholder="مقصد (نام مرکز یا پزشک)" value={destination} onChange={(e) => setDestination(e.target.value)} maxLength={120} />
          <input className="dc-input" placeholder="شرح (مثلاً: سونوگرافی شکم)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          <div className="dc-referrals__row">
            <label>تاریخ ارسال</label>
            <DateField value={sentDate} onChange={setSentDate} />
          </div>
          <div className="dc-referrals__row">
            <button type="button" className="dc-btn" onClick={() => setCreating(false)}>انصراف</button>
            <button type="button" className="dc-btn dc-btn--primary" onClick={submit}>ثبت</button>
          </div>
        </div>
      )}

      {rows === null && <div className="dc-inv-hint">در حال دریافت…</div>}
      {rows !== null && rows.length === 0 && (
        <div className="dc-inv-hint">ارجاعی برای این بیمار ثبت نشده است.</div>
      )}

      {rows?.length > 0 && (
        <table className="dc-table">
          <thead>
            <tr>
              <th scope="col">نوع</th>
              <th scope="col">مقصد</th>
              <th scope="col">تاریخ ارسال</th>
              <th scope="col">وضعیت</th>
              <th scope="col">نتیجهٔ بازگشتی</th>
              {canEdit && <th scope="col">اقدام</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.kindLabel}</td>
                <td>
                  {r.destination}
                  {r.note ? <small className="dc-referrals__note"> — {r.note}</small> : null}
                </td>
                <td>{r.sentDateDisplay}</td>
                <td>
                  <span className={STATUS_BADGE[r.status] || 'dc-badge'}>{r.statusLabel}</span>
                </td>
                <td>{r.returnedNote || '—'}</td>
                {canEdit && (
                  <td>
                    {r.status === 'sent' &&
                      (settling?.id === r.id ? (
                        <span className="dc-referrals__settle">
                          <input
                            className="dc-input"
                            placeholder="نتیجهٔ بازگشتی…"
                            value={returnedNote}
                            onChange={(e) => setReturnedNote(e.target.value)}
                            maxLength={500}
                          />
                          <button type="button" className="dc-btn dc-btn--primary" onClick={() => settle('returned')}>ثبت بازگشت</button>
                          <button type="button" className="dc-btn" onClick={() => settle('cancelled')}>لغو ارجاع</button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="dc-btn"
                          onClick={() => {
                            setSettling(r);
                            setReturnedNote('');
                          }}
                        >
                          تعیین تکلیف
                        </button>
                      ))}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
