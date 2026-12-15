import { useEffect, useState } from 'react';
import { staffApi, rolesApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';

export default function StaffLoginModal({ staff, onClose, onSaved }) {
  const { showToast, showError } = useToast();
  const [roles, setRoles] = useState([]);
  const [systemRole, setSystemRole] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    rolesApi.list().then((list) => {
      setRoles(list);
      const def = list.find((r) => r.key === 'assistant') || list.find((r) => r.key !== 'admin') || list[0];
      if (def) setSystemRole(def.key);
    }).catch(showError);
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (!systemRole) return;
    setBusy(true);
    try {
      const res = await staffApi.createLogin(staff.id, systemRole);
      showToast(`حساب کاربری ساخته شد — نام کاربری: ${res.username} — رمز موقت: ${res.tempPassword}`);
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`ایجاد دسترسی ورود برای «${staff.name}»`}
      onClose={onClose}
      width={420}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ایجاد حساب کاربری</button>
        </>
      }
    >
      <form onSubmit={submit}>
        <FormField label="نقش دسترسی در سامانه">
          <select className="dc-select" value={systemRole} onChange={(e) => setSystemRole(e.target.value)}>
            {roles.map((r) => (
              <option key={r.key} value={r.key}>{r.label}</option>
            ))}
          </select>
        </FormField>
        <p style={{ fontSize: 12.5, color: 'var(--text-mute)' }}>
          یک نام کاربری و رمز عبور موقت به‌صورت خودکار ساخته می‌شود. کارمند می‌تواند پس از ورود، رمز عبور را از بخش «تنظیمات» تغییر دهد.
        </p>
      </form>
    </Modal>
  );
}
