import { Router } from 'express';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { todayIso, isoToJalaliDisplay } from '../../utils/jalaali.js';
import { utcStamp } from '../../utils/stamps.js';
import {
  boardFor, watchedPatients, patientRef, isWatched, watchPatient, unwatchPatient, assignableUsers, attentionFor,
} from './queries.js';

// «میز کار چندبیماره» — the multi-patient clinical board. One screen, every
// patient the signed-in clinician is responsible for, and per patient only
// what the database actually holds: attention counts, an explicit watchlist,
// unreviewed results and pending requests. No inferred severity, no invented
// vitals, no cross-patient mixing — each count is scoped to its own patient.
//
// Two-layer contract (like every module here): this file only validates and
// orchestrates; every DB statement lives in queries.js.
//
// Gated on the existing patients module permission (like the other clinical
// domains): view to read the board, edit to change the watchlist.

const router = Router();

// Recorded stamps are UTC; utcStamp renders them in the local zone (see
// utils/stamps.js). Due moments are wall-clock local and never shifted.
function stamp(s) {
  return utcStamp(s);
}

// The board itself. `nowHm` is passed into the query layer so the
// overdue/due-soon math follows the clinic's wall clock, not the server's UTC.
router.get('/board', requireModule('patients', 'view'), (req, res) => {
  const d = new Date();
  const nowHm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  res.json(
    boardFor(req.user.id, todayIso(), nowHm).map((row) => ({
      ...row,
      lastActivity: stamp(row.lastActivityAt),
    }))
  );
});

router.get('/watchlist', requireModule('patients', 'view'), (req, res) => {
  res.json(watchedPatients(req.user.id));
});

// Adding a patient to MY board is a personal organization action — it stores
// only a (user, patient) pair, no clinical data — but it still requires
// patients:edit to keep the gate uniform with the module.
router.post('/watchlist', requireModule('patients', 'edit'), (req, res) => {
  const b = req.body || {};
  const unknown = Object.keys(b).filter((k) => !['patientId', 'note'].includes(k));
  if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
  const patientId = Number(b.patientId);
  if (!patientId) return res.status(400).json({ error: 'شناسهٔ بیمار الزامی است.' });
  const patient = patientRef(patientId);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  const note = String(b.note || '').slice(0, 300);
  watchPatient(req.user.id, patientId, note);
  logActivity(req, `«${patient.name}» به میز کار اضافه شد`, 'personal_injury');
  res.status(201).json({ patientId, watched: true });
});

router.delete('/watchlist/:patientId', requireModule('patients', 'edit'), (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!patientId) return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  if (!isWatched(req.user.id, patientId)) return res.status(404).json({ error: 'این بیمار در میز کار شما نیست.' });
  unwatchPatient(req.user.id, patientId);
  res.json({ patientId, watched: false });
});

// Who a task can be assigned to (active users with patients access). Exposed
// to any board viewer — assigning responsibility is part of using the board
// honestly (the name next to «مسئول اجرا» must be a real login).
router.get('/assignees', requireModule('patients', 'view'), (req, res) => {
  res.json(assignableUsers());
});

// «مرکز پیگیری» — the signed-in user's in-app follow-up center: due-arrived,
// due-soon (own lead window), physician-review queue and unreviewed results,
// scoped to the same responsibility set as the board. `notified` on a
// due-arrived row is an honest marker, not workflow state: false means no
// desktop notification has been DELIVERED for this occasion yet (e.g. it
// came due while the app was closed).
router.get('/attention', requireModule('patients', 'view'), (req, res) => {
  const d = new Date();
  const nowHm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const a = attentionFor(req.user.id, todayIso(), nowHm);

  const taskFields = (t) => ({
    id: t.id,
    patientId: t.patient_id,
    patientName: t.patient_name,
    title: t.title,
    dueDate: t.due_date || null,
    dueDateDisplay: t.due_date ? isoToJalaliDisplay(t.due_date) : null,
    dueTime: t.due_time || '',
    overdue: !!t.overdue,
    priority: t.priority,
    assignedToName: t.assigned_to_name || null,
    reviewRequired: !!t.review_required,
    reviewStatus: t.review_status || null,
  });

  res.json({
    scopePatients: a.scopePatients,
    settings: { dueSoonMinutes: a.dueSoonMinutes },
    dueArrived: a.dueArrived.map((t) => ({ ...taskFields(t), notified: !!t.notified })),
    dueSoon: a.dueSoon.map(taskFields),
    awaitingReview: a.awaitingReview.map((t) => ({
      ...taskFields(t),
      status: t.status,
      doneByName: t.done_by_name || null,
      doneAt: utcStamp(t.done_at),
    })),
    unreviewedResults: a.unreviewedResults.map((r) => ({
      id: r.id,
      patientId: r.patient_id,
      patientName: r.patient_name,
      requestTitle: r.request_title,
      category: r.category,
      isAbnormal: !!r.is_abnormal,
      receivedAt: utcStamp(r.received_at),
      // S03 break-glass marker: the chapter was closed by managerial override,
      // the physician review is STILL outstanding (who/when only — no reason
      // on this no-full-text surface).
      overrideAt: r.override_at ? utcStamp(r.override_at) : null,
      overrideByName: r.override_by_name || null,
    })),
  });
});

export default router;
