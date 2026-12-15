import { useEffect, useRef } from 'react';
import { useAuth } from '../../../context/AuthContext.jsx';
import PrintLetterhead, { PrintDocPanel, PrintFooter, PrintSignature } from '../../common/PrintLetterhead.jsx';
import { fmtMoneyUnit, toFaDigits } from '../../../utils/format.js';

// «فاکتور رسمی» (M16/E10.4) — the numbered printable invoice for the
// patient/insurer, opened from InvoiceManagerModal's row action in
// FinanceScreen (the receipt pattern: the panel renders in the screen, NOT
// inside a modal — print.css deny-lists overlays). The sheet carries only
// this invoice: number, lines, totals; the money truth stays in transactions.

export default function InvoicePrint({ invoice, onClose }) {
  const { user } = useAuth();
  const ref = useRef(null);

  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [invoice.id]);

  return (
    <div ref={ref} className="dc-fin-receipt">
      <PrintDocPanel
        title={`فاکتور رسمی — ${invoice.invoiceNo}`}
        printLabel="چاپ فاکتور"
        onClose={onClose}
        sheetClassName="dc-invoice-sheet"
      >
        <PrintLetterhead title="فاکتور خدمات پزشکی">
          <div className="dc-letterhead-meta">
            شمارهٔ فاکتور: <strong>{invoice.invoiceNo}</strong>
          </div>
        </PrintLetterhead>
        <table className="dc-table dc-doc-kv">
          <tbody>
            <tr>
              <th scope="row">نام بیمار</th>
              <td>{invoice.patientName || '—'}</td>
            </tr>
            <tr>
              <th scope="row">تاریخ صدور</th>
              <td>{invoice.issueDateDisplay || '—'}</td>
            </tr>
            {invoice.dueDateDisplay ? (
              <tr>
                <th scope="row">سررسید</th>
                <td>{invoice.dueDateDisplay}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
        <table className="dc-table">
          <thead>
            <tr>
              <th scope="col">شرح خدمت</th>
              <th scope="col">تعداد</th>
              <th scope="col">مبلغ واحد</th>
              <th scope="col">مبلغ کل</th>
            </tr>
          </thead>
          <tbody>
            {(invoice.lines || []).map((l, i) => (
              <tr key={i}>
                <td>{l.description}</td>
                <td>{toFaDigits(l.qty)}</td>
                <td>{fmtMoneyUnit(l.unitPrice)}</td>
                <td>{fmtMoneyUnit(l.lineTotal)}</td>
              </tr>
            ))}
            <tr className="dc-invoice-total-row">
              <th scope="row" colSpan={3}>
                جمع کل
              </th>
              <td>{fmtMoneyUnit(invoice.total)}</td>
            </tr>
          </tbody>
        </table>
        {invoice.note ? <p className="dc-invoice-note">توضیح: {invoice.note}</p> : null}
        <PrintSignature label="صادرکننده:" name={user?.name} />
        <PrintFooter note="این فاکتور توسط نرم‌افزار مدیریت مطب صادر شده است" />
      </PrintDocPanel>
    </div>
  );
}
