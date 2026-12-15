'use strict';

// Backup encryption key escrow (Backup-C, S14 + escrow hardening, 2026-11-01).
// Extracted verbatim from desktop/main.cjs (RULES.md backlog item 5: unit-test
// the desktop escrow logic by pulling it out of the shell into a pure module)
// — same algorithm, decision order, log codes, return shapes and file modes.
// Every effectful dependency (fs / safeStorage / crypto / env / log) is
// injected so node:test can drive all branches without Electron/DPAPI.
//
// The master key protects every encrypted .dcbak. Two storage modes:
//
//   * safeStorage mode (preferred, Windows DPAPI / macOS Keychain): the key
//     rests ENCRYPTED-AT-REST in userData/backup.key.enc, bound to this OS
//     user account — stealing the disk/data folder no longer yields the key
//     (closes the "key next to the database" finding of the 2026-10-31
//     review). It is decrypted only in memory at boot and handed to the
//     backend child through its environment ONLY; never logged.
//
//   * plaintext fallback (userData/backup.key, 0600 best effort): used only
//     when safeStorage is unavailable; logged loudly so the owner knows the
//     weaker mode is active.
//
// Portability truth (stated in the one-time dialogs): DPAPI-encrypted .enc is
// USER/MACHINE-BOUND — copying it to another machine is useless. The raw
// 64-hex key is therefore shown ONCE (creation and legacy-migration) for the
// owner to store outside this machine; alternatively the owner may set
// BACKUP_ENCRYPTION_KEY themselves (portable/official migration path), in
// which case the desktop shell never touches key files at all.

const nodeFs = require('node:fs');
const nodeCrypto = require('node:crypto');
const nodePath = require('node:path');

const KEY_RE = /^[0-9a-fA-F]{64}$/;

// Module-private on purpose: before the extraction writeEncryptedKey had
// exactly one call site (inside ensureBackupKey), so it is not exported.
function writeEncryptedKey(fs, safeStorage, encPath, rawKey) {
  fs.writeFileSync(encPath, safeStorage.encryptString(rawKey).toString('base64'), { mode: 0o600 });
}

function ensureBackupKey({
  userDataDir,
  encPath,
  plainPath,
  env = process.env,
  fs = nodeFs,
  safeStorage,
  crypto = nodeCrypto,
  path = nodePath,
  log = () => {},
} = {}) {
  const backupKeyEncPath = encPath !== undefined ? encPath : path.join(userDataDir, 'backup.key.enc');
  const backupKeyPath = plainPath !== undefined ? plainPath : path.join(userDataDir, 'backup.key');

  // Owner-provided key wins (portable/migration path) — no file logic at all.
  const fromEnv = ((env && env.BACKUP_ENCRYPTION_KEY) || '').trim();
  if (KEY_RE.test(fromEnv)) return { key: fromEnv.toLowerCase(), created: false, source: 'env' };

  const encAvailable = (() => {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  })();

  // 1) Encrypted store present → decrypt in memory.
  if (encAvailable) {
    try {
      const raw = fs.readFileSync(backupKeyEncPath, 'utf8').trim();
      const key = safeStorage.decryptString(Buffer.from(raw, 'base64'));
      if (KEY_RE.test(key)) return { key: key.toLowerCase(), created: false, source: 'safe-storage' };
      log('backup-key-enc-invalid');
    } catch (e) {
      // «نبودِ فایل» حالت عادیِ اولین اجراست، نه خطا — از شکست واقعیِ رمزگشایی
      // (مثلاً حساب ویندوز عوض شده) جدا گزارش می‌شود.
      log(e && e.code === 'ENOENT' ? 'backup-key-enc-absent' : 'backup-key-enc-decrypt-failed');
    }
  }

  // 2) Legacy plaintext present → load it; migrate to .enc when possible.
  let legacy = null;
  try {
    const existing = fs.readFileSync(backupKeyPath, 'utf8').trim();
    if (KEY_RE.test(existing)) legacy = existing.toLowerCase();
    else log('backup-key-invalid-replaced'); // malformed: never encrypted anything usable
  } catch {
    /* not there yet — first run */
  }

  const key = legacy || crypto.randomBytes(32).toString('hex');
  if (encAvailable) {
    writeEncryptedKey(fs, safeStorage, backupKeyEncPath, key);
    if (legacy) {
      // The old plaintext file and the old "copy backup.key" guidance both
      // die here — the migration dialog shows the raw key once instead.
      fs.rmSync(backupKeyPath, { force: true });
      log('backup-key-migrated-to-safe-storage');
    } else {
      log('backup-key-created-safe-storage');
    }
    return { key, created: true, migrated: !!legacy, source: 'safe-storage' };
  }

  // 3) safeStorage unavailable → plaintext fallback (weaker, loud).
  fs.writeFileSync(backupKeyPath, `${key}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(backupKeyPath, 0o600); // best effort — meaningful on POSIX
  } catch {
    /* Windows: mode-on-create is the best available */
  }
  log('backup-key-safe-storage-unavailable');
  return { key, created: !legacy, migrated: false, source: 'plaintext' };
}

module.exports = { KEY_RE, ensureBackupKey };
