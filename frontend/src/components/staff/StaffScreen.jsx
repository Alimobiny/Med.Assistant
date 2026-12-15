import { useEffect, useState } from 'react';
import { staffApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import Avatar from '../common/Avatar.jsx';
import SearchInput from '../common/SearchInput.jsx';
import { fmtMoney, moneyUnit } from '../../utils/format.js';
import { displayDate } from '../../utils/jalaliClient.js';
import { STAFF_STATUS } from '../../utils/constants.js';
import StaffFormModal from './StaffFormModal.jsx';
import StaffLoginModal from './StaffLoginModal.jsx';
import StaffMessageModal from './StaffMessageModal.jsx';
import StaffLedgerModal from './StaffLedgerModal.jsx';
import './StaffScreen.css';

export default function StaffScreen() {
  const { showError } = useToast();
  const confirm = useConfirm();
  const { can, user } = useAuth();
  const canEdit = can('staff', 'edit');
  const canDelete = can('staff', 'full');
  // Creating/revoking a staff login is a staff-module action on the backend
  // (staff:full) — gating on users:full showed buttons whose API calls 403'd.
  const canManageUsers = can('staff', 'full');
  // Messaging staff is an admin-only tool (reminders / follow-ups).
  const isAdmin = user?.role === 'admin';
  const [staff, setStaff] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [editStaff, setEditStaff] = useState(null);
  const [loginTarget, setLoginTarget] = useState(null);
  const [messageTarget, setMessageTarget] = useState(null);
  const [ledgerTarget, setLedgerTarget] = useState(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const reload = () => staffApi.list().then(setStaff).catch(showError);
  useEffect(() => { reload(); }, []);

  const q = query.trim();
  const filteredStaff = staff.filter((s) => {
    if (statusFilter && s.status !== statusFilter) return false;
    return !q || `${s.name} ${s.role} ${s.specialty}`.includes(q);
  });

  const remove = async (id) => {
    if (!(await confirm('این کارمند حذف شود؟'))) return;
    try {
      await staffApi.remove(id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const revokeLogin = async (s) => {
    if (!(await confirm(`دسترسی ورود «${s.name}» لغو شود؟`))) return;
    try {
      await staffApi.revokeLogin(s.id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  return (
    <div>
      <PageHeader
        title="مدیریت پرسنل"
        subtitle="کارکنان، حقوق و دسترسی ورود"
        actions={
          canEdit && (
            <button className="dc-btn dc-btn--primary" onClick={() => setShowForm(true)}>
              <Icon name="add" /> کارمند جدید
            </button>
          )
        }
      />

      <div className="dc-filter-row">
        <SearchInput value={query} onChange={setQuery} placeholder="جستجوی نام، سمت یا تخصص…" />
        <select className="dc-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">همه وضعیت‌ها</option>
          {Object.entries(STAFF_STATUS).map(([key, cfg]) => (
            <option key={key} value={key}>{cfg.label}</option>
          ))}
        </select>
      </div>

      {filteredStaff.length === 0 && <p className="dc-empty">پرسنلی مطابق این جستجو یافت نشد.</p>}

      <div className="dc-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(290px, 100%), 1fr))' }}>
        {filteredStaff.map((s) => {
          const st = STAFF_STATUS[s.status] || STAFF_STATUS.active;
          return (
            <div key={s.id} className="dc-card dc-staff-card">
              <div className="dc-staff-head">
                <Avatar name={s.name} seed={s.colorId} size={46} />
                <div className="dc-staff-head-info">
                  <strong>{s.name}</strong>
                  <span className="dc-staff-role">{s.role}{s.specialty ? ` · ${s.specialty}` : ''}</span>
                </div>
                <span className={`dc-badge dc-badge--${st.tone}`}>{st.label}</span>
              </div>

              <div className="dc-staff-tags">
                <span className="dc-staff-tag"><Icon name="schedule" /> {s.employmentType}</span>
                {s.phone && <span className="dc-staff-tag"><Icon name="call" /> {s.phone}</span>}
                {s.hireDate && <span className="dc-staff-tag"><Icon name="event" /> استخدام {displayDate(s.hireDate)}</span>}
              </div>

              <div className="dc-staff-stats">
                <div className="dc-staff-row"><span>ساعت کاری</span><b>{s.hours}</b></div>
                <div className="dc-staff-row"><span>حقوق</span><b>{fmtMoney(s.salary)} {moneyUnit()}</b></div>
                <div className="dc-staff-row"><span>مرخصی استفاده‌شده</span><b>{s.leaveDays} روز</b></div>
                <div className="dc-staff-row">
                  <span>عملکرد</span>
                  <span className="dc-staff-perf">
                    <span className="dc-staff-perf-bar"><span style={{ width: `${s.performance}%` }} /></span>
                    {s.performance}٪
                  </span>
                </div>
              </div>

              {can('staff', 'view') && (
                <button className="dc-btn dc-staff-ledger-btn" onClick={() => setLedgerTarget(s)}>
                  <Icon name="account_balance_wallet" /> حساب و مرخصی
                </button>
              )}

              {canManageUsers && (
                s.login ? (
                  <div className="dc-staff-account">
                    <div className="dc-staff-account-head">
                      <span className="dc-staff-account-title">
                        <Icon name="check_circle" /> دسترسی ورود فعال
                      </span>
                      <button className="dc-btn-icon dc-btn-icon--sm" onClick={() => revokeLogin(s)} title="لغو دسترسی ورود">
                        <Icon name="link_off" />
                      </button>
                    </div>
                    <div className="dc-staff-account-row">
                      <span>نام کاربری</span>
                      <b dir="ltr">{s.login.username}</b>
                    </div>
                    <div className="dc-staff-account-row">
                      <span>نقش کاربری</span>
                      <b>{s.login.roleLabel}</b>
                    </div>
                    {s.login.pendingPasswordChange && (
                      <div className="dc-staff-account-row">
                        <span>رمز عبور</span>
                        <span className="dc-badge" style={{ background: 'var(--warn-bg)', color: 'var(--warn)' }}>در انتظار تغییر رمز</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <button className="dc-btn dc-staff-login-btn" onClick={() => setLoginTarget(s)}>
                    <Icon name="key" /> ایجاد دسترسی ورود
                  </button>
                )
              )}

              <div className="dc-staff-card-actions">
                {isAdmin && (
                  <button
                    className="dc-btn-icon dc-staff-msg-btn"
                    onClick={() => setMessageTarget(s)}
                    title={s.login ? `ارسال پیام به ${s.name}` : 'برای ارسال پیام، ابتدا دسترسی ورود بسازید'}
                  >
                    <Icon name="chat" />
                  </button>
                )}
                {canEdit && (
                  <button className="dc-btn-icon" onClick={() => setEditStaff(s)} title="ویرایش">
                    <Icon name="edit" />
                  </button>
                )}
                {canDelete && (
                  <button className="dc-btn-icon" onClick={() => remove(s.id)} title="حذف">
                    <Icon name="delete" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {showForm && (
        <StaffFormModal
          onClose={() => setShowForm(false)}
          onSaved={() => {
            setShowForm(false);
            reload();
          }}
        />
      )}

      {editStaff && (
        <StaffFormModal
          staff={editStaff}
          onClose={() => setEditStaff(null)}
          onSaved={() => {
            setEditStaff(null);
            reload();
          }}
        />
      )}

      {loginTarget && (
        <StaffLoginModal
          staff={loginTarget}
          onClose={() => setLoginTarget(null)}
          onSaved={() => {
            setLoginTarget(null);
            reload();
          }}
        />
      )}

      {messageTarget && (
        <StaffMessageModal staff={messageTarget} onClose={() => setMessageTarget(null)} />
      )}

      {ledgerTarget && (
        <StaffLedgerModal
          staff={ledgerTarget}
          canEdit={canEdit}
          canDelete={canDelete}
          onClose={() => setLedgerTarget(null)}
          onChanged={reload}
        />
      )}
    </div>
  );
}
