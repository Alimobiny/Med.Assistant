-- Store the plaintext one-time (temporary) password so an admin can re-view it
-- until the user/staff member sets their own password. Cleared automatically on
-- change-password and replaced on reset-password. NULL means "already changed".
ALTER TABLE users ADD COLUMN temp_password TEXT;
