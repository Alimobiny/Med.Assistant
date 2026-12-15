import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { authApi } from '../api/resources.js';

const AuthContext = createContext(null);
const RANK = { none: 0, view: 1, edit: 2, full: 3 };

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    authApi
      .me()
      .then((data) => setUser(data.user))
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  // Keep an always-open clinic tab logged in. While someone is signed in we
  // rotate the session proactively — on a timer (well under the access-token
  // lifetime), and whenever the tab regains focus or the network comes back —
  // so the sliding refresh window never lapses and nobody is bumped to the
  // login screen mid-day. The response carries the current user, so live
  // permission/role changes are picked up here too.
  useEffect(() => {
    if (!user?.id) return undefined;
    const doRefresh = () =>
      authApi
        .refresh()
        .then((d) => d?.user && setUser(d.user))
        // A 401 means the refresh token itself is gone/expired — the session is
        // truly over, so drop to the login screen. Anything else (a network
        // blip) is ignored; the next attempt will retry.
        .catch((err) => { if (err?.status === 401) setUser(null); });
    const timer = setInterval(doRefresh, 20 * 60 * 1000); // every 20 min (< 30-min access TTL)
    const onWake = () => doRefresh();
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onWake);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onWake);
    };
  }, [user?.id]);

  const login = useCallback(async (username, password) => {
    const data = await authApi.login(username, password);
    setUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    await authApi.logout();
    setUser(null);
  }, []);

  const can = useCallback(
    (moduleName, level = 'view') => {
      if (!user) return false;
      const access = user.permissions?.[moduleName];
      if (!access || !(access in RANK)) return false;
      return RANK[access] >= RANK[level];
    },
    [user]
  );

  const updateUser = useCallback((nextUser) => setUser(nextUser), []);

  const value = useMemo(
    () => ({ user, loading, login, logout, can, updateUser }),
    [user, loading, login, logout, can, updateUser]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
