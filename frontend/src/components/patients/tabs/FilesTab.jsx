import { useEffect, useRef, useState } from 'react';
import { patientsApi } from '../../../api/resources.js';
import { useToast } from '../../../context/ToastContext.jsx';
import { useConfirm } from '../../../context/ConfirmContext.jsx';
import Icon from '../../common/Icon.jsx';
import Modal from '../../common/Modal.jsx';
import FileFormModal from '../FileFormModal.jsx';

export default function FilesTab({ patientId, canEdit }) {
  const { showError } = useToast();
  const confirm = useConfirm();
  const [files, setFiles] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [viewer, setViewer] = useState(null); // file being viewed full-size

  // Guards the patient-switch race: compare against the id currently rendered,
  // not the one captured when the request left.
  const liveId = useRef(patientId);
  liveId.current = patientId;
  const reload = () => {
    const id = patientId;
    patientsApi
      .get(id)
      .then((p) => {
        if (String(id) === String(liveId.current)) setFiles(p.files);
      })
      .catch(showError);
  };

  useEffect(() => { reload(); }, [patientId]);

  const remove = async (fileId) => {
    if (!(await confirm('این فایل حذف شود؟'))) return;
    try {
      await patientsApi.removeFile(patientId, fileId);
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const open = (f) => {
    if (f.isImage) setViewer(f);
    else if (f.url) window.open(f.url, '_blank', 'noopener');
  };

  return (
    <div>
      <div className="dc-treatment-toolbar">
        <span />
        {canEdit && (
          <button className="dc-btn dc-btn--primary" onClick={() => setShowForm(true)}>
            <Icon name="add_photo_alternate" /> افزودن تصویر / فایل
          </button>
        )}
      </div>

      {files.length === 0 ? (
        <p className="dc-empty">تصویری ثبت نشده است. رادیوگرافی، عکس بالینی یا اسکن بیمار را اینجا اضافه کنید.</p>
      ) : (
        <div className="dc-file-grid">
          {files.map((f) => (
            <div key={f.id} className="dc-file-card">
              <button
                type="button"
                className={`dc-file-thumb${f.url ? ' clickable' : ''}`}
                onClick={() => open(f)}
                title={f.url ? 'مشاهده' : ''}
              >
                {f.isImage ? (
                  <img src={f.url} alt={f.name} loading="lazy" />
                ) : (
                  <Icon name={f.icon} />
                )}
              </button>
              <div className="dc-file-card-info">
                <strong title={f.name}>{f.name}</strong>
                <span>{f.fileType}</span>
              </div>
              {canEdit && (
                <button className="dc-btn-icon" onClick={() => remove(f.id)} title="حذف">
                  <Icon name="delete" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {showForm && (
        <FileFormModal
          patientId={patientId}
          onClose={() => setShowForm(false)}
          onSaved={() => {
            setShowForm(false);
            reload();
          }}
        />
      )}

      {viewer && (
        <Modal title={viewer.name} onClose={() => setViewer(null)} width={820}>
          <div className="dc-file-viewer">
            <img src={viewer.url} alt={viewer.name} />
            <a className="dc-btn" href={viewer.url} target="_blank" rel="noopener noreferrer">
              <Icon name="open_in_new" /> باز کردن در تب جدید
            </a>
          </div>
        </Modal>
      )}
    </div>
  );
}
