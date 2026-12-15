import db from '../../db/index.js';

// بازیابی برای «پرس‌وپاسخ از کتابخانهٔ دانش» — جستجوی متن کامل روی نسخه‌های
// جاریِ آیتم‌های دانش. از migration 040 پوشش بازیابی = آیتم‌های خودِ کاربر
// به‌علاوهٔ آیتم‌های مشترک مطب (scope='clinic')؛ آیتم شخصیِ کاربر دیگر
// هرگز بازیابی نمی‌شود. کامنت modules/knowledge/routes.js این
// نقطه را «تغییر یک‌جای LIKE → FTS» پیش‌بینی کرده بود؛ اینجا همان جانشینی
// است، اما ایزوله در لایهٔ دستیار تا رفتار جستجوی خودِ کتابخانه دست‌نخورده
// بماند.
//
// طراحی:
//   * نمای FTS5 (contentless) با rowid = شناسهٔ ردیفِ نسخه؛ ایندکس سراسری
//     است و از پایه همهٔ نسخه‌های همهٔ کاربران را می‌پوشاند (بدون فیلتر
//     user_id) — محدودیت دسترسی فقط زمان جستجو اعمال می‌شود: از 040 هر
//     جستجو با JOIN به knowledge_items به «user_id همان کاربر OR
//     scope='clinic'» محدود می‌شود؛ بنابراین آیتم شخصیِ کاربر دیگر هرگز
//     بازیابی نمی‌شود ولی آیتم مشترک مطب برای همه قابل بازیابی است.
//   * نسخه‌ها تغییرناپذیرند و حذف آیتم نادر است؛ به‌جای تریگر، «ناهم‌خوانی
//     شمارش» در هر جستجو بررسی و در صورت لزوم کل ایندکس در یک تراکنش
//     بازسازی می‌شود (کتابخانهٔ شخصی است؛ هزینه ناچیز و خودترمیم).
//   * هر خطای FTS (نبود ماژول، سینتکس) به fallback مبتنی بر LIKE می‌رود —
//     همان معنای جستجوی کتابخانه — و برای عمر پروسه پرچم خرابی ست می‌شود.
//
// امنیت: کوئری MATCH پارامتر مقیدشده است؛ واژه‌های کاربر پیش از آن از
// کاراکترهای سینتکسی FTS پاک می‌شوند تا بدترین حالت خطای سینتکس (که
// گرفته می‌شود و به LIKE می‌رود) باشد، نه دستکاری کوئری.

const SNIPPET_TEXT_MAX = 1600;

let ftsBroken = false;

function likeEscape(s) {
  let out = '';
  for (const ch of String(s)) out += ch === '\\' || ch === '%' || ch === '_' ? '\\' + ch : ch;
  return out;
}

// واژه‌های جستجو → عبارت MATCH: هر واژه به‌صورت phrase با پیشوند * (جستجوی
// پیشوندی فارسی بدون ریشه‌یابی). حداکثر ۵ واژه؛ null = بدون واژهٔ معتبر.
function matchPhrase(query) {
  const words = String(query || '')
    .split(' ')
    .map((w) => w.trim())
    .filter((w) => w.length >= 2)
    .map((w) => w.split('').filter((c) => c !== '"').join(''))
    .filter((w) => w.length >= 2)
    .slice(0, 5);
  if (words.length === 0) return null;
  return words.map((w) => `"${w}"*`).join(' ');
}

// ساخت ایندکس در صورت نبود و بازسازی در صورت ناهم‌خوانی شمارش.
// ممیزی مستقل 2026-11-01 (یافتهٔ ۶): جدول contentless بدون گزینهٔ
// contentless_delete دستور DELETE ندارد — بازسازی با DROP+CREATE انجام
// می‌شود (نه DELETE) وگرنه هر بازسازی fail می‌شد و جستجو تا عمر پروسه
// بی‌صدا به LIKE سقوط می‌کرد.
function ensureFts() {
  if (ftsBroken) return;
  try {
    const expected = db.prepare('SELECT COUNT(*) AS n FROM knowledge_item_versions').get().n;
    let indexed = -1;
    try {
      indexed = db.prepare('SELECT COUNT(*) AS n FROM knowledge_fts').get().n;
    } catch {
      /* جدول هنوز ساخته نشده */
    }
    if (indexed !== expected) {
      db.exec('BEGIN');
      try {
        db.exec('DROP TABLE IF EXISTS knowledge_fts');
        db.exec("CREATE VIRTUAL TABLE knowledge_fts USING fts5(title, body, content, tags, content='')");
        db.exec(
          `INSERT INTO knowledge_fts(rowid, title, body, content, tags)
           SELECT v.id, v.title, v.body, v.content, v.tags
           FROM knowledge_item_versions v`
        );
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  } catch {
    ftsBroken = true;
  }
}

const COLS = 'i.id AS item_id, v.id AS version_row_id, v.title, v.type, v.body, v.content, v.tags';
const FROM_CURRENT = `FROM knowledge_items i
  JOIN knowledge_item_versions v ON v.item_id = i.id AND v.version = i.current_version`;

function loadSources(versionIds) {
  if (versionIds.length === 0) return new Map();
  const marks = versionIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT l.version_id, s.title FROM knowledge_version_sources l
       JOIN knowledge_sources s ON s.id = l.source_id WHERE l.version_id IN (${marks})`
    )
    .all(...versionIds);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.version_id)) map.set(r.version_id, []);
    map.get(r.version_id).push(r.title);
  }
  return map;
}

// محتوای ساختاریافتهٔ JSON نسخه → متن خوانا برای پرامپت: مقدارهای رشته‌ای
// درخت بخش‌ها به‌ترتیب، بدون کلیدها (کلیدها نویز مدل‌اند).
function contentToText(contentRaw) {
  let sections;
  try {
    sections = JSON.parse(contentRaw || '[]');
  } catch {
    return '';
  }
  if (!Array.isArray(sections)) return '';
  const collect = [];
  const walk = (value) => {
    if (typeof value === 'string') {
      const t = value.trim();
      if (t) collect.push(t);
    } else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  sections.forEach(walk);
  return collect.join('؛ ');
}

function shapeRows(rows) {
  const sourcesMap = loadSources(rows.map((r) => r.version_row_id));
  return rows.map((row) => {
    const text = [row.body, contentToText(row.content)].filter(Boolean).join('\n');
    return {
      itemId: row.item_id,
      title: row.title,
      type: row.type,
      text: text.length > SNIPPET_TEXT_MAX ? text.slice(0, SNIPPET_TEXT_MAX) + '…' : text,
      sources: sourcesMap.get(row.version_row_id) || [],
    };
  });
}

// جستجو در کتابخانهٔ دانش — همیشه نسخهٔ جاری، هرگز آیتم آرشیوشده. از
// migration 040 پوشش جستجو همان پوشش خواندن کتابخانه است: آیتم‌های خودِ
// کاربر (شخصی و مطب) به‌علاوهٔ آیتم‌های scope='clinic' دیگران؛ آیتم شخصیِ
// کاربر دیگر هرگز بازیابی نمی‌شود. خروجی: { snippets, mode: 'fts' | 'like' }
export function searchKnowledge(userId, query, limit = 6) {
  const capped = Math.min(Math.max(Number(limit) || 6, 1), 12);
  ensureFts();

  if (!ftsBroken) {
    const phrase = matchPhrase(query);
    if (phrase) {
      try {
        const rows = db
          .prepare(
            `SELECT ${COLS}
             ${FROM_CURRENT}
             JOIN knowledge_fts f ON f.rowid = v.id
             WHERE (i.user_id = ? OR i.scope = 'clinic') AND i.archived = 0 AND knowledge_fts MATCH ?
             ORDER BY rank LIMIT ?`
          )
          .all(userId, phrase, capped);
        return { snippets: shapeRows(rows), mode: 'fts' };
      } catch {
        ftsBroken = true; // syntax/module trouble → LIKE از این پس
      }
    }
  }

  // LIKE fallback — همان ستون‌ها/معنی/پوشش جستجوی خود کتابخانه.
  const pat = `%${likeEscape(String(query || '').trim())}%`;
  const rows = db
    .prepare(
      `SELECT ${COLS}
       ${FROM_CURRENT}
       WHERE (i.user_id = ? OR i.scope = 'clinic') AND i.archived = 0
         AND (v.title LIKE ? ESCAPE '\\' OR v.body LIKE ? ESCAPE '\\' OR v.content LIKE ? ESCAPE '\\' OR v.tags LIKE ? ESCAPE '\\')
       ORDER BY i.pinned DESC, i.updated_at DESC LIMIT ?`
    )
    .all(userId, pat, pat, pat, pat, capped);
  return { snippets: shapeRows(rows), mode: 'like' };
}

// متنِ آیتم‌های دانشِ انتخاب‌شده برای checklist-gaps — همان پوشش خواندن
// (خودِ کاربر + آیتم‌های scope='clinic' دیگران؛ آیتم شخصیِ دیگری هرگز)،
// فقط نسخهٔ جاری، هرگز آرشیوشده؛ ترتیب درخواست حفظ نمی‌شود ولی خروجی به
// itemId نگاشت است تا UI دقیق لینک بدهد. clinic-itemها هم پاسخ می‌دهند وگرنه
// انتخابشان از نتایج searchKnowledge بالا بی‌جواب می‌ماند.
export function knowledgeItemTexts(userId, itemIds) {
  if (!Array.isArray(itemIds) || itemIds.length === 0) return [];
  const marks = itemIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT i.id AS item_id, v.title, v.body, v.content
       FROM knowledge_items i
       JOIN knowledge_item_versions v ON v.item_id = i.id AND v.version = i.current_version
       WHERE (i.user_id = ? OR i.scope = 'clinic') AND i.archived = 0 AND i.id IN (${marks})`
    )
    .all(userId, ...itemIds);
  return rows.map((r) => {
    const text = [r.body, contentToText(r.content)].filter(Boolean).join('\n');
    return { itemId: r.item_id, title: r.title, text: text.slice(0, 3000) };
  });
}
