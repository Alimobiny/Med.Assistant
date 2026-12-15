import { useEffect, useState } from 'react';
import { transactionsApi, patientsApi } from '../../api/resources.js';
import { useResource } from '../../api/useResource.js';
import { patientResource } from '../../api/patientResource.js';
import { doctorResource } from '../../api/staffResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useClinicProfile } from '../../context/ClinicProfileContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import { parseMoney, fmtMoney, moneyUnit } from '../../utils/format.js';
import { PAYMENT_METHODS } from '../../utils/constants.js';

export default function PaymentFormModal({ txn, onClose, onSaved }) {
  const { showError } = useToast();
  // M17: treatment plans exist only in a dental clinic — a general clinic
  // neither fetches nor offers the plan picker. A plan saved on an older
  // transaction stays linked (the id rides along untouched on edit).
  const { isDental } = useClinicProfile();
  const editing = !!txn;
  // RULES.md #6: both pickers read the shared query caches, not a fetch per
  // modal open — the errors are toasted here, the hook just surfaces them.
  const { data: patientsData, error: patientsError } = useResource(patientResource);
  const { data: doctorsData, error: doctorsError } = useResource(doctorResource);
  const patients = patientsData || [];
  const doctors = doctorsData || [];
  const [patientId, setPatientId] = useState(txn?.patientId ? String(txn.patientId) : '');
  const [plans, setPlans] = useState([]);
  const [treatmentPlanId, setTreatmentPlanId] = useState(txn?.treatmentPlanId ? String(txn.treatmentPlanId) : '');
  const [doctorId, setDoctorId] = useState(txn?.doctorId ? String(txn.doctorId) : '');
  const [type, setType] = useState(txn?.type || 'in');
  const [amount, setAmount] = useState(txn ? fmtMoney(txn.amount) : '');
  const [method, setMethod] = useState(txn?.method || PAYMENT_METHODS[0]);
  const [description, setDescription] = useState(txn?.description || '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (patientsError) showError(patientsError);
  }, [patientsError]);
  useEffect(() => {
    if (doctorsError) showError(doctorsError);
  }, [doctorsError]);

  // Load the patient's treatment plans (skip clobbering the initial value on edit).
  const [plansLoadedFor, setPlansLoadedFor] = useState(editing ? String(txn.patientId || '') : null);
  useEffect(() => {
    if (plansLoadedFor !== patientId) setTreatmentPlanId('');
    setPlansLoadedFor(patientId);
    if (!patientId || !isDental) { setPlans([]); return; }
    // Per-patient data — stays a direct call, same exception as the `q` search
    // in patientResource.js (its result is per-query, not a shared roster).
    patientsApi.treatmentPlans(patientId).then(setPlans).catch(showError);
  }, [patientId, isDental]);

  const submit = async (e) => {
    e.preventDefault();
    const n = parseMoney(amount);
    if (!n) { setError('مبلغ معتبر وارد کنید.'); return; }
    setBusy(true);
    const payload = {
      patientId: patientId || null,
      treatmentPlanId: treatmentPlanId || null,
      doctorId: doctorId || null,
      type,
      amount: n,
      method,
      description: description.trim(),
    };
    try {
      if (editing) await transactionsApi.update(txn.id, payload);
      else await transactionsApi.create(payload);
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={editing ? 'ویرایش تراکنش مالی' : 'ثبت تراکنش مالی'}
      onClose={onClose}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>{editing ? 'ذخیره' : 'ثبت'}</button>
        </>
      }
    >
      <form onSubmit={submit}>
        <FormField label="نوع تراکنش">
          <select className="dc-select" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="in">دریافتی</option>
            <option value="out">پرداختی / برگشتی</option>
          </select>
        </FormField>
        <FormField label="بیمار (اختیاری)">
          <select className="dc-select" value={patientId} onChange={(e) => setPatientId(e.target.value)}>
            <option value="">— بدون بیمار —</option>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>{p.name} — {p.code}</option>
            ))}
          </select>
        </FormField>
        {isDental && plans.length > 0 && (
          <FormField label="مرتبط با درمان (اختیاری)">
            <select className="dc-select" value={treatmentPlanId} onChange={(e) => setTreatmentPlanId(e.target.value)}>
              <option value="">— بدون درمان مشخص —</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>{p.treatment} — بر عهده بیمار: {fmtMoney(p.patientOwed)}</option>
              ))}
            </select>
          </FormField>
        )}
        <FormField label="پزشک (به حساب کدام پزشک)">
          <select className="dc-select" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
            <option value="">— بدون پزشک مشخص —</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>{d.name}{d.role ? ` (${d.role})` : ''}</option>
            ))}
          </select>
        </FormField>
        <FormField label={`مبلغ (${moneyUnit()})`} error={error}>
          <input className="dc-input" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
        </FormField>
        <FormField label="روش">
          <select className="dc-select" value={method} onChange={(e) => setMethod(e.target.value)}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </FormField>
        <FormField label="شرح">
          <input className="dc-input" value={description} onChange={(e) => setDescription(e.target.value)} />
        </FormField>
      </form>
    </Modal>
  );
}
