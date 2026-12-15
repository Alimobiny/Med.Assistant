import db, { tx } from '../../db/index.js';

// «فاکتور رسمی» (M16/E10.4) — all SQL for the invoices module. Amounts are
// INTEGER rials like the rest of finance; the server computes every total
// from the lines (never trusts a client-sent sum).

const STAMP_BASE = `
  SELECT i.*, p.name AS patient_name
  FROM invoices i JOIN patients p ON p.id = i.patient_id
`;

export function invoiceWithLines(id) {
  const row = db.prepare(`${STAMP_BASE} WHERE i.id = ?`).get(id);
  if (!row) return null;
  return { ...row, lines: linesForInvoice(id) };
}

export function invoicesForPatient(patientId) {
  const rows = db.prepare(`${STAMP_BASE} WHERE i.patient_id = ? ORDER BY i.id DESC`).all(patientId);
  return rows.map((r) => ({ ...r, lines: linesForInvoice(r.id) }));
}

function linesForInvoice(invoiceId) {
  return db
    .prepare('SELECT id, description, qty, unit_price, line_total FROM invoice_lines WHERE invoice_id = ? ORDER BY id')
    .all(invoiceId);
}

export function patientRef(patientId) {
  return db.prepare('SELECT id, name FROM patients WHERE id = ?').get(patientId) || null;
}

// Sequential invoice number inside the Jalali year: INV-<year>-<0001>.
// Called INSIDE the creating tx — SQLite's single-writer model makes the
// MAX read + insert atomic enough for one clinic (same discipline as the
// appointments double-booking check).
export function nextInvoiceNo(issueDateIso, jalaliYearOf) {
  const year = jalaliYearOf(issueDateIso);
  const last = db
    .prepare("SELECT invoice_no FROM invoices WHERE invoice_no LIKE ? ORDER BY invoice_no DESC LIMIT 1")
    .get(`INV-${year}-%`);
  const seq = last ? Number(last.invoice_no.split('-')[2]) + 1 : 1;
  return `INV-${year}-${String(seq).padStart(4, '0')}`;
}

export function insertInvoice({ invoiceNo, patientId, issueDate, dueDate, note, total, createdBy, lines }) {
  return tx(() => {
    const r = db
      .prepare(
        `INSERT INTO invoices (invoice_no, patient_id, issue_date, due_date, note, total, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(invoiceNo, patientId, issueDate, dueDate, note, total, createdBy);
    const invoiceId = Number(r.lastInsertRowid);
    const ins = db.prepare(
      'INSERT INTO invoice_lines (invoice_id, description, qty, unit_price, line_total) VALUES (?, ?, ?, ?, ?)'
    );
    for (const l of lines) ins.run(invoiceId, l.description, l.qty, l.unitPrice, l.lineTotal);
    return invoiceId;
  });
}

export function updateInvoiceStatus(id, status) {
  db.prepare('UPDATE invoices SET status = ?, updated_at = datetime(\'now\') WHERE id = ?').run(status, id);
}

// For the patient-delete guard (routes/patients/deleteGuard.js): a draft or
// issued invoice is a live accounting document and blocks the delete; a
// cancelled one is void and does not — but it still goes with the patient, so
// the guard announces it (with its count) before the delete.
export function liveInvoiceCountFor(patientId) {
  return db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE patient_id = ? AND status != 'cancelled'").get(patientId).n;
}

export function cancelledInvoiceCountFor(patientId) {
  return db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE patient_id = ? AND status = 'cancelled'").get(patientId).n;
}
