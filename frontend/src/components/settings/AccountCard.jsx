import { useState } from 'react';
import { authApi } from '../../api/resources.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import FormField from '../common/FormField.jsx';

// Change the username used to sign in. Display name and avatar live on the
// dedicated profile page; this card is only the login identifier.
export default function AccountCard() {
  const { user, updateUser } = useAuth();
  const { showToast, showError } = useToast();
  const [username, setUsername] = useState(user?.username || '');
  const [busy, setBusy] = useState(false);

  const changed = username.trim() && username.trim() !== user?.username;

  const submit = async (e) => {
    e.preventDefault();
    if (!changed) return;
    setBusy(true);
    try {
      const data = await authApi.updateUsername(username.trim());
      updateUser(data.user);
      showToast('نام کاربری با موفقیت تغییر کرد');
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="dc-card dc-settings-card">
      <h3>نام کاربری</h3>
      <p className="dc-settings-hint">نام کاربری‌ای که با آن وارد سامانه می‌شوید.</p>
      <form onSubmit={submit}>
        <FormField label="نام کاربری">
          <input
            className="dc-input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            dir="ltr"
            autoComplete="username"
          />
        </FormField>
        <button type="submit" className="dc-btn dc-btn--primary" disabled={!changed || busy}>
          ذخیره نام کاربری
        </button>
      </form>
    </section>
  );
}
