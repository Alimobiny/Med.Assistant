import { useState, useRef, useEffect } from 'react';
import { patientsApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import Icon from '../common/Icon.jsx';

const TYPES = ['رادیوگرافی', 'تصویر بالینی', 'اسکن', 'مدرک', 'سایر'];
const ACCEPT = 'image/png,image/jpeg,image/webp,application/pdf';
const MAX_BYTES = 12 * 1024 * 1024;

export default function FileFormModal({ patientId, onClose, onSaved }) {
  const { showError } = useToast();
  const [name, setName] = useState('');
  const [ftype, setFtype] = useState(TYPES[0]);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);

  // An object URL pins the whole file in memory until it is revoked. X-rays run
  // to 12 MB, so leaking one per preview (re-picking a file, or closing the
  // modal) adds up fast on a machine that stays open all day.
  useEffect(() => {
    if (!preview) return undefined;
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  const pickFile = (f) => {
    if (!f) return;
    if (f.size > MAX_BYTES) {
      setError('حجم فایل نباید از ۱۲ مگابایت بیشتر باشد.');
      return;
    }
    setError(null);
    setFile(f);
    // Auto-fill the name from the filename (without extension) if empty.
    if (!name.trim()) setName(f.name.replace(/\.[^.]+$/, ''));
    setPreview(f.type.startsWith('image/') ? URL.createObjectURL(f) : null);
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!file) { setError('یک تصویر یا فایل انتخاب کنید.'); return; }
    if (!name.trim()) { setError('نام فایل را وارد کنید.'); return; }
    setBusy(true);
    try {
      await patientsApi.addFile(patientId, { name: name.trim(), fileType: ftype, file });
      onSaved();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="افزودن تصویر / فایل به پرونده"
      onClose={onClose}
      width={440}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={submit} disabled={busy}>ثبت</button>
        </>
      }
    >
      <form onSubmit={submit}>
        <div
          className={`dc-file-drop${file ? ' has-file' : ''}`}
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); pickFile(e.dataTransfer.files?.[0]); }}
        >
          {preview ? (
            <img src={preview} alt="پیش‌نمایش" className="dc-file-drop-preview" />
          ) : file ? (
            <div className="dc-file-drop-doc"><Icon name="description" /><span>{file.name}</span></div>
          ) : (
            <div className="dc-file-drop-empty">
              <Icon name="add_photo_alternate" />
              <span>برای انتخاب کلیک کنید یا فایل را اینجا رها کنید</span>
              <small>PNG، JPEG، WebP یا PDF — حداکثر ۱۲ مگابایت</small>
            </div>
          )}
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT}
            hidden
            onChange={(e) => pickFile(e.target.files?.[0])}
          />
        </div>

        <FormField label="نوع فایل">
          <select className="dc-select" value={ftype} onChange={(e) => setFtype(e.target.value)}>
            {TYPES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </FormField>
        <FormField label="نام فایل" error={error}>
          <input className="dc-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="مثلاً رادیوگرافی قفسهٔ سینه" />
        </FormField>
      </form>
    </Modal>
  );
}
