import { useEffect, useState } from 'react';
import { usersApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import Avatar from '../common/Avatar.jsx';
import SearchInput from '../common/SearchInput.jsx';
import UserFormModal from './UserFormModal.jsx';
import PermissionsGrid from './PermissionsGrid.jsx';
import RoleAccessToggles from './RoleAccessToggles.jsx';

const TABS = [
  { id: 'users', label: 'کاربران' },
  { id: 'access', label: 'دسترسی هر سمت' },
  { id: 'permissions', label: 'سطح دسترسی نقش‌ها' },
];

export default function UsersScreen() {
  const { showError, showToast } = useToast();
  const confirm = useConfirm();
  const { can, user: me } = useAuth();
  const canEdit = can('users', 'full');
  const [users, setUsers] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [tab, setTab] = useState('users');
  const [query, setQuery] = useState('');

  const reload = () => usersApi.list().then(setUsers).catch(showError);
  useEffect(() => { reload(); }, []);

  const q = query.trim();
  const filteredUsers = users.filter((u) => !q || `${u.name} ${u.username} ${u.roleLabel}`.includes(q));

  const toggleStatus = async (u) => {
    try {
      await usersApi.update(u.id, { status: u.status === 'active' ? 'inactive' : 'active' });
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const resetPassword = async (u) => {
    if (!(await confirm(`رمز عبور «${u.name}» بازنشانی شود؟`))) return;
    try {
      const res = await usersApi.resetPassword(u.id);
      showToast(`رمز عبور جدید: ${res.tempPassword}`);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const remove = async (u) => {
    if (!(await confirm(`حساب «${u.name}» حذف شود؟`))) return;
    try {
      await usersApi.remove(u.id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  return (
    <div>
      <PageHeader
        title="کاربران و سطح دسترسی"
        subtitle="مدیریت حساب‌ها، نقش‌ها و دسترسی هر بخش"
        actions={
          canEdit && tab === 'users' && (
            <button className="dc-btn dc-btn--primary" onClick={() => setShowForm(true)}>
              <Icon name="add" /> کاربر جدید
            </button>
          )
        }
      />

      <div className="dc-tabs">
        {TABS.map((t) => (
          <button key={t.id} className={`dc-tab${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'access' ? (
        <div className="dc-card" style={{ padding: 16 }}>
          <RoleAccessToggles canEdit={canEdit} />
        </div>
      ) : tab === 'permissions' ? (
        <div className="dc-card" style={{ padding: 16 }}>
          <PermissionsGrid canEdit={canEdit} />
        </div>
      ) : (
        <>
        <div className="dc-filter-row">
          <SearchInput value={query} onChange={setQuery} placeholder="جستجوی نام، نام کاربری یا نقش…" />
        </div>
        <div className="dc-card" style={{ padding: 8, overflowX: 'auto' }}>
          <table className="dc-table dc-table--cards">
            <thead>
              <tr>
                <th>کاربر</th>
                <th>نقش</th>
                <th>نام کاربری</th>
                <th>سطح دسترسی</th>
                <th>وضعیت رمز</th>
                <th>وضعیت</th>
                {canEdit && <th></th>}
              </tr>
            </thead>
            <tbody>
              {filteredUsers.map((u) => (
                <tr key={u.id}>
                  <td data-label="کاربر">
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Avatar name={u.name} seed={u.colorId} src={u.avatarUrl} size={30} /> {u.name}
                    </span>
                  </td>
                  <td data-label="نقش">{u.roleLabel}</td>
                  <td data-label="نام کاربری">{u.username}</td>
                  <td data-label="سطح دسترسی">{u.levelLabel}</td>
                  <td data-label="وضعیت رمز">
                    <span className="dc-badge" style={{ background: u.pendingPasswordChange ? 'var(--warn-bg)' : 'var(--border-soft)', color: u.pendingPasswordChange ? 'var(--warn)' : 'var(--text-mute)' }}>
                      {u.pendingPasswordChange ? 'در انتظار تغییر رمز' : 'تعیین‌شده'}
                    </span>
                  </td>
                  <td data-label="وضعیت">
                    <span className="dc-badge" style={{ background: u.status === 'active' ? 'var(--success-bg)' : 'var(--border-soft)', color: u.status === 'active' ? 'var(--success)' : 'var(--text-mute)' }}>
                      {u.status === 'active' ? 'فعال' : 'غیرفعال'}
                    </span>
                  </td>
                  {canEdit && (
                    <td data-label="" style={{ display: 'flex', gap: 4 }}>
                      <button className="dc-btn-icon" onClick={() => toggleStatus(u)} title={u.status === 'active' ? 'غیرفعال‌سازی' : 'فعال‌سازی'}>
                        <Icon name={u.status === 'active' ? 'toggle_on' : 'toggle_off'} />
                      </button>
                      <button className="dc-btn-icon" onClick={() => resetPassword(u)} title="بازنشانی رمز عبور">
                        <Icon name="key" />
                      </button>
                      {u.id !== me.id && (
                        <button className="dc-btn-icon" onClick={() => remove(u)}>
                          <Icon name="delete" />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}

      {showForm && (
        <UserFormModal
          onClose={() => setShowForm(false)}
          onSaved={(tempPassword, username) => {
            setShowForm(false);
            reload();
            if (tempPassword) showToast(`کاربر «${username}» ساخته شد — رمز موقت: ${tempPassword}`);
          }}
        />
      )}
    </div>
  );
}
