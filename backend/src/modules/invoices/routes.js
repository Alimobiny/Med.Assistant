import { Router } from 'express';
import { requireModule } from '../../middleware/auth.js';
import { logActivity } from '../../utils/activity.js';
import { isoToJalaliDisplay, todayIso, jalaliYearOfIso } from '../../utils/jalaali.js';
import { utcStamp } from '../../utils/stamps.js';
import {
  invoiceWithLines, invoicesForPatient, patientRef, nextInvoiceNo, insertInvoice, updateInvoiceStatus,
} from './queries.js';

// «فاکتور رسمی» (M16 / E10.4) — the printable numbered document for the
// patient/insurer, COMPLEMENTING transactions: a transaction records the flow
// of money; an invoice is the formal line-item document. Money truth stays in
// transactions — issuing or cancelling an invoice never moves a rial.
//
// Gating follows transactions.js exactly (the finance module: view to read,
// edit to write) — invoices are finance documents about a patient, not
// clinical records, so patientScope does not apply here (the same contract as
// the finance screens). The activity log records names and numbers only.

const router = Router();

const STATUS_LABELS = { draft: 'پیش‌نویس', issued: 'صادرشده', cancelled: 'لغوشده' };
const DESC_MAX = 200;
const NOTE_MAX = 500;
const MAX_LINES = 50;

function serialize(row) {
  return {
    id: row.id,
    invoiceNo: row.invoice_no,
    patientId: row.patient_id,
    patientName: row.patient_name || null,
    issueDate: row.issue_date,
    issueDateDisplay: isoToJalaliDisplay(row.issue_date),
    dueDate: row.due_date || '',
    dueDateDisplay: row.due_date ? isoToJalaliDisplay(row.due_date) : '',
    status: row.status,
    statusLabel: STATUS_LABELS[row.status] || row.status,
    total: row.total,
    note: row.note || '',
    lines: (row.lines || []).map((l) => ({
      description: l.description,
      qty: l.qty,
      unitPrice: l.unit_price,
      lineTotal: l.line_total,
    })),
    createdAt: utcStamp(row.created_at),
  };
}

// One patient's invoices, newest first (the finance screen's patient panel
// and the portal billing tab both read this shape).
router.get('/', requireModule('finance', 'view'), (req, res) => {
  const patientId = Number(req.query.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  }
  if (!patientRef(patientId)) return res.status(404).json({ error: 'بیمار یافت نشد.' });
  res.json({ invoices: invoicesForPatient(patientId).map(serialize) });
});

// Issue an invoice. Lines come as {description, qty, unitPrice}; every
// line_total and the invoice total are computed HERE — a client-sent sum is
// never trusted (same validate-before-write discipline as queueSms).
router.post('/', requireModule('finance', 'edit'), (req, res) => {
  const b = req.body || {};
  const patientId = Number(b.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'شناسهٔ بیمار نامعتبر است.' });
  const patient = patientRef(patientId);
  if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });

  const issueDate = String(b.issueDate || '').trim() || todayIso();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) return res.status(400).json({ error: 'تاریخ فاکتور نامعتبر است.' });
  const dueDate = String(b.dueDate || '').trim();
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return res.status(400).json({ error: 'تاریخ سررسید نامعتبر است.' });
  const note = String(b.note || '').trim().slice(0, NOTE_MAX);

  const rawLines = Array.isArray(b.lines) ? b.lines : [];
  if (rawLines.length < 1) return res.status(400).json({ error: 'حداقل یک ردیف فاکتور لازم است.' });
  if (rawLines.length > MAX_LINES) return res.status(400).json({ error: `فاکتور حداکثر ${MAX_LINES} ردیف می‌تواند داشته باشد.` });
  const lines = [];
  for (const [i, l] of rawLines.entries()) {
    const description = String(l?.description ?? '').trim();
    if (!description) return res.status(400).json({ error: `شرح ردیف ${i + 1} الزامی است.` });
    if (description.length > DESC_MAX) return res.status(400).json({ error: `شرح ردیف ${i + 1} بیش از حد طولانی است.` });
    const qty = Number(l?.qty ?? 1);
    const unitPrice = Number(l?.unitPrice ?? 0);
    if (!Number.isInteger(qty) || qty < 1 || qty > 1000) return res.status(400).json({ error: `تعداد ردیف ${i + 1} باید عددی بین ۱ تا ۱۰۰۰ باشد.` });
    if (!Number.isInteger(unitPrice) || unitPrice < 0) return res.status(400).json({ error: `مبلغ ردیف ${i + 1} نامعتبر است.` });
    lines.push({ description, qty, unitPrice, lineTotal: qty * unitPrice });
  }
  const total = lines.reduce((s, l) => s + l.lineTotal, 0);

  const invoiceNo = nextInvoiceNo(issueDate, jalaliYearOfIso);
  const id = insertInvoice({ invoiceNo, patientId, issueDate, dueDate, note, total, createdBy: req.user.id, lines });
  logActivity(req, `فاکتور ${invoiceNo} برای «${patient.name}» صادر شد`, 'receipt_long');
  res.status(201).json(serialize(invoiceWithLines(id)));
});

// draft → issued (printable/visible in the portal), or cancel. No reopen:
// a cancelled invoice stays in history as the audit trail (the inpatient
// one-way lifecycle discipline).
router.patch('/:id/status', requireModule('finance', 'edit'), (req, res) => {
  const status = req.body?.status;
  const row = invoiceWithLines(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'فاکتور یافت نشد.' });
  if (status === 'issued' && row.status !== 'draft') {
    return res.status(409).json({ error: 'فقط پیش‌نویس قابل صدور است.' });
  }
  if (status === 'cancelled' && row.status === 'cancelled') {
    return res.status(409).json({ error: 'این فاکتور قبلاً لغو شده است.' });
  }
  if (!['issued', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'وضعیت نامعتبر است — «issued» یا «cancelled».' });
  }
  updateInvoiceStatus(row.id, status);
  logActivity(req, `وضعیت فاکتور ${row.invoice_no} شد: ${STATUS_LABELS[status]}`, 'receipt_long');
  res.json(serialize(invoiceWithLines(row.id)));
});

export default router;
