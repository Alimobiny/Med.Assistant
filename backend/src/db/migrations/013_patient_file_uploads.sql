-- Real file uploads for patient files (dental X-rays / clinical photos / scans).
-- file_path is the stored filename under data/uploads/patient-files/; mime is the
-- content type. NULL file_path = legacy metadata-only entry (no actual file).
ALTER TABLE patient_files ADD COLUMN file_path TEXT;
ALTER TABLE patient_files ADD COLUMN mime TEXT;
