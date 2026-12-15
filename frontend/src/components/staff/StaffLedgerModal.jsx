import { useEffect, useState } from 'react';
import { staffApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useConfirm } from '../../context/ConfirmContext.jsx';
import Modal from '../common/Modal.jsx';
import Icon from '../common/Icon.jsx';
import DateField from '../common/DateField.jsx';
import { fmtMoney, parseMoney, parseCount, moneyUnit } from '../../utils/format.js';

// One place to settle a staff member's month: leave taken plus money in/out
// (damages, bonuses, advances). Each is a dated entry; a summary computes the
// net payable = salary + bonuses − deductions − advances.
const KINDS = {
  leave: { label: 'مرخصی', icon: 'event_busy', money: false, tone: 'info' },
  deduction: { label: 'کسر / خسارت', icon: 'remove_circle', money: true, tone: 'danger' },
  bonus: { label: 'پاداش', icon: 'add_circle', money: true, tone: 'success' },
  advance: { label: 'مساعده', icon: 'account_balance_wallet', money: true, tone: 'warn' },
};

export default function StaffLedgerModal({ staff, canEdit, canDelete, onClose, onChanged }) {
  const { showError, showToast } = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState(null);
  const [kind, setKind] = useState('leave');
  const [days, setDays] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const [failed, setFailed] = useState(false);
  const load = () =>
    staffApi
      .ledger(staff.id)
      .then(setData)
      .catch((err) => {
        showError(err);
        setFailed(true);
      });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [staff.id]);

  const isMoney = KINDS[kind].money;

  const add = async () => {
    if (isMoney ? !parseMoney(amount) : !parseCount(days)) {
      showError(isMoney ? 'مبلغ را وارد کنید.' : 'تعداد روز را وارد کنید.');
      return;
    }
    setBusy(true);
    try {
      await staffApi.addLedger(staff.id, {
        kind,
        amount: isMoney ? parseMoney(amount) : 0,
        days: isMoney ? 0 : parseCount(days),
        date: date || undefined,
        note: note.trim(),
      });
      setDays(''); setAmount(''); setNote(''); setDate('');
      showToast('ثبت شد');
      await load();
      onChanged?.();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id) => {
    if (!(await confirm('این رکورد حذف شود؟'))) return;
    try {
      await staffApi.removeLedger(id);
      await load();
      onChanged?.();
    } catch (err) {
      showError(err);
    }
  };

  const s = data?.summary;

  return (
    <Modal title={`حساب و مرخصی — ${staff.name}`} onClose={onClose} width={620}>
      {failed && !data ? (
        <p className="dc-empty">دریافت اطلاعات حساب ناموفق بود.</p>
      ) : !data ? (
        <p className="dc-empty">در حال بارگذاری…</p>
      ) : (
        <>
          <div className="dc-ledger-summary">
            <div className="dc-ledger-stat"><span>حقوق پایه</span><b>{fmtMoney(s.salary)}</b></div>
            <div className="dc-ledger-stat"><span>جمع مرخصی</span><b>{s.leaveDays.toLocaleString('en-US')} روز</b></div>
            <div className="dc-ledger-stat sev-danger"><span>کسر / خسارت</span><b>{fmtMoney(s.deduction)}</b></div>
            <div className="dc-ledger-stat sev-success"><span>پاداش</span><b>{fmtMoney(s.bonus)}</b></div>
            <div className="dc-ledger-stat sev-warn"><span>مساعده</span><b>{fmtMoney(s.advance)}</b></div>
            <div className="dc-ledger-stat dc-ledger-net"><span>خالص پرداختی ({moneyUnit()})</span><b>{fmtMoney(s.net)}</b></div>
          </div>

          {canEdit && (
            <div className="dc-ledger-form">
              <div className="dc-ledger-kinds">
                {Object.entries(KINDS).map(([key, cfg]) => (
                  <button
                    key={key}
                    type="button"
                    className={`dc-ledger-kind${kind === key ? ' active' : ''}`}
                    onClick={() => setKind(key)}
                  >
                    <Icon name={cfg.icon} /> {cfg.label}
                  </button>
                ))}
              </div>
              <div className="dc-ledger-inputs">
                {isMoney ? (
                  <input className="dc-input" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={`مبلغ (${moneyUnit()})`} inputMode="numeric" />
                ) : (
                  <input className="dc-input" value={days} onChange={(e) => setDays(e.target.value)} placeholder="تعداد روز" inputMode="numeric" />
                )}
                <DateField value={date} onChange={setDate} />
                <input className="dc-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="توضیح (اختیاری)" />
                <button className="dc-btn dc-btn--primary" onClick={add} disabled={busy}>
                  <Icon name="add" /> ثبت
                </button>
              </div>
            </div>
          )}

          <div className="dc-ledger-list">
            {data.records.length === 0 ? (
              <p className="dc-empty">هنوز رکوردی ثبت نشده است.</p>
            ) : (
              data.records.map((r) => {
                const cfg = KINDS[r.kind] || {};
                return (
                  <div key={r.id} className="dc-ledger-row">
                    <span className={`dc-badge dc-badge--${cfg.tone || 'muted'}`}>{cfg.label || r.kind}</span>
                    <span className="dc-ledger-row-main">
                      <b>{cfg.money ? fmtMoney(r.amount) : `${r.days.toLocaleString('en-US')} روز`}</b>
                      {r.note && <small>{r.note}</small>}
                    </span>
                    <span className="dc-ledger-row-date">{r.date || '—'}</span>
                    {canDelete && (
                      <button className="dc-btn-icon dc-btn-icon--sm" onClick={() => remove(r.id)} title="حذف">
                        <Icon name="delete" />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
