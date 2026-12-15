// دنت‌کلینیک — desktop notification agent (Electron MAIN process).
//
// Delivers the backend's clinical reminders as real OS notifications. Lives
// in the main process on purpose: it keeps working when the window is
// minimized, on any renderer page, and even while the SPA is reloading — the
// renderer is never part of the timing chain.
//
// Privacy posture: everything the OS (and a lock screen) can see is composed
// HERE from fixed generic strings — no patient names, diagnoses, medications
// or result text ever enter a toast body. The backend's desktop channel only
// ever sends ids and kinds. Clicking a toast routes into the app; details
// show up only after the SPA loads behind the existing login.
//
// Delivery states are reported back and persisted server-side: delivered /
// failed / clicked. A toast the OS refuses to show is recorded as failed and
// surfaces in the in-app follow-up center — never silently swallowed. What
// the user does with the WORK itself (completing a task, reviewing a result)
// is untouched by any of this.

const DEFAULT_POLL_MS = 30_000;
const MIN_POLL_MS = 5_000;

const KIND_TEXT = {
  task_due: 'اقدام بالینی سررسیدشده',
  task_due_soon: 'اقدام بالینی نزدیک سررسید',
  result_unreviewed: 'نتیجهٔ نیازمند بررسی پزشک',
};

function countText(n, label) {
  return `${n} ${label}`;
}

// Aggregate several pending events into one digest body (counts by kind —
// the least data that is still useful).
function digestBody(events) {
  const byKind = new Map();
  for (const e of events) byKind.set(e.kind, (byKind.get(e.kind) || 0) + 1);
  return [...byKind.entries()].map(([kind, n]) => countText(n, KIND_TEXT[kind] || 'مورد نیازمند توجه')).join(' · ');
}

// Where a click should land. A single event goes straight to its item; a
// digest opens the in-app follow-up center on the workstation.
function routeFor(events) {
  if (events.length === 1) {
    const e = events[0];
    if (e.ref_table === 'follow_up_tasks') return `/workstation?focus=task-${e.ref_id}`;
    if (e.ref_table === 'lab_results') return `/lab-followup?focus=result-${e.ref_id}`;
    return '/workstation?attention=1';
  }
  return '/workstation?attention=1';
}

function titleFor(events) {
  if (events.length === 1) {
    return KIND_TEXT[events[0].kind] || 'کار بالینی نیازمند توجه';
  }
  return 'کارهای نیازمند توجه';
}

function bodyFor(events) {
  if (events.length === 1) {
    const e = events[0];
    if (e.kind === 'task_due') return 'یک اقدام بالینی واگذارشده سررسید شده است.';
    if (e.kind === 'task_due_soon') return 'یک اقدام بالینی به زمان سررسید نزدیک است.';
    return 'یک نتیجهٔ آزمایش ثبت شده و هنوز بازبینی نشده است.';
  }
  return digestBody(events);
}

// Start the agent. `notifier` is injectable for tests: { isSupported(),
// show({title, body, onClick}) } — the default wraps Electron's Notification.
// `origin` is the backend's loopback origin; `secret` the per-boot
// DESKTOP_NOTIFIER_SECRET the shell passed to its backend child.
function startNotifierAgent({ origin, secret, getWindow, pollMs, notifier, log }) {
  const logFn = log || (() => {});
  const note = notifier || requireElectronNotifier();
  const interval = Math.max(MIN_POLL_MS, Number(pollMs) || Number(process.env.DC_DESKTOP_POLL_MS) || DEFAULT_POLL_MS);
  const headers = { 'x-desktop-secret': String(secret || '') };

  let stopped = false;
  let inFlight = false;
  const status = { supported: note.isSupported(), lastError: null, delivered: 0, failed: 0 };

  async function report(outcomes) {
    if (outcomes.length === 0) return;
    try {
      await fetch(`${origin}/api/desktop/notifications/outcome`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ outcomes }),
      });
    } catch (err) {
      // The toast may already be on screen; a lost report only means the
      // in-app center's «delivered» marker stays pending. Log, never crash.
      logFn(`outcome report failed: ${err.message}`);
    }
  }

  async function poll() {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const res = await fetch(`${origin}/api/desktop/notifications/pending`, { headers });
      if (!res.ok) {
        // 401/404 are legitimate steady states (backend without the desktop
        // channel); anything else is worth a log line.
        if (res.status !== 404 && res.status !== 401) logFn(`pending poll HTTP ${res.status}`);
        return;
      }
      const { events } = await res.json();
      if (!Array.isArray(events) || events.length === 0) return;

      if (!status.supported) {
        // Honest failure: record it server-side so the in-app fallback shows
        // these items, and remember why for diagnostics.
        status.lastError = 'os-notifications-unsupported';
        status.failed += events.length;
        await report(events.map((e) => ({ id: e.id, status: 'failed', reason: 'os-notifications-unsupported' })));
        return;
      }

      const outcomes = [];
      let shown = false;
      try {
        shown = await note.show({
          title: titleFor(events),
          body: bodyFor(events),
          onClick: () => {
            const win = getWindow && getWindow();
            if (!win || win.isDestroyed()) return;
            if (win.isMinimized()) win.restore();
            win.focus();
            // Same-origin navigation only; the renderer re-boots at the
            // deep-link and the SPA resolves the focus param.
            win.loadURL(`${origin}${routeFor(events)}`).catch(() => {});
            const clickedIds = events.map((e) => ({ id: e.id, status: 'clicked' }));
            report(clickedIds);
          },
        });
      } catch (err) {
        status.lastError = String(err.message || err);
        status.failed += events.length;
        await report(events.map((e) => ({ id: e.id, status: 'failed', reason: status.lastError.slice(0, 200) })));
        return;
      }

      if (shown) {
        status.delivered += events.length;
        outcomes.push(...events.map((e) => ({ id: e.id, status: 'delivered' })));
      } else {
        // The OS accepted no error but showed nothing (e.g. suppressed by
        // Focus Assist). Treat as failed — visible, not swallowed.
        status.lastError = 'os-showed-nothing';
        status.failed += events.length;
        outcomes.push(...events.map((e) => ({ id: e.id, status: 'failed', reason: 'os-showed-nothing' })));
      }
      await report(outcomes);
    } catch (err) {
      status.lastError = String(err.message || err);
      logFn(`poll failed: ${status.lastError}`);
    } finally {
      inFlight = false;
    }
  }

  poll();
  const timer = setInterval(poll, interval);

  return {
    status,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

// The real adapter around Electron's Notification API. Resolves true only
// when the OS actually displayed the toast (the 'show' event).
function requireElectronNotifier() {
  const { Notification } = require('electron');
  return {
    isSupported() {
      return Notification.isSupported();
    },
    show({ title, body, onClick }) {
      return new Promise((resolve) => {
        const n = new Notification({ title, body });
        let shown = false;
        n.on('show', () => {
          shown = true;
        });
        n.on('click', () => {
          if (onClick) onClick();
        });
        // 'close' (user dismissed) and failure to display both land here;
        // resolve with what actually happened. Dismissal AFTER show is fine —
        // dismissal is not «seen» nor «done», only the toast going away.
        n.on('close', () => resolve(shown));
        n.once('show', () => resolve(true));
        try {
          n.show();
        } catch (err) {
          resolve(false);
          throw err;
        }
        // Safety net: if neither show nor close fires (headless/quirky OS),
        // resolve honestly after a short window.
        setTimeout(() => resolve(shown), 4000);
      });
    },
  };
}

module.exports = { startNotifierAgent, requireElectronNotifier, DEFAULT_POLL_MS };
