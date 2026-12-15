import fs from 'node:fs';
import path from 'node:path';

// Architectural finding #7: the backend read 24 environment variables from 10
// different files with no inventory and no boot-time validation. A typo'd
// value (PORT=40O0, ASSISTANT_LLM_TIMEOUT_MS=240OOO) used to surface as a
// confusing runtime failure far from the cause — or worse, never surface at
// all (readers silently fall back to defaults, e.g. `Number(x) || 30`).
//
// Doctrine of this module:
//
//   1. ONE frozen inventory. Every env var any src/ module reads today is
//      declared here with kind, default and a one-line effect description.
//      A new env var that skips this table is a code-review miss (the table
//      is the grep target for "where is X configured?").
//   2. Validate at boot, warn loudly, crash almost never. server.js calls
//      validateEnv() before anything else and owns process.exit — this module
//      is PURE: it returns { fatal, warnings, values } and never prints,
//      never throws, never exits, so tests can drive every branch directly.
//   3. FATAL is reserved for misconfigurations where the process cannot do
//      its job AND the failure would otherwise be silent or misleading:
//        - PORT set but not an integer 1..65535 — app.listen() would treat a
//          non-numeric string as a Unix socket path and "succeed" wrongly.
//        - DB_PATH pointing at an existing directory — node:sqlite would
//          throw a bare EISDIR mid-import with no hint of the cause.
//      Everything else degrades to a warning + the default the runtime was
//      already silently applying. Malformed ASSISTANT_LLM_BASE_URL, weak
//      JWT_SECRET, missing COOKIE_SECURE in production: warnings — the
//      corresponding feature disables itself; the clinic keeps running.
//   4. Secrets (kind 'secret') are NEVER included in any message — only the
//      variable's name. Same contract as test/secret-logging-s14.test.js.
//   5. `values` reports what the runtime will ACTUALLY use per var (defaults
//      applied, ints coerced, bools parsed) — the inventory describes real
//      reader behavior, never an idealized one. Notably: bools are true ONLY
//      on the exact string '1' because every reader today is `=== '1'`; a
//      value of 'true'/'yes'/'on' is a probable operator mistake and gets a
//      warning instead of a silent false.
//
// app.js must NOT import this module: the request path stays clean and test
// helpers keep booting app.js without boot warnings firing. Only server.js
// (the process entry) consumes the validator.

// Per-var truth tables that the generic coercers below cannot express:
//
//   - DC_NOTIFIER_INTERVAL_MS: the scheduler clamps below-min values with
//     Math.max(MIN_INTERVAL_MS, n) instead of discarding them — so a
//     below-min value RESOLVES to the clamp, not the default.
//   - ASSISTANT_LLM_JSON_MODE is an inverted flag: only the exact '0' turns
//     JSON mode OFF; every other value (including unset) leaves it ON.
const CLAMPED_BELOW_MIN = new Set(['DC_NOTIFIER_INTERVAL_MS']);
const RAW_BELOW_MIN = new Set(['ASSISTANT_LLM_TIMEOUT_MS']); // provider passes it to setTimeout verbatim — an immediate abort
const INVERTED_BOOL = new Set(['ASSISTANT_LLM_JSON_MODE']);

// The single inventory of every environment variable the backend reads.
// kind: 'string' | 'int' | 'bool' | 'secret'
// fatal: true  -> an INVALID value of this var is a boot-stopping error
//         false/absent -> invalid/missing falls back with a warning at most
const ENV_INVENTORY = Object.freeze([
  // --- process/network ----------------------------------------------------
  { name: 'PORT', kind: 'int', default: 4000, min: 1, max: 65535, fatal: true,
    description: 'Listen port; invalid (non-int/out-of-range) is fatal because listen() would misread it as a socket path.' },
  { name: 'HOST', kind: 'string',
    description: 'Bind address; unset binds all interfaces. Desktop sets 127.0.0.1.' },
  { name: 'NODE_ENV', kind: 'string',
    description: "Only 'production' changes behavior (drives the COOKIE_SECURE boot warning)." },
  { name: 'FRONTEND_ORIGIN', kind: 'string', default: 'http://localhost:5173',
    description: 'Allowed CORS origin for the browser app (credentials: true).' },
  { name: 'COOKIE_SECURE', kind: 'bool', default: false,
    description: 'Secure session cookies; set 1 only behind TLS. Dev/plain-http keeps 0 or cookies are dropped.' },
  // «حالت مطب» (clinic-LAN, M11 WS2) — the desktop shell reads DC_CLINIC_LAN_PORT
  // to spawn the backend child on 0.0.0.0:<port> when clinic-lan.json has
  // enabled:true; the backend itself only reports the live state through
  // /api/clinic-lan (PUT's default port chain also reads the env value).
  { name: 'DC_CLINIC_LAN_PORT', kind: 'int', default: 8800, min: 1, max: 65535,
    description: "Fixed port for clinic-LAN mode when enabled — the desktop shell reads it to spawn the backend child; the backend reports it via /api/clinic-lan. Warning-only: invalid reverts to 8800." },
  { name: 'DC_CLINIC_LAN_DISABLED', kind: 'bool', default: false,
    description: "Hard kill-switch for clinic-LAN mode (only exact '1' disables — mirrors DC_NOTIFIER_DISABLED/DC_AUTO_BACKUP_DISABLED): clinic-lan.json's enabled flag is then ignored and /api/clinic-lan reports disabledByEnv." },

  // --- storage ------------------------------------------------------------
  { name: 'DENTCLINIC_DATA_DIR', kind: 'string',
    description: 'Writable data root (db, uploads, jwt.secret). Default: repo backend/data. Desktop points at userData/data.' },
  { name: 'DB_PATH', kind: 'string', fatal: true,
    description: 'SQLite file path; default <dataDir>/dentclinic.db. Pointing at a DIRECTORY is fatal (EISDIR at first open).' },

  // --- auth ---------------------------------------------------------------
  { name: 'AUTH_ACCESS_MINUTES', kind: 'int', default: 30, min: 1,
    description: 'Access-token TTL in minutes; invalid/<=0 silently reverts to 30 today.' },
  { name: 'AUTH_REFRESH_DAYS', kind: 'int', default: 30, min: 1,
    description: 'Refresh-token TTL in days; invalid/<=0 silently reverts to 30 today.' },
  { name: 'JWT_SECRET', kind: 'secret',
    description: 'JWT signing secret (>=16 chars to be honored); otherwise auto-generated once into data/jwt.secret (0600).' },

  // --- backup -------------------------------------------------------------
  { name: 'BACKUP_ENCRYPTION_KEY', kind: 'secret',
    description: 'Master key for encrypted exports — exactly 64 hex chars (32 bytes). Unset = encrypted backups disabled; wrong shape throws at export time.' },
  { name: 'DC_AUTO_BACKUP_DISABLED', kind: 'bool', default: false,
    description: '1 creates no scheduled-backup timer at all (manual export/restore routes stay up).' },
  { name: 'DC_AUTO_BACKUP_HOUR', kind: 'int', default: 3, min: 0, max: 23,
    description: 'Local wall-clock hour (0-23) the daily automatic backup runs at; invalid/out-of-range reverts to 3.' },
  { name: 'DC_AUTO_BACKUP_KEEP', kind: 'int', default: 7, min: 1, max: 90,
    description: 'Automatic .dcbak archives kept in data/auto-backups; rotation deletes the oldest beyond this. Invalid/out-of-range reverts to 7.' },

  // --- desktop integration --------------------------------------------------
  { name: 'DESKTOP_NOTIFIER_SECRET', kind: 'secret',
    description: 'Shared secret for desktop-agent notifier endpoints (x-desktop-secret). Unset = those routes answer 404.' },
  { name: 'DC_NOTIFIER_CLOCK_FILE', kind: 'string',
    description: 'JSON {"now": "..."} wall-clock override for deterministic e2e runs; file may legitimately appear AFTER boot, so existence is not checked.' },

  // --- notifier scheduler ---------------------------------------------------
  { name: 'DC_NOTIFIER_INTERVAL_MS', kind: 'int', default: 60000, min: 5000,
    description: 'Reminder scan interval; the scheduler clamps below 5000 rather than discarding.' },
  { name: 'DC_NOTIFIER_DISABLED', kind: 'bool', default: false,
    description: '1 disables the in-process reminder scheduler entirely (routes stay up).' },
  { name: 'DC_FOLLOWUP_PLANS_DISABLED', kind: 'bool', default: false,
    description: '1 skips follow-up plan materialization while keeping reminder scans.' },

  // --- platform knobs -------------------------------------------------------
  { name: 'DC_TRUST_PROXY', kind: 'bool', default: false,
    description: "1 trusts loopback reverse-proxy headers (X-Forwarded-For) for login rate-limiting. Never set on a desktop/direct run." },
  { name: 'DC_BACKUP_WORKER_TIMEOUT_MS', kind: 'int', default: 600000, min: 1,
    description: 'Export worker hard timeout; invalid/<=0 silently reverts to 10 minutes today.' },
  { name: 'DC_RESTORE_WORKER_TIMEOUT_MS', kind: 'int', default: 600000, min: 1,
    description: 'Restore worker hard timeout (Phase 2: covers the entire run — staging + live table copy + upload swap); unset falls back to DC_BACKUP_WORKER_TIMEOUT_MS, invalid reverts to 10 minutes (restoreWorkerTimeoutMs).' },

  // --- assistant (LLM) ------------------------------------------------------
  { name: 'ASSISTANT_LLM_BASE_URL', kind: 'string',
    description: 'OpenAI-compatible base URL (http/https, no embedded credentials). Malformed => warning + assistant stays disabled, never fatal.' },
  { name: 'ASSISTANT_LLM_MODEL', kind: 'string',
    description: 'Model id passed to chat/completions (e.g. qwen2.5:7b-instruct locally).' },
  { name: 'ASSISTANT_LLM_API_KEY', kind: 'secret',
    description: 'Provider API key; falls back to data/assistant.key file; unset (and no file) = assistant module disabled.' },
  { name: 'ASSISTANT_LLM_TIMEOUT_MS', kind: 'int', default: 60000, min: 1,
    description: 'Per-request timeout; desktop passes 240000 for local CPU inference.' },
  { name: 'ASSISTANT_STT_MODEL', kind: 'string',
    description: 'Speech-to-text model id for /assistant/transcribe (whisper via the same provider); defaults to whisper-large-v3.' },
  { name: 'ASSISTANT_LLM_JSON_MODE', kind: 'bool', default: true,
    description: "Inverted flag: only the exact '0' omits response_format json_object for providers without support." },
  { name: 'ASSISTANT_LLM_ALLOW_PRIVATE', kind: 'bool', default: false,
    description: '1 relaxes the SSRF guard (private-IP/DNS-rebinding checks) — testing or explicit local-network providers only; warned on use.' },

  // --- sms (dormant seam, migration 046) ------------------------------------
  { name: 'SMS_PROVIDER', kind: 'string', default: 'none',
    description: "SMS provider for modules/sms. 'none' is the ONLY supported value today — no provider is connected and nothing is ever sent; any other value logs a boot warning and behaves as none." },
]);

export const ENV_VAR_NAMES = Object.freeze(ENV_INVENTORY.map((v) => v.name));

// Bool truth table of the actual readers: ONLY the exact string '1' is true.
// Values that clearly INTEND true ('true'/'yes'/'on', any case) are ignored by
// the readers, so they get a warning naming the mistake instead of a silent
// false — the operator sees it at boot, not after a confused login fails.
const INTENDED_TRUE = new Set(['true', 'yes', 'on']);

function isSet(raw) {
  return raw !== undefined && String(raw).trim() !== '';
}

// Persian messages. Non-secret offending values may be quoted; secret values
// NEVER appear (doctrine #4).
function warn(name, text) {
  return `هشدار پیکربندی (${name}): ${text}`;
}
function fatalMsg(name, text) {
  return `خطای پیکربندی (${name}): ${text}`;
}

// Validate an env object (default: process.env). Pure: returns
// { fatal: string[], warnings: string[], values: object } — printing and
// process.exit are the CALLER's job (server.js), which keeps this testable.
export function validateEnv(env = process.env) {
  const fatal = [];
  const warnings = [];
  const values = {};

  const pushWarning = (name, text) => warnings.push(warn(name, text));

  for (const spec of ENV_INVENTORY) {
    const raw = env[spec.name];
    const set = isSet(raw);
    const trimmed = set ? String(raw).trim() : '';

    // ---- kind: int ----
    if (spec.kind === 'int') {
      if (!set) {
        values[spec.name] = spec.default;
        continue;
      }
      const n = Number(trimmed);
      if (!Number.isFinite(n)) {
        // Readers do `Number(x) || default`-style fallbacks: the default is
        // what the process will really run with. PORT is the one exception —
        // listen() does NOT fall back, it misinterprets; that is fatal.
        if (spec.fatal) {
          fatal.push(fatalMsg(spec.name, `«${trimmed}» عدد معتبری نیست؛ PORT باید عددی صحیح بین ${spec.min} و ${spec.max} باشد. فرایند راه‌اندازی نمی‌شود.`));
        } else {
          pushWarning(spec.name, `«${trimmed}» عدد نیست؛ مقدار پیش‌فرض (${spec.default}) استفاده می‌شود.`);
          values[spec.name] = spec.default;
        }
        continue;
      }
      if (spec.min !== undefined && n < spec.min) {
        if (spec.fatal) {
          fatal.push(fatalMsg(spec.name, `مقدار ${n} خارج از بازهٔ مجاز (${spec.min} تا ${spec.max}) است. فرایند راه‌اندازی نمی‌شود.`));
        } else if (CLAMPED_BELOW_MIN.has(spec.name)) {
          // Truthful resolution: this reader clamps (Math.max), not discards.
          pushWarning(spec.name, `مقدار ${n} کمتر از حداقل (${spec.min}) است و به ${spec.min} محدود می‌شود.`);
          values[spec.name] = spec.min;
        } else if (RAW_BELOW_MIN.has(spec.name)) {
          pushWarning(spec.name, `مقدار ${n} عیناً به timeout داده می‌شود و هر درخواستِ دستیار بلافاصله قطع می‌شود؛ احتمالاً مقدار بزرگ‌تری (${spec.default} یا بیشتر) منظور بوده است.`);
          values[spec.name] = n;
        } else {
          pushWarning(spec.name, `مقدار ${n} کمتر از حداقل مجاز (${spec.min}) است؛ مقدار پیش‌فرض (${spec.default}) استفاده می‌شود.`);
          values[spec.name] = spec.default;
        }
        continue;
      }
      if (spec.max !== undefined && n > spec.max) {
        if (spec.fatal) {
          fatal.push(fatalMsg(spec.name, `مقدار ${n} خارج از بازهٔ مجاز (${spec.min} تا ${spec.max}) است. فرایند راه‌اندازی نمی‌شود.`));
        } else {
          pushWarning(spec.name, `مقدار ${n} بیشتر از حداکثر مجاز (${spec.max}) است؛ مقدار پیش‌فرض (${spec.default}) استفاده می‌شود.`);
          values[spec.name] = spec.default;
        }
        continue;
      }
      if (spec.fatal && !Number.isInteger(n)) {
        fatal.push(fatalMsg(spec.name, `«${trimmed}» عدد صحیح نیست؛ PORT باید عددی صحیح بین ${spec.min} و ${spec.max} باشد. فرایند راه‌اندازی نمی‌شود.`));
        continue;
      }
      values[spec.name] = n;
      continue;
    }

    // ---- kind: bool ----
    if (spec.kind === 'bool') {
      if (INVERTED_BOOL.has(spec.name)) {
        // Only the exact '0' turns these OFF; anything else (even 'true')
        // leaves the default ON — no warning: nothing surprising happens.
        values[spec.name] = set ? trimmed !== '0' : spec.default;
        continue;
      }
      if (!set) {
        values[spec.name] = spec.default;
        continue;
      }
      values[spec.name] = trimmed === '1';
      if (trimmed !== '1' && INTENDED_TRUE.has(trimmed.toLowerCase())) {
        pushWarning(spec.name, `مقدار «${trimmed}» نادیده گرفته می‌شود — کد فقط مقدار دقیق «1» را روشن می‌شناسد. یا «1» بگذارید یا متغیر را حذف کنید.`);
      }
      continue;
    }

    // ---- kind: secret ----
    // The value is NEVER copied into a message (doctrine #4). Shape checks
    // mirror the real readers so the warning states the actual consequence.
    if (spec.kind === 'secret') {
      values[spec.name] = set ? trimmed : undefined;
      if (set && spec.name === 'JWT_SECRET' && trimmed.length < 16) {
        pushWarning(spec.name, 'مقدار تنظیم‌شده کوتاه‌تر از ۱۶ کاراکتر است و نادیده گرفته می‌شود؛ رازِ تولیدشدهٔ خودکار در data/jwt.secret استفاده می‌شود. مقدار عمداً در پیام نمی‌آید.');
      }
      if (set && spec.name === 'BACKUP_ENCRYPTION_KEY' && !/^[0-9a-fA-F]{64}$/.test(trimmed)) {
        pushWarning(spec.name, 'شکل مقدار معتبر نیست — باید دقیقاً ۶۴ کاراکتر هگز (۳۲ بایت) باشد؛ در غیر این صورت هر اکسپرتِ رمزنگاری‌شده هنگام اجرا خطا می‌دهد. مقدار عمداً در پیام نمی‌آید.');
      }
      continue;
    }

    // ---- kind: string ----
    values[spec.name] = set ? trimmed : spec.default;
    if (spec.name === 'DENTCLINIC_DATA_DIR' && set) {
      const resolved = path.resolve(trimmed);
      values[spec.name] = resolved; // same resolution as utils/dataDir.js
      let isDir = false;
      try {
        isDir = fs.statSync(resolved).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) {
        pushWarning(spec.name, `مسیر «${resolved}» در حال حاضر یک پوشهٔ موجود نیست؛ اولین باز شدن دیتابیس اگر پوشه ساخته نشود شکست می‌خورد.`);
      }
      continue;
    }
    if (spec.name === 'DB_PATH' && set) {
      // FATAL case: a directory where SQLite expects a file. DatabaseSync
      // would die with a bare EISDIR during module import — fail fast with
      // the actual cause instead. A missing file is fine (created on open).
      try {
        if (fs.statSync(trimmed).isDirectory()) {
          fatal.push(fatalMsg(spec.name, `«${trimmed}» یک پوشه است، نه فایل — مسیر دیتابیس باید به یک فایل (قابل ساخت) اشاره کند. فرایند راه‌اندازی نمی‌شود.`));
        }
      } catch {
        /* ENOENT: the file will be created on first open — fine */
      }
      continue;
    }
    if (spec.name === 'HOST' && set) {
      if (/[\s/]/.test(trimmed)) {
        // listen() fails on its own with a clear errno; this warning names
        // the env var so the operator is not sent hunting through stack traces.
        pushWarning(spec.name, `«${trimmed}» شکل میزبان معتبری ندارد (فاصله یا «/» دارد)؛ احتمالاً آدرس کامل URL کپی شده است. فقط هاست/IP لازم است و در غیر این صورت listen خطا می‌دهد.`);
      }
      continue;
    }
    if (spec.name === 'FRONTEND_ORIGIN' && set) {
      try {
        new URL(trimmed);
      } catch {
        pushWarning(spec.name, `«${trimmed}» آدرس معتبری نیست؛ همین مقدار عیناً به‌عنوان مبدأ مجاز CORS پاس داده می‌شود و مرورگر آن را رد می‌کند.`);
      }
      continue;
    }
    if (spec.name === 'NODE_ENV' && set && !['development', 'production', 'test'].includes(trimmed)) {
      pushWarning(spec.name, `مقدار «${trimmed}» شناخته نمی‌شود؛ فقط «production» رفتار را تغییر می‌دهد (هشدار امن بودن کوکی).`);
      continue;
    }
    if (spec.name === 'ASSISTANT_LLM_BASE_URL' && set) {
      // Mirrors modules/assistant/provider.js assertProviderUrl — but every
      // failure is a WARNING: the assistant disables itself (ProviderError
      // 'config_*' at call time); the clinic API keeps serving.
      let url = null;
      try {
        url = new URL(trimmed);
      } catch {
        pushWarning(spec.name, `«${trimmed}» آدرس معتبری نیست؛ ماژول دستیار غیرفعال می‌ماند تا مقدار درست شود.`);
        continue;
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        pushWarning(spec.name, `پروتکل «${url.protocol}» پشتیبانی نمی‌شود (فقط http/https)؛ ماژول دستیار غیرفعال می‌ماند.`);
      } else if (url.username || url.password) {
        pushWarning(spec.name, 'آدرس نباید نام کاربری/رمز داشته باشد (توکن را در ASSISTANT_LLM_API_KEY یا فایل کلید بگذارید)؛ ماژول دستیار غیرفعال می‌ماند.');
      }
      continue;
    }
    if (spec.name === 'DC_NOTIFIER_CLOCK_FILE') {
      // Deliberately NO existence check: the desktop shell/e2e writer may
      // create the clock file after boot; absence now is not misconfiguration.
      continue;
    }
    if (spec.name === 'SMS_PROVIDER') {
      // Mirrors modules/sms/provider.js smsProviderName(): 'none' is the ONLY
      // supported value today and every other value RESOLVES to it (doctrine
      // #5 — values reports what runs). A provider name set ahead of its
      // implementation is a warning, never fatal: nothing is sent either way.
      values[spec.name] = 'none';
      if (set && trimmed.toLowerCase() !== 'none') {
        pushWarning(spec.name, `مقدار «${trimmed}» پشتیبانی نمی‌شود — فعلاً تنها مقدار مجاز «none» است و هیچ ارائه‌دهندهٔ پیامکی متصل نیست؛ رفتار همان «none» است و هیچ پیامکی ارسال نمی‌شود.`);
      }
      continue;
    }
  }

  // Cross-var rule (SEC-003, folded here from server.js so every boot-time
  // env warning has one home): production without secure cookies.
  const cookieSecureOn = isSet(env.COOKIE_SECURE) && String(env.COOKIE_SECURE).trim() === '1';
  if (String(env.NODE_ENV || '').trim() === 'production' && !cookieSecureOn) {
    warnings.push(
      'هشدار پیکربندی (NODE_ENV/COOKIE_SECURE): NODE_ENV=production اما COOKIE_SECURE=1 تنظیم نشده است. ' +
        'اگر برنامه را از طریق شبکه/اینترنت ارائه می‌کنید، TLS (reverse proxy) فعال و COOKIE_SECURE=1 تنظیم شود؛ ' +
        'در غیر این صورت کوکی‌های نشست بدون رمزنگاری منتقل می‌شوند.'
    );
  }

  // ASSISTANT_LLM_ALLOW_PRIVATE=1 disables an SSRF defense — legal for local
  // networks/testing, but never silent.
  if (isSet(env.ASSISTANT_LLM_ALLOW_PRIVATE) && String(env.ASSISTANT_LLM_ALLOW_PRIVATE).trim() === '1') {
    warnings.push(
      'هشدار پیکربندی (ASSISTANT_LLM_ALLOW_PRIVATE): محافظت SSRF (رد IP خصوصی/حل‌نام DNS به شبکهٔ داخلی) غیرفعال شده است — فقط برای تست یا ارائه‌دهندهٔ مطمئن در شبکهٔ محلی مجاز است.'
    );
  }

  return { fatal, warnings, values };
}
