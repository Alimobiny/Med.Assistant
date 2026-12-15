-- Attribute a transaction to the doctor whose work it pays for, so per-doctor
-- collected revenue can be reported directly (overrides the treatment's doctor).
ALTER TABLE transactions ADD COLUMN doctor_id INTEGER;
