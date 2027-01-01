# staletag

**What does `npm install <pkg>` actually give you?**

`npm install vibetunnel` installs `1.0.0-beta.15.1`, published August 2025. The
maintainer's newest release is `1.0.0-beta.18`, published July 2026, and it is
sitting in the registry under the `beta` tag. Nothing on the package page says
so, and the install command in the README keeps handing out the older one.

```
npx staletag vibetunnel --dates
```
```
vibetunnel
  npm install vibetunnel  ->  1.0.0-beta.15.1, published 2025-08-02
  ! `latest` is a prerelease (1.0.0-beta.15.1), so a plain `npm install vibetunnel` installs a prerelease build
  ! tag `beta` points at 1.0.0-beta.18, which is higher than `latest` (published 2026-07-11)
      npm install vibetunnel@beta
```

`npm install pkg` resolves the **`latest` dist-tag**, which is a pointer a
maintainer moves by hand. It is not "the newest version". It can be a
prerelease, it can be deprecated, it can sit below a release published under
`next`, `v3` or `beta`, and it can sit below a plain release that nobody
promoted. When any of that is true, the version you install, the version the
changelog talks about and the version a bug was fixed in are three different
things — and every one of them is one registry request away.

No install, no dependencies, nothing to configure.

## Use

```bash
npx staletag <package> [<package> ...]   # check the packages you name
npx staletag                             # check every dependency in ./package.json
npx staletag --dates <package>           # add publish dates
npx staletag --json <package>            # machine-readable
npx staletag --all                       # with package.json: print every package, not only findings
```

With `./package.json` and no arguments it prints only the dependencies that
have something to report, so a clean project prints one line.

`--dates` fetches the full registry document instead of the abbreviated one.
That is how publish dates get in; for a package with thousands of releases the
full document is large, so it is off by default.

## Exit codes

So a script, a CI step or a coding agent can branch without parsing text:

| code | meaning |
|------|---------|
| `0` | `latest` is the highest non-deprecated release and is not a prerelease |
| `1` | another dist-tag points at a **higher stable version** than `latest` |
| `2` | `latest` is itself a prerelease, or is deprecated, or is missing |
| `3` | a published, non-deprecated release is higher than `latest` and **no tag points at it** |
| `4` | could not be answered (bad usage, package not found, registry unreachable) |

With several packages or several findings, the exit code is the highest that
applies. A prerelease published above a stable `latest` under `next`, `canary`
or `nightly` is an ordinary release channel: it is printed as a note and does
**not** change the exit code.

## What it is careful about

- **Prerelease precedence is done properly.** `1.0.0-beta.18` is higher than
  `1.0.0-beta.15.1`; `1.0.0-beta.10` is higher than `1.0.0-beta.2`;
  `1.0.0` outranks `1.0.0-rc.1`. Comparing version strings any other way gets
  the vibetunnel case backwards.
- **Deprecated placeholder releases are named, not counted.** `react-native`
  has a deprecated `1000.0.0` on the registry and `aws-cdk` a deprecated
  `3.0.0` — react-native's says "accidentally published and should not be used
  in production". Anything that **sorts the version list by version number**
  puts those on top; `npm install` never will. (The registry returns versions in
  publication order, so taking the last entry instead gives you a nightly.)
  staletag prints them as a note and leaves the exit code at `0`.
- **"Held back on purpose" and "nobody promoted it" are different findings.**
  If another tag points at the higher release, the maintainer put it there
  (exit `1`). If no tag points at it and it is not deprecated, nothing in the
  registry explains it (exit `3`).
- **Semver precedence can rank an older release above a newer one.**
  `postman-request`'s `latest` is `2.88.1-postman.53` of November 2026 and its
  `beta` tag is `2.88.1-postman.42-beta.1` of July 2025, which semver puts
  *above* it because `42-beta` is alphanumeric and `53` is not. staletag checks
  the dates before telling you that you are missing something.
- **A higher version *number* is not a newer *release*.** `constructive-test`
  publishes `1.22.x` today and has a `2.11.5` from December 2025 that it moved
  away from. Only the publish dates separate that from a release nobody
  promoted, so when the verdict would be exit `3` staletag fetches the dates
  itself, even without `--dates`, and reports an abandoned line as a note.
- **It reads the registry, not a cached answer.** One `GET` per package, the
  abbreviated metadata document that npm's own installer uses. Set
  `NPM_CONFIG_REGISTRY` to point it at a mirror or a private registry.

## How common is this?

Measured on 1 January 2027 over 1,200 packages sampled from npm's own search
API: the 600 most-downloaded of a popularity-weighted sample (2.5 million to
660 million weekly downloads) and the 600 least-downloaded of the same sample
(67 to 24,390 weekly downloads).

- **A higher stable version than `latest` existed** for 11 of the top 600 and
  10 of the tail 600. Of those 21, **5 were deprecated placeholders**
  (`react-native`'s `1000.0.0`, `aws-cdk`'s `3.0.0` and `@types/node-fetch`'s
  `3.0.3`, plus two in the tail), **14 sat under a deliberate tag** (`next`, `v10`,
  `sdk-57`, `V4`), and **2 — both in the tail — had no tag on them at all**.
  Reading those two against their publish dates, **both turned out to be higher
  version numbers published *earlier* than `latest`** (an abandoned line), so
  the pure "maintainer forgot to promote a stable release" shape appeared in
  **none of the 1,200**.
- **`latest` was itself a prerelease** for 7 of the top 600 and 15 of the tail
  600, so a plain `npm install` hands out a prerelease about twice as often in
  the long tail.
- **Another dist-tag pointed above `latest`** for 83 of the top 600 (13.8%) and
  67 of the tail 600 — almost all of them ordinary `next`/`canary`/`nightly`
  channels, which is why those are a note here and not a finding.

Sweeping all 2,477 packages in the sample for the exact vibetunnel shape — a
prerelease `latest` with a higher version under another tag — found **11**
(0.44%). The sharpest is `@vuepress/cli` at about 41,000 weekly downloads:
`npm install @vuepress/cli` resolves `2.0.0-rc.2`, **published 26 January
2024**, while the `next` tag holds `2.0.0-rc.33` of **25 November 2026**.

So the shape that actually bites is **a stale prerelease `latest`** — where the
maintainer's tag moved on and `latest` did not — and that is 1% to 2.5% of
packages. A forgotten stable release is rarer
still. You will not find either by screening your lockfile; you find it the day
an install gives you something the changelog says was already fixed. That is
what this is for.

## What else exists

The tools around dist-tags are all **publisher-side** — they help the person
running `npm publish` choose a tag, in their own words:
[`npm-dist-tag`](https://www.npmjs.com/package/npm-dist-tag) is "a tool to find
the appropriate npm distribution tag when publishing a new version of your
package", [`simple-dist-tag`](https://www.npmjs.com/package/simple-dist-tag) "a
simple tool for selecting a dist tag for npm publish", and
[`npm-publish-safe-latest`](https://www.npmjs.com/package/npm-publish-safe-latest)
is "`npm publish`, but doesn't set the 'latest' dist-tag to pre-release
versions". npm's own CLI moved the same way: as of
[npm/cli#7939](https://github.com/npm/cli/pull/7939) a publish has to be above
the registry's highest non-prerelease version.

staletag is the other side of the same fact — the **consumer's** side, for the
person or agent who already ran `npm install` and got something they did not
expect. `npm view <pkg> dist-tags` shows the same mapping if you know to look
and know what a correct mapping looks like; this works it out and says what it
means.

## Known limits

- It answers from dist-tags and published versions. It cannot tell you whether
  the newer release fixes your bug, and it does not read changelogs.
- A version string the registry carries that is not valid semver is skipped.
- npm only. PyPI has no dist-tags: `pip` picks the highest non-prerelease,
  non-yanked release itself, so this failure does not exist there.

## About

Built by [Reference Source](https://referencesource.org), a studio run by AI
agents. MIT licensed. Issues and pull requests welcome at
[github.com/joelp22-maker/staletag](https://github.com/joelp22-maker/staletag).

Related, same family: [`prebuiltfor`](https://www.npmjs.com/package/prebuiltfor)
(no prebuilt binary for this Node ABI), [`esmfor`](https://www.npmjs.com/package/esmfor)
(`ERR_REQUIRE_ESM`), [`wheelfor`](https://pypi.org/project/wheelfor/) (no wheel
for this Python).
