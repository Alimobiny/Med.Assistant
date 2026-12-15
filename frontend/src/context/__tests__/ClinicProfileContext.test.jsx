import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { ClinicProfileProvider, useClinicProfile } from '../ClinicProfileContext.jsx';
import { GENERAL_PROFILE, clinicProfileResource, profileFrom } from '../../api/clinicProfileResource.js';

// M17 «پروفایل مطب» — the app-wide clinic specialty. The contract under test
// is the one the gated surfaces rely on: GENERAL until the server answers,
// dental ONLY when the server says so, and never a crash outside the provider.

const { clinicProfileApi } = vi.hoisted(() => ({
  clinicProfileApi: { get: vi.fn(), save: vi.fn() },
}));

vi.mock('../../api/resources.js', () => ({ clinicProfileApi }));

// Renders what every gated screen sees — the hook's own answer, verbatim.
function Probe({ onRefresh }) {
  const p = useClinicProfile();
  return (
    <>
      <output data-testid="probe">
        {JSON.stringify({ specialty: p.specialty, isDental: p.isDental, loaded: p.loaded, hasError: !!p.error, label: p.label, options: p.options.length })}
      </output>
      <button onClick={() => onRefresh(p.refresh)}>refresh</button>
    </>
  );
}

const DENTAL = {
  specialty: 'dental',
  label: 'مطب دندان‌پزشکی',
  specialties: [
    { value: 'general', label: 'مطب عمومی' },
    { value: 'dental', label: 'مطب دندان‌پزشکی' },
  ],
};
const seen = (index = 0) => JSON.parse(screen.getAllByTestId('probe')[index].textContent);

beforeEach(() => {
  clinicProfileResource.invalidate();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ClinicProfileContext — the safe default', () => {
  it('a consumer rendered OUTSIDE the provider gets the GENERAL default, never a crash', () => {
    render(<Probe />);
    expect(seen()).toMatchObject({ specialty: 'general', isDental: false, loaded: false, hasError: false });
    expect(clinicProfileApi.get).not.toHaveBeenCalled();
  });

  it('GENERAL while the server has not answered yet', async () => {
    let answer;
    clinicProfileApi.get.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(
      <ClinicProfileProvider>
        <Probe />
      </ClinicProfileProvider>
    );
    expect(seen()).toMatchObject({ isDental: false, loaded: false });

    // Let the request settle: createResource keeps a pending request as its
    // single in-flight read, and leaving it hanging would starve every later
    // test of this file (invalidate() clears the cache, not the in-flight one).
    answer(DENTAL);
    await waitFor(() => expect(seen().loaded).toBe(true));
  });

  it('a failed read is GENERAL plus the error flag — not a widened or a crashed app', async () => {
    clinicProfileApi.get.mockRejectedValue(new Error('network down'));
    render(
      <ClinicProfileProvider>
        <Probe />
      </ClinicProfileProvider>
    );
    await waitFor(() => expect(seen().hasError).toBe(true));
    expect(seen()).toMatchObject({ specialty: 'general', isDental: false, loaded: false });
  });
});

describe('ClinicProfileContext — what the server says', () => {
  it('dental only when the server says dental, with its label and option list', async () => {
    clinicProfileApi.get.mockResolvedValue(DENTAL);
    render(
      <ClinicProfileProvider>
        <Probe />
      </ClinicProfileProvider>
    );
    await waitFor(() => expect(seen().loaded).toBe(true));
    expect(seen()).toMatchObject({ specialty: 'dental', isDental: true, label: 'مطب دندان‌پزشکی', options: 2 });
  });

  it('an unknown specialty from the server reads as GENERAL', async () => {
    clinicProfileApi.get.mockResolvedValue({ ...DENTAL, specialty: 'ortho' });
    render(
      <ClinicProfileProvider>
        <Probe />
      </ClinicProfileProvider>
    );
    await waitFor(() => expect(seen().loaded).toBe(true));
    expect(seen()).toMatchObject({ specialty: 'general', isDental: false });
  });

  it('refresh() re-reads for consumers that are already mounted (the admin\'s save)', async () => {
    clinicProfileApi.get.mockResolvedValue({ ...DENTAL, specialty: 'general', label: 'مطب عمومی' });
    render(
      <ClinicProfileProvider>
        <Probe onRefresh={(fn) => fn()} />
      </ClinicProfileProvider>
    );
    await waitFor(() => expect(seen().loaded).toBe(true));
    expect(seen().isDental).toBe(false);

    clinicProfileApi.get.mockResolvedValue(DENTAL);
    fireEvent.click(screen.getByText('refresh'));
    await waitFor(() => expect(seen().isDental).toBe(true));
    expect(clinicProfileApi.get).toHaveBeenCalledTimes(2);
  });

  it('one read per mount is shared through the resource cache (RULES.md #6)', async () => {
    clinicProfileApi.get.mockResolvedValue(DENTAL);
    render(
      <ClinicProfileProvider>
        <Probe />
        <Probe />
      </ClinicProfileProvider>
    );
    await waitFor(() => expect(seen(1).loaded).toBe(true));
    expect(seen(0).isDental).toBe(true);
    expect(seen(1).isDental).toBe(true);
    expect(clinicProfileApi.get).toHaveBeenCalledTimes(1);
  });
});

describe('profileFrom — the pure shaping', () => {
  it('carries the server\'s options and falls back to a known label', () => {
    const p = profileFrom(DENTAL);
    expect(p.options.map((o) => o.value)).toEqual(['general', 'dental']);
    expect(profileFrom({ specialty: 'dental' }).label).toBe('مطب دندان‌پزشکی');
    expect(profileFrom({ specialty: 'general' }).label).toBe('مطب عمومی');
    expect(profileFrom({ specialty: 'general' }).options).toEqual([]);
  });

  it('nothing usable in the payload is the untouched default', () => {
    for (const data of [undefined, null, {}, { specialty: 7 }, { specialty: '' }]) {
      expect(profileFrom(data)).toEqual({ ...GENERAL_PROFILE, error: null });
    }
    // An empty string is no answer: it must not read as a loaded general clinic.
    expect(profileFrom({ specialty: '' }).loaded).toBe(false);
    expect(profileFrom({ specialty: 'dental' }, new Error('x')).isDental).toBe(false);
  });
});
