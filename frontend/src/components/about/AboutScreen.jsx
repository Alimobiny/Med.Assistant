import { useEffect, useRef, useState } from 'react';
import Icon from '../common/Icon.jsx';
import { APP_NAME, APP_ICON } from '../../utils/branding.js';
import './AboutScreen.css';

// Headline figures for the hero — each counts up when the page opens.
const STATS = [
  { value: 11, suffix: '', label: 'بخش کاری' },
  { value: 100, suffix: '٪', label: 'فارسی و شمسی' },
  { value: 100, suffix: '٪', label: 'محلی و آفلاین' },
  { value: 4, suffix: '', label: 'سطح دسترسی' },
];

// Cross-cutting strengths of the app, described in plain, user-facing terms.
const HIGHLIGHTS = [
  { icon: 'database', title: 'اطلاعات ماندگار', text: 'همهٔ داده‌های مطب واقعی و دائمی ذخیره می‌شوند؛ نه دموی ظاهری و نه دادهٔ ساختگی.' },
  { icon: 'lock', title: 'امنیت و محرمانگی', text: 'ورود امن با نام کاربری و رمز، و محافظت از اطلاعات محرمانهٔ بیماران در برابر دسترسی غیرمجاز.' },
  { icon: 'wifi_off', title: 'کاملاً آفلاین', text: 'همه‌چیز روی سیستم خودتان اجرا می‌شود؛ بدون نیاز به اینترنت و بدون ارسال داده به بیرون.' },
  { icon: 'shield_person', title: 'کنترل دسترسی', text: 'برای هر نقش می‌توانید تعیین کنید به هر بخش چه اندازه دسترسی داشته باشد؛ در چهار سطح مجزا.' },
  { icon: 'event', title: 'تقویم شمسی', text: 'تاریخ‌ها به‌صورت شمسی نمایش داده می‌شوند، با امکان جابه‌جایی به میلادی از تنظیمات.' },
  { icon: 'devices', title: 'واکنش‌گرا', text: 'از موبایل تا دسکتاپ؛ جدول‌ها روی گوشی به کارت تبدیل می‌شوند و همه‌چیز خواناست.' },
  { icon: 'cloud_sync', title: 'پشتیبان‌گیری کامل', text: 'یک فایل پشتیبان از کل اطلاعات و تصاویر بیماران تهیه کنید و هر زمان لازم شد به‌سادگی بازگردانید.' },
  { icon: 'table_view', title: 'خروجی اکسل', text: 'گزارش هر بخش از مطب را با انتخاب بازهٔ زمانی به‌صورت فایل اکسل دریافت کنید.' },
];

// The four access levels an admin can grant each role, per section.
const ACCESS = [
  { icon: 'block', title: 'بدون دسترسی', text: 'آن بخش برای این نقش به‌کلی پنهان است و در منو دیده نمی‌شود.' },
  { icon: 'visibility', title: 'فقط مشاهده', text: 'می‌تواند اطلاعات بخش را ببیند، اما چیزی اضافه یا تغییر نمی‌دهد.' },
  { icon: 'edit_note', title: 'ثبت و ویرایش', text: 'افزودن و اصلاح رکوردها مجاز است، اما امکان حذف وجود ندارد.' },
  { icon: 'verified', title: 'کامل', text: 'همهٔ عملیات، شامل حذف و کارهای حساس، در اختیار این نقش است.' },
];

const SECTIONS = [
  { icon: 'dashboard', title: 'داشبورد', text: 'نقطهٔ شروع کار روزانه: شاخص‌های کلیدی مطب (نوبت‌های امروز، درآمد امروز و این ماه، مطالبات از بیماران، اقلام رو به اتمام و درمان‌های در جریان)، فهرست نوبت‌های امروز و آخرین فعالیت‌ها. کارت‌ها و ردیف‌ها کلیک‌پذیرند و مستقیم به بخش مربوطه می‌روند.' },
  { icon: 'groups', title: 'بیماران', text: 'پروندهٔ الکترونیک کامل هر بیمار در چند تب: اطلاعات هویتی و تماس، سوابق پزشکی، شرح حال پزشکی ساختاریافته (چندگزینه‌ای)، و بخش «فایل‌ها» برای بارگذاری و مشاهدهٔ تصاویر و مدارک (رادیوگرافی، عکس بالینی، اسکن).' },
  { icon: 'calendar_month', title: 'نوبت‌دهی', text: 'تقویم هفتگی برای مرور و مدیریت نوبت‌ها با وضعیت (در انتظار، انجام‌شده، لغو، عدم حضور). با کلیک روی نوار تاریخ، یک تقویم کامل ماهانه باز می‌شود تا به‌سرعت به هر روز گذشته یا آینده بروید. نوع تقویم (شمسی/میلادی) از تنظیمات قابل تغییر است.' },
  { icon: 'payments', title: 'مالی', text: 'ثبت پرداخت‌ها و دریافت‌ها، تخفیف‌ها، سهم بیمه و هزینهٔ مواد مصرفی؛ گزارش بدهکاران؛ و امکان چاپ. همهٔ تراکنش‌ها بر اساس بازهٔ زمانی، روش پرداخت و نوع قابل فیلتر هستند. واحد پول (تومان/ریال) از تنظیمات انتخاب می‌شود.' },
  { icon: 'verified_user', title: 'بیمه', text: 'مدیریت بیمه‌های پایه و تکمیلی: درصد پوشش، سقف تعهد سالانهٔ هر بیمار و اطلاعات دفترچه. برای هر درمانِ دارای سهم بیمه می‌توان «مطالبه» ثبت کرد و آن را تا مرحلهٔ پرداخت پیگیری نمود؛ با پرداخت، تراکنش دریافتی خودکار ثبت می‌شود.' },
  { icon: 'request_quote', title: 'خدمات و تعرفه', text: 'تعریف خدمات پزشکی و قیمت آزاد هرکدام، به‌همراه «سهم بیمار» نزد هر بیمه. این مقادیر پایهٔ محاسبهٔ خودکار سهم بیمه هنگام افزودن خدمت به پروندهٔ بیمار هستند.' },
  { icon: 'inventory_2', title: 'انبار', text: 'موجودی مواد و تجهیزات در دسته‌بندی استاندارد؛ برند و تأمین‌کننده، شمارهٔ بچ و تاریخ انقضا، هشدار نزدیک‌انقضا/منقضی و کمبود موجودی، و تاریخچهٔ ورود/خروج هر کالا. اقلام مصرف‌شده به‌صورت خودکار از موجودی کسر می‌شوند.' },
  { icon: 'badge', title: 'پرسنل', text: 'مدیریت کارکنان مطب: سمت، تخصص، نوع همکاری، حقوق، مرخصی و عملکرد. از کارت هر پرسنل می‌توان یک «دسترسی ورود» (حساب کاربری) با نقش دلخواه ساخت؛ رمز موقت تولید و تا زمان تغییر توسط کاربر قابل مشاهده می‌ماند.' },
  { icon: 'admin_panel_settings', title: 'کاربران و دسترسی', text: 'مدیریت حساب‌های کاربری و رمز موقت، و مهم‌تر از همه ماتریس سطح دسترسی هر نقش به هر بخش: «بدون دسترسی»، «فقط مشاهده»، «ثبت و ویرایش» و «کامل». این تفکیک هم در رابط کاربری و هم به‌صورت واقعی در سرور اعمال می‌شود.' },
  { icon: 'monitoring', title: 'گزارش‌ها', text: 'تحلیل عملکرد مطب با نمودارهای زنده: روند درآمد ماه‌های اخیر، وضعیت طرح‌های درمان و نوبت‌ها، پرتکرارترین خدمات و رشد تعداد بیماران — همگی بر پایهٔ داده‌های واقعی ثبت‌شده. خروجی اکسل هم دارد.' },
  { icon: 'settings', title: 'تنظیمات', text: 'مدیریت پروفایل و تصویر، تغییر رمز عبور، انتخاب حالت روز/شب، تعیین واحد نمایش قیمت (تومان/ریال) و نوع تقویم، پشتیبان‌گیری و بازگردانی، و گزارش‌گیری اکسل از کل مطب.' },
];

// Reveal-on-scroll wrapper. `variant` picks the entrance direction.
function Reveal({ children, variant = 'up', className = '', delay = 0 }) {
  const ref = useRef(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => { if (e.isIntersecting) { setShown(true); io.disconnect(); } },
      { threshold: 0.15 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={`dc-reveal dc-reveal--${variant}${shown ? ' shown' : ''} ${className}`} style={{ transitionDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

// Count 0 → target once the hero enters the viewport.
function useCountUp(target, run) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!run) return undefined;
    let raf;
    const start = performance.now();
    const dur = 1100;
    const tick = (now) => {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      setN(Math.round(target * eased));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, run]);
  return n;
}

function StatCounter({ value, suffix, label, run }) {
  const n = useCountUp(value, run);
  return (
    <div className="dc-about-stat">
      <strong>{n.toLocaleString('en-US')}{suffix}</strong>
      <span>{label}</span>
    </div>
  );
}

export default function AboutScreen() {
  const [progress, setProgress] = useState(0);
  const [heroIn, setHeroIn] = useState(false);

  useEffect(() => {
    setHeroIn(true);
    const onScroll = () => {
      const doc = document.documentElement;
      const max = doc.scrollHeight - doc.clientHeight;
      setProgress(max > 0 ? Math.min(1, doc.scrollTop / max) : 0);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div className="dc-about">
      <div className="dc-about-progress" style={{ transform: `scaleX(${progress})` }} aria-hidden="true" />

      <header className={`dc-about-hero${heroIn ? ' in' : ''}`}>
        <div className="dc-about-hero-bg" aria-hidden="true">
          <span className="dc-about-orb o1" />
          <span className="dc-about-orb o2" />
          <span className="dc-about-orb o3" />
        </div>
        <div className="dc-about-hero-logo">
          <Icon name={APP_ICON} className="dc-tooth-logo" />
        </div>
        <h1>{APP_NAME}</h1>
        <p className="dc-about-tagline">سامانهٔ جامع و آفلاینِ مدیریت مطب پزشکی</p>

        <div className="dc-about-stats">
          {STATS.map((s) => (
            <StatCounter key={s.label} {...s} run={heroIn} />
          ))}
        </div>

        <span className="dc-about-scrollhint">
          <Icon name="keyboard_double_arrow_down" /> برای کشف امکانات، پایین بروید
        </span>
      </header>

      <section className="dc-about-block">
        <Reveal variant="up">
          <div className="dc-about-band-title">
            <span className="dc-about-kicker">چرا {APP_NAME}؟</span>
            <h2>ساخته‌شده برای مطب واقعی</h2>
            <p>نه یک دموی ظاهری — یک نرم‌افزار کامل با بک‌اند، امنیت و داده‌های ماندگار.</p>
          </div>
        </Reveal>

        <div className="dc-about-highlights">
          {HIGHLIGHTS.map((h, i) => (
            <Reveal key={h.title} variant="zoom" delay={(i % 4) * 70}>
              <div className="dc-about-hl">
                <span className="dc-about-hl-icon"><Icon name={h.icon} /></span>
                <strong>{h.title}</strong>
                <p>{h.text}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      <section className="dc-about-block">
        <Reveal variant="up">
          <div className="dc-about-band-title">
            <span className="dc-about-kicker">راهنمای بخش‌ها</span>
            <h2>هر بخش، یک ابزار کامل</h2>
            <p>یازده بخش که کنار هم کل جریان کاری مطب را پوشش می‌دهند.</p>
          </div>
        </Reveal>

        <div className="dc-about-rows">
          {SECTIONS.map((s, i) => (
            <Reveal key={s.title} variant={i % 2 ? 'left' : 'right'}>
              <div className={`dc-about-row${i % 2 ? ' alt' : ''}`}>
                <div className="dc-about-visual">
                  <span className="dc-about-icon"><Icon name={s.icon} /></span>
                  <span className="dc-about-tooth"><Icon name="medical_information" /></span>
                </div>
                <div className="dc-about-text">
                  <span className="dc-about-step">{String(i + 1).padStart(2, '0')}</span>
                  <h3>{s.title}</h3>
                  <p>{s.text}</p>
                </div>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      <section className="dc-about-block">
        <Reveal variant="up">
          <div className="dc-about-band-title">
            <span className="dc-about-kicker">دسترسی‌ها</span>
            <h2>هر نقش، به‌اندازهٔ نیازش</h2>
            <p>مدیر مطب برای هر نقش تعیین می‌کند به هر بخش چه اندازه دسترسی داشته باشد — در چهار سطح روشن.</p>
          </div>
        </Reveal>

        <div className="dc-about-access">
          {ACCESS.map((a, i) => (
            <Reveal key={a.title} variant="up" delay={i * 80}>
              <div className="dc-about-access-card">
                <span className="dc-about-access-step">{i + 1}</span>
                <span className="dc-about-access-icon"><Icon name={a.icon} /></span>
                <strong>{a.title}</strong>
                <p>{a.text}</p>
              </div>
            </Reveal>
          ))}
        </div>

        <Reveal variant="up">
          <p className="dc-about-access-note">
            <Icon name="info" /> این چهار سطح هم در ظاهر برنامه (پنهان‌شدن دکمه‌ها) و هم واقعاً روی سرور اعمال می‌شوند. چهار نقش پیش‌فرض هست — مدیر مطب، پزشک، پذیرش و دستیار — و مدیر می‌تواند نقش دلخواه هم بسازد.
          </p>
        </Reveal>
      </section>

      <Reveal variant="zoom">
        <footer className="dc-about-credit">
          <div className="dc-about-credit-bg" aria-hidden="true" />
          <span className="dc-about-credit-tooth"><Icon name="medical_services" /></span>
          <span className="dc-about-credit-label">طراحی و توسعه</span>
          <strong>رضا مبینی دهکردی</strong>
          <span className="dc-about-credit-sub">
            <Icon name="favorite" /> ساخته‌شده با دقت برای پزشکان
          </span>
        </footer>
      </Reveal>
    </div>
  );
}
