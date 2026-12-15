import { useState } from 'react';
import { knowledgeApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Modal from '../common/Modal.jsx';
import FormField from '../common/FormField.jsx';
import Icon from '../common/Icon.jsx';
import { KNOWLEDGE_SOURCE_KINDS } from '../../utils/constants.js';

// Register or edit one reference source (book, article, guideline, …).
// Sources live once in the personal library and are cited by many items.
export default function SourceFormModal({ initial, onClose, onSaved }) {
  const { showError } = useToast();
  const isNew = !initial?.id;
  const [form, setForm] = useState({
    kind: initial?.kind || 'book',
    title: initial?.title || '',
    authorOrg: initial?.authorOrg || '',
    year: initial?.year || '',
    link: initial?.link || '',
    publisher: initial?.publisher || '',
    edition: initial?.edition || '',
    page: initial?.page || '',
    identifier: initial?.identifier || '',
    notes: initial?.notes || '',
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const set = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  const save = async () => {
    if (!form.title.trim()) {
      setError('عنوان منبع الزامی است.');
      return;
    }
    setSaving(true);
    try {
      const data = { ...form, title: form.title.trim(), year: form.year || null };
      if (isNew) await knowledgeApi.createSource(data);
      else await knowledgeApi.updateSource(initial.id, data);
      onSaved();
    } catch (err) {
      setSaving(false);
      showError(err);
    }
  };

  return (
    <Modal
      title={isNew ? 'منبع جدید' : `ویرایش منبع «${initial.title}»`}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="dc-btn" onClick={onClose}>انصراف</button>
          <button className="dc-btn dc-btn--primary" onClick={save} disabled={saving}>
            <Icon name="save" /> ذخیره
          </button>
        </>
      }
    >
      <div className="dc-know-srcform">
        <FormField label="نوع منبع">
          <select className="dc-select" value={form.kind} onChange={set('kind')}>
            {Object.entries(KNOWLEDGE_SOURCE_KINDS).map(([key, cfg]) => (
              <option key={key} value={key}>{cfg.label}</option>
            ))}
          </select>
        </FormField>
        <FormField label="عنوان" error={error}>
          <input className="dc-input" value={form.title} onChange={set('title')} autoFocus />
        </FormField>
        <div className="dc-know-srcform-row">
          <FormField label="نویسنده / سازمان (اختیاری)">
            <input className="dc-input" value={form.authorOrg} onChange={set('authorOrg')} />
          </FormField>
          <FormField label="سال (اختیاری)">
            <input className="dc-input" value={form.year} onChange={set('year')} placeholder="مثلاً 2024" />
          </FormField>
        </div>
        <FormField label="نشانی وب (اختیاری — فقط http/https)">
          <input className="dc-input" value={form.link} onChange={set('link')} placeholder="https://…" dir="ltr" />
        </FormField>
        <div className="dc-know-srcform-row">
          <FormField label="ناشر (اختیاری)">
            <input className="dc-input" value={form.publisher} onChange={set('publisher')} />
          </FormField>
          <FormField label="نوبت چاپ (اختیاری)">
            <input className="dc-input" value={form.edition} onChange={set('edition')} />
          </FormField>
          <FormField label="صفحه (اختیاری)">
            <input className="dc-input" value={form.page} onChange={set('page')} />
          </FormField>
        </div>
        <FormField label="شناسه — DOI/ISBN (اختیاری)">
          <input className="dc-input" value={form.identifier} onChange={set('identifier')} dir="ltr" />
        </FormField>
        <FormField label="یادداشت (اختیاری)">
          <textarea className="dc-textarea" rows={2} value={form.notes} onChange={set('notes')} />
        </FormField>
      </div>
    </Modal>
  );
}
