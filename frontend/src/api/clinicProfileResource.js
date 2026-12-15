import { createResource } from './useResource.js';
import { clinicProfileApi } from './resources.js';

// «پروفایل مطب» (M17) — the clinic's SPECIALTY: one clinic-wide setting.
// It decides which specialty surfaces are shown. The dental chart, the
// treatment plans and everything that hangs off a treatment plan (the plan
// picker in the payment form, the insurance claim) belong to a DENTAL clinic
// and are shown only there. Nothing else about the app depends on it.
//
// What it is NOT: a migration, a filter on data, or a mode that hides rows.
// It is a visibility switch over the UI. A clinic that flips it back sees
// every record exactly where it was.
export const SPECIALTY = Object.freeze({ GENERAL: 'general', DENTAL: 'dental' });

// What every consumer sees until the server answers — and what a consumer
// rendered outside the provider sees. The safe default is a GENERAL clinic:
// dental surfaces stay hidden unless the server positively says «دندان‌پزشکی».
// A slow or failed read therefore never shows a general clinic a 32-tooth
// chart; a dental clinic sees it a moment later, when the answer lands.
export const GENERAL_PROFILE = Object.freeze({
  specialty: SPECIALTY.GENERAL,
  isDental: false,
  loaded: false,
  error: null,
  options: [],
  refresh: () => {},
});

// RULES.md #6 — one shared resource for a value every gated screen reads. It
// changes only when the admin edits it, so a long ttl is right; the card
// invalidates after a save. A failed read is not cached (useResource), so
// the next mount retries and the default above covers the gap.
export const clinicProfileResource = createResource(() => clinicProfileApi.get(), { ttlMs: 300000 });

// Anything the server sends that is not a known specialty reads as GENERAL —
// an unknown value must never widen what is shown. `options` is the server's
// own option list ([{value, label}]), carried along so the Settings card can
// never offer a value the server would reject.
export function profileFrom(data, error = null) {
  const isDental = data?.specialty === SPECIALTY.DENTAL;
  // Loaded only on a non-empty string: an empty value is no answer at all.
  if (!error && typeof data?.specialty === 'string' && data.specialty !== '') {
    return {
      specialty: isDental ? SPECIALTY.DENTAL : SPECIALTY.GENERAL,
      isDental,
      // The server's Persian label; the known fallback only when it is missing.
      label: typeof data.label === 'string' && data.label ? data.label : isDental ? 'مطب دندان‌پزشکی' : 'مطب عمومی',
      loaded: true,
      error: null,
      options: Array.isArray(data.specialties) ? data.specialties : [],
      refresh: () => {},
    };
  }
  // Not loaded (an error, or nothing the server vouches for): the safe
  // default, whatever a half-arrived payload might have said.
  return { ...GENERAL_PROFILE, error };
}
