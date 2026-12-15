import { useEffect, useMemo, useState } from 'react';
import { patientsApi, servicesApi, inventoryApi, staffApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import DateField from '../common/DateField.jsx';
import Icon from '../common/Icon.jsx';
import PalmerTooth from '../common/PalmerTooth.jsx';
import { palmerOf } from '../../utils/palmer.js';
import { fmtMoney, parseMoney, moneyUnit } from '../../utils/format.js';

let rowKey = 0;

// Pass `plan` to edit an existing treatment; omit it to add a new one. In edit
// mode the materials picker is hidden — consumed materials are managed from the
// dedicated materials modal, which also handles returning stock.
export default function TreatmentFormModal({ patient, plan = null, onClose, onSaved }) {
  const isEdit = !!plan;
  const { showError } = useToast();
  const [services, setServices] = useState([]);
  const [items, setItems] = useState([]);
  const [doctors, setDoctors] = useState([]);
  const [serviceId, setServiceId] = useState('');
  const [doctorId, setDoctorId] = useState(plan?.doctorId ? String(plan.doctorId) : '');
  const [tooth, setTooth] = useState(plan && plan.tooth !== '—' ? plan.tooth : '');
  const [treatment, setTreatment] = useState(plan?.treatment || '');
  const [cost, setCost] = useState(plan ? fmtMoney(plan.cost) : '');
  const [discount, setDiscount] = useState(plan?.discount ? fmtMoney(plan.discount) : '');
  const [status, setStatus] = useState(plan?.status || 'proposed');
  // ISO date for the Jalali picker; empty in add mode = "today" on the server.
  const [plannedDate, setPlannedDate] = useState(plan?.plannedDateIso || '');
  const [materialRows, setMaterialRows] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    servicesApi.list(true).then(setServices).catch(showError);
    inventoryApi.list().then(setItems).catch(showError);
    staffApi.doctors().then((d) => { setDoctors(d); if (d.length === 1) setDoctorId((cur) => cur || String(d[0].id)); }).catch(showError);
  }, []);

  const onServiceChange = (id) => {
    setServiceId(id);
    if (!id) return;
    const sv = services.find((s) => String(s.id) === String(id));
    if (!sv) return;
    setTreatment(sv.name);
    setCost(fmtMoney(sv.price));
  };

  const estimatedInsuranceCovered = useMemo(() => {
    const sv = services.find((s) => String(s.id) === String(serviceId));
    // While editing, keep the stored insurance share unless a service is picked
    // to recompute it from — the stored value may reflect a manual/ceiling-capped
    // figure the estimate can't reproduce.
    if (!sv) return isEdit ? plan.insuranceCovered : 0;
    if (patient.insurance === 'آزاد / بدون بیمه') return 0;
    const share = sv.shares?.[patient.insurance];
    return Math.max(0, sv.price - (share != null ? share : sv.price));
  }, [serviceId, services, patient.insurance, isEdit, plan]);

  const costN = parseMoney(cost);
  const discountN = Math.min(parseMoney(discount), Math.max(0, costN - estimatedInsuranceCovered));
  const patientOwed = Math.max(0, costN - discountN - estimatedInsuranceCovered);

  const addMaterialRow = () => setMaterialRows((rows) => [...rows, { key: rowKey++, itemId: '', qty: '1' }]);
  const removeMaterialRow = (key) => setMaterialRows((rows) => rows.filter((r) => r.key !== key));
  const updateMaterialRow = (key, patch) => setMaterialRows((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const materialsCost = materialRows.reduce((sum, r) => {
    const item = items.find((it) => String(it.id) === String(r.itemId));
    return sum + (item ? item.price * (Number(r.qty) || 0) : 0);
  }, 0);

  const submit = async (e) => {
    e.preventDefault();
    if (!treatment.trim()) {
      setError('عنوان درمان را وارد کنید.');
      return;
    }
    for (const r of materialRows) {
      if (!r.itemId) continue;
      const item = items.find((it) => String(it.id) === String(r.itemId));
      const qty = Number(r.qty) || 0;
      if (item && qty > item.qty) {
        setError(`موجودی «${item.name}» کافی نیست (موجودی: ${item.qty} ${item.unit}).`);
        return;
      }
    }
    setBusy(true);
    try {
      if (isEdit) {
        await patientsApi.updateTreatmentPlan(plan.id, {
          doctorId: doctorId || null,
          tooth,
          treatment: treatment.trim(),
          cost: costN,
          discount: discountN,
          insuranceCovered: estimatedInsuranceCovered,
          status,
          ...(plannedDate ? { plannedDate } : {}),
        });
      } else {
        const created = await patientsApi.addTreatmentPlan(patient.id, {
          serviceId: serviceId || null,
          doctorId: doctorId || null,
          tooth,
          treatment: treatment.trim(),
          cost: costN,
          discount: discountN,
          status,
          ...(plannedDate ? { plannedDate } : {}),
        });
        for (const r of materialRows) {
          if (!r.itemId || !Number(r.qty)) continue;
          await patientsApi.addMaterial(created.id, { inventoryItemId: r.itemId, qty: Number(r.qty) });
        }
      }
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isEdit ? 'ویرایش درمان' : 'ثبت خدمت انجام‌شده برای بیمار'}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>{isEdit ? 'ذخیره تغییرات' : 'ثبت'}</button>
        </>
      }
    >
      <form onSubmit={submit} className="dc-form-grid">
        <FormField label="خدمت (اختیاری، برای پرکردن خودکار)">
          <select className="dc-select" value={serviceId} onChange={(e) => onServiceChange(e.target.value)}>
            <option value="">— انتخاب نشود —</option>
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.category})
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="دندان (شمارهٔ FDI، مثل ۴۶)">
          <div className="dc-tooth-input">
            <input className="dc-input" value={tooth} onChange={(e) => setTooth(e.target.value)} inputMode="numeric" />
            {palmerOf(tooth) && (
              <span className="dc-tooth-palmer-hint">پالمر: <PalmerTooth fdi={tooth} /></span>
            )}
          </div>
        </FormField>
        <FormField label="پزشک معالج">
          <select className="dc-select" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
            <option value="">— انتخاب پزشک —</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>{d.name}{d.role ? ` (${d.role})` : ''}</option>
            ))}
          </select>
        </FormField>
        <FormField label="عنوان درمان" error={error}>
          <input className="dc-input" value={treatment} onChange={(e) => setTreatment(e.target.value)} />
        </FormField>
        <FormField label="وضعیت">
          <select className="dc-select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="proposed">پیشنهادی</option>
            <option value="in_progress">شروع شده</option>
            <option value="done">تکمیل شده</option>
            <option value="cancelled">لغو شده</option>
          </select>
        </FormField>
        <FormField label={isEdit ? 'تاریخ درمان' : 'تاریخ درمان (خالی = امروز)'}>
          <DateField value={plannedDate} onChange={setPlannedDate} fromYear={1390} />
        </FormField>
        <FormField label={`هزینه کامل خدمت (${moneyUnit()})`}>
          <input className="dc-input" value={cost} onChange={(e) => setCost(e.target.value)} />
        </FormField>
        <FormField label={`تخفیف (${moneyUnit()})`}>
          <input className="dc-input" value={discount} onChange={(e) => setDiscount(e.target.value)} />
        </FormField>
      </form>

      {!isEdit && (
      <div className="dc-material-picker">
        <div className="dc-material-picker-head">
          <span>مواد و ابزار مصرفی (اختیاری — از انبار کم می‌شود)</span>
          <button type="button" className="dc-btn-icon" onClick={addMaterialRow}>
            <Icon name="add" />
          </button>
        </div>
        {materialRows.map((r) => {
          const item = items.find((it) => String(it.id) === String(r.itemId));
          return (
            <div key={r.key} className="dc-material-picker-row">
              <select className="dc-select" value={r.itemId} onChange={(e) => updateMaterialRow(r.key, { itemId: e.target.value })}>
                <option value="">— انتخاب کالا —</option>
                {items.map((it) => (
                  <option key={it.id} value={it.id}>{it.name} (موجودی: {it.qty} {it.unit})</option>
                ))}
              </select>
              <input
                className="dc-input"
                value={r.qty}
                onChange={(e) => updateMaterialRow(r.key, { qty: e.target.value })}
                placeholder="تعداد"
              />
              <span className="dc-material-picker-cost">{item ? fmtMoney(item.price * (Number(r.qty) || 0)) : '—'}</span>
              <button type="button" className="dc-btn-icon" onClick={() => removeMaterialRow(r.key)}>
                <Icon name="close" />
              </button>
            </div>
          );
        })}
      </div>
      )}

      <div className="dc-invoice-preview">
        <div><span>هزینه کامل</span><strong>{fmtMoney(costN)}</strong></div>
        <div><span>تخفیف</span><strong>− {fmtMoney(discountN)}</strong></div>
        <div><span>سهم بیمه ({patient.insurance})</span><strong>− {fmtMoney(estimatedInsuranceCovered)}</strong></div>
        <div><span>هزینه مواد مصرفی (از بیمار دریافت نمی‌شود)</span><strong>{fmtMoney(isEdit ? plan.materialCost || 0 : materialsCost)}</strong></div>
        <div className="total"><span>مبلغ بر عهده بیمار</span><strong>{fmtMoney(patientOwed)}</strong></div>
      </div>
    </Modal>
  );
}
