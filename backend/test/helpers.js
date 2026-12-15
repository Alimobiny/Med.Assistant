import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Same physical directory patients.js writes clinical files into. Test
// fixtures are written here and removed on teardown; backend/data is
// git-ignored and must never hold a real clinic's records on a dev machine.
// Resolves through DENTCLINIC_DATA_DIR exactly like src/utils/dataDir.js so
// the test-runner sandbox (scripts/run-tests.mjs) keeps fixtures and the
// app's writes in the same throwaway root.
export const patientFilesDir = process.env.DENTCLINIC_DATA_DIR
  ? path.join(path.resolve(process.env.DENTCLINIC_DATA_DIR), 'uploads', 'patient-files')
  : path.join(__dirname, '..', 'data', 'uploads', 'patient-files');

// Every credential in these tests is generated at runtime — nothing to leak,
// and each test process gets fresh values.
export function randomPassword() {
  return `pw-${crypto.randomBytes(9).toString('hex')}`;
}

// Does fetch() refuse this port? The WHATWG «bad port» list (FTP, SSH, SMTP,
// SIP, X11, …) makes fetch fail BEFORE any socket is opened — undici answers
// «fetch failed» with cause «bad port». The answer comes from fetch's own
// table, never from a copy of it that could drift from the Node in use.
//
// The probe host is 127.0.0.2 — same loopback block, but NOT the 127.0.0.1
// every server under test binds — so a GOOD port is refused by the TCP layer
// in microseconds and no request ever reaches a server under test (the
// assistant mocks capture the requests they receive; a probe must not be one
// of them). A bad port never gets that far: fetch rules on the number alone.
export async function fetchRefusesPort(port) {
  try {
    await fetch(`http://127.0.0.2:${port}/`, { method: 'HEAD', signal: AbortSignal.timeout(2000) });
    return false;
  } catch (err) {
    return /bad port/i.test(String(err?.cause?.message ?? ''));
  }
}

// listen(0) hands a server an OS-assigned port. On this machine the dynamic
// range starts at 1024 (Hyper-V/WSL narrow it), so the OS does hand out
// blocked ports now and then — 2026-12-15: every test of e2e-s16 went red
// with «fetch failed / bad port» on one such draw (~0.14% per listen, ~8%
// per full suite: one of the roots of the suite's old «flaky» reputation).
// A refused port is not a code failure, so: re-listen until fetch will talk
// to the port we got. Works for the Express app and the raw http mocks
// alike: listen() returns the real http.Server in both shapes (a raw server
// returns itself, an Express app creates one), and THAT is what listens,
// errors and knows its port — never the Express app object.
export async function listenOnFetchablePort(serverish, host = '127.0.0.1') {
  const listen = () =>
    new Promise((resolve, reject) => {
      const s = serverish.listen(0, host, () => {
        s.off('error', reject);
        resolve(s);
      });
      s.once('error', reject);
    });
  let server = await listen();
  for (let attempt = 0; attempt < 25 && (await fetchRefusesPort(server.address().port)); attempt += 1) {
    await new Promise((resolve) => server.close(resolve));
    server = await listen();
  }
  return server;
}

// Boot the full Express app against a throwaway SQLite database.
//
// The env overrides must be set before any src module is imported: db/index.js
// and utils/secret.js read them at import time. The test runner runs each
// test file in its own process, so every file gets a fresh module registry
// and therefore a fresh database — files are independent by construction.
export async function boot(opts = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dentclinic-test-'));
  process.env.DB_PATH = path.join(tmp, 'test.db');
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  if (opts.backupEncryptionKey) process.env.BACKUP_ENCRYPTION_KEY = opts.backupEncryptionKey;
  else delete process.env.BACKUP_ENCRYPTION_KEY;

  const { default: app } = await import('../src/app.js');
  const db = (await import('../src/db/index.js')).default;
  // Collision-proof prefix for makePatient codes (see there).
  const bootToken = crypto.randomBytes(4).toString('hex');
  // Same boot order as src/server.js: seed.js registers the built-in roles'
  // default permissions (and a random-password admin on an empty DB) — without
  // it, every requireModule check would 403 because role_permissions is empty.
  await import('../src/db/seed.js');

  const server = await listenOnFetchablePort(app);
  const base = `http://127.0.0.1:${server.address().port}`;

  function makeUser(username, role, password = randomPassword(), extra = {}) {
    const hash = bcrypt.hashSync(password, 10);
    const info = db
      .prepare(
        `INSERT INTO users (name, username, password_hash, role, level_label, status, must_change_password, temp_password_expires_at)
         VALUES (?, ?, ?, ?, '', 'active', ?, ?)`
      )
      .run(username, username, hash, role, extra.mustChange ? 1 : 0, extra.mustChange ? Date.now() + 3600 * 1000 : null);
    return { id: Number(info.lastInsertRowid), username, password, role };
  }

  let patientSeq = 0;
  function makePatient(name = 'بیمار تست') {
    // The per-boot token matters since migration 034 made patients.code
    // UNIQUE: files that statically import a src module before boot() (the
    // exact hazard run-tests.mjs sandboxes) share the sandbox dentclinic.db
    // instead of getting their own temp DB, and their fixed TEST-1/2/3 codes
    // used to duplicate silently there. A unique token per boot keeps that
    // pre-existing sharing harmless under the unique index.
    const info = db.prepare('INSERT INTO patients (code, name) VALUES (?, ?)').run(`TEST-${bootToken}-${++patientSeq}`, name);
    return Number(info.lastInsertRowid);
  }

  // Minimal cookie jar + CSRF echo, mirroring what the SPA's api/client does.
  function client() {
    const jar = new Map();
    const cookieHeader = (extra) => {
      const pairs = [...jar.entries()].map(([k, v]) => `${k}=${v}`);
      return [...pairs, extra || ''].filter(Boolean).join('; ');
    };
    const store = (res) => {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const eq = pair.indexOf('=');
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1);
        if (value === '') jar.delete(name);
        else jar.set(name, value);
      }
    };
    const api = async (method, url, body, opts = {}) => {
      const headers = {};
      let payload;
      if (Buffer.isBuffer(body)) {
        payload = body;
      } else if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      Object.assign(headers, opts.headers || {});
      const cookie = cookieHeader(opts.extraCookie);
      if (cookie) headers.Cookie = cookie;
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && jar.has('dc_csrf') && !opts.noCsrf) {
        headers['X-CSRF-Token'] = jar.get('dc_csrf');
      }
      const res = await fetch(`${base}${url}`, { method, headers, body: payload, redirect: 'manual' });
      store(res);
      return res;
    };
    const login = (username, password) => api('POST', '/api/auth/login', { username, password }, { noCsrf: true });
    return { api, login, jar };
  }

  // Safety net: even if a test file dies without ever calling stop(), the
  // exit handler still removes THIS run's tmp dir (and only this one — no
  // wildcard cleanup of other runs' leftovers). The db singleton must be
  // closed first: it holds test.db open for the process lifetime and Windows
  // refuses to delete a file with an open handle.
  process.on('exit', () => {
    try {
      db.close();
    } catch { /* already closed by stop() */ }
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch { /* best effort — OS tmp sweep covers the rest */ }
  });

  return {
    server,
    base,
    db,
    tmp,
    makeUser,
    makePatient,
    client,
    async stop() {
      // undici's keep-alive pool holds sockets open, which would make
      // server.close() wait forever — drop the connections first.
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      // End of this file's lifecycle — nothing touches the db afterwards.
      // Close the singleton so its files unlock, then remove the whole tmp
      // root this boot created (test.db, WAL/SHM, uploads fixtures). Runs on
      // test failure too: every boot() caller tears down via after → stop().
      try {
        db.close();
      } catch { /* already closed */ }
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch { /* best effort — the exit hook retries */ }
    },
  };
}
