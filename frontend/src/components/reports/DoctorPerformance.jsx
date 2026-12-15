import { useEffect, useState } from 'react';
import { reportsApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { fmtMoney, moneyUnit, toFaDigits } from '../../utils/format.js';
import { isoOf } from '../../utils/jalaliClient.js';

const PERIODS = [
  { id: 'all', label: 'کل دوره' },
  { id: '30', label: '۳۰ روز اخیر' },
  { id: '90', label: '۹۰ روز اخیر' },
  { id: '365', label: 'یک سال اخیر' },
];

function rangeFor(id) {
  if (id === 'all') return undefined;
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - Number(id));
  // isoOf is local-time; toISOString() would shift the window by a day overnight.
  return { from: isoOf(from), to: isoOf(to) };
}

export default function DoctorPerformance() {
  const { showError } = useToast();
  const [data, setData] = useState(null);
  const [period, setPeriod] = useState('all');

  useEffect(() => {
    reportsApi.doctorPerformance(rangeFor(period)).then(setData).catch(showError);
  }, [period]);

  const doctors = data?.doctors || [];
  const unassigned = data?.unassigned;
  const maxGross = Math.max(1, ...doctors.map((d) => d.gross));

  return (
    <section className="dc-card dc-report-card" style={{ gridColumn: '1 / -1' }}>
      <div className="dc-dp-head">
        <h3>کارکرد و درآمد پزشکان</h3>
        <div className="dc-filter-group">
          {PERIODS.map((p) => (
            <button key={p.id} className={`dc-filter-btn${period === p.id ? ' active' : ''}`} onClick={() => setPeriod(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {doctors.length === 0 ? (
        <p className="dc-empty">پزشکی ثبت نشده است. از «پرسنل»، افراد را به‌عنوان پزشک علامت بزنید.</p>
      ) : (
        <>
          <div className="dc-barlist" style={{ marginBottom: 18 }}>
            {doctors.map((d) => (
              <div className="dc-barlist-row" key={d.doctorId}>
                <div className="dc-barlist-head">
                  <span className="dc-barlist-name">{d.doctorName}</span>
                  <span className="dc-barlist-val">{fmtMoney(d.gross)} {moneyUnit()}</span>
                </div>
                <div className="dc-barlist-track">
                  <div className="dc-barlist-fill" style={{ width: `${Math.max(4, (d.gross / maxGross) * 100)}%`, background: 'var(--grad-primary)' }} />
                </div>
              </div>
            ))}
          </div>

          <div className="dc-table-scroll">
            <table className="dc-table dc-table--cards">
              <thead>
                <tr>
                  <th>پزشک</th>
                  <th>تعداد درمان</th>
                  <th>مبلغ کل ({moneyUnit()})</th>
                  <th>تخفیف</th>
                  <th>سهم بیمه</th>
                  <th>سهم بیمار</th>
                  <th>وصول‌شده</th>
                </tr>
              </thead>
              <tbody>
                {doctors.map((d) => (
                  <tr key={d.doctorId}>
                    <td data-label="پزشک" style={{ fontWeight: 600 }}>{d.doctorName}</td>
                    <td data-label="تعداد درمان">{toFaDigits(d.treatments)}</td>
                    <td data-label={`مبلغ کل (${moneyUnit()})`}>{fmtMoney(d.gross)}</td>
                    <td data-label="تخفیف">{d.discount ? fmtMoney(d.discount) : '—'}</td>
                    <td data-label="سهم بیمه">{d.insurance ? fmtMoney(d.insurance) : '—'}</td>
                    <td data-label="سهم بیمار" style={{ fontWeight: 700 }}>{fmtMoney(d.patientOwed)}</td>
                    <td data-label="وصول‌شده" style={{ color: 'var(--success)', fontWeight: 700 }}>{fmtMoney(d.collected)}</td>
                  </tr>
                ))}
                {unassigned?.treatments > 0 && (
                  <tr style={{ opacity: 0.7 }}>
                    <td data-label="پزشک">بدون پزشک</td>
                    <td data-label="تعداد درمان">{toFaDigits(unassigned.treatments)}</td>
                    <td data-label={`مبلغ کل (${moneyUnit()})`}>{fmtMoney(unassigned.gross)}</td>
                    <td data-label="تخفیف">{unassigned.discount ? fmtMoney(unassigned.discount) : '—'}</td>
                    <td data-label="سهم بیمه">{unassigned.insurance ? fmtMoney(unassigned.insurance) : '—'}</td>
                    <td data-label="سهم بیمار">{fmtMoney(unassigned.patientOwed)}</td>
                    <td data-label="وصول‌شده">—</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="dc-finance-summary-line" style={{ marginTop: 12 }}>
            «مبلغ کل» = ارزش خدمات انجام‌شدهٔ هر پزشک · «وصول‌شده» = پرداخت‌های دریافتی بابت درمان‌های همان پزشک.
          </p>
        </>
      )}
    </section>
  );
}
