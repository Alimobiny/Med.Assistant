import { useEffect, useRef } from 'react';
import { useAuth } from '../../../context/AuthContext.jsx';
import PrintLetterhead, { PrintDocPanel, PrintFooter, PrintSignature } from '../../common/PrintLetterhead.jsx';
import { fmtMoneyUnit, toFaDigits } from '../../../utils/format.js';
import { displayDate } from '../../../utils/jalaliClient.js';
import { PAYMENT_METHODS } from '../../../utils/constants.js';
import './PaymentReceiptPrint.css';

// «رسید پرداخت» — the printable receipt of ONE finance transaction, opened
// from its row action in FinanceScreen. Receipt number = the transaction id.
// The sheet carries only this transaction (patient name, amount, type,
// method, date, description) — never another row of the ledger. While it is
// open the screen root carries .dc-fin-screen--receipt, and
// PaymentReceiptPrint.css deny-lists the report header + table on paper.

// Same wording as the screen's type filter (دریافتی / پرداختی / برگشتی).
const TYPE_LABELS = { in: 'دریافتی', out: 'پرداختی / برگشتی' };

// Stored methods ARE the Persian labels of PAYMENT_METHODS; a legacy or
// free-text value prints verbatim rather than being guessed at.
function methodLabel(method) {
  return PAYMENT_METHODS.find((m) => m === method) || method || '—';
}

export default function PaymentReceiptPrint({ txn, onClose }) {
  const { user } = useAuth();
  const ref = useRef(null);

  // Opened from a row far down the ledger: bring the preview into view.
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [txn.id]);

  return (
    <div ref={ref} className="dc-fin-receipt">
      <PrintDocPanel
        title={`رسید پرداخت — شمارهٔ ${toFaDigits(txn.id)}`}
        printLabel="چاپ رسید"
        onClose={onClose}
        sheetClassName="dc-fin-receipt-sheet"
      >
        <PrintLetterhead title="رسید پرداخت">
          <div className="dc-letterhead-meta">
            شمارهٔ رسید: <strong className="dc-fin-receipt-no">{toFaDigits(txn.id)}</strong>
          </div>
        </PrintLetterhead>
        <table className="dc-table dc-doc-kv dc-fin-receipt-table">
          <tbody>
            <tr>
              <th scope="row">نام بیمار</th>
              <td>{txn.patientName || '—'}</td>
            </tr>
            <tr>
              <th scope="row">مبلغ</th>
              <td className="dc-fin-receipt-amount">{fmtMoneyUnit(txn.amount)}</td>
            </tr>
            <tr>
              <th scope="row">نوع تراکنش</th>
              <td>{TYPE_LABELS[txn.type] || txn.type || '—'}</td>
            </tr>
            <tr>
              <th scope="row">روش پرداخت</th>
              <td>{methodLabel(txn.method)}</td>
            </tr>
            <tr>
              <th scope="row">تاریخ</th>
              <td>{txn.dateDisplay ? displayDate(txn.dateDisplay) : '—'}</td>
            </tr>
            <tr>
              <th scope="row">بابت / شرح</th>
              <td>{txn.description || '—'}</td>
            </tr>
          </tbody>
        </table>
        <PrintSignature label="صادرکننده:" name={user?.name} />
        <PrintFooter note="این رسید توسط نرم‌افزار مدیریت مطب صادر شده است" />
      </PrintDocPanel>
    </div>
  );
}
