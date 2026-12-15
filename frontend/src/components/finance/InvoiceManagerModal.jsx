import { useState } from 'react';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { patientsApi, invoicesApi } from '../../api/resources.js';
import './InvoiceManagerModal.css';

// «فاکتور رسمی» — the finance screen's invoice manager (M16/E10.4): pick a
// patient, see their invoices, draft a new one (line editor — totals are
// shown live but computed again by the server), issue/cancel, and hand the
// printable sheet to the parent (the receipt pattern: the print panel lives
// in the SCREEN, never inside this modal — overlays are print-hidden).
export default function InvoiceManagerModal({ onClose, onPrint }) {
  const { showToast, showError } = useToast();
  const { can } = useAuth();
  const canEdit = can('finance', 'edit');

  const [query, setQuery] = useState('');
  const [patient, setPatient] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [lines, setLines] = useState([{ description: '', qty: 1, unitPrice: 0 }]);
  const [note, setNote] = useState('');

  const pickPatient = async (p) => {
    setPatient(p);
    setQuery('');
    setLoading(true);
    try {
      const data = await invoicesApi.list(p.id);
      setInvoices(data.invoices ?? []);
    } catch (e) {
      showError(e);
    } finally {
      setLoading(false);
    }
  };

  const search = async (q) => {
    if (!q || q.trim().length < 2) return;
    try {
      const data = await patientsApi.list(q.trim());
      return data.patients ?? [];
    } catch {
      return [];
    }
  };

  const [results, setResults] = useState(null);
  const onSearch = async (q) => {
    setQuery(q);
    setResults(await search(q));
  };

  const total = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unitPrice) || 0), 0);

  const submit = async () => {
    const clean = lines
      .map((l) => ({ description: String(l.description || '').trim(), qty: Number(l.qty) || 0, unitPrice: Number(l.unitPrice) || 0 }))
      .filter((l) => l.description);
    if (clean.length === 0) return showToast('حداقل یک ردیف با شرح لازم است.', 'error');
    try {
      const inv = await invoicesApi.create({ patientId: patient.id, lines: clean, note });
      setInvoices((prev) => [inv, ...prev]);
      setLines([{ description: '', qty: 1, unitPrice: 0 }]);
      setNote('');
      setCreating(false);
      showToast('فاکتور صادر شد.', 'success');
    } catch (e) {
      showError(e);
    }
  };

  const act = async (inv, status) => {
    try {
      const updated = await invoicesApi.setStatus(inv.id, status);
      setInvoices((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
      showToast(status === 'issued' ? 'فاکتور نهایی شد.' : 'فاکتور لغو شد.', 'success');
    } catch (e) {
      showError(e);
    }
  };

  return (
    <Modal title="فاکتور رسمی" onClose={onClose} width={640}>
      {!patient && (
        <div className="dc-inv-picker">
          <SearchInput value={query} onChange={onSearch} placeholder="جستجوی بیمار برای فاکتور…" />
          {results && results.length === 0 && <div className="dc-inv-hint">بیماری پیدا نشد.</div>}
          {(results ?? []).slice(0, 6).map((p) => (
            <button type="button" key={p.id} className="dc-inv-patient" onClick={() => pickPatient(p)}>
              <Icon name="person" /> {p.name} <small>{p.code ? `کد ${p.code}` : ''}</small>
            </button>
          ))}
        </div>
      )}

      {patient && (
        <div className="dc-inv-body">
          <div className="dc-inv-head">
            <strong>
              <Icon name="person" /> {patient.name}
            </strong>
            <button type="button" className="dc-btn" onClick={() => { setPatient(null); setInvoices([]); setResults(null); }}>
              تغییر بیمار
            </button>
          </div>

          {loading && <div className="dc-inv-hint">در حال دریافت…</div>}
          {!loading && invoices.length === 0 && !creating && (
            <div className="dc-inv-hint">هنوز فاکتوری برای این بیمار ثبت نشده است.</div>
          )}

          <div className="dc-inv-list">
            {invoices.map((inv) => (
              <div key={inv.id} className="dc-inv-row">
                <div className="dc-inv-row__main">
                  <span className="dc-inv-no">{inv.invoiceNo}</span>
                  <span className="dc-inv-date">{inv.issueDateDisplay}</span>
                  <span className={`dc-badge ${inv.status === 'issued' ? 'dc-badge--ok' : inv.status === 'cancelled' ? 'dc-badge--err' : ''}`}>
                    {inv.statusLabel}
                  </span>
                </div>
                <div className="dc-inv-row__actions">
                  <span className="dc-inv-total">{(inv.total ?? 0).toLocaleString('en-US')} ریال</span>
                  {inv.status === 'draft' && canEdit && (
                    <>
                      <button type="button" className="dc-btn" onClick={() => act(inv, 'issued')}>نهایی کردن</button>
                      <button type="button" className="dc-btn dc-btn--danger" onClick={() => act(inv, 'cancelled')}>لغو</button>
                    </>
                  )}
                  {inv.status === 'issued' && (
                    <button
                      type="button"
                      className="dc-btn"
                      onClick={() => {
                        onClose();
                        onPrint({ ...inv, patientName: patient.name });
                      }}
                    >
                      <Icon name="print" /> چاپ
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {creating ? (
            <div className="dc-inv-form">
              {lines.map((l, i) => (
                <div key={i} className="dc-inv-line">
                  <input
                    className="dc-input"
                    placeholder="شرح خدمت"
                    value={l.description}
                    onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))}
                  />
                  <input
                    className="dc-input dc-inv-qty"
                    type="number"
                    min="1"
                    placeholder="تعداد"
                    value={l.qty}
                    onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))}
                  />
                  <input
                    className="dc-input dc-inv-price"
                    type="number"
                    min="0"
                    placeholder="مبلغ واحد (ریال)"
                    value={l.unitPrice}
                    onChange={(e) => setLines((p) => p.map((x, j) => (j === i ? { ...x, unitPrice: e.target.value } : x)))}
                  />
                  {lines.length > 1 && (
                    <button type="button" className="dc-btn" onClick={() => setLines((p) => p.filter((_, j) => j !== i))} aria-label="حذف ردیف">
                      <Icon name="delete" />
                    </button>
                  )}
                </div>
              ))}
              <div className="dc-inv-actions">
                <button type="button" className="dc-btn" onClick={() => setLines((p) => [...p, { description: '', qty: 1, unitPrice: 0 }])}>
                  <Icon name="add" /> ردیف
                </button>
                <span className="dc-inv-sum">جمع: {total.toLocaleString('en-US')} ریال</span>
              </div>
              <textarea className="dc-textarea" placeholder="توضیح (اختیاری)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
              <div className="dc-inv-actions">
                <button type="button" className="dc-btn" onClick={() => setCreating(false)}>انصراف</button>
                <button type="button" className="dc-btn dc-btn--primary" onClick={submit}>
                  <Icon name="receipt_long" /> ثبت فاکتور
                </button>
              </div>
            </div>
          ) : (
            canEdit && (
              <button type="button" className="dc-btn dc-btn--primary" onClick={() => setCreating(true)}>
                <Icon name="add" /> فاکتور جدید
              </button>
            )
          )}
        </div>
      )}
    </Modal>
  );
}
