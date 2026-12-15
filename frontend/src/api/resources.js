import { api, download, postBytes } from './client.js';
import { usesV2Fields } from '../utils/medicalHistoryOptions.js';

export const authApi = {
  login: (username, password) => api.post('/auth/login', { username, password }),
  logout: () => api.post('/auth/logout'),
  me: () => api.get('/auth/me'),
  // Rotate the session (new access + refresh). The frontend calls this on a
  // timer so an always-open clinic tab never has its session lapse.
  refresh: () => api.post('/auth/refresh'),
  changePassword: (currentPassword, newPassword) => api.post('/auth/change-password', { currentPassword, newPassword }),
  updateProfile: (name) => api.put('/auth/profile', { name }),
  updateUsername: (username) => api.put('/auth/username', { username }),
  uploadAvatar: (file) => {
    const fd = new FormData();
    fd.append('avatar', file);
    return api.upload('/auth/avatar', fd);
  },
  removeAvatar: () => api.delete('/auth/avatar'),
};

export const patientsApi = {
  list: (q) => api.get(`/patients${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  get: (id) => api.get(`/patients/${id}`),
  create: (data) => api.post('/patients', data),
  update: (id, data) => api.put(`/patients/${id}`, data),
  remove: (id) => api.delete(`/patients/${id}`),
  // M17 — what deleting this patient would do: {blocked, removed, kept}, each
  // a list of {key, label, count}. Same guard as the DELETE itself.
  deletionImpact: (id) => api.get(`/patients/${id}/deletion-impact`),
  addRecord: (id, kind, value) => api.post(`/patients/${id}/${kind}`, { value }),
  removeRecord: (id, kind, recordId) => api.delete(`/patients/${id}/${kind}/${recordId}`),
  addHistory: (id, title, date) => api.post(`/patients/${id}/history`, { title, date }),
  addFile: (id, { name, fileType, file }) => {
    const fd = new FormData();
    fd.append('name', name);
    fd.append('fileType', fileType);
    if (file) fd.append('file', file);
    return api.upload(`/patients/${id}/files`, fd);
  },
  removeFile: (id, fileId) => api.delete(`/patients/${id}/files/${fileId}`),
  toothChart: (id) => api.get(`/patients/${id}/tooth-chart`),
  setTooth: (id, tooth, status) => api.put(`/patients/${id}/tooth-chart/${tooth}`, { status }),
  treatmentPlans: (id) => api.get(`/patients/${id}/treatment-plans`),
  addTreatmentPlan: (id, data) => api.post(`/patients/${id}/treatment-plans`, data),
  updateTreatmentPlan: (planId, data) => api.put(`/patients/treatment-plans/${planId}`, data),
  cycleTreatmentStatus: (planId) => api.patch(`/patients/treatment-plans/${planId}/cycle`),
  removeTreatmentPlan: (planId) => api.delete(`/patients/treatment-plans/${planId}`),
  materials: (planId) => api.get(`/patients/treatment-plans/${planId}/materials`),
  addMaterial: (planId, data) => api.post(`/patients/treatment-plans/${planId}/materials`, data),
  removeMaterial: (planId, materialId) => api.delete(`/patients/treatment-plans/${planId}/materials/${materialId}`),
};

export const appointmentsApi = {
  list: (params) => api.get(`/appointments${params ? `?${new URLSearchParams(params)}` : ''}`),
  create: (data) => api.post('/appointments', data),
  update: (id, data) => api.put(`/appointments/${id}`, data),
  setStatus: (id, status) => api.patch(`/appointments/${id}/status`, { status }),
  remove: (id) => api.delete(`/appointments/${id}`),
};

// «ویزیت‌های بالینی» — clinical visit records per patient. Server-side every
// endpoint is gated on the patients module (view/edit) and the list row is
// minimal (no clinical note text); detail/edit carry the full draft.
export const encountersApi = {
  list: (params) => api.get(`/encounters${params ? `?${new URLSearchParams(params)}` : ''}`),
  get: (id) => api.get(`/encounters/${id}`),
  create: (data) => api.post('/encounters', data),
  update: (id, data) => api.put(`/encounters/${id}`, data),
};

// «شرح حال پزشکی» — one structured, checkbox-first baseline history per
// patient (schema-versioned JSON, validated server-side). get() returns
// { data: null } when nothing is recorded yet; save() is an upsert. The
// caller (MedicalHistoryTab) already strips the v2 keys for an untouched
// document; the version is derived from the same rule — v2 only when the
// payload actually carries a v2 field, never a forced upgrade.
export const medicalHistoryApi = {
  get: (patientId) => api.get(`/patients/${patientId}/medical-history`),
  save: (patientId, data) =>
    api.put(`/patients/${patientId}/medical-history`, { schemaVersion: usesV2Fields(data) ? 2 : 1, data }),
};

// «پیگیری نتایج» — service requests, results with a mandatory review step,
// and follow-up tasks (blueprint stage 2). Result bodies are readable at
// view level server-side; the clinical decision writes need the `clinical`
// capability and the break-glass override-close needs `clinical_override`.
export const labFollowupApi = {
  summary: () => api.get('/lab-followup/summary'),
  listRequests: (params) => api.get(`/lab-followup/requests${params ? `?${new URLSearchParams(params)}` : ''}`),
  getRequest: (id) => api.get(`/lab-followup/requests/${id}`),
  createRequest: (data) => api.post('/lab-followup/requests', data),
  updateRequest: (id, data) => api.put(`/lab-followup/requests/${id}`, data),
  // S03 audited closure — reason is validated server-side when the request
  // still has an unreviewed result; the response carries `unreviewedResults`
  // (how many unreviewed items remain tracked after the closure).
  closeRequest: (id, data) => api.post(`/lab-followup/requests/${id}/close`, data),
  recordResult: (requestId, data) => api.post(`/lab-followup/requests/${requestId}/results`, data),
  listResults: (params) => api.get(`/lab-followup/results${params ? `?${new URLSearchParams(params)}` : ''}`),
  reviewResult: (id, data) => api.post(`/lab-followup/results/${id}/review`, data),
  // S03 break-glass — managerial override-close of an unreviewed result;
  // reason is always mandatory and the override is audited, never a review.
  overrideCloseResult: (id, data) => api.post(`/lab-followup/results/${id}/override-close`, data),
  // Numeric-result trends per patient: one series per request title, points
  // ascending by date (numeric results only — text-only results never chart).
  trends: (patientId) => api.get(`/lab-followup/trends?patientId=${patientId}`),
  listTasks: (params) => api.get(`/lab-followup/tasks${params ? `?${new URLSearchParams(params)}` : ''}`),
  getTask: (id) => api.get(`/lab-followup/tasks/${id}`),
  createTask: (data) => api.post('/lab-followup/tasks', data),
  updateTask: (id, data) => api.put(`/lab-followup/tasks/${id}`, data),
  completeTask: (id) => api.post(`/lab-followup/tasks/${id}/complete`),
  reviewTask: (id, note) => api.post(`/lab-followup/tasks/${id}/review`, { note }),
  cancelTask: (id, reason) => api.post(`/lab-followup/tasks/${id}/cancel`, { reason }),
};

// «میز کار بالینی» — the multi-patient board. The server unions the user's
// watchlist with patients their assigned work points at; counts are per
// patient and never mixed.
export const workstationApi = {
  board: () => api.get('/workstation/board'),
  attention: () => api.get('/workstation/attention'),
  assignees: () => api.get('/workstation/assignees'),
  watch: (patientId, note) => api.post('/workstation/watchlist', { patientId, note }),
  unwatch: (patientId) => api.delete(`/workstation/watchlist/${patientId}`),
};

// «یادآوری‌ها» — the signed-in user's reminder feed (delivery status of what
// was toasted / failed to toast) and their own «نزدیک سررسید» lead setting.
// Contains no clinical content server-side: kinds, statuses and times only.
export const notificationsApi = {
  feed: () => api.get('/notifications/feed'),
  markSeen: (ids) => api.post('/notifications/seen', { ids }),
  getSettings: () => api.get('/notifications/settings'),
  saveSettings: (dueSoonMinutes) => api.put('/notifications/settings', { dueSoonMinutes }),
};

export const transactionsApi = {
  list: (patientId) => api.get(`/transactions${patientId ? `?patientId=${patientId}` : ''}`),
  create: (data) => api.post('/transactions', data),
  update: (id, data) => api.put(`/transactions/${id}`, data),
  remove: (id) => api.delete(`/transactions/${id}`),
};

export const inventoryApi = {
  list: (category) => api.get(`/inventory${category ? `?category=${encodeURIComponent(category)}` : ''}`),
  summary: () => api.get('/inventory/summary'),
  movements: (id) => api.get(`/inventory/${id}/movements`),
  create: (data) => api.post('/inventory', data),
  update: (id, data) => api.put(`/inventory/${id}`, data),
  movement: (id, data) => api.post(`/inventory/${id}/movement`, data),
  remove: (id) => api.delete(`/inventory/${id}`),
};

export const staffApi = {
  list: () => api.get('/staff'),
  doctors: () => api.get('/staff/doctors'),
  create: (data) => api.post('/staff', data),
  update: (id, data) => api.put(`/staff/${id}`, data),
  createLogin: (id, systemRole) => api.post(`/staff/${id}/login`, { systemRole }),
  revokeLogin: (id) => api.delete(`/staff/${id}/login`),
  remove: (id) => api.delete(`/staff/${id}`),
  // Accounting + leave ledger (month-end settlement).
  ledger: (id) => api.get(`/staff/${id}/ledger`),
  addLedger: (id, data) => api.post(`/staff/${id}/ledger`, data),
  removeLedger: (recordId) => api.delete(`/staff/ledger/${recordId}`),
};

export const usersApi = {
  list: () => api.get('/users'),
  create: (data) => api.post('/users', data),
  update: (id, data) => api.put(`/users/${id}`, data),
  resetPassword: (id) => api.post(`/users/${id}/reset-password`),
  remove: (id) => api.delete(`/users/${id}`),
};

export const permissionsApi = {
  get: () => api.get('/permissions'),
  // S05: `reason` rides along — the server requires it for the clinical
  // capability modules (structured grant ledger, migration 031).
  set: (role, module, access, reason) => api.put('/permissions', { role, module, access, reason }),
  // S09 (Wave A): admin-only security observability — the boot grant warnings
  // with their per-row ledger label. 403 for every non-admin persona.
  grantWarnings: () => api.get('/permissions/grant-warnings'),
};

export const rolesApi = {
  list: () => api.get('/roles'),
  create: (label) => api.post('/roles', { label }),
  rename: (key, label) => api.put(`/roles/${key}`, { label }),
  remove: (key) => api.delete(`/roles/${key}`),
};

export const servicesApi = {
  list: (activeOnly) => api.get(`/services${activeOnly ? '?activeOnly=1' : ''}`),
  create: (data) => api.post('/services', data),
  update: (id, data) => api.put(`/services/${id}`, data),
  setActive: (id, active) => api.patch(`/services/${id}/active`, { active }),
  remove: (id) => api.delete(`/services/${id}`),
};

export const insurersApi = {
  list: () => api.get('/insurers'),
  detail: (id) => api.get(`/insurers/${id}/detail`),
  create: (data) => api.post('/insurers', data),
  update: (id, data) => api.put(`/insurers/${id}`, data),
  setActive: (id, active) => api.patch(`/insurers/${id}/active`, { active }),
  remove: (id) => api.delete(`/insurers/${id}`),
};

export const insuranceClaimsApi = {
  list: (params) => api.get(`/insurance-claims${params ? `?${new URLSearchParams(params)}` : ''}`),
  create: (data) => api.post('/insurance-claims', data),
  setStatus: (id, status) => api.patch(`/insurance-claims/${id}/status`, { status }),
  remove: (id) => api.delete(`/insurance-claims/${id}`),
};

export const activityLogApi = {
  list: (limit) => api.get(`/activity-log${limit ? `?limit=${limit}` : ''}`),
};

export const dashboardApi = {
  summary: () => api.get('/dashboard/summary'),
};

// «دستیار هوشمند» (M1) — سه قابلیت روی یک زیرساخت: پیش‌نویس شرح‌حال از سند
// بیمارستان، شکاف‌های چک‌لیست پروندهٔ بیمار، و پرس‌وپاسخ از کتابخانهٔ دانش.
// سرور پیش از هر تماس خروجی، هویت بیمار را حذف می‌کند؛ پیش‌نویس‌ها فقط
// برمی‌گردند و ثبت نهایی از اندپوینت‌های معتبر خود پزشک انجام می‌شود.
export const assistantApi = {
  status: () => api.get('/assistant/status'),
  // patientId اختیاری: نام همان بیمار هم پیش از ارسال حذف و تماس در ledger
  // به پرونده پیوند می‌شود (وقتی از پروندهٔ بیمار باز شده باشد).
  hpDraft: (text, patientId) => api.post('/assistant/hp-draft', { text, ...(patientId ? { patientId } : {}) }),
  checklistGaps: (patientId, itemIds) => api.post('/assistant/checklist-gaps', { patientId, itemIds }),
  knowledgeAsk: (question) => api.post('/assistant/knowledge-ask', { question }),
  // «تحلیل روند آزمایش‌ها» — same redaction-first contract as the other
  // assistant calls; 503 with a clear error when the provider is unconfigured.
  labReview: (patientId) => api.post('/assistant/lab-review', { patientId }),
  // «تبدیل گفتار به متن» — a recorded audio Blob as multipart form data
  // (DictateButton); the server forwards it to the provider's transcriptions
  // endpoint and only the resulting TEXT comes back.
  transcribe: (formData) => api.upload('/assistant/transcribe', formData),
  // «صحت‌سنجی مطلب دانش» — atomic claims + preliminary verdicts + live
  // PubMed/reference links for one knowledge item; 503 when unconfigured.
  verifyNote: (itemId) => api.post('/assistant/verify-note', { itemId }),
};

// A restore archive is the size of the entire clinic and has to cross whatever
// reverse proxy / CDN sits in front of the app, all of which cap the body of a
// single request (ArvanCloud's cap is small enough that even a few-MB X-ray can
// 413). So the file is sent in 1 MB pieces — each its own tiny POST that clears
// any such cap — and the server reassembles it. The archive is uploaded ONCE:
// preview validates the assembled file and restore reuses it by id.
const CHUNK_SIZE = 1024 * 1024; // 1 MB

function randomUploadId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export const backupApi = {
  export: () => download('/backup/export'),

  // Stream `file` up in chunks (calling onProgress(0..1) as they land), then
  // validate it server-side. Returns { uploadId, summary }; pass the uploadId to
  // restore() to apply that same already-uploaded archive.
  async preview(file, onProgress) {
    const uploadId = randomUploadId();
    try {
      let offset = 0;
      if (onProgress) onProgress(0);
      while (offset < file.size) {
        const end = Math.min(offset + CHUNK_SIZE, file.size);
        const buf = await file.slice(offset, end).arrayBuffer();
        const resp = await postBytes('/backup/upload', buf, { params: { uploadId, offset } });
        // Guard the server contract: without a numeric `received` that moves
        // forward, a proxy quirk could exit the loop early and a truncated
        // archive would then be previewed as if it were complete.
        if (typeof resp?.received !== 'number' || resp.received <= offset) {
          throw new Error('پاسخ سرور در میانهٔ آپلود نامعتبر بود؛ دوباره تلاش کنید.');
        }
        offset = resp.received;
        if (onProgress) onProgress(file.size ? offset / file.size : 1);
      }
      const { summary } = await api.post('/backup/preview', { uploadId });
      return { uploadId, summary };
    } catch (err) {
      // Don't leave a half-finished upload sitting on the server.
      api.post('/backup/upload/abort', { uploadId }).catch(() => {});
      throw err;
    }
  },

  restore: (uploadId) => api.post('/backup/restore', { uploadId }),
  abort: (uploadId) => api.post('/backup/upload/abort', { uploadId }).catch(() => {}),
};

export const reportsApi = {
  revenueByMonth: () => api.get('/reports/revenue-by-month'),
  treatmentStatus: () => api.get('/reports/treatment-status'),
  topServices: () => api.get('/reports/top-services'),
  patientGrowth: () => api.get('/reports/patient-growth'),
  appointmentStatus: () => api.get('/reports/appointment-status'),
  doctorPerformance: (params) => api.get(`/reports/doctor-performance${params ? `?${new URLSearchParams(params)}` : ''}`),
};

// Excel export of the clinic's data. `sections()` returns only what the caller
// is allowed to export, so the checkbox list never offers a section the
// download would then reject.
// Direct messages from the admin to staff. Sending/reviewing are admin-only on
// the server; inbox/unread/read-all are for the logged-in recipient.
export const messagesApi = {
  send: (staffId, body) => api.post('/messages', { staffId, body }),
  forStaff: (staffId) => api.get(`/messages/staff/${staffId}`),
  sent: () => api.get('/messages/sent'),
  inbox: () => api.get('/messages/inbox'),
  unreadCount: () => api.get('/messages/unread-count'),
  readAll: () => api.post('/messages/read-all'),
};

export const reportExportApi = {
  sections: () => api.get('/reports/export/sections'),
  download: (params) => download(`/reports/export?${new URLSearchParams(params)}`),
  // The print-preview feed (M11.2): the SAME export as the xlsx — same gates,
  // same rows — answered as json for the «پیش‌نمایش چاپ (PDF)» sheet. The
  // format param is injected HERE so no caller can fetch bytes by accident.
  previewJson: (params) => api.get(`/reports/export?${new URLSearchParams({ ...params, format: 'json' })}`),
};

// «میز کار» — the logged-in user's PERSONAL workspace. Server-side every call
// is scoped to the caller's own rows; no clinic-module permission is involved.
// Template edits create a new immutable version server-side (never overwrite),
// which is why "update" is a plain PUT of the new content.
export const deskApi = {
  listTasks: (status) => api.get(`/desk/tasks${status && status !== 'open' ? `?status=${status}` : ''}`),
  createTask: (data) => api.post('/desk/tasks', data),
  updateTask: (id, data) => api.put(`/desk/tasks/${id}`, data),
  completeTask: (id) => api.post(`/desk/tasks/${id}/complete`),
  removeTask: (id) => api.delete(`/desk/tasks/${id}`),
  listTemplates: () => api.get('/desk/templates'),
  createTemplate: (data) => api.post('/desk/templates', data),
  updateTemplate: (id, data) => api.put(`/desk/templates/${id}`, data),
  templateVersions: (id) => api.get(`/desk/templates/${id}/versions`),
  pinTemplate: (id) => api.post(`/desk/templates/${id}/pin`),
  removeTemplate: (id) => api.delete(`/desk/templates/${id}`),
};

// «کتابخانهٔ دانش» — the logged-in user's PERSONAL clinical knowledge library.
// Server-side every call is scoped to the caller's own rows; no clinic-module
// permission is involved. Item edits create a new immutable version
// server-side (never overwrite), which is why "update" is a plain PUT of the
// new content; restoring an old version also lands as a new version.
export const knowledgeApi = {
  listItems: (params) => api.get(`/knowledge/items${params ? `?${new URLSearchParams(params)}` : ''}`),
  getItem: (id) => api.get(`/knowledge/items/${id}`),
  createItem: (data) => api.post('/knowledge/items', data),
  updateItem: (id, data) => api.put(`/knowledge/items/${id}`, data),
  pinItem: (id) => api.post(`/knowledge/items/${id}/pin`),
  archiveItem: (id) => api.post(`/knowledge/items/${id}/archive`),
  unarchiveItem: (id) => api.post(`/knowledge/items/${id}/unarchive`),
  removeItem: (id) => api.delete(`/knowledge/items/${id}`),
  itemVersions: (id) => api.get(`/knowledge/items/${id}/versions`),
  itemVersion: (id, version) => api.get(`/knowledge/items/${id}/versions/${version}`),
  restoreVersion: (id, version) => api.post(`/knowledge/items/${id}/versions/${version}/restore`),
  listSources: (q) => api.get(`/knowledge/sources${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  createSource: (data) => api.post('/knowledge/sources', data),
  updateSource: (id, data) => api.put(`/knowledge/sources/${id}`, data),
  removeSource: (id) => api.delete(`/knowledge/sources/${id}`),
};

// «برنامه‌های چکاپ دوره‌ای» — standing recurring-checkup intent per patient
// (بازهٔ N روزه). The server materializes each occasion as an ORDINARY
// follow-up task: the first one is created with the plan, the next via run()
// (or the notifier scheduler) only when no open task remains. Deactivation
// stops generation and keeps existing tasks untouched; there is no hard
// delete server-side.
export const followupPlansApi = {
  list: (patientId) => api.get(`/followup-plans/plans?patientId=${patientId}`),
  create: (data) => api.post('/followup-plans/plans', data),
  update: (id, data) => api.put(`/followup-plans/plans/${id}`, data),
  run: (id) => api.post(`/followup-plans/plans/${id}/run`),
  deactivate: (id) => api.put(`/followup-plans/plans/${id}`, { active: false }),
};

// «فهرست مسائل» (POMR problem list) — the clinician-stated problems that
// anchor each patient's disease course (سیر بیماری). Server-side every call
// is gated on the patients module (view to read, edit to write) AND the
// caller's patient scope; problems are append-only (no remove() exists — a
// finished problem is set resolved/inactive), and the visit↔problem links
// below are what chain ویزیت‌ها to a problem.
export const problemsApi = {
  list: (patientId, status) =>
    api.get(`/problems?patientId=${patientId}${status ? `&status=${encodeURIComponent(status)}` : ''}`),
  create: (data) => api.post('/problems', data),
  update: (id, data) => api.put(`/problems/${id}`, data),
  // Idempotent: re-linking an already-linked visit/problem answers 200 with
  // alreadyLinked instead of erroring or duplicating the course step.
  link: (encounterId, problemId) => api.post('/problems/link', { encounterId, problemId }),
  unlink: (encounterId, problemId) => api.delete(`/problems/link/${encounterId}/${problemId}`),
  // The visit UI's minimal contract: { problemIds } for one encounter.
  forEncounter: (encounterId) => api.get(`/problems/encounter/${encounterId}`),
};

// «دارو و نسخه» — prescriptions per patient with a pre-save interaction
// check. check() carries the SAME inputs the save would send so the clinician
// sees warnings BEFORE committing; warnings never block the save (the decision
// is the doctor's) — the screen only renders them. list() also returns the
// patient's allergies/conditions and the standing activeWarnings. Statuses are
// a two-way lifecycle: completed (اتمام) and cancelled (لغو).
export const prescriptionsApi = {
  list: (patientId) => api.get(`/prescriptions?patientId=${patientId}`),
  check: (data) => api.post('/prescriptions/check', data),
  create: (data) => api.post('/prescriptions', data),
  setStatus: (id, status) => api.patch(`/prescriptions/${id}/status`, { status }),
  drugs: () => api.get('/prescriptions/drugs'),
  // M15 دارونامه — one drug's full reference entry (static pharmacology,
  // no patient data; login-gated on the server).
  drugDetail: (key) => api.get(`/prescriptions/drugs/${encodeURIComponent(key)}`),
};

// «عبارات پرکاربرد» — the logged-in user's personal quick snippets for
// clinical text fields (chief complaint, exam findings, assessment…).
// Server-side every call is scoped to the caller's own rows; no clinic-module
// permission is involved (same personal-workspace contract as the desk).
// The shared read cache (RULES.md #6) lives with the picker component —
// see PhrasePicker.jsx, the useAssistantStatus pattern.
export const phrasesApi = {
  list: () => api.get('/phrases'),
  create: (data) => api.post('/phrases', data),
  update: (id, data) => api.put(`/phrases/${id}`, data),
  remove: (id) => api.delete(`/phrases/${id}`),
};

// «ورود بیماران از فایل» — bulk patient import from a CSV file (Excel users:
// Save As → «CSV UTF-8»). One endpoint, two modes: 'preview' parses and
// validates every row and writes nothing; 'commit' re-validates and creates
// only the valid, non-duplicate rows in one transaction. `mode` is appended
// before the file so the server reads it ahead of the upload part.
export const patientImportApi = {
  importCsv: (file, mode) => {
    const fd = new FormData();
    fd.append('mode', mode);
    fd.append('file', file);
    return api.upload('/patients/import', fd);
  },
};

// «بستری و تحویل شیفت» — the admissions board (the last planned sidebar
// item, shipped). Server-side every call is gated on the patients module
// (view to read, edit to write) AND the caller's patient scope. list() takes
// 'active' | 'discharged' | 'all' (undefined = all). Dates on the wire are
// Jalali 'YYYY/MM/DD' strings — the same contract the patients/staff forms
// use. Handovers are append-only (no edit, no delete — the trail is the
// audit) and discharge is one-way: a second call answers 409, and the only
// «reactivation» is recording a fresh admission.
export const inpatientApi = {
  list: (status) => api.get(`/inpatient${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  admit: (data) => api.post('/inpatient', data),
  handovers: (id) => api.get(`/inpatient/${id}/handovers`),
  addHandover: (id, data) => api.post(`/inpatient/${id}/handover`, data),
  discharge: (id, data) => api.post(`/inpatient/${id}/discharge`, data),
};

// «پیامک (بیمار)» — a DORMANT seam (owner directive: plumbing only). The
// server side is admin-only and strictly read-only: status() reports the
// resolved provider (today always 'none' → enabled: false) plus per-status
// outbox counts, outbox() the newest audit rows (?limit, server-capped at
// 100). No send endpoint exists — nothing in the app can send a message.
export const smsApi = {
  status: () => api.get('/sms/status'),
  outbox: (limit) => api.get(`/sms/outbox${limit ? `?limit=${limit}` : ''}`),
};

// «پرتال بیمار» (M11) — the STAFF side of the patient portal: the inbox
// (one conversation per patient), the appointment-request queue and the
// patient-recorded vitals (display-only), plus issuing/revoking a patient's
// portal access code. Server-side reads need patients:view and writes
// patients:edit, both bounded by the caller's patient scope.
//   * conversations() lists the inbox; conversations(patientId) opens one
//     thread — opening it marks the patient's messages as read server-side;
//   * patchRequest(id, { action: 'accept', date, time, doctorId? }) creates
//     the real appointment (409 on a double-booking) / { action: 'decline',
//     reason } records the refusal — both message the patient;
//   * issueCode() returns the plaintext code EXACTLY ONCE (there is no GET
//     for an existing code); revokeCode() answers { revoked: n }.
export const portalStaffApi = {
  conversations: (patientId) =>
    api.get(patientId ? `/portal-staff/messages/${patientId}` : '/portal-staff/messages'),
  reply: (patientId, body) => api.post(`/portal-staff/messages/${patientId}`, { body }),
  requests: (status) =>
    api.get(`/portal-staff/appointment-requests${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  patchRequest: (id, body) => api.patch(`/portal-staff/appointment-requests/${id}`, body),
  vitals: (patientId) => api.get(`/portal-staff/vitals?patientId=${encodeURIComponent(patientId)}`),
  // «فایل‌های بیمار» (M13) — the patient's uploaded reference files,
  // read-only for the doctor (nothing here writes patient_files). The bytes
  // stream through the content route; the link relies on cookie auth.
  uploads: (patientId) => api.get(`/portal-staff/uploads?patientId=${encodeURIComponent(patientId)}`),
  uploadContentUrl: (id) => `/api/portal-staff/uploads/${id}/content`,
  issueCode: (patientId, data) => api.post(`/patients/${patientId}/portal-code`, data),
  revokeCode: (patientId) => api.delete(`/patients/${patientId}/portal-code`),
};

// «حالت مطب (Wi-Fi)» (M11 WS2) — the admin toggle that makes the app reachable
// from the clinic's Wi-Fi (patients open /portal on their phones). The state
// persists in ONE server-side file and is applied by the desktop shell at the
// NEXT app start; get() answers {saved, effective, urls, disabledByEnv,
// pendingRestart} (urls are http://<lan-ip>:<port>/portal entries, present
// only while the mode is really live), save() writes {enabled, port}.
// Admin-only on the server (403 for every other role).
export const clinicLanApi = {
  get: () => api.get('/clinic-lan'),
  save: (data) => api.put('/clinic-lan', data),
};

// «پروفایل مطب» (M17) — the clinic's specialty. get() answers {specialty,
// label, specialties}; save() takes {specialty} and answers the same shape.
// Reading is for every signed-in role; only the admin may save (403 others).
export const clinicProfileApi = {
  get: () => api.get('/clinic-profile'),
  save: (data) => api.put('/clinic-profile', data),
};

// M16 — فاکتور رسمی (finance-gated like transactions).
export const invoicesApi = {
  list: (patientId) => api.get(`/invoices?patientId=${patientId}`),
  create: (data) => api.post('/invoices', data),
  setStatus: (id, status) => api.patch(`/invoices/${id}/status`, { status }),
};

// M16 — ارجاع و پیگیری بیرونی (clinical: patients module + scope).
export const referralsApi = {
  list: (patientId, status) => api.get(`/referrals?patientId=${patientId}${status ? `&status=${status}` : ''}`),
  create: (data) => api.post('/referrals', data),
  settle: (id, data) => api.patch(`/referrals/${id}/status`, data),
};

// M16 — آموزش بیمار (login-only; snapshot sharing to the portal).
export const educationApi = {
  shares: (patientId) => api.get(`/education/patient/${patientId}`),
  share: (patientId, itemId) => api.post('/education/share', { patientId, itemId }),
};
