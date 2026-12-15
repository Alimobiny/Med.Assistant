import { useEffect, useState } from 'react';
import { patientsApi, inventoryApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import Icon from '../common/Icon.jsx';
import { fmtMoney } from '../../utils/format.js';

export default function TreatmentMaterialsModal({ plan, canEdit, onClose, onChanged }) {
  const { showError } = useToast();
  const confirm = useConfirm();
  const [materials, setMaterials] = useState([]);
  const [items, setItems] = useState([]);
  const [itemId, setItemId] = useState('');
  const [qty, setQty] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = () => patientsApi.materials(plan.id).then(setMaterials).catch(showError);

  useEffect(() => {
    reload();
    inventoryApi.list().then(setItems).catch(showError);
  }, [plan.id]);

  const total = materials.reduce((sum, m) => sum + m.qty * m.unitCost, 0);

  const add = async (e) => {
    e.preventDefault();
    if (!itemId || !qty || Number(qty) <= 0) return;
    setBusy(true);
    try {
      await patientsApi.addMaterial(plan.id, { inventoryItemId: itemId, qty: Number(qty) });
      setQty('');
      reload();
      onChanged?.();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (materialId) => {
    if (!(await confirm('این ماده مصرفی حذف و به انبار بازگردانده شود؟'))) return;
    try {
      await patientsApi.removeMaterial(plan.id, materialId);
      reload();
      onChanged?.();
    } catch (err) {
      showError(err);
    }
  };

  return (
    <Modal title={`مواد مصرفی — ${plan.treatment}`} onClose={onClose} width={480}>
      {canEdit && (
        <form onSubmit={add} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginBottom: 16, flexWrap: 'wrap' }}>
          <div style={{ flex: '2 1 180px' }}>
            <FormField label="کالا">
              <select className="dc-select" value={itemId} onChange={(e) => setItemId(e.target.value)}>
                <option value="">— انتخاب کنید —</option>
                {items.map((it) => (
                  <option key={it.id} value={it.id}>{it.name} (موجودی: {it.qty} {it.unit})</option>
                ))}
              </select>
            </FormField>
          </div>
          <div style={{ flex: '1 1 90px' }}>
            <FormField label="تعداد">
              <input className="dc-input" value={qty} onChange={(e) => setQty(e.target.value)} />
            </FormField>
          </div>
          <button className="dc-btn dc-btn--primary" type="submit" disabled={busy} style={{ marginBottom: 14 }}>
            <Icon name="add" /> افزودن
          </button>
        </form>
      )}

      {materials.length === 0 ? (
        <p className="dc-empty">ماده‌ای برای این درمان ثبت نشده است.</p>
      ) : (
        <ul className="dc-chip-list" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          {materials.map((m) => (
            <li key={m.id} className="dc-material-row">
              <span>{m.name}</span>
              <span>{m.qty} {m.unit} × {fmtMoney(m.unitCost)}</span>
              <strong>{fmtMoney(m.qty * m.unitCost)}</strong>
              {canEdit && (
                <button onClick={() => remove(m.id)}>
                  <Icon name="close" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {materials.length > 0 && (
        <div className="dc-invoice-preview">
          <div className="total"><span>جمع هزینه مواد مصرفی</span><strong>{fmtMoney(total)}</strong></div>
        </div>
      )}
    </Modal>
  );
}
