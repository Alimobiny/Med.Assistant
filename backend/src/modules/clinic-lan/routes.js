import { Router } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requireAuth, requireModule } from '../../middleware/auth.js';
import { dataDir } from '../../utils/dataDir.js';

// «حالت مطب (Wi-Fi)» (M11 WS2) — clinic-LAN mode: the admin toggle that makes
// the SAME backend reachable from the clinic's Wi-Fi network so patients can
// open the portal (/portal) on their phones. The state lives in ONE small
// file — <DENTCLINIC_DATA_DIR>/clinic-lan.json {enabled, port} (0600) — which
// the desktop shell reads at boot (desktop/main.cjs): when enabled it spawns
// the backend child bound to 0.0.0.0 on the FIXED port instead of the normal
// loopback + random port. The change therefore applies on the NEXT app start
// (owner decision: restart-based, no IPC — the desktop preload stays empty on
// purpose).
//
// SECURITY / امنیت:
// LAN mode exposes the staff API to the clinic Wi-Fi network — the Settings
// card must keep warning about that. Everything still requires authentication
// (staff cookies + CSRF, the portal's own dc_pat cookies): this toggle changes
// WHERE the server listens, not WHO may talk to it. It is intended for the
// clinic's own LAN ONLY — never port-forward it to the internet and never
// leave it open on the router's WAN side; remote access is the future cloud
// version's job.
// WHO may call what (M11.2): the READ (GET /) is the clinic's NETWORK STATUS,
// not clinical data — any staff role with patients view may fetch it (the
// printed access-code sheet PortalCodePrint.jsx needs exactly this to draw
// the portal QR, and the code issuer is usually a DOCTOR, not the admin). The
// WRITE (PUT /) stays admin-only exactly as before.
// خواندن وضعیت (GET) برای هر نقشی با دسترسی «دیدن بیماران» است؛ فقط مدیر
// مطب می‌تواند آن را تغییر دهد (PUT).
// حالت مطب یعنی برنامه در Wi-Fi مطب قابل دسترس می‌شود؛ همهٔ مسیرها همچنان
// نیاز به ورود دارند. این حالت فقط برای شبکهٔ داخلی مطب است — هرگز به
// اینترنت وصل نشود یا روی مودم باز (port-forward) نگه داشته نشود.
// DC_CLINIC_LAN_DISABLED=1 (env) is the hard kill-switch: the file's enabled
// flag is then ignored entirely (the exact-'1' semantics of
// DC_NOTIFIER_DISABLED / DC_AUTO_BACKUP_DISABLED).
//
// No SQL here — the module is fs-only, so there is no queries.js (the sms
// module layout minus the SQL half). The HTTP server itself is untouched:
// it already honors HOST/PORT (src/server.js).

const CONFIG_FILENAME = 'clinic-lan.json';
const DEFAULT_LAN_PORT = 8800;

const router = Router();

// The backup.js/sms.js requireAdmin idiom: authenticate first (401 when signed
// out), then the admin persona only (403 for every other role, doctor
// included). Since M11.2 this guards the WRITE surface (PUT) only — the read
// moved to the patients-view grant on the GET route below.
function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'فقط مدیر مطب می‌تواند تنظیمات حالت مطب را ببیند یا تغییر دهد.' });
    }
    next();
  });
}

const configPath = () => path.join(dataDir, CONFIG_FILENAME);

// Tolerant parse: missing/corrupt/out-of-shape → null (GET must never 500 on
// a hand-edited file). A well-formed file is {enabled: boolean, port?: int
// 1..65535}; the desktop's parseClinicLanConfig (desktop/clinicLan.cjs) keeps
// the SAME contract so the two readers can never disagree.
function readSaved() {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.enabled !== 'boolean') return null;
    if (raw.port === undefined) return { enabled: raw.enabled };
    if (typeof raw.port !== 'number' || !Number.isInteger(raw.port) || raw.port < 1 || raw.port > 65535) return null;
    return { enabled: raw.enabled, port: raw.port };
  } catch {
    return null; // ENOENT (never configured) or corrupt JSON — the same honest answer
  }
}

// DC_CLINIC_LAN_PORT when it is a usable port int (validateEnv already warned
// about junk at boot; the PUT default chain still needs the raw truth).
function envLanPort() {
  const n = Number(process.env.DC_CLINIC_LAN_PORT);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : undefined;
}

const lanKilledByEnv = () => process.env.DC_CLINIC_LAN_DISABLED === '1';

// This process is LAN-bound RIGHT NOW when HOST is unset (bind-all — the
// dev/Docker default) or explicitly 0.0.0.0. The desktop's normal loopback run
// sets HOST=127.0.0.1 → lanActive:false even with the file enabled, and
// pendingRestart says the rest («برای اعمال، اپ را ری‌استارت کنید»).
const lanBoundNow = () => {
  const host = process.env.HOST || '';
  return host === '' || host === '0.0.0.0';
};

// http://<lan-ip>:<port>/portal for every non-internal IPv4 address — what a
// phone on the clinic Wi-Fi can type or scan. Deduplicated (a NIC can be
// listed twice). Only computed while lanActive: a loopback process must never
// advertise addresses it is not actually serving.
function lanUrls(port) {
  const urls = new Set();
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const ni of addrs || []) {
      if ((ni.family === 'IPv4' || ni.family === 4) && !ni.internal) {
        urls.add(`http://${ni.address}:${port}/portal`);
      }
    }
  }
  return [...urls];
}

// The GET payload — and the PUT answer, so the Settings card refreshes
// atomically from one shape. `saved` is the file's content (null when
// absent/corrupt); `effective` is what THIS process is actually doing.
function buildPayload() {
  const saved = readSaved();
  const killed = lanKilledByEnv();
  const host = process.env.HOST || '(all interfaces)';
  // What listen() really uses — server.js's own default applies when PORT is
  // unset in the environment (Number(undefined) is NaN, not a port).
  const port = Number(process.env.PORT) || 4000;
  const lanActive = !killed && lanBoundNow() && saved?.enabled === true;
  // pendingRestart = a restart would bring the running process in line with
  // the saved file. With the env kill-switch on, a restart changes nothing —
  // disabledByEnv is the honest flag then, not a bogus "restart pending".
  // (The third imaginable case — "saved disabled while lanActive" — cannot
  // exist: lanActive is computed FROM saved.enabled in the same payload.)
  let pendingRestart = false;
  if (!killed) {
    if (saved?.enabled === true && !lanActive) {
      pendingRestart = true; // enabled saved, but this process is not LAN-bound (or on another port)
    } else if (lanActive && saved.port !== undefined && saved.port !== port) {
      pendingRestart = true; // enabled saved on a DIFFERENT port than this process runs on
    }
  }
  return {
    saved,
    effective: { lanActive, host, port },
    urls: lanActive ? lanUrls(port) : [],
    disabledByEnv: killed,
    pendingRestart,
  };
}

// M11.2: the READ surface — requireAuth semantics + the patients view grant
// in one guard (requireModule authenticates first: 401 when signed out, then
// 403 without the grant; the encounters.js idiom). The payload is network
// status only (is the LAN live, which portal URL a printed QR should carry) —
// never clinical data — which is why a doctor issuing an access code may read
// it while still being barred from the PUT below.
router.get('/', requireModule('patients', 'view'), (req, res) => {
  res.json(buildPayload());
});

// The one write surface: PUT {enabled: boolean, port?: int 1..65535}.
// Disabling is PUT {enabled:false} — one method, one shape, no DELETE. The
// answer is the fresh GET payload.
router.put('/', requireAdmin, (req, res) => {
  const body = req.body || {};
  if (typeof body.enabled !== 'boolean') {
    return res.status(400).json({ error: 'مقدار enabled باید true یا false باشد.' });
  }
  let port;
  if (body.port === undefined || body.port === null || body.port === '') {
    // Default chain: the previously saved port (flipping the toggle keeps the
    // chosen port), then DC_CLINIC_LAN_PORT, then 8800.
    port = readSaved()?.port ?? envLanPort() ?? DEFAULT_LAN_PORT;
  } else {
    if (typeof body.port !== 'number' && typeof body.port !== 'string') {
      return res.status(400).json({ error: 'پورت باید عددی صحیح بین ۱ تا ۶۵۵۳۵ باشد.' });
    }
    port = Number(body.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return res.status(400).json({ error: 'پورت باید عددی صحیح بین ۱ تا ۶۵۵۳۵ باشد.' });
    }
  }
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(configPath(), `${JSON.stringify({ enabled: body.enabled, port }, null, 2)}\n`, { mode: 0o600 });
    try {
      fs.chmodSync(configPath(), 0o600); // best effort — meaningful on POSIX
    } catch {
      /* Windows: mode-on-create is the best available */
    }
  } catch {
    return res.status(500).json({ error: 'نوشتن تنظیمات حالت مطب ناموفق بود.' });
  }
  res.json(buildPayload());
});

export default router;
