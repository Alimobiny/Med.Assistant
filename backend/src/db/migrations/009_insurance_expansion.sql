-- Richer insurance registry: basic vs supplementary, annual coverage ceiling
-- (per patient per Persian year), contact/contract metadata, and an active flag.
ALTER TABLE insurers ADD COLUMN type TEXT NOT NULL DEFAULT 'supplementary' CHECK (type IN ('basic','supplementary'));
ALTER TABLE insurers ADD COLUMN annual_ceiling INTEGER NOT NULL DEFAULT 0;
ALTER TABLE insurers ADD COLUMN phone TEXT;
ALTER TABLE insurers ADD COLUMN contract_no TEXT;
ALTER TABLE insurers ADD COLUMN note TEXT;
ALTER TABLE insurers ADD COLUMN active INTEGER NOT NULL DEFAULT 1;

-- Per-patient insurance identity: booklet / policy number and its validity date.
ALTER TABLE patients ADD COLUMN insurance_number TEXT;
ALTER TABLE patients ADD COLUMN insurance_expiry TEXT;
