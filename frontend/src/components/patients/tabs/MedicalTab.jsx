import { useState } from 'react';
import { useToast } from '../../../context/ToastContext.jsx';
import Icon from '../../common/Icon.jsx';
import { displayDate } from '../../../utils/jalaliClient.js';
import MedRecordFormModal from '../MedRecordFormModal.jsx';

// General-medical profile (2026-10): the three free-text chip lists
// (بیماری زمینه‌ای / حساسیت دارویی / داروی مصرفی) moved into the structured
// «شرح حال پزشکی» tab — recording them here too would create two competing
// sources of truth. The endpoints and any existing data remain untouched;
// only this quick-add UI is retired. The treatment-event list stays.
export default function MedicalTab({ patient, canEdit, onChanged }) {
  const { showError } = useToast();
  const [modalType, setModalType] = useState(null);

  return (
    <div className="dc-medical-tab">
      <div className="dc-medical-section">
        <div className="dc-medical-section-head">
          <h4>سوابق درمانی</h4>
          {canEdit && (
            <button className="dc-btn-icon" onClick={() => setModalType('history')}>
              <Icon name="add" />
            </button>
          )}
        </div>
        {patient.history.length === 0 ? (
          <p className="dc-empty">سابقه درمانی ثبت نشده است.</p>
        ) : (
          <ul className="dc-history-list">
            {patient.history.map((h) => (
              <li key={h.id}>
                <span>{h.title}</span>
                <span className="dc-history-date">{displayDate(h.eventDate)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {modalType && (
        <MedRecordFormModal
          patientId={patient.id}
          type={modalType}
          onClose={() => setModalType(null)}
          onSaved={() => {
            setModalType(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
