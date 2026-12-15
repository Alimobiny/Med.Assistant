import { useState } from 'react';
import { authApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import FormField from '../common/FormField.jsx';

export default function PasswordCard() {
  const { showToast, showError } = useToast();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (newPassword.length < 6) { setError('رمز عبور جدید باید حداقل ۶ کاراکتر باشد.'); return; }
    if (newPassword !== confirmPassword) { setError('تکرار رمز عبور مطابقت ندارد.'); return; }
    setError(null);
    setBusy(true);
    try {
      await authApi.changePassword(currentPassword, newPassword);
      showToast('رمز عبور با موفقیت تغییر کرد');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="dc-card dc-settings-card">
      <h3>تغییر رمز عبور</h3>
      <form onSubmit={submit}>
        <FormField label="رمز عبور فعلی">
          <input className="dc-input" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
        </FormField>
        <FormField label="رمز عبور جدید">
          <input className="dc-input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
        </FormField>
        <FormField label="تکرار رمز عبور جدید" error={error}>
          <input className="dc-input" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
        </FormField>
        <button type="submit" className="dc-btn dc-btn--primary" disabled={busy}>
          تغییر رمز عبور
        </button>
      </form>
    </section>
  );
}
