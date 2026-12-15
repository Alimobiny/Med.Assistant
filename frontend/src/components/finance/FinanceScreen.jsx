import { useEffect, useMemo, useState } from 'react';
import { transactionsApi, dashboardApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import { fmtMoney } from '../../utils/format.js';
import { displayDate, isoOf, dateInfo } from '../../utils/jalaliClient.js';
import { PAYMENT_METHODS } from '../../utils/constants.js';
import PaymentFormModal from './PaymentFormModal.jsx';
import DebtorsList from './DebtorsList.jsx';
import PaymentReceiptPrint from './prints/PaymentReceiptPrint.jsx';
// M16/E10.4 — the formal numbered invoice document (complementing the ledger).
import InvoiceManagerModal from './InvoiceManagerModal.jsx';
import InvoicePrint from './prints/InvoicePrint.jsx';

const TABS = [
  { id: 'transactions', label: 'تراکنش‌ها' },
  { id: 'debtors', label: 'بدهکاران' },
];

const RANGE_OPTIONS = [
  { id: 'all', label: 'همه' },
  { id: 'today', label: 'امروز' },
  { id: 'week', label: '۷ روز اخیر' },
  { id: 'month', label: '۳۰ روز اخیر' },
];

function rangeStartIso(range) {
  const d = new Date();
  // isoOf, not toISOString: the latter is UTC, so "today" was wrong until 03:30.
  if (range === 'today') return isoOf(d);
  if (range === 'week') d.setDate(d.getDate() - 7);
  else if (range === 'month') d.setDate(d.getDate() - 30);
  else return null;
  return isoOf(d);
}

export default function FinanceScreen() {
  const { showError } = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  const canEdit = can('finance', 'edit');
  const canDelete = can('finance', 'full');
  const [txns, setTxns] = useState([]);
  const [summary, setSummary] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingTxn, setEditingTxn] = useState(null);
  const [tab, setTab] = useState('transactions');
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState('');
  const [range, setRange] = useState('all');
  // «رسید پرداخت» — the id of the transaction whose receipt is open.
  const [receiptId, setReceiptId] = useState(null);
  // M16 — the invoice manager modal + the invoice currently being printed
  // (the receipt pattern: the print panel renders in the screen, not a modal).
  const [showInvoices, setShowInvoices] = useState(false);
  const [invoicePrint, setInvoicePrint] = useState(null);

  const reload = () => {
    transactionsApi.list().then(setTxns).catch(showError);
    dashboardApi.summary().then(setSummary).catch(showError);
  };
  useEffect(() => { reload(); }, []);

  const remove = async (id) => {
    if (!(await confirm('این تراکنش حذف شود؟'))) return;
    try {
      await transactionsApi.remove(id);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const filteredTxns = useMemo(() => {
    const q = query.trim();
    const start = rangeStartIso(range);
    return txns.filter((t) => {
      if (typeFilter && t.type !== typeFilter) return false;
      if (methodFilter && t.method !== methodFilter) return false;
      if (start && t.date < start) return false;
      if (q && !`${t.patientName || ''} ${t.description || ''} ${t.treatmentName || ''}`.includes(q)) return false;
      return true;
    });
  }, [txns, query, typeFilter, methodFilter, range]);

  const visibleTotals = filteredTxns.reduce(
    (acc, t) => {
      if (t.type === 'in') acc.in += t.amount;
      else acc.out += t.amount;
      return acc;
    },
    { in: 0, out: 0 }
  );

  // The open receipt follows the live list: an edit shows the fresh row, a
  // deleted row simply closes it.
  const receiptTxn = receiptId === null ? null : txns.find((t) => t.id === receiptId) || null;

  return (
    // dc-fin-screen scopes this screen's print rules; the --receipt modifier
    // (a receipt is open) makes ONLY the receipt reach paper
    // (prints/PaymentReceiptPrint.css).
    <div className={`dc-fin-screen${receiptTxn ? ' dc-fin-screen--receipt' : ''}`}>
      <PageHeader
        title="مدیریت مالی"
        subtitle="پرداخت‌ها، تخفیف‌ها، سهم بیمه و هزینه مواد مصرفی"
        actions={
          <>
            <button
              className="dc-btn"
              onClick={() => window.print()}
              disabled={Boolean(receiptTxn) || Boolean(invoicePrint)}
              title={receiptTxn || invoicePrint ? 'برای چاپ گزارش، ابتدا پیش‌نمایش رسید را ببندید' : undefined}
            >
              <Icon name="print" /> چاپ
            </button>
            <button className="dc-btn" onClick={() => setShowInvoices(true)} disabled={Boolean(receiptTxn) || Boolean(invoicePrint)}>
              <Icon name="receipt_long" /> فاکتور رسمی
            </button>
            {canEdit && (
              <button className="dc-btn dc-btn--primary" onClick={() => setShowForm(true)}>
                <Icon name="add" /> ثبت تراکنش
              </button>
            )}
          </>
        }
      />

      {receiptTxn && <PaymentReceiptPrint txn={receiptTxn} onClose={() => setReceiptId(null)} />}
      {showInvoices && (
        <InvoiceManagerModal
          onClose={() => setShowInvoices(false)}
          onPrint={(inv) => setInvoicePrint(inv)}
        />
      )}
      {invoicePrint && <InvoicePrint invoice={invoicePrint} onClose={() => setInvoicePrint(null)} />}

      {/* Only rendered on paper (see print.css) — a compact report header so the
          printout stands on its own without the on-screen cards and filters.
          dc-fin-report-head: denied on paper while a receipt is open. */}
      <div className="dc-print-only dc-print-head dc-fin-report-head">
        <div className="dc-print-title">
          <strong>دستیار پزشکی</strong>
          <span>گزارش مالی — {tab === 'debtors' ? 'بدهکاران' : 'تراکنش‌ها'}</span>
        </div>
        <div className="dc-print-meta">
          <span>بازه: {RANGE_OPTIONS.find((r) => r.id === range)?.label || 'همه'}</span>
          <span>تاریخ چاپ: {dateInfo(new Date()).display}</span>
        </div>
        {tab === 'transactions' && (
          <div className="dc-print-totals">
            {filteredTxns.length.toLocaleString('en-US')} تراکنش · دریافتی {fmtMoney(visibleTotals.in)} · پرداختی {fmtMoney(visibleTotals.out)}
          </div>
        )}
      </div>

      <div className="dc-grid dc-stat-grid" style={{ marginBottom: 20 }}>
        <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
          <div className="dc-stat-label">درآمد این ماه</div>
          <div className="dc-stat-value" style={{ color: 'var(--success)' }}>{summary ? fmtMoney(summary.revenueMonth) : '—'}</div>
        </div>
        <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
          <div className="dc-stat-label">مطالبات از بیماران</div>
          <div className="dc-stat-value" style={{ color: 'var(--danger)' }}>{summary ? fmtMoney(summary.outstandingBalance) : '—'}</div>
        </div>
        <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
          <div className="dc-stat-label">مطالبات معوق بیمه</div>
          <div className="dc-stat-value" style={{ color: 'var(--warn)' }}>{summary ? fmtMoney(summary.insuranceOutstanding) : '—'}</div>
        </div>
        <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
          <div className="dc-stat-label">هزینه مواد مصرفی (این ماه)</div>
          <div className="dc-stat-value">{summary ? fmtMoney(summary.materialCostMonth) : '—'}</div>
        </div>
      </div>

      <div className="dc-tabs">
        {TABS.map((t) => (
          <button key={t.id} className={`dc-tab${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'transactions' && (
        <>
          <div className="dc-filter-row">
            <SearchInput value={query} onChange={setQuery} placeholder="جستجوی بیمار، شرح یا درمان…" />
            <select className="dc-select" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
              <option value="">همه انواع</option>
              <option value="in">دریافتی</option>
              <option value="out">پرداختی / برگشتی</option>
            </select>
            <select className="dc-select" value={methodFilter} onChange={(e) => setMethodFilter(e.target.value)}>
              <option value="">همه روش‌ها</option>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <div className="dc-filter-group">
              {RANGE_OPTIONS.map((r) => (
                <button key={r.id} className={`dc-filter-btn${range === r.id ? ' active' : ''}`} onClick={() => setRange(r.id)}>
                  {r.label}
                </button>
              ))}
            </div>
          </div>
          <div className="dc-finance-summary-line">
            نمایش {filteredTxns.length.toLocaleString('en-US')} تراکنش — دریافتی {fmtMoney(visibleTotals.in)} · پرداختی {fmtMoney(visibleTotals.out)}
          </div>
        </>
      )}

      <div className="dc-card dc-fin-report" style={{ padding: 8, overflowX: 'auto' }}>
        {tab === 'debtors' ? (
          <DebtorsList />
        ) : filteredTxns.length === 0 ? (
          <p className="dc-empty" style={{ padding: 16 }}>تراکنشی مطابق این جستجو یافت نشد.</p>
        ) : (
          <table className="dc-table dc-table--cards">
            <thead>
              <tr>
                <th>تاریخ</th>
                <th>بیمار</th>
                <th>شرح</th>
                <th>درمان مرتبط</th>
                <th>پزشک</th>
                <th>روش</th>
                <th>مبلغ</th>
                {/* Row actions (receipt for everyone; edit/delete by
                    permission) — print.css drops this column on paper. */}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filteredTxns.map((t) => (
                <tr key={t.id}>
                  <td data-label="تاریخ">{displayDate(t.dateDisplay)}</td>
                  <td data-label="بیمار">{t.patientName || '—'}</td>
                  <td data-label="شرح">{t.description}</td>
                  <td data-label="درمان مرتبط">{t.treatmentName || '—'}</td>
                  <td data-label="پزشک">{t.doctorName || '—'}</td>
                  <td data-label="روش">{t.method}</td>
                  <td data-label="مبلغ" style={{ color: t.type === 'in' ? 'var(--success)' : 'var(--danger)', fontWeight: 700 }}>
                    {t.type === 'in' ? '+' : '−'} {fmtMoney(t.amount)}
                  </td>
                  <td data-label="">
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        className="dc-btn-icon"
                        onClick={() => setReceiptId(t.id)}
                        title="رسید پرداخت"
                        aria-label={`رسید پرداخت ${t.id}`}
                      >
                        <Icon name="receipt_long" />
                      </button>
                      {canEdit && (
                        <button className="dc-btn-icon" onClick={() => setEditingTxn(t)} title="ویرایش">
                          <Icon name="edit" />
                        </button>
                      )}
                      {canDelete && (
                        <button className="dc-btn-icon" onClick={() => remove(t.id)} title="حذف">
                          <Icon name="delete" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {(showForm || editingTxn) && (
        <PaymentFormModal
          txn={editingTxn}
          onClose={() => { setShowForm(false); setEditingTxn(null); }}
          onSaved={() => {
            setShowForm(false);
            setEditingTxn(null);
            reload();
          }}
        />
      )}
    </div>
  );
}
