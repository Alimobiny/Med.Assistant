import { createResource } from './useResource.js';
import { staffApi } from './resources.js';

// RULES.md #6 — the doctor roster is read by pickers across screens (finance
// payment form, appointment form, standalone encounter form…). One shared
// resource: the first consumer fetches, the rest reuse the 30s cache;
// StaffFormModal invalidates after a staff create/update so pickers never
// offer a stale roster.
export const doctorResource = createResource(() => staffApi.doctors(), { ttlMs: 30000 });
