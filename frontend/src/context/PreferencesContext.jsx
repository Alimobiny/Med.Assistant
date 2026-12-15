import { createContext, useCallback, useContext, useState } from 'react';
import { getCurrency, setCurrencyPref } from '../utils/format.js';
import { getDateSystem, setDateSystemPref } from '../utils/jalaliClient.js';

const PreferencesContext = createContext(null);

// --- «مشخصات مطب» (clinic identity for the printed letterhead) ---
// Name / phone / address of the clinic, printed on the letterhead of every
// sheet (نسخه، ارجاع، گواهی، خلاصهٔ پرونده، جواب آزمایش، رسید). A LOCAL
// preference exactly like the currency/calendar: persisted in this browser's
// localStorage, empty by default (the letterhead then prints its «[نام مطب]»
// placeholder). The module-level copy mirrors format.js/jalaliClient.js so a
// reader outside the provider (useClinicInfo below) still sees the saved value.
const CLINIC_KEY = 'dentclinic_clinic_info';
export const CLINIC_INFO_FIELDS = ['clinicName', 'clinicPhone', 'clinicAddress'];
const EMPTY_CLINIC_INFO = Object.freeze({ clinicName: '', clinicPhone: '', clinicAddress: '' });

function normalizeClinicInfo(raw) {
  const out = { ...EMPTY_CLINIC_INFO };
  if (raw && typeof raw === 'object') {
    for (const key of CLINIC_INFO_FIELDS) {
      if (typeof raw[key] === 'string') out[key] = raw[key].trim();
    }
  }
  return Object.freeze(out);
}

let _clinicInfo = EMPTY_CLINIC_INFO;
try {
  const saved = localStorage.getItem(CLINIC_KEY);
  if (saved) _clinicInfo = normalizeClinicInfo(JSON.parse(saved));
} catch { /* no storage / unreadable JSON → empty defaults */ }

export function getClinicInfo() { return _clinicInfo; }
// Partial updates merge into the saved info; every value is trimmed text.
export function setClinicInfoPref(info) {
  _clinicInfo = normalizeClinicInfo({ ..._clinicInfo, ...info });
  try { localStorage.setItem(CLINIC_KEY, JSON.stringify(_clinicInfo)); } catch { /* ignore */ }
}

// Holds display preferences (currency unit + calendar system) and the clinic
// identity. The actual formatting reads module-level state in format.js /
// jalaliClient.js (so plain helper calls stay in sync); this context is for
// the settings UI + reactivity.
export function PreferencesProvider({ children }) {
  const [currency, setCurrencyState] = useState(getCurrency());
  const [dateSystem, setDateSystemState] = useState(getDateSystem());
  const [clinicInfo, setClinicInfoState] = useState(getClinicInfo());

  const setCurrency = useCallback((c) => {
    setCurrencyPref(c);
    setCurrencyState(getCurrency());
  }, []);

  const setDateSystem = useCallback((s) => {
    setDateSystemPref(s);
    setDateSystemState(getDateSystem());
  }, []);

  const setClinicInfo = useCallback((info) => {
    setClinicInfoPref(info);
    setClinicInfoState(getClinicInfo());
  }, []);

  return (
    <PreferencesContext.Provider
      value={{ currency, dateSystem, setCurrency, setDateSystem, clinicInfo, setClinicInfo }}
    >
      {children}
    </PreferencesContext.Provider>
  );
}

export function usePreferences() {
  const ctx = useContext(PreferencesContext);
  if (!ctx) throw new Error('usePreferences must be used within PreferencesProvider');
  return ctx;
}

// The clinic identity for print sheets: { clinicName, clinicPhone,
// clinicAddress }. Deliberately tolerant — outside a PreferencesProvider (an
// isolated sheet, a screen test) it falls back to the saved module value
// instead of throwing, so a letterhead never takes its screen down with it.
export function useClinicInfo() {
  const ctx = useContext(PreferencesContext);
  return ctx ? ctx.clinicInfo : getClinicInfo();
}
