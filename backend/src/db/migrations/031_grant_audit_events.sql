-- 031: grant audit events (S05, Path C — structured grant ledger).
--
-- 030 established the bar for exceptional clinical events: structured,
-- queryable, reason-carrying, append-only. The S05 audit proved the grant
-- governance trail did NOT meet that bar, for the most dangerous capability
-- in the app:
--
--   * permission/role changes were audited only as free Persian text in
--     activity_log, with the subject recorded as a MUTABLE role label (a
--     rename rewrites the meaning of history) and before/after buried inside
--     a sentence — not queryable.
--   * reason was optional everywhere, including clinical_override grants.
--   * activity_log was fully rewritten by restore — an admin could purge the
--     entire governance trail by restoring any older backup (fixed in S05 by
--     the append-only merge; this table gets the same treatment and never
--     depended on that fix to survive).
--
-- Events (CHECK-enforced):
--   permission_set  a role_permissions cell changed (module/before/after).
--                   Reason is REQUIRED by the route whenever the module is
--                   clinical/clinical_override.
--   role_assigned   a user's role was set (before/after = role keys) — the
--                   indirect capability transfer path (e.g. -> doctor hands
--                   clinical:edit). Reason required for sensitive roles.
--   role_created    a custom role was created.
--   role_deleted    a custom role was deleted (the destroyed matrix is no
--                   longer recoverable anywhere else — the snapshot rides in
--                   the reason payload).
--
-- Design notes (mirrors 030 where it fits):
--   * reason NOT NULL at the schema; optional-reason paths store ''.
--   * actor/subject_user SET NULL on user delete — the ledger must survive
--     its references; subject_role keeps the historical key even after the
--     role row is gone (role_deleted included).
--   * The route writes this row INSIDE the same tx() as the mutation
--     (db/index.js exports tx): a failed audit insert rolls the grant back —
--     "both or neither".
--   * Restore merges this table append-only (routes/backup.js APPEND_ONLY);
--     no code path UPDATEs or DELETEs from it.
CREATE TABLE IF NOT EXISTS grant_audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL CHECK (event_type IN ('permission_set', 'role_assigned', 'role_created', 'role_deleted')),
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  subject_role TEXT NOT NULL,
  subject_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  module TEXT,
  before_access TEXT,
  after_access TEXT,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_grant_audit_events_type ON grant_audit_events(event_type, created_at);
CREATE INDEX IF NOT EXISTS idx_grant_audit_events_subject ON grant_audit_events(subject_role, created_at);
CREATE INDEX IF NOT EXISTS idx_grant_audit_events_actor ON grant_audit_events(actor_id, created_at);
