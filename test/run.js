'use strict';
// Offline tests. Every case is a registry document built here, so nothing
// touches the network; the live checks are in the README.
const assert = require('assert');
const { parse, cmp, analyze } = require('../lib/check.js');

let pass = 0;
function t(name, fn) {
  try {
    fn();
    pass++;
  } catch (e) {
    console.error('FAIL ' + name + ': ' + (e && e.message));
    process.exitCode = 1;
  }
}

function doc(name, tags, versions, time) {
  const v = {};
  for (const [ver, extra] of Object.entries(versions)) v[ver] = Object.assign({ version: ver }, extra);
  const d = { name, 'dist-tags': tags, versions: v };
  if (time) d.time = time;
  return d;
}

// --- semver precedence -------------------------------------------------
t('parse plain', () => assert.deepStrictEqual(parse('1.2.3').pre, null));
t('parse prerelease', () => assert.strictEqual(parse('1.0.0-beta.18').pre, 'beta.18'));
t('parse build metadata ignored', () => assert.strictEqual(parse('1.0.0+sha.5114f85').major, 1));
t('parse rejects junk', () => assert.strictEqual(parse('not-a-version'), null));
t('parse rejects v-prefix', () => assert.strictEqual(parse('v1.0.0'), null));
t('release beats prerelease', () => assert.strictEqual(cmp(parse('1.0.0'), parse('1.0.0-rc.1')), 1));
t('numeric prerelease ordering', () =>
  assert.strictEqual(cmp(parse('1.0.0-beta.18'), parse('1.0.0-beta.15.1')), 1));
t('beta.2 beats beta.10 is wrong', () =>
  assert.strictEqual(cmp(parse('1.0.0-beta.10'), parse('1.0.0-beta.2')), 1));
t('shorter prerelease ranks lower', () =>
  assert.strictEqual(cmp(parse('1.0.0-beta'), parse('1.0.0-beta.1')), -1));
t('numeric identifier below alphanumeric', () =>
  assert.strictEqual(cmp(parse('1.0.0-1'), parse('1.0.0-alpha')), -1));
t('patch ordering', () => assert.strictEqual(cmp(parse('0.89.1'), parse('0.89.10')), -1));
t('equal', () => assert.strictEqual(cmp(parse('2.0.0'), parse('2.0.0')), 0));

// --- the clean case ----------------------------------------------------
t('nothing to report', () => {
  const r = analyze(doc('clean', { latest: '2.1.0' }, { '1.0.0': {}, '2.0.0': {}, '2.1.0': {} }));
  assert.strictEqual(r.exit, 0);
  assert.strictEqual(r.findings.length, 0);
  assert.strictEqual(r.installs, '2.1.0');
});

t('a prerelease channel above a stable latest is a note, not a finding', () => {
  const r = analyze(doc('normal', { latest: '2.1.0', next: '3.0.0-rc.1' }, { '2.1.0': {}, '3.0.0-rc.1': {} }));
  assert.strictEqual(r.findings.length, 0, 'next/canary/nightly is how releases normally work');
  assert.strictEqual(r.exit, 0);
  assert.ok(/3\.0\.0-rc\.1/.test(r.notes.join(' ')), 'but it is still printed');
});

t('a STABLE version under another tag is a finding', () => {
  const r = analyze(doc('held', { latest: '2.1.0', v3: '3.0.0' }, { '2.1.0': {}, '3.0.0': {} }));
  assert.strictEqual(r.findings[0].code, 'tag-ahead-of-latest');
  assert.strictEqual(r.exit, 1);
});

// --- the vibetunnel shape: latest is a prerelease, beta is higher -------
t('prerelease latest with a higher beta', () => {
  const r = analyze(
    doc(
      'vibetunnel',
      { latest: '1.0.0-beta.15.1', beta: '1.0.0-beta.18' },
      { '1.0.0-beta.15.1': {}, '1.0.0-beta.16': {}, '1.0.0-beta.18': {} },
      { '1.0.0-beta.15.1': '2026-05-02T00:00:00.000Z', '1.0.0-beta.18': '2026-05-13T00:00:00.000Z' }
    )
  );
  const codes = r.findings.map((f) => f.code);
  assert.ok(codes.includes('latest-is-prerelease'), 'says a plain install gives a prerelease');
  assert.ok(codes.includes('tag-ahead-of-latest'), 'says the beta tag is higher');
  assert.strictEqual(r.exit, 2);
  const ahead = r.findings.find((f) => f.code === 'tag-ahead-of-latest');
  assert.strictEqual(ahead.install, 'npm install vibetunnel@beta');
  assert.ok(/published 2026-05-13/.test(ahead.text), 'carries the date when dates were fetched');
  assert.strictEqual(r.latestPublished, '2026-05-02T00:00:00.000Z');
});

// --- an unpromoted stable publish --------------------------------------
t('higher stable with no tag on it', () => {
  const r = analyze(doc('forgot', { latest: '1.22.1' }, { '1.22.1': {}, '2.11.5': {} }));
  const f = r.findings.find((x) => x.code === 'untagged-higher-stable');
  assert.ok(f, 'reports the unpromoted release');
  assert.strictEqual(f.install, 'npm install forgot@2.11.5');
  assert.strictEqual(r.exit, 3);
});

t('a higher version number published BEFORE latest is an abandoned line, not a finding', () => {
  const r = analyze(
    doc(
      'constructive-test',
      { latest: '1.22.1' },
      { '1.22.1': {}, '2.11.5': {} },
      { '1.22.1': '2027-01-01T09:56:30.975Z', '2.11.5': '2025-12-19T21:43:01.729Z' }
    )
  );
  assert.strictEqual(r.findings.length, 0, 'the maintainer went back to the 1.x line on purpose');
  assert.strictEqual(r.exit, 0);
  assert.ok(/abandoned or mis-published/.test(r.notes.join(' ')));
});

t('a higher version number published AFTER latest stays a finding', () => {
  const r = analyze(
    doc(
      'real',
      { latest: '1.22.1' },
      { '1.22.1': {}, '2.11.5': {} },
      { '1.22.1': '2025-01-01T00:00:00.000Z', '2.11.5': '2026-12-19T00:00:00.000Z' }
    )
  );
  assert.strictEqual(r.findings[0].code, 'untagged-higher-stable');
  assert.ok(/published 2026-12-19, against 2025-01-01/.test(r.findings[0].text));
  assert.strictEqual(r.exit, 3);
});

t('without dates the unpromoted finding says so', () => {
  const r = analyze(doc('nodates', { latest: '1.0.0' }, { '1.0.0': {}, '2.0.0': {} }));
  assert.ok(/no publish dates fetched/.test(r.findings[0].text));
});

t('higher stable that another tag does point at is not called unpromoted', () => {
  const r = analyze(doc('soak', { latest: '10.75.2', v10: '10.78.3' }, { '10.75.2': {}, '10.78.3': {} }));
  assert.strictEqual(r.findings.filter((f) => f.code === 'untagged-higher-stable').length, 0);
  assert.strictEqual(r.findings[0].code, 'tag-ahead-of-latest');
  assert.strictEqual(r.exit, 1);
});

t('a tag semver ranks higher but that was published earlier is a note', () => {
  // postman-request: `42-beta` is alphanumeric, 53 is numeric, so semver puts
  // the older beta above the newer latest.
  const r = analyze(
    doc(
      'postman-request',
      { latest: '2.88.1-postman.53', beta: '2.88.1-postman.42-beta.1' },
      { '2.88.1-postman.53': {}, '2.88.1-postman.42-beta.1': {} },
      {
        '2.88.1-postman.53': '2026-11-17T22:44:17.395Z',
        '2.88.1-postman.42-beta.1': '2025-07-22T05:01:19.564Z',
      }
    )
  );
  assert.strictEqual(
    r.findings.filter((f) => f.code === 'tag-ahead-of-latest').length,
    0,
    'an older release is not something you are missing'
  );
  assert.strictEqual(r.findings[0].code, 'latest-is-prerelease');
  assert.ok(/not something you are missing/.test(r.notes.join(' ')));
  assert.strictEqual(r.exit, 2);
});

t('semver really does rank 42-beta above 53', () => {
  assert.strictEqual(cmp(parse('2.88.1-postman.42-beta.1'), parse('2.88.1-postman.53')), 1);
});

t('the vuepress shape: a prerelease latest years behind the next tag', () => {
  const r = analyze(
    doc(
      '@vuepress/cli',
      { latest: '2.0.0-rc.2', next: '2.0.0-rc.33' },
      { '2.0.0-rc.2': {}, '2.0.0-rc.33': {} },
      { '2.0.0-rc.2': '2024-01-26T03:34:23.808Z', '2.0.0-rc.33': '2026-11-25T10:03:29.448Z' }
    )
  );
  assert.strictEqual(r.findings.length, 2);
  assert.strictEqual(r.exit, 2);
  const ahead = r.findings.find((f) => f.code === 'tag-ahead-of-latest');
  assert.strictEqual(ahead.install, 'npm install @vuepress/cli@next');
});

// --- deprecated placeholders -------------------------------------------
t('deprecated placeholder above latest is a note, not a finding', () => {
  const r = analyze(
    doc(
      'react-native',
      { latest: '0.89.1' },
      { '0.89.1': {}, '1000.0.0': { deprecated: 'this is a placeholder' } }
    )
  );
  assert.strictEqual(r.findings.length, 0, 'npm install is unaffected, so it is not a finding');
  assert.strictEqual(r.exit, 0);
  assert.ok(/1000\.0\.0/.test(r.notes.join(' ')), 'but the version list is misleading, so it is said');
});

t('deprecated latest', () => {
  const r = analyze(doc('old', { latest: '1.0.0' }, { '1.0.0': { deprecated: 'no longer maintained' } }));
  assert.strictEqual(r.findings[0].code, 'latest-deprecated');
  assert.ok(/no longer maintained/.test(r.findings[0].text));
  assert.strictEqual(r.exit, 2);
});

// --- broken registry documents -----------------------------------------
t('no latest tag at all', () => {
  const r = analyze(doc('headless', { beta: '1.0.0-beta.1' }, { '1.0.0-beta.1': {} }));
  assert.strictEqual(r.findings[0].code, 'no-latest');
  assert.strictEqual(r.exit, 2);
});

t('latest points at a version that was unpublished', () => {
  const r = analyze(doc('gone', { latest: '3.0.0' }, { '1.0.0': {}, '2.0.0': {} }));
  assert.strictEqual(r.findings[0].code, 'no-latest');
  assert.ok(/not a published version/.test(r.findings[0].text));
  assert.strictEqual(r.exit, 2);
});

t('unparseable version strings are skipped, not crashed on', () => {
  const r = analyze(doc('weird', { latest: '1.0.0' }, { '1.0.0': {}, 'nightly-build': {}, '0.9': {} }));
  assert.strictEqual(r.exit, 0);
});

t('the highest tag is reported when several are ahead', () => {
  const r = analyze(
    doc(
      'many',
      { latest: '1.0.0', next: '2.0.0', canary: '3.0.0-canary.1', old: '0.5.0' },
      { '0.5.0': {}, '1.0.0': {}, '2.0.0': {}, '3.0.0-canary.1': {} }
    )
  );
  const f = r.findings.find((x) => x.code === 'tag-ahead-of-latest');
  assert.strictEqual(f.install, 'npm install many@next', 'the highest STABLE one ahead is the finding');
  assert.strictEqual(f.others.length, 0);
  assert.ok(/canary/.test(r.notes.join(' ')), 'the canary channel is noted, not reported');
  assert.strictEqual(r.exit, 1);
});

t('both a stable and a prerelease tag ahead: the stable one decides', () => {
  const r = analyze(
    doc(
      'two',
      { latest: '1.0.0', lts: '1.5.0', next: '2.0.0-rc.1' },
      { '1.0.0': {}, '1.5.0': {}, '2.0.0-rc.1': {} }
    )
  );
  assert.strictEqual(r.findings.length, 1);
  assert.ok(/1\.5\.0/.test(r.findings[0].text));
  assert.strictEqual(r.notes.length, 1);
});

t('a tag below latest is not a finding', () => {
  const r = analyze(doc('back', { latest: '3.0.0', 'v2-lts': '2.9.9' }, { '2.9.9': {}, '3.0.0': {} }));
  assert.strictEqual(r.exit, 0);
});

console.log(pass + ' checks passed' + (process.exitCode ? ' (with failures above)' : ''));
