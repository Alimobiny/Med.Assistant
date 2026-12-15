import { useEffect, useState } from 'react';
import { usersApi, rolesApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';

export default function UserFormModal({ onClose, onSaved }) {
  const { showError } = useToast();
  const [name, setName] = useState('');
  const [roles, setRoles] = useState([]);
  const [role, setRole] = useState('');
  const [levelLabel, setLevelLabel] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    rolesApi.list().then((list) => {
      setRoles(list);
      const defaultRole = list.find((r) => r.key === 'reception') || list.find((r) => r.key !== 'admin') || list[0];
      if (defaultRole) setRole(defaultRole.key);
    }).catch(showError);
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) { setError('نام کاربر را وارد کنید.'); return; }
    if (!role) { setError('یک نقش انتخاب کنید.'); return; }
    setBusy(true);
    try {
      const res = await usersApi.create({ name: name.trim(), role, levelLabel: levelLabel.trim() });
      onSaved(res.tempPassword, res.username);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="افزودن کاربر جدید"
      onClose={onClose}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت</button>
        </>
      }
    >
      <form onSubmit={submit}>
        <FormField label="نام کاربر" error={error}>
          <input className="dc-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </FormField>
        <FormField label="نقش / پروفایل دسترسی">
          <select className="dc-select" value={role} onChange={(e) => setRole(e.target.value)}>
            {roles.map((r) => (
              <option key={r.key} value={r.key}>{r.label}</option>
            ))}
          </select>
        </FormField>
        <FormField label="توضیح سطح دسترسی (اختیاری)">
          <input className="dc-input" value={levelLabel} onChange={(e) => setLevelLabel(e.target.value)} placeholder="مثلاً: پرونده، سوابق پزشکی، ویزیت‌ها" />
        </FormField>
      </form>
    </Modal>
  );
}
