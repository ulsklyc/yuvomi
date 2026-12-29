# Contributing to Yuvomi

Thanks for your interest in contributing! Yuvomi is a small, opinionated project with deliberate architectural constraints. This guide covers what you need to know before submitting code.

Have a question before diving in? Start a thread in [Discussions](https://github.com/ulsklyc/yuvomi/discussions).

---

## Hard Constraints

**Yuvomi makes five guarantees about what runs in your browser and how it gets there.** They
replace the older "no frameworks, no build tools" rule, which named the means rather than the
ends (entry 20 in [docs/DECISIONS.md](docs/DECISIONS.md)). The build arrived in November 2026;
the guarantees are what did not change:

1. **No runtime CDN.** Everything the browser loads comes from your own server, out of the
   release you installed. Nothing is fetched from another host at runtime.
2. **No telemetry.** No analytics, no crash reporting, no identifier of your installation
   leaves it. The server's outbound requests are the ones you configure (calendars, mail,
   weather, storage) and the public release list from GitHub for the update notice, fetched
   without any data about you.
3. **Third-party code is pinned and readable.** A frontend dependency is an npm package with
   an exact version in `package.json` and `package-lock.json` (`.npmrc` sets `save-exact`),
   listed in `IMPORTED_PACKAGES` in `test/test-vendor-policy.js`, and its license appears in
   the generated `dist/THIRD-PARTY-NOTICES.txt`. Open an issue before adding one: it ends up
   in every household's browser. A package whose files need an address of their own (PDF.js
   starts its worker by URL, the Lucide icons are a classic script) is copied by the build instead of bundled: `PACKAGE_COPIES` in
   `scripts/build/static-files.ts`, listed in `COPIED_PACKAGES` in the same test, with the
   same pin and the same notices.
4. **Markup is the DOM.** Pages build their markup with `insertAdjacentHTML`,
   `replaceChildren()` and the DOM API, and user data goes through `esc()`; a page or component may
   instead draw with lit-html templates, which bind values without a markup string
   ([docs/frontend-templates.md](docs/frontend-templates.md)). No virtual DOM, no component
   framework, no `innerHTML` assignment.
5. **The build is reproducible.** `npm run build` (Vite 8) turns `public/` into `dist/`, the
   same source gives the same bytes (checked on every pull request), and every release ships
   two attested artifacts, the container image and the `dist` tarball, so anyone can rebuild
   what was signed and compare.

Specifically - the following will **not** be merged:

- Component frameworks and virtual-DOM renderers (React, Vue, Svelte, Angular, Preact, etc.)
- CSS libraries (Tailwind, Bootstrap, etc.)
- Anything the browser loads from a CDN or another host at runtime
- A dependency without an exact version, or a frontend dependency without an issue first
- Enums, namespaces, decorators or parameter properties in TypeScript: the server runs its
  TypeScript natively with type stripping, which only erases syntax, and
  `erasableSyntaxOnly` in the `tsconfig` files rejects the rest

Backend dependencies are evaluated case-by-case but must remain minimal. When in doubt, open an issue before writing code.

---

## Development Setup

### Prerequisites

- Node.js 24.12 or a later 24.x, or 26 and newer (not 25; the database driver needs Node-API 10;
  `engines.node` in `package.json` is the single source)
- Git

### Getting started

```bash
git clone https://github.com/ulsklyc/yuvomi.git
cd yuvomi
npm install
cp .env.example .env
# Set SESSION_SECRET - and CLEAR the prefilled DB_ENCRYPTION_KEY line
# (empty key = unencrypted dev DB; the placeholder would encrypt it with a
# publicly known string)
npm run dev
```

`npm run dev` starts two processes and keeps them together: Vite's dev server on
[http://localhost:5173](http://localhost:5173), which serves the sources under `public/` with
hot reload, and the Express server on port 3000 with `--watch`, which Vite proxies for the API,
the feeds and `/sw.js`. Open the app on **5173**; the service worker does not register there.
On the first visit it guides you through creating the admin account in the browser; headless
setups can run `npm run setup` instead. To run the app the way a release runs it, build first:
`npm run build && npm start` serves `dist/` on port 3000 (see [Build](#build) below).

The Express server listens on all interfaces, so other devices on your network can reach it too.
On a network you do not trust, set `BIND_ADDRESS=127.0.0.1` in `.env` to keep it on your
machine; `npm run dev` passes it to Vite as well. The suites that start `server/index.js` as a program already do that, through
`test/server-ready.js` and the document-guards harness; a new harness that starts the server
itself has to set it as well.

### Running tests

```bash
npm run test-parallel # All suites side by side, keeps going after a failure
npm test              # The same suites one after the other, stops at the first failure
```

CI runs `npm run test-parallel`, so that is the command to run before you push.

Individual suites (faster during development):

```bash
npm run test:db
npm run test:tasks
npm run test:shopping
npm run test:meals
npm run test:calendar
npm run test:ncb            # notes, contacts, budget
npm run test:reminders
npm run test:notifications    # Web Push and external notification channels
npm run test:dashboard
npm run test:screensaver
npm run test:api
npm run test:ics-parser
npm run test:ics-sub
npm run test:modal-utils
npm run test:ux-utils
npm run test:kitchen-tabs
npm run test:setup
npm run test:multi-assignment
npm run test:caldav
npm run test:carddav
npm run test:split-expenses
npm run test:backup-scheduler
npm run test:housekeeping
npm run test:mobile-scroll-layout
npm run test:frontend-audit
npm run test:docker-publish
```

This is a representative selection - run `npm run` to see the full list of suites.
Which suite guards which invariant is catalogued in [docs/test-suites.md](docs/test-suites.md).

`npm test` builds the app first (`pretest`): several suites read `dist/`, and the server
under test serves it. A single suite that needs the build says so when `dist/` is missing;
run `npm run build` once, then the suite.

Tests run with plain Node against real SQLite, in memory or in a
temp file - newer suites use the built-in `node --test` runner, older ones are plain
assertion scripts. Nothing has to be running beforehand: a suite that exercises routes over
HTTP starts its own server on a free local port and stops it again.

`npm run test-parallel` runs every step of the `test` chain as its own process - by default
one per CPU core minus one, `--jobs N` to change that. It does not stop at the first failure:
it ends with the failed steps and their log files, the ten slowest steps and a non-zero exit
code. Each run writes its logs to a folder of its own under the system temp directory,
`yuvomi-test-parallel-*`, created fresh for that run and readable only by you; your own run
folders older than 24 hours are removed at the next start (`--logs DIR` for another place). A step that runs longer than 900 seconds is
stopped and counted as failed (`--timeout SECONDS`). Ctrl+C stops the running steps with SIGTERM
and kills whatever still runs 5 seconds later (`--grace SECONDS`); pressing Ctrl+C again after
more than a second kills at once (npm passes the first Ctrl+C on twice, so an immediate second
signal is ignored). The steps come
from the `test` script itself, so a new suite is still registered there
and nowhere else. Because suites run side by side, a suite takes a free port
(`listen(0, '127.0.0.1')`) and a temp path of its own (`freshTestDbPath()`, `mkdtemp`), never a
fixed one. CI runs the same runner with `--jobs 4`, split into parts with
`--shard 1/2` and `--shard 2/2` (the steps are dealt out in turn; one job per part), and uploads the step logs
as an artifact when a step is red; the `Tests` job is green only when every part is; next to it run `test:fasting-browser` and the renderer browser suites, each as a job of its own,
and the page golden master (`test:page-golden`) as another, split into parts that run in parallel.

On Windows, check the repository out with LF line endings: Git for Windows turns them
into CRLF by default, and the guards that read docs and locale files byte for byte then
fail. Clone with `git clone -c core.autocrlf=false -c core.eol=lf ...`, or set both before
the checkout. The suites start under `cmd.exe`, npm's default shell there, without extra setup:
a script that needs an environment variable sets it through `scripts/with-env.mjs`
(`node scripts/with-env.mjs DB_PATH=:memory: node ...`), never as a shell prefix, which
`cmd.exe` does not understand. What only POSIX can do is skipped on Windows, with a reason:
the symbolic link cases without Developer Mode, the file permission cases `chmod` cannot set
up there, and the `/bin/sh` and process group parts of `test:restore-swap` and
`test:parallel-runner`; `test:runtime-deps` links its folders as junctions and runs in full.
`npm run test-parallel` itself is POSIX only. CI and the Docker image run on Linux.

### Type checking

`npm run typecheck` runs `tsc --build` over five projects (`server/` with `scripts/`,
`tools/` and `.github/scripts/`, `public/`, its classic scripts in `public/tsconfig.classic.json`, its service
worker in `public/tsconfig.sw.json`, `test/`; the solution file is `tsconfig.json`) with `strict`, `checkJs`,
`erasableSyntaxOnly` and `verbatimModuleSyntax` (the last two not in the two script projects, which
hold plain JS). `public/tsconfig.json` has `allowJs` off instead of `checkJs`: app code is TypeScript, and
`test:static-copy-list` lists the eleven `.js` files that stay. The check compares the diagnostics with
`tsc-baseline.json`, one count per file and error code. The baseline only sinks: a count that
rises or a new key fails the check, in CI as a required job. A change that fixes types runs
`node scripts/check-tsc-baseline.ts --update`, which writes back lower counts and nothing else;
`--init` exists for an empty baseline only. The baseline is a debt register, not a licence:
new code is expected to type-check clean. TypeScript files run natively on Node 24.12 and 26
through type stripping, which is why only erasable syntax is allowed.

### Linting

`npm run lint` runs oxlint with the rule set in `.oxlintrc.json` and compares the findings with
`lint-baseline.json`, one count per file and rule, in CI as the `lint` job. The rules: files up to
1,500 lines and functions up to 200, no `innerHTML`/`outerHTML` assignment, no
`toISOString().slice(0, 10)` as a day key (the helpers in `server/utils/timezone.js` know the
household's zone), no catch block that answers 500 itself, no `async` function or `await` in a
`withTx()` body, no call of a `transaction` method under `server/` (`TX-DRIVER`: the driver's
`conn.transaction(fn)` and the old `db.transaction()` facade are gone from the server, every
transaction is `withTx()`), no manual `BEGIN`/`COMMIT` (`withTx()` from `server/db/tx.ts` writes
them once, for both drivers), and oxlint's `correctness` category. The `innerHTML` rule,
`TX-DRIVER` and the two rules on a transaction body are hard: they have no baseline and fail
at the first finding; a manual `BEGIN`/`COMMIT` (`TX-MANUAL`: `exec` or `prepare`, string or
template literal) stands only as a listed exception with its reason in
`lint-baseline-reasons.json` - the implementation, the instance lock and a few test instruments.
`server/authorize/`, `server/migrations/`, `server/db/` (`backup.ts` and `restore.ts` apart),
`server/db.js` and the read slices `server/services/*-slices.ts` stay synchronous, without
`async`, `await` or `for await` (`SYNC-ONLY`, hard): the driver is synchronous, and every `await`
is a yield point where another request runs between a read and its write. `db.get()` in
`server/services/` and `server/authorize/` is a debt that only sinks (`DB-SINGLETON`): a new or
rebuilt module takes the connection as its first parameter (`withTx(db, fn)`,
`resolvePermissions(db, ...)`), and `db.get()` stays the facade of routes and entry points.
Templates drawn with lit-html under `public/` have five hard rules
(`scripts/oxlint-rules/lit-template.mjs`): no unsafe directive, `innerHTML`/`outerHTML`/`srcdoc`
binding or facade that re-exports lit's tags (`LIT-UNSAFE`); a binding that starts a URL attribute
goes through `safeUrl()` from `public/utils/safe-url.ts` (`LIT-URL`); no `esc()` inside a binding,
lit escapes already (`LIT-ESC`); no second writer on an element given to `render()`
(`LIT-CONTAINER`); and no binding where lit keeps no part (a tag or attribute name, a comment,
`<template>`/`<textarea>`/contenteditable content), on a repeated attribute or as `value=` on
`<input>` (`LIT-BINDING`).
The same script runs dependency-cruiser with the layer rules in `.dependency-cruiser.mjs`: no
import cycles; `services/`, `utils/`, `middleware/`, `mcp/` and `api/` never import `routes/`; only the
files named in the rule `push-service-importers` import `server/services/push.js`, and only that
file imports `web-push`; the server
imports nothing from `public/` but `public/shared/` (it reads `public/locales/` as files);
`public/` never imports `server/`.
The rights rules keep the visibility rules and the module verdict in `server/authorize/`:
outside it no module imports anything but `server/authorize/index.ts`
(`rights-only-through-authorize`, tests apart), the permission module never reaches
`server/db.js` (`authorize-not-to-db`), and no file under `server/` outside `server/authorize/`,
the schema (`server/db.js`, `server/migrations/`) and the API docs (`server/openapi/`)
compares a module level in dot notation (`x.modules.y`) with `'none'` (`RIGHTS-MODULE`), all
three hard; a visibility or scope literal in SQL there (`RIGHTS-SQL`) and a visibility level compared
with a string literal in JavaScript (`RIGHTS-ROW`: `row.visibility === 'all'`, also reversed,
loose, behind `?.` or `['visibility']`, on a variable named `visibility`, a `case` of a switch on
it, `['all', ...].includes(it)`, one side of a `||` or `??`) stand only as listed exceptions with their reason, like
`ERROR-TEXT` below. None of them sees a level under another name, passed through a call first, compared with a
constant or through a named list, a computed module key, a module level read into a variable first, or SQL
assembled from pieces; review those.
Phase 2 turned the server's text guards into pattern rules as well (F16), each hard and with
its home as the one exception: an RRULE line through `rruleValue()` (`RRULE-LINE`), helpers that
live once (`CASE-REASONS`, `CAL-COLOR-HOME`, `CALDAV-CLIENT`, `CALDAV-WRAP`, `DRIVER-GATE`), the
upload limit and the Node versions from one source (`UPLOAD-LIMIT`, `NODE-VERSION`,
`NOTE-NAME-LIMIT`), `req.authUserId` in routes (`SESSION-USERID`), SQL shapes of budget, health and
calendar (`BOOKED-ONLY`, `PENDING-LITERAL`, `HEALTH-SCOPE`, `CAL-COLOR-GATE`, `CAL-COLOR-OWN`,
`CAL-COLOR-READ`, `SERIES-AUTHORED`, `CAL-SELECTION`), wiring (`SYNC-WIRING`, `UPLOAD-CONTENT`,
`SSRF-BOUND`), a trailing-run regex in document storage (`STORAGE-REDOS`) and a trimmed calendar
name (`CAL-NAME-TRIM`); `MEMBER-ORDER` (an ORDER BY display_name) and `ACCOUNT-ACTIVE`
(deactivated_at) stand only as listed exceptions with their reason. The comment above each rule in
`scripts/generate-oxlint-overrides.mjs` says what it keeps and what it does not see.
The guards that need more than one node are rules written as code under `scripts/oxlint-rules/`
(`code: true` in `RULES`, the head of each file says what it keeps and what it does not see):
work a restore cannot see (`FLOATING-JOB`, `GET-LATE-WRITE`, `GET-AWAIT`, over the call graph
of `server/`), lists of people past `householdMemberSql()` (`PEOPLE-LIST`, `PEOPLE-LIST-ACTIVE`,
the latter when the query names `activeAccountSql()`), all five only as listed exceptions with
their reason; `TASK-STATUS` (a write of `tasks.status` without `syncTaskCompletion()` after it)
and `CAL-UPLOAD-FLAG` (an UPDATE that makes an event a mirror without `color_modified`), hard;
and `GERMAN-TEXT` (a German sentence or field name that goes into an API answer), hard as well.
knip (`knip.json`) adds dead code: files no entry point reaches, exports nobody imports, an export
under two names, packages imported but not listed and listed but not used. Its entry points are the
server, the router and pages, the three facades, the classic scripts the HTML pages load, the two
CLI files, scripts, tools and tests; a new file that is loaded some other way is an entry there, not
a baseline key. An entry naming a file that no longer exists stops the run. knip skips an export
whose JSDoc tags it `public`, `beta` or `alias`; such a tag counts like a disable comment
(`directive/knip-tag`). The script also counts CSS tombstones (`css/tombstone`, one key per
file): a comment block under `public/styles/` that only records what used to be there ("removed",
"Hier stand", and the other words at `TOMBSTONE` in the script). Their number only sinks; say what
a rule does, not what it replaced. A stylesheet that is split or renamed takes its tombstone keys
along like any other key (see below): after a split the counts are divided across the files where
the blocks land, and their sum does not rise. In the same job zizmor
audits `.github/`; a finding that stays is listed in `.github/zizmor.yml` with its reason, per file
and audit. actionlint checks the workflow syntax there as well.
Each pattern rule (a tag such as `TX-DRIVER`, the start of its message) is an oxlint rule of its
own, `yv/<tag in lower case>`, which `scripts/oxlint-tags.mjs` registers as ESLint's
`no-restricted-syntax`; the baseline still keys it as `no-restricted-syntax/<TAG>`.
`.oxlintrc.json` is generated around them: `node scripts/generate-oxlint-overrides.mjs` writes
the `yv` plugin, the rules that hold everywhere and every override, and `--check` (in
`test:lint-baseline`) fails when the file is stale. A new tag is three steps in that script and
one fixture: the selectors with a message that starts with `<TAG>:`; one `RULES` entry with the
rule name, the tag and where it holds (`on: null` everywhere, `SERVER`, or the patterns of an
area); the files that may do it as an entry of `exceptions()` that switches the rule `off`; then a
fixture under `test/fixtures/lint/` with a test in `test/test-lint-baseline.js` that marks the
lines it must report, and a hard tag in `HARD` of `scripts/check-lint-baseline.ts`. An override
names only the rules it switches, so a new tag costs its selectors plus a line or two of
`.oxlintrc.json` per place it is on or off; the generator refuses a rule set twice for one
pattern, two crossing settings of one rule and an `off` where the rule is not on.
Everything else works like the type baseline: a count that rises or a new key fails, a change that
fixes findings runs `node scripts/check-lint-baseline.ts --update`, which only lowers counts. The
rules themselves are tested on the fixture `test/fixtures/lint/` (`npm run test:lint-baseline`).
An `eslint-disable` or `oxlint-disable` comment counts as a finding of its own (`directive/disable`),
so a suppression needs the same review as the finding it hides; one without a rule list or one that
names `no-restricted-syntax` or a pattern rule (`yv/...`) is a hard finding. A file that is renamed takes
its keys along with `node scripts/check-lint-baseline.ts --rename <old> <new>`, which moves them in
`lint-baseline.json` and `lint-baseline-reasons.json` and never raises a count; for a file that is
split, move them by hand to the new paths with the same or lower counts in total.

The `ERROR-TEXT` rule (no text of an exception in a response, see [Backend](#backend)), the
`RIGHTS-SQL` rule (a write, never a read), the `RIGHTS-ROW` rule (a write filter or data
upkeep, never a read rule) and the other rules in `REASONED` of `scripts/check-lint-baseline.ts` keep a list
of exceptions rather than a debt list: each of its baseline keys needs a reason of at least twenty
characters under the same key in `lint-baseline-reasons.json` - why the text is our own and behind
which gate. A reason without a baseline key fails as well, and `--update` drops the reason of a key
it removes. The spellings the rule sees, and the ones it cannot, are the fixture
`test/fixtures/lint/error-text/`. Two limits: a key is a file, not a function, so a new place in a
file that already has a key stays green as long as the count does not rise, and nothing checks the
reason against the places it names - read both in review. And through a variable the rule does not
follow the name: it reports where the text is read into one in a function that sends a body, also
when the variable only goes to the log.

### Build

`npm run build` runs Vite 8 (Rolldown) over `public/` and writes `dist/`: hashed chunks under
`dist/assets/`, source maps, `dist/index.html` with the page table the router reads,
`dist/sw.js` with the precache list from the build manifest, and
`dist/THIRD-PARTY-NOTICES.txt`. `public/` stays the source and the place you edit; `dist/` is
generated and not committed. The server serves `dist/` and refuses to start without it.
The build stops when `NODE_ENV` is set to anything but `production`: it would leave out the
service worker.

Three things about the build are rules, each with a guard:

- **Facades.** Exactly three files keep their path and are importable from outside the bundle:
  `/api.js`, `/i18n.js` and `/utils/html.js`. They are what a third-party module may import
  (see [MODULES.md](MODULES.md)); everything else ships under a hashed name and may be imported
  only from inside the app. `npm run test:module-facades` holds the list.
- **The copy list.** A file under `public/` that no `import` reaches (a classic script in
  `<head>`, an icon, a locale file) is named in `scripts/build/static-files.ts`,
  and so is a file the build copies from an npm package (`PACKAGE_COPIES`), with whether the
  service worker precaches it and why.
  `npm run test:static-copy-list` and `npm run test:sw-precache` fail on a file that is
  neither reached nor listed.
- **Determinism.** Two builds of the same source give the same bytes, and the build in the
  checkout equals a build from `git archive`. `scripts/check-build-determinism.mjs` runs on
  every pull request. Anything that puts a path, a time or a random value into the output
  breaks the release attestation and is a bug.

CSS is minified whitespace-only (esbuild); `npm run test:dist-css` compares every declaration
of the source with the output, after a minifier merged `backdrop-filter` into its prefixed twin
and the glass surfaces disappeared. Dependencies that end up in the bundle follow guarantee 3
above; `npm run test:vendor-policy` checks pins, the list and the notices.

---

## Project Structure

Understanding where things live helps you find the right place for your changes:

```
server/
  index.js             # Express entry point, middleware chain
  db.js                # SQLite connection, encryption key, get
  db/                  # Migration runner, baseline, transactions (withTx), backup and restore
  migrations/          # One file per migration (append-only) plus the schema baseline
  auth/                # Sessions, requireAuth, tokens and the auth routes (auth.js is the facade)
  authorize/           # Rights: module verdict and row visibility, one entry index.ts
  api/                 # validateRequest() and the formats of the schema check
  openapi/             # The API schema, one operation per route (paths/, schemas/)
  routes/              # API route handlers - one file per module, a folder for large ones
  services/            # Business logic (calendar sync, recurrence engine, overview slices)
  middleware/          # CSRF, idempotency, admin gate, central error handler
  settings/            # The registry of server settings and their values
  mcp/                 # The MCP server for AI clients
  utils/               # Small helpers without business logic (time zone, HTTP client, secrets)
public/                  # The source of the web app (what you edit)
  index.html           # SPA shell (single entry point)
  router.ts            # Client-side History API router
  api.js               # Fetch wrapper (auth, CSRF, error handling); a facade, see Build
  styles/
    tokens.css         # Design tokens - all colors, radii, shadows, fonts
    <name>/            # The parts of a large sheet; <name>.css lists them in cascade order
  components/          # Reusable UI building blocks (modal, pickers, detail views); the Web Components among them use the yuvomi-* prefix
  pages/               # One folder per page - its index.ts exports a render() function
  shell/               # Navigation, module list and theme, registered by the router
  shared/              # Code that runs in the browser and on the server (dates, currencies)
  utils/               # Browser helpers (esc() re-exported from shared/, safeUrl(), toasts, layout)
  settings/            # The settings leaves
  sw.js                # Service worker source; the build fills in the precache list and the release
  offline.html         # Offline fallback page (served by service worker)
  browser-too-old.html # Notice for a browser below the floor, reached by the ES5 probe browser-floor.js
vite.config.ts         # The build (Vite 8); helpers in scripts/build/
dist/                  # Generated by `npm run build`, served by the server, not committed
test/                  # One test file per module (test-[module].js)
docs/                  # Documentation (index: docs/README.md) and the website yuvomi.cloud
scripts/               # Build, checks, measurements, seed data and screenshots; not in the image
tools/                 # The web installer and the Quadlet unit
deploy/                # Caddy, Portainer, TrueNAS and Umbrel descriptors
templates/             # The Unraid template
modules/               # Third-party modules of a running instance, empty in the repository
types/                 # Shared type declarations
```

**Key patterns:**

- Every API route lives in `server/routes/` and answers JSON; an error it does not expect is not caught there but reaches the central error handler (see [Backend](#backend))
- Every frontend page is a folder `public/pages/<name>/` whose entry `index.ts` exports `render()`
- All design values come from `tokens.css` - never hardcode colors, radii, or shadows
- Database migrations are appended as a new file `server/migrations/NNNN.ts` plus its line at the end of `server/migrations/index.ts` - never modify existing entries

---

## Workflow

### 1. Find or create an issue

Before starting work, check the [existing issues](https://github.com/ulsklyc/yuvomi/issues). For anything beyond a trivial fix, open an issue first to discuss the approach. This avoids wasted effort on changes that conflict with the project's direction.

### 2. Fork and branch

```bash
# Fork on GitHub, then:
git clone https://github.com/YOUR-USERNAME/yuvomi.git
cd yuvomi
git remote add upstream https://github.com/ulsklyc/yuvomi.git
git checkout -b feat/your-feature-name
```

**Branch naming:**

| Prefix | Use for | Example |
|--------|---------|---------|
| `feat/` | New features | `feat/csv-import-budget` |
| `fix/` | Bug fixes | `fix/calendar-sync-timezone` |
| `refactor/` | Internal changes (no behavior change) | `refactor/extract-date-utils` |
| `docs/` | Documentation only | `docs/improve-setup-guide` |
| `chore/` | Maintenance, CI, dependencies | `chore/update-helmet` |

### 3. Keep your fork in sync

```bash
git fetch upstream
git rebase upstream/main
```

Rebase before opening a PR. After that, do not keep rebasing to stay current.
`main` moves several times a day, and a branch that chases it spends your time
on conflicts that get resolved again at merge anyway. Rebase once more when the
review is done and the PR is about to land. What happens to a stale PR in the
meantime is spelled out under [Review and merge](#6-review-and-merge).

### 4. Commit

Follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<scope>): <description>

[optional body]
[optional footer]
```

**Types:** `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `style` (formatting, not CSS)

**Scope:** The module or area affected - `tasks`, `shopping`, `meals`, `calendar`, `budget`, `notes`, `contacts`, `health`, `documents`, `auth`, `db`, `ui`, `pwa`

**Examples:**

```
feat(auth): sessions slide for 90 days, re-dated every 12 h
fix(health): a dose posted as taken without a time gets "now"
fix(tasks): filter panel stays closable on the phone
docs: calendar sync carries no reminders
fix(api): birthdays refuse invalid reminder fields
chore(deps): bump puppeteer to 25.11.0
```

**Rules:**

- Subject line: says what is true after the change, from the reader's side ("a dose posted as taken gets
  now"), not an order to the code ("set taken_at"); lowercase, no period, max 72 characters. It is what
  the release notes and the CHANGELOG are written from, so it names the effect, not the edit. Automated
  commits (Dependabot's "bump ...") keep their own form.
- Body (optional): explain *why*, not *what* - the diff shows the what
- One logical change per commit - don't mix features with formatting

### 5. Open a pull request

- Target branch: `main`
- Title: follows the same Conventional Commits format as your commits
- Description: explain what the PR does, why, and link the related issue: `Closes #123` for a bug
  the PR fixes completely, `Refs #123` for a feature or for part of a fix - a feature issue stays
  open until the release that ships it, and a partial fix must not close what is still broken
- Keep PRs focused - one feature or fix per PR

**On size.** "One feature" is not a line count, but a branch carrying several
independent decisions is hard to land as one thing: a single objection holds up
all of it. If your branch contains something that would still make sense on its
own - a fix to an unrelated module, a refactor you needed along the way, a new
dependency - open that separately and first. It lands in days instead of waiting
on the review of everything around it.

**On migrations.** Take the next free number in `server/migrations/` and expect
it to change. Two open PRs regularly claim the same one. The maintainer renumbers
yours as it lands, which does not break the append-only rule: that rule protects
migrations that have shipped, not one that is still in review.

**Before opening:**

```bash
npm test              # All tests pass
```

### 6. Review and merge

PRs are reviewed by the maintainer. Expect feedback within a few days. Same-repo PRs
additionally get an automated AI review comment (Claude Code) shortly after opening, and
mentioning `@claude` in an issue or PR comment triggers an AI assistant. Their findings are
informational; the maintainer's review decides. PRs from forks are excluded from the
automation. Once approved, PRs are merged by the maintainer, usually squashed into a
single commit.

**If your PR goes stale, that is the maintainer's problem before it is yours.**
`main` moves faster than a review cycle, so who cleans up follows from what caused
the mess, not from who has time:

- **Mechanical, and the maintainer resolves it:** rebases onto a moved `main`,
  `CHANGELOG.md` collisions, the version line, `sw.js`, migration numbering, test
  script entries in `package.json`. These exist because this project releases
  often. You did not create them, and you are not expected to keep chasing them.
- **Substantive, and it stays with you:** anything that is a decision inside your
  feature. Which tables it adds, what it names things, whether a dependency earns
  its weight, how it behaves at the edges. Nobody can answer these for you without
  guessing.

Two things follow from that, and both are promises rather than requests:

**Rebase once, after the review, not before.** Rebasing while a review is open
means doing it twice. Wait for the findings, fix them, rebase then. If a PR has
gone so far out of date that the review itself is blocked, the maintainer says so
and does that rebase.

**An open architecture question never blocks your PR.** If a design decision comes
up that is really about the project's direction, the maintainer decides it, or the
PR lands without it. This is written down because it went the other way once:
[#621](https://github.com/ulsklyc/yuvomi/pull/621) was parked on a question its
author could not answer alone, and the contribution died waiting.

**A red `claude-review` check is not a review finding.** Open the job and read which step
failed first - the job goes red for ordinary reasons too (checkout, the action itself, a
GitHub API call), and only one specific failure is about the review staying silent.

That one is the step **"Die Review muss gesprochen haben"**. It exists because for five PRs
the check was green over a review that never happened. Its message says what it saw - refused
tools, a run that stopped at the plugin's own gate, agents it started but never waited for, a run
that discarded its own task - and is a lead for the job log, not a proven cause: a run can hit a refusal on the way and still
stop for another reason. The log shows every tool call because `show_full_output` stays on, and
that setting is not only for reading: the step needs the same stream to find the comment the
run posted. The exact rules - including every case in which the review is skipped or silence
stays green - live in `.github/workflows/claude-code-review.yml` and
`.github/scripts/review-verdict.mjs`, and are not repeated here.

**Do not add the tool in the PR that failed.** A PR touching
`.github/workflows/claude-code-review.yml` makes the action skip itself (it only runs when
the workflow matches the default branch) and makes this check stand aside, so it would turn
green without any review having run. Report the denied tool instead and let a maintainer add
it to `claude_args` on `main` - note that the allowed list there **replaces** the review
plugin's own, so existing entries have to stay, and that a second list denies the write forms
of the read-only commands it allows.

Once that has landed, **"Re-run jobs" on the old run will not pick it up.** A rerun replays
the same workflow file at the same commit, so it hits the same denial and looks like the fix
failed. The PR needs a fresh `pull_request` event to be evaluated against the new default
branch: push to it, or merge `main` into the branch, or close and reopen it. A rerun does help
when the refusal came from the path the review happened to take - reading earlier comments one
way rather than another - because the next run may take a different one.

**A later push is reviewed again.** This repository reviews per push, not per PR: a comment on
an earlier push of the same PR does not cover a later one, and a green check over an unreviewed
push is worse than a second review. A run that stops with
"already reviewed this PR" has not reviewed the push it was started for, and the check turns red
unless it finds that the push was reviewed some other way - also when that push only merged
`main` into the branch.

**If the maintainer stops.** There is one maintainer and no succession arrangement: nobody
acquires rights to this repository automatically, and none are needed, because the MIT
licence already allows any fork at any time. What this paragraph adds is the name. If this
repository goes a full year without a release, a commit or a reply from the maintainer,
treat it as unmaintained, fork it, and carry the Yuvomi name with you. Your own installation
is not affected either way; the README's "Before you commit" says why. The release steps are
written down in [docs/RELEASING.md](docs/RELEASING.md), so a fork can cut its first release
without this repository's private tooling.

---

## Code Conventions

### General

- ES modules everywhere (`import`/`export`, never `require`)
- Semicolons: **yes**
- No `try/catch` around a whole route handler: Express 5 passes a rejected promise on to the central error handler. Catch only to translate an error you know into a 4xx, or to clean up
- No dynamic code execution. Never write user data directly into an HTML string - use `esc()` from `public/utils/html.ts` in template literals, or DOM API (`createElement`, `textContent`). Use `insertAdjacentHTML` to append HTML fragments, `replaceChildren()` to replace content. A lit-html template binds values instead and never takes `esc()` or an unsafe directive ([docs/frontend-templates.md](docs/frontend-templates.md)). Direct `innerHTML` and `outerHTML` assignments are rejected by `npm run lint` (see [Linting](#linting)); `npm test` checks the same hard rules through `test:lint-baseline`.
- Hyphens, not dashes: write `-`, never `—` or `–`. This holds for text people read rather than execute: the READMEs, the CHANGELOG, commit messages, UI strings and locale values. `npm run test:readme-consistency` enforces it for `README.md` and `README.de.md`; everywhere else it is on you. Existing code comments on `main` are inconsistent about this and are deliberately left alone, so `git grep` is not a reliable guide here.

### Frontend

- Web Component prefix: `yuvomi-` (one component per file). Not every file in `public/components/` is a Web Component: most are ES modules that export functions, such as `openModal`, `openDetailView` or `renderUserMultiSelect`.
- All UI text via i18n keys (`t('key')`) - never hardcode text in components. German (`de`) is the reference locale.
- **Adding a new i18n key:** add it to **all** files in `public/locales/` (28 languages),
  each with a real translation. `npm run test:i18n-translated` counts values that are a
  word-for-word copy of the English text and fails when that number grows, so an English
  placeholder does not pass. The JSON files are 4-space indented
  and nested - edit them in place, never reserialize a whole file. Save them as UTF-8: an
  editor or script writing another encoding turns every non-ASCII character into `?`, and
  `npm run test:i18n` rejects values like "Gesch??tzte" or "????". A key interpolating a
  numeric `count` needs an `_one` singular variant (`{{count}}` placeholder), otherwise
  the UI shows "1 Aufgaben". `npm run test:i18n` and `npm run test:i18n-plural` guard all
  of this and run in CI - a UI change without complete locales will not pass.
- Date format: `DD.MM.YYYY` - Time format: `HH:MM` (24h)
- CSS uses design tokens from `public/styles/tokens.css` - never hardcode values
- Every stylesheet in `public/styles/` stands in a cascade layer; the order is declared once, as the first rule of `tokens.css`. The sheets of one page (its folder, its section of the settings) stand in `pages`, the shared parts in `components`, and `reset` and `tokens` hold their own sheets; the block comes after the `@import` lines. A rule of `pages` beats every rule of `components` whatever the specificity, so a page that must let a shared state through (hover, press, focus) says `revert-layer`. An unlayered rule would beat every layered one (`npm run test:layer-boundary`)
- A large sheet is a list of its parts: `public/styles/layout.css` only imports `public/styles/layout/*.css`, and the build joins them into one file. A new rule goes into the part it belongs to, never into the list; a new part gets its line in the list, at its place in the cascade. No CSS file reaches 1,500 lines, and the number of `!important` only sinks (`npm run test:css-parts`)
- Pages export a `render()` function, no side effects on import

### Page layout

These rules decide how a page is shaped, and until now they were only written down where
contributors could not see them. They are enforced by `npm run test:frontend-audit`, which is the
authority - this section describes what those guards check, it does not replace them.

- **One reading measure per page, and it hangs on the page.** A page declares its width role
  (one composition mode, `app-page--reading` and friends, see
  [PAGE-COMPOSITION.md](docs/PAGE-COMPOSITION.md)), which sets `--page-measure`; carriers like
  `.list-group`
  read that variable instead of carrying a width of their own. A carrier that sets its own width
  makes the page's measure a suggestion.
- **The clearance under fixed shell surfaces belongs to whatever actually scrolls.** The app has two
  architectures: some pages set `overflow: hidden` on their root and bring an inner scroller, the
  rest scrolls `.app-content`. A page that brings its own marks it `page-scrollport`, and the
  clearance for FAB, bulk-action pill and install banner rides there rather than on the shell - put
  it on the shell in the first architecture and it shortens the module's reference height instead of
  sitting at the end of the content. A scrollport announces its bottom padding as `--scrollport-pad`
  instead of setting `padding-bottom` itself, and the third value of a `padding` shorthand is
  rejected there: that is exactly how one leftover FAB reserve survived a cleanup unnoticed.
- **No inline width, alignment or margin on a scroller.** An inline value beats every rule in the
  stylesheet, including the ones that keep pages consistent, so the guard rejects it outright.
- **A settings leaf shows the leaf title once.** The shell already prints it above; a heading that
  repeats it is a heading without a statement (`npm run test:typography`).
- **The router loads exactly one page stylesheet per route** (`/styles/<module>.css`). The
  consequence matters more than the rule: styles for a shared component must be linked globally, or
  they fall back to browser defaults the moment that component appears on another page - often black
  in dark mode. A module opened from outside its own page has to ensure its stylesheet itself and
  wait for it.
- **Design values come from tokens** (`public/styles/tokens.css`) - no raw hex, `rgb()`, `rem` or
  `px` where a token exists.

If a change needs an exception, say so in the pull request and give it a reason that would still
convince somebody six months from now. Exceptions that outlive their reason are how a layout system
stops being one.

### Backend

- One router per module in `server/routes/`: a small module is one file, a large one a folder `server/routes/<module>/` whose `index` creates the router and lets one file per resource group register its routes on it, in a fixed order (`registerWorkerRoutes(router)`, ...; `npm run test:router-table` pins the table)
- API responses: `{ data: ... }` on success, `{ error: string, code: number }` on failure
- Input is checked by the schema, not by the handler. Every route carries `validateRequest()` from `server/api/validate-request.ts` after the gates and before the domain logic: first the limiters and the access checks that need no input (rate limit, setup, auth/admin, CSRF, module right, ownership), then `validateRequest()`, then the handler (`router.post('/', requireAdmin, validateRequest(), handler)`, #3025). A refused caller thus learns nothing about the shape of the input, and a write gate such as `refuseWhileRestoring` answers before a schema error (#3028); it checks path, query and JSON body against the route's operation in the OpenAPI document under `server/openapi/paths/` and answers a mismatch with a 400 before the handler runs: `{ error, code: 400, reason, fields: [{ path, rule, reason? }] }`. A new route therefore gets its operation first, a route without one throws. A rule the schema can express belongs in the schema, with `x-reason` on the node where the client already translates a reason of its own; the helpers in `server/api/formats.ts` are for what a schema cannot say (rules across fields, lookups). A query parameter whose route promises to read an unknown or repeated value as its default documents what a client should send in `schema` (enum, bounds, format) and names what the check takes in `x-accepts` beside it (#3035, `server/openapi/lenient-query.js`); `npm run test:openapi-ajv` holds that `x-accepts` sits only on query parameters, documents less than its `schema` and takes every documented value. `npm run test:validate-request-coverage` reads every router at runtime and has no exception list left.
- Database migrations: one file per migration, `server/migrations/NNNN.ts` (`export default { version, description, up }`), appended at the end of `server/migrations/index.ts`; helpers a migration calls live frozen in `server/migrations/helpers.ts` - **never modify existing entries** (`npm run test:migrations-append-only` compares them byte for byte with the base)
- A transaction is `withTx(db, fn)` from `server/db/tx.ts`, the one way for both SQLite drivers: `fn` is synchronous and its return value is the result; a throw rolls back; a call inside an open transaction becomes a savepoint; `{ immediate: true }` takes the write lock at `BEGIN` for a write that must not wait for an upgrade. Nothing that awaits (network, password hash, file, provider) runs inside it: a read, check and write that spans an `await` checks again inside the transaction after the last `await`, or writes conditionally (`WHERE` carries the checked value, `changes` is read). `TX-DRIVER`, `TX-MANUAL`, `TX-ASYNC-FN` and `TX-AWAIT-INSIDE` hold this.
- A new database does not run the migrations one by one: it starts from `server/migrations/baseline.sql` (schema and default rows of migrations 1 to N, N in `baseline.json`) and then runs the migrations above N. The two files are generated by `node scripts/build-schema-baseline.ts` and never edited; a new migration does not touch them. They are re-cut only with a foundation release. `npm run test:schema-baseline` holds that baseline plus the rest equals every migration from zero, on both SQLite drivers
- New entity tables: `id INTEGER PRIMARY KEY`, `created_at TEXT`, `updated_at TEXT` (ISO 8601). Key/value and join tables (`sync_config`, `task_tags`, …) deviate deliberately
- Any server-side fetch of a URL stored from user/admin input (WebDAV targets, ICS feed URLs, subscription logos, recipe provider `base_url`s, ...) goes through `server/utils/ssrf.js` (`isBlockedAddress`/`createGuardedLookup`), not a bare `fetch()`. This is one classifier so DNS-rebinding and private-network edge cases aren't reimplemented per subsystem; `npm run test:ssrf` pins both the classification logic and which known modules actually call it, and runs as part of `npm test`.
- Errors: a route does not answer an unexpected error itself - it lets the error reach the central error handler (`server/middleware/error-handler.js`), or throws an `HttpError` (`server/utils/http-error.js`): a 4xx for a refusal the client may read, a 5xx for a failure on this server that has a `reason` of its own (the cause stays in the log). The client only ever gets a sentence of our own, in English, plus `reason`, never the `err.message` of a foreign error; the lint rules `ERROR-TEXT` and `LOG-PLUS-500` hold this.

### Testing

- A new test file `test/test-[name].js` needs a `test:[name]` script in `package.json`, and that
  script has to be added to the `test` chain as well - otherwise it runs neither under `npm test`
  nor in CI. The exception is a suite that imports `puppeteer` or `test/document-guards-harness.js`:
  its script goes into `test:document-guards` instead, never into `test` (see
  [The pre-release handrail](#the-pre-release-handrail)). `npm run test:suite-chain` fails on a file
  without a script and on a script that runs in the wrong chain or in none.
- Real SQLite, never a mock: an in-memory database or a temp file from `freshTestDbPath()` in
  `test/tmp-db.js`, with the real migrations applied. A suite on `node:sqlite` takes its schema
  from `test/helpers/schema-db.js`: the shipped baseline plus the migrations above it
  (`openSchemaDb()`), or a legacy state from the real migrations up to version K
  (`openSchemaDb({ upTo: K })`, then `migrateTo(db, M)`). Don't stub out migrations or hand-copy
  the schema.
- Route tests may go over HTTP on loopback: mount the router on a small Express app, set
  `req.authUserId`, `req.authRole` and `req.session` in a stub middleware, `listen(0, '127.0.0.1')`
  and `fetch()` that port. `createHarness()` in `test/test-document-folders.js` shows the pattern.
  Close the server when the suite ends.
- No network beyond loopback. An outside service a suite needs (CalDAV, an ICS feed, a push
  endpoint) is a stub or a fake server on `127.0.0.1`.
- Deterministic: no dependency on the wall clock or the machine's timezone, and files only under
  `os.tmpdir()`.
- Frontend modules that import browser-absolute paths (`/api.js`) run with
  `--loader ./test/test-browser-loader.mjs`, which stubs those imports.

---

## Changelog

User-facing changes should be reflected in [`CHANGELOG.md`](CHANGELOG.md). If your PR adds a feature, fixes a bug, or changes behavior, add an entry under `[Unreleased]` in the appropriate category (`Added`, `Changed`, `Fixed`, `Removed`, `Security`).

**Every entry opens with a bolded sentence naming the change.** Prose about the reasoning is welcome underneath it - this file says *why* things were decided the way they were, and that is not written down anywhere else. But somebody who just updated wants to know what changed without reading three paragraphs to find out. The first line answers that; everything after it is for whoever wants the story.

```markdown
### Added
- **Budget entries can be imported from CSV.** The importer maps columns by
  header name rather than by position, because an export from a bank rarely
  puts them in the same order twice ...
```

`npm run test:changelog` enforces the bolded lead-in for `[Unreleased]` and every version from 2.41.0 on. Earlier entries are left as they are: a published changelog does not get rewritten.

It also checks that no released section `## [x.y.z]` changed since its tag. If it fails on your branch after a rebase onto a new release, git has most likely merged your entry into the section that was just published - move it back under `[Unreleased]`. A new version heading is only accepted from a release, which bumps `package.json` first: an entry filed under a version heading of its own, with `[Unreleased]` left empty, fails as well.

Otherwise: user-oriented language, and `-` rather than `—` or `–`. An entry does not stay in this file - it ships as the GitHub release notes and feeds the app store listings.

---

## Release cadence

Yuvomi releases on two tracks. The rule exists because of [#496](https://github.com/ulsklyc/yuvomi/discussions/496): between 13 August and 2 September 2026 there were 92 releases across 19 active days, and **75 of them changed the interface** - roughly three and a half times a day. The complaint was never "too many tags". It was that somebody learning the app watched it move while they were still learning it.

So the limit is on the interface, not on the release count:

| Track | What it carries | When it ships |
|---|---|---|
| **Interface train** | Anything under `public/pages/`, `public/styles/`, `public/utils/`, `public/shared/`, `public/shell/`, `public/components/`, `public/settings/` | **Wednesdays and Sundays only** |
| **Everything else** | Server, database, docs, tests, deploy descriptors, translations | Any day, **at most one release per calendar day** |

Two fixed days, since 12 September 2026 (until then the train ran on Tuesdays only). A finished interface change waits at most four days for its train instead of a week, and the interface still moves on two known days rather than whenever something happens to be done.

**Security fixes and data-loss bugs are not held back.** They ship the moment they are ready, on any day. Since v2.64.1 (4 September 2026) a security fix ships as a **patch release cut from the last tag**, carrying the fix, its tests and its documentation and nothing else: the guard judges the whole diff since the last tag, and a branch off that tag is on the second track by construction, so the interface work waiting on `main` for its train is not pulled forward with it. The steps are in [docs/RELEASING.md](docs/RELEASING.md); the `--hotfix` escape hatch below remains for a fix that cannot be separated from what is already on `main`.

`npm run check:release-cadence` decides this, and it runs before the tag rather than after. A release that carries interface changes on a Thursday fails it; so does a second same-day release on the other track. The escape hatch is `--hotfix "<reason>"`, and the reason is mandatory and printed - an exception nobody has to write down is just a rule that quietly stopped applying.

This is a promise the project can keep because it is not a promise: it is a condition that has to pass. That distinction is the whole point. A cadence held by good intentions erodes without anyone noticing except the people who reported the problem.

### The pre-release handrail

`npm run test:document-guards` is the one suite that is deliberately not in `npm test` and not in CI (some of its parts also run in CI: `test:fasting-browser` and the renderer browser suites, each as a job of its own, and the page golden master `test:page-golden` as another). It drives a real browser against a seeded server and costs around 80 minutes (82 measured on 2 September 2026), which is not a price worth paying on every push for invariants that only change in bursts. It is a handrail run once before a release instead.

**It is required for any release that carries the interface train**, that is, any release whose diff touches `public/pages`, `public/styles`, `public/utils`, `public/shared`, `public/shell`, `public/components` or `public/settings`. A release on the other track does not need it: those probes measure the rendered document, and a change that never reaches the document cannot move them.

Treat the path list as a heuristic rather than a boundary. What the probes see also depends on how full the test instance is, and that comes from `scripts/seed-demo.js` and from the shape of server responses: a fuller instance makes header filters wider. If you change the seed or a response shape substantially, run the handrail even when no interface path is in your diff.

Every probe starts from the same state ([#1104](https://github.com/ulsklyc/yuvomi/issues/1104)). Before each probe the harness opens a fresh browser context and restarts the server on a snapshot taken after seeding and signing in, so nothing carries over from one probe to the next: not the API rate limit, not rows a probe created and never cleaned up, not its browser storage. A targeted run (`--test-name-pattern`) therefore measures the same preconditions as the full run. The other side of that is deliberate: a probe no longer sees what earlier probes left behind, so a probe that needs a fuller instance gets it from the seed, where every run has the same data.

Read its exit code from a file, never from a pipe:

```bash
npm run test:document-guards > /tmp/dg.log 2>&1; echo $?
```

A `| tail` reports the status of `tail`, not of the run. That is not a hypothetical: v2.64.0 shipped on 2 September without this handrail because the step lived only in `docs/test-suites.md` and not in the release checklist anyone actually followed.

After a Puppeteer bump, install the Chrome it pins before the run: `npx puppeteer browsers install chrome`. A machine that ran the handrail before only has the previous version in `~/.cache/puppeteer` ([#2155](https://github.com/ulsklyc/yuvomi/issues/2155)). Until then every browser start falls back to an installed system Chrome and logs a warning with both versions; that run is usable, but it is not the browser Puppeteer guarantees. To force a specific Chrome, set `PUPPETEER_EXECUTABLE_PATH=/path/to/chrome`. If that path does not exist, or no Chrome is found at all, the run stops with an error that names the install command.

---

## AI Assistance

Asked for in [#687](https://github.com/ulsklyc/yuvomi/discussions/687). Yuvomi holds a household's calendar, health notes, documents and finances, so it is fair to ask who - or what - wrote the code that handles them.

### How this project is built

**AI coding agents are used here, extensively and openly.** Much of the code in this repository was drafted with them. Two of them also review pull requests automatically, and you will see their comments on yours: a Claude Code workflow and an OpenAI Codex connector.

That is worth stating plainly rather than leaving to inference. An automated review comment on your PR is not a maintainer's verdict; it is a second pair of eyes with no authority to merge anything.

### What a human guarantees

**Nothing reaches `main` without a human deciding that it should.** Contributions from others and automated dependency updates are merged by the maintainer, by hand.

**For the maintainer's own work, that decision comes earlier.** The maintainer decides what gets built and hands it to an agent; an agent does not merge work nobody asked for. Once that pull request is open, the agent may turn on GitHub's auto-merge, which merges only after the required test runs have passed, and it turns it on only after the automated review has come back without an open finding. Three kinds of change never go in that way and wait for the maintainer to merge them: database migrations, changes that touch something sensitive (see below), and changes with a design question still open. GitHub enforces the test runs; the rest is a rule the agents follow under the maintainer's account, not a technical barrier. Every auto-merge shows up as such in the pull request's history, so the rule can be checked against it.

Beyond that decision, three things are mechanical and hold for every change regardless of who or what wrote it:

- The full test suite runs on every pull request, and a red build is not merged.
- The [Hard Constraints](#hard-constraints) above are enforced by tests, not by good intentions - an `innerHTML` or `outerHTML` write, an unpinned or unlisted dependency, an import past the three facades, a type count or a lint count above its baseline or a build that differs between two runs fails the pull request (the `lint` job with oxlint and `scripts/check-lint-baseline.ts`, `test:vendor-policy`, `test:module-facades`, the `typecheck` job and the determinism check in CI).
- Behaviour that is claimed to be fixed carries a test that fails against the state before the fix. A guard that was never seen red is not evidence.

**On "a human has read and understood every merged line":** for a one-person project shipping several releases a week, that sentence would be a promise nobody could keep, and a promise that cannot be kept is worse than none - it invites exactly the trust it does not earn. What is true instead: the maintainer decides what gets built and whether it goes in, and is answerable for it either way. Where a change touches something sensitive - authentication, permissions, storage, anything reaching the network - the maintainer reads it line by line and merges it by hand.

### If you contribute

**Say so if an agent wrote it.** One line in the PR description is enough ("drafted with Claude Code", "Copilot-assisted"). It is not a mark against the contribution and it will not slow the review down.

The reason is practical rather than moral: it tells the reviewer where to look. Generated code fails in different places than hand-written code does - plausible-looking APIs that do not exist, tests that assert what the implementation happens to do rather than what it should, an edge case handled in the comment but not in the branch. Knowing to check for that is worth more than any policy about it.

What is expected of the contribution itself does not change: you understand what you are submitting, you can explain why it works, and you can answer questions about it in review. If you cannot, the tool you used is not the problem.

---

## Reporting Issues

### Bugs

[Open an issue](https://github.com/ulsklyc/yuvomi/issues/new/choose) with:

- What you expected vs. what happened
- Steps to reproduce
- Environment (browser, OS, Docker version if relevant)
- Screenshots if applicable

### Feature requests

Describe the **use case** before proposing a solution. There might be a simpler approach that fits the existing architecture.

Features that conflict with the project's [hard constraints](#hard-constraints) or significantly expand scope will likely be declined. Some of those boundaries come up often enough to be written down rather than re-argued - read [what Yuvomi will not become](docs/SCOPE.md) before proposing an integration with an external service, and [the decisions made once](docs/DECISIONS.md) before proposing a change to how privacy or permissions work. When in doubt, ask first.

### Security vulnerabilities

Do **not** open a public issue. Use [GitHub Private Vulnerability Reporting](https://github.com/ulsklyc/yuvomi/security/advisories/new) instead. See [`SECURITY.md`](SECURITY.md) for details.

---

## Questions?

If something in this guide is unclear or you're unsure whether a contribution fits, open a thread in [Discussions](https://github.com/ulsklyc/yuvomi/discussions) or comment on the relevant issue. We're happy to help.

---

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
