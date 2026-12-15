import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, cleanup, act } from '@testing-library/react';
import GrantWarningsBanner from '../GrantWarningsBanner.jsx';
import { AuthProvider } from '../../../context/AuthContext.jsx';

// S09 (Wave A): the admin-only grant-warnings banner.
//   • admin + grantWarnings>0 → red alert listing each role→module:access with
//     its ledger label
//   • admin + valid zero → nothing rendered (normal state, no false alarm)
//   • failed/malformed probe → an explicit neutral "unknown" note — the UI
//     must NEVER turn missing data into a "secure" claim
//   • non-admin → no probe is even fired (the API's 403 is the backstop)

const { authApi, permissionsApi } = vi.hoisted(() => ({
  authApi: {
    me: vi.fn(),
    refresh: vi.fn().mockResolvedValue({}),
    logout: vi.fn().mockResolvedValue({ ok: true }),
  },
  permissionsApi: { grantWarnings: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ authApi, permissionsApi }));

const adminUser = { id: 1, name: 'مدیر', role: 'admin', permissions: {} };
const doctorUser = { id: 2, name: 'پزشک', role: 'doctor', permissions: {} };

function renderBanner(user) {
  authApi.me.mockResolvedValue({ user });
  return render(
    <AuthProvider>
      <GrantWarningsBanner />
    </AuthProvider>
  );
}

beforeEach(() => {
  authApi.me.mockReset();
  permissionsApi.grantWarnings.mockReset();
});

afterEach(cleanup);

describe('GrantWarningsBanner — admin observability (S09 Wave A)', () => {
  it('shows the alert with every grant and its ledger label when grantWarnings>0', async () => {
    permissionsApi.grantWarnings.mockResolvedValue({
      ok: true,
      grantWarnings: 2,
      warnings: [
        { role: 'reception', module: 'clinical_override', access: 'edit', ledgered: false },
        { role: 'assistant', module: 'clinical', access: 'full', ledgered: true },
      ],
    });
    renderBanner(adminUser);

    const alert = await waitFor(() => screen.getByRole('alert'));
    expect(alert.textContent).toContain('هشدار امنیتی');
    expect(alert.textContent).toContain('2');
    // Both grants listed with their labels.
    expect(alert.textContent).toContain('reception');
    expect(alert.textContent).toContain('clinical_override:edit');
    expect(alert.textContent).toContain('بدون سابقهٔ ثبت در دفتر مجوزها');
    expect(alert.textContent).toContain('assistant');
    expect(alert.textContent).toContain('clinical:full');
    expect(alert.textContent).toContain('ثبت‌شده در دفتر مجوزها');
    // Patient data must never appear on this surface (payload-hygiene mirror).
    expect(alert.textContent).not.toContain('nationalId');
    expect(alert.textContent).not.toContain('بیمار');
  });

  it('renders nothing on a valid zero — the normal state, no false alarm', async () => {
    permissionsApi.grantWarnings.mockResolvedValue({ ok: true, grantWarnings: 0, warnings: [] });
    renderBanner(adminUser);

    await act(async () => {});
    await waitFor(() => expect(permissionsApi.grantWarnings).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a failed probe shows the neutral unknown note and never claims security', async () => {
    permissionsApi.grantWarnings.mockRejectedValue(new Error('network down'));
    renderBanner(adminUser);

    const note = await waitFor(() => screen.getByRole('status'));
    expect(note.textContent).toContain('در دسترس نیست');
    expect(screen.queryByRole('alert')).toBeNull();
    // The honesty pin: no positive security wording anywhere.
    expect(document.body.textContent).not.toMatch(/امن است|سالم است|بدون هشدار است/);
  });

  it.each([
    ['ok flag false', { ok: false, grantWarnings: 0, warnings: [] }],
    ['non-numeric count', { ok: true, grantWarnings: '2', warnings: [{}, {}] }],
    ['warnings not an array', { ok: true, grantWarnings: 1, warnings: 'x' }],
    ['count disagrees with entries', { ok: true, grantWarnings: 1, warnings: [] }],
    ['missing fields entirely', {}],
  ])('malformed payload (%s) is unknown — not a secure claim', async (_name, payload) => {
    permissionsApi.grantWarnings.mockResolvedValue(payload);
    renderBanner(adminUser);

    const note = await waitFor(() => screen.getByRole('status'));
    expect(note.textContent).toContain('در دسترس نیست');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent).not.toMatch(/امن است|سالم است|بدون هشدار است/);
  });

  it('non-admin users never trigger the probe and see nothing', async () => {
    renderBanner(doctorUser);

    await act(async () => {});
    expect(permissionsApi.grantWarnings).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
