'use strict';

// Hermetic unit tests for desktop/clinicLan.cjs (the keyEscrow.test.cjs
// pattern: pure module, no Electron, no fs — every branch driven directly).
// main.cjs's boot decision itself is manually verified in the live demo; these
// tests pin the two pure halves it is built from:
//   * parseClinicLanConfig — tolerant parse of <dataDir>/clinic-lan.json
//     (valid / portless / disabled / corrupt / bad shape → null);
//   * resolveLanPort — the env DC_CLINIC_LAN_PORT → saved.port → 8800 chain
//     with junk at every tier falling through.

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseClinicLanConfig, resolveLanPort } = require('./clinicLan.cjs');

// ---- parseClinicLanConfig ----------------------------------------------------

test('module exports exactly the public API', () => {
  assert.deepEqual(Object.keys(require('./clinicLan.cjs')).sort(), ['parseClinicLanConfig', 'resolveLanPort']);
});

test('parse: the well-formed file the backend PUT writes', () => {
  assert.deepEqual(parseClinicLanConfig('{ "enabled": true, "port": 8800 }'), { enabled: true, port: 8800 });
  assert.deepEqual(parseClinicLanConfig('{\n  "enabled": false,\n  "port": 9100\n}\n'), { enabled: false, port: 9100 });
});

test('parse: port is optional (an enabled flag alone is meaningful)', () => {
  assert.deepEqual(parseClinicLanConfig('{ "enabled": true }'), { enabled: true });
  assert.deepEqual(parseClinicLanConfig('{ "enabled": false }'), { enabled: false });
});

test('parse: missing/empty/corrupt → null — a hand-mangled file never bricks boot', () => {
  for (const bad of [undefined, null, '', '   ', '{ this is not json', '[]', '"enabled"', 'null', '{}']) {
    assert.equal(parseClinicLanConfig(bad), null, `null for ${JSON.stringify(bad)}`);
  }
});

test('parse: bad shape → null (enabled must be boolean; port an int 1..65535)', () => {
  for (const bad of [
    '{ "enabled": "true" }', // enabled as a string — a typo, not a toggle
    '{ "port": 8800 }', // enabled missing
    '{ "enabled": true, "port": "8800" }', // port as a string (our writer never does this)
    '{ "enabled": true, "port": 8800.5 }',
    '{ "enabled": true, "port": 0 }',
    '{ "enabled": true, "port": 65536 }',
    '{ "enabled": true, "port": -1 }',
    '["enabled", true]',
  ]) {
    assert.equal(parseClinicLanConfig(bad), null, `null for ${bad}`);
  }
  // Range boundaries are legal ports.
  assert.deepEqual(parseClinicLanConfig('{ "enabled": true, "port": 1 }'), { enabled: true, port: 1 });
  assert.deepEqual(parseClinicLanConfig('{ "enabled": true, "port": 65535 }'), { enabled: true, port: 65535 });
});

// ---- resolveLanPort ----------------------------------------------------------

test('resolve: env DC_CLINIC_LAN_PORT wins, then the saved port, then 8800', () => {
  const saved = { enabled: true, port: 9100 };
  assert.equal(resolveLanPort({ saved, envPort: '9200' }), 9200, 'env (string, like process.env) beats saved');
  assert.equal(resolveLanPort({ saved, envPort: 9200 }), 9200, 'numeric env accepted too');
  assert.equal(resolveLanPort({ saved, envPort: undefined }), 9100, 'no env → saved port');
  assert.equal(resolveLanPort({ saved, envPort: '' }), 9100, 'empty env → saved port');
  assert.equal(resolveLanPort({ saved: { enabled: true }, envPort: undefined }), 8800, 'saved without port → default');
  assert.equal(resolveLanPort({}), 8800, 'nothing at all → the documented default');
  assert.equal(resolveLanPort(), 8800, 'no argument at all → the documented default');
});

test('resolve: junk at any tier falls through to the next — never NaN, never out of range', () => {
  const junk = ['abc', '88OO', '0', '70000', '-1', '8800.5', true, null, {}, NaN];
  for (const bad of junk) {
    assert.equal(resolveLanPort({ saved: { enabled: true, port: 9100 }, envPort: bad }), 9100, `junk env "${String(bad)}" falls to the saved port`);
    assert.equal(resolveLanPort({ saved: { enabled: true, port: bad }, envPort: undefined }), 8800, `junk saved port "${String(bad)}" falls to 8800`);
  }
  // Junk everywhere still lands on a legal port.
  assert.equal(resolveLanPort({ saved: null, envPort: 'nope' }), 8800);
});

test('resolve: boundaries 1 and 65535 are honored from the env', () => {
  assert.equal(resolveLanPort({ envPort: '1', saved: null }), 1);
  assert.equal(resolveLanPort({ envPort: '65535', saved: null }), 65535);
});
