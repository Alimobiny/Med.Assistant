import { useEffect, useState } from 'react';
import { servicesApi, insurersApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import { fmtMoney, parseMoney, moneyUnit } from '../../utils/format.js';

const CATEGORIES = ['مشاوره', 'معاینه', 'درمانی', 'جراحی', 'تصویربرداری', 'آزمایش', 'دارو', 'زیبایی', 'سایر'];

export default function ServiceFormModal({ service, onClose, onSaved }) {
  const { showError } = useToast();
  const [name, setName] = useState(service?.name || '');
  const [category, setCategory] = useState(service?.category || CATEGORIES[0]);
  const [price, setPrice] = useState(service ? fmtMoney(service.price) : '');
  const [shares, setShares] = useState(
    service ? Object.fromEntries(Object.entries(service.shares).map(([k, v]) => [k, fmtMoney(v)])) : {}
  );
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (service) return;
    insurersApi
      .list()
      .then((list) => setShares(Object.fromEntries(list.map((i) => [i.name, '']))))
      .catch(showError);
  }, [service]);

  const setShare = (insurer, value) => setShares((s) => ({ ...s, [insurer]: value }));

  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) { setError('نام خدمت را وارد کنید.'); return; }
    const priceN = parseMoney(price);
    if (!priceN) { setError('قیمت آزاد را وارد کنید.'); return; }
    setBusy(true);
    const sharesN = Object.fromEntries(Object.entries(shares).map(([k, v]) => [k, parseMoney(v)]));
    try {
      if (service) await servicesApi.update(service.id, { name: name.trim(), category, price: priceN, shares: sharesN });
      else await servicesApi.create({ name: name.trim(), category, price: priceN, shares: sharesN });
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const insurerNames = Object.keys(shares);

  return (
    <Modal
      title={service ? 'ویرایش تعرفه خدمت' : 'خدمت جدید'}
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت</button>
        </>
      }
    >
      <form onSubmit={submit}>
        <FormField label="نام خدمت" error={error}>
          <input className="dc-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </FormField>
        <FormField label="دسته">
          <select className="dc-select" value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </FormField>
        <FormField label={`قیمت آزاد (${moneyUnit()})`}>
          <input className="dc-input" value={price} onChange={(e) => setPrice(e.target.value)} />
        </FormField>
        {insurerNames.length > 0 && (
          <FormField label="سهم بیمار به تفکیک بیمه (خالی = برابر قیمت آزاد)">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {insurerNames.map((ins) => (
                <div key={ins} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12.5, minWidth: 120, flex: '1 0 120px' }}>{ins}</span>
                  <input className="dc-input" style={{ flex: '2 1 140px', width: 'auto' }} value={shares[ins]} onChange={(e) => setShare(ins, e.target.value)} />
                </div>
              ))}
            </div>
          </FormField>
        )}
      </form>
    </Modal>
  );
}
