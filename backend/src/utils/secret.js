import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dataDir } from './dataDir.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const secretPath = path.join(dataDir, 'jwt.secret');

// A strong signing secret that persists across restarts. Prefer JWT_SECRET from
// the environment; otherwise generate one once and store it (0600) in data/.
// This replaces the previous weak hardcoded fallback.
function loadOrCreate() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16) return process.env.JWT_SECRET;
  try {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    // not created yet
  }
  const secret = crypto.randomBytes(48).toString('hex');
  // The data root is normally created by db/index.js at import; mkdir here too
  // so a standalone import of this module can never fail on a missing dir.
  fs.mkdirSync(path.dirname(secretPath), { recursive: true });
  fs.writeFileSync(secretPath, secret, { mode: 0o600 });
  return secret;
}

export const JWT_SECRET = loadOrCreate();
