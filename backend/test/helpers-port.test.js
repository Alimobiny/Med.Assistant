import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, fetchRefusesPort, listenOnFetchablePort } from './helpers.js';

// 2026-12-15: a full run lost all 11 tests of e2e-s16 to «fetch failed /
// bad port» — listen(0) had drawn a port on fetch's bad-port list (on this
// machine the dynamic range starts at 1024, so it contains 19 of them: ~0.14%
// per listen, ~8% per suite). This file pins the guard in helpers.js.

test('fetchRefusesPort reads fetch\'s own table: known bad ports are refused, an ordinary one is not', async () => {
  // H.323 (1719/1720), PPTP, NFS, X11, IRC, amanda — all inside this
  // machine's 1024.. dynamic range. The list is fetch's, verified against it
  // rather than copied into it.
  for (const port of [1719, 1720, 1723, 2049, 6000, 6667, 10080]) {
    assert.equal(await fetchRefusesPort(port), true, `port ${port} must be refused`);
  }
  // 5190 is a textbook «looks blocked» port that fetch does NOT block.
  for (const port of [18080, 5190]) {
    assert.equal(await fetchRefusesPort(port), false, `port ${port} must pass`);
  }
});

test('listenOnFetchablePort returns a raw server fetch can talk to; the probe never reaches its handler', async () => {
  let hits = 0;
  const srv = await listenOnFetchablePort(http.createServer((req, res) => {
    hits += 1;
    res.end('ok');
  }));
  try {
    const { port, address } = srv.address();
    assert.equal(address, '127.0.0.1');
    assert.equal(srv.listening, true);
    assert.equal(await fetchRefusesPort(port), false, 'the chosen port is not one fetch refuses');
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(await res.text(), 'ok');
    assert.equal(hits, 1, 'only OUR request arrived — the probe was refused at the TCP layer');
  } finally {
    srv.closeAllConnections?.();
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('boot() hands out a base on a port fetch will talk to (the Express-app shape)', async () => {
  const t = await boot();
  try {
    assert.equal(await fetchRefusesPort(Number(new URL(t.base).port)), false);
    const res = await t.client().api('GET', '/api/health');
    assert.ok(res.status < 500, `health answered ${res.status}`);
  } finally {
    await t.stop();
  }
});
