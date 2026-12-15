import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cookieParser } from './middleware/cookies.js';
import { csrfProtection } from './middleware/csrf.js';
import { requireAuth } from './middleware/auth.js';
// S05 (Path B): health is more than liveness — the DB's migration currency and
// policy-table integrity back the answer. No PHI in any health payload.
import { bootIntegrityStatus } from './db/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

import authRoutes from './routes/auth.js';
import patientRoutes from './routes/patients/index.js';
import appointmentRoutes from './routes/appointments.js';
import transactionRoutes from './routes/transactions.js';
import inventoryRoutes from './routes/inventory.js';
import staffRoutes from './routes/staff.js';
import userRoutes from './routes/users.js';
import serviceRoutes from './routes/services.js';
import insurerRoutes from './routes/insurers.js';
import activityLogRoutes from './routes/activityLog.js';
import dashboardRoutes from './routes/dashboard.js';
import reportsRoutes from './routes/reports.js';
import reportExportRoutes from './routes/reportExport.js';
import permissionsRoutes from './routes/permissions.js';
import roleRoutes from './routes/roles.js';
import insuranceClaimsRoutes from './routes/insuranceClaims.js';
import backupRoutes from './routes/backup.js';
import messageRoutes from './routes/messages.js';
// Phase-1 personal workspace (Clinical Desk) — a module of its own, mounted
// like the feature routes but owned by modules/tasks (see ADR-001).
import deskRoutes from './modules/tasks/routes.js';
// Phase-2 personal clinical knowledge library — same personal-workspace
// contract as the desk: requireAuth only, every row owner-scoped.
import knowledgeRoutes from './modules/knowledge/routes.js';
// Clinical encounters (E10.1 vertical slice) — visit records for a patient,
// gated by the existing patients module permission (view/edit), exactly like
// the tooth chart and treatment plans inside routes/patients.js.
import encounterRoutes from './modules/encounters/routes.js';
// Medical history (شرح حال پزشکی) — one structured baseline history per
// patient; a second router on the /api/patients prefix (dual-router precedent
// of /api/reports) — its /:id/medical-history paths don't overlap patients.js.
import medicalHistoryRoutes from './modules/medical-history/routes.js';
// Lab/imaging follow-up (blueprint stage 2) — service requests, results with
// a mandatory review step, and follow-up tasks; patients-module gated.
import labFollowupRoutes from './modules/lab-followup/routes.js';
// Multi-patient clinical workstation — the board of patients the signed-in
// clinician is responsible for (watchlist + assigned work), with per-patient
// attention counts; patients-module gated like the other clinical domains.
import workstationRoutes from './modules/workstation/routes.js';
// Reliable reminders for timed clinical actions — the scheduler lives in the
// backend process (server.js starts it); these routes expose the user's
// reminder feed/settings (cookie auth) and the secret-gated desktop-agent
// channel (404 outside the Electron shell). No clinical content passes
// through either surface beyond ids/kinds/statuses.
import notifierRoutes, { desktopRouter as notifierDesktopRoutes } from './modules/notifier/routes.js';
// AI clinical assistant (M1, 2026-10-31 owner milestone) — decision-SUPPORT
// surface: H&P drafts from hospital documents, checklist-gap suggestions and
// knowledge-library Q&A. Doctrine (S03 heritage): the assistant PROPOSES, the
// physician DECIDES — no endpoint here writes clinic tables; drafts are saved
// by the doctor through the existing validated endpoints. Outbound HTTP is
// the assistant module's own layer: LLM/STT calls through
// modules/assistant/provider.js and — since 2026-11-08 — live PubMed lookups
// for note verification through modules/assistant/verifySources.js (fixed
// NCBI host, bibliographic metadata only, fail-open); no other module makes
// outbound requests. Both paths are always de-identified (redact.js) and
// always ledgered in assistant_log (migrations 032/044). Module-gated
// `assistant` — doctor-only by default, fail-closed for everyone else.
// Without ASSISTANT_LLM_* env the module is inert and the rest of the app is
// untouched (local-first).
import assistantRoutes from './modules/assistant/routes.js';
// M3 «مراقبت پیوسته»: فهرست مسائل (POMR — لنگرگاه «سیر بیماری»؛ ویزیت‌ها به
// مسئله‌ها زنجیر می‌شوند؛ هرگز حذف نمی‌شوند، فقط وضعیت عوض می‌شود) و
// برنامه‌های چکاپ دوره‌ای (intent ایستا؛ کارِ موعددار فقط از طریق
// follow_up_tasks — مولد خودکار در تیک scheduler با گیت
// DC_FOLLOWUP_PLANS_DISABLED). هر دو patients-gated + patientScope.
import problemsRoutes from './modules/problems/routes.js';
import followupPlansRoutes from './modules/followup-plans/routes.js';
// Prescriptions (نسخه‌ها) — per-patient drug list with the interaction-check
// engine (modules/prescriptions/engine.js): warnings are informational only,
// never a block. Patients-module gated like the other clinical domains.
import prescriptionRoutes from './modules/prescriptions/routes.js';
// «عبارات پرکاربرد» — the signed-in user's personal quick snippets for
// clinical text fields. Same personal-workspace contract as the desk and the
// knowledge library: requireAuth only, every row owner-scoped (migration 042).
import phraseRoutes from './modules/phrases/routes.js';
// «بستری و تحویل شیفت» — admissions board with an append-only shift handover
// ledger (migration 045; the last planned sidebar item, shipped). Patients-
// module gated + patientScope like the other clinical domains; the admission
// lifecycle is one-way (active → discharged, no reactivate in v1).
import inpatientRoutes from './modules/inpatient/routes.js';
// «پیامک (بیمار)» — DORMANT seam (migration 046, owner directive: plumbing
// only). Admin-only, read-only status + outbox; no send endpoint exists, the
// only provider is 'none' (modules/sms/provider.js makes NO outbound request)
// and no feature calls the internal queueSms seam yet.
import smsRoutes from './modules/sms/routes.js';
// «پرتال بیمار» (M11 WS1, migration 047) — the patient-facing surface.
// Patient portal: cookie dc_pat (its own JWT, typ:'pat', 12h) + its own
// double-submit CSRF pair dc_pat_csrf — a session COMPLETELY SEPARATE from
// the staff auth (dc_at). Cross-access is rejected on both sides (a staff
// cookie never authenticates on /api/portal and dc_pat never authenticates
// on staff routes) and pinned by test/portal.test.js. Staff side
// (/api/portal-staff) is the portal inbox/request queue/vitals view, gated
// by the ordinary staff module permissions + patient read scope.
import {
  patientRoutes as portalPatientRoutes,
  patientFeaturesRoutes as portalPatientFeaturesRoutes,
  staffRoutes as portalStaffRoutes,
} from './modules/portal/index.js';
// «حالت مطب (Wi-Fi)» (M11 WS2) — the admin-only toggle that makes this same
// backend reachable from the clinic's Wi-Fi (patients open /portal on their
// phones). State persists in <dataDir>/clinic-lan.json and is applied by the
// DESKTOP SHELL at the next app start (restart-based by owner decision: no
// IPC); the routes only read/write the file and report the live/effective
// state + LAN urls. The HTTP server itself is untouched (HOST/PORT already
// honored by server.js).
// حالت مطب: سوئیچ مدیر برای دسترسی برنامه از Wi-Fi مطب — وضعیت در فایل
// clinic-lan.json ذخیره و با ری‌استارت اپ اعمال می‌شود (پوستهٔ دسکتاپ).
import clinicLanRoutes from './modules/clinic-lan/routes.js';
// M16 — چارچوب کامل: فاکتور رسمی (مالی، الگوی گیت transactions)، ارجاع و
// پیگیری بیرونی (بالینی، patients + scope)، و آموزش بیمار (الگوی دانش:
// requireAuth انلی).
import invoiceRoutes from './modules/invoices/routes.js';
import referralRoutes from './modules/referrals/routes.js';
import educationRoutes from './modules/education/routes.js';
// M17 — «پروفایل مطب»: the clinic's specialty (general | dental). One read for
// every signed-in role, one admin-only write; a visibility switch, never a
// data filter (module header + migration 052).
import clinicProfileRoutes from './modules/clinic-profile/routes.js';

const app = express();

app.disable('x-powered-by');

// Baseline security headers (kept minimal to avoid a helmet dependency).
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  next();
});

// Optional: only for deployments behind a same-host reverse proxy (e.g. nginx
// on 127.0.0.1) — trust its forwarded headers so req.ip reflects the real
// client for the login throttle. Off by default: direct LAN/desktop runs must
// not trust spoofable X-Forwarded-* headers.
// اختیاری: فقط برای اجرای پشت پروکسی معکوسِ هم‌میزبان، تا req.ip برای محدودسازی
// ورود، IP واقعی کلاینت را نشان دهد. پیش‌فرض خاموش — اجرای مستقیم روی شبکه یا
// دسکتاپ نباید به هدرهای قابل جعل اعتماد کند.
if (process.env.DC_TRUST_PROXY === '1') app.set('trust proxy', 'loopback');

app.use(cors({ origin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173', credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser);
app.use(csrfProtection);

// Avatars only. Clinical files under data/uploads/patient-files are NOT served
// statically (SEC-004): they stream through routes/patients.js
// `GET /api/patients/:id/files/:fileId/content`, which enforces the
// patients:view module permission per record. Avatars are staff/user profile
// pictures shown across the UI, so requireAuth (any logged-in user, no module
// permission) is the right gate for them.
//
// Caching: upload filenames are never reused for different content (see the
// avatar scheme in routes/auth.js and the `p<id>_<timestamp>_<random>` scheme
// in routes/patients.js — there is no update-in-place path, only
// create/delete). That makes them safe to treat as immutable, which takes a
// patient file with 20 X-rays from 20 conditional round-trips per page view to
// zero. `private` (not `public`) keeps PHI out of any shared proxy cache.
app.use(
  '/uploads/avatars',
  requireAuth,
  express.static(path.join(__dirname, '..', 'data', 'uploads', 'avatars'), {
    index: false,
    dotfiles: 'deny',
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    },
  })
);

app.use('/api/auth', authRoutes);
app.use('/api/patients', patientRoutes);
// Medical history sub-resource (GET/PUT /:id/medical-history) — patients-module gated.
app.use('/api/patients', medicalHistoryRoutes);
// Lab/imaging follow-up: requests, results, tasks — patients-module gated.
app.use('/api/lab-followup', labFollowupRoutes);
// Multi-patient workstation: board, watchlist, assignees — patients-module gated.
app.use('/api/workstation', workstationRoutes);
// Reminder feed + per-user lead settings (cookie auth) and /api/desktop/*
// (secret auth, 404 outside the Electron shell). No clinical content passes
// through either surface beyond ids/kinds/statuses.
app.use('/api/notifications', notifierRoutes);
app.use('/api/desktop', notifierDesktopRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/users', userRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/insurers', insurerRoutes);
app.use('/api/activity-log', activityLogRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/reports', reportsRoutes);
// Second router on the same prefix: the chart aggregates above and the Excel
// export below share /api/reports but have no overlapping paths.
app.use('/api/reports', reportExportRoutes);
app.use('/api/permissions', permissionsRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/insurance-claims', insuranceClaimsRoutes);
app.use('/api/backup', backupRoutes);
app.use('/api/messages', messageRoutes);
// Personal per-user workspace: tasks + versioned templates, requireAuth only
// (no clinic module permission — every user gets their own desk).
app.use('/api/desk', deskRoutes);
// Personal per-user clinical knowledge library: versioned knowledge items +
// cited sources. Same guard model as the desk.
app.use('/api/knowledge', knowledgeRoutes);
// Clinical encounters: visit records per patient, patients-module gated.
app.use('/api/encounters', encounterRoutes);
// AI clinical assistant: proposals only — every clinic write stays with the
// existing validated endpoints (see the module header comment above).
app.use('/api/assistant', assistantRoutes);
// Problem list (سیر بیماری) + recurring checkup plans — patients-gated.
app.use('/api/problems', problemsRoutes);
app.use('/api/followup-plans', followupPlansRoutes);
// Prescriptions (drug list + interaction check) — patients-gated.
app.use('/api/prescriptions', prescriptionRoutes);
// Personal quick phrases for clinical text fields — requireAuth only, every
// row owner-scoped to the caller (same guard model as the desk).
app.use('/api/phrases', phraseRoutes);
// Inpatient admissions + shift handovers — patients-gated, patientScope-bounded.
app.use('/api/inpatient', inpatientRoutes);
// Dormant SMS seam: admin-only GET /status + /outbox — nothing can send.
app.use('/api/sms', smsRoutes);
// Patient portal: the /api/portal patient surface (cookie dc_pat, separate
// from staff auth — cross-access rejected, pinned by tests) and the staff
// side at /api/portal-staff (staff auth + patients module + scope).
// پرتال بیمار: سطح بیمار در /api/portal با کوکی مستقل dc_pat (جدا از ورود
// پرسنل — عبور متقابل رد و در تست‌ها پین شده) و سمت پرسنل در
// /api/portal-staff.
app.use('/api/portal', portalPatientRoutes);
// M13 additions on the same prefix (dual-router precedent of /api/patients):
// uploads / self-cancellation / billing — same dc_pat auth + dc_pat_csrf pair.
app.use('/api/portal', portalPatientFeaturesRoutes);
app.use('/api/portal-staff', portalStaffRoutes);
// Clinic-LAN mode (حالت مطب): admin-only GET/PUT /api/clinic-lan — the saved
// file + what this process is actually running + the LAN urls to scan.
app.use('/api/clinic-lan', clinicLanRoutes);
// M16 — formal invoices (finance-gated like transactions; the numbered
// printable document complementing the money ledger).
app.use('/api/invoices', invoiceRoutes);
// M16 — external referral tracking (clinical: patients module + patientScope
// on every operation, the prescriptions/encounters model).
app.use('/api/referrals', referralRoutes);
// M16 — patient education: snapshot-sharing knowledge items to the portal
// (login-only like the knowledge library; the privacy rules live in the
// module header and are pinned by test/patient-education.test.js).
app.use('/api/education', educationRoutes);
// M17 — clinic specialty profile: GET for every signed-in role, PUT admin-only.
app.use('/api/clinic-profile', clinicProfileRoutes);
// Scheduled automatic encrypted backups — same in-process scheduler doctrine
// as the notifier's (that one boots from server.js; this one boots with the
// app, in one import+init line). The timer is unref'd and single-flight, a
// tick without the configured hour is a pure no-op, and
// DC_AUTO_BACKUP_DISABLED=1 creates no timer at all — so importing app.js in
// tests stays side-effect-free unless the run hour actually matches.
import('./modules/autobackup/scheduler.js').then(({ startAutoBackupScheduler }) => startAutoBackupScheduler()).catch((e) => console.error(`[autobackup] scheduler boot failed: ${e?.message || e}`));

// S05 (Path B): an open SQLite connection is not security health. The check
// verifies the migration ledger is current and the critical policy tables
// exist (db/index.js verifyBootIntegrity); anything else reports 503 so an
// orchestrator never routes users to a policy-degraded instance.
app.get('/api/health', (req, res) => {
  try {
    const s = bootIntegrityStatus();
    if (!s.ok) {
      return res.status(503).json({ ok: false, db: 'migrations-stale', applied: s.applied, expected: s.expected });
    }
    return res.json({ ok: true, db: 'ok', migrations: `${s.applied}/${s.expected}`, grantWarnings: s.grantWarnings });
  } catch (e) {
    // SEC-02 (S14): the health error is a fixed generic message — never
    // e.message, which can name SQLite internals, file paths or SQL.
    console.error('health check failed:', e);
    return res.status(503).json({ ok: false, db: 'inconsistent', detail: 'بررسی سلامت پایگاه داده ناموفق بود.' });
  }
});

// Serve the built frontend from the same origin when a build exists (production /
// Docker single-container). In dev (no dist) this is skipped and Vite serves it.
//
// Caching (M14 PWA) — same doctrine as the avatars mount above, decided by path:
//   * /assets/ and /fonts/ are content-hashed by Vite (the file NAME changes
//     with the content), so they are immutable-safe: one year, zero conditional
//     round-trips per page view.
//   * Everything else — index.html, sw.js, both webmanifests, the PWA icons
//     (NOT hashed; they are replaceable files) — is `no-cache`: always
//     revalidate, so a deployed update lands on the next reload and the
//     service worker / manifest never go stale behind a heuristic cache.
// کش dist: فقط پوشه‌های هش‌شدهٔ assets و fonts یک‌ساله immutable می‌شوند؛
// index و sw و مانیفست‌ها همیشه revalidate می‌شوند تا آپدیت فوری برسد.
const distDir = path.join(__dirname, '..', '..', 'frontend', 'dist');
if (fs.existsSync(distDir)) {
  app.use(
    express.static(distDir, {
      setHeaders: (res, filePath) => {
        const sep = path.sep;
        const hashed = filePath.includes(`${sep}assets${sep}`) || filePath.includes(`${sep}fonts${sep}`);
        res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    })
  );
  // SPA fallback: any non-API/non-uploads GET returns index.html so client-side
  // routing works on refresh/deep-links. Every deep link is served through
  // here, so index must revalidate exactly like the static copy above.
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.use((req, res) => res.status(404).json({ error: 'یافت نشد.' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // SEC-02 (S14) — two deliberately different faces of the same handler:
  //   * err.status set and < 500 → an OPERATIONAL error raised by a route on
  //     purpose (400/401/403/404/428 …). Those messages are the routes' own
  //     safe Persian texts and must keep reaching the client unchanged.
  //   * anything else → an INTERNAL fault. The client gets a generic message
  //     plus a short correlation id (8 hex) — never the raw err.message,
  //     which can leak paths, SQL or library internals. The same ref appears
  //     in the server-side log line, so a user report maps to exactly one
  //     logged error; the stack stays server-side only.
  if (err && Number.isFinite(err.status) && err.status < 500) {
    return res.status(err.status).json({ error: err.message || 'خطای داخلی سرور' });
  }
  const ref = crypto.randomBytes(4).toString('hex');
  console.error(`[internal-error ref=${ref}]`, err);
  res.status(500).json({ error: 'خطای داخلی سرور', ref });
});

export default app;
