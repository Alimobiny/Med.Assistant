// Test-only helpers for the clinic profile (M17). Never imported by app code.
//
// The gated surfaces read useClinicProfile(); a component rendered WITHOUT the
// provider gets the GENERAL default — which is exactly what production shows
// a general clinic. To pin the other profile, a test wraps its render in the
// raw provider with DENTAL_PROFILE: no request is made, nothing is mocked,
// the component simply sees what a dental clinic's server would have said.
import { ClinicProfileContext } from '../context/ClinicProfileContext.jsx';

const OPTION_GENERAL = Object.freeze({ value: 'general', label: 'مطب عمومی' });
const OPTION_DENTAL = Object.freeze({ value: 'dental', label: 'مطب دندان‌پزشکی' });

export const GENERAL_PROFILE = Object.freeze({
  specialty: 'general',
  isDental: false,
  loaded: true,
  error: null,
  label: 'مطب عمومی',
  options: [OPTION_GENERAL, OPTION_DENTAL],
  refresh: () => {},
});

export const DENTAL_PROFILE = Object.freeze({
  specialty: 'dental',
  isDental: true,
  loaded: true,
  error: null,
  label: 'مطب دندان‌پزشکی',
  options: [OPTION_GENERAL, OPTION_DENTAL],
  refresh: () => {},
});

export function withProfile(profile, ui) {
  return <ClinicProfileContext.Provider value={profile}>{ui}</ClinicProfileContext.Provider>;
}
