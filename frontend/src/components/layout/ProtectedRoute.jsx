import { Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { NAV_ITEMS } from '../../utils/constants.js';

export function RequireAuth({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="dc-loading-screen">در حال بارگذاری…</div>;
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

// The first route this user is actually allowed to view. Redirecting a denied
// user here (instead of blindly to "/") can never loop: the target's own guard
// is guaranteed to pass. Null when the role can view no module at all.
function homePathFor(can) {
  const item = NAV_ITEMS.find((it) => can(it.module, 'view'));
  return item ? item.path : null;
}

function NoAccessScreen() {
  const { logout } = useAuth();
  return (
    <div className="dc-loading-screen" style={{ flexDirection: 'column', gap: 16 }}>
      <span>برای نقش شما دسترسی به هیچ بخشی فعال نیست. با مدیر مطب تماس بگیرید.</span>
      <button className="dc-btn" onClick={logout}>خروج از حساب</button>
    </div>
  );
}

export function RequireModule({ module, level = 'view', children }) {
  const { can } = useAuth();
  if (can(module, level)) return children;
  const home = homePathFor(can);
  if (!home) return <NoAccessScreen />;
  return <Navigate to={home} replace />;
}

// Admin-only pages (e.g. the About/Guide page). "/" re-resolves through
// RequireModule, which lands on the user's own home page.
export function RequireAdmin({ children }) {
  const { user } = useAuth();
  if (user?.role !== 'admin') return <Navigate to="/" replace />;
  return children;
}
