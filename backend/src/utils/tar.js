import fs from 'node:fs';
import { once } from 'node:events';

// Minimal streaming tar (ustar) reader/writer.
//
// tar rather than zip because it is strictly sequential: entries can be written
// to a socket and read back from a file without ever holding the archive — or
// even one whole large member — in memory, and without zip's central directory.
// Any standard tool (tar, 7-Zip, WinRAR) can open the result, so a backup stays
// recoverable by hand even if this app is gone.
//
// Per-entry compression is deliberately NOT part of the container: the caller
// decides what to compress (see routes/backup.js — the database is gzipped, the
// already-compressed X-rays are stored raw).

const BLOCK = 512;
const NAME_MAX = 100; // ustar name field; we never generate longer paths

// tar stores numbers as zero-padded octal with a trailing NUL.
function octal(value, len) {
  return value.toString(8).padStart(len - 1, '0') + '\0';
}

export function tarHeader(name, size, mtimeSec) {
  const nameBuf = Buffer.from(name, 'utf8');
  if (nameBuf.length > NAME_MAX) throw new Error(`tar: entry name too long (${nameBuf.length} > ${NAME_MAX}): ${name}`);

  const buf = Buffer.alloc(BLOCK);
  nameBuf.copy(buf, 0);
  buf.write(octal(0o644, 8), 100); // mode
  buf.write(octal(0, 8), 108); // uid
  buf.write(octal(0, 8), 116); // gid
  buf.write(octal(size, 12), 124);
  buf.write(octal(Math.floor(mtimeSec), 12), 136);
  buf.write('        ', 148); // checksum is computed with this field as spaces
  buf.write('0', 156); // typeflag: regular file
  buf.write('ustar\0', 257);
  buf.write('00', 263);

  let sum = 0;
  for (const b of buf) sum += b;
  buf.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return buf;
}

// Content is padded out to a whole number of 512-byte blocks.
function padding(size) {
  const rem = size % BLOCK;
  return rem === 0 ? 0 : BLOCK - rem;
}

async function write(stream, buf) {
  // Respect backpressure: without this a fast disk would outrun a slow network
  // and buffer the whole archive in the socket's write queue — the exact memory
  // blowup this format exists to avoid.
  if (!stream.write(buf)) await once(stream, 'drain');
}

// --- writing ---

export async function writeBuffer(stream, name, buffer, mtimeSec = Date.now() / 1000) {
  await write(stream, tarHeader(name, buffer.length, mtimeSec));
  await write(stream, buffer);
  const pad = padding(buffer.length);
  if (pad) await write(stream, Buffer.alloc(pad));
}

// Copy a file from disk into the archive without loading it: the size comes from
// stat() and the bytes are piped through in chunks.
export async function writeFile(stream, name, filePath, chunkSize = 1024 * 1024) {
  const stat = await fs.promises.stat(filePath);
  await write(stream, tarHeader(name, stat.size, stat.mtimeMs / 1000));

  const fh = await fs.promises.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(chunkSize);
    let written = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, chunkSize, null);
      if (bytesRead === 0) break;
      await write(stream, buf.subarray(0, bytesRead));
      written += bytesRead;
    }
    // A file that changed size mid-copy would silently corrupt the archive
    // (tar trusts the header), so fail loudly instead.
    if (written !== stat.size) throw new Error(`tar: ${name} changed size while being archived`);
  } finally {
    await fh.close();
  }

  const pad = padding(stat.size);
  if (pad) await write(stream, Buffer.alloc(pad));
}

// Two zero blocks terminate a tar archive.
export async function writeEnd(stream) {
  await write(stream, Buffer.alloc(BLOCK * 2));
}

// --- reading ---

function parseHeader(buf) {
  // Two consecutive zero blocks mark the end; one is enough to stop us.
  if (buf.every((b) => b === 0)) return null;

  // Verify the header checksum before trusting any field in it.
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : buf[i];
  const stored = parseInt(buf.toString('ascii', 148, 156).replace(/[\0 ]/g, ''), 8);
  if (!Number.isFinite(stored) || stored !== sum) throw new Error('فایل پشتیبان خراب است.');

  const str = (start, len) => {
    const raw = buf.toString('utf8', start, start + len);
    const nul = raw.indexOf('\0');
    return nul === -1 ? raw : raw.slice(0, nul);
  };
  const num = (start, len) => parseInt(str(start, len).trim() || '0', 8) || 0;

  return { name: str(0, 100), size: num(124, 12), typeflag: str(156, 1) || '0' };
}

/**
 * Walk a tar file entry by entry.
 *
 * `onEntry(entry, io)` is awaited for each regular file. `io.extractTo(dest)`
 * streams the member to disk in chunks; `io.read()` returns it as a Buffer (only
 * for members known to be small, e.g. the manifest). Ignoring both skips the
 * member without reading it — which lets the preview endpoint stop at the
 * database and never touch the gigabytes of images behind it.
 */
export async function readTar(archivePath, onEntry) {
  const fh = await fs.promises.open(archivePath, 'r');
  try {
    const head = Buffer.alloc(BLOCK);
    let pos = 0;
    // A valid tar ends with a zero block. Reaching EOF without one means the
    // file was truncated (a half-finished download, a full disk) — which must
    // NOT be mistaken for a clean end, or a partial backup looks complete.
    let sawEnd = false;
    for (;;) {
      const { bytesRead } = await fh.read(head, 0, BLOCK, pos);
      if (bytesRead === 0) break; // EOF — validated against sawEnd below
      if (bytesRead < BLOCK) throw new Error('فایل پشتیبان ناقص است.');
      pos += BLOCK;

      const entry = parseHeader(head);
      if (!entry) {
        sawEnd = true;
        break;
      }

      const dataStart = pos;
      const total = entry.size + padding(entry.size);

      const io = {
        async read() {
          const buf = Buffer.alloc(entry.size);
          let off = 0;
          while (off < entry.size) {
            const r = await fh.read(buf, off, entry.size - off, dataStart + off);
            if (r.bytesRead === 0) throw new Error('فایل پشتیبان ناقص است.');
            off += r.bytesRead;
          }
          return buf;
        },
        async extractTo(dest) {
          const out = await fs.promises.open(dest, 'w');
          try {
            const chunk = Buffer.alloc(1024 * 1024);
            let left = entry.size;
            let off = dataStart;
            while (left > 0) {
              const want = Math.min(chunk.length, left);
              const r = await fh.read(chunk, 0, want, off);
              if (r.bytesRead === 0) throw new Error('فایل پشتیبان ناقص است.');
              await out.write(chunk, 0, r.bytesRead);
              off += r.bytesRead;
              left -= r.bytesRead;
            }
          } finally {
            await out.close();
          }
        },
      };

      if (entry.typeflag === '0' || entry.typeflag === '\0') await onEntry(entry, io);
      pos = dataStart + total; // always land on the next header
    }
    if (!sawEnd) throw new Error('فایل پشتیبان ناقص است.');
  } finally {
    await fh.close();
  }
}
