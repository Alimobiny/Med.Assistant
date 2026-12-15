import db from '../../db/index.js';

// «پروفایل مطب» (M17) — the clinic's specialty: one row in clinic_settings
// (migration 052). It is a visibility switch over specialty surfaces (dental
// chart, treatment plans, the insurance claim that hangs off them) — never a
// filter on data. See the migration header for the full doctrine.
//
// The values are STABLE identifiers: the frontend gates on them, so they are
// never renamed; the Persian labels live in routes.js.

export const SPECIALTIES = Object.freeze(['general', 'dental']);
export const DEFAULT_SPECIALTY = 'general';
const SETTING_NAME = 'specialty';

// An absent, empty or unknown value reads as GENERAL: whatever the row says,
// an unknown specialty must never widen what the app shows.
export function getSpecialty(handle = db) {
  const row = handle.prepare('SELECT value FROM clinic_settings WHERE name = ?').get(SETTING_NAME);
  return SPECIALTIES.includes(row?.value) ? row.value : DEFAULT_SPECIALTY;
}

// The one write. `userId` is the admin who changed it; NULL (ON DELETE SET
// NULL in 052) if that account is later removed — the setting itself stays.
export function setSpecialty(value, userId, handle = db) {
  if (!SPECIALTIES.includes(value)) {
    throw new RangeError(`unknown specialty: ${String(value)}`);
  }
  handle
    .prepare(
      `INSERT INTO clinic_settings (name, value, updated_by, updated_at) VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(name) DO UPDATE SET
         value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    )
    .run(SETTING_NAME, value, userId ?? null);
  return getSpecialty(handle);
}
