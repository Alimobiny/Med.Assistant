-- 029: clinical decision capability (S03, Agent A).
--
-- Registers the new `clinical` module for EXISTING installs by giving every
-- role that already has permission rows an explicit clinical row:
--   * doctor -> 'edit' (the definitively authorized clinical role),
--   * every other stored role (admin included) -> 'none' — fail-closed,
--     immediately restricting roles that could previously reach the decision
--     endpoints through patients:edit (S03 owner decision).
--
-- Fresh installs: role_permissions is empty when migrations run (seed.js
-- executes afterwards and plants the updated DEFAULT_MATRIX), so this inserts
-- nothing there. If the doctor role is absent/renamed-away, no row matches and
-- nobody is granted — fail-closed without crashing. Re-running is a no-op
-- (ON CONFLICT DO NOTHING), and runtime grants made after this migration are
-- never clobbered. The `clinical_override` break-glass module (Agent C) gets
-- NO row here by design: absent = denied for every role until an explicit
-- runtime grant.
INSERT INTO role_permissions (role, module, access)
SELECT DISTINCT role, 'clinical',
       CASE WHEN role = 'doctor' THEN 'edit' ELSE 'none' END
FROM role_permissions
WHERE true
ON CONFLICT(role, module) DO NOTHING;
