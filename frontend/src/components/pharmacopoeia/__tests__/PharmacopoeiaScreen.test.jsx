import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PharmacopoeiaScreen from '../PharmacopoeiaScreen.jsx';
import { prescriptionsApi } from '../../../api/resources.js';
import { drugResource } from '../../../api/drugResource.js';

// دارونامه (M15) — the reference screen over the SAME catalog resource the
// prescription form uses (drugResource → useResource run for real against the
// mocked prescriptionsApi below; the shared cache is invalidated per test,
// exactly like PrescriptionsScreen.test.jsx).

vi.mock('../../../api/resources.js', () => ({
  prescriptionsApi: {
    drugs: vi.fn(),
    drugDetail: vi.fn(),
  },
}));

vi.mock('../../../context/ToastContext.jsx', () => ({
  useToast: () => ({ showToast: vi.fn(), showError: vi.fn() }),
}));

const DRUGS = {
  drugs: [
    {
      key: 'metformin',
      names: ['متفورمین', 'metformin'],
      class: 'biguanide',
      classLabel: 'بی‌گوانید',
      commonDose: '۵۰۰ میلی‌گرم، دو بار در روز',
      indication: 'دیابت نوع ۲',
      classEffects: { common: 'اسهال', serious: 'اسیدوز لاکتیک' },
      interactionCount: { contraindicated: 0, major: 0, moderate: 2, minor: 0, total: 2 },
    },
    {
      key: 'warfarin',
      names: ['وارفارین', 'warfarin'],
      class: 'anticoagulant-vka',
      classLabel: 'ضد انعقاد وارفارینی',
      commonDose: 'طبق INR',
      indication: 'پیشگیری از ترومبوز',
      classEffects: null,
      interactionCount: { contraindicated: 3, major: 9, moderate: 4, minor: 0, total: 16 },
    },
  ],
};

const METFORMIN_DETAIL = {
  key: 'metformin',
  names: ['متفورمین', 'metformin'],
  class: 'biguanide',
  classLabel: 'بی‌گوانید',
  commonDose: '۵۰۰ میلی‌گرم، دو بار در روز',
  indication: 'دیابت نوع ۲',
  classEffects: { common: 'اسهال', serious: 'اسیدوز لاکتیک', sourceNote: 'FDA labeling (public domain) — بازنویسی' },
  // Backend contract: GET /drugs/:key returns the rules ALREADY severity-sorted
  // (contraindicated → major → moderate → minor — pinned in test/drugs-reference
  // .test.js). The screen renders them in the given order; the mock mirrors
  // the sorted shape so this test also pins the pass-through.
  interactions: [
    { other: { type: 'drug', key: 'rifampin', label: 'ریفامپین' }, severity: 'major', mechanism: 'القای آنزیمی', advice: 'پایش گلیسمی', evidence: 'برچسب FDA — openFDA' },
    { other: { type: 'class', key: 'corticosteroid', label: 'کورتیکواستروئید' }, severity: 'moderate', mechanism: 'کاهش اثر کاهندهٔ قند', advice: 'پایش قند', evidence: 'اجماع دارومعشیت استاندارد' },
  ],
  allergyRules: [],
  conditionRules: [{ drugClass: 'بی‌گوانید', severity: 'شدید', advice: 'در نارسایی کلیهٔ شدید ممنوع' }],
  links: [{ label: 'NICE', url: 'https://www.nice.org.uk/search?q=metformin' }, { label: 'StatPearls', url: 'https://www.ncbi.nlm.nih.gov/books/?report=reader&term=metformin' }],
};

function renderScreen() {
  return render(
    <MemoryRouter>
      <PharmacopoeiaScreen />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  prescriptionsApi.drugs.mockResolvedValue(DRUGS);
  drugResource.invalidate(); // the shared 5-minute cache must not leak between tests
});

afterEach(() => {
  cleanup();
});

describe('PharmacopoeiaScreen — دارونامه', () => {
  it('renders the catalog cards with class badges and the doctrine note', async () => {
    renderScreen();
    expect(await screen.findByText('متفورمین')).toBeTruthy();
    expect(screen.getByText('وارفارین')).toBeTruthy();
    expect(screen.getByText(/مرجع آموزشی است/)).toBeTruthy();
    expect(screen.getByText('X: 3')).toBeTruthy(); // warfarin's contraindicated badge
    expect(screen.getByText('مجموع تداخل: 16')).toBeTruthy();
    expect(screen.getByText('عوارض کلاس')).toBeTruthy(); // metformin has classEffects
  });

  it('searches across Persian names and classes', async () => {
    renderScreen();
    await screen.findByText('متفورمین');
    fireEvent.change(screen.getByPlaceholderText(/جستجوی نام دارو/), { target: { value: 'وارفارین' } });
    expect(screen.getByText('وارفارین')).toBeTruthy();
    expect(screen.queryByText('متفورمین')).toBeNull();
  });

  it('filters by the class chips', async () => {
    renderScreen();
    await screen.findByText('متفورمین');
    fireEvent.click(screen.getByText(/بی‌گوانید \(1\)/));
    expect(screen.getByText('متفورمین')).toBeTruthy();
    expect(screen.queryByText('وارفارین')).toBeNull();
  });

  it('opens a drug detail: dose, class effects with source note, ordered interactions, links', async () => {
    prescriptionsApi.drugDetail.mockResolvedValue(METFORMIN_DETAIL);
    renderScreen();
    fireEvent.click(await screen.findByText('متفورمین'));
    expect(await screen.findByText('دوز استاندارد بزرگسال')).toBeTruthy();
    expect(screen.getByText('۵۰۰ میلی‌گرم، دو بار در روز')).toBeTruthy();
    expect(screen.getByText(/اسیدوز لاکتیک/)).toBeTruthy();
    expect(screen.getByText(/FDA labeling/)).toBeTruthy();
    // severity-ordered list rendered pass-through (the backend's sorted
    // order — major before moderate here), each rule with its evidence
    const inters = screen.getByText('تداخل‌ها (2)').closest('.dc-pharm-section');
    expect(inters.textContent).toContain('کورتیکواستروئید');
    expect(inters.textContent).toContain('ریفامپین');
    expect(inters.textContent.indexOf('ریفامپین')).toBeLessThan(inters.textContent.indexOf('کورتیکواستروئید'));
    expect(inters.textContent).toContain('برچسب FDA — openFDA');
    expect(screen.getByText('شرط بیماری: شدید')).toBeTruthy();
    const nice = screen.getByText('NICE').closest('a');
    expect(nice.getAttribute('href')).toBe(METFORMIN_DETAIL.links[0].url);
    // back to the list
    fireEvent.click(screen.getByText('بازگشت به فهرست'));
    expect(await screen.findByText('وارفارین')).toBeTruthy();
    expect(prescriptionsApi.drugDetail).toHaveBeenCalledWith('metformin');
  });

  it('shows honest empty/error states', async () => {
    prescriptionsApi.drugs.mockRejectedValue({ message: 'ارتباط برقرار نشد' });
    renderScreen();
    expect(await screen.findByText(/ارتباط برقرار نشد/)).toBeTruthy();
    expect(screen.queryByText('متفورمین')).toBeNull();
  });
});
