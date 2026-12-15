import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import Icon from '../common/Icon.jsx';
import { APP_NAME, APP_TAGLINE, APP_ICON } from '../../utils/branding.js';
import './LoginScreen.css';

export default function LoginScreen() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={location.state?.from || '/'} replace />;

  const submit = async (e) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('نام کاربری و رمز عبور را وارد کنید.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const u = await login(username.trim(), password);
      // SEC-002/S03: an account still on its one-time temp password is locked
      // to the self-service auth APIs (everything else answers 428). Land it
      // directly on Settings, where the password card lives — instead of a
      // dashboard that can only toast 428s at it.
      navigate(u?.mustChangePassword ? '/settings' : location.state?.from || '/', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dc-login">
      <form className="dc-login-card" onSubmit={submit}>
        <div className="dc-login-brand">
          <Icon name={APP_ICON} className="dc-tooth-logo" />
          <div>
            <h1>{APP_NAME}</h1>
            <p>{APP_TAGLINE}</p>
          </div>
        </div>

        <div className="dc-field">
          <label>نام کاربری</label>
          <input className="dc-input" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
        </div>
        <div className="dc-field">
          <label>رمز عبور</label>
          <input className="dc-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>

        {error && <div className="dc-login-error">{error}</div>}

        <button className="dc-btn dc-btn--primary" type="submit" disabled={busy} style={{ width: '100%', justifyContent: 'center', marginTop: 6 }}>
          {busy ? 'در حال ورود…' : 'ورود'}
        </button>
      </form>
    </div>
  );
}
