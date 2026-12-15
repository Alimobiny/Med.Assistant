'use strict';

// Hermetic unit tests for desktop/keyEscrow.cjs (RULES.md backlog item 5).
// No Electron, no real DPAPI: safeStorage is a controllable fake (its envelope
// is a "v1:" prefix — the escrow never inspects the envelope, it only base64s
// whatever encryptString returns), crypto is deterministic, log is a collector
// and every file operation lands in a fresh temp dir. The fs injection can be
// a recording wrapper so tests assert the EXACT writeFileSync/chmodSync
// arguments (mode 0o600) — portable even on Windows, where stat().mode never
// reflects 0o600.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const escrow = require('./keyEscrow.cjs');
const { KEY_RE, ensureBackupKey } = escrow;

// ---- fakes -----------------------------------------------------------------

function fakeSafeStorage({ available = true, failDecrypt = false, failEncrypt = false } = {}) {
  return {
    isEncryptionAvailable() {
      return available;
    },
    encryptString(plain) {
      if (failEncrypt) throw new Error('encrypt boom');
      return Buffer.from(`v1:${plain}`, 'utf8');
    },
    decryptString(buf) {
      if (failDecrypt) throw new Error('decrypt boom'); // no .code → "real failure" branch
      const s = buf.toString('utf8');
      if (!s.startsWith('v1:')) throw new Error('garbage envelope');
      return s.slice(3);
    },
  };
}

// Deterministic randomBytes: n bytes filled with `seed`; hex output is the
// seed byte repeated 2n times (64 hex chars for the n=32 the escrow requests).
function fakeCrypto(seed = 0xab) {
  return { randomBytes: (n) => Buffer.alloc(n, seed) };
}

// Wraps the four fs methods the escrow uses, records every call and delegates
// to the real fs (files really appear, so later reads/statements work).
function recordingFs() {
  const calls = [];
  const wrap = (name) => (...args) => {
    calls.push([name, ...args]);
    return fs[name](...args);
  };
  return {
    calls,
    readFileSync: wrap('readFileSync'),
    writeFileSync: wrap('writeFileSync'),
    rmSync: wrap('rmSync'),
    chmodSync: wrap('chmodSync'),
  };
}

// ---- harness ---------------------------------------------------------------

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'keyescrow-'));
}

const encPathOf = (dir) => path.join(dir, 'backup.key.enc');
const plainPathOf = (dir) => path.join(dir, 'backup.key');
const encOf = (ss, key) => ss.encryptString(key).toString('base64');

function run(dir, { env = {}, ss = fakeSafeStorage(), cry = fakeCrypto(), record = false } = {}) {
  const logs = [];
  const rf = record ? recordingFs() : undefined;
  const result = ensureBackupKey({
    userDataDir: dir,
    env, // hermetic: never the default process.env (machine may set BACKUP_ENCRYPTION_KEY)
    fs: rf || fs,
    safeStorage: ss,
    crypto: cry,
    log: (code) => logs.push(code),
  });
  return { result, logs, rf };
}

const cleanup = (dir) => fs.rmSync(dir, { recursive: true, force: true });

// ---- tests -----------------------------------------------------------------

test('module exports exactly the public escrow API (writeEncryptedKey stays private)', () => {
  assert.deepEqual(Object.keys(escrow).sort(), ['KEY_RE', 'ensureBackupKey']);
});

test('1. valid BACKUP_ENCRYPTION_KEY wins; no key files created', () => {
  const dir = tmpDir();
  try {
    const mixedCase = 'AB'.repeat(32); // KEY_RE accepts mixed case; result is lowercased
    const { result, logs } = run(dir, { env: { BACKUP_ENCRYPTION_KEY: `  ${mixedCase}  ` } }); // surrounding whitespace is trimmed
    assert.deepEqual(result, { key: 'ab'.repeat(32), created: false, source: 'env' });
    assert.equal(Object.hasOwn(result, 'migrated'), false); // original env-path shape has no migrated flag
    assert.deepEqual(logs, []);
    assert.deepEqual(fs.readdirSync(dir), []); // env path performs ZERO file I/O
  } finally {
    cleanup(dir);
  }
});

test('2. invalid or empty env key falls through to the storage logic', () => {
  const badValues = ['zzzz', '', '   ', 'AB'.repeat(31) /* 62 hex chars: too short */];
  for (const bad of badValues) {
    const dir = tmpDir();
    try {
      const { result, logs } = run(dir, { env: { BACKUP_ENCRYPTION_KEY: bad } });
      assert.equal(result.source, 'safe-storage'); // fell through to .enc generation
      assert.equal(result.created, true);
      assert.ok(logs.includes('backup-key-created-safe-storage'));
    } finally {
      cleanup(dir);
    }
  }
});

test('3. decryptable .enc → source safe-storage, created:false, nothing rewritten', () => {
  const dir = tmpDir();
  try {
    const ss = fakeSafeStorage();
    const stored = 'CD'.repeat(32); // uppercase inside the envelope → lowercased on return
    const before = encOf(ss, stored);
    fs.writeFileSync(encPathOf(dir), before);
    const { result, logs } = run(dir, { ss });
    assert.deepEqual(result, { key: 'cd'.repeat(32), created: false, source: 'safe-storage' });
    assert.deepEqual(logs, []);
    assert.equal(fs.readFileSync(encPathOf(dir), 'utf8'), before); // .enc untouched
    assert.equal(fs.existsSync(plainPathOf(dir)), false); // no plaintext created
  } finally {
    cleanup(dir);
  }
});

test('4. .enc absent (first run) → new key created; ENOENT logged as absent, not failure', () => {
  const dir = tmpDir();
  try {
    const ss = fakeSafeStorage();
    const { result, logs } = run(dir, { ss });
    assert.deepEqual(result, { key: 'ab'.repeat(32), created: true, migrated: false, source: 'safe-storage' });
    assert.deepEqual(logs, ['backup-key-enc-absent', 'backup-key-created-safe-storage']); // order = decision order
    assert.equal(fs.readFileSync(encPathOf(dir), 'utf8'), encOf(ss, 'ab'.repeat(32))); // .enc now holds the generated key
  } finally {
    cleanup(dir);
  }
});

test('5. .enc decrypt failure → backup-key-enc-decrypt-failed, continues to legacy path', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(encPathOf(dir), 'bm90LWJhc2U2NC1nYXJiYWdl'); // undecryptable bytes
    fs.writeFileSync(plainPathOf(dir), `${'EF'.repeat(32)}\n`); // valid legacy waits behind the failure
    const { result, logs } = run(dir, { ss: fakeSafeStorage({ failDecrypt: true }) });
    assert.deepEqual(logs, ['backup-key-enc-decrypt-failed', 'backup-key-migrated-to-safe-storage']);
    assert.deepEqual(result, { key: 'ef'.repeat(32), created: true, migrated: true, source: 'safe-storage' });
    assert.equal(fs.existsSync(plainPathOf(dir)), false); // legacy removed by migration
  } finally {
    cleanup(dir);
  }
});

test('5b. .enc decrypts to a non-KEY_RE value → backup-key-enc-invalid, then normal flow', () => {
  const dir = tmpDir();
  try {
    const ss = fakeSafeStorage();
    fs.writeFileSync(encPathOf(dir), encOf(ss, 'not-a-key'));
    const { result, logs } = run(dir, { ss });
    assert.deepEqual(logs, ['backup-key-enc-invalid', 'backup-key-created-safe-storage']);
    assert.deepEqual(result, { key: 'ab'.repeat(32), created: true, migrated: false, source: 'safe-storage' });
  } finally {
    cleanup(dir);
  }
});

test('6. valid legacy plaintext → migrated:true, plaintext REMOVED, .enc written with mode 0o600', () => {
  const dir = tmpDir();
  try {
    const ss = fakeSafeStorage();
    fs.writeFileSync(plainPathOf(dir), `${'EF'.repeat(32)}\n`); // trailing \n exercises .trim()
    const { result, logs, rf } = run(dir, { ss, record: true });
    assert.deepEqual(result, { key: 'ef'.repeat(32), created: true, migrated: true, source: 'safe-storage' });
    assert.deepEqual(logs, ['backup-key-enc-absent', 'backup-key-migrated-to-safe-storage']);
    assert.equal(fs.existsSync(plainPathOf(dir)), false); // plaintext file REMOVED
    // .enc holds exactly encryptString(key).toString('base64'), written with mode 0o600:
    const encWrite = rf.calls.find((c) => c[0] === 'writeFileSync' && c[1] === encPathOf(dir));
    assert.deepEqual(encWrite, ['writeFileSync', encPathOf(dir), encOf(ss, 'ef'.repeat(32)), { mode: 0o600 }]);
    // ...and the plaintext was rmSync'd with force:
    assert.deepEqual(rf.calls.find((c) => c[0] === 'rmSync'), ['rmSync', plainPathOf(dir), { force: true }]);
  } finally {
    cleanup(dir);
  }
});

test('7. malformed legacy plaintext → backup-key-invalid-replaced, fresh key; malformed file left as-is', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(plainPathOf(dir), 'deadbeef\n'); // hex but 8 chars — KEY_RE rejects
    const { result, logs } = run(dir);
    assert.deepEqual(logs, [
      'backup-key-enc-absent',
      'backup-key-invalid-replaced',
      'backup-key-created-safe-storage',
    ]);
    assert.deepEqual(result, { key: 'ab'.repeat(32), created: true, migrated: false, source: 'safe-storage' });
    // Preserved quirk: rmSync sits inside `if (legacy)`, so an INVALID legacy
    // file is not deleted — only a valid one is removed by migration.
    assert.equal(fs.existsSync(plainPathOf(dir)), true);
  } finally {
    cleanup(dir);
  }
});

test('8. safeStorage unavailable + no legacy → plaintext fallback: KEY_RE content + newline, mode 0o600, loud log', () => {
  const dir = tmpDir();
  try {
    const { result, logs, rf } = run(dir, { ss: fakeSafeStorage({ available: false }), record: true });
    assert.deepEqual(result, { key: 'ab'.repeat(32), created: true, migrated: false, source: 'plaintext' });
    assert.deepEqual(logs, ['backup-key-safe-storage-unavailable']);
    const content = fs.readFileSync(plainPathOf(dir), 'utf8');
    assert.equal(content, `${'ab'.repeat(32)}\n`); // exact: key + trailing newline
    assert.ok(KEY_RE.test(content.trim()));
    // Exact write args (portable mode assertion — Windows stat().mode never shows 0o600):
    assert.deepEqual(
      rf.calls.find((c) => c[0] === 'writeFileSync' && c[1] === plainPathOf(dir)),
      ['writeFileSync', plainPathOf(dir), `${'ab'.repeat(32)}\n`, { mode: 0o600 }]
    );
    // Best-effort chmod 0o600 is still attempted:
    assert.deepEqual(rf.calls.find((c) => c[0] === 'chmodSync'), ['chmodSync', plainPathOf(dir), 0o600]);
    assert.equal(fs.existsSync(encPathOf(dir)), false); // no .enc in fallback mode
  } finally {
    cleanup(dir);
  }
});

test('8b. isEncryptionAvailable() throwing is treated as unavailable (plaintext fallback)', () => {
  const dir = tmpDir();
  try {
    const ss = {
      isEncryptionAvailable() {
        throw new Error('DPAPI broken');
      },
      encryptString() {
        throw new Error('must not be called');
      },
      decryptString() {
        throw new Error('must not be called');
      },
    };
    const { result, logs } = run(dir, { ss });
    assert.deepEqual(result, { key: 'ab'.repeat(32), created: true, migrated: false, source: 'plaintext' });
    assert.deepEqual(logs, ['backup-key-safe-storage-unavailable']);
    assert.ok(KEY_RE.test(fs.readFileSync(plainPathOf(dir), 'utf8').trim()));
  } finally {
    cleanup(dir);
  }
});

test('8c. plaintext mode with valid legacy → created:false (key reused, not migrated)', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(plainPathOf(dir), `${'EF'.repeat(32)}\n`);
    const { result, logs } = run(dir, { ss: fakeSafeStorage({ available: false }) });
    assert.deepEqual(result, { key: 'ef'.repeat(32), created: false, migrated: false, source: 'plaintext' });
    assert.deepEqual(logs, ['backup-key-safe-storage-unavailable']); // legacy valid → no invalid-replaced
    assert.equal(fs.readFileSync(plainPathOf(dir), 'utf8'), `${'ef'.repeat(32)}\n`); // rewritten
  } finally {
    cleanup(dir);
  }
});

test('9. non-64-hex injected randomBytes: passed through verbatim (no validation by design), KEY_RE rejects it, next run replaces it', () => {
  const dir = tmpDir();
  try {
    // The preserved algorithm TRUSTS crypto.randomBytes(32).toString('hex') and
    // never re-validates the generated key (node:crypto cannot produce a
    // non-64-hex result; only a broken injection can). Pin that contract:
    const shortCrypto = { randomBytes: (n) => Buffer.alloc(Math.floor(n / 2), 0xcd) }; // 32-hex output
    const first = run(dir, { ss: fakeSafeStorage({ available: false }), cry: shortCrypto });
    const shortHex = 'cd'.repeat(16);
    assert.equal(first.result.key, shortHex); // used as-is — adding validation would change behavior
    assert.equal(KEY_RE.test(shortHex), false); // ...and KEY_RE rejects it anywhere it is later read
    assert.equal(fs.readFileSync(plainPathOf(dir), 'utf8'), `${shortHex}\n`);
    // Rejection through the state machine: the next run reads that plaintext
    // as legacy, KEY_RE fails → invalid-replaced → fresh valid key:
    const second = run(dir, { ss: fakeSafeStorage({ available: false }), cry: fakeCrypto() });
    assert.deepEqual(second.logs, ['backup-key-invalid-replaced', 'backup-key-safe-storage-unavailable']);
    assert.deepEqual(second.result, { key: 'ab'.repeat(32), created: true, migrated: false, source: 'plaintext' });
    assert.equal(fs.readFileSync(plainPathOf(dir), 'utf8'), `${'ab'.repeat(32)}\n`);
  } finally {
    cleanup(dir);
  }
});
