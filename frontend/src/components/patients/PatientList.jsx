import { NavLink } from 'react-router-dom';
import Avatar from '../common/Avatar.jsx';
import Icon from '../common/Icon.jsx';

export default function PatientList({ patients, query, onQueryChange, loading }) {
  return (
    <aside className="dc-card dc-patient-list">
      <div className="dc-patient-search">
        <Icon name="search" />
        <input
          className="dc-input"
          placeholder="جستجوی نام، کد یا شماره تماس…"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
        />
      </div>

      <div className="dc-patient-rows">
        {loading && <p className="dc-empty">در حال بارگذاری…</p>}
        {!loading && patients.length === 0 && <p className="dc-empty">بیماری یافت نشد.</p>}
        {patients.map((p) => (
          <NavLink key={p.id} to={`/patients/${p.id}`} className={({ isActive }) => `dc-patient-row${isActive ? ' active' : ''}`}>
            <Avatar name={p.name} seed={p.id} size={38} />
            <div className="dc-patient-row-info">
              <strong>{p.name}</strong>
              <span>
                کد {p.code} · {p.phone}
              </span>
            </div>
            {p.balance > 0 && <span className="dc-patient-debt-dot" title="بدهی باز" />}
          </NavLink>
        ))}
      </div>
    </aside>
  );
}
