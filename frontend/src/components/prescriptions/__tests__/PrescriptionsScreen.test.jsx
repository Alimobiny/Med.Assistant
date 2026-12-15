import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PrescriptionsScreen from '../PrescriptionsScreen.jsx';
import { patientResource } from '../../../api/patientResource.js';
import { drugResource } from '../../../api/drugResource.js';
import { setDateSystemPref } from '../../../utils/jalaliClient.js';

// «دارو و نسخه» — the patient picker roster comes from the shared query cache
// (patientResource, RULES.md #6) while the prescriptions themselves stay the
// screen's own reload() data. The resource module runs REAL
// (createResource/useResource) against the mocked patientsApi below, so cache
// reads are observable through patientsApi.list call counts — exactly the
// InsuranceScreen test idiom. Doctrine pin: the save button is NEVER disabled
// by a warning, however severe (test c). The drug catalog behind the name
// suggestions runs through the same real resource against prescriptionsApi.drugs.

const { prescriptionsApi, patientsApi, toast } = vi.hoisted(() => ({
  prescriptionsApi: { list: vi.fn(), check: vi.fn(), create: vi.fn(), setStatus: vi.fn(), drugs: vi.fn() },
  patientsApi: { list: vi.fn() },
  toast: { showError: vi.fn(), showToast: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ prescriptionsApi, patientsApi }));

vi.mock('../../../context/ToastContext.jsx', () => ({ useToast: () => toast }));

vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { role: 'doctor', name: 'آزمون' } }),
}));

const PATIENTS = [{ id: 7, name: 'بیمار آزمایشی', code: '1207' }];

const LIST = {
  prescriptions: [
    {
      id: 11,
      patientId: 7,
      encounterId: null,
      drugName: 'آموکسی‌سیلین',
      dose: '500 میلی‌گرم',
      frequency: 'هر 8 ساعت',
      durationDays: 5,
      note: '',
      status: 'active',
      prescribedByName: 'دکتر نیکو',
      // The real serializer's shape (backend queries.js): raw ISO + Jalali string.
      startedAt: '2026-10-15',
      startedAtDisplay: '1405/07/23',
      updatedAt: { date: '1405/07/23', time: '10:30', at: 1 },
    },
    {
      id: 12,
      patientId: 7,
      encounterId: null,
      drugName: 'لیدوکائین ژل',
      dose: '2٪',
      frequency: 'موضعی',
      durationDays: null,
      note: '',
      status: 'completed',
      prescribedByName: 'دکتر کاویانی',
      startedAt: '2026-08-23',
      startedAtDisplay: '1405/06/01',
      updatedAt: { date: '1405/06/10', at: 1 },
    },
  ],
  activeWarnings: [
    { severity: 'moderate', kind: 'drug-drug', title: 'هشدار جاری آزمایشی', detail: 'جزئیات', advice: 'پایش' },
    // M7.1 regression pin: the X tier MUST render as «ممنوع (رده X)» with its
    // own card class — never fall through to the minor «خفیف» fallback again
    // (the owner-reported bug).
    { severity: 'contraindicated', kind: 'drug-drug', title: 'سیلدنافیل و ایسوربید', detail: 'خطر افت شدید فشار', advice: 'اجتناب از این ترکیب' },
  ],
  allergies: ['پنی‌سیلین'],
  conditions: ['آسم'],
};

const MAJOR_ALLERGY_WARNING = {
  severity: 'major',
  kind: 'drug-allergy',
  title: 'حساسیت به این دارو ثبت شده است',
  detail: 'در پروندهٔ بیمار حساسیت به این خانوادهٔ دارویی ثبت شده است.',
  advice: 'دارو را با جایگزین امن عوض کنید',
};

const MAJOR_CHECK = {
  resolved: { candidate: null },
  warnings: [MAJOR_ALLERGY_WARNING],
  context: { activeCount: 1, allergyCount: 1 },
  known: true,
};

// The GET /api/prescriptions/drugs contract: { drugs: [{ key, names, class,
// classLabel, commonDose, indication, classEffects }] }. Aliases mirror the
// real dataset, where distinct products share one key (co-amoxiclav and
// Augmentin under amoxicillin). commonDose is the standard adult dose the pick
// prefill uses; pentaerythritol deliberately has none, so click tests can
// exercise both sides. indication is the short Persian «کاربرد» phrase
// (pentaerythritol honestly omits it). classEffects ({common, serious}|null)
// rides along for the 40 covered classes — the mock covers nsaid/penicillin
// and honestly omits nitrate.
const DRUGS = {
  drugs: [
    {
      key: 'isosorbide',
      names: ['ایسوربید', 'ایزوسورباید دی‌نیترات', 'ایزوسورباید مونونیترات', 'isosorbide dinitrate'],
      class: 'nitrate',
      classLabel: 'نیترات',
      commonDose: '۵ تا ۱۰ میلی‌گرم خوراکی، سه بار در روز',
      indication: 'پیشگیری آنژین صدری؛ نارسایی قلبی',
    },
    {
      key: 'pentaerythritol',
      names: ['پنتااریتریتول تترانیترات', 'pentaerythritol tetranitrate'],
      class: 'nitrate',
      classLabel: 'نیترات',
    },
    {
      key: 'amoxicillin',
      names: ['آموکسی‌سیلین', 'آموکسی سیلین', 'کوآموکسی کلاو', 'amoxicillin', 'augmentin'],
      class: 'penicillin',
      classLabel: 'پنی‌سیلینی',
      commonDose: '۵۰۰ میلی‌گرم خوراکی، هر ۸ ساعت',
      indication: 'عفونت‌های باکتریایی تنفسی/دندانی/ادراری',
      classEffects: {
        common: 'اسهال، تهوع، استفراغ، بثورات پوستی',
        serious: 'واکنش آنافیلاکتیک؛ تورم صورت یا تنگی نفس اورژانس است.',
      },
    },
    {
      key: 'ibuprofen',
      names: ['ایبوپروفن', 'ibuprofen', 'بروفن'],
      class: 'nsaid',
      classLabel: 'ضدالتهاب',
      commonDose: '۴۰۰ میلی‌گرم خوراکی، هر ۶ تا ۸ ساعت همراه غذا',
      indication: 'درد و تب؛ التهاب مفصلی',
      classEffects: {
        common: 'سوءهاضمه و سوزش سر دل، درد فوق‌المعده، تهوع',
        serious: 'خونریزی و زخم گوارشی؛ مدفوع سیاه نیازمند مراجعهٔ فوری است.',
      },
    },
  ],
};

const renderScreen = () =>
  render(
    <MemoryRouter>
      <PrescriptionsScreen />
    </MemoryRouter>
  );

const pickPatient = async () => {
  fireEvent.change(await screen.findByLabelText('انتخاب بیمار'), { target: { value: '7' } });
};

const fillDrug = (name) => {
  const input = screen.getByLabelText('نام دارو');
  fireEvent.change(input, { target: { value: name } });
  return input;
};

// The catalog read resolves after the first edit, so wait for the list itself.
const suggestionRows = async () =>
  within(await screen.findByTestId('dc-rx-suggest')).getAllByRole('button');

const rowName = (row) => row.querySelector('strong').textContent;

beforeEach(() => {
  // Drop whatever an earlier test cached so each mount's read is observable.
  patientResource.invalidate();
  drugResource.invalidate();
  prescriptionsApi.drugs.mockResolvedValue(DRUGS);
  patientsApi.list.mockResolvedValue(PATIENTS);
  prescriptionsApi.list.mockResolvedValue(LIST);
  prescriptionsApi.setStatus.mockResolvedValue({});
  prescriptionsApi.create.mockResolvedValue({ ...LIST.prescriptions[0], id: 13, warnings: [] });
  prescriptionsApi.check.mockResolvedValue({
    resolved: { candidate: null },
    warnings: [],
    context: { activeCount: 1, allergyCount: 1 },
    known: true,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PrescriptionsScreen', () => {
  it('renders and feeds the picker from the shared patient cache (RULES.md #6)', async () => {
    const { unmount } = renderScreen();
    expect(screen.getByText('دارو و نسخه')).toBeTruthy();

    const picker = await screen.findByLabelText('انتخاب بیمار');
    expect(picker.textContent).toContain('بیمار آزمایشی — 1207');
    await waitFor(() => expect(patientsApi.list).toHaveBeenCalledTimes(1));

    // Second mount reads the SAME shared resource — the 30s cache serves it
    // without a second patientsApi.list round-trip.
    unmount();
    renderScreen();
    await screen.findByLabelText('انتخاب بیمار');
    expect(patientsApi.list).toHaveBeenCalledTimes(1);

    // Selecting the patient loads its prescriptions through the screen's own
    // reload() (never the shared cache).
    fireEvent.change(screen.getByLabelText('انتخاب بیمار'), { target: { value: '7' } });
    await waitFor(() => expect(prescriptionsApi.list).toHaveBeenCalledWith(7));
    expect(await screen.findByText('آموکسی‌سیلین')).toBeTruthy();
  });

  it('check flow renders a major drug-allergy warning as a red card with advice', async () => {
    renderScreen();
    await pickPatient();
    await screen.findByText('آموکسی‌سیلین');
    fillDrug('کلیندامایسین');

    prescriptionsApi.check.mockResolvedValue({
      resolved: { candidate: null },
      warnings: [MAJOR_ALLERGY_WARNING],
      context: { activeCount: 1, allergyCount: 1 },
      known: true,
    });
    fireEvent.click(screen.getByText('بررسی تداخل'));

    await waitFor(() =>
      expect(prescriptionsApi.check).toHaveBeenCalledWith({ patientId: 7, drugName: 'کلیندامایسین' })
    );

    const card = (await screen.findByText(MAJOR_ALLERGY_WARNING.title)).closest('.dc-rx-warning--major');
    expect(card).toBeTruthy();
    expect(card.textContent).toContain('تداخل دارو–حساسیت');
    expect(card.textContent).toContain(MAJOR_ALLERGY_WARNING.advice);
  });

  it('keeps «ثبت نسخه» enabled despite a major warning (doctrine pin)', async () => {
    renderScreen();
    await pickPatient();
    fillDrug('کلیندامایسین');

    prescriptionsApi.check.mockResolvedValue({
      resolved: { candidate: null },
      warnings: [MAJOR_ALLERGY_WARNING],
      context: { activeCount: 1, allergyCount: 1 },
      known: true,
    });
    fireEvent.click(screen.getByText('بررسی تداخل'));
    expect((await screen.findByText(MAJOR_ALLERGY_WARNING.title)).closest('.dc-rx-warning--major')).toBeTruthy();

    // Warnings NEVER block the save — the button stays clickable.
    expect(screen.getByText('ثبت نسخه').disabled).toBe(false);
    expect(screen.getByText('هشدارها مانع ثبت نیستند؛ تصمیم با پزشک است')).toBeTruthy();
  });

  it('shows the manual-review notice when the drug is unknown to the engine (known=false)', async () => {
    renderScreen();
    await pickPatient();
    fillDrug('داروی ساختگی');

    prescriptionsApi.check.mockResolvedValue({
      resolved: { candidate: null },
      warnings: [],
      context: { activeCount: 1, allergyCount: 1 },
      known: false,
    });
    fireEvent.click(screen.getByText('بررسی تداخل'));

    expect(
      await screen.findByText('این دارو در فهرست شناخته‌شدهٔ موتور تداخل نیست؛ بررسی دستی لازم است.')
    ).toBeTruthy();
  });

  it('«اتمام» PATCHes the status and reloads the list', async () => {
    renderScreen();
    await pickPatient();
    await screen.findByText('آموکسی‌سیلین');

    fireEvent.click(screen.getByText('اتمام'));
    await waitFor(() => expect(prescriptionsApi.setStatus).toHaveBeenCalledWith(11, 'completed'));
    await waitFor(() => expect(prescriptionsApi.list).toHaveBeenCalledTimes(2));
  });

  it('renders the allergy/condition banner strings from the list response', async () => {
    renderScreen();
    await pickPatient();

    const allergyChip = await screen.findByText('پنی‌سیلین');
    expect(allergyChip.closest('.dc-rx-chip--allergy')).toBeTruthy();
    expect(allergyChip.closest('.dc-rx-banner')).toBeTruthy();
    expect(screen.getByText('آسم').closest('.dc-rx-chip--condition')).toBeTruthy();
  });

  it('M17: a row whose recorded course has run out is flagged and left out of the printed sheet, but stays closable', async () => {
    const base = LIST.prescriptions[0];
    prescriptionsApi.list.mockResolvedValue({
      ...LIST,
      prescriptions: [
        { ...base, id: 21, drugName: 'آموکسی‌سیلین', status: 'active', durationDays: 7, courseEnded: true, courseLastDay: '2026-10-21' },
        { ...base, id: 22, drugName: 'آتورواستاتین', status: 'active', durationDays: 30, courseEnded: false, courseLastDay: null },
      ],
      activeWarnings: [],
    });
    renderScreen();
    await pickPatient();

    // Exactly one row carries the hint — the chronic one does not.
    expect(await screen.findByTestId('dc-rx-course-ended')).toBeTruthy();
    expect(screen.getAllByTestId('dc-rx-course-ended')).toHaveLength(1);
    expect(screen.getByTestId('dc-rx-course-ended').textContent).toContain('مدت مصرف تمام شده');

    // The stored status is untouched: both rows are still «فعال» and closable.
    expect(screen.getAllByTitle('اتمام نسخه')).toHaveLength(2);

    // The printed «نسخهٔ جاری» carries only the course that is still running.
    const printed = [...document.querySelectorAll('.dc-rx-sheet-drug')].map((td) => td.textContent);
    expect(printed).toEqual(['1. آتورواستاتین']);
  });

  it('M17: when every «فعال» row has run out, there is nothing to print', async () => {
    const base = LIST.prescriptions[0];
    prescriptionsApi.list.mockResolvedValue({
      ...LIST,
      prescriptions: [{ ...base, id: 31, drugName: 'آموکسی‌سیلین', status: 'active', durationDays: 3, courseEnded: true }],
      activeWarnings: [],
    });
    renderScreen();
    await pickPatient();
    await screen.findByTestId('dc-rx-course-ended');
    expect(document.querySelectorAll('.dc-rx-sheet-drug')).toHaveLength(0);
  });

  it('renders a contraindicated (X) warning as «ممنوع (رده X)» — never the خفیف fallback (M7.1 pin)', async () => {
    renderScreen();
    await pickPatient();

    const title = await screen.findByText('سیلدنافیل و ایسوربید');
    const card = title.closest('.dc-rx-warning--contraindicated');
    expect(card).toBeTruthy();
    expect(card.textContent).toContain('ممنوع (رده X)');
    expect(card.textContent).not.toContain('خفیف');
    expect(within(card).getByText(/ممنوع/).className).toContain('dc-badge--danger');
  });

  describe('drug-name suggestions', () => {
    it('lists matches for «نیترات» with the class chip; a click fills the matched name and focuses the dose', async () => {
      renderScreen();
      await pickPatient();
      const input = fillDrug('نیترات');

      const rows = await suggestionRows();
      expect(rows.map(rowName)).toEqual(['ایزوسورباید دی‌نیترات', 'پنتااریتریتول تترانیترات']);
      expect(rows[0].querySelector('.dc-rx-suggest__class').textContent).toBe('نیترات');

      fireEvent.click(rows[1]);
      expect(input.value).toBe('پنتااریتریتول تترانیترات');
      expect(document.activeElement).toBe(screen.getByLabelText('دوز'));
      expect(screen.queryByTestId('dc-rx-suggest')).toBeNull();
    });

    it('fills the name that matched, never swapping a product for the first name under its key', async () => {
      renderScreen();
      await pickPatient();

      const input = fillDrug('کوآموکسی');
      const [coAmoxiclav] = await suggestionRows();
      expect(rowName(coAmoxiclav)).toBe('کوآموکسی کلاو');
      fireEvent.click(coAmoxiclav);
      expect(input.value).toBe('کوآموکسی کلاو');

      fillDrug('AUGM'); // Latin, case-folded
      expect(rowName((await suggestionRows())[0])).toBe('augmentin');

      fillDrug('بروفن'); // Iranian brand, not a substring of «ایبوپروفن»
      expect(rowName((await suggestionRows())[0])).toBe('بروفن');

      fillDrug('آموکسی');
      expect(rowName((await suggestionRows())[0])).toBe('آموکسی‌سیلین');
    });

    it('picking a suggestion prefills the standard adult dose only into an empty dose field', async () => {
      renderScreen();
      await pickPatient();
      const input = fillDrug('ایبو');
      const [row] = await suggestionRows();

      // The suggestion row shows the standard dose as a second line...
      expect(row.querySelector('.dc-rx-suggest__dose').textContent).toBe(DRUGS.drugs[3].commonDose);

      // ...and picking it fills the empty dose with that standard dose.
      fireEvent.click(row);
      expect(input.value).toBe('ایبوپروفن');
      const dose = screen.getByLabelText('دوز');
      expect(dose.value).toBe(DRUGS.drugs[3].commonDose);
      expect(document.activeElement).toBe(dose);
    });

    it('picking a suggestion never overwrites a dose the prescriber already typed', async () => {
      renderScreen();
      await pickPatient();
      fillDrug('ایبو');
      fireEvent.change(screen.getByLabelText('دوز'), { target: { value: '۲۰۰ میلی‌گرم' } });

      const [row] = await suggestionRows();
      fireEvent.click(row);
      expect(screen.getByLabelText('نام دارو').value).toBe('ایبوپروفن');
      expect(screen.getByLabelText('دوز').value).toBe('۲۰۰ میلی‌گرم');
    });

    it('matches across Arabic/Persian letter variants', async () => {
      renderScreen();
      await pickPatient();
      fillDrug('\u0646\u064A\u062A\u0631\u0627\u062A'); // نیترات typed with Arabic yeh (U+064A)
      expect(await suggestionRows()).toHaveLength(2);
    });

    it('reads the catalog on the first edit of the name, once, then from the shared cache', async () => {
      const { unmount } = renderScreen();
      await pickPatient();
      await screen.findByText('آموکسی‌سیلین');
      expect(prescriptionsApi.drugs).not.toHaveBeenCalled();

      fillDrug('نی');
      await suggestionRows();
      fillDrug('نیترات');
      await suggestionRows();
      expect(prescriptionsApi.drugs).toHaveBeenCalledTimes(1);

      unmount();
      renderScreen();
      await pickPatient();
      fillDrug('نیترات');
      await suggestionRows();
      expect(prescriptionsApi.drugs).toHaveBeenCalledTimes(1);
    });

    it('stays closed under 2 characters and caps the list at 8 rows', async () => {
      prescriptionsApi.drugs.mockResolvedValue({
        drugs: Array.from({ length: 12 }, (_, i) => ({
          key: `d${i}`,
          names: [`نیترات ${i}`],
          class: 'nitrate',
          classLabel: 'نیترات',
        })),
      });
      renderScreen();
      await pickPatient();

      fillDrug('نیترات');
      expect(await suggestionRows()).toHaveLength(8);

      fillDrug('ن');
      expect(screen.queryByTestId('dc-rx-suggest')).toBeNull();
    });

    it('↓/↑ move a cursor that starts on no row, and Enter picks the row under it', async () => {
      renderScreen();
      await pickPatient();
      const input = fillDrug('نیترات');
      const rows = await suggestionRows();
      const cursor = () => rows.map((r) => r.classList.contains('dc-rx-suggest__item--active'));
      rows[1].scrollIntoView = vi.fn(); // jsdom has none
      expect(cursor()).toEqual([false, false]);

      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(cursor()).toEqual([true, false]);
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(cursor()).toEqual([false, true]);
      expect(rows[1].scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
      fireEvent.keyDown(input, { key: 'ArrowDown' }); // clamped at the bottom
      expect(cursor()).toEqual([false, true]);

      fireEvent.keyDown(input, { key: 'ArrowUp' });
      fireEvent.keyDown(input, { key: 'ArrowUp' }); // back off the list
      fireEvent.keyDown(input, { key: 'ArrowUp' }); // clamped above it
      expect(cursor()).toEqual([false, false]);

      fireEvent.keyDown(input, { key: 'ArrowDown' });
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(input.value).toBe('پنتااریتریتول تترانیترات');
      expect(document.activeElement).toBe(screen.getByLabelText('دوز'));
      expect(screen.queryByTestId('dc-rx-suggest')).toBeNull();
    });

    it('Enter with no row under the cursor keeps the typed text (free text is never auto-replaced)', async () => {
      renderScreen();
      await pickPatient();
      // Contains a catalog name, so the list opens, but this is the prescriber's own wording.
      const input = fillDrug('ایبوپروفن ژل موضعی');
      expect((await suggestionRows()).map(rowName)).toEqual(['ایبوپروفن']);

      fireEvent.keyDown(input, { key: 'Enter' });
      expect(input.value).toBe('ایبوپروفن ژل موضعی');
      expect(screen.queryByTestId('dc-rx-suggest')).toBeNull();
      expect(document.activeElement).not.toBe(screen.getByLabelText('دوز'));
    });

    it('Escape closes the list and keeps the text; typing again reopens it with the cursor reset', async () => {
      renderScreen();
      await pickPatient();
      const input = fillDrug('نیترات');
      await suggestionRows();
      fireEvent.keyDown(input, { key: 'ArrowDown' });

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.queryByTestId('dc-rx-suggest')).toBeNull();
      expect(input.value).toBe('نیترات');

      fireEvent.change(input, { target: { value: 'تترانیترات' } });
      const [row] = await suggestionRows();
      expect(rowName(row)).toBe('پنتااریتریتول تترانیترات');
      expect(row.classList.contains('dc-rx-suggest__item--active')).toBe(false);
    });

    it('leaving the input closes the list; a press on a row keeps focus and rows stay off the tab order', async () => {
      renderScreen();
      await pickPatient();
      const input = fillDrug('نیترات');
      const rows = await suggestionRows();

      // fireEvent returns false when preventDefault ran: the input never blurs,
      // so the list is still mounted when the click lands.
      expect(fireEvent.mouseDown(rows[0])).toBe(false);
      expect(rows[0].tabIndex).toBe(-1);

      fireEvent.blur(input);
      expect(screen.queryByTestId('dc-rx-suggest')).toBeNull();
      expect(input.value).toBe('نیترات');
    });

    it('a catalog failure toasts once, shows no list and leaves free-text entry working', async () => {
      const failure = new Error('catalog down');
      prescriptionsApi.drugs.mockRejectedValue(failure);
      renderScreen();
      await pickPatient();

      fillDrug('نیترا');
      await waitFor(() => expect(toast.showError).toHaveBeenCalledWith(failure));

      const input = fillDrug('نیترات');
      expect(input.value).toBe('نیترات');
      expect(screen.queryByTestId('dc-rx-suggest')).toBeNull();
      expect(toast.showError).toHaveBeenCalledTimes(1);
      expect(prescriptionsApi.drugs).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByText('ثبت نسخه'));
      await waitFor(() => expect(input.value).toBe(''));
      expect(prescriptionsApi.create).toHaveBeenCalledWith(expect.objectContaining({ drugName: 'نیترات' }));
    });

    it('free text outside the catalog offers no list and still saves', async () => {
      renderScreen();
      await pickPatient();
      const input = fillDrug('نیترات');
      await suggestionRows(); // the catalog is loaded, so «no list» below is a real no-match

      fillDrug('داروی اختصاصی کلینیک');
      expect(screen.queryByTestId('dc-rx-suggest')).toBeNull();

      fireEvent.click(screen.getByText('ثبت نسخه'));
      await waitFor(() => expect(input.value).toBe(''));
      expect(prescriptionsApi.create).toHaveBeenCalledWith(
        expect.objectContaining({ patientId: 7, drugName: 'داروی اختصاصی کلینیک' })
      );
    });
  });

  describe('class side effects (classEffects from the catalog)', () => {
    it('suggestion rows show the class common-effects third line only for covered classes', async () => {
      renderScreen();
      await pickPatient();

      // nsaid is covered: the row carries the muted third line + the full text as tooltip.
      fillDrug('ایبو');
      const [ibuprofenRow] = await suggestionRows();
      const effects = ibuprofenRow.querySelector('.dc-rx-suggest__effects');
      expect(effects).toBeTruthy();
      expect(effects.textContent).toBe(`عوارض شایع دسته: ${DRUGS.drugs[3].classEffects.common}`);
      expect(effects.getAttribute('title')).toBe(`عوارض شایع دسته: ${DRUGS.drugs[3].classEffects.common}`);

      // nitrate is NOT covered: no third line at all (honest null).
      fillDrug('نیترات');
      const [isosorbideRow] = await suggestionRows();
      expect(isosorbideRow.querySelector('.dc-rx-suggest__effects')).toBeNull();
    });

    it('بررسی تداخل shows the candidate class info box (common + serious) and hides it for uncovered classes', async () => {
      renderScreen();
      await pickPatient();
      fillDrug('ایبوپروفن');

      prescriptionsApi.check.mockResolvedValue({
        resolved: { candidate: 'ibuprofen' },
        warnings: [],
        context: { activeCount: 1, allergyCount: 1 },
        known: true,
      });
      fireEvent.click(screen.getByText('بررسی تداخل'));

      const box = await screen.findByTestId('dc-rx-class-effects');
      expect(box.textContent).toContain('عوارض دارو بر اساس دستهٔ دارویی');
      expect(box.textContent).toContain('شایع:');
      expect(box.textContent).toContain(DRUGS.drugs[3].classEffects.common);
      expect(box.textContent).toContain('نادر اما مهم:');
      expect(box.textContent).toContain(DRUGS.drugs[3].classEffects.serious);

      // A checked drug whose class is uncovered (nitrate) renders NO box.
      fillDrug('نیترات');
      prescriptionsApi.check.mockResolvedValue({
        resolved: { candidate: 'isosorbide' },
        warnings: [],
        context: { activeCount: 1, allergyCount: 1 },
        known: true,
      });
      fireEvent.click(screen.getByText('بررسی تداخل'));
      await waitFor(() => expect(screen.getByText('تداخلی گزارش نشد.')).toBeTruthy());
      expect(screen.queryByTestId('dc-rx-class-effects')).toBeNull();
    });
  });

  describe('indication (کاربرد) lines', () => {
    it('suggestion rows show the drug indication line only when present', async () => {
      renderScreen();
      await pickPatient();

      // ibuprofen carries an indication: the muted full-width «کاربرد» line,
      // truncated in CSS, with the full text as the title tooltip.
      fillDrug('ایبو');
      const [ibuprofenRow] = await suggestionRows();
      const ind = ibuprofenRow.querySelector('.dc-rx-suggest__indication');
      expect(ind).toBeTruthy();
      expect(ind.textContent).toBe(`کاربرد: ${DRUGS.drugs[3].indication}`);
      expect(ind.getAttribute('title')).toBe(`کاربرد: ${DRUGS.drugs[3].indication}`);

      // pentaerythritol honestly has none: no line at all.
      fillDrug('پنتا');
      const [pentaRow] = await suggestionRows();
      expect(pentaRow.querySelector('.dc-rx-suggest__indication')).toBeNull();
    });

    it('بررسی تداخل leads the class info box with the candidate کاربرد line, before the عوارض lines', async () => {
      renderScreen();
      await pickPatient();
      fillDrug('ایبوپروفن');

      prescriptionsApi.check.mockResolvedValue({
        resolved: { candidate: 'ibuprofen' },
        warnings: [],
        context: { activeCount: 1, allergyCount: 1 },
        known: true,
      });
      fireEvent.click(screen.getByText('بررسی تداخل'));

      const box = await screen.findByTestId('dc-rx-class-effects');
      const lead = within(box).getByText(/کاربرد:/).closest('p');
      expect(lead.className).toContain('dc-rx-class-effects-indication');
      expect(lead.textContent).toBe(`کاربرد: ${DRUGS.drugs[3].indication}`);
      // It is the LEAD line: کاربرد comes before the adverse-effect summaries.
      expect(box.textContent.indexOf('کاربرد:')).toBeLessThan(box.textContent.indexOf('شایع:'));
    });
  });

  describe('stale check results', () => {
    const checkWithMajorWarning = async () => {
      renderScreen();
      await pickPatient();
      fillDrug('کلیندامایسین');
      prescriptionsApi.check.mockResolvedValue(MAJOR_CHECK);
      fireEvent.click(screen.getByText('بررسی تداخل'));
      await screen.findByText(MAJOR_ALLERGY_WARNING.title);
    };

    // Starts a check whose response the test delivers later, by hand.
    const startPendingCheck = () => {
      let finish;
      prescriptionsApi.check.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      fireEvent.click(screen.getByText('بررسی تداخل'));
      return () => act(async () => { finish(MAJOR_CHECK); });
    };

    it('editing the drug name after a check clears its warnings', async () => {
      await checkWithMajorWarning();
      fillDrug('کلیندامایسین 300');
      expect(screen.queryByText(MAJOR_ALLERGY_WARNING.title)).toBeNull();
    });

    it('editing the drug name also clears the unknown-drug notice and the all-clear line', async () => {
      renderScreen();
      await pickPatient();
      fillDrug('داروی ساختگی');
      prescriptionsApi.check.mockResolvedValue({ warnings: [], known: false });
      fireEvent.click(screen.getByText('بررسی تداخل'));
      const notice = 'این دارو در فهرست شناخته‌شدهٔ موتور تداخل نیست؛ بررسی دستی لازم است.';
      await screen.findByText(notice);
      fillDrug('داروی ساختگی دو');
      expect(screen.queryByText(notice)).toBeNull();

      prescriptionsApi.check.mockResolvedValue({ warnings: [], known: true });
      fireEvent.click(screen.getByText('بررسی تداخل'));
      await screen.findByText('تداخلی گزارش نشد.');
      fillDrug('داروی ساختگی سه');
      expect(screen.queryByText('تداخلی گزارش نشد.')).toBeNull();
    });

    it('picking a suggestion after a check clears its warnings', async () => {
      await checkWithMajorWarning();
      fillDrug('نیترات');
      fireEvent.click((await suggestionRows())[0]);
      expect(screen.queryByText(MAJOR_ALLERGY_WARNING.title)).toBeNull();
    });

    it('filling in dose, frequency, duration or note keeps the warnings: the engine reads only the drug', async () => {
      await checkWithMajorWarning();
      for (const [label, value] of [
        ['دوز', '300 میلی‌گرم'],
        ['بسامد مصرف', 'هر 6 ساعت'],
        ['مدت روز', '7'],
        ['یادداشت', 'بعد از غذا'],
      ]) {
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
        expect(screen.getByText(MAJOR_ALLERGY_WARNING.title)).toBeTruthy();
      }
    });

    it('drops a check response that lands after the drug name changed', async () => {
      renderScreen();
      await pickPatient();
      fillDrug('کلیندامایسین');
      const finishCheck = startPendingCheck();

      fillDrug('ایبوپروفن');
      await finishCheck();
      expect(screen.queryByText(MAJOR_ALLERGY_WARNING.title)).toBeNull();

      // Nothing stuck: a fresh check of the new name reports normally.
      prescriptionsApi.check.mockResolvedValue(MAJOR_CHECK);
      fireEvent.click(screen.getByText('بررسی تداخل'));
      expect(await screen.findByText(MAJOR_ALLERGY_WARNING.title)).toBeTruthy();
    });

    it('drops a check response that lands after the patient changed', async () => {
      patientsApi.list.mockResolvedValue([...PATIENTS, { id: 8, name: 'بیمار دوم', code: '1208' }]);
      renderScreen();
      await pickPatient();
      fillDrug('کلیندامایسین');
      const finishCheck = startPendingCheck();

      fireEvent.change(screen.getByLabelText('انتخاب بیمار'), { target: { value: '8' } });
      await waitFor(() => expect(prescriptionsApi.list).toHaveBeenCalledWith(8));
      await finishCheck();
      expect(screen.queryByText(MAJOR_ALLERGY_WARNING.title)).toBeNull();
    });

    it('the warnings a save echoes survive the form reset', async () => {
      renderScreen();
      await pickPatient();
      fillDrug('کلیندامایسین');
      prescriptionsApi.create.mockResolvedValue({ id: 14, warnings: [MAJOR_ALLERGY_WARNING] });
      fireEvent.click(screen.getByText('ثبت نسخه'));

      expect(await screen.findByText(MAJOR_ALLERGY_WARNING.title)).toBeTruthy();
      expect(screen.getByLabelText('نام دارو').value).toBe('');
    });
  });

  describe('table columns and input limits', () => {
    const cell = async (drug, label) =>
      (await screen.findByText(drug)).closest('tr').querySelector(`[data-label="${label}"]`).textContent;

    it('«پزشک» shows prescribedByName, or a dash when the backend sends null', async () => {
      prescriptionsApi.list.mockResolvedValue({
        ...LIST,
        prescriptions: [LIST.prescriptions[0], { ...LIST.prescriptions[1], prescribedByName: null }],
      });
      renderScreen();
      await pickPatient();
      expect(await cell('آموکسی‌سیلین', 'پزشک')).toBe('دکتر نیکو');
      expect(await cell('لیدوکائین ژل', 'پزشک')).toBe('—');
    });

    it('«شروع» shows the Jalali startedAtDisplay, never the raw ISO', async () => {
      renderScreen();
      await pickPatient();
      expect(await cell('آموکسی‌سیلین', 'شروع')).toBe('1405/07/23');
      expect(await cell('لیدوکائین ژل', 'شروع')).toBe('1405/06/01');
    });

    it('«شروع» goes through displayDate, so the Gregorian preference applies', async () => {
      setDateSystemPref('gregorian');
      try {
        renderScreen();
        await pickPatient();
        expect(await cell('آموکسی‌سیلین', 'شروع')).toBe('2026/10/15');
      } finally {
        setDateSystemPref('jalali');
      }
    });

    it('«شروع» reads a dash rather than raw ISO when startedAtDisplay is missing', async () => {
      const { startedAtDisplay, ...row } = LIST.prescriptions[0];
      prescriptionsApi.list.mockResolvedValue({ ...LIST, prescriptions: [row] });
      renderScreen();
      await pickPatient();
      expect(await cell('آموکسی‌سیلین', 'شروع')).toBe('—');
    });

    it('caps the inputs at the backend limits and shows the new placeholder', async () => {
      renderScreen();
      await pickPatient();
      const drug = screen.getByLabelText('نام دارو');
      expect(drug.getAttribute('maxlength')).toBe('120');
      expect(drug.getAttribute('placeholder')).toBe('نام دارو (فارسی یا انگلیسی)...');
      expect(screen.getByLabelText('یادداشت').getAttribute('maxlength')).toBe('500');
    });
  });
});

