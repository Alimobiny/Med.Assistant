import db from '../db/index.js';

// S05 (Path C, migration 031): the structured grant ledger writer. Callers
// write inside the same tx() as the mutation itself — a failed insert rolls
// the grant back, so a permission change can never land without its audit
// row ("both or neither", same contract as clinical_audit_events/030).
//
// reason is NOT NULL at the schema; routes enforce a non-empty reason where
// policy demands it (clinical modules, sensitive role assignment) and pass ''
// for the genuinely optional paths — mirroring 030's request_close_clean.
export function recordGrantEvent(e) {
  db.prepare(
    `INSERT INTO grant_audit_events
       (event_type, actor_id, subject_role, subject_user_id, module, before_access, after_access, reason)
     VALUES (@eventType, @actorId, @subjectRole, @subjectUserId, @module, @beforeAccess, @afterAccess, @reason)`
  ).run({
    eventType: e.eventType,
    actorId: e.actorId ?? null,
    subjectRole: e.subjectRole,
    subjectUserId: e.subjectUserId ?? null,
    module: e.module ?? null,
    beforeAccess: e.beforeAccess ?? null,
    afterAccess: e.afterAccess ?? null,
    reason: String(e.reason ?? ''),
  });
}
