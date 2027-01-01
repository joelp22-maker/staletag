#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { analyze, fetchPackage } = require('./lib/check.js');

const USAGE = `staletag -- what does \`npm install <pkg>\` actually give you?

  npx staletag <package> [<package> ...]   check the packages you name
  npx staletag                             check every dependency in ./package.json
  npx staletag --dates <package>           add publish dates (downloads the full
                                           registry document, which is large for
                                           packages with thousands of releases)
  npx staletag --json <package>            machine-readable
  npx staletag --all                       with ./package.json, print every package,
                                           not only the ones with a finding

Exit codes, so a script or an agent can branch:
  0  \`latest\` is the highest non-deprecated release and is not a prerelease
  1  another dist-tag points at a HIGHER version than \`latest\`
  2  \`latest\` is itself a prerelease, or is deprecated, or is missing
  3  a published, non-deprecated release is higher than \`latest\` and no tag points at it
  4  could not be answered (bad usage, package not found, registry unreachable)
With several packages or several findings, the exit code is the highest that applies.
`;

function parseArgs(argv) {
  const opts = { dates: false, json: false, all: false, names: [] };
  for (const a of argv) {
    if (a === '--dates') opts.dates = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--all') opts.all = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-v' || a === '--version') opts.version = true;
    else if (a.startsWith('-')) opts.bad = a;
    else opts.names.push(a);
  }
  return opts;
}

function depsFromPackageJson(dir) {
  const p = path.join(dir, 'package.json');
  if (!fs.existsSync(p)) return null;
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error('could not read ' + p + ': ' + e.message);
  }
  const names = new Set();
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const n of Object.keys(pkg[field] || {})) names.add(n);
  }
  return [...names].sort();
}

function line(s) {
  process.stdout.write(s + '\n');
}

function printOne(r, opts) {
  line(r.name);
  const when = r.latestPublished ? ', published ' + r.latestPublished.slice(0, 10) : '';
  line('  npm install ' + r.name + '  ->  ' + (r.installs || '(nothing: no `latest` tag)') + when);
  for (const f of r.findings) {
    line('  ! ' + f.text);
    if (f.install) line('      ' + f.install);
    for (const o of f.others || []) {
      line(
        '      tag `' + o.tag + '` -> ' + o.version + (o.published ? ' (' + o.published.slice(0, 10) + ')' : '')
      );
    }
  }
  for (const n of r.notes) line('  - ' + n);
  if (!r.findings.length && !r.notes.length) {
    line('  nothing to report: `latest` is the highest non-deprecated release.');
  }
  if (!r.hasDates && opts && !opts.dates && r.findings.length) {
    line('  (--dates adds publish dates)');
  }
  line('');
}

async function run(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (opts.version) {
    line(require('./package.json').version);
    return 0;
  }
  if (opts.bad) {
    process.stderr.write('staletag: unknown option ' + opts.bad + '\n\n' + USAGE);
    return 4;
  }

  let names = opts.names;
  let fromPackageJson = false;
  if (!names.length) {
    const deps = depsFromPackageJson(process.cwd());
    if (!deps) {
      process.stderr.write('staletag: name a package, or run this where a package.json is.\n\n' + USAGE);
      return 4;
    }
    if (!deps.length) {
      line('No dependencies in ./package.json.');
      return 0;
    }
    names = deps;
    fromPackageJson = true;
  }

  const results = [];
  let worst = 0;
  let failed = false;
  const queue = names.slice();
  const workers = Array.from({ length: Math.min(5, queue.length) }, async () => {
    for (;;) {
      const name = queue.shift();
      if (name === undefined) return;
      try {
        const doc = await fetchPackage(name, { dates: opts.dates });
        let r = analyze(doc);
        // Only the publish dates can tell a release that is genuinely newer
        // from a higher version number on a line the maintainer abandoned, or
        // from a tag that semver ranks above `latest` but that is older. Both
        // findings turn on that, so fetch the dates for them even when --dates
        // was not asked for.
        const needsDates = ['untagged-higher-stable', 'tag-ahead-of-latest'];
        if (!r.hasDates && r.findings.some((f) => needsDates.includes(f.code))) {
          try {
            r = analyze(await fetchPackage(name, { dates: true }));
          } catch (e2) {
            /* keep the dateless verdict, which says it is dateless */
          }
        }
        results.push(r);
      } catch (e) {
        failed = true;
        results.push({ name, error: e.message, findings: [], notes: [], exit: 4 });
      }
    }
  });
  await Promise.all(workers);
  results.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));

  if (opts.json) {
    line(JSON.stringify({ checked: names.length, results }, null, 1));
  } else {
    if (fromPackageJson) {
      line(
        'Checking ' + names.length + ' dependencies from ./package.json against the registry.\n'
      );
    }
    let shown = 0;
    for (const r of results) {
      if (r.error) {
        line(r.name);
        line('  could not be checked: ' + r.error);
        line('');
        shown++;
        continue;
      }
      if (fromPackageJson && !opts.all && !r.findings.length && !r.notes.length) continue;
      printOne(r, opts);
      shown++;
    }
    if (fromPackageJson && !shown) {
      line('Nothing to report: every dependency\'s `latest` is its highest non-deprecated release.');
    }
  }
  for (const r of results) worst = Math.max(worst, r.exit || 0);
  if (failed) worst = Math.max(worst, 4);
  return worst;
}

run(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write('staletag: ' + (e && e.message ? e.message : String(e)) + '\n');
    process.exit(4);
  }
);
