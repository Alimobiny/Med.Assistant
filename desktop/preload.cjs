// دنت‌کلینیک — preload.
//
// Deliberately exposes NOTHING to the renderer. The SPA talks to the backend
// purely over its own origin's HTTP API (fetch + cookies), so there is no
// bridge API to expose; keeping this empty is the security posture, not an
// omission. (contextIsolation: true, nodeIntegration: false, sandbox: true.)
