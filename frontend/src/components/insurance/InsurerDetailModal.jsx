import { useEffect, useState } from 'react';
import { insurersApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';
import { fmtMoney, fmtMoneyUnit } from '../../utils/format.js';
import { displayDate } from '../../utils/jalaliClient.js';
import { CLAIM_STATUS, INSURER_TYPES } from '../../utils/constants.js';

export default function InsurerDetailModal({ insurerId, onClose }) {
  const { showError } = useToast();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState('patients');

  useEffect(() => {
    setFailed(false);
    insurersApi
      .detail(insurerId)
      .then(setData)
      .catch((err) => {
        showError(err);
        setFailed(true);
      });
  }, [insurerId]);

  const ins = data?.insurer;
  const typeCfg = ins ? INSURER_TYPES[ins.type] : null;

  return (
    <Modal title={ins ? ins.name : 'اطلاعات بیمه'} onClose={onClose} width={620}>
      {failed && !data ? (
        <p className="dc-empty">دریافت اطلاعات بیمه ناموفق بود.</p>
      ) : !data ? (
        <p className="dc-empty">در حال بارگذاری…</p>
      ) : (
        <>
          <div className="dc-insurer-detail-head">
            <div className="dc-insurer-icon" style={{ background: `color-mix(in srgb, ${ins.color} 16%, transparent)`, color: ins.color }}>
              <Icon name={ins.icon} />
            </div>
            <div className="dc-insurer-detail-meta">
              <span className={`dc-badge dc-badge--${typeCfg.tone}`}>بیمه {typeCfg.label}</span>
              <span className="dc-badge" style={{ background: 'var(--primary-soft)', color: 'var(--primary-dark)' }}>پوشش {ins.coveragePercent}٪</span>
              {!ins.active && <span className="dc-badge" style={{ background: 'var(--border-soft)', color: 'var(--text-mute)' }}>غیرفعال</span>}
            </div>
          </div>

          <div className="dc-insurer-detail-grid">
            <div><span>سقف تعهد سالانه هر بیمار</span><strong>{ins.annualCeiling > 0 ? fmtMoneyUnit(ins.annualCeiling) : 'بدون سقف'}</strong></div>
            <div><span>تعداد بیماران</span><strong>{ins.patients.toLocaleString('en-US')}</strong></div>
            <div><span>تعهد بیمه امسال</span><strong>{fmtMoneyUnit(ins.yearCoverage)}</strong></div>
            <div><span>مطالبات معوق</span><strong style={{ color: 'var(--warn)' }}>{fmtMoneyUnit(ins.pending)}</strong></div>
            <div><span>تلفن</span><strong>{ins.phone || '—'}</strong></div>
            <div><span>شماره قرارداد</span><strong>{ins.contractNo || '—'}</strong></div>
          </div>
          {ins.note && <div className="dc-info-note" style={{ marginBottom: 16 }}><strong>یادداشت:</strong> {ins.note}</div>}

          <div className="dc-tabs">
            <button className={`dc-tab${tab === 'patients' ? ' active' : ''}`} onClick={() => setTab('patients')}>
              بیماران ({data.patients.length.toLocaleString('en-US')})
            </button>
            <button className={`dc-tab${tab === 'claims' ? ' active' : ''}`} onClick={() => setTab('claims')}>
              مطالبات ({data.claims.length.toLocaleString('en-US')})
            </button>
          </div>

          {tab === 'patients' ? (
            data.patients.length === 0 ? (
              <p className="dc-empty">بیماری با این بیمه ثبت نشده است.</p>
            ) : (
              <div className="dc-table-scroll">
                <table className="dc-table dc-table--cards">
                  <thead>
                    <tr>
                      <th>بیمار</th>
                      <th>شماره بیمه</th>
                      <th>اعتبار دفترچه</th>
                      <th>مصرف سقف امسال</th>
                      <th>باقی‌مانده سقف</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.patients.map((p) => (
                      <tr key={p.id}>
                        <td data-label="بیمار">{p.name}</td>
                        <td data-label="شماره بیمه">{p.insuranceNumber}</td>
                        <td data-label="اعتبار دفترچه" style={{ color: p.expired ? 'var(--danger)' : undefined, fontWeight: p.expired ? 700 : undefined }}>
                          {displayDate(p.insuranceExpiry)}{p.expired ? ' (منقضی)' : ''}
                        </td>
                        <td data-label="مصرف سقف امسال">{fmtMoney(p.usedCeiling)}</td>
                        <td data-label="باقی‌مانده سقف">{p.remainingCeiling == null ? 'بدون سقف' : fmtMoney(p.remainingCeiling)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : data.claims.length === 0 ? (
            <p className="dc-empty">مطالبه‌ای برای این بیمه ثبت نشده است.</p>
          ) : (
            <div className="dc-table-scroll">
              <table className="dc-table dc-table--cards">
                <thead>
                  <tr>
                    <th>بیمار</th>
                    <th>درمان</th>
                    <th>مبلغ</th>
                    <th>تاریخ</th>
                    <th>وضعیت</th>
                  </tr>
                </thead>
                <tbody>
                  {data.claims.map((c) => {
                    const st = CLAIM_STATUS[c.status];
                    return (
                      <tr key={c.id}>
                        <td data-label="بیمار">{c.patientName}</td>
                        <td data-label="درمان">{c.treatmentName}</td>
                        <td data-label="مبلغ">{fmtMoney(c.amount)}</td>
                        <td data-label="تاریخ">{displayDate(c.submittedDate) || '—'}</td>
                        <td data-label="وضعیت"><span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
