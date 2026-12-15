'use strict';

// «حالت مطب» (clinic-LAN, M11 WS2) — the PURE halves of the desktop shell's
// clinic-LAN boot decision, extracted the keyEscrow.cjs way (RULES.md backlog
// item 5): no fs, no Electron, no side effects — every effectful part (reading
// <dataDir>/clinic-lan.json, probing the port, spawning the child) stays in
// main.cjs. node:test drives every branch here without Electron.
//
// The toggle's state is ONE file the backend writes (PUT /api/clinic-lan):
//   { "enabled": true, "port": 8800 }
// Applying it is restart-based by owner decision: the shell reads the file at
// boot and — when enabled — spawns the backend bound to 0.0.0.0 on the FIXED
// port (patients on the clinic Wi-Fi open /portal). No IPC exists; the
// preload stays empty on purpose.

// Parse the RAW TEXT of clinic-lan.json:
//   '{ "enabled": true, "port": 8800 }' → { enabled: true, port: 8800 }
//   '{ "enabled": false }'              → { enabled: false }  (port optional)
//   missing/empty/corrupt JSON/bad shape/out-of-range port → null
// Tolerant on purpose (the loadAssistantConfig semantics): a hand-mangled file
// must never brick boot — it just disables the mode. The backend's own reader
// (modules/clinic-lan/routes.js readSaved) keeps the SAME contract, so the
// two readers can never disagree about the same bytes.
function parseClinicLanConfig(text) {
  if (typeof text !== 'string' || text.trim() === '') return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.enabled !== 'boolean') return null;
  if (raw.port === undefined) return { enabled: raw.enabled };
  if (typeof raw.port !== 'number' || !Number.isInteger(raw.port) || raw.port < 1 || raw.port > 65535) return null;
  return { enabled: raw.enabled, port: raw.port };
}

// int in 1..65535 or null — accepts numbers and numeric strings (env values
// are always strings); anything else (true, junk, out of range) falls through.
function toPort(v) {
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  if (v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

// The fixed-port fallback chain of the boot decision: env DC_CLINIC_LAN_PORT
// wins, then the saved file's port, then 8800 — the same chain and default
// the backend's PUT applies (modules/clinic-lan/routes.js) and docs/CONFIG.md
// documents. Junk at any tier silently falls to the next tier.
function resolveLanPort({ saved, envPort } = {}) {
  return toPort(envPort) ?? toPort(saved && saved.port) ?? 8800;
}

module.exports = { parseClinicLanConfig, resolveLanPort };
