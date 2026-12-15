-- Per-patient annual insurance ceiling override. The same insurer may grant
-- different patients a higher/lower annual cap, so a patient can override the
-- insurer's default. NULL = use the insurer's default annual_ceiling.
ALTER TABLE patients ADD COLUMN insurance_ceiling INTEGER;
