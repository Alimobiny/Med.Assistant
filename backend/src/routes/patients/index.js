// Patient routes package — the former single-file routes/patients.js, split
// into same-prefix sub-routers per architecture rule 2 (no router above ~400
// lines; refactor backlog item 1). This index owns only the parent router: it
// mounts the sections in their ORIGINAL registration order — Express matches
// routes in registration order, so this order keeps the package's flattened
// route table identical to the monolith's. Do not reorder the mounts.
//
// S04 (Path A): the tooth chart is a clinical sub-resource — its READ is
// bounded by the caller's patient read scope like the other clinical
// surfaces. Patient demographics/lists stay module-gated (front-desk use).
//
// ARCHITECTURE RULE: routes never import from other routes. The patient
// summary shaping (and its insurance-ceiling helper) lives in this route's
// dedicated serializer file — reportExport.js consumes the same file for its
// Excel patients sheet instead of importing from here, so exported balances
// can never drift from the on-screen ones.
import { Router } from 'express';
import demographics from './demographics.js';
import records from './records.js';
import files from './files.js';
import toothChart from './tooth-chart.js';
import treatmentPlans from './treatment-plans.js';
import importRoutes from './import.js';
// «کد دسترسی پرتال» — the portal access code opens the patient's own chart,
// so its two routes live under this prefix: POST/DELETE /:id/portal-code
// (patients:edit + write scope, exactly the clinical-write gate of the
// sections above; owned by modules/portal, mounted here like the sub-routers).
import portalCodeRoutes from '../../modules/portal/codeRoutes.js';

const router = Router();

router.use(demographics);
router.use(records);
router.use(files);
router.use(toothChart);
router.use(treatmentPlans);
router.use(portalCodeRoutes); // /:id/portal-code — two-segment path, no overlap with earlier sections
router.use(importRoutes); // POST /import (bulk CSV) — appended last; no earlier section matches it

export default router;
