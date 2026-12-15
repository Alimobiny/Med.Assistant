-- 030: clinical audit events (S03, Agent C — request closure & break-glass).
--
-- A dedicated, queryable audit ledger for the two exceptional closure paths
-- the S03 owner decisions added on top of the normal physician review:
--
--   request_close_unreviewed
--     A service request whose follow-up chapter was closed while at least one
--     of its results is still UNREVIEWED (owner decision 5). Permitted, but
--     only with an explicit warning in the UI and a backend-validated,
--     non-empty reason. Closing NEVER marks the result reviewed and never
--     removes it from the attention/summary queues — the reason this happened
--     must be attributable after the fact, hence this row.
--
--   request_close_clean
--     The same closure endpoint used when NO unreviewed result remains (rare:
--     review normally closes the request itself). The reason is optional on
--     this path (stored as '' when absent), but the closure is still audited
--     with its own distinct type so every status change to 'closed' outside
--     the review flow has a ledger row (design choice, S03 Agent C).
--
--   override_result_close
--     The break-glass managerial path (owner decision 6): a user holding the
--     independently granted `clinical_override` capability (never seeded for
--     any role, admin included) closed the request of an unreviewed result
--     under explicit managerial authorization. This is deliberately NOT a
--     physician review: reviewed_by/review_status stay untouched and the event
--     type keeps it distinguishable from any normal review trail.
--
-- Design notes (mirrors the 028 precedent where it fits):
--   * ref_table/ref_id + CHECK — the affected clinical row, so events are
--     queryable per request/result/task without FK coupling to a single table.
--   * reason NOT NULL — the mandatory reason is enforced at the schema level,
--     not only in route validation.
--   * actor/patient are SET NULL on user/patient delete: an audit ledger must
--     survive the deletion of its references; the textual record stays.
--   * The route writes this row INSIDE the same `tx()` as the status change
--     (db/index.js exports tx): if the audit insert fails, the whole
--     operation rolls back — audit-first, "both or neither".
CREATE TABLE IF NOT EXISTS clinical_audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL CHECK (event_type IN ('request_close_unreviewed', 'request_close_clean', 'override_result_close')),
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ref_table TEXT NOT NULL CHECK (ref_table IN ('service_requests', 'lab_results', 'follow_up_tasks')),
  ref_id INTEGER NOT NULL,
  patient_id INTEGER REFERENCES patients(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_clinical_audit_events_type ON clinical_audit_events(event_type, created_at);
CREATE INDEX IF NOT EXISTS idx_clinical_audit_events_ref ON clinical_audit_events(ref_table, ref_id);
