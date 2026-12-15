import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

// دارونامه (M15) — the drug reference detail surface: GET /api/prescriptions/
// drugs/:key and the interactionCount column the list endpoint grew. The
// detail is static pharmacology reference material with NO patient data, so
// its gate is requireAuth ONLY (the knowledge-module contract) — looser than
// every clinical route in the module, pinned here on both sides: anonymous
// 401s, while a logged-in inventory_manager (patients:none — would 403 on
// every other route here, and still 403s on GET /drugs) reads the detail.
// The numbers cross-check against the datasets the engine itself loads
// (modules/prescriptions/interactions.json + classEffects.json), the same
// way engine.test.js pins the warning semantics.

let t;
let c; // doctor (patients:view via the doctor role's grants)
let noneClient; // inventory_manager — patients:none

before(async () => {
  t = await boot();
  const doctor = t.makeUser('darudoc', 'doctor');
  const noAccess = t.makeUser('daruinv', 'inventory_manager');
  c = t.client();
  assert.equal((await c.login(doctor.username, doctor.password)).status, 200);
  noneClient = t.client();
  await noneClient.login(noAccess.username, noAccess.password);
});

after(async () => {
  await t.stop();
});

test('unknown key: 404 with the Persian not-found error', async () => {
  const res = await c.api('GET', '/api/prescriptions/drugs/no-such-drug');
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.error, 'دارویی با این کلید در دارونامه یافت نشد.');
});

test('metformin detail: classEffects carries sourceNote; both class interactions with evidence; reference links', async () => {
  const res = await c.api('GET', '/api/prescriptions/drugs/metformin');
  assert.equal(res.status, 200);
  const d = await res.json();

  assert.equal(d.key, 'metformin');
  assert.equal(d.class, 'biguanide');
  assert.equal(d.classLabel, 'بی‌گوانید');
  assert.ok(d.names.includes('متفورمین') && d.names.includes('metformin'));
  assert.ok(typeof d.commonDose === 'string' && d.commonDose.length > 0);
  assert.ok(typeof d.indication === 'string' && d.indication.length > 0);

  // The detail is the ONE place the provenance note surfaces (listDrugs
  // exposes only {common, serious}).
  assert.ok(d.classEffects && typeof d.classEffects.sourceNote === 'string' && d.classEffects.sourceNote.length > 0, 'sourceNote present');
  assert.ok(d.classEffects.common.length > 0 && d.classEffects.serious.length > 0);

  // Exactly the dataset's two class-level rules, spelled out with the other
  // side as a labeled class ref, both carrying their evidence provenance.
  assert.equal(d.interactions.length, 2, 'metformin: fluoroquinolone + corticosteroid');
  const others = d.interactions.map((i) => i.other);
  assert.deepEqual(
    others.map((o) => o.type).sort(),
    ['class', 'class']
  );
  assert.ok(others.some((o) => o.key === 'fluoroquinolone' && o.label === 'فلوروکینولونی'));
  assert.ok(others.some((o) => o.key === 'corticosteroid' && o.label === 'کورتیکواستروئید'));
  for (const i of d.interactions) {
    assert.ok(typeof i.evidence === 'string' && i.evidence.length > 0, `evidence string for ${i.other.key}`);
    assert.ok(i.mechanism.length > 0 && i.advice.length > 0);
    assert.ok(i.severityLabel.length > 0, 'Persian severity label present');
  }

  // Reference links built from the primary Latin name — the same query-string
  // patterns the assistant's verifySources linksFor() generates.
  assert.ok(Array.isArray(d.links) && d.links.length >= 5, 'links array non-empty');
  const urls = d.links.map((l) => l.url);
  assert.ok(urls.includes('https://www.nice.org.uk/search?q=metformin'), 'real NICE URL');
  assert.ok(urls.includes('https://www.ncbi.nlm.nih.gov/books/?term=metformin'), 'real StatPearls URL');
  assert.ok(urls.some((u) => u === 'https://pubmed.ncbi.nlm.nih.gov/?term=metformin'));
  assert.ok(urls.some((u) => u.startsWith('https://dailymed.nlm.nih.gov/dailymed/search.cfm')));
  for (const l of d.links) assert.ok(typeof l.label === 'string' && l.label.length > 0, 'every link is labeled');

  // metformin (biguanide) matches no allergy/condition chart pattern — the
  // arrays are present and honestly empty, never null.
  assert.deepEqual(d.allergyRules, []);
  assert.deepEqual(d.conditionRules, []);
});

test('simvastatin detail: contraindicated tier sorts first, with its Persian label', async () => {
  const res = await c.api('GET', '/api/prescriptions/drugs/simvastatin');
  assert.equal(res.status, 200);
  const d = await res.json();

  // 3 X-tier (clarithromycin/ketoconazole/itraconazole) + 4 major + 2 moderate
  // in the dataset; the response is ordered contraindicated → major → moderate
  // → minor (the same tier order the warnings use).
  assert.equal(d.interactions.length, 9);
  const tiers = d.interactions.map((i) => i.severity);
  const rank = { contraindicated: 4, major: 3, moderate: 2, minor: 1 };
  const ranks = tiers.map((s) => rank[s]);
  for (let i = 1; i < ranks.length; i++) assert.ok(ranks[i - 1] >= ranks[i], `tier order broken at ${i}: ${tiers.join(',')}`);
  assert.equal(tiers[0], 'contraindicated', 'contraindicated first');
  assert.equal(d.interactions[0].severityLabel, 'ممنوع هم‌مصرفی (رده X)');
  assert.equal(d.interactions[0].other.type, 'drug');
  assert.equal(d.interactions[0].other.label, 'کلاریترومایسین');
  assert.ok(d.interactions[0].evidence.length > 0, 'the X-tier rule carries its FDA-label provenance');

  // A class-type OTHER side (statin × erythromycin fires via the statin class)
  // is labeled with the Persian class label, drug-type sides with names[0].
  assert.ok(d.interactions.some((i) => i.other.type === 'drug' && i.other.key === 'erythromycin'));
});

test('list interactionCount matches the detail interactions length (sample drugs)', async () => {
  const res = await c.api('GET', '/api/prescriptions/drugs');
  assert.equal(res.status, 200);
  const { drugs } = await res.json();

  for (const key of ['metformin', 'simvastatin', 'sildenafil', 'cotrimoxazole']) {
    const listed = drugs.find((x) => x.key === key);
    assert.ok(listed, `${key} in list`);
    const det = await (await c.api('GET', `/api/prescriptions/drugs/${key}`)).json();
    assert.equal(listed.interactionCount.total, det.interactions.length, `${key}: total == detail length`);
    // Per-tier counts agree with the detail's tier histogram too.
    for (const tier of ['contraindicated', 'major', 'moderate', 'minor']) {
      assert.equal(
        listed.interactionCount[tier],
        det.interactions.filter((i) => i.severity === tier).length,
        `${key}: ${tier} count matches detail`
      );
    }
  }
});

test('gating: anonymous 401; login-only for a patients:none role (the knowledge-module contract)', async () => {
  const anon = t.client();
  assert.equal((await anon.api('GET', '/api/prescriptions/drugs/metformin')).status, 401, 'anonymous is rejected');

  // inventory_manager holds no patients grant — the module-gated surfaces
  // (GET /drugs included) deny it, yet the reference detail answers 200: it
  // carries no patient data, exactly like the knowledge module.
  assert.equal((await noneClient.api('GET', '/api/prescriptions/drugs')).status, 403, 'list keeps the patients:view gate');
  const res = await noneClient.api('GET', '/api/prescriptions/drugs/metformin');
  assert.equal(res.status, 200, 'detail is requireAuth only');
  assert.equal((await res.json()).key, 'metformin');
});
