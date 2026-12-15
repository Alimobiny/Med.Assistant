import { useEffect, useState } from 'react';
import { inventoryApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';

export default function InventoryHistoryModal({ item, onClose }) {
  const { showError } = useToast();
  const [movements, setMovements] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    inventoryApi
      .movements(item.id)
      .then(setMovements)
      .catch((err) => {
        showError(err);
        setFailed(true);
      });
  }, [item.id]);

  return (
    <Modal title={`تاریخچه ورود و خروج — ${item.name}`} onClose={onClose} width={480}>
      {failed && !movements ? (
        <p className="dc-empty">دریافت تاریخچه ناموفق بود.</p>
      ) : !movements ? (
        <p className="dc-empty">در حال بارگذاری…</p>
      ) : movements.length === 0 ? (
        <p className="dc-empty">تراکنشی برای این کالا ثبت نشده است.</p>
      ) : (
        <ul className="dc-history-list">
          {movements.map((m) => (
            <li key={m.id}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon name={m.type === 'in' ? 'add_box' : 'remove_circle'} style={{ color: m.type === 'in' ? 'var(--success)' : 'var(--danger)' }} />
                {m.type === 'in' ? '+' : '−'} {m.qty} {m.reason ? `— ${m.reason}` : ''} {m.patientName ? `(${m.patientName})` : ''}
              </span>
              <span className="dc-history-date">{m.dateDisplay}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
