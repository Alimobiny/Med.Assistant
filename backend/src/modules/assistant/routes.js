import { Router } from 'express';
import multer from 'multer';
import { requireModule } from '../../middleware/auth.js';
import { inPatientScope } from '../../utils/patientScope.js';
import { chatJson, assistantConfig, ProviderError, transcribeAudio, sttModel, AUDIO_MIME_EXT } from './provider.js';
import { redactIdentifiers, redactAll } from './redact.js';
import { PROMPT_VERSION, hpDraftMessages, checklistGapsMessages, knowledgeAskMessages, labReviewMessages, verifyMessages } from './prompts.js';
import { searchKnowledge, knowledgeItemTexts } from './retrieval.js';
import { enrichClaims, cleanSearchTerms } from './verifySources.js';
import { findItemRow } from '../knowledge/queries.js';
import {
  insertAssistantLog, patientRef, patientDemographics, listHistoryValues, medicalHistoryRow, listRecentEncounters,
} from './queries.js';
import { trendSeriesForPatient } from '../lab-followup/queries.js';

// «دستیار هوشمند» — M1. چهار قابلیت روی یک زیرساخت مشترک:
//   hp-draft       متن/سند خام بیمارستان → پیش‌نویس شرح‌حال شبه-SOAP
//   checklist-gaps مقایسهٔ پروندهٔ بیمار با چک‌لیست‌های کتابخانهٔ دانش پزشک
//   knowledge-ask  پرس‌وپاسخ مستند به کتابچهٔ دانشِ خودِ کاربر
//   lab-review     روند عددی آزمایش‌های یک بیمار → خلاصه/یافته/پیشنهاد بررسی
//   verify-note    راستی‌آزمایی مطلب کتابخانهٔ دانش: ادعاهای اتمی + حکم
//                  مقدماتی مدل + مقاله‌های زندهٔ PubMed/پیوندهای مرجع (۶)
//
// دکترین (میراث S03): دستیار «پیشنهاد» می‌دهد، پزشک «تصمیم» می‌گیرد. هیچ
// اندپوینتی در این فایل در جداول بالینی نمی‌نویسد؛ پیش‌نویس hp-draft فقط
// برگردانده می‌شود تا پزشک آن را ویرایش و از مسیر POST /api/encounters
// معتبرِ خودش ثبت کند. خواندن پرونده در checklist-gaps از همان patientScope
// ماژول‌های بالینی می‌گذرد — رابطه نباشد، 403.
//
// حسابرسی: هر تماس خروجی (موفق یا ناموفق) یک ردیف append-only در
// assistant_log می‌گذارد (032) — بدون هیچ متنی حاوی PHI؛ فقط kind/مدل/
// هاست/مدت/طول‌ها. شکست نوشتن ledger درخواست را هم می‌شکند (fail-closed،
// الگوی grant governance).
//
// مجوزها: ماژول `assistant` (032/permissions.js) — doctor به‌طور پیش‌فرض
// edit؛ بقیهٔ نقش‌ها fail-closed none. status با view کافی است؛ سه فراخوانی
// edit می‌خواهند.

const router = Router();

// Express 4 promise-rejection را نمی‌گیرد؛ این wrapper خطای async را به
// next می‌دهد تا هندلر گلوبال (پیام جنریک + ref، S14) پاسخ دهد.
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const SCOPE_DENIED = 'شما اجازهٔ دسترسی به اطلاعات بالینی این بیمار را ندارید.';

const KINDS = { hp_draft: 'hp_draft', checklist_gaps: 'checklist_gaps', knowledge_ask: 'knowledge_ask', lab_review: 'lab_review', stt: 'stt', verify: 'verify' };

function logAssistant(e) {
  insertAssistantLog(
    e.kind, e.userId ?? null, e.patientId ?? null, e.promptVersion, e.model || '', e.providerHost || '',
    e.status, e.errorKind ?? null, e.durationMs || 0, e.inputChars || 0, e.outputChars || 0
  );
}

// پیام خطای کاربر — همیشه جنریک فارسی؛ فقط «پیکربندی» از «قطع سرویس»
// تفکیک می‌شود چون راه‌حلشان متفاوت است (S14: بدون جزئیات خام).
function providerMessage(e) {
  if (e.kind === 'not_configured' || e.kind.startsWith('config_')) {
    return 'دستیار هوشمند پیکربندی نشده است؛ آدرس/مدل/کلید ارائه‌دهنده را در تنظیمات استقرار تعیین کنید.';
  }
  return 'سرویس دستیار هوشمند در دسترس نیست؛ لطفاً بعداً دوباره تلاش کنید.';
}

// رشتهٔ امن از خروجی مدل — هرچه مدل فرستاد، بریده/نرمال می‌شود.
function str(v, max) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length > max ? s.slice(0, max) : s;
}

// سقف‌ها همان اعتبارسنجی اندپوینت encounters‌اند تا پیش‌نویس بدون ویرایش
// هم قابل ثبت باشد؛ flags حداکثر ۱۰ مورد ۳۰۰نویسه‌ای.
//
// v2 (2026-11-02، پرامپت 2026-11-02.1): خروجی مدل بخش‌بندی‌شده است. نقشهٔ
// فیلدهای encounters دست‌نخورده ماند — clinicalNote دیگر از مدل خواسته
// نمی‌شود بلکه از اجزای hpi با برچسب فارسی ساخته می‌شود (هر جزء فقط اگر
// در سند بود؛ خطِ تهی هرگز ساخته نمی‌شود). اگر مدلِ قدیمی هنوز
// clinicalNote خام بفرستد (خروجی v1)، همان به‌عنوان جایگزین می‌نشیند.
// بقیهٔ بخش‌ها (خام، با همان سقف‌ها) در extra برمی‌گردند — صرفاً برای مرور
// چشم پزشک در HpDraftModal، نه برای ثبت؛ sourceGaps حداکثر ۸ مورد (سقف
// پرامپت — نرمال‌ساز به حرف مدل اعتماد نمی‌کند).
const DURATION_UNITS_FA = { hour: 'ساعت', day: 'روز', week: 'هفته', month: 'ماه', year: 'سال' };

function normalizeHpi(h) {
  const x = h && typeof h === 'object' && !Array.isArray(h) ? h : {};
  const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    onset: str(x.onset, 300),
    durationValue: finite(x.durationValue),
    durationUnit: typeof x.durationUnit === 'string' && DURATION_UNITS_FA[x.durationUnit] ? x.durationUnit : '',
    character: str(x.character, 300),
    location: str(x.location, 300),
    radiation: str(x.radiation, 300),
    timing: str(x.timing, 300),
    severity: str(x.severity == null ? '' : String(x.severity), 100),
    aggravating: str(x.aggravating, 300),
    relieving: str(x.relieving, 300),
    associatedSymptoms: Array.isArray(x.associatedSymptoms)
      ? x.associatedSymptoms.map((s) => str(s, 200)).filter(Boolean).join('، ')
      : str(x.associatedSymptoms, 600),
  };
}

// clinicalNote از اجزای hpi — فقط خط‌های پُر، به‌ترتیب آکادمیک شرح حال.
function hpiLines(hpi) {
  const lines = [];
  if (hpi.onset) lines.push(`شروع: ${hpi.onset}`);
  if ((hpi.durationValue != null && hpi.durationValue !== 0) || hpi.durationUnit) {
    const unit = DURATION_UNITS_FA[hpi.durationUnit] || '';
    // durationValue=0 یعنی «مدتِ صفر» — بی‌معناست و خطِ «دوره: 0» نمی‌سازد
    // (مرور خلاف‌گر 2026-11-03، یافتهٔ ۷).
    lines.push(`دوره: ${hpi.durationValue != null && hpi.durationValue !== 0 ? `${hpi.durationValue}${unit ? ' ' : ''}` : ''}${unit}`);
  }
  if (hpi.character) lines.push(`کیفیت: ${hpi.character}`);
  if (hpi.location) lines.push(`محل: ${hpi.location}`);
  if (hpi.radiation) lines.push(`انتشار: ${hpi.radiation}`);
  if (hpi.timing) lines.push(`زمان‌بندی: ${hpi.timing}`);
  if (hpi.severity) lines.push(`شدت: ${hpi.severity}`);
  if (hpi.aggravating) lines.push(`عوامل تشدیدکننده: ${hpi.aggravating}`);
  if (hpi.relieving) lines.push(`عوامل تسکین‌دهنده: ${hpi.relieving}`);
  if (hpi.associatedSymptoms) lines.push(`علائم همراه: ${hpi.associatedSymptoms}`);
  return lines;
}

function normalizeHpDraft(data) {
  const d = data || {};
  const hpi = normalizeHpi(d.hpi);
  const composed = hpiLines(hpi).join('\n');
  const cappedList = (arr, each = 300, max = 20) =>
    (Array.isArray(arr) ? arr : []).map((s) => str(s, each)).filter(Boolean).slice(0, max);
  return {
    draft: {
      chiefComplaint: str(d.chiefComplaint, 500),
      clinicalNote: str(composed || d.clinicalNote, 10000),
      examFindings: str(d.examFindings, 10000),
      assessment: str(d.assessment, 2000),
      plan: str(d.plan, 2000),
      followUp: str(d.followUp, 1000),
    },
    flags: (Array.isArray(d.flags) ? d.flags : []).map((f) => str(f, 300)).filter(Boolean).slice(0, 10),
    extra: {
      hpi,
      pastMedicalHistory: cappedList(d.pastMedicalHistory),
      medications: cappedList(d.medications),
      allergies: cappedList(d.allergies),
      familyHistory: str(d.familyHistory, 2000),
      socialHistory: str(d.socialHistory, 2000),
      hospitalCourse: str(d.hospitalCourse, 4000),
      sourceGaps: cappedList(d.sourceGaps, 300, 8),
    },
  };
}

const SEVERITIES = new Set(['high', 'medium', 'low']);
function normalizeGaps(data) {
  const raw = Array.isArray(data?.gaps) ? data.gaps : [];
  return raw
    .map((g) => ({
      item: str(g?.item, 300),
      why: str(g?.why, 500),
      severity: SEVERITIES.has(g?.severity) ? g.severity : 'low',
      evidence: str(g?.evidence, 500),
    }))
    .filter((g) => g.item)
    .slice(0, 15);
}

// نرمال‌سازی خروجی مرور آزمایش — همان دکترین gaps: شدت فقط از فهرست مجاز
// (وگرنه low)، سقف‌های نویسه‌ای، و هر سه آرایه حداکثر ۶ مورد (همان سقفی
// که پرامپت از مدل می‌خواهد — نرمال‌ساز به حرف مدل اعتماد نمی‌کند).
function normalizeLabReview(data) {
  const d = data || {};
  const clean = (arr) => (Array.isArray(arr) ? arr : []).map((s) => str(s, 300)).filter(Boolean).slice(0, 6);
  return {
    summary: str(d.summary, 2000),
    findings: (Array.isArray(d.findings) ? d.findings : [])
      .map((f) => ({
        item: str(f?.item, 300),
        severity: SEVERITIES.has(f?.severity) ? f.severity : 'low',
        why: str(f?.why, 500),
      }))
      .filter((f) => f.item)
      .slice(0, 6),
    suggestions: clean(d.suggestions),
    missing: clean(d.missing),
  };
}

// وضعیت پیکربندی برای بنر UI — بدون کلید، با هاست/مدل/سیاست حذف هویت.
router.get('/status', requireModule('assistant', 'view'), (req, res) => {
  res.json({ ...assistantConfig(), promptVersion: PROMPT_VERSION });
});

// ۱) شرح‌حال‌ساز. متن سند بیمارستان (که ممکن است هویت بیمار یا حتی بیماران
// دیگر داخلش باشد) ابتدا از redact می‌گذرد؛ سپس تماس؛ سپس نرمال‌سازی؛
// سپس ledger. هیچ نوشتنی در DB انجام نمی‌شود.
// patientId اختیاری (ممیزی 2026-11-01، یافتهٔ ۱): وقتی پیش‌نویس برای
// پروندهٔ مشخصی ساخته می‌شود، نام همان بیمار هم از متن حذف می‌شود و
// patient_id در ledger ثبت می‌گردد — بدون آن، حذف نام به تشخیصِ نام در
// متنِ آزاد وابسته است که نمی‌سراید.
router.post(
  '/hp-draft',
  requireModule('assistant', 'edit'),
  ah(async (req, res) => {
    const b = req.body || {};
    const unknown = Object.keys(b).filter((k) => k !== 'text' && k !== 'patientId');
    if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
    const text = String(b.text ?? '').trim();
    if (text.length < 50) return res.status(400).json({ error: 'متن سند را کامل‌تر بفرستید (حداقل ۵۰ نویسه).' });
    if (text.length > 20000) return res.status(400).json({ error: 'متن سند نباید بیشتر از ۲۰۰۰۰ نویسه باشد.' });

    // نام بیمارِ مقصد (اگر داده شد) با همان گیت‌های همتاهای بالینی.
    let known = {};
    let patientId = null;
    if (b.patientId !== undefined && b.patientId !== null) {
      patientId = Number(b.patientId);
      if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'بیمار را انتخاب کنید.' });
      const patient = patientRef(patientId);
      if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
      if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });
      known = { name: patient.name };
    }

    const red = redactIdentifiers(text, known);
    const started = Date.now();
    const base = { kind: KINDS.hp_draft, userId: req.user.id, patientId, promptVersion: PROMPT_VERSION, providerHost: assistantConfig().providerHost };
    try {
      const out = await chatJson(hpDraftMessages(red.text));
      const { draft, flags, extra } = normalizeHpDraft(out.data);
      logAssistant({
        ...base, model: out.model, status: 'ok', durationMs: Date.now() - started,
        inputChars: red.text.length, outputChars: JSON.stringify(out.data).length,
      });
      res.json({ draft, flags, extra, redaction: red.removed, meta: { model: out.model, promptVersion: PROMPT_VERSION } });
    } catch (e) {
      if (e instanceof ProviderError) {
        logAssistant({ ...base, status: 'error', errorKind: e.kind, durationMs: Date.now() - started, inputChars: red.text.length });
        return res.status(503).json({ error: providerMessage(e) });
      }
      throw e;
    }
  })
);

// خلاصهٔ بالینیِ بی‌هویت بیمار برای checklist-gaps: فقط سن/جنس + سابقه‌ها؛
// نام/کدملی/تلفن/نشانی هرگز ساخته نمی‌شوند، چه برسد به ارسال.
function patientClinicalSummary(patientId) {
  const parts = [];
  const p = patientDemographics(patientId);
  let line = 'بیمار';
  if (p) {
    if (p.sex) line += `، ${p.sex}`;
    if (p.birth_date) {
      const y = Number(String(p.birth_date).slice(0, 4));
      if (y > 1900 && y <= new Date().getFullYear()) line += `، ${new Date().getFullYear() - y} ساله (تقریبی)`;
    }
  }
  parts.push(line);

  for (const [table, label] of [
    ['patient_conditions', 'سابقهٔ بیماری‌ها'],
    ['patient_allergies', 'حساسیت‌ها'],
    ['patient_medications', 'داروهای فعلی'],
  ]) {
    const rows = listHistoryValues(table, patientId);
    if (rows.length > 0) parts.push(`${label}: ${rows.map((r) => r.value).join('، ')}`);
  }

  // شرح‌حال ساختاریافته — کل JSON فشرده می‌شود (بزرگ‌ترین جزء، بریده می‌شود).
  const mh = medicalHistoryRow(patientId);
  if (mh) parts.push(`شرح‌حال ساختاریافته: ${String(mh.data).slice(0, 4000)}`);

  const encounters = listRecentEncounters(patientId);
  for (const e of encounters) {
    parts.push(
      `ویزیت ${e.encounter_date}: شکایت «${e.chief_complaint || ''}» ارزیابی «${e.assessment || ''}» برنامه «${e.plan || ''}» پیگیری «${e.follow_up || ''}»`
    );
  }
  return parts.filter(Boolean);
}

// ۲) شکاف‌های چک‌لیست — خواندن پرونده با patientScope + آیتم‌های دانشِ خودِ
// کاربر؛ خروجی فقط پیشنهاد است.
router.post(
  '/checklist-gaps',
  requireModule('assistant', 'edit'),
  ah(async (req, res) => {
    const b = req.body || {};
    const unknown = Object.keys(b).filter((k) => k !== 'patientId' && k !== 'itemIds');
    if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
    const patientId = Number(b.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'بیمار را انتخاب کنید.' });
    const patient = patientRef(patientId);
    if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
    if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });

    const itemIds = Array.isArray(b.itemIds)
      ? b.itemIds.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0).slice(0, 8)
      : [];
    if (itemIds.length === 0) return res.status(400).json({ error: 'حداقل یک مطلب از کتابچهٔ دانش انتخاب کنید.' });
    const items = knowledgeItemTexts(req.user.id, itemIds);
    if (items.length === 0) return res.status(400).json({ error: 'مطلب دانش معتبری از کتابچهٔ شما یافت نشد.' });

    // خلاصهٔ بالینی + مراجع، هر دو بی‌هویت (نام بیمار هم صریحاً حذف می‌شود).
    const summaryParts = patientClinicalSummary(patientId);
    const referenceParts = items.map((it) => `«${it.title}»\n${it.text}`);
    const red = redactAll([...summaryParts, ...referenceParts], { name: patient.name });

    const started = Date.now();
    const base = {
      kind: KINDS.checklist_gaps, userId: req.user.id, patientId, promptVersion: PROMPT_VERSION,
      providerHost: assistantConfig().providerHost,
    };
    try {
      const out = await chatJson(
        checklistGapsMessages({
          patientSummary: red.texts.slice(0, summaryParts.length).join('\n'),
          checklistText: red.texts.slice(summaryParts.length).join('\n\n'),
        })
      );
      const gaps = normalizeGaps(out.data);
      logAssistant({
        ...base, model: out.model, status: 'ok', durationMs: Date.now() - started,
        inputChars: red.texts.join('').length, outputChars: JSON.stringify(out.data).length,
      });
      res.json({
        gaps, redaction: red.removed, items: items.map((it) => ({ id: it.itemId, title: it.title })),
        meta: { model: out.model, promptVersion: PROMPT_VERSION },
      });
    } catch (e) {
      if (e instanceof ProviderError) {
        logAssistant({ ...base, status: 'error', errorKind: e.kind, durationMs: Date.now() - started, inputChars: red.texts.join('').length });
        return res.status(503).json({ error: providerMessage(e) });
      }
      throw e;
    }
  })
);

// ۳) پرس‌وپاسخ از کتابچهٔ دانش — بازیابی scope کاربر + پاسخ مستند.
router.post(
  '/knowledge-ask',
  requireModule('assistant', 'edit'),
  ah(async (req, res) => {
    const b = req.body || {};
    const unknown = Object.keys(b).filter((k) => k !== 'question');
    if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
    const question = String(b.question ?? '').trim();
    if (question.length < 3) return res.status(400).json({ error: 'سوال را کامل‌تر بنویسید.' });
    if (question.length > 500) return res.status(400).json({ error: 'سوال نباید بیشتر از ۵۰۰ نویسه باشد.' });

    const { snippets, mode } = searchKnowledge(req.user.id, question, 6);
    const base = {
      kind: KINDS.knowledge_ask, userId: req.user.id, promptVersion: PROMPT_VERSION,
      providerHost: assistantConfig().providerHost,
    };

    if (snippets.length === 0) {
      // بدون تماس خروجی — سوال فقط در همین‌جا می‌ماند و ردیف ok با خروجی صفر
      // ثبت می‌شود تا «چرا جواب نداد» در ledger قابل فهم باشد.
      logAssistant({ ...base, model: '', status: 'ok', durationMs: 0, inputChars: question.length, outputChars: 0 });
      return res.json({
        answer: '',
        citations: [],
        missing: 'در کتابچهٔ دانش شما مطلب مرتبطی یافت نشد؛ ابتدا مطلب/منبع مرتبط را ثبت کنید.',
        mode,
        meta: { model: '', promptVersion: PROMPT_VERSION },
      });
    }

    const snippetsText = snippets
      .map((s, i) => `[${i + 1}] «${s.title}»${s.sources.length ? ` (منابع: ${s.sources.join('؛ ')})` : ''}\n${s.text}`)
      .join('\n\n');

    const started = Date.now();
    try {
      const out = await chatJson(knowledgeAskMessages({ question, snippetsText }));
      const answer = str(out.data?.answer, 4000);
      const missing = str(out.data?.missing, 300);
      const citedIdx = (Array.isArray(out.data?.citations) ? out.data?.citations : [])
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= snippets.length)
        .slice(0, 8);
      const citations = [...new Set(citedIdx)].map((n) => {
        const s = snippets[n - 1];
        return { itemId: s.itemId, title: s.title, sources: s.sources };
      });
      logAssistant({
        ...base, model: out.model, status: 'ok', durationMs: Date.now() - started,
        inputChars: question.length + snippetsText.length, outputChars: JSON.stringify(out.data).length,
      });
      res.json({ answer, citations, missing, mode, meta: { model: out.model, promptVersion: PROMPT_VERSION } });
    } catch (e) {
      if (e instanceof ProviderError) {
        logAssistant({ ...base, status: 'error', errorKind: e.kind, durationMs: Date.now() - started, inputChars: question.length + snippetsText.length });
        return res.status(503).json({ error: providerMessage(e) });
      }
      throw e;
    }
  })
);

// خط روندِ یک شاخص برای پرامپت مرور آزمایش: «عنوان (واحد): تاریخ=مقدار
// [مرجع low–high]▲/▼؛ …» — همهٔ نقاط، صعودی بر اساس تاریخ. نشانهٔ ▲/▼/⚠
// فقط روی نقطه‌ای می‌نشیند که خودِ پزشک is_abnormal زده (پرچم دستی،
// دکترین ۰۳۳ §5: نرم‌افزار از مقایسهٔ عدد با دامنه، غیرطبیعی بودن
// استنباط نمی‌کند)؛ جهت ▲/▼ صرفاً روایتِ همان عددِ ثبت‌شده در برابر
// دامنهٔ چاپ‌شدهٔ آزمایشگاه است، نه قضاوتی تازه. ⚠ یعنی پرچم دستی هست
// ولی دامنه‌ای برای سنجش جهت نداریم.
function trendLine(trend) {
  const points = [...trend.points].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.resultId - b.resultId));
  const rendered = points
    .map((p) => {
      let ref = '';
      if (p.refLow != null && p.refHigh != null) ref = ` [مرجع ${p.refLow}–${p.refHigh}]`;
      else if (p.refLow != null) ref = ` [مرجع ≥${p.refLow}]`;
      else if (p.refHigh != null) ref = ` [مرجع ≤${p.refHigh}]`;
      let flag = '';
      if (p.isAbnormal) {
        if (p.refHigh != null && p.valueNum > p.refHigh) flag = '▲';
        else if (p.refLow != null && p.valueNum < p.refLow) flag = '▼';
        else flag = '⚠';
      }
      return `${p.date}=${p.valueNum}${ref}${flag}`;
    })
    .join('؛ ');
  return `«${trend.title}${trend.unit ? ` (${trend.unit})` : ''}: ${rendered}»`;
}

// ۴) مرور روند آزمایش‌ها (033) — خواندن روند عددی بیمار با همان
// patientScope ماژول‌های بالینی؛ خطوط روند از مسیر بی‌هویت به ارائه‌دهنده
// می‌روند و پاسخ فقط «پیشنهاد بررسی» برای چشم پزشک است، نه تصمیم. بیمارِ
// بدون نتیجهٔ عددی تماس خروجی ندارد (آینهٔ شاخهٔ بدون-قطعهٔ knowledge-ask).
router.post(
  '/lab-review',
  requireModule('assistant', 'edit'),
  ah(async (req, res) => {
    const b = req.body || {};
    const unknown = Object.keys(b).filter((k) => k !== 'patientId');
    if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
    const patientId = Number(b.patientId);
    if (!Number.isInteger(patientId) || patientId <= 0) return res.status(400).json({ error: 'بیمار را انتخاب کنید.' });
    const patient = patientRef(patientId);
    if (!patient) return res.status(404).json({ error: 'بیمار یافت نشد.' });
    if (!inPatientScope(req.user.id, patientId)) return res.status(403).json({ error: SCOPE_DENIED });

    const trends = trendSeriesForPatient(patientId);
    const base = {
      kind: KINDS.lab_review, userId: req.user.id, patientId, promptVersion: PROMPT_VERSION,
      providerHost: assistantConfig().providerHost,
    };

    if (trends.length === 0) {
      // بدون تماس خروجی — ردیف ok با ورودی صفر ثبت می‌شود تا «چرا خالی»
      // در ledger قابل فهم باشد (الگوی knowledge-ask بدون قطعه).
      logAssistant({ ...base, model: '', status: 'ok', durationMs: 0, inputChars: 0, outputChars: 0 });
      return res.json({
        summary: '', findings: [], suggestions: [], missing: [], empty: true,
        meta: { model: '', promptVersion: PROMPT_VERSION },
      });
    }

    const trendsText = trends.map(trendLine).join('\n');
    // متن روند به‌طور معمول نام بیمار را ندارد (عنوان/واحد/عدد است)؛ با این
    // حال طبق دکترین، کلِ متن مثل بقیهٔ مسیرها از redact با نام بیمار
    // می‌گذرد — دفاع در عمق و یکسان‌بودن قرارداد لایهٔ assistant.
    const red = redactAll([trendsText], { name: patient.name });

    const started = Date.now();
    try {
      const out = await chatJson(labReviewMessages({ trendsText: red.texts[0] }));
      const { summary, findings, suggestions, missing } = normalizeLabReview(out.data);
      logAssistant({
        ...base, model: out.model, status: 'ok', durationMs: Date.now() - started,
        inputChars: red.texts.join('').length, outputChars: JSON.stringify(out.data).length,
      });
      res.json({
        summary, findings, suggestions, missing, empty: false, redaction: red.removed,
        meta: { model: out.model, promptVersion: PROMPT_VERSION },
      });
    } catch (e) {
      if (e instanceof ProviderError) {
        logAssistant({ ...base, status: 'error', errorKind: e.kind, durationMs: Date.now() - started, inputChars: red.texts.join('').length });
        return res.status(503).json({ error: providerMessage(e) });
      }
      throw e;
    }
  })
);

// ۵) تبدیل گفتار به متن (STT — Groq Whisper از طریق provider). ورودی،
// فایل صدای ضبط‌شده در مرورگر (multipart) است؛ خروجی فقط متن است و هیچ
// جدولی نوشته نمی‌شود — پزشک متن را خودش جایی می‌گذارد که می‌خواهد.
// برخلاف سه مسیر متنِ بالینی، اینجا redact قبل از ارسال ممکن نیست (صوت
// خام است) — شفافیت با افشای صریح سمت کلاینت (DictateButton) و ردیف
// ledger این تماس تأمین می‌شود؛ همان «کم‌هویت صادقانه» با رسانهٔ جدید.
//
// ledger: یک ردیف kind 'stt' (پنجمین مقدار CHECK — migration 043).
// inputChars=0 عمدی است: صوت نویسه ندارد؛ تنها outputChars (طول رونوشت)
// ثبت می‌شود — هیچ صوت/متن PHI هرگز در لاگ نمی‌نشیند.
//
// آپلود: multer با memoryStorage (همان الگوی patients/files — هیچ بایتی
// روی دیسک نمی‌نشیند)، سقف ۲۰MB، و پذیرش هم mime هم پسوند (بریدن
// هرکدام کافی است برای رد؛ پارامتر codecs از MediaRecorder کنده می‌شود).

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase().split(';')[0].trim();
    if (!AUDIO_MIME_EXT[mime]) {
      return cb(new Error('فقط صدای WebM/OGG/WAV/MP3/MP4/M4A پذیرفته می‌شود.'));
    }
    const extMatch = String(file.originalname || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    const known = Object.values(AUDIO_MIME_EXT);
    if (extMatch && !known.includes(extMatch[1])) {
      return cb(new Error('پسوند فایل صوتی پذیرفته نمی‌شود.'));
    }
    cb(null, true);
  },
});

router.post(
  '/transcribe',
  requireModule('assistant', 'edit'),
  (req, res, next) => {
    // ردِ multer (حجم/نوع) پیش از هر تماس خروجی است — ردیف ledger ندارد
    // (همان قرارداد ۴۰۰های اعتبارسنجی مسیرهای دیگر).
    audioUpload.single('file')(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({ error: 'حجم فایل صوتی نباید بیشتر از ۲۰ مگابایت باشد (حداکثر ۶۰ ثانیه ضبط کافی است).' });
        }
        return res.status(400).json({ error: err.message });
      }
      ah(async () => {
        const file = req.file;
        if (!file || !file.buffer || file.buffer.length === 0) {
          return res.status(400).json({ error: 'فایل صوتی را بفرستید.' });
        }
        const base = {
          kind: KINDS.stt, userId: req.user.id, patientId: null, promptVersion: '',
          providerHost: assistantConfig().providerHost,
        };
        const started = Date.now();
        try {
          const out = await transcribeAudio({ buffer: file.buffer, mimeType: file.mimetype });
          logAssistant({
            ...base, model: sttModel(), status: 'ok', durationMs: Date.now() - started,
            inputChars: 0, outputChars: out.text.length,
          });
          res.json({ text: out.text });
        } catch (e) {
          if (e instanceof ProviderError) {
            logAssistant({ ...base, status: 'error', errorKind: e.kind, durationMs: Date.now() - started, inputChars: 0 });
            return res.status(503).json({ error: providerMessage(e) });
          }
          throw e;
        }
      })(req, res, next);
    });
  }
);

// ۶) راستی‌آزمایی مطلب کتابخانهٔ دانش (2026-11-08؛ پرامپت همگانی PROMPT_VERSION — از 2026-11-09.1،
// ششمین kind دفترچه — migration 044). مطلب به ادعاهای اتمی شکسته می‌شود،
// مدل برای هر ادعا «حکم مقدماتی» می‌دهد و verifySources.js همان ادعا را به
// مقاله‌های زندهٔ PubMed و پیوندهای مرجع وصل می‌کند — داوری نهایی با چشم
// پزشک است. دکترین «کپی ممنوع»: از هیچ منبعی متنی برنمی‌گردد؛ فقط فرادادهٔ
// کتاب‌شناختی مقاله (عنوان/سال/PMID) و نشانی‌های جستجو.
//
// خواندن مطلب با findItemRow از knowledge/queries.js — نه retrieval.js:
// پوشش همان قاعدهٔ خواندن کتابخانه است (خودِ کاربر + scope='clinic'؛ شخصیِ
// کاربر دیگر → null → 404، بدون افشای وجود)، اما برخلاف بازیابی، آیتمِ
// آرشیوشده هم معتبر است — راستی‌آزمایی ممکن است دقیقاً دربارهٔ مطلب قدیمی
// باشد. آرشیو وضعیت نمایش است، نه خلع اعتبار محتوا؛ خواندن روی current
// version انجام می‌شود (نسخهٔ جاری همان چیزی است که پزشک می‌بیند).
//
// ledger: ردیف kind 'verify' با patient_id همیشه NULL — کتابخانهٔ دانش
// دادهٔ بیمار ندارد (کامنت knowledge/routes.js).

// متن آیتم برای پرامپت: بدنهٔ آزاد + بخش‌های ساختاریافتهٔ content به ترتیب
// (عنوان بخش، متن آزاد، برچسب/توضیح موارد، شرط/اقدام شاخه‌ها، برچسب گره/یال
// فلوچارت). آینهٔ contentToText خصوصیِ retrieval.js است (همان قرارداد JSON)،
// اما پیمایش طرح‌واره‌آگاه است: contentSchema.js شکل بخش‌ها را تثبیت کرده،
// پس حفظ ترتیب و مرز بخش‌ها برای «شکستن به ادعا» ارزش دارد و «همهٔ رشته‌های
// درخت در یک خط» (رفتار retrieval برای قطعهٔ جستجو) اینجا عمداً تکرار نمی‌شود.
function verifyItemText(row) {
  let sections;
  try {
    sections = JSON.parse(row.content || '[]');
  } catch {
    sections = [];
  }
  if (!Array.isArray(sections)) sections = [];
  const out = [];
  for (const s of sections) {
    if (!s || typeof s !== 'object') continue;
    if (typeof s.title === 'string' && s.title.trim()) out.push(s.title.trim());
    if (typeof s.text === 'string' && s.text.trim()) out.push(s.text.trim());
    for (const it of Array.isArray(s.items) ? s.items : []) {
      if (!it || typeof it !== 'object') continue;
      const label = typeof it.label === 'string' ? it.label : '';
      const detail = typeof it.detail === 'string' && it.detail.trim() ? ` — ${it.detail.trim()}` : '';
      if (label.trim()) out.push(`${label}${detail}`);
    }
    for (const br of Array.isArray(s.branches) ? s.branches : []) {
      if (!br || typeof br !== 'object') continue;
      if (br.when || br.then) out.push(`اگر ${br.when || '…'} آنگاه ${br.then || '…'}`);
    }
    for (const n of Array.isArray(s.nodes) ? s.nodes : []) {
      if (n && typeof n.label === 'string' && n.label.trim()) out.push(n.label.trim());
    }
    for (const e of Array.isArray(s.edges) ? s.edges : []) {
      if (e && typeof e.label === 'string' && e.label.trim()) out.push(e.label.trim());
    }
  }
  return [row.body || '', ...out].filter((x) => String(x).trim()).join('\n');
}

const VERIFY_VERDICTS = new Set(['supported', 'uncertain', 'conflicting']);

// نرمال‌سازی خروجی راستی‌آزمایی — همان دکترین سقف‌های بالا: نرمال‌ساز به
// حرف مدل اعتماد نمی‌کند. verdict فقط از فهرست مجاز؛ ادعای بدون متن یا با
// حکم نامعتبر کلاً دور ریخته می‌شود (حکمِ جعل‌شده بدتر از حکمِ غایب است)؛
// حداکثر ۱۵ ادعا (سقف پرامپت)؛ searchTerms فقط کلیدواژهٔ انگلیسیِ پاک‌شده
// می‌گذرد (cleanSearchTerms در verifySources — همان چیزی که به NCBI می‌رود).
function normalizeVerifyClaims(data) {
  const raw = Array.isArray(data?.claims) ? data.claims : [];
  return raw
    .map((c) => ({
      text: str(c?.text, 600),
      verdict: VERIFY_VERDICTS.has(c?.verdict) ? c.verdict : '',
      reasoning: str(c?.reasoning, 600),
      searchTerms: cleanSearchTerms(c?.searchTerms),
    }))
    .filter((c) => c.text && c.verdict)
    .slice(0, 15);
}

router.post(
  '/verify-note',
  requireModule('assistant', 'edit'),
  ah(async (req, res) => {
    const b = req.body || {};
    const unknown = Object.keys(b).filter((k) => k !== 'itemId');
    if (unknown.length > 0) return res.status(400).json({ error: `فیلد ناشناخته: ${unknown[0]}` });
    const itemId = Number(b.itemId);
    if (!Number.isInteger(itemId) || itemId <= 0) return res.status(400).json({ error: 'مطلب را انتخاب کنید.' });

    const row = findItemRow(itemId, req.user.id);
    if (!row) return res.status(404).json({ error: 'مطلب یافت نشد.' });

    const title = String(row.title || '').trim() || '(بدون عنوان)';
    // همان عارضهٔ شناخته‌شدهٔ redact (ممیزی 2026-11-01): رشتهٔ رقمیِ پیوستهٔ
    // ۸-۱۰رقمی (و شماره‌های جدادهندار) به جانگهدار تبدیل می‌شود — در متن دانش
    // یعنی تاریخ ISO (مثل 2026-11-08) هم «کد ملی حذف شد» می‌گیرد. برای این
    // قابلیت پذیرفتنی است: عددِ هویتیِ نادرست از رفتن به ارائه‌دهندهٔ ابری
    // بدتر است و ادعاهای تاریخ‌دار از خودِ مطلب (که بی‌هویت به کلاینت
    // برمی‌گردد) قابل بازخوانی‌اند.
    const red = redactIdentifiers(verifyItemText(row));

    const base = {
      kind: KINDS.verify, userId: req.user.id, patientId: null, promptVersion: PROMPT_VERSION,
      providerHost: assistantConfig().providerHost,
    };
    const started = Date.now();
    try {
      const out = await chatJson(verifyMessages({ title, text: red.text }));
      const claims = normalizeVerifyClaims(out.data);
      // غنی‌سازی fail-open است: articles==null یعنی PubMed در دسترس نبود و
      // همان ادعا با پیوندها برمی‌گردد — شکست غنی‌سازی هرگز درخواست را
      // نمی‌شکند (برخلاف تماس مدل که 503 می‌شود).
      const enriched = await enrichClaims(claims);
      logAssistant({
        ...base, model: out.model, status: 'ok', durationMs: Date.now() - started,
        inputChars: red.text.length, outputChars: JSON.stringify(out.data).length,
      });
      res.json({
        claims: enriched,
        redaction: red.removed,
        meta: { model: out.model, promptVersion: PROMPT_VERSION },
      });
    } catch (e) {
      if (e instanceof ProviderError) {
        logAssistant({ ...base, status: 'error', errorKind: e.kind, durationMs: Date.now() - started, inputChars: red.text.length });
        return res.status(503).json({ error: providerMessage(e) });
      }
      throw e;
    }
  })
);

export default router;
