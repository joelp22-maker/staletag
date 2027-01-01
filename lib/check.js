'use strict';

// Semver parsing and precedence, enough for registry version strings.
// No dependencies on purpose: this has to run under `npx` with nothing installed.

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parse(v) {
  const m = SEMVER.exec(String(v || '').trim());
  if (!m) return null;
  return {
    raw: v,
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] === undefined ? null : m[4],
  };
}

function preParts(pre) {
  return pre.split('.').map((p) => (/^\d+$/.test(p) ? { num: Number(p) } : { str: p }));
}

function cmp(a, b) {
  for (const k of ['major', 'minor', 'patch']) {
    if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  }
  if (a.pre === null && b.pre === null) return 0;
  if (a.pre === null) return 1; // a release outranks a prerelease of the same triple
  if (b.pre === null) return -1;
  const ap = preParts(a.pre);
  const bp = preParts(b.pre);
  for (let i = 0; i < Math.min(ap.length, bp.length); i++) {
    const x = ap[i];
    const y = bp[i];
    if ('num' in x && 'num' in y) {
      if (x.num !== y.num) return x.num < y.num ? -1 : 1;
    } else if ('num' in x) {
      return -1; // numeric identifiers rank below alphanumeric ones
    } else if ('num' in y) {
      return 1;
    } else if (x.str !== y.str) {
      return x.str < y.str ? -1 : 1;
    }
  }
  if (ap.length !== bp.length) return ap.length < bp.length ? -1 : 1;
  return 0;
}

const ABBREVIATED = 'application/vnd.npm.install-v1+json';

function registryBase() {
  const r = process.env.NPM_CONFIG_REGISTRY || process.env.npm_config_registry;
  return (r || 'https://registry.npmjs.org').replace(/\/+$/, '');
}

function encodeName(name) {
  // @scope/pkg -> @scope%2Fpkg
  return name.startsWith('@') ? '@' + encodeURIComponent(name.slice(1)) : encodeURIComponent(name);
}

function getJSON(url, accept) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http://') ? require('http') : require('https');
    const req = lib.get(
      url,
      {
        headers: {
          accept: accept || 'application/json',
          'user-agent': 'staletag (+https://referencesource.org)',
        },
      },
      (res) => {
        if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307) {
          res.resume();
          return resolve(getJSON(new URL(res.headers.location, url).toString(), accept));
        }
        if (res.statusCode === 404) {
          res.resume();
          return reject(Object.assign(new Error('not found in the registry'), { code: 404 }));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error('registry answered HTTP ' + res.statusCode));
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            reject(new Error('registry answer was not JSON: ' + e.message));
          }
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(25000, () => req.destroy(new Error('registry request timed out')));
  });
}

async function fetchPackage(name, { dates = false } = {}) {
  const url = registryBase() + '/' + encodeName(name);
  // The abbreviated document carries dist-tags, the version list and each
  // version's `deprecated` field, and is a fraction of the size. Publish dates
  // live only in the full document, which for a package with thousands of
  // releases can be tens of megabytes -- so only fetch it when asked.
  const doc = await getJSON(url, dates ? 'application/json' : ABBREVIATED);
  return doc;
}

// The verdict. Everything here is read off one registry document.
function analyze(doc) {
  const tags = doc['dist-tags'] || {};
  const versions = doc.versions || {};
  const times = doc.time || null;
  const latest = tags.latest;
  const parsedAll = new Map();
  for (const v of Object.keys(versions)) {
    const p = parse(v);
    if (p) parsedAll.set(v, p);
  }
  const out = {
    name: doc.name,
    latest: latest || null,
    installs: latest || null,
    latestPublished: times && latest ? times[latest] || null : null,
    notes: [],
    findings: [],
    highest: null,
    highestStable: null,
    exit: 0,
    hasDates: Boolean(times),
  };
  if (!latest || !parsedAll.has(latest)) {
    out.findings.push({
      code: 'no-latest',
      severity: 2,
      text: latest
        ? 'dist-tag `latest` points at ' + latest + ', which is not a published version'
        : 'this package has no `latest` dist-tag, so a plain `npm install` has nothing to resolve',
    });
    out.exit = 2;
    return out;
  }
  const lp = parsedAll.get(latest);
  const isDeprecated = (v) => Boolean(versions[v] && versions[v].deprecated);

  let highest = null;
  let highestStable = null;
  for (const [v, p] of parsedAll) {
    if (!highest || cmp(p, parsedAll.get(highest)) > 0) highest = v;
    if (p.pre === null && (!highestStable || cmp(p, parsedAll.get(highestStable)) > 0)) highestStable = v;
  }
  out.highest = highest;
  out.highestStable = highestStable;

  // 1. Does another dist-tag point above `latest`? That is the maintainer
  //    saying "newer exists" in the registry itself.
  const ahead = [];
  for (const [tag, v] of Object.entries(tags)) {
    if (tag === 'latest') continue;
    const p = parsedAll.get(v);
    if (p && cmp(p, lp) > 0) ahead.push({ tag, version: v, published: times ? times[v] || null : null });
  }
  ahead.sort((a, b) => cmp(parsedAll.get(b.version), parsedAll.get(a.version)));

  // 2. Is `latest` itself a prerelease? Then a plain install hands out a
  //    prerelease build, which almost nobody expects.
  if (lp.pre !== null) {
    out.findings.push({
      code: 'latest-is-prerelease',
      severity: 2,
      text:
        '`latest` is a prerelease (' +
        latest +
        '), so a plain `npm install ' +
        doc.name +
        '` installs a prerelease build',
    });
  }

  // 3. Is `latest` deprecated? npm prints a warning and installs it anyway.
  if (isDeprecated(latest)) {
    out.findings.push({
      code: 'latest-deprecated',
      severity: 2,
      text: 'the version `latest` points at is deprecated: ' + String(versions[latest].deprecated).trim(),
    });
  }

  const describe = (a) =>
    'tag `' +
    a.tag +
    '` points at ' +
    a.version +
    ', which is higher than `latest`' +
    (a.published ? ' (published ' + a.published.slice(0, 10) + ')' : '');
  // A prerelease above a stable `latest` is an ordinary release channel
  // (next, canary, nightly): worth printing, not worth an exit code. A stable
  // release above `latest` is not -- a plain install will not give it to you.
  // And when `latest` is itself a prerelease, a higher prerelease is the thing
  // the maintainer is actually shipping.
  const aheadStable = ahead.filter((a) => parsedAll.get(a.version).pre === null);
  const aheadPre = ahead.filter((a) => parsedAll.get(a.version).pre !== null);
  let reportable = aheadStable.length ? aheadStable : lp.pre !== null ? aheadPre : [];
  // Semver precedence can put an older release above a newer one: npm's own
  // `postman-request` has `latest` 2.88.1-postman.53 of Nov 2026 and a `beta`
  // tag at 2.88.1-postman.42-beta.1 of Jul 2025, which outranks it because
  // `42-beta` is alphanumeric and 53 is not. Where the dates say the tag is
  // older, it is not something you are missing.
  const tLatestTop = times ? times[latest] : null;
  const olderByDate = [];
  if (tLatestTop) {
    reportable = reportable.filter((a) => {
      if (a.published && a.published < tLatestTop) {
        olderByDate.push(a);
        return false;
      }
      return true;
    });
  }
  const onlyNoted = ahead.filter((a) => !reportable.includes(a) && !olderByDate.includes(a));
  if (reportable.length) {
    out.findings.push({
      code: 'tag-ahead-of-latest',
      severity: 1,
      text: describe(reportable[0]),
      install: 'npm install ' + doc.name + '@' + reportable[0].tag,
      others: reportable.slice(1),
    });
  }
  for (const a of onlyNoted) {
    out.notes.push(describe(a) + ' -- a prerelease channel, which is ordinary. `npm install` is unaffected.');
  }
  for (const a of olderByDate) {
    out.notes.push(
      'tag `' +
        a.tag +
        '` points at ' +
        a.version +
        ', which semver ranks above `latest`, but it was published ' +
        a.published.slice(0, 10) +
        ' and `latest` was published ' +
        tLatestTop.slice(0, 10) +
        ' -- older, so it is not something you are missing.'
    );
  }

  // 4. A higher stable version that no tag points at and that is not
  //    deprecated: nothing in the registry explains why `latest` is below it.
  if (highestStable && cmp(parsedAll.get(highestStable), lp) > 0) {
    const taggedElsewhere = Object.entries(tags).some(([t, v]) => t !== 'latest' && v === highestStable);
    if (isDeprecated(highestStable)) {
      out.notes.push(
        highestStable +
          ' is higher than `latest` but is deprecated' +
          ' -- a placeholder release. Sorting the version list by version number puts it on top; `npm install` will not touch it.'
      );
    } else if (!taggedElsewhere) {
      // A higher version NUMBER is not the same as a newer release. A line the
      // maintainer abandoned (2.11.5 published, then back to the 1.x series)
      // looks identical until you read the two publish dates, so when dates are
      // in hand, use them.
      const tHigh = times && times[highestStable];
      const tLatest = times && times[latest];
      if (tHigh && tLatest && tHigh < tLatest) {
        out.notes.push(
          highestStable +
            ' is a higher version number than `latest`, but it was published ' +
            tHigh.slice(0, 10) +
            ' and `latest` was published ' +
            tLatest.slice(0, 10) +
            ' -- an abandoned or mis-published line, not a release waiting to be promoted.'
        );
      } else {
        out.findings.push({
          code: 'untagged-higher-stable',
          severity: 3,
          text:
            highestStable +
            ' is a published, non-deprecated release higher than `latest`' +
            (tHigh ? ' (published ' + tHigh.slice(0, 10) + ', against ' + String(tLatest).slice(0, 10) + ' for `latest`)' : '') +
            ', and no dist-tag points at it' +
            (tHigh ? '' : ' (no publish dates fetched, so this could also be an abandoned higher line)'),
          install: 'npm install ' + doc.name + '@' + highestStable,
        });
      }
    }
  }

  // A deprecated version above `latest` that is not the highest stable one.
  if (highest && highest !== latest && isDeprecated(highest) && highest !== highestStable) {
    out.notes.push(highest + ' is the highest version string published, and is deprecated.');
  }

  out.findings.sort((a, b) => b.severity - a.severity);
  out.exit = out.findings.length ? out.findings[0].severity : 0;
  return out;
}

module.exports = { parse, cmp, analyze, fetchPackage, getJSON, registryBase, encodeName };
