import { CLAIM_STATUS } from '../../utils/constants.js';
import { fmtMoney } from '../../utils/format.js';
import { displayDate } from '../../utils/jalaliClient.js';
import Icon from '../common/Icon.jsx';

export default function ClaimsTable({ claims, canEdit, canDelete, onSetStatus, onRemove }) {
  if (claims.length === 0) return <p className="dc-empty" style={{ padding: 16 }}>مطالبه‌ای مطابق این جستجو یافت نشد.</p>;
  return (
    <div className="dc-table-scroll">
      <table className="dc-table dc-table--cards">
        <thead>
          <tr>
            <th>بیمار</th>
            <th>بیمه</th>
            <th>درمان</th>
            <th>مبلغ</th>
            <th>تاریخ ثبت</th>
            <th>وضعیت</th>
            {canDelete && <th></th>}
          </tr>
        </thead>
        <tbody>
          {claims.map((c) => {
            const st = CLAIM_STATUS[c.status] || { label: c.status, tone: 'muted' };
            return (
              <tr key={c.id}>
                <td data-label="بیمار">{c.patientName}</td>
                <td data-label="بیمه">{c.insurerName}</td>
                <td data-label="درمان">{c.treatmentName}</td>
                <td data-label="مبلغ">{fmtMoney(c.amount)}</td>
                <td data-label="تاریخ ثبت">{displayDate(c.submittedDate) || '—'}</td>
                <td data-label="وضعیت">
                  {canEdit ? (
                    <select
                      className={`dc-select dc-badge--${st.tone}`}
                      value={c.status}
                      onChange={(e) => onSetStatus(c.id, e.target.value)}
                      style={{ border: 0, fontWeight: 700, padding: '5px 10px', borderRadius: 999 }}
                    >
                      {Object.entries(CLAIM_STATUS).map(([key, cfg]) => (
                        <option key={key} value={key}>{cfg.label}</option>
                      ))}
                    </select>
                  ) : (
                    <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
                  )}
                </td>
                {canDelete && (
                  <td data-label="">
                    <button className="dc-btn-icon" onClick={() => onRemove(c.id)}>
                      <Icon name="delete" />
                    </button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
