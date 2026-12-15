import { useEffect, useState } from 'react';
import { patientsApi, insuranceClaimsApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import Icon from '../common/Icon.jsx';
import { fmtMoney, parseMoney, moneyUnit, fmtMoneyUnit } from '../../utils/format.js';
import { displayDate } from '../../utils/jalaliClient.js';

export default function ClaimFormModal({ patients, onClose, onSaved }) {
  const { showError } = useToast();
  const insuredPatients = patients.filter((p) => p.insurance !== 'آزاد / بدون بیمه');
  const [patientId, setPatientId] = useState('');
  const [patient, setPatient] = useState(null);
  const [plans, setPlans] = useState([]);
  const [treatmentPlanId, setTreatmentPlanId] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setTreatmentPlanId('');
    setAmount('');
    setPatient(null);
    if (!patientId) { setPlans([]); return; }
    patientsApi.get(patientId).then(setPatient).catch(showError);
    patientsApi.treatmentPlans(patientId).then((rows) => setPlans(rows.filter((r) => r.status !== 'cancelled'))).catch(showError);
  }, [patientId]);

  const onPlanChange = (id) => {
    setTreatmentPlanId(id);
    const plan = plans.find((p) => String(p.id) === String(id));
    if (plan) setAmount(fmtMoney(plan.insuranceCovered));
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!treatmentPlanId) { setError('یک درمان را انتخاب کنید.'); return; }
    const n = parseMoney(amount);
    if (!n) { setError('مبلغ مطالبه معتبر نیست.'); return; }
    setBusy(true);
    try {
      await insuranceClaimsApi.create({ treatmentPlanId, amount: n, note: note.trim() });
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="ثبت مطالبه بیمه"
      onClose={onClose}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت</button>
        </>
      }
    >
      <form onSubmit={submit}>
        <FormField label="بیمار بیمه‌شده">
          <select className="dc-select" value={patientId} onChange={(e) => setPatientId(e.target.value)}>
            <option value="">— انتخاب کنید —</option>
            {insuredPatients.map((p) => (
              <option key={p.id} value={p.id}>{p.name} — {p.insurance}</option>
            ))}
          </select>
        </FormField>

        {patient && patient.insurance !== 'آزاد / بدون بیمه' && (
          <div className="dc-claim-hint">
            {patient.insuranceExpired && (
              <div className="dc-claim-warn">
                <Icon name="warning" /> دفترچهٔ بیمهٔ این بیمار منقضی شده است ({displayDate(patient.insuranceExpiry)}).
              </div>
            )}
            <div className="dc-claim-ceiling">
              <span>سقف باقی‌مانده امسال:</span>
              <strong>{patient.ceilingRemaining == null ? 'بدون سقف' : fmtMoneyUnit(patient.ceilingRemaining)}</strong>
            </div>
          </div>
        )}

        {plans.length > 0 && (
          <FormField label="درمان مرتبط" error={error}>
            <select className="dc-select" value={treatmentPlanId} onChange={(e) => onPlanChange(e.target.value)}>
              <option value="">— انتخاب کنید —</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>{p.treatment} (سهم بیمه: {fmtMoney(p.insuranceCovered)})</option>
              ))}
            </select>
          </FormField>
        )}
        <FormField label={`مبلغ مطالبه (${moneyUnit()})`}>
          <input className="dc-input" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </FormField>
        <FormField label="توضیحات (اختیاری)">
          <input className="dc-input" value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </form>
    </Modal>
  );
}
