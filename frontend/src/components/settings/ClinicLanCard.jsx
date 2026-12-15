import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import Icon from '../common/Icon.jsx';
import { clinicLanApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';

// «حالت مطب (Wi-Fi)» (M11 WS2) — the admin card behind clinic-LAN mode. The
// server persists the toggle in <dataDir>/clinic-lan.json and the DESKTOP
// shell reads that file at boot: enabled → the backend binds 0.0.0.0 on the
// FIXED port so patients on the clinic Wi-Fi can open /portal on their
// phones. Applying a change therefore needs an app restart — pendingRestart
// is the SERVER's own honest flag for that («برای اعمال، اپ را ری‌استارت
// کنید»), never a client-side guess.
//
// SECURITY (must stay on the card): LAN mode makes the app reachable inside
// the clinic Wi-Fi. Every route still requires auth — the toggle changes
// WHERE the server listens, not WHO may talk to it. It is for the clinic's
// own network ONLY: never connect it to the internet or leave the port open
// on the router (no port-forwarding); remote access is the future cloud
// version's job. DC_CLINIC_LAN_DISABLED=1 is the hard env kill-switch — with
// it the saved toggle is decorative and the card says so.
//
// Honesty rules (the SmsCard doctrine): the «فعال» badge appears only when
// the server positively reports effective.lanActive:true — loading, a failed
// probe or a pending restart never become an "active" claim; a failed probe
// is a neutral «در دسترس نیست» note, never the off state.

const DEFAULT_PORT = 8800;

const SECURITY_WARNING =
  'دسترسی فقط از شبکهٔ مطب ممکن است. این حالت برنامه را در Wi-Fi مطب قابل دسترسی می‌کند؛ آن را هرگز به اینترنت وصل نکنید یا روی مودم باز نگه دارید.';
const CLOUD_NOTE = 'دسترسی از راه دور (بیرون از مطب) به نسخهٔ ابری آیندهٔ برنامه واگذار شده است.';
const RESTART_NOTICE = 'تنظیم جدید ذخیره شده؛ برای اعمال، برنامه را بسته و دوباره باز کنید.';
const ENV_NOTE = 'به‌صورت امنیتی از سمت متغیر محیطی غیرفعال شده (DC_CLINIC_LAN_DISABLED)';
const QR_CAPTION = 'این آدرس را با دوربین گوشی در مطب اسکن کنید';

export default function ClinicLanCard() {
  const { showToast, showError } = useToast();
  const [view, setView] = useState({ phase: 'loading', data: null });
  const [enabled, setEnabled] = useState(false);
  const [port, setPort] = useState(String(DEFAULT_PORT));
  const [busy, setBusy] = useState(false);
  const [qrCodes, setQrCodes] = useState({}); // url → dataURL

  // Load once. The FORM seeds from the SAVED config (what the next boot will
  // use), not the effective one.
  useEffect(() => {
    let cancelled = false;
    clinicLanApi
      .get()
      .then((data) => {
        if (cancelled) return;
        const shaped = data && typeof data === 'object' && data.effective && typeof data.effective.lanActive === 'boolean';
        if (!shaped) {
          setView({ phase: 'unknown', data: null });
          return;
        }
        setView({ phase: 'ready', data });
        setEnabled(data.saved?.enabled === true);
        setPort(String(data.saved?.port ?? DEFAULT_PORT));
      })
      .catch(() => {
        if (!cancelled) setView({ phase: 'unknown', data: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const urls = useMemo(
    () => (view.phase === 'ready' && Array.isArray(view.data.urls) ? view.data.urls : []),
    [view]
  );

  // A QR per live URL (client-side only — no PHI, just the address). A QR
  // that fails to render is skipped, never breaks the card.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const next = {};
      for (const url of urls) {
        try {
          next[url] = await QRCode.toDataURL(url, { margin: 1, width: 220 });
        } catch {
          next[url] = null;
        }
      }
      if (!cancelled) setQrCodes(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [urls]);

  const applyResponse = (data) => {
    setView({ phase: 'ready', data });
    setEnabled(data.saved?.enabled === true);
    setPort(String(data.saved?.port ?? DEFAULT_PORT));
  };

  const save = async (e) => {
    e.preventDefault();
    if (busy) return;
    const portNum = Number(port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      showToast('پورت باید عددی بین ۱ تا ۶۵۵۳۵ باشد.', 'error');
      return;
    }
    setBusy(true);
    try {
      const data = await clinicLanApi.save({ enabled, port: portNum });
      applyResponse(data);
      showToast(enabled ? 'تنظیم حالت مطب ذخیره شد.' : 'دسترسی Wi-Fi مطب غیرفعال شد.', 'success');
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const d = view.phase === 'ready' ? view.data : null;

  return (
    <section className="dc-card dc-settings-card dc-lan-card">
      <div className="dc-lan-head">
        <h3>حالت مطب (Wi-Fi)</h3>
        {d &&
          (d.effective.lanActive ? (
            <span className="dc-badge dc-badge--success">
              فعال — روی Wi-Fi مطب در دسترس است (پورت {d.effective.port})
            </span>
          ) : (
            <span className="dc-badge dc-badge--muted">غیرفعال</span>
          ))}
      </div>
      <p className="dc-settings-hint">
        وقتی روشن باشد، بیماران با گوشی خود در Wi-Fi مطب وارد «پرتال بیمار» می‌شوند (آدرس‌ها پایین کارت).
        تغییر این تنظیم با بستن و باز کردن برنامه اعمال می‌شود.
      </p>

      <div className="dc-lan-warning" role="alert">
        <Icon name="warning" />
        <span>
          {SECURITY_WARNING} {CLOUD_NOTE}
        </span>
      </div>

      {d?.disabledByEnv && <p className="dc-lan-note dc-lan-note--env">{ENV_NOTE}</p>}
      {d?.pendingRestart && (
        <p className="dc-lan-note dc-lan-note--restart" role="status">
          <Icon name="restart_alt" /> {RESTART_NOTICE}
        </p>
      )}

      {view.phase === 'loading' && <p className="dc-lan-note">در حال بارگذاری…</p>}
      {view.phase === 'unknown' && (
        <p className="dc-lan-note" role="status">
          وضعیت حالت مطب در دسترس نیست؛ وضعیت سرور را بررسی کنید.
        </p>
      )}

      {d && (
        <form className="dc-lan-form" onSubmit={save}>
          <label className="dc-lan-toggle">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              disabled={busy}
            />
            فعال‌سازی دسترسی از Wi-Fi مطب
          </label>
          {enabled && (
            <label className="dc-lan-port">
              <span>پورت</span>
              <input
                className="dc-input"
                type="number"
                min="1"
                max="65535"
                step="1"
                aria-label="پورت حالت مطب"
                dir="ltr"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                disabled={busy}
              />
            </label>
          )}
          <button type="submit" className="dc-btn dc-btn--primary" disabled={busy}>
            ذخیره
          </button>
        </form>
      )}

      {urls.length > 0 && (
        <div className="dc-lan-urls">
          {urls.map((url) => (
            <div key={url} className="dc-lan-url">
              {qrCodes[url] && (
                <img className="dc-lan-qr" src={qrCodes[url]} alt={`QR ${url}`} width={220} height={220} />
              )}
              <bdi dir="ltr">{url}</bdi>
            </div>
          ))}
          <p className="dc-lan-qr-caption">{QR_CAPTION}</p>
        </div>
      )}
    </section>
  );
}
