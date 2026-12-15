import { useState } from 'react';
import { inventoryApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import { parseCount } from '../../utils/format.js';

export default function StockMovementModal({ item, type, onClose, onSaved }) {
  const { showError } = useToast();
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState(type === 'in' ? '' : 'مصرف درمان');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    // A stock quantity, not money: parseMoney would divide it by 10 in Rial mode.
    const n = parseCount(qty);
    if (!n) { setError('تعداد را وارد کنید.'); return; }
    setBusy(true);
    try {
      await inventoryApi.movement(item.id, { qty: n, type, reason });
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`${type === 'in' ? 'ورود' : 'خروج'} کالا — ${item.name}`}
      onClose={onClose}
      width={400}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت</button>
        </>
      }
    >
      <form onSubmit={submit}>
        <FormField label={`تعداد (${item.unit}) — موجودی فعلی: ${item.qty}`} error={error}>
          <input className="dc-input" value={qty} onChange={(e) => setQty(e.target.value)} autoFocus />
        </FormField>
        <FormField label="دلیل / توضیح">
          <input className="dc-input" value={reason} onChange={(e) => setReason(e.target.value)} />
        </FormField>
      </form>
    </Modal>
  );
}
