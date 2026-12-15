// seed-knowledge.mjs — درج سه آیتم دانش نمونهٔ مستند برای حساب admin در
// دیتابیس واقعی دسکتاپ (یک‌بارمصرف؛ اجرای مستقیم node). محتوا از گذر
// پژوهشی 2026-11-02 با ذکر منبع؛ برچسب «نمونه» چون مالک باید آن‌ها را
// بازبینی/ویرایش کند. idempotent: اگر عنوان‌ها از قبل بود، کاری نمی‌کند.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbPath = path.join(process.env.APPDATA, 'dentclinic-desktop', 'data', 'dentclinic.db');
if (!fs.existsSync(dbPath)) {
  console.error('DB not found:', dbPath);
  process.exit(1);
}
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = ON');

// مالک ممکن است نام کاربری admin را تغییر داده باشد (و کرده: «1») —
// هدف‌گیری با نقش، نه نام کاربری.
const owner = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
if (!owner) {
  console.error('admin user not found');
  process.exit(1);
}
const OWNER = owner.id;
const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

const ITEMS = [
  {
    title: 'چکاپ دوره‌ای دیابت نوع ۲ (نمونه — بازبینی کنید)',
    type: 'checklist',
    category: 'دیابت',
    body: 'برنامهٔ پایش مطابق خلاصهٔ استاندارد مراقبت ADA — نسخهٔ نمونه برای شروع؛ بازبینی و تطبیق با شرایط بیمار با شماست.',
    tags: 'دیابت,چکاپ,نمونه',
    content: [
      { type: 'checklist', title: 'هر ویزیت', items: [
        { label: 'فشار خون', detail: 'هدف فردی‌سازی‌شده؛ در تحمل‌پذیر هدف سخت‌گیرانه‌تر' },
        { label: 'معاینهٔ پا', detail: 'غربالگری زخم/جریان' },
        { label: 'مرور دارو و پایبندی' },
      ]},
      { type: 'checklist', title: 'هر ۳ تا ۶ ماه', items: [
        { label: 'HbA1c', detail: 'پایدار=۶ماه، تغییر درمان=۳ماه' },
      ]},
      { type: 'checklist', title: 'سالانه', items: [
        { label: 'uACR و eGFR' },
        { label: 'پروفایل چربی' },
        { label: 'معاینهٔ چشم/شبکیه', detail: 'هر ۱-۲ سال طبق ریسک' },
        { label: 'ارزیابی نوروپاتی' },
      ]},
    ],
    sources: [{ kind: 'guideline', title: 'ADA Standards of Care in Diabetes', authorOrg: 'American Diabetes Association', year: '2026', link: 'https://professional.diabetes.org/standards-of-care' }],
  },
  {
    title: 'پیگیری پرفشاری خون (نمونه — بازبینی کنید)',
    type: 'checklist',
    category: 'فشار خون',
    body: 'نقاط زمانی پیگیری HTN مطابق ESC 2024 — نسخهٔ نمونه.',
    tags: 'فشار خون,پیگیری,نمونه',
    content: [
      { type: 'checklist', title: 'زمان‌بندی', items: [
        { label: 'ویزیت ۱-۳ ماه پس از هر تغییر درمان' },
        { label: 'پس از شروع ACEi/ARB: کراتینین/پتاسیم در ۲-۴ هفته' },
        { label: 'کنترل سالانهٔ Targets در کنترل‌شده‌ها' },
      ]},
    ],
    sources: [{ kind: 'guideline', title: 'ESC Guidelines for the management of elevated blood pressure', authorOrg: 'European Society of Cardiology', year: '2024', link: 'https://www.ahajournals.org/doi/10.1161/HYPERTENSIONAHA.124.24173' }],
  },
  {
    title: 'پرچم‌های قرمز سردرد — SNOOP10 (نمونه — بازبینی کنید)',
    type: 'checklist',
    category: 'سردرد',
    body: 'معیارهای هشدار سردرد ثانویه (چارچوب SNOOP10؛ منطبق با NICE CG150) — نسخهٔ نمونه.',
    tags: 'سردرد,رد فلگ,نمونه',
    content: [
      { type: 'checklist', title: 'Systemic', items: [
        { label: 'Systemic: تب/کاهش وزن/نئوپلازی/ایمنوسپرسیون' },
        { label: 'Neurologic deficit: افت حسی-حرکتی/پاتولوژیک' },
        { label: 'Onset sudden: «بدترین سردرد عمر» رعد و برقی' },
      ]},
      { type: 'checklist', title: 'Other', items: [
        { label: 'Older: شروع جدید بالای ۵۰ سالگی' },
        { label: 'Pattern change: تغییر الگوی میگرن شناخته‌شده' },
        { label: 'Papilledema / وضعیت والسالوا / خواب‌آلودگی' },
        { label: 'Positional: بدتر با ایستادن/درازکش' },
      ]},
    ],
    sources: [{ kind: 'guideline', title: 'Headaches in over 12s: diagnosis and management (CG150)', authorOrg: 'NICE', year: '2023', link: 'https://www.nice.org.uk/guidance/cg150' }],
  },
];

const existing = new Set(db.prepare('SELECT v.title AS t FROM knowledge_items i JOIN knowledge_item_versions v ON v.item_id=i.id AND v.version=i.current_version').all().map((r) => r.t));
let added = 0;
for (const it of ITEMS) {
  if (existing.has(it.title)) continue;
  db.exec('BEGIN');
  try {
    const item = db.prepare('INSERT INTO knowledge_items (user_id) VALUES (?)').run(OWNER);
    const itemId = Number(item.lastInsertRowid);
    const srcIds = it.sources.map((s) =>
      Number(db.prepare(
        'INSERT INTO knowledge_sources (user_id, kind, title, author_org, year, link) VALUES (?,?,?,?,?,?)'
      ).run(OWNER, s.kind, s.title, s.authorOrg, String(s.year), s.link).lastInsertRowid)
    );
    const version = db.prepare(
      `INSERT INTO knowledge_item_versions (item_id, version, title, type, category, body, content, tags, change_note, created_by)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(itemId, it.title, it.type, it.category, it.body, JSON.stringify(it.content), it.tags, 'seed نمونهٔ اولیه', OWNER);
    for (const sid of srcIds) {
      db.prepare('INSERT INTO knowledge_version_sources (version_id, source_id) VALUES (?,?)').run(Number(version.lastInsertRowid), sid);
    }
    db.prepare('UPDATE knowledge_items SET current_version = 1, updated_at = ? WHERE id = ?').run(now, itemId);
    db.exec('COMMIT');
    added += 1;
  } catch (e) {
    db.exec('ROLLBACK');
    console.error('FAILED:', it.title, e.message);
    process.exit(1);
  }
}
console.log(`seeded ${added} items (${ITEMS.length - added} already present) for user admin (#${OWNER})`);
db.close();
