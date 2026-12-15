import { createResource } from './useResource.js';
import { patientsApi } from './resources.js';

// RULES.md #6 — the (unfiltered) patient list is read by pickers across
// screens (appointment form, standalone encounter form, lab request form…).
// One shared resource: the first consumer fetches, the rest reuse the 30s
// cache; PatientFormModal invalidates after a create/update so pickers never
// offer a stale roster. Only the full list is cached — a `q` search stays a
// direct patientsApi.list(q) call because its result is per-query.
export const patientResource = createResource(() => patientsApi.list(), { ttlMs: 30000 });
