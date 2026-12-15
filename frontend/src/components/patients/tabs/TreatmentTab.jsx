import { useEffect, useRef, useState } from 'react';
import { patientsApi, staffApi } from '../../../api/resources.js';
import { useToast } from '../../../context/ToastContext.jsx';
import { useConfirm } from '../../../context/ConfirmContext.jsx';
import { TREATMENT_STATUS } from '../../../utils/constants.js';
import { fmtMoney } from '../../../utils/format.js';
import { displayDate } from '../../../utils/jalaliClient.js';
import Icon from '../../common/Icon.jsx';
import PalmerTooth from '../../common/PalmerTooth.jsx';
import TreatmentFormModal from '../TreatmentFormModal.jsx';
import TreatmentMaterialsModal from '../TreatmentMaterialsModal.jsx';

const FILTERS = [
  { id: 'all', label: 'همه' },
  { id: 'proposed', label: 'پیشنهادی' },
  { id: 'in_progress', label: 'شروع شده' },
  { id: 'done', label: 'تکمیل شده' },
  { id: 'cancelled', label: 'لغو شده' },
];

export default function TreatmentTab({ patientId, canEdit, canDelete, onChanged }) {
  const { showError } = useToast();
  const confirm = useConfirm();
  const [plans, setPlans] = useState([]);
  const [doctors, setDoctors] = useState([]);
  const [filter, setFilter] = useState('all');
  const [showForm, setShowForm] = useState(false);
  const [editPlan, setEditPlan] = useState(null);
  const [materialsPlan, setMaterialsPlan] = useState(null);
  const [patient, setPatient] = useState(null);

  // Guards the patient-switch race: responses for a previous patient must not
  // land on the one now on screen.
  const liveId = useRef(patientId);
  liveId.current = patientId;
  const reload = () => {
    const id = patientId;
    patientsApi
      .treatmentPlans(id)
      .then((rows) => {
        if (String(id) === String(liveId.current)) setPlans(rows);
      })
      .catch(showError);
  };

  useEffect(() => {
    const id = patientId;
    reload();
    patientsApi
      .get(id)
      .then((p) => {
        if (String(id) === String(liveId.current)) setPatient(p);
      })
      .catch(showError);
    staffApi.doctors().then(setDoctors).catch(showError);
  }, [patientId]);

  const setDoctor = async (planId, doctorId) => {
    try {
      await patientsApi.updateTreatmentPlan(planId, { doctorId: doctorId || null });
      reload();
    } catch (err) {
      showError(err);
    }
  };

  const cycle = async (planId) => {
    if (!canEdit) return;
    try {
      await patientsApi.cycleTreatmentStatus(planId);
      reload();
      onChanged();
    } catch (err) {
      showError(err);
    }
  };

  const remove = async (planId) => {
    if (!(await confirm('این درمان از طرح درمان حذف شود؟ مواد مصرفی مرتبط به انبار بازمی‌گردد.'))) return;
    try {
      await patientsApi.removeTreatmentPlan(planId);
      reload();
      onChanged();
    } catch (err) {
      showError(err);
    }
  };

  const rows = plans.filter((p) => filter === 'all' || p.status === filter);

  return (
    <div>
      <div className="dc-treatment-toolbar">
        <div className="dc-filter-group">
          {FILTERS.map((f) => (
            <button key={f.id} className={`dc-filter-btn${filter === f.id ? ' active' : ''}`} onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        {canEdit && (
          <button className="dc-btn dc-btn--primary" onClick={() => setShowForm(true)}>
            <Icon name="add" /> افزودن درمان
          </button>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="dc-empty">درمانی در این فیلتر یافت نشد.</p>
      ) : (
        <div className="dc-table-scroll">
          <table className="dc-table dc-table--cards dc-table--dense">
            <thead>
              <tr>
                <th>دندان</th>
                <th>درمان</th>
                <th>پزشک</th>
                <th>تاریخ</th>
                <th>هزینه کامل</th>
                <th>سهم بیمه</th>
                <th>بر عهده بیمار</th>
                <th>مواد</th>
                <th>وضعیت</th>
                {(canEdit || canDelete) && <th></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const st = TREATMENT_STATUS[r.status] || { label: r.status, tone: 'muted' };
                return (
                  <tr key={r.id}>
                    <td data-label="دندان"><PalmerTooth fdi={r.tooth} /></td>
                    <td data-label="درمان" className="dc-cell-clip" title={r.treatment}>{r.treatment}</td>
                    <td data-label="پزشک">
                      {canEdit ? (
                        <select
                          className="dc-select dc-doctor-select"
                          value={r.doctorId || ''}
                          onChange={(e) => setDoctor(r.id, e.target.value)}
                        >
                          <option value="">— بدون پزشک —</option>
                          {doctors.map((d) => (
                            <option key={d.id} value={d.id}>{d.name}</option>
                          ))}
                        </select>
                      ) : (
                        r.doctorName || '—'
                      )}
                    </td>
                    <td data-label="تاریخ">{displayDate(r.plannedDate)}</td>
                    <td data-label="هزینه کامل" title={r.discount ? `تخفیف: ${fmtMoney(r.discount)}` : undefined}>{fmtMoney(r.cost)}</td>
                    <td data-label="سهم بیمه">{r.insuranceCovered ? fmtMoney(r.insuranceCovered) : '—'}</td>
                    <td data-label="بر عهده بیمار" style={{ fontWeight: 700 }}>{fmtMoney(r.patientOwed)}</td>
                    <td data-label="مواد مصرفی">
                      <button
                        className="dc-btn-icon"
                        onClick={() => setMaterialsPlan(r)}
                        title={r.materialCost ? `مواد مصرفی: ${fmtMoney(r.materialCost)}` : 'مواد مصرفی'}
                      >
                        <Icon name="inventory_2" />
                      </button>
                    </td>
                    <td data-label="وضعیت">
                      <button
                        className={`dc-badge dc-badge--${st.tone}`}
                        style={{ border: 0, cursor: canEdit ? 'pointer' : 'default' }}
                        onClick={() => cycle(r.id)}
                        disabled={!canEdit}
                      >
                        {st.label}
                      </button>
                    </td>
                    {(canEdit || canDelete) && (
                      <td data-label="">
                        {canEdit && (
                          <button className="dc-btn-icon" onClick={() => setEditPlan(r)} title="ویرایش درمان">
                            <Icon name="edit" />
                          </button>
                        )}
                        {canDelete && (
                          <button className="dc-btn-icon" onClick={() => remove(r.id)} title="حذف درمان">
                            <Icon name="delete" />
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {(showForm || editPlan) && patient && (
        <TreatmentFormModal
          patient={patient}
          plan={editPlan}
          onClose={() => {
            setShowForm(false);
            setEditPlan(null);
          }}
          onSaved={() => {
            setShowForm(false);
            setEditPlan(null);
            reload();
            onChanged();
          }}
        />
      )}

      {materialsPlan && (
        <TreatmentMaterialsModal
          plan={materialsPlan}
          canEdit={canEdit}
          onClose={() => {
            setMaterialsPlan(null);
            reload();
          }}
          onChanged={reload}
        />
      )}
    </div>
  );
}
