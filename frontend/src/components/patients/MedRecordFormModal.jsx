import { useState } from 'react';
import { patientsApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';

const LABELS = {
  condition: { title: 'افزودن بیماری زمینه‌ای', field: 'عنوان بیماری' },
  allergy: { title: 'افزودن حساسیت دارویی', field: 'عنوان حساسیت' },
  med: { title: 'افزودن داروی مصرفی', field: 'نام دارو' },
  history: { title: 'افزودن سابقه درمانی', field: 'شرح سابقه' },
};

const KIND_MAP = { condition: 'conditions', allergy: 'allergies', med: 'medications' };

export default function MedRecordFormModal({ patientId, type, onClose, onSaved }) {
  const { showError } = useToast();
  const [value, setValue] = useState('');
  const [date, setDate] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const meta = LABELS[type];

  const submit = async (e) => {
    e.preventDefault();
    if (!value.trim()) {
      setError('این فیلد الزامی است.');
      return;
    }
    setBusy(true);
    try {
      if (type === 'history') {
        await patientsApi.addHistory(patientId, value.trim(), date);
      } else {
        await patientsApi.addRecord(patientId, KIND_MAP[type], value.trim());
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
      title={meta.title}
      onClose={onClose}
      width={420}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت</button>
        </>
      }
    >
      <form onSubmit={submit}>
        <FormField label={meta.field} error={error}>
          <input className="dc-input" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        </FormField>
        {type === 'history' && (
          <FormField label="تاریخ (اختیاری، مثال ۱۴۰۵/۰۴/۰۶)">
            <input className="dc-input" value={date} onChange={(e) => setDate(e.target.value)} />
          </FormField>
        )}
      </form>
    </Modal>
  );
}
