/**
 * Layer rules on the resolved module graph (phase 1b, section D2, decision E3).
 * Run through scripts/check-lint-baseline.ts, which keys every violation per file and
 * rule in lint-baseline.json; a known violation stays countable and may only sink.
 * Paths match `.js` and `.ts` alike: phase 2 renames files, and the `.ts` fixture in
 * test/fixtures/lint/layers/ proves the tool reads TypeScript: @swc/core is its parser
 * (`parser: 'swc'`), as dependency-cruiser 18.7 does not take TypeScript 7 as its
 * transpiler; without swc the .ts files would be skipped or guessed at, without an error.
 * Browser code imports from the web root (`/api.js`); public/tsconfig.json maps `/*` to
 * `public/*` for the type check, and the same mapping resolves those imports here, so a
 * cycle through them is an edge like any other (without it 1,535 imports stayed unresolved).
 */
import { existsSync } from 'node:fs';

const BROWSER_PATHS = 'public/tsconfig.json';

// What the server may import from public/ (decision E16, moved by decision E9 in phase 4, B1):
// the modules under public/shared/, and nothing else. The rule reads the folder; this list
// names each module once with the reason it is shared (two copies would drift apart), and
// test/test-layer-boundary.js holds the folder and the list to the same names, so a new shared
// module is a design decision with its reason, not a file dropped into a folder. Each module is
// pure: no window or document (lint SHARED-DOM; timezone.js reads localStorage inside a try,
// the server has none and falls back), no package and no import outside the folder
// (shared-is-self-contained), so server/openapi.js stays loadable from server/ + public/
// without node_modules (iOS spec update, .claude/rules/deploy-targets.md).
export const SHARED_DIR = 'public/shared/';
export const SHARED_MODULES = [
  // The Savings chart bucket must identify the same stored category/subcategory in API and UI.
  'budget-chart-category',
  // #2063: which days a budget month covers. The server sums them, the page names and steps
  // them; a second definition would show a range other than the one that was summed.
  'budget-period',
  // One recurrence maximum for the API validation and both budget dialogs; a constant only.
  'budget-recurrence',
  // #1909: how long a phone number may be. The route checks `phone` and `phones` against it,
  // the form sets `maxlength`; two numbers had drifted apart before (100 and 50).
  'contact-limits',
  'contact-name',
  // #841: the selectable currencies. The list stood four times in the repo, held together by
  // regex guards; a currency added to one copy was settable in the household and missing in
  // two modules (KRW, IDR, IRR). A constant only.
  'currency-codes',
  // #1680: how many events the calendar tile lists (5, 8 or 12). The route clamps the
  // parameter with the same allowlist the tile cuts with and the dialog builds its radios
  // from; with two lists the server delivered the next step and the browser still showed five.
  'dashboard-event-limit',
  // Phase 4, B1: local calendar keys (addLocalDays, startOfLocalWeekKey, todayKey). Moved with
  // health-cycle, which counts its days with them; the server reaches it only through that.
  'date',
  // #1074: digits of other scripts to ASCII. The client scales a quantity text with it, the
  // server sums the same text into the shopping list; two copies would split on every
  // household that writes its own digits. Derived from Intl.
  'digits',
  // #2436: the API and the tablet agree on the five display options; no storage.
  'display-device-settings',
  // #1705: one day for "expiring soon" on the document chip and the Key dates tile.
  'document-expiry',
  // #891: how an event gets its colour (own, else the primary assignee's, else the
  // calendar's). The browser paints the calendar with it, the server answers the countdown
  // tile with it; two copies would give one event two colours in two tiles.
  'event-color',
  // #785: what a folder tree means - what lies below a folder, where it sits, whether it may
  // move there. The sidebar counts with it, the route filters with it; the cycle and depth
  // limit must be stated once, or the second copy is a suggestion, not a limit.
  'folder-tree',
  // Cycle prediction (Health): next period, ovulation, fertile window. The cycle tab draws the
  // ring and calendar with it, services/cycle-reminders.js times the reminder; two copies
  // would name a different day than the ring.
  // A folder: vocabulary has no import, so the API schema reads the value lists alone.
  'health-cycle',
  // #944: HTML escaping for user text in the HTML part of a reminder mail, the same rule as
  // in the DOM. Kept narrow on purpose: utils/html.js re-exports esc() but carries the note
  // renderer and its CSS classes, so it is frontend code, not a shared util.
  'html-escape',
  // #1314: the anchor of a confirmed ingredient match. The server writes the key and reads it
  // when merging, the UI shows the result on the same ingredient; a name one side folds
  // differently would lose the match without an error. trim, whitespace, toLowerCase.
  'ingredient-match-key',
  // #1748: the step of a series (`addInterval`, `nextRunNotBefore`). The split-expenses
  // dialog says before saving how many dates the server skips with `missed: skip` and where
  // it lands; a second calculation would miss on a 31st or 29 Feb. Date maths in UTC.
  'interval-date',
  // #1607: which form of a Korean particle follows an inserted word (`{{name}}이(가)`).
  // t() in the browser and translate() on the server read the same ko.json (push texts,
  // ICS feeds, stored calendar titles); two copies would print both forms in a notification.
  'korean-particles',
  // #2759: Gregorian ↔ Chinese lunar (农历) date conversion, via Intl's chinese calendar.
  // The route derives each year's occurrence of a lunar birthday with it, the lunar date
  // field builds its month/day options with it; two copies could round-trip a leap month
  // to a different Gregorian date than the one the page shows.
  'lunar-calendar',
  // #704: what a checklist line is. The renderer decides which line gets a tappable box, the
  // route which line may change a tick; two copies would draw a box that answers 409, or let
  // a line without a box be rewritten through the route.
  'markdown-checklist',
  // #2676: when a planned meal is (its own start and duration, else the default of its
  // type). The server orders the overview with it, the pages draw the time; two copies
  // would order a day one way and label it another.
  'meal-time',
  // #1942: whether a medication is past its last day of intake. The reminder run and the start
  // page stop its doses with it, the health page marks it as ended; two copies would remind of
  // a dose the page no longer lists. A comparison of two calendar keys only.
  'medication-end',
  // #734: how a comment is read against the member list. The browser highlights with it, the
  // server picks the notification recipients; two copies would colour a name nobody notifies.
  'mentions',
  // #1514, #1602: who sees a note and who changes it. The card removes pin, delete and boxes,
  // the route refuses; two copies would give a box that looks tappable and bounces with 403.
  'note-access',
  // Notes category identity must match in the API and the duplicate-name picker; a pure
  // Unicode normalization.
  'note-category-name',
  // #3797: the OpenDocument types, and the type of an upload the browser could not name. The
  // folder-upload plan must accept exactly what the upload route does.
  'opendocument',
  'pantry-units',
  // #1688: cookability counts and status from confirmed pantry matches only. The server computes
  // it on GET /recipes, POST /recipes and PUT /recipes/:id; the UI recomputes after editing a
  // match in place without a second copy of the state rules.
  'recipe-cookability',
  // #469: what turns an address field into an address, or a refusal. The result becomes the
  // `href` of a home tile; the route checks it because a client check is no boundary, the
  // form checks it to object at once. Two copies would split exactly on the value somebody
  // looking for the split would try.
  'quick-link-url',
  'recipe-meal-types',
  // #3790: the recipe mirror matches a provider label against the name the page shows for a
  // built-in shopping category.
  'shopping-category-keys',
  // #1713: the server moves a routine on and the tasks tab ranks it by the same interval.
  'routine',
  // #620: the format of the sync target id. The server validates exactly what the event modal
  // and the settings build.
  'sync-target',
  // #829: the display zone (todayKey, zonedFields). date.js reads "today" through it, so it moved
  // with health-cycle; it reads localStorage inside a try, and the server, which has none, falls
  // back to the browser zone of the process - the cycle maths only take day keys from it.
  'timezone',
  // #2375: which unit a measurement type carries and what converts. The chart calculates with
  // it, the route accepts exactly that and checks the hard limits on the converted value.
  'vital-units',
  // #3789: fixed yearly day kinds, icons and year-count helper shared by birthdays, calendar and dashboard.
  'yearly-day-kinds',
];

export default {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'A cycle makes load order matter and blocks every later cut of a module. A cycle made only of type-only imports is gone after type stripping and is allowed.',
      severity: 'error',
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } },
    },
    {
      name: 'lower-layers-not-to-routes',
      comment: 'Services, utils, middleware, the MCP adapter and the API layer (server/api/) never import a route module.',
      severity: 'error',
      from: { path: '^server/(services|utils|middleware|mcp|api)/' },
      to: { path: '^server/routes/' },
    },
    // THE SENDERS (#2602, #2598). Every file that hands household data to a device or
    // an outside service is named below with the reason why its recipients may hear
    // what it sends; a new sender changes this file, and that is what a review sees.
    // The reasons (the permission check itself stays with each sender until phase 2
    // moves it behind authorize(); a behaviour test holds each one):
    // - server/services/notifications.js: processDueNotifications() drops every due row
    //   whose module is denied to its recipient (#1289) and gives a non-public row only
    //   to channels the recipient owns (GHSA-r3q8-gh3w-5qvw); testChannel() sends an
    //   admin-composed test message without household data.
    //   Held by test:denied-module-reminders and test:reminder-target-visibility.
    // - server/services/medication-scheduler.js: recipients with Health denied are
    //   skipped (#2602), and only channels the recipient owns get a dose - never a
    //   household channel (#2598). Held by test:medication-scheduler.
    // - server/services/daily-summary.ts: a former member is out, every module is asked
    //   `receive` for the recipient and every row through the row rule, and nothing goes
    //   into a household channel (#3798). Held by test:medication-scheduler.
    // - server/routes/tasks/comments.ts: the @-mention push asks for each mentioned member
    //   whether they can see the task and whether Tasks is denied to them
    //   (resolvePermissions, own spelling; moves to authorize() in phase 2).
    //   Held by test:tasks-routes.
    // - server/routes/calendar/crud/comments.ts: the @-mention push of an event comment
    //   goes only to a member who reads the thread of the row the comment is stored on
    //   (eventThread) and whom authorize() lets receive Calendar. Held by
    //   test:event-comments.
    // - server/routes/push.js: the test push goes to the requester themself, with the
    //   text they sent. Held by test:push.
    // - server/services/admin-notices.js: a failed scheduled backup notifies only
    //   admins who are real household members (#1207) - a wall tablet, housekeeping
    //   staff or guest account with the admin role never gets the push, and the push
    //   carries no technical error text, only a page to look at. Held by
    //   test:backup-scheduler.
    // - server/services/sign-in-changes.js: private notices go to the account
    //   affected by the committed credential change. Held by test:passkeys and test:push.
    // A provider or the push service handed to another file as a parameter imports
    // nothing these rules could see; the lint selectors CHANNEL-SEND and PUSH-SEND
    // (.oxlintrc.json, server/ only) catch the call there. Neither rule sees a
    // destructured `const { send } = provider`, `send.call/apply`, an alias without a
    // `channel` key or a `provider(s)` name, or an object spread `{ ...opts }`; these
    // are left to review.
    // A new push sender goes into the pathNot of push-service-importers below, with its
    // reason above; then `node scripts/generate-oxlint-overrides.mjs` carries it into the
    // lint exceptions of .oxlintrc.json (test:lint-baseline fails until it does).
    {
      name: 'push-service-importers',
      comment: 'Web Push goes through server/services/push.js; only the senders named above may import it, '
        + 'each with its recipient check.',
      severity: 'error',
      from: {
        pathNot: [
          '^server/routes/calendar/crud/comments\\.[jt]s$',
          '^server/routes/tasks/comments\\.[jt]s$',
          '^server/routes/push\\.[jt]s$',
          '^server/services/admin-notices\\.[jt]s$',
          '^server/services/daily-summary\\.[jt]s$',
          '^server/services/medication-scheduler\\.[jt]s$',
          '^server/services/notifications\\.[jt]s$',
          '^server/services/push\\.[jt]s$',
          '^server/services/sign-in-changes\\.[jt]s$',
        ],
      },
      to: { path: '^server/services/push\\.[jt]s$' },
    },
    {
      name: 'channel-delivery-importers',
      comment: 'Channel messages (Gotify, ntfy, webhook, e-mail) go through server/services/channel-delivery.js; '
        + 'only notifications.js, medication-scheduler.js and daily-summary.ts may import it, each with its recipient check named above.',
      severity: 'error',
      from: {
        pathNot: [
          '^server/services/notifications\\.[jt]s$',
          '^server/services/medication-scheduler\\.[jt]s$',
          '^server/services/daily-summary\\.[jt]s$',
        ],
      },
      to: { path: '^server/services/channel-delivery\\.[jt]s$' },
    },
    {
      name: 'providers-only-in-channel-delivery',
      comment: 'The four channel providers (the modules that send) are imported only by channel-delivery.js; '
        + 'their helpers (guarded-fetch, provider-error, webhook-template) are free to import.',
      severity: 'error',
      from: { pathNot: '^server/services/channel-delivery\\.[jt]s$' },
      to: { path: '^server/services/notification-providers/(gotify|ntfy|webhook|email)\\.[jt]s$' },
    },
    {
      name: 'web-push-only-in-push-service',
      comment: 'The web-push package is called in one place, which checks isActiveAccount first.',
      severity: 'error',
      from: { pathNot: '^server/services/push\\.[jt]s$' },
      // Resolved into node_modules, or left as the bare name when resolution fails.
      to: { path: '^web-push(/|$)|(^|/)node_modules/web-push/' },
    },
    {
      name: 'authorize-not-to-db',
      comment: 'server/authorize/ never reaches server/db.js, not even transitively: db.js opens the database '
        + 'on import, and server/openapi.js reaches the permission module (through server/services/reminder-origins.js, '
        + 'phase 2, B1). The connection is a parameter.',
      severity: 'error',
      from: { path: '^server/authorize/' },
      to: { path: '^server/db\\.[jt]s$', reachable: true },
    },
    {
      name: 'settings-is-a-leaf',
      comment: 'server/settings/ (the settings registry, phase 2, C3) is a leaf under the services: it imports no '
        + 'service, no route and not server/db.js - the connection is a parameter, the side effects of a write come '
        + 'in as `effects`. So every service may ask it without closing a cycle. The one file under services/ it may '
        + 'import is module-capabilities.js, the pure widget-id grammar (no import but node:path). '
        + 'test:settings-registry holds that importing the registry opens no database.',
      severity: 'error',
      from: { path: '^server/settings/' },
      to: { path: '^server/(routes/|services/|db\\.[jt]s$)', pathNot: '^server/services/module-capabilities\\.[jt]s$' },
    },
    {
      name: 'rights-only-through-authorize',
      comment: 'A rights predicate has exactly one door (phase 2, F2): outside server/authorize/ a module imports '
        + 'only server/authorize/index.ts, never an inner seam (actor, catalog, modules, care, rows/). '
        + 'Tests are not walked by the lint run and are left out on purpose: a test may import an inner seam '
        + 'to check it on its own (test:authorize-modules, test:authorize-rows).',
      severity: 'error',
      from: { pathNot: ['^server/authorize/', '^test/'] },
      to: { path: '^server/authorize/', pathNot: '^server/authorize/index\\.ts$' },
    },
    {
      name: 'server-not-to-public-except-shared',
      comment: 'The server imports from public/ only what lies under public/shared/ (decisions E16, E9).',
      severity: 'error',
      from: { path: '^server/' },
      to: { path: '^public/', pathNot: '^public/shared/' },
    },
    {
      name: 'shared-is-self-contained',
      comment: 'public/shared/ runs in the browser and on the server: it imports only its own neighbours, no package and no '
        + 'other browser code (phase 4, B1). server/openapi.js must load from server/ + public/ without node_modules.',
      severity: 'error',
      from: { path: '^public/shared/' },
      to: { pathNot: '^public/shared/' },
    },
    {
      name: 'page-private',
      comment: 'A page folder public/pages/<module>/ is reached from outside only through its index.ts (phase 4, decision E1): '
        + 'the rest of the folder is private, so cutting a page into parts adds no second public surface.',
      severity: 'error',
      from: { pathNot: '^public/pages/[^/]+/' },
      to: { path: '^public/pages/[^/]+/', pathNot: '^public/pages/[^/]+/index\\.ts$' },
    },
    {
      name: 'page-private-across',
      comment: 'One page folder reaches another only through its index.ts, like any other caller (phase 4, decision E1).',
      severity: 'error',
      from: { path: '^public/pages/([^/]+)/' },
      to: { path: '^public/pages/[^/]+/', pathNot: ['^public/pages/$1/', '^public/pages/[^/]+/index\\.ts$'] },
    },
    {
      name: 'modal-private',
      comment: 'The shared dialog is reached through components/modal/index.ts (phase 4, R3, criterion K6). Six parts are '
        + 'open to single callers as well: backdrop, footer, dirty, dock, advanced-section, and lifecycle for the router '
        + '(modal-lifecycle-router-only). The rule sees files, not names: an open part may still export a name meant for '
        + 'the folder alone. test:modal-utils holds the names at the door.',
      severity: 'error',
      from: { pathNot: '^public/components/modal/' },
      to: {
        path: '^public/components/modal/',
        pathNot: '^public/components/modal/(index|backdrop|footer|dirty|dock|advanced-section|lifecycle)\\.ts$',
      },
    },
    {
      name: 'modal-lifecycle-router-only',
      comment: 'Only the router ties dialogs to a page and leaves them on a route change. A page asks its context: '
        + 'captureModalContext().isOpen() from the door (phase 4, R3).',
      severity: 'error',
      from: { pathNot: ['^public/components/modal/', '^public/router\\.ts$', '^public/shell/router/'] },
      to: { path: '^public/components/modal/lifecycle\\.ts$' },
    },
    {
      name: 'app-not-to-facade-shim',
      comment: 'public/utils/html.js is the facade for third-party modules only; the app imports html.ts (phase 4, R5). '
        + 'In the modules build (preserveModules, [name].js) both would become utils/html.js, and Rolldown renames one '
        + 'without a warning (html2.js, measured on #3445); the production build resolves such an import through to the '
        + 'implementation and leaves no edge in the manifest. Only the import graph before bundling sees it.',
      severity: 'error',
      from: { path: '^public/' },
      to: { path: '^public/utils/html\\.js$' },
    },
    {
      name: 'public-not-to-server',
      comment: 'Browser code never imports server code.',
      severity: 'error',
      from: { path: '^public/' },
      to: { path: '^server/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: ['^public/vendor/'] },
    moduleSystems: ['es6'],
    parser: 'swc',
    // Relative to the working directory: the repository, or a fixture project with its own.
    ...(existsSync(BROWSER_PATHS) ? { tsConfig: { fileName: BROWSER_PATHS } } : {}),
  },
};
