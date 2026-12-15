#!/usr/bin/env node
// M14 (PWA) — تولید آیکون‌های PWA بدون هیچ وابستگی جدید.
// Hand-rolled PNG encoder (Node ships zlib; CRC32 like backend/src/utils/xlsx.js
// and the sampleData.js PNG writer): signature + IHDR + IDAT (filter byte 0 per
// scanline, RGBA 8-bit) + IEND, every chunk CRC'd.
//
// آیکون‌ها «قابل تعویض» هستند: اگر روزی لوگوی واقعی مطب آماده شد، کافی است
// فایل‌هایی با همین نام‌ها را در public/icons/ بگذارید و دوباره build بگیرید —
// این اسکریپت را دوباره اجرا نکنید (فایل‌ها را بازنویسی می‌کند).
// The generated art is a placeholder: rounded-rect in the brand color (read
// LIVE from src/styles/theme.css :root — light theme, so a retheme regenerates)
// with a white medical cross (two centered chamfered bars — the chamfer is the
// cheap "rounded feel"). Maskable keeps the same cross at ~78% on a full-bleed
// brand canvas (Android mask safe-zone).
//
// اجرا: node scripts/gen-pwa-icons.mjs  (از داخل frontend/)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.join(__dirname, '..');
const outDir = path.join(frontendDir, 'public', 'icons');

// --- رنگ برند از خود theme.css خوانده می‌شود (اولین --primary = :root تم روشن) ---
function readPrimaryHex() {
  const css = fs.readFileSync(path.join(frontendDir, 'src', 'styles', 'theme.css'), 'utf8');
  const m = css.match(/--primary:\s*(#[0-9a-fA-F]{6})\s*;/);
  if (!m) throw new Error('hex رنگ --primary در src/styles/theme.css پیدا نشد.');
  return m[1];
}

function hexToRgb(hex) {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

// --- PNG chunks (same CRC32 model as backend/src/utils/xlsx.js) ---------------
const CRC_TABLE = (() => {
  const t = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

function encodePng(size, rgba) {
  // هر خط اسکن یک بایت فیلتر 0 (None) می‌گیرد — ساده و کافی برای آیکون.
  const raw = Buffer.alloc((size * 4 + 1) * size);
  let p = 0;
  for (let y = 0; y < size; y++) {
    raw[p++] = 0;
    for (let x = 0; x < size * 4; x++) raw[p++] = rgba[y * size * 4 + x];
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- نقاشی مستر ۱۰۲۴ (rounded-rect برند + صلیب سفید) --------------------------
const MASTER = 1024;

// داخل مستطیل‌گرد؟ (فاصلهٔ نقطه تا نزدیک‌ترین «مرکز گوشه» باید ≤ شعاع باشد)
function inRoundedRect(px, py, x0, y0, x1, y1, r) {
  if (px < x0 || px > x1 || py < y0 || py > y1) return false;
  const cx = Math.min(Math.max(px, x0 + r), x1 - r);
  const cy = Math.min(Math.max(py, y0 + r), y1 - r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

// داخل مستطیل با گوشه‌های پخ‌دار (chamfer ۴۵ درجه — حس گردی ارزان)
function inChamferedRect(px, py, b, c) {
  if (px < b.x0 || px > b.x1 || py < b.y0 || py > b.y1) return false;
  const dx = Math.min(px - b.x0, b.x1 - px);
  const dy = Math.min(py - b.y0, b.y1 - py);
  return !(dx < c && dy < c && dx + dy < c);
}

function paintMaster(brand, { crossScale = 1, fullBleed = false } = {}) {
  const s = MASTER;
  const buf = new Uint8Array(s * s * 4);
  const half = s / 2;
  const radius = s * 0.225; // گوشهٔ گرد پس‌زمینه
  // هندسهٔ صلیب: دو بازوی عمود بر مرکز، پخ‌دار
  const arm = s * 0.235 * crossScale;
  const len = s * 0.66 * crossScale;
  const cham = s * 0.06 * crossScale;
  const vBar = { x0: half - arm / 2, x1: half + arm / 2, y0: half - len / 2, y1: half + len / 2 };
  const hBar = { x0: half - len / 2, x1: half + len / 2, y0: half - arm / 2, y1: half + arm / 2 };

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const cross = inChamferedRect(px, py, vBar, cham) || inChamferedRect(px, py, hBar, cham);
      const bg = fullBleed || inRoundedRect(px, py, 0.5, 0.5, s - 0.5, s - 0.5, radius);
      const i = (y * s + x) * 4;
      if (cross) {
        buf[i] = 255; buf[i + 1] = 255; buf[i + 2] = 255; buf[i + 3] = 255;
      } else if (bg) {
        buf[i] = brand[0]; buf[i + 1] = brand[1]; buf[i + 2] = brand[2]; buf[i + 3] = 255;
      } else {
        // بیرون شکل: RGB برند با آلفای صفر تا لبه‌ها در کوچک‌سازی به رنگ برند
        // بلند شوند نه به سیاه (میانگین پیش‌ضرب‌شده در downscale).
        buf[i] = brand[0]; buf[i + 1] = brand[1]; buf[i + 2] = brand[2]; buf[i + 3] = 0;
      }
    }
  }
  return buf;
}

// --- کوچک‌سازی با box-filter (میانگین ناحیه‌ای، پیش‌ضرب بر آلفا) ----------------
function downscale(src, srcSize, dstSize) {
  const out = new Uint8Array(dstSize * dstSize * 4);
  const scale = srcSize / dstSize;
  for (let dy = 0; dy < dstSize; dy++) {
    const sy0 = dy * scale;
    const sy1 = sy0 + scale;
    for (let dx = 0; dx < dstSize; dx++) {
      const sx0 = dx * scale;
      const sx1 = sx0 + scale;
      let rA = 0, gA = 0, bA = 0, aA = 0, wA = 0;
      for (let sy = Math.floor(sy0); sy < Math.min(Math.ceil(sy1), srcSize); sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        for (let sx = Math.floor(sx0); sx < Math.min(Math.ceil(sx1), srcSize); sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const i = (sy * srcSize + sx) * 4;
          const a = src[i + 3] / 255;
          rA += src[i] * a * w;
          gA += src[i + 1] * a * w;
          bA += src[i + 2] * a * w;
          aA += a * w;
          wA += w;
        }
      }
      const o = (dy * dstSize + dx) * 4;
      const a = wA > 0 ? aA / wA : 0;
      out[o + 3] = Math.round(a * 255);
      if (a > 0) {
        out[o] = Math.min(255, Math.round(rA / wA / a));
        out[o + 1] = Math.min(255, Math.round(gA / wA / a));
        out[o + 2] = Math.min(255, Math.round(bA / wA / a));
      } else {
        out[o] = src[(Math.floor(sy0) * srcSize + Math.floor(sx0)) * 4];
        out[o + 1] = src[(Math.floor(sy0) * srcSize + Math.floor(sx0)) * 4 + 1];
        out[o + 2] = src[(Math.floor(sy0) * srcSize + Math.floor(sx0)) * 4 + 2];
      }
    }
  }
  return out;
}

// --- اجرا ----------------------------------------------------------------------
const brandHex = readPrimaryHex();
const brand = hexToRgb(brandHex);
console.log(`--primary از theme.css: ${brandHex} → آیکون‌ها با همین رنگ ساخته می‌شوند.`);

const plainMaster = paintMaster(brand); // پس‌زمینهٔ مستطیل‌گرد
const maskableMaster = paintMaster(brand, { crossScale: 0.78, fullBleed: true }); // ناحیهٔ امن ماسک

const targets = [
  { file: 'icon-192.png', size: 192, master: plainMaster },
  { file: 'icon-512.png', size: 512, master: plainMaster },
  { file: 'maskable-512.png', size: 512, master: maskableMaster },
  { file: 'apple-touch-icon.png', size: 180, master: plainMaster },
  { file: 'favicon-32.png', size: 32, master: plainMaster },
];

fs.mkdirSync(outDir, { recursive: true });
for (const t of targets) {
  const png = encodePng(t.size, downscale(t.master, MASTER, t.size));
  fs.writeFileSync(path.join(outDir, t.file), png);
  console.log(`${t.file.padEnd(22)} ${t.size}x${t.size}  ${png.length.toLocaleString('en-US')} bytes`);
}
console.log(`نوشته شد در ${path.relative(frontendDir, outDir)} — قابل تعویض با لوگوی واقعی (همین نام‌ها، بدون اجرای دوبارهٔ اسکریپت).`);
