import { useState } from 'react';
import { insurersApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import { INSURER_PRESETS, INSURER_PRESET_LIST } from '../../utils/constants.js';
import { fmtMoney, parseMoney, moneyUnit } from '../../utils/format.js';

export default function InsurerFormModal({ insurer, existingNames = [], onClose, onSaved }) {
  const { showError } = useToast();
  const [name, setName] = useState(insurer?.name || '');
  const [type, setType] = useState(insurer?.type || 'supplementary');
  const [preset, setPreset] = useState(insurer?.color || INSURER_PRESETS[0]);
  const [coveragePercent, setCoveragePercent] = useState(String(insurer?.coveragePercent ?? 70));
  const [annualCeiling, setAnnualCeiling] = useState(insurer?.annualCeiling ? fmtMoney(insurer.annualCeiling) : '');
  const [phone, setPhone] = useState(insurer?.phone || '');
  const [contractNo, setContractNo] = useState(insurer?.contractNo || '');
  const [note, setNote] = useState(insurer?.note || '');
  const [reapply, setReapply] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const applyPreset = (p) => {
    setName(p.name);
    setType(p.type);
    setCoveragePercent(String(p.coveragePercent));
    setPreset(p.color);
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) { setError('نام بیمه را وارد کنید.'); return; }
    setBusy(true);
    const payload = {
      name: name.trim(),
      type,
      preset,
      coveragePercent: Number(coveragePercent) || 0,
      annualCeiling: parseMoney(annualCeiling),
      phone: phone.trim(),
      contractNo: contractNo.trim(),
      note: note.trim(),
    };
    try {
      if (insurer) await insurersApi.update(insurer.id, { ...payload, reapplyToServices: reapply });
      else await insurersApi.create(payload);
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const availablePresets = INSURER_PRESET_LIST.filter((p) => !existingNames.includes(p.name));

  return (
    <Modal
      title={insurer ? `ویرایش بیمه «${insurer.name}»` : 'افزودن بیمه جدید'}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت</button>
        </>
      }
    >
      {!insurer && availablePresets.length > 0 && (
        <div className="dc-preset-pick">
          <span className="dc-preset-pick-label">انتخاب سریع از بیمه‌های رایج:</span>
          <div className="dc-preset-chips">
            {availablePresets.map((p) => (
              <button key={p.name} type="button" className="dc-preset-chip" onClick={() => applyPreset(p)}>
                <span className="dc-preset-dot" style={{ background: p.color }} />
                {p.name}
              </button>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={submit} className="dc-form-grid">
        <FormField label="نام بیمه" error={error}>
          <input className="dc-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </FormField>
        <FormField label="نوع بیمه">
          <select className="dc-select" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="basic">پایه</option>
            <option value="supplementary">تکمیلی</option>
          </select>
        </FormField>
        <FormField label="درصد پوشش بیمه (٪)">
          <input className="dc-input" type="number" min="0" max="100" value={coveragePercent} onChange={(e) => setCoveragePercent(e.target.value)} />
        </FormField>
        <FormField label={`سقف تعهد سالانه هر بیمار (${moneyUnit()}، خالی = بدون سقف)`}>
          <input className="dc-input" value={annualCeiling} onChange={(e) => setAnnualCeiling(e.target.value)} placeholder="مثلاً ۵٬۰۰۰٬۰۰۰" />
        </FormField>
        <FormField label="تلفن بیمه‌گر">
          <input className="dc-input" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </FormField>
        <FormField label="شماره قرارداد">
          <input className="dc-input" value={contractNo} onChange={(e) => setContractNo(e.target.value)} />
        </FormField>
        <FormField label="رنگ">
          <div style={{ display: 'flex', gap: 8 }}>
            {INSURER_PRESETS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setPreset(c)}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  background: c,
                  border: preset === c ? '3px solid var(--text)' : '2px solid #fff',
                  boxShadow: '0 0 0 1px var(--border)',
                }}
              />
            ))}
          </div>
        </FormField>
        <FormField label="یادداشت / توضیحات قرارداد">
          <textarea className="dc-textarea" value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
        {insurer && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-soft)', gridColumn: '1 / -1' }}>
            <input type="checkbox" checked={reapply} onChange={(e) => setReapply(e.target.checked)} />
            سهم بیمار در همهٔ خدمات بر اساس این درصد جدید بازتنظیم شود (خدماتی که سهمشان دستی تنظیم شده هم بازنویسی می‌شوند)
          </label>
        )}
      </form>
    </Modal>
  );
}
