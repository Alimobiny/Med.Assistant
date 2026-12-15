import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RoadmapScreen from '../RoadmapScreen.jsx';
import { DENTAL_PROFILE, withProfile } from '../../../test/clinicProfileTesting.jsx';
import { productMapCounts, visibleProductGroups } from '../../../utils/productMap.js';

// The map must stay honest: every module of the static registry renders with
// its status badge, links appear only where the current user could really
// open the target, and nothing claims a page for planned work.

// vi.mock is hoisted above imports, so the factory must read the swappable
// implementation through a hoisted ref — each test sets its own policy.
const { auth } = vi.hoisted(() => ({
  auth: { can: () => true, isAdmin: true },
}));

vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({
    can: (m, l) => auth.can(m, l),
    user: auth.isAdmin ? { role: 'admin', name: 'آزمون' } : { role: 'doctor', name: 'آزمون' },
  }),
}));

afterEach(cleanup);

// M17: no provider → the GENERAL default (what production shows a general
// clinic); the dental tests pin the dental profile through the raw provider.
const renderScreen = (profile = null) =>
  render(
    <MemoryRouter>
      {profile ? withProfile(profile, <RoadmapScreen />) : <RoadmapScreen />}
    </MemoryRouter>
  );

describe('RoadmapScreen', () => {
  it('renders every group title and every module card from the registry', () => {
    renderScreen();
    for (const group of visibleProductGroups()) {
      expect(screen.getByText(group.title)).toBeTruthy();
      for (const mod of group.modules) {
        expect(screen.getByText(mod.title)).toBeTruthy();
      }
    }
  });

  // The M11/WS4 information architecture: the same seven NAV_GROUPS titles, in
  // the same working-day order, plus the planned section at the end. Pinning
  // the exact list keeps the map in lockstep with utils/constants.js.
  it('pins the M11 group titles and their order (NAV_GROUPS naming)', () => {
    renderScreen();
    const titles = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual([
      'میز کار',
      'مراقبت بیمار',
      'تشخیص و درمان',
      'دستیار و دانش',
      'مطب و مالی',
      'مدیریت و گزارش',
      'تنظیمات',
      // M16: the «برنامه‌ریزی‌شده» group is GONE — everything declared has
      // shipped (framework-complete round); the honest map has no planned row.
    ]);
  });

  // «پرتال بیمار» shipped in M11 and came through the live QA round — its
  // card must claim موجود and link the real staff-inbox route.
  it('links the M11 patient-portal card to its real route with ready status', () => {
    renderScreen();
    const portalCard = screen.getByText('پرتال بیمار').closest('article');
    const link = portalCard.querySelector('a');
    expect(link).toBeTruthy();
    expect(link.getAttribute('href')).toBe('/patient-portal');
    expect(portalCard.textContent).toContain('موجود');
  });

  it('labels each module with its real status and states matching counts', () => {
    const { container } = renderScreen();
    const counts = productMapCounts();
    // The summary strip states the counts explicitly — they must match the
    // data. The number sits inside <strong>, so read the chip's full text.
    const chipText = (cls) => container.querySelector(cls)?.textContent ?? '';
    expect(chipText('.dc-pm-count--ready')).toBe(`${counts.ready} موجود و قابل استفاده`);
    expect(chipText('.dc-pm-count--staged')).toBe(`${counts.staged} کد کامل در Stage — منتظر گیت`);
    // M16: the historical October commit gate is long behind us — knowledge
    // and lab-trends read ready on the card (the counts above still mirror
    // the data), and the map carries ZERO planned modules.
    expect(counts.planned).toBe(0);
    const knowledgeCard = screen.getByText('کتابخانهٔ دانش و فلوچارت').closest('article');
    expect(knowledgeCard.textContent).toContain('موجود');
  });

  it('links permitted modules to their real routes and gates the restricted ones', () => {
    auth.can = (m) => m !== 'patients';
    renderScreen();
    // Permitted: finance has view access → its card offers a real link.
    const financeCard = screen.getByText('مالی و تراکنش‌ها').closest('article');
    expect(financeCard.querySelector('a')).toBeTruthy();
    // Restricted: patients (and the surfaces gated on the same module — the
    // chart entry and the M11 patient-portal inbox) must NOT offer a link —
    // only the muted access note.
    const patientsCard = screen.getByText('بیماران و پرونده‌ها').closest('article');
    expect(patientsCard.querySelector('a')).toBeNull();
    expect(patientsCard.textContent).toContain('برای باز کردن، دسترسی لازم است.');
    const portalCard = screen.getByText('پرتال بیمار').closest('article');
    expect(portalCard.querySelector('a')).toBeNull();
    expect(portalCard.textContent).toContain('برای باز کردن، دسترسی لازم است.');
    auth.can = () => true;
  });

  it('M16 framework-complete: the former planned modules ship as ready cards', () => {
    renderScreen();
    // ارجاع بیرونی (E10.2) — a care-group card now, not a planned stub.
    const referralsCard = screen.getByText('ارجاع و پیگیری بیرونی').closest('article');
    expect(referralsCard.textContent).toContain('موجود');
    // فاکتور رسمی (E10.4) — in مطب و مالی.
    const invoiceCard = screen.getByText('سند فاکتور رسمی').closest('article');
    expect(invoiceCard.textContent).toContain('موجود');
    // آموزش بیمار (D6) — in دستیار و دانش.
    const eduCard = screen.getByText('آموزش بیمار (اشتراک دانش)').closest('article');
    expect(eduCard.textContent).toContain('موجود');
    // And nothing anywhere claims «هنوز صفحه‌ای ندارد» anymore.
    expect(screen.queryByText(/هنوز صفحه‌ای ندارد/)).toBeNull();
  });

  // M17 — the dental chart is a specialty module: listed, linked and counted
  // only in a dental clinic. Hidden is said out loud, never silently dropped.
  it('in a DENTAL clinic the dental chart card is listed and ready', () => {
    renderScreen(DENTAL_PROFILE);
    const dentalCard = screen.getByText('نمودار و طرح درمان دندان').closest('article');
    expect(dentalCard.textContent).toContain('موجود');
    expect(dentalCard.querySelector('a').getAttribute('href')).toBe('/patients');
    // No «hidden modules» note in a dental clinic (the card's own note also
    // says «پنهان» — hence the exact sentence, not the bare verb).
    expect(screen.queryByText(/ماژولِ تخصصی دندان‌پزشکی در پروفایل «مطب عمومی» پنهان است/)).toBeNull();
  });

  it('in a GENERAL clinic (the default) the dental card is gone, the counts agree, and the page says so', () => {
    const { container } = renderScreen();
    expect(screen.queryByText('نمودار و طرح درمان دندان')).toBeNull();

    const counts = productMapCounts();
    const full = productMapCounts({ isDental: true });
    expect(full.ready - counts.ready).toBe(1, 'exactly one specialty module is not counted');
    expect(container.querySelector('.dc-pm-count--ready').textContent).toBe(`${counts.ready} موجود و قابل استفاده`);

    const note = screen.getByText(/ماژولِ تخصصی دندان‌پزشکی در پروفایل «مطب عمومی» پنهان است/);
    expect(note.textContent).toContain('پروفایل مطب');
  });

  it('in a general clinic the structured medical history stays linked', () => {
    renderScreen();
    const historyCard = screen.getByText('شرح حال پزشکی ساختاریافته').closest('article');
    expect(historyCard.querySelector('a')).toBeTruthy();
    expect(historyCard.textContent).toContain('موجود');
  });

  it('links the clinical-encounters module to its real route (E10.1 slice)', () => {
    renderScreen();
    const encountersCard = screen.getByText('ویزیت‌های بالینی (Encounters)').closest('article');
    const link = encountersCard.querySelector('a');
    expect(link).toBeTruthy();
    expect(link.getAttribute('href')).toBe('/encounters');
    expect(encountersCard.textContent).toContain('موجود');
  });

  it('states the no-patient-data guarantee explicitly', () => {
    renderScreen();
    expect(screen.getByText(/هیچ دادهٔ بیمار یا اطلاعات عملیاتی نمایش نمی‌دهد/)).toBeTruthy();
  });
});
