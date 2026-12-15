// «پرتال بیمار» (M11 WS1, migration 047) — package index. The module owns
// four routers (each well under the ~400-line architecture limit, sharing
// queries.js — SQL lives ONLY there):
//   * patientRoutes — /api/portal, the patient surface (cookie dc_pat + its
//     own double-submit CSRF pair dc_pat_csrf; patientRoutes.js header);
//   * patientFeaturesRoutes — also /api/portal (dual-router precedent of
//     /api/patients): the M13 additions — patient file uploads, appointment
//     self-cancellation, billing. Reuses requirePatient from patientRoutes;
//   * staffRoutes — /api/portal-staff, the staff inbox/request queue/vitals
//     view/upload view (staff cookie dc_at via requireModule,
//     patients:view|edit + scope);
//   * codeRoutes — mounted under /api/patients by routes/patients/index.js
//     (POST/DELETE /:id/portal-code — patients:edit + write scope).
import patientRoutes from './patientRoutes.js';
import patientFeaturesRoutes from './patientFeaturesRoutes.js';
import staffRoutes from './staffRoutes.js';
import codeRoutes from './codeRoutes.js';

export { patientRoutes, patientFeaturesRoutes, staffRoutes, codeRoutes };
