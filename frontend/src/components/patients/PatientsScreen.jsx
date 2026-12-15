import { useCallback, useEffect, useState } from 'react';
import { Route, Routes, Navigate, useParams } from 'react-router-dom';
import { patientsApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import PatientList from './PatientList.jsx';
import PatientDetail from './PatientDetail.jsx';
import PatientFormModal from './PatientFormModal.jsx';
import PatientImportModal from './PatientImportModal.jsx';
import './PatientsScreen.css';

export default function PatientsScreen() {
  const { showError } = useToast();
  const { can } = useAuth();
  const canWrite = can('patients', 'edit');
  const [patients, setPatients] = useState([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);

  const reload = useCallback(
    (q) => {
      patientsApi
        .list(q)
        .then(setPatients)
        .catch(showError)
        .finally(() => setLoading(false));
    },
    [showError]
  );

  useEffect(() => {
    const t = setTimeout(() => reload(query), 250);
    return () => clearTimeout(t);
  }, [query, reload]);

  return (
    <div>
      <PageHeader
        title="پرونده الکترونیک بیماران"
        subtitle="مدیریت اطلاعات و سوابق بیماران"
        actions={
          canWrite && (
            <>
              <button className="dc-btn" onClick={() => setShowImport(true)}>
                <Icon name="upload_file" /> ورود از فایل
              </button>
              <button className="dc-btn dc-btn--primary" onClick={() => setShowCreate(true)}>
                <Icon name="person_add" /> بیمار جدید
              </button>
            </>
          )
        }
      />

      <div className="dc-patients-layout">
        <PatientList patients={patients} query={query} onQueryChange={setQuery} loading={loading} />

        <Routes>
          <Route path="/" element={<PatientsIndex patients={patients} />} />
          <Route path=":id" element={<PatientDetailRoute onChanged={() => reload(query)} />} />
        </Routes>
      </div>

      {showCreate && (
        <PatientFormModal
          onClose={() => setShowCreate(false)}
          onSaved={() => {
            setShowCreate(false);
            reload(query);
          }}
        />
      )}

      {/* Stays open after a commit to show the per-row result; the list
          behind it refreshes as soon as patients were created. */}
      {showImport && <PatientImportModal onClose={() => setShowImport(false)} onImported={() => reload(query)} />}
    </div>
  );
}

function PatientsIndex({ patients }) {
  if (patients.length === 0) {
    return <div className="dc-card dc-patient-detail dc-empty-panel">بیماری ثبت نشده است.</div>;
  }
  return <Navigate to={`/patients/${patients[0].id}`} replace />;
}

function PatientDetailRoute({ onChanged }) {
  const { id } = useParams();
  return <PatientDetail patientId={id} onChanged={onChanged} />;
}
