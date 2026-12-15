// Boot order is load-bearing: validateEnv() must run BEFORE any module that
// reads env at import time (db/index.js, utils/secret.js, utils/authTokens.js).
// Static imports hoist above top-level code, so the env-dependent modules are
// imported dynamically below — the validator (pure, side-effect-free) is the
// only static import. Printing and process.exit live HERE, not in config.js:
// the module stays pure and testable; the process entry owns the process.
import { validateEnv } from './config.js';

const { fatal, warnings } = validateEnv(process.env);

// Warnings surface once at boot — misconfigurations that degrade a feature
// without breaking the clinic (assistant off, defaults applied, SSRF guard
// relaxed). No secret value ever appears in these lines (config.js doctrine).
for (const w of warnings) console.warn(`⚠️  ${w}`);

// Fatal = the process cannot do its job AND the failure would otherwise be
// silent or misleading (PORT misread as a socket path, DB_PATH on a
// directory). Persian only, values of secrets never printed.
if (fatal.length > 0) {
  for (const f of fatal) console.error(`⛔ ${f}`);
  console.error('راه‌اندازی لغو شد: پیکربندی محیط را اصلاح کنید و دوباره اجرا کنید. (راهنما: docs/CONFIG.md)');
  process.exit(1);
}

// The SEC-003 production/COOKIE_SECURE warning now lives in config.js
// (validateEnv) so every boot-time env warning has exactly one home; it is
// printed above like the rest.

// T-1 crash-safe restore: recover any incomplete restore BEFORE app.js
// imports db/index.js and opens the live database. If a previous process died
// mid-restore, the journal holds the pre-restore generation and we roll it
// back here so the clinic never starts in a mixed DB/files state.
import { recoverIncompleteRestore } from './routes/backupRestoreApply.js';
const recovered = recoverIncompleteRestore();
if (recovered) console.log('[restore-recovery] rolled back an incomplete restore to the previous consistent generation');

const { default: app } = await import('./app.js');
const { closeDb } = await import('./db/index.js');
await import('./db/seed.js');
const { pruneRefreshTokens } = await import('./utils/authTokens.js');
const { startNotifierScheduler } = await import('./modules/notifier/scheduler.js');

const PORT = process.env.PORT || 4000;
// Optional bind host. Unset keeps today's behavior (all interfaces, dev and
// Docker); the desktop shell sets HOST=127.0.0.1 so the clinic API is never
// reachable beyond this machine.
const HOST = process.env.HOST || undefined;

// Clean up expired/revoked refresh tokens on boot and daily thereafter.
pruneRefreshTokens();
setInterval(pruneRefreshTokens, 24 * 60 * 60 * 1000).unref();

// Clinical reminder scheduler: scans for due-arrived/due-soon/unreviewed
// work on its own interval, inside this process — independent of any open
// renderer page. Tests never import server.js, so unit runs stay untimed.
startNotifierScheduler();

const server = app.listen(PORT, HOST, () => {
  console.log(`دستیار پزشکی — API آمادهٔ اتصال روی http://${HOST || 'localhost'}:${PORT}`);
});

// ---- Clean shutdown in desktop mode ---------------------------------------
// When the Electron shell runs this process as its child, Windows delivers NO
// signal on shutdown: the old stopBackend() hard-killed us (WAL never
// checkpointed — the -wal file grew past the DB itself), and a force-killed
// shell (taskkill /F) orphaned us entirely: we kept holding the clinic DB and
// the LAN port until someone noticed. Contract with desktop/main.cjs: our
// stdin pipe is the lifeline. The shell closes its end on ANY of its exit
// paths — graceful quit or force-kill, the OS closes the pipe handle either
// way — and EOF here means the parent is gone: close the server, checkpoint +
// close the DB, exit 0. Gated on DESKTOP_NOTIFIER_SECRET alone: only
// desktop/main.cjs ever sets it (for its child), so dev runs from a terminal
// keep their normal Ctrl+C behavior and stdin stays untouched for the console.
if (process.env.DESKTOP_NOTIFIER_SECRET) {
  // Once the parent dies, our stdout/stderr pipes are broken; an EPIPE on a
  // late log line would abort Node and take the half-finished shutdown (and
  // the WAL checkpoint) down with it. The log line is best-effort — swallow.
  process.stdout?.on?.('error', () => {});
  process.stderr?.on?.('error', () => {});
  let shuttingDown = false;
  const gracefulShutdown = (reason) => {
    if (shuttingDown) return; // stdin 'end'/'close' and the ppid poll may race
    shuttingDown = true;
    console.log(`[shutdown] ${reason} — closing server, checkpointing the database`);
    // Cap the whole shutdown: a stuck keep-alive socket or a busy checkpoint
    // must never leave this process alive-but-orphaned again.
    const forceExit = setTimeout(() => process.exit(0), 3000);
    server.closeIdleConnections();
    server.close(() => {
      try {
        closeDb();
      } catch {
        /* already closed — exit anyway */
      }
      clearTimeout(forceExit);
      process.exit(0);
    });
  };
  // Primary signal: EOF on the stdin lifeline (parent died or asked us to stop).
  process.stdin.resume();
  process.stdin.on('end', () => gracefulShutdown('stdin-eof'));
  process.stdin.on('close', () => gracefulShutdown('stdin-close'));
  // Belt and braces: if the pipe somehow stays open, watch the parent's pid.
  // (A recycled pid inside the few-second shutdown window is theoretical;
  // the alternative — an orphan holding the clinic DB — was the real bug.)
  setInterval(() => {
    try {
      process.kill(process.ppid, 0);
    } catch {
      gracefulShutdown('parent-gone');
    }
  }, 3000);
}
