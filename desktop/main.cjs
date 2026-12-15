// دنت‌کلینیک — Electron main process.
//
// Runs the existing Express backend as a child process (using Electron's own
// embedded Node via ELECTRON_RUN_AS_NODE, so the user machine needs no Node
// install), binds it to a dynamically-chosen port on 127.0.0.1 ONLY, waits for
// /api/health, then loads the built SPA that the backend itself serves from
// frontend/dist. All clinic data lives under app.getPath('userData')/data
// (DENTCLINIC_DATA_DIR) so app updates never touch it.
//
// Security posture (per the desktop-security review):
// contextIsolation on, nodeIntegration off, sandbox on, no preload API
// surface, navigation locked to this instance's origin, external http(s)
// links open in the default browser, application menu removed.

const { app, BrowserWindow, Menu, dialog, shell, safeStorage } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const { startNotifierAgent } = require('./notifier.cjs');
const { ensureBackupKey } = require('./keyEscrow.cjs');
const { parseClinicLanConfig, resolveLanPort } = require('./clinicLan.cjs');

const PRODUCT_TITLE = 'دستیار پزشکی';

// ---- paths: dev (repo) vs packaged (resources/) -------------------------
const isDev = !app.isPackaged;
const appRoot = isDev ? app.getAppPath() : process.resourcesPath;
const backendDir = path.join(appRoot, 'backend');
const serverJs = path.join(backendDir, 'src', 'server.js');
const userDataDir = app.getPath('userData');
const dataDir = process.env.DENTCLINIC_DATA_DIR || path.join(userDataDir, 'data');
const logDir = path.join(userDataDir, 'logs');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(logDir, { recursive: true });
const backendLogPath = path.join(logDir, 'backend.log');

// ---- single instance ----------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  return;
}
app.on('second-instance', () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

// ---- helpers ------------------------------------------------------------
// Ask the OS for a free port on loopback only. Never kills anything.
function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

// Pre-bind probe for clinic-LAN mode: can ANY process listen on 0.0.0.0:port
// right now? Listens then closes immediately — it never kills anything and
// never keeps the port (the backend child takes it moments later). Resolves
// false on any error (EADDRINUSE is the expected one: usually an orphaned
// backend from a crashed session still holding the port).
function probeLanPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '0.0.0.0', () => srv.close(() => resolve(true)));
  });
}

// Poll the backend's unauthenticated health endpoint until it answers.
async function waitForOrigin(origin, timeoutMs) {
  const startedAt = Date.now();
  for (;;) {
    try {
      const res = await fetch(`${origin}/api/health`);
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    if (Date.now() - startedAt > timeoutMs) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
}

let backendChild = null;
let mainWindow = null;
let notifierAgent = null;

// ---- backup encryption key (Backup-C, S14 + escrow hardening, 2026-11-01) --
// The escrow algorithm itself (env override → encrypted .enc via safeStorage
// → legacy plaintext migration → plaintext fallback) now lives in
// ./keyEscrow.cjs: a pure, dependency-injected extraction of the block that
// used to sit here, unit-tested per RULES.md backlog item 5. The
// storage-mode/portability documentation moved with the code. These two
// paths stay in this file because the one-time reveal dialog in boot()
// embeds them in its message text; boot() passes them into ensureBackupKey()
// so the escrow and the dialog can never disagree about where the key lives.
const backupKeyEncPath = path.join(userDataDir, 'backup.key.enc');
const backupKeyPath = path.join(userDataDir, 'backup.key');

// Per-boot random secret for the backend's /api/desktop channel — passed to
// the child via its environment ONLY. The shell uses it to fetch pending
// clinical reminders (ids/kinds, never patient data) and report outcomes.
const desktopSecret = crypto.randomUUID();

// ---- AI assistant provider wiring (M3, owner request 2026-11-02) ---------
// The chosen LLM setup lives in userData/assistant.json so the desktop shell
// can configure the backend WITHOUT machine-level env vars (the owner edits
// one small file to switch providers):
//   { "baseUrl": "http://127.0.0.1:11434/v1", "model": "qwen2.5:7b-instruct",
//     "apiKey": "local-ollama",
//     "autostartOllama": { "exe": "E:\\Ollama\\ollama.exe",
//                          "modelsDir": "E:\\OllamaModels\\models" } }
// When autostartOllama is present and 127.0.0.1:11434 is not answering, this
// shell spawns `ollama serve` itself (hidden) with OLLAMA_MODELS plus
// GGML_VK_VISIBLE_DEVICES/CUDA_VISIBLE_DEVICES=-1: the GTX 1050's Vulkan
// backend crashes the model runner ("device lost"), so CPU-only is
// DELIBERATE on this machine. Local 7B inference is slower than cloud — the
// generous ASSISTANT_LLM_TIMEOUT_MS below accounts for that.
function loadAssistantConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(userDataDir, 'assistant.json'), 'utf8'));
    if (raw && typeof raw.baseUrl === 'string' && typeof raw.model === 'string') return raw;
  } catch {
    /* absent/malformed — assistant stays unconfigured (local-first) */
  }
  return null;
}

// «حالت مطب» (clinic-LAN, M11 WS2): the admin toggle in Settings (backend PUT
// /api/clinic-lan) persists {enabled, port} into <DENTCLINIC_DATA_DIR>/
// clinic-lan.json — the SAME dataDir this shell passes to the backend child.
// Parsing lives in ./clinicLan.cjs (pure, unit-tested): corrupt/missing →
// null → the mode simply stays off; a hand-mangled file never bricks boot.
// Applying the toggle is RESTART-BASED by owner decision (no IPC, the preload
// stays empty): this shell reads the file once per boot in boot() below.
function loadClinicLanConfig() {
  try {
    return parseClinicLanConfig(fs.readFileSync(path.join(dataDir, 'clinic-lan.json'), 'utf8'));
  } catch {
    return null; /* absent — mode never configured */
  }
}

async function probeOllama() {
  try {
    const res = await fetch('http://127.0.0.1:11434/api/tags');
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureOllamaRunning(cfg) {
  const auto = cfg.autostartOllama;
  if (!auto || !auto.exe || !auto.modelsDir) return;
  for (let i = 0; i < 2; i++) {
    if (await probeOllama()) {
      logMain('assistant-ollama', 'already-running');
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  try {
    fs.statSync(auto.exe);
  } catch {
    logMain('assistant-ollama-exe-missing', auto.exe);
    return;
  }
  logMain('assistant-ollama', 'spawning-serve');
  const child = spawn(auto.exe, ['serve'], {
    env: {
      ...process.env,
      OLLAMA_MODELS: auto.modelsDir,
      GGML_VK_VISIBLE_DEVICES: '-1',
      CUDA_VISIBLE_DEVICES: '-1',
    },
    windowsHide: true,
    stdio: 'ignore',
  });
  child.once('exit', (code) => logMain('assistant-ollama-exited', `code=${code}`));
  for (let i = 0; i < 20; i++) {
    if (await probeOllama()) {
      logMain('assistant-ollama', 'ready');
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  logMain('assistant-ollama', 'timeout-probing');
}

// ---- main-process lifecycle log (tiny append-only; explains every exit) --
const mainLogPath = path.join(logDir, 'main.log');
function logMain(event, extra) {
  try {
    fs.appendFileSync(mainLogPath, `${new Date().toISOString()} ${event}${extra ? ` :: ${extra}` : ''}\n`);
  } catch {
    /* logging must never break the app */
  }
}

// ---- backend lifecycle --------------------------------------------------
function startBackend(port, backupKey, assistantCfg, host = '127.0.0.1') {
  const logStream = fs.createWriteStream(backendLogPath, { flags: 'a' });
  logStream.write(`\n===== ${new Date().toISOString()} boot (pid ${process.pid}) =====\n`);

  // The backend runs under Electron's embedded Node — no system Node needed.
  // The backup master key rides in the child's environment ONLY: it is never
  // logged, and the log stream below expects NO credentials of any kind in
  // the child's output (the first-boot admin password is delivered through
  // initial-admin-credential.txt next to the database, never stdout).
  // Assistant env: ONLY the non-secret provider coordinates + a long local
  // timeout when ollama is autostarted (CPU 7B drafts can take a minute+);
  // apiKey may be a placeholder for keyless local endpoints.
  // `host` is '0.0.0.0' ONLY in clinic-LAN mode (see boot()); FRONTEND_ORIGIN
  // stays the loopback origin of the same port either way — the Electron
  // window itself keeps loading 127.0.0.1, so origin checks are untouched.
  backendChild = spawn(process.execPath, [serverJs], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_NO_ATTACH_CONSOLE: '1',
      PORT: String(port),
      HOST: host,
      DENTCLINIC_DATA_DIR: dataDir,
      FRONTEND_ORIGIN: `http://127.0.0.1:${port}`,
      DESKTOP_NOTIFIER_SECRET: desktopSecret,
      BACKUP_ENCRYPTION_KEY: backupKey,
      ...(assistantCfg
        ? {
            ASSISTANT_LLM_BASE_URL: assistantCfg.baseUrl,
            ASSISTANT_LLM_MODEL: assistantCfg.model,
            ASSISTANT_LLM_API_KEY: assistantCfg.apiKey || 'local-ollama',
            ...(assistantCfg.autostartOllama ? { ASSISTANT_LLM_TIMEOUT_MS: '240000' } : {}),
          }
        : {}),
    },
    cwd: backendDir,
    // stdin is a PIPE on purpose: it is the child's lifeline. The backend
    // never reads commands from it — when this shell exits on ANY path
    // (graceful quit, or a force-kill that also closes our pipe handle), the
    // child sees EOF and runs its clean shutdown (server.close + WAL
    // checkpoint, see backend/src/server.js) instead of surviving as an
    // orphan holding the clinic DB and the LAN port.
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const capture = (chunk) => {
    // Diagnostics only — by design nothing secret can appear here (see the
    // comment above); if a future backend change ever prints a credential,
    // this persistent log is where it would land, so the invariant matters.
    logStream.write(chunk.toString('utf8'));
  };
  backendChild.stdout.on('data', capture);
  backendChild.stderr.on('data', capture);
  backendChild.once('close', (code) => {
    logStream.write(`===== backend exited (code ${code}) =====\n`);
    logStream.end();
    logMain('backend-child-closed', `code=${code} quitting=${!!app.isQuitting}`);
    if (backendChild && !app.isQuitting) {
      dialog.showErrorBox(
        PRODUCT_TITLE,
        `سرویس محلی برنامه به‌طور غیرمنتظره متوقف شد (کد ${code}).\n` +
          `گزارش خطا: ${backendLogPath}\n` +
          'برنامه بسته می‌شود؛ دوباره اجرا کنید.'
      );
      app.isQuitting = true;
      app.quit();
    }
  });
  return backendChild;
}

function stopBackend() {
  if (!backendChild || backendChild.exitCode !== null) return;
  app.isQuitting = true; // suppress the unexpected-exit error path
  // Graceful first: ending our side of the stdin lifeline asks the child to
  // close the server and checkpoint the WAL on its own (server.js). The hard
  // kill stays only as the fallback after the grace window, so a hung child
  // can never outlive this shell — and a healthy one is never terminated
  // mid-write again.
  const child = backendChild;
  const killTimer = setTimeout(() => {
    if (child.exitCode === null) child.kill();
  }, 5000);
  killTimer.unref(); // the fallback timer must not hold the shell open itself
  child.once('close', () => clearTimeout(killTimer));
  child.stdin.end();
}

// ---- window -------------------------------------------------------------
function createWindow(origin) {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    show: false,
    title: PRODUCT_TITLE,
    autoHideMenuBar: true,
    backgroundColor: '#f4f7f8',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  Menu.setApplicationMenu(null);
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadURL(`${origin}/`);

  // Navigation is restricted to this instance's own origin; anything else is
  // cancelled (renderer reload of same origin stays allowed).
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${origin}/`)) event.preventDefault();
  });
  // No child windows; external http(s) links go to the default browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(`${origin}/`)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('render-process-gone', () => {
    if (!mainWindow.isDestroyed()) mainWindow.reload();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ---- boot ---------------------------------------------------------------
async function boot() {
  logMain('boot-start', `dev=${isDev} backend=${backendDir}`);
  // Windows toast identity: without an explicit AppUserModelId the OS may
  // refuse or misattribute Electron notifications.
  app.setAppUserModelId(isDev ? process.execPath : 'ir.dentclinic.desktop');
  if (!fs.existsSync(serverJs)) {
    dialog.showErrorBox(PRODUCT_TITLE, 'فایل‌های برنامه کامل نیستند (server.js یافت نشد).');
    app.quit();
    return;
  }
  // First boot with an empty profile? seed.js will create the admin account
  // and deliver its one-time password to initial-admin-credential.txt next to
  // the database — surfaced to the owner after the window opens.
  const firstBoot = !fs.existsSync(path.join(dataDir, 'dentclinic.db'));
  const backupKey = ensureBackupKey({
    userDataDir,
    encPath: backupKeyEncPath,
    plainPath: backupKeyPath,
    env: process.env,
    fs,
    safeStorage,
    crypto,
    log: logMain,
  });
  logMain('backup-key-ready', `source=${backupKey.source} created=${!!backupKey.created} migrated=${!!backupKey.migrated}`);

  // «حالت مطب» (clinic LAN): the saved toggle decides where the backend binds.
  // Normal path (default): loopback + a random free port — the clinic API is
  // reachable from THIS machine only. With clinic-lan.json enabled and the env
  // kill-switch off, the backend instead binds 0.0.0.0 on the FIXED port
  // (DC_CLINIC_LAN_PORT → saved port → 8800, resolved by clinicLan.cjs), so
  // patients on the clinic Wi-Fi can open /portal on their phones. The
  // Electron window keeps loading the loopback origin of that same port.
  // If the fixed port is taken (usually an orphaned backend from a crashed
  // session), we warn in Persian and FALL BACK to the normal loopback path —
  // the app stays usable on this machine either way.
  let port;
  let host = '127.0.0.1';
  const lanCfg = loadClinicLanConfig();
  if (lanCfg?.enabled === true) {
    if (process.env.DC_CLINIC_LAN_DISABLED === '1') {
      logMain('lan-mode-disabled-by-env');
    } else {
      const lanPort = resolveLanPort({ saved: lanCfg, envPort: process.env.DC_CLINIC_LAN_PORT });
      if (await probeLanPortFree(lanPort)) {
        port = lanPort;
        host = '0.0.0.0';
        logMain('lan-mode-enabled', `port=${lanPort}`);
      } else {
        logMain('lan-mode-bind-failed', `port=${lanPort}`);
        dialog.showMessageBoxSync({
          type: 'warning',
          title: PRODUCT_TITLE,
          message: `پورت ${lanPort} برای حالت مطب اشغال است؛ احتمالاً پروسهٔ قبلی برنامه هنوز به‌طور کامل بسته نشده است.`,
          detail:
            'فعلاً برنامه فقط روی همین رایانه در دسترس است.\n' +
            'برای فعال‌شدن دسترسی از Wi-Fi مطب، برنامه را ببندید، مطمئن شوید پروسهٔ قبلی بسته شده است ' +
            '(در صورت نیاز از «Task Manager» ویندوز) و دوباره برنامه را باز کنید.',
        });
      }
    }
  }
  if (port === undefined) {
    port = await pickFreePort();
    logMain('picked-port', String(port));
  }
  const origin = `http://127.0.0.1:${port}`;
  // Local LLM first (if configured): the backend needs it answering by the
  // time the user opens an assistant surface.
  const assistantCfg = loadAssistantConfig();
  if (assistantCfg) await ensureOllamaRunning(assistantCfg);
  startBackend(port, backupKey.key, assistantCfg, host);

  const ready = await waitForOrigin(origin, 30000);
  logMain('health-check', ready ? 'ok' : 'timeout');
  if (!ready) {
    stopBackend();
    dialog.showErrorBox(
      PRODUCT_TITLE,
      'راه‌اندازی سرویس محلی برنامه بیش از ۳۰ ثانیه طول کشید و ناکام ماند.\n' +
        `گزارش فنی: ${backendLogPath}\n` +
        'یک‌بار دیگر برنامه را اجرا کنید؛ اگر تکرار شد، این فایل را برای پشتیبانی بفرستید.'
    );
    app.quit();
    return;
  }

  createWindow(origin);

  // Clinical reminder agent: polls the backend's secret-gated channel and
  // raises OS notifications from THIS process, so reminders keep flowing
  // while the window is minimized or on another page. Generic titles only —
  // patient details appear inside the app after login.
  notifierAgent = startNotifierAgent({
    origin,
    secret: desktopSecret,
    getWindow: () => mainWindow,
    log: (msg) => logMain('notifier', String(msg)),
  });
  logMain('notifier-started', `supported=${notifierAgent.status.supported} poll=${process.env.DC_DESKTOP_POLL_MS || 30000}`);

  // Backup-C (S14) + escrow: shown ONCE — on creation or on the legacy→DPAPI
  // migration run — and states the portability truth of the new storage mode.
  if (backupKey.created || backupKey.migrated) {
    const encrypted = backupKey.source === 'safe-storage';
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: PRODUCT_TITLE,
      message: encrypted
        ? (backupKey.migrated ? 'کلید رمزنگاری نسخهٔ پشتیبان به حالت امن ارتقا یافت' : 'کلید رمزنگاری نسخهٔ پشتیبان ساخته شد')
        : 'کلید رمزنگاری نسخهٔ پشتیبان ساخته شد (حالت ذخیرهٔ ساده)',
      detail:
        `نسخه‌های پشتیبانی که این برنامه می‌سازد با کلید رمزنگاری محافظت می‌شوند.\n\n` +
        (encrypted
          ? `کلید به‌صورت رمزشده با حساب کاربری ویندوز شما ذخیره می‌شود (${backupKeyEncPath}) و فقط همین برنامه روی همین حساب می‌تواند آن را بخواند.\n` +
            'به همین دلیل، کپی‌کردن فایل به کامپیوتر دیگر بی‌فایده است — برای بازیابی در جای دیگر «خودِ مقدار کلید» لازم است.\n\n'
          : `ذخیرهٔ رمزشدهٔ سیستم (DPAPI) در این دستگاه در دسترس نبود؛ کلید به‌صورت فایل ساده ذخیره شد:\n${backupKeyPath}\n\n`) +
        `مقدار کلید (این متن فقط همین یک‌بار نمایش داده می‌شود — آن را کپی و در جای مطمئنِ خارج از این کامپیوتر نگه دارید):\n\n${backupKey.key}\n\n` +
        'اگر این مقدار را گم کنید، هیچ نسخهٔ پشتیبان رمزنگاری‌شده‌ای قابل بازیابی نخواهد بود.',
      buttons: ['کپی کردم و متوجه شدم'],
    });
    logMain(encrypted ? 'backup-key-revealed-once' : 'backup-key-revealed-once-plaintext-mode');
  }

  // First boot: the admin credential is read from seed.js's one-time FILE
  // (next to the database) — never parsed out of the child's logs, which
  // persist on disk. The file is deleted the moment the owner acknowledges
  // the dialog, so the secret lives on screen exactly once.
  if (firstBoot) {
    const credPath = path.join(dataDir, 'initial-admin-credential.txt');
    try {
      const password = fs.readFileSync(credPath, 'utf8').trim();
      if (password) {
        await dialog.showMessageBox(mainWindow, {
          type: 'info',
          title: PRODUCT_TITLE,
          message: 'حساب مدیر ساخته شد',
          detail:
            `نام کاربری: admin\nرمز عبور: ${password}\n\n` +
            'این رمز فقط همین‌بار نمایش داده می‌شود و فایل آن حذف می‌شود. ' +
            'همین حالا از منوی «کاربران و دسترسی» یا بخش تنظیمات آن را به رمز خودتان تغییر کنید.',
          buttons: ['متوجه شدم'],
        });
        fs.rmSync(credPath, { force: true });
        logMain('initial-admin-credential-shown-and-deleted');
      }
    } catch {
      // No credential file — not a seeded first boot (or already consumed).
      logMain('initial-admin-credential-absent');
    }
  }
}

app.whenReady().then(boot);

app.on('window-all-closed', () => {
  logMain('window-all-closed');
  if (notifierAgent) notifierAgent.stop();
  stopBackend();
  app.quit();
});

app.on('before-quit', (event) => {
  if (!app.isQuitting) {
    logMain('before-quit');
    if (notifierAgent) notifierAgent.stop();
    stopBackend();
  }
});

app.on('quit', () => {
  logMain('quit');
});
