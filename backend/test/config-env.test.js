import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateEnv, ENV_VAR_NAMES } from '../src/config.js';

// Finding #7 — the env inventory (src/config.js) is complete and its
// validator tells the truth. This module is PURE: no boot(), no server, no
// process.exit inside validateEnv (exiting is server.js's job — that is what
// makes every branch below directly assertable). Still runs under the
// sandboxed `npm test` runner like everything else (db-isolation guards that).

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(__dirname, '..', 'src');

// The exact set of names the inventory (ENV_INVENTORY in src/config.js)
// declares today — config.js itself is excluded from the grep audit below
// (it is the inventory, not a reader). The list must stay in lockstep with
// the inventory: the first test asserts set-equality against ENV_VAR_NAMES
// (derived straight from ENV_INVENTORY), so the COUNT is asserted
// dynamically. Never hardcode a total here — the old "24 names / a 25th
// env var" phrasing drifted exactly that way. If the set changes, update
// BOTH the inventory and EXPECTED_VARS together.
const EXPECTED_VARS = new Set([
  'PORT', 'HOST', 'NODE_ENV', 'COOKIE_SECURE', 'FRONTEND_ORIGIN',
  'DENTCLINIC_DATA_DIR', 'DB_PATH', 'AUTH_ACCESS_MINUTES', 'AUTH_REFRESH_DAYS',
  'JWT_SECRET', 'BACKUP_ENCRYPTION_KEY', 'DESKTOP_NOTIFIER_SECRET',
  'DC_AUTO_BACKUP_DISABLED', 'DC_AUTO_BACKUP_HOUR', 'DC_AUTO_BACKUP_KEEP',
  'DC_NOTIFIER_CLOCK_FILE', 'DC_NOTIFIER_INTERVAL_MS', 'DC_NOTIFIER_DISABLED',
  'DC_FOLLOWUP_PLANS_DISABLED', 'DC_TRUST_PROXY', 'DC_BACKUP_WORKER_TIMEOUT_MS',
  'DC_RESTORE_WORKER_TIMEOUT_MS',
  'ASSISTANT_LLM_BASE_URL', 'ASSISTANT_LLM_MODEL', 'ASSISTANT_LLM_API_KEY',
  'ASSISTANT_LLM_TIMEOUT_MS', 'ASSISTANT_LLM_JSON_MODE', 'ASSISTANT_LLM_ALLOW_PRIVATE',
  'ASSISTANT_STT_MODEL',
  'SMS_PROVIDER',
  'DC_CLINIC_LAN_PORT', 'DC_CLINIC_LAN_DISABLED',
]);

// Grep src/ for process.env.<NAME> reads, exactly the audit that produced the
// inventory — kept as a test so a future reader cannot regress finding #7.
function envNamesReadBySrc() {
  const found = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|mjs)$/.test(entry.name) && entry.name !== 'config.js') {
        for (const m of fs.readFileSync(full, 'utf8').matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
          found.add(m[1]);
        }
      }
    }
  };
  walk(srcDir);
  return found;
}

const joined = (r) => [...r.fatal, ...r.warnings].join('\n');

test('inventory covers exactly the env vars src/ reads — no undeclared strays', () => {
  const read = envNamesReadBySrc();
  // Subset, not equality: a var whose only reader is config.js itself (the
  // NODE_ENV/COOKIE_SECURE cross-rule reads them via the env param) is
  // declared by definition. The exact pin below is what freezes the full set.
  const undeclared = [...read].filter((n) => !EXPECTED_VARS.has(n));
  assert.deepEqual(
    undeclared.sort(),
    [],
    'a src module reads an env var that is not in EXPECTED_VARS/inventory — declare it in src/config.js (and docs/CONFIG.md)'
  );
  assert.deepEqual([...ENV_VAR_NAMES].sort(), [...EXPECTED_VARS].sort(), 'ENV_VAR_NAMES matches the audited set');
  assert.ok(Object.isFrozen(ENV_VAR_NAMES), 'the exported name list is frozen');
});

test('default resolution: empty env yields every default, no fatal, no warnings', () => {
  const r = validateEnv({});
  assert.deepEqual(r.fatal, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.values.PORT, 4000);
  assert.equal(r.values.FRONTEND_ORIGIN, 'http://localhost:5173');
  assert.equal(r.values.AUTH_ACCESS_MINUTES, 30);
  assert.equal(r.values.AUTH_REFRESH_DAYS, 30);
  assert.equal(r.values.DC_NOTIFIER_INTERVAL_MS, 60000);
  assert.equal(r.values.DC_BACKUP_WORKER_TIMEOUT_MS, 600000);
  assert.equal(r.values.ASSISTANT_LLM_TIMEOUT_MS, 60000);
  assert.equal(r.values.COOKIE_SECURE, false);
  assert.equal(r.values.DC_NOTIFIER_DISABLED, false);
  assert.equal(r.values.DC_AUTO_BACKUP_DISABLED, false);
  assert.equal(r.values.DC_AUTO_BACKUP_HOUR, 3);
  assert.equal(r.values.DC_AUTO_BACKUP_KEEP, 7);
  assert.equal(r.values.ASSISTANT_LLM_JSON_MODE, true, 'json mode is ON unless the exact "0"');
  assert.equal(r.values.HOST, undefined, 'no HOST default — bind-all stays bind-all');
});

test('int handling: valid PORT passes through; notifier interval clamps with a warning; junk reverts to default', () => {
  const ok = validateEnv({ PORT: '5173' });
  assert.equal(ok.values.PORT, 5173);
  assert.deepEqual(ok.fatal, []);

  // The scheduler Math.max-clamps below-min values — the resolved value must
  // say 5000, not 60000, because that is what the process will really run with.
  const clamped = validateEnv({ DC_NOTIFIER_INTERVAL_MS: '1000' });
  assert.equal(clamped.values.DC_NOTIFIER_INTERVAL_MS, 5000);
  assert.deepEqual(clamped.fatal, []);
  assert.ok(clamped.warnings.some((w) => /DC_NOTIFIER_INTERVAL_MS/.test(w) && /5000/.test(w)));

  const junk = validateEnv({ DC_BACKUP_WORKER_TIMEOUT_MS: '10min' });
  assert.equal(junk.values.DC_BACKUP_WORKER_TIMEOUT_MS, 600000, 'reader default is what runs');
  assert.ok(junk.warnings.some((w) => /DC_BACKUP_WORKER_TIMEOUT_MS/.test(w)));
});

test('malformed ASSISTANT_LLM_BASE_URL is a warning with the assistant disabled — never fatal', () => {
  for (const baseUrl of ['not a url at all', 'ftp://example.com/v1', 'https://user:pass@example.com/v1']) {
    const r = validateEnv({ ASSISTANT_LLM_BASE_URL: baseUrl });
    assert.deepEqual(r.fatal, [], `must not be fatal for: ${baseUrl}`);
    assert.ok(
      r.warnings.some((w) => /ASSISTANT_LLM_BASE_URL/.test(w) && /دستیار غیرفعال/.test(w)),
      `a Persian "assistant stays disabled" warning is present for: ${baseUrl}`
    );
  }
  // A clean local Ollama URL (the setup this machine actually uses) stays silent.
  const fine = validateEnv({ ASSISTANT_LLM_BASE_URL: 'http://127.0.0.1:11434/v1', ASSISTANT_LLM_MODEL: 'qwen2.5:7b-instruct' });
  assert.deepEqual(fine.warnings, []);
});

test('secrets never appear in any message — only their names do', () => {
  const JWT = 'too-short-jwt'; // < 16 chars: the exact mistake secret.js ignores
  const KEY = 'not-hex-at-all';
  const DESK = 'desktop-shared-secret-sentinel';
  const r = validateEnv({
    JWT_SECRET: JWT,
    BACKUP_ENCRYPTION_KEY: KEY,
    DESKTOP_NOTIFIER_SECRET: DESK,
    ASSISTANT_LLM_API_KEY: 'sk-cloud-sentinel',
  });
  const all = joined(r);
  for (const secret of [JWT, KEY, DESK, 'sk-cloud-sentinel', 'sentinel']) {
    assert.ok(!all.includes(secret), `no secret value may leak into messages (leaked: ${secret})`);
  }
  assert.ok(/JWT_SECRET/.test(all), 'the weak JWT_SECRET is named');
  assert.ok(/BACKUP_ENCRYPTION_KEY/.test(all), 'the malformed backup key is named');
  assert.deepEqual(r.fatal, []);
});

test('fatal cases are returned, not exited: bad PORT and DB_PATH-on-a-directory', () => {
  // validateEnv must RETURN fatals; process.exit(1) is the caller's (server.js)
  // job. The very fact these assertions run proves no exit happened.
  for (const badPort of ['abc', '4000.5', '0', '70000', '-1']) {
    const r = validateEnv({ PORT: badPort });
    assert.equal(r.fatal.length, 1, `PORT=${badPort} is fatal`);
    assert.match(r.fatal[0], /PORT/);
    assert.match(r.fatal[0], /[\u0600-\u06FF]/, 'fatal messages are Persian');
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dentclinic-config-fatal-'));
  try {
    const r = validateEnv({ DB_PATH: dir });
    assert.equal(r.fatal.length, 1, 'DB_PATH at an existing directory is fatal');
    assert.ok(/DB_PATH/.test(r.fatal[0]) && r.fatal[0].includes(dir), 'the message names the offending path');
    // A DB_PATH whose file does not exist yet is fine — SQLite creates it.
    const missing = validateEnv({ DB_PATH: path.join(dir, 'will-be-created.db') });
    assert.deepEqual(missing.fatal, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bool parsing is strictly ==="1": intended-true spellings warn, JSON_MODE only turns off on exact "0"', () => {
  assert.equal(validateEnv({ COOKIE_SECURE: '1' }).values.COOKIE_SECURE, true);
  const tru = validateEnv({ COOKIE_SECURE: 'true' });
  assert.equal(tru.values.COOKIE_SECURE, false, 'readers ignore "true" — the inventory must say so');
  assert.ok(tru.warnings.some((w) => /COOKIE_SECURE/.test(w) && /«1»/.test(w)), 'the warning tells the operator to use exactly "1"');
  assert.deepEqual(validateEnv({ COOKIE_SECURE: '0' }).warnings, [], '"0" is a legitimate off — no noise');

  assert.equal(validateEnv({ ASSISTANT_LLM_JSON_MODE: '0' }).values.ASSISTANT_LLM_JSON_MODE, false);
  assert.equal(validateEnv({ ASSISTANT_LLM_JSON_MODE: 'true' }).values.ASSISTANT_LLM_JSON_MODE, true, 'anything but "0" keeps it on');
});

test('cross rules: production without COOKIE_SECURE warns (SEC-003); ALLOW_PRIVATE=1 warns about the SSRF guard', () => {
  const prod = validateEnv({ NODE_ENV: 'production' });
  assert.ok(prod.warnings.some((w) => /COOKIE_SECURE/.test(w) && /production/.test(w)));
  assert.deepEqual(prod.fatal, []);
  assert.deepEqual(
    validateEnv({ NODE_ENV: 'production', COOKIE_SECURE: '1' }).warnings.filter((w) => /COOKIE_SECURE/.test(w)),
    [],
    'secure production is silent'
  );
  assert.deepEqual(validateEnv({ NODE_ENV: 'development' }).warnings, [], 'plain dev is silent');

  const ssrf = validateEnv({ ASSISTANT_LLM_ALLOW_PRIVATE: '1' });
  assert.ok(ssrf.warnings.some((w) => /ASSISTANT_LLM_ALLOW_PRIVATE/.test(w) && /SSRF/.test(w)));
});

test('clinic-LAN mode (M11 WS2): port is warning-only, kill-switch bools on exact "1" only', () => {
  // Defaults: unset env resolves to 8800 / off — and stays silent.
  const unset = validateEnv({});
  assert.equal(unset.values.DC_CLINIC_LAN_PORT, 8800);
  assert.equal(unset.values.DC_CLINIC_LAN_DISABLED, false);

  // A valid port passes through untouched.
  const ok = validateEnv({ DC_CLINIC_LAN_PORT: '9100' });
  assert.equal(ok.values.DC_CLINIC_LAN_PORT, 9100);
  assert.deepEqual(ok.warnings, []);

  // Warning-only: junk and out-of-range revert to the default and NEVER stop
  // boot (an unavailable LAN port must degrade the mode, not the clinic).
  for (const bad of ['88OO', /* letter O typo */ '0', '70000']) {
    const r = validateEnv({ DC_CLINIC_LAN_PORT: bad });
    assert.equal(r.values.DC_CLINIC_LAN_PORT, 8800, `DC_CLINIC_LAN_PORT=${bad} resolves to the default`);
    assert.deepEqual(r.fatal, [], `DC_CLINIC_LAN_PORT=${bad} is never fatal`);
    assert.ok(r.warnings.some((w) => /DC_CLINIC_LAN_PORT/.test(w) && /8800/.test(w)), `a Persian default-fallback warning names DC_CLINIC_LAN_PORT=${bad}`);
  }

  // Kill-switch truth table — the exact DC_NOTIFIER_DISABLED semantics.
  assert.equal(validateEnv({ DC_CLINIC_LAN_DISABLED: '1' }).values.DC_CLINIC_LAN_DISABLED, true);
  assert.equal(validateEnv({ DC_CLINIC_LAN_DISABLED: '0' }).values.DC_CLINIC_LAN_DISABLED, false);
  assert.equal(validateEnv({ DC_CLINIC_LAN_DISABLED: 'true' }).values.DC_CLINIC_LAN_DISABLED, false, 'readers ignore "true"');
  assert.ok(
    validateEnv({ DC_CLINIC_LAN_DISABLED: 'true' }).warnings.some((w) => /DC_CLINIC_LAN_DISABLED/.test(w) && /«1»/.test(w)),
    'the warning tells the operator to use exactly "1"'
  );
});
