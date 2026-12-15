import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { permissionsApi } from '../../api/resources.js';

// S09 (Wave A): security observability for the admin persona. Since S05 the
// backend surfaces elevated clinical grants only through a boot console.warn
// and a counter in /api/health — nothing inside the app showed it, so an
// unattended instance kept serving with nobody reading backend.log. This
// banner shows the admin the SAME rows (GET /api/permissions/grant-warnings,
// admin-only and strictly read-only; boot stays warn-only per OD-S06-04).
// Rows carry role/module/access labels only — no patient data, tokens or
// secrets ever enter this surface.
//
// Honesty rule: a failed or malformed probe must never read as "all secure".
// A VALID zero is silence (the normal state, no false alarm); an invalid or
// failed probe renders an explicit neutral "unknown" note instead — never a
// positive security claim.
export default function GrantWarningsBanner() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [status, setStatus] = useState('idle'); // idle | clean | warn | unknown
  const [warnings, setWarnings] = useState([]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    let cancelled = false;
    permissionsApi
      .grantWarnings()
      .then((data) => {
        if (cancelled) return;
        const n = data?.grantWarnings;
        const shaped =
          data?.ok === true && Array.isArray(data.warnings) && Number.isInteger(n) && n === data.warnings.length;
        if (!shaped) {
          setStatus('unknown');
          return;
        }
        setWarnings(data.warnings);
        setStatus(n > 0 ? 'warn' : 'clean');
      })
      .catch(() => {
        if (!cancelled) setStatus('unknown');
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, user?.id]);

  if (!isAdmin || status === 'idle' || status === 'clean') return null;

  if (status === 'unknown') {
    return (
      <div className="dc-grant-warnings-banner dc-grant-warnings-banner--unknown" role="status">
        وضعیت هشدارهای امنیتی دسترسی‌ها در دسترس نیست؛ وضعیت سرور را بررسی کنید.
      </div>
    );
  }

  return (
    <div className="dc-grant-warnings-banner" role="alert">
      <div className="dc-grant-warnings-banner__title">
        هشدار امنیتی: {warnings.length} دسترسی بالینیِ خارج از سیاست پیش‌فرض روی نقش‌ها فعال است.
      </div>
      <ul className="dc-grant-warnings-banner__list">
        {warnings.map((w) => (
          <li key={`${w.role}:${w.module}`}>
            <span className="dc-grant-warnings-banner__grant" dir="ltr">
              {w.role} → {w.module}:{w.access}
            </span>
            {w.ledgered ? (
              <span className="dc-grant-warnings-banner__tag">ثبت‌شده در دفتر مجوزها</span>
            ) : (
              <span className="dc-grant-warnings-banner__tag dc-grant-warnings-banner__tag--alert">
                بدون سابقهٔ ثبت در دفتر مجوزها
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
