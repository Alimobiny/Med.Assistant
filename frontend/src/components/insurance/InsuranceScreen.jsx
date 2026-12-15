import { useEffect, useMemo, useState } from 'react';
import { insurersApi, insuranceClaimsApi } from '../../api/resources.js';
import { useResource } from '../../api/useResource.js';
import { patientResource } from '../../api/patientResource.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useClinicProfile } from '../../context/ClinicProfileContext.jsx';
import PageHeader from '../common/PageHeader.jsx';
import Icon from '../common/Icon.jsx';
import SearchInput from '../common/SearchInput.jsx';
import { fmtMoney, fmtMoneyUnit } from '../../utils/format.js';
import { INSURER_TYPES } from '../../utils/constants.js';
import InsurerFormModal from './InsurerFormModal.jsx';
import InsurerDetailModal from './InsurerDetailModal.jsx';
import ClaimFormModal from './ClaimFormModal.jsx';
import ClaimsTable from './ClaimsTable.jsx';
import './InsuranceScreen.css';

function InsurerCard({ ins, canEdit, canDelete, onOpen, onEdit, onToggle, onRemove }) {
  const typeCfg = INSURER_TYPES[ins.type] || { label: ins.type || '—', tone: 'muted' };
  return (
    <div className={`dc-card dc-insurer-card${ins.active ? '' : ' inactive'}`} onClick={onOpen} role="button">
      <div className="dc-insurer-top">
        <div className="dc-insurer-icon" style={{ background: `color-mix(in srgb, ${ins.color} 16%, transparent)`, color: ins.color }}>
          <Icon name={ins.icon} />
        </div>
        <span className={`dc-badge dc-badge--${typeCfg.tone}`}>{typeCfg.label}</span>
      </div>
      <strong>{ins.name}</strong>
      <span className="dc-insurer-coverage">پوشش {ins.coveragePercent}٪ · سقف {ins.annualCeiling > 0 ? `${fmtMoney(ins.annualCeiling)}` : 'ندارد'}</span>
      <span>{ins.patients.toLocaleString('en-US')} بیمار · {ins.pendingClaimsCount.toLocaleString('en-US')} مطالبه در جریان</span>
      <span>مطالبات معوق: {fmtMoneyUnit(ins.pending)}</span>

      {ins.annualCeiling > 0 && (
        <div className="dc-ceiling-bar" title={`${ins.ceilingUsedPercent}٪ از سقف کل امسال`}>
          <div className="dc-ceiling-fill" style={{ width: `${ins.ceilingUsedPercent}%` }} />
        </div>
      )}

      <div className="dc-insurer-actions" onClick={(e) => e.stopPropagation()}>
        {canEdit && (
          <button className="dc-btn-icon" onClick={onToggle} title={ins.active ? 'غیرفعال‌سازی' : 'فعال‌سازی'}>
            <Icon name={ins.active ? 'toggle_on' : 'toggle_off'} />
          </button>
        )}
        {canEdit && (
          <button className="dc-btn-icon" onClick={onEdit} title="ویرایش">
            <Icon name="edit" />
          </button>
        )}
        {canDelete && (
          <button className="dc-btn-icon" onClick={onRemove} title="حذف">
            <Icon name="delete" />
          </button>
        )}
      </div>
    </div>
  );
}

export default function InsuranceScreen() {
  const { showError } = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  // M17: a claim IS a claim for a treatment plan (the server requires one), so
  // it is a dental-clinic surface. In a general clinic the ledger of existing
  // claims stays reachable while it has rows; a clinic with no claims never
  // sees a section it cannot add to.
  const { isDental } = useClinicProfile();
  const canEdit = can('insurance', 'edit');
  const canDelete = can('insurance', 'full');
  const [insurers, setInsurers] = useState([]);
  const [claims, setClaims] = useState([]);
  // RULES.md #6: the patient roster feeding the claim-form picker comes from
  // the shared query cache (same resource as the finance/appointment pickers);
  // the screen's own insurers/claims stay screen-local reload() calls.
  const { data: patientsData, error: patientsError } = useResource(patientResource);
  const patients = patientsData || [];
  const [showForm, setShowForm] = useState(false);
  const [editingInsurer, setEditingInsurer] = useState(null);
  const [detailId, setDetailId] = useState(null);
  const [showClaimForm, setShowClaimForm] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');
  const [query, setQuery] = useState('');

  const reload = () => {
    insurersApi.list().then(setInsurers).catch(showError);
    insuranceClaimsApi.list(statusFilter ? { status: statusFilter } : undefined).then(setClaims).catch(showError);
  };

  useEffect(() => { reload(); }, [statusFilter]);
  useEffect(() => { if (patientsError) showError(patientsError); }, [patientsError]);

  const stats = useMemo(() => {
    const insuredPatients = insurers.reduce((s, i) => s + i.patients, 0);
    const yearCoverage = insurers.reduce((s, i) => s + i.yearCoverage, 0);
    const outstanding = insurers.reduce((s, i) => s + i.pending, 0);
    const activeCount = insurers.filter((i) => i.active).length;
    return { insuredPatients, yearCoverage, outstanding, activeCount };
  }, [insurers]);

  const basicInsurers = insurers.filter((i) => i.type === 'basic');
  const suppInsurers = insurers.filter((i) => i.type === 'supplementary');

  const remove = async (id) => {
    if (!(await confirm('این بیمه حذف شود؟ خدمات مرتبط با آن حذف نمی‌شوند.'))) return;
    try { await insurersApi.remove(id); reload(); } catch (err) { showError(err); }
  };
  const toggleActive = async (ins) => {
    try { await insurersApi.setActive(ins.id, !ins.active); reload(); } catch (err) { showError(err); }
  };
  const setClaimStatus = async (id, status) => {
    try { await insuranceClaimsApi.setStatus(id, status); reload(); } catch (err) { showError(err); }
  };
  const removeClaim = async (id) => {
    if (!(await confirm('این مطالبه حذف شود؟'))) return;
    try { await insuranceClaimsApi.remove(id); reload(); } catch (err) { showError(err); }
  };

  const q = query.trim();
  const filteredClaims = q ? claims.filter((c) => `${c.patientName} ${c.treatmentName} ${c.insurerName}`.includes(q)) : claims;
  const insurerNames = insurers.map((i) => i.name);
  const showClaims = isDental || claims.length > 0;

  const renderGroup = (title, list) =>
    list.length > 0 && (
      <>
        <h3 className="dc-insurer-group-title">{title}</h3>
        <div className="dc-grid dc-insurer-grid">
          {list.map((ins) => (
            <InsurerCard
              key={ins.id}
              ins={ins}
              canEdit={canEdit}
              canDelete={canDelete}
              onOpen={() => setDetailId(ins.id)}
              onEdit={() => setEditingInsurer(ins)}
              onToggle={() => toggleActive(ins)}
              onRemove={() => remove(ins.id)}
            />
          ))}
        </div>
      </>
    );

  return (
    <div>
      <PageHeader
        title="مدیریت بیمه"
        subtitle="بیمه‌گرها، سقف تعهد و مطالبات"
        actions={
          canEdit && (
            <button className="dc-btn dc-btn--primary" onClick={() => setShowForm(true)}>
              <Icon name="add" /> بیمه جدید
            </button>
          )
        }
      />

      <div className="dc-grid dc-stat-grid" style={{ marginBottom: 20 }}>
        <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
          <div className="dc-stat-label">بیمه‌های فعال</div>
          <div className="dc-stat-value">{stats.activeCount.toLocaleString('en-US')} <span style={{ fontSize: 13, color: 'var(--text-mute)' }}>از {insurers.length.toLocaleString('en-US')}</span></div>
        </div>
        <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
          <div className="dc-stat-label">بیماران بیمه‌شده</div>
          <div className="dc-stat-value" style={{ color: 'var(--purple)' }}>{stats.insuredPatients.toLocaleString('en-US')}</div>
        </div>
        <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
          <div className="dc-stat-label">تعهد بیمه امسال</div>
          <div className="dc-stat-value" style={{ color: 'var(--success)' }}>{fmtMoney(stats.yearCoverage)}</div>
        </div>
        <div className="dc-card dc-card--glass" style={{ padding: 16 }}>
          <div className="dc-stat-label">مطالبات معوق بیمه</div>
          <div className="dc-stat-value" style={{ color: 'var(--warn)' }}>{fmtMoney(stats.outstanding)}</div>
        </div>
      </div>

      {insurers.length === 0 ? (
        <div className="dc-card" style={{ padding: 26, textAlign: 'center', marginBottom: 22 }}>
          <p className="dc-empty" style={{ padding: 0, marginBottom: 12 }}>هنوز بیمه‌ای تعریف نشده است.</p>
          {canEdit && (
            <button className="dc-btn dc-btn--primary" onClick={() => setShowForm(true)}>
              <Icon name="add" /> افزودن از فهرست بیمه‌های رایج
            </button>
          )}
        </div>
      ) : (
        <div style={{ marginBottom: 22 }}>
          {renderGroup('بیمه‌های پایه', basicInsurers)}
          {renderGroup('بیمه‌های تکمیلی', suppInsurers)}
        </div>
      )}

      {showClaims && (
        <>
          <div className="dc-toolbar">
            <h3 style={{ margin: 0, fontSize: 15 }}>مطالبات بیمه</h3>
            {canEdit && isDental && (
              <button className="dc-btn dc-btn--primary" onClick={() => setShowClaimForm(true)}>
                <Icon name="add" /> ثبت مطالبه
              </button>
            )}
          </div>

          <div className="dc-filter-row">
            <SearchInput value={query} onChange={setQuery} placeholder="جستجوی بیمار، درمان یا بیمه…" />
            <select className="dc-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">همه وضعیت‌ها</option>
              <option value="pending">در انتظار ثبت</option>
              <option value="submitted">ارسال‌شده</option>
              <option value="approved">تأییدشده</option>
              <option value="rejected">ردشده</option>
              <option value="paid">پرداخت‌شده</option>
            </select>
          </div>

          <div className="dc-card" style={{ padding: 8 }}>
            <ClaimsTable claims={filteredClaims} canEdit={canEdit} canDelete={canDelete} onSetStatus={setClaimStatus} onRemove={removeClaim} />
          </div>
        </>
      )}

      {showForm && (
        <InsurerFormModal
          existingNames={insurerNames}
          onClose={() => setShowForm(false)}
          onSaved={() => { setShowForm(false); reload(); }}
        />
      )}

      {editingInsurer && (
        <InsurerFormModal
          insurer={editingInsurer}
          existingNames={insurerNames}
          onClose={() => setEditingInsurer(null)}
          onSaved={() => { setEditingInsurer(null); reload(); }}
        />
      )}

      {detailId && <InsurerDetailModal insurerId={detailId} onClose={() => setDetailId(null)} />}

      {showClaimForm && (
        <ClaimFormModal
          patients={patients}
          onClose={() => setShowClaimForm(false)}
          onSaved={() => { setShowClaimForm(false); reload(); }}
        />
      )}
    </div>
  );
}
