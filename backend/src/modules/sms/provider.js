// SMS provider seam — DORMANT by owner directive (2026-11-09): the plumbing
// ships, NO real provider is connected and NO feature sends through it.
//
// This file is the ONE place a future SMS provider plugs in. Today:
//   * smsProviderName() reads SMS_PROVIDER, and 'none' is the ONLY supported
//     value — any other value (e.g. a provider name typed ahead of its
//     implementation) RESOLVES to 'none'. config.js validateEnv warns about
//     such a value at boot through the existing warning channel (printed by
//     server.js); the config inventory documents the same truth.
//   * sendSms() performs NO network I/O of any kind — no fetch, no http(s),
//     no DNS, no socket, no import of a networking module. It always answers
//     { ok: false, skipped: true, provider: 'none' }, which queueSms
//     (queries.js) records as a 'skipped' outbox row. app.js's doctrine stays
//     true: the assistant module is still the only one making outbound calls.
//
// FUTURE PROVIDER CONTRACT — connecting a provider (e.g. Kavenegar, SMS.ir) is
// ONE function to implement, because the outbox (migration 046 + queueSms)
// already records every attempt, write-ahead:
//   1. Add the provider's key to SUPPORTED_PROVIDERS below and teach the
//      SMS_PROVIDER check in src/config.js to accept it (+ docs/CONFIG.md).
//      Its credentials arrive as NEW env vars of kind 'secret' — inventory
//      and docs in the same change (RULES.md #7); never logged, never echoed.
//   2. Implement that provider's branch of sendSms({ phone, body }):
//        - phone: canonical Iranian mobile '09XXXXXXXXX' — queueSms has
//          already normalized and validated it before any provider call;
//        - body: trimmed, non-empty, at most 500 characters (queueSms);
//        - resolve { ok: true, provider } once the provider ACCEPTED the
//          message, or { ok: false, provider, error } on failure, where error
//          is a SHORT classified kind ('timeout', 'network', 'http_401', …) —
//          never a raw response body, URL or credential (S14 doctrine);
//        - never throw — queueSms still settles a throw defensively as
//          'failed' with the fixed kind 'provider_threw' (the raw message is
//          dropped on purpose);
//        - bound every request with a timeout, and keep the outbound host
//          fixed by configuration, never by input (the assistant provider's
//          SSRF stance) — and update app.js's outbound-requests note.
//   3. Nothing else changes: queueSms maps the answer onto the row (skipped →
//      'skipped'; ok → 'sent' + sent_at; otherwise 'failed' + error), and
//      GET /api/sms/status reports enabled:true by itself as soon as
//      smsProviderName() returns a real provider.
// Wiring a FEATURE (appointment reminders, recalls, …) to queueSms is a
// separate, owner-approved change — nothing in the app calls it today.

// The only provider this build knows. Order/shape is the extension point of
// step 1 above; it is frozen so nothing can register a provider at runtime.
export const SUPPORTED_PROVIDERS = Object.freeze(['none']);

// Read per call (not at import) so env changes and tests take effect without a
// re-import — the assistant provider's convention. Case/whitespace-insensitive;
// anything unsupported behaves exactly as 'none'.
export function smsProviderName() {
  const configured = String(process.env.SMS_PROVIDER ?? '').trim().toLowerCase();
  return SUPPORTED_PROVIDERS.includes(configured) ? configured : 'none';
}

// The send seam. Async on purpose: every real provider is a network call, so
// the contract is fixed now and connecting one never changes a caller.
// Provider 'none' sends nothing — the message stays only in the outbox row.
// eslint-disable-next-line no-unused-vars -- the contract's parameter shape; 'none' uses neither
export async function sendSms({ phone, body } = {}) {
  return { ok: false, skipped: true, provider: 'none' };
}
