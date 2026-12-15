import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { patientsApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { fmtMoney } from '../../utils/format.js';
import Avatar from '../common/Avatar.jsx';

export default function DebtorsList() {
  const { showError } = useToast();
  const [patients, setPatients] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    patientsApi
      .list()
      .then(setPatients)
      .catch((err) => {
        showError(err);
        setFailed(true);
      });
  }, []);

  if (failed) return <p className="dc-empty">فهرست بیماران در دسترس نیست.</p>;
  if (!patients) return <p className="dc-empty">در حال بارگذاری…</p>;
  const debtors = patients.filter((p) => p.balance > 0).sort((a, b) => b.balance - a.balance);

  if (debtors.length === 0) return <p className="dc-empty">بدهکاری ثبت نشده است.</p>;

  return (
    <div className="dc-table-scroll">
      <table className="dc-table dc-table--cards">
        <thead>
          <tr>
            <th>بیمار</th>
            <th>بیمه</th>
            <th>مانده بدهی</th>
          </tr>
        </thead>
        <tbody>
          {debtors.map((p) => (
            <tr key={p.id}>
              <td data-label="بیمار">
                <Link to={`/patients/${p.id}`} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Avatar name={p.name} seed={p.id} size={28} /> {p.name}
                </Link>
              </td>
              <td data-label="بیمه">{p.insurance}</td>
              <td data-label="مانده بدهی" style={{ color: 'var(--danger)', fontWeight: 700 }}>{fmtMoney(p.balance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
