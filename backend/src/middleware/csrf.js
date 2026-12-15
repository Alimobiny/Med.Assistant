const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// Endpoints that establish/rotate the session and therefore can't present a
// prior CSRF token. Login has no cookie yet; refresh is protected by the
// SameSite=strict httpOnly refresh cookie which cross-site pages can't send.
// The desktop outcome report carries no cookies at all — it authenticates
// with the per-boot random DESKTOP_NOTIFIER_SECRET header instead, so there
// is no ambient-credential attack for CSRF to defend against there.
// The patient-portal login/logout follow the same rule as the staff pair: no
// prior token exists to echo at login, and dropping the session cookie needs
// no echo (the httpOnly dc_pat cookie is the capability being released).
const EXEMPT = new Set([
  '/api/auth/login',
  '/api/auth/refresh',
  '/api/desktop/notifications/outcome',
  '/api/portal/login',
  '/api/portal/logout',
]);

// The patient portal surface keeps its OWN double-submit pair: the readable
// dc_pat_csrf cookie (path /, so the SPA at /portal can read it) echoed in
// X-CSRF-Token. A patient
// jar never carries the staff dc_csrf and a staff jar never carries
// dc_pat_csrf, so neither pair can satisfy the other's check — cross-access
// dies here (pinned by test/portal.test.js).
const PORTAL_PREFIX = '/api/portal/';

// Double-submit CSRF: state-changing requests must echo the readable dc_csrf
// cookie back in the X-CSRF-Token header. Defense-in-depth on top of the
// SameSite=strict auth cookies.
export function csrfProtection(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  if (EXEMPT.has(req.path)) return next();
  const cookie = req.path.startsWith(PORTAL_PREFIX) ? req.cookies?.dc_pat_csrf : req.cookies?.dc_csrf;
  const header = req.get('X-CSRF-Token');
  if (!cookie || !header || cookie !== header) {
    return res.status(403).json({ error: 'اعتبارسنجی درخواست ناموفق بود؛ لطفاً صفحه را تازه‌سازی کنید.' });
  }
  next();
}
