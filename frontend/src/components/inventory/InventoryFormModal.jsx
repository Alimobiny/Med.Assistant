import { useState } from 'react';
import { inventoryApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import { parseMoney, parseCount, fmtMoney, moneyUnit } from '../../utils/format.js';
import { INVENTORY_CATEGORIES } from '../../utils/constants.js';

export default function InventoryFormModal({ item, onClose, onSaved }) {
  const { showError } = useToast();
  const [name, setName] = useState(item?.name || '');
  const [category, setCategory] = useState(item?.category || INVENTORY_CATEGORIES[0]);
  const [brand, setBrand] = useState(item && item.brand !== '—' ? item.brand : '');
  const [supplier, setSupplier] = useState(item && item.supplier !== '—' ? item.supplier : '');
  const [lot, setLot] = useState(item && item.lot !== '—' ? item.lot : '');
  const [expiry, setExpiry] = useState(item?.expiry || '');
  const [qty, setQty] = useState(item ? String(item.qty) : '');
  const [unit, setUnit] = useState(item?.unit || 'عدد');
  const [price, setPrice] = useState(item ? fmtMoney(item.price) : '');
  const [lowAt, setLowAt] = useState(item ? String(item.lowAt) : '5');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) { setError('نام کالا را وارد کنید.'); return; }
    setBusy(true);
    // price is money; lowAt is a plain count — parseMoney would divide it by 10
    // whenever the display currency is Rial.
    const payload = { name: name.trim(), category, brand, supplier, lot, expiry, unit, price: parseMoney(price), lowAt: parseCount(lowAt) };
    try {
      if (item) await inventoryApi.update(item.id, payload);
      else await inventoryApi.create({ ...payload, qty: parseCount(qty) });
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={item ? 'ویرایش مشخصات کالا' : 'افزودن کالای جدید به انبار'}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت</button>
        </>
      }
    >
      <form onSubmit={submit} className="dc-form-grid">
        <FormField label="نام کالا" error={error}>
          <input className="dc-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </FormField>
        <FormField label="دسته">
          <select className="dc-select" value={category} onChange={(e) => setCategory(e.target.value)}>
            {INVENTORY_CATEGORIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </FormField>
        <FormField label="برند">
          <input className="dc-input" value={brand} onChange={(e) => setBrand(e.target.value)} />
        </FormField>
        <FormField label="تأمین‌کننده / شرکت پخش">
          <input className="dc-input" value={supplier} onChange={(e) => setSupplier(e.target.value)} />
        </FormField>
        <FormField label="شماره بچ">
          <input className="dc-input" value={lot} onChange={(e) => setLot(e.target.value)} />
        </FormField>
        <FormField label="تاریخ انقضا (مثال ۱۴۰۵/۰۸/۰۱)">
          <input className="dc-input" value={expiry} onChange={(e) => setExpiry(e.target.value)} placeholder="۱۴۰۵/۰۸/۰۱" />
        </FormField>
        <FormField label="واحد">
          <input className="dc-input" value={unit} onChange={(e) => setUnit(e.target.value)} />
        </FormField>
        {!item && (
          <FormField label="موجودی اولیه">
            <input className="dc-input" value={qty} onChange={(e) => setQty(e.target.value)} />
          </FormField>
        )}
        <FormField label={`قیمت واحد (${moneyUnit()})`}>
          <input className="dc-input" value={price} onChange={(e) => setPrice(e.target.value)} />
        </FormField>
        <FormField label="آستانه هشدار کمبود">
          <input className="dc-input" value={lowAt} onChange={(e) => setLowAt(e.target.value)} />
        </FormField>
      </form>
    </Modal>
  );
}
