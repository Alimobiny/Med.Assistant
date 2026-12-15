-- 036: علائم حیاتی ساختاریافتهٔ ویزیت (structured vitals per encounter).
--
-- encounters grows ONE OPTIONAL column: `vitals`, a validated JSON object the
-- route layer builds from the request body (bpSys/bpDia in mmHg, hr and rr per
-- minute, temp in °C, spo2 in %, pain on the 0–10 NRS, plus a ≤200-char note).
-- Additive to the SOAP text fields, which stay the narrative source of truth:
-- a fever story lives in شرح حال, the NUMBER 38.4 lives here — never one
-- duplicated into the other. Absent means '' (never NULL), exactly like every
-- other optional text column in this table, so legacy rows and text-only
-- visits need no backfill and no payload change.
--
-- Doctrine (blueprint §5, the same rule 033 wrote for lab numerics): the
-- numbers are RECORDED MEASUREMENTS ONLY — software never interprets them. No
-- range is computed at storage time, nothing colors a value high/low, no flag
-- is derived; plausibility bounds (e.g. bpSys 40–300) exist only as route-side
-- 400s against typos, not as clinical judgment. Display shows number + unit,
-- nothing more.

ALTER TABLE encounters ADD COLUMN vitals TEXT NOT NULL DEFAULT '';
