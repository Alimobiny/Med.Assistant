-- Per-doctor attribution so each doctor's production/revenue can be reported
-- separately (multi-doctor clinics). is_doctor marks staff who are treating
-- providers; treatments and appointments carry the doctor who did the work.
ALTER TABLE staff ADD COLUMN is_doctor INTEGER NOT NULL DEFAULT 0;
UPDATE staff SET is_doctor = 1 WHERE role LIKE '%پزشک%';

ALTER TABLE treatment_plans ADD COLUMN doctor_id INTEGER;
ALTER TABLE appointments ADD COLUMN doctor_id INTEGER;
