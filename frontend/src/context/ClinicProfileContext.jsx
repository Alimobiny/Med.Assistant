import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { GENERAL_PROFILE, clinicProfileResource, profileFrom } from '../api/clinicProfileResource.js';

// «پروفایل مطب» (M17) — the clinic's specialty as app-wide state. Mounted
// once inside the authed app (App.jsx); every gated surface reads it through
// useClinicProfile(). See api/clinicProfileResource.js for the contract:
// GENERAL until the server answers, dental only when it says so.
//
// The raw context is exported for one purpose: a consumer rendered outside
// the provider (a modal in a test, a print view) gets GENERAL_PROFILE — never
// a crash, never a widened surface — and tests can pin either profile with
// <ClinicProfileContext.Provider value={…}>.
export const ClinicProfileContext = createContext(GENERAL_PROFILE);

export function ClinicProfileProvider({ children }) {
  const [state, setState] = useState({ data: undefined, error: null });

  // Own read instead of useResource: the admin's save must reach consumers
  // that are ALREADY mounted, and useResource only reads on mount.
  const read = useCallback(() => {
    let alive = true;
    clinicProfileResource
      .read()
      .then((data) => alive && setState({ data, error: null }))
      .catch((error) => alive && setState({ data: undefined, error }));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => read(), [read]);

  const refresh = useCallback(() => {
    clinicProfileResource.invalidate();
    read();
  }, [read]);

  const value = useMemo(() => {
    const profile = profileFrom(state.data, state.error);
    return profile.refresh === refresh ? profile : { ...profile, refresh };
  }, [state, refresh]);

  return <ClinicProfileContext.Provider value={value}>{children}</ClinicProfileContext.Provider>;
}

export function useClinicProfile() {
  return useContext(ClinicProfileContext);
}
