import { fmtMoney, fmtMoneyUnit, toFaDigits } from '../../../utils/format.js';
import { displayDate } from '../../../utils/jalaliClient.js';
import Icon from '../../common/Icon.jsx';
import PortalCodeCard from '../PortalCodeCard.jsx';

export default function InfoTab({ patient }) {
  const insured = patient.insurance !== 'آزاد / بدون بیمه';
  const rows = [
    { k: 'کد ملی', v: patient.nationalId },
    { k: 'تاریخ تولد', v: displayDate(patient.birthDate) },
    { k: 'جنسیت', v: patient.sex },
    { k: 'شماره تماس', v: patient.phone },
    { k: 'شغل', v: patient.job },
    { k: 'بیمه', v: patient.insurance + (patient.insurerType ? (patient.insurerType === 'basic' ? ' (پایه)' : ' (تکمیلی)') : '') },
    ...(insured ? [{ k: 'شماره بیمه / دفترچه', v: patient.insuranceNumber }] : []),
    ...(insured
      ? [{ k: 'اعتبار دفترچه', v: displayDate(patient.insuranceExpiry), warn: patient.insuranceExpired, warnLabel: 'منقضی' }]
      : []),
    { k: 'معرف', v: patient.referrer },
    { k: 'آدرس', v: patient.address },
  ];
  return (
    <div>
      <dl className="dc-info-rows">
        {rows.map((r) => (
          <div key={r.k} className="dc-info-row">
            <dt>{r.k}</dt>
            <dd style={r.warn ? { color: 'var(--danger)', fontWeight: 700 } : undefined}>
              {r.v}{r.warn ? ` (${r.warnLabel})` : ''}
            </dd>
          </div>
        ))}
      </dl>

      {insured && (
        <div className="dc-insurance-summary">
          <div>
            <span>درصد پوشش بیمه</span>
            <strong>{patient.coveragePercent != null ? `${patient.coveragePercent}٪` : '—'}</strong>
          </div>
          <div>
            <span>سقف تعهد سالانه{patient.ceilingCustom ? ' *' : ''}</span>
            <strong>
              {patient.annualCeiling > 0 ? fmtMoneyUnit(patient.annualCeiling) : 'بدون سقف'}
              {patient.ceilingCustom && <em className="dc-ceiling-tag">اختصاصی</em>}
            </strong>
          </div>
          <div>
            <span>مصرف سقف امسال</span>
            <strong>{fmtMoneyUnit(patient.ceilingUsed || 0)}</strong>
          </div>
          <div>
            <span>باقی‌مانده سقف</span>
            <strong style={{ color: 'var(--success)' }}>
              {patient.ceilingRemaining == null ? 'بدون سقف' : fmtMoneyUnit(patient.ceilingRemaining)}
            </strong>
          </div>
        </div>
      )}

      <div className="dc-patient-doctors">
        <h4><Icon name="stethoscope" /> پزشکان معالج این بیمار</h4>
        {patient.doctors && patient.doctors.length > 0 ? (
          <div className="dc-patient-doctors-list">
            {patient.doctors.map((d) => (
              <div key={d.id} className="dc-patient-doctor">
                <div className="dc-patient-doctor-id">
                  <strong>{d.name}</strong>
                  {d.role && <span>{d.role}</span>}
                </div>
                <div className="dc-patient-doctor-counts">
                  {d.treatments > 0 && <em>{toFaDigits(d.treatments)} درمان</em>}
                  {d.appointments > 0 && <em>{toFaDigits(d.appointments)} نوبت</em>}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="dc-empty" style={{ padding: '4px 0' }}>هنوز پزشکی برای این بیمار ثبت نشده است.</p>
        )}
      </div>

      {patient.note && (
        <div className="dc-info-note">
          <strong>یادداشت:</strong> {patient.note}
        </div>
      )}

      {/* «دسترسی پرتال بیمار» — issue/revoke the one-time access code, right
          where the rest of the patient's identity lives. */}
      <PortalCodeCard patient={patient} />
    </div>
  );
}
