-- Per-staff accounting + leave records, so month-end settlement (leave taken,
-- damages/deductions, bonuses, advances) is tracked as dated entries instead of
-- a single editable "leave days" number on the staff form.
--   kind = 'leave'      -> uses `days`   (paid/unpaid leave taken)
--   kind = 'deduction'  -> uses `amount` (damages / کسورات)
--   kind = 'bonus'      -> uses `amount` (پاداش)
--   kind = 'advance'    -> uses `amount` (مساعده / advance drawn)
CREATE TABLE IF NOT EXISTS staff_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0,
  days REAL NOT NULL DEFAULT 0,
  note TEXT,
  entry_date TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_staff_ledger_staff ON staff_ledger(staff_id);

-- Preserve any leave already recorded on the old staff.leave_days column by
-- turning it into a single leave entry. The column stays but is no longer the
-- source of truth (leave days are now summed from this table).
INSERT INTO staff_ledger (staff_id, kind, days, note)
  SELECT id, 'leave', leave_days, 'انتقال از مرخصی ثبت‌شدهٔ قبلی'
  FROM staff WHERE leave_days > 0;
