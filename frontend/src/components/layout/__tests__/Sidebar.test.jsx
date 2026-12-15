import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Sidebar from '../Sidebar.jsx';

// The grouped sidebar (M11/WS4 regroup): seven product domains in daily-use
// order, collapsible groups, planned items that never link, permission-aware
// items, compact single-item groups, and the visual separation of «مطب و مالی»
// from clinical work.

const { auth } = vi.hoisted(() => ({
  auth: { can: () => true, user: { role: 'admin', name: 'آزمون' } },
}));

vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: (m, l) => auth.can(m, l), user: auth.user }),
}));

const renderAt = (path) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Sidebar />
    </MemoryRouter>
  );

afterEach(() => {
  cleanup();
  auth.can = () => true;
  auth.user = { role: 'admin', name: 'آزمون' };
});

describe('Sidebar (grouped menu)', () => {
  it('renders the seven WS4 domains in daily-use order with the right items', () => {
    renderAt('/');
    // «تنظیمات» renders compactly (single item) so its group title never shows;
    // its direct link pins the tail of the order instead.
    const titles = ['میز کار', 'مراقبت بیمار', 'تشخیص و درمان', 'دستیار و دانش', 'مطب و مالی', 'مدیریت و گزارش'];
    const order = [
      ...titles.map((t) => screen.getByText(t).closest('.dc-nav-group')),
      screen.getByText('تنظیمات و پشتیبان‌گیری').closest('.dc-nav-group'),
    ];
    const sorted = [...order].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    expect(order).toEqual(sorted);

    // Patients & the patient portal sit inside مراقبت بیمار; money lives in مطب و مالی.
    fireEvent.click(screen.getByText('مراقبت بیمار'));
    fireEvent.click(screen.getByText('مطب و مالی'));
    const care = screen.getByText('مراقبت بیمار').closest('.dc-nav-group');
    expect(care.textContent).toContain('بیماران');
    expect(care.textContent).toContain('پرتال بیمار');
    expect(care.textContent).toContain('نوبت‌دهی');
    expect(care.textContent).toContain('بستری و تحویل شیفت');
    const admin = screen.getByText('مطب و مالی').closest('.dc-nav-group');
    expect(admin.textContent).toContain('مالی');
    expect(admin.textContent).not.toContain('بیماران');

    // The clinical tools moved into their own group, تشخیص و درمان.
    fireEvent.click(screen.getByText('تشخیص و درمان'));
    const clinical = screen.getByText('تشخیص و درمان').closest('.dc-nav-group');
    expect(clinical.textContent).toContain('میز کار بالینی');
    expect(clinical.textContent).toContain('ویزیت‌های بالینی');
    expect(clinical.textContent).toContain('پیگیری نتایج');
    expect(clinical.textContent).toContain('دارو و نسخه');

    // دستیار و دانش absorbed the old single-item knowledge group — and gained
    // the M15 drug reference (دارونامه).
    fireEvent.click(screen.getByText('دستیار و دانش'));
    const knowledge = screen.getByText('دستیار و دانش').closest('.dc-nav-group');
    expect(knowledge.textContent).toContain('کتابخانهٔ دانش');
    expect(knowledge.textContent).toContain('دارونامه');
    expect(knowledge.textContent).toContain('کارهای شخصی');
  });

  it('links «پرتال بیمار» (the M11 staff inbox) inside مراقبت بیمار', () => {
    renderAt('/');
    fireEvent.click(screen.getByText('مراقبت بیمار'));
    const portal = screen.getByText('پرتال بیمار').closest('a');
    expect(portal).toBeTruthy();
    expect(portal.getAttribute('href')).toBe('/patient-portal');
  });

  it('M5 flip: «بستری و تحویل شیفت» SHIPPED — a real link; no planned chip remains', () => {
    renderAt('/');
    fireEvent.click(screen.getByText('مراقبت بیمار'));
    fireEvent.click(screen.getByText('تشخیص و درمان'));
    // M4 flip (2026-11-05) shipped «دارو و نسخه» and left exactly ONE planned
    // pin. M5 flip (2026-11-08): «بستری و تحویل شیفت» — the last planned item —
    // SHIPPED too. It must render as a REAL link to /inpatient, and with the
    // planned list now empty everywhere, no «به‌زودی» chip may render at all
    // (the planned-rendering machinery itself stays for the next planned item).
    const ip = screen.getByText('بستری و تحویل شیفت').closest('a');
    expect(ip).toBeTruthy();
    expect(ip.getAttribute('href')).toBe('/inpatient');
    expect(screen.queryByText('به‌زودی')).toBeNull();
    // The earlier flip's regression pin stays: دارو و نسخه remains a real link
    // (now inside تشخیص و درمان after the WS4 regroup).
    const rx = screen.getByText('دارو و نسخه').closest('a');
    expect(rx).toBeTruthy();
    expect(rx.getAttribute('href')).toBe('/prescriptions');
  });

  it('«فشرده‌سازی تک‌آیتمی‌ها»: a single-visible-item group renders as a direct link (no header/chevron)', () => {
    renderAt('/');
    // تنظیمات is the structural single-item group after the WS4 regroup.
    const group = screen.getByText('تنظیمات و پشتیبان‌گیری').closest('.dc-nav-group');
    expect(group.className).toContain('dc-nav-group--single');
    expect(group.querySelector('.dc-nav-group-head')).toBeNull(); // no collapsible header
    const link = screen.getByText('تنظیمات و پشتیبان‌گیری').closest('a');
    expect(link).toBeTruthy();
    expect(link.getAttribute('href')).toBe('/settings');

    // Dynamic case: shrink مطب و مالی (4 items) down to ONE visible item —
    // it must switch to the compact rendering too.
    auth.can = (m) => m !== 'finance' && m !== 'insurance' && m !== 'inventory';
    cleanup();
    renderAt('/');
    const shrunk = screen.getByText('خدمات و تعرفه').closest('.dc-nav-group');
    expect(shrunk.className).toContain('dc-nav-group--single');
    expect(shrunk.querySelector('.dc-nav-group-head')).toBeNull();
  });

  it('collapses and expands groups on header click', () => {
    renderAt('/');
    // We are on /, so میز کار is open and مراقبت بیمار opens only via the
    // header (initial state: only the active group opens).
    const head = screen.getByText('مراقبت بیمار');
    fireEvent.click(head);
    expect(screen.getByText('بیماران')).toBeTruthy(); // now open
    fireEvent.click(head);
    expect(screen.queryByText('بیماران')).toBeNull(); // now closed
  });

  it('keeps the active route’s group open automatically', () => {
    renderAt('/patients');
    expect(screen.getByText('بیماران')).toBeTruthy(); // مراقبت بیمار auto-open
  });

  it('hides items the user cannot view (module gating)', () => {
    auth.can = (m) => m !== 'finance' && m !== 'inventory';
    renderAt('/');
    fireEvent.click(screen.getByText('مطب و مالی'));
    expect(screen.queryByText('مالی')).toBeNull();
    expect(screen.getByText('بیمه')).toBeTruthy();
  });

  it('separates مطب و مالی visually and keeps درباره admin-only at the foot', () => {
    auth.user = { role: 'doctor', name: 'آزمون' };
    renderAt('/');
    expect(screen.getByText('مطب و مالی').closest('.dc-nav-group').className).toContain('dc-nav-group--separated');
    expect(screen.queryByText('درباره')).toBeNull(); // doctor: no about link
  });
});
