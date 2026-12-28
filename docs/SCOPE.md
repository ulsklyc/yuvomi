# What Yuvomi will not become

Yuvomi is maintained by one person, and every integration in the core is a promise without
an end date. Saying no to the right things is what keeps the rest working. This page collects
the boundaries that come up again and again, so that a request does not have to be argued
from scratch every time - and so that a "no" arrives with a reason and with the condition
under which it would become a "yes".

Three kinds of answer live here:

- **Not this way.** The goal is right, the proposed route is not. There is usually another
  route on this page.
- **Not here.** It belongs next to Yuvomi rather than inside it - as a third-party module
  against an unmodified image. See [MODULES.md](../MODULES.md).
- **Not at all.** Exactly two things in the product: multi-tenancy (#611) and parcel
  tracking (#378). Section 4, about how the project is run rather than what it builds, adds one
  more.

Anything not listed here is simply not built yet. That is not the same as declined, and
the [backlog](../BACKLOG.md) is where those live. Decisions about *how* something inside the
scope is built, made once so they are not argued again, live in [DECISIONS.md](DECISIONS.md).

---

## Who Yuvomi is for

**One household, on a server that household owns.** A family, a couple, or one person; in
practice two to six people, and the design is shaped around that number rather than capped at
it: lists are not paginated, the family is one page, every member sees every other member's
name, and a household is one trust boundary in which privacy is a property of a row (a private
task stays private from a parent, with no admin bypass) rather than a wall between tenants.
Children, grandparents, a cleaner who comes on Thursdays and a guest who shares one dinner bill
all fit inside that boundary; they are people in the household's directory, with or without a
login of their own.

What it is not designed for follows from the same shape: a club or an association, a shared flat
whose residents change every semester, a landlord with several properties, or anyone who needs
one instance to keep two households apart. Each of those needs the multi-tenancy that section
"Not at all" above declines, or a membership model that expects strangers. It is not that Yuvomi
would break at seven people; it is that every decision about what a member may see was made for
a household, and would be the wrong decision for a group.

---

## 1. Bank connections and other finance apps' data

**Yuvomi does not connect to your bank, and does not adopt another finance app's data
engine.** Neither is a matter of effort; both are a matter of shape.

### Live bank access is licensed, and the licence assumes a company

Reading account data means going through PSD2 / open banking, and that access is licensed:
either the software provider holds an AISP licence, or it runs through an aggregator -
GoCardless Bank Account Data, Plaid, Akahu, Enable Banking and friends. The licence does
assume **one company running one service for many users**, and Yuvomi is the opposite
shape: everybody runs their own instance and there is no server of ours in the middle, so
there is no set of credentials that could ship with the app.

What that does *not* mean is that it is out of reach for an individual, and it is worth not
overstating this. Several aggregators answer exactly this case with a restricted personal
mode - Enable Banking's Restricted Production is free for private use, self-serve, and runs
under *their* licence against accounts you link yourself; Firefly III documents an import
built on it. So the obstacle is not the licence, it is that **every household would have to
register its own application and link its own accounts**, and that each provider covers one
region - Europe here, Akahu in New Zealand, Plaid elsewhere - so the core would collect one
integration per region and maintain them all. That is the argument in section 2, and the
answer is the same: this belongs in a sidecar, where #746 already does bank feeds. (#776)

### Another app's sync engine is a second data runtime

Actual Budget is the recurring example, and a fair one: it answers a different question
than Yuvomi's Budget module does, and sitting next to it is sensible. But Actual has no
ordinary HTTP API. Integrations go through `@actual-app/api`, a Node package that opens the
**local** budget file and runs Actual's own sync engine alongside Yuvomi. That means a
second data runtime next to a synchronous `better-sqlite3` backend, two sources of truth
with the migration and conflict handling that implies, and a release cycle where their
breaking change becomes a broken module here. (#834, #563)

Not every finance app is this case, and it is worth not over-claiming. Wallet by
BudgetBakers, for instance, issues per-user personal access tokens against an ordinary REST
API (#959) - no licence, no aggregator, nothing that assumes a company in the middle. What
keeps that one out of the core is the argument in section 2 rather than this one: it is a
paid tier of somebody else's product, and it would be a permanent commitment to one vendor
among many.

### The open door: the file your bank already gives you

The route that fits is the one that needs no licence, no aggregator, no recurring cost, and
that works for every bank rather than the subset an aggregator covers: **import the export
file your bank hands you**, with a column mapping you set once. Its shape was settled in
#866 and is tracked as #1000:

- **A mapping is saved and shareable - Yuvomi ships no bank list.** This is about
  maintenance, not comfort. If Yuvomi ships bank profiles, every missing bank is an issue
  against Yuvomi and that queue never ends. If a mapping is something you save after your
  first import and can export, a community repository is people helping each other and
  Yuvomi stays out of it. Same benefit, none of the ownership.
- **A saved mapping keys on the header row**, since that is what identifies the format
  anyway.
- **Duplicates** are caught by a fingerprint over the fields you choose, hashed when there
  are several, and **stored per entry** rather than recomputed at import time - otherwise
  changing the mapping later silently makes every past import look new.
- **Categories stay empty**, with an optional column mapping for banks that export one.
  Any automatic assignment needs a list of merchants, and that list is wrong the moment
  somebody shops somewhere else.
- **CSV first.** JSON only if an export turns up that is genuinely unavailable as CSV: the
  mapping step asks which *column* means what, and JSON has no columns, it has nesting -
  that is a path expression and a different feature. OFX stays out for its own reason, that
  a half-implementation of a bank format is worse than none.
- **The acceptance test needs no bank:** Yuvomi must read back what
  `GET /api/v1/budget/export` writes, with no mapping and no configuration.

### If you want live bank data today

That is what a sidecar is for. @JakeTheRabbit built exactly this against an unmodified
Yuvomi image - encrypted token storage, a scheduler and a bank API, talking to Yuvomi
through `/api/v1` and the `modules/` directory, without patching the core or writing to the
database. See #746 and [MODULES.md](../MODULES.md).

---

## 2. Integrations with other people's services

**Yuvomi does not take on a permanent binding to somebody else's cloud in the core.** Every
such integration brings a token store, a scheduler, an auth flow, rate limits and a
breaking change somebody else decides on - and once it exists, keeping it alive is a
commitment without an end date for a project one person maintains.

The other half of the reason is that a provider is always *somebody's*. The household in
the Google and Fitbit ecosystem, the one on Apple Health and the next one on something else
each need their own integration. Two hard-coded providers serve two households; a documented
API and a scoped token serve all of them.

### The shape that works: Yuvomi stays the server, the bridge is a client

The API token system has per-area scopes, so a bridge can be granted exactly the endpoints
it needs and nothing else. Every provider then becomes somebody's small tool rather than a
permanent fixture in this repository.

**This is a route, not a brush-off.** @JakeTheRabbit built a sidecar platform against an
*unmodified* Yuvomi image - encrypted token storage, a scheduler and a bank API, all through
`/api/v1` and the `modules/` directory, with no core patch and no second writer on
`yuvomi.db` (#746). Since v2.63.0 a third-party module also has the same surfaces a core
module has - widgets, `ext:<module-id>` permissions, an API prefix, a locale chain - and
declares which manifest format it is written in, so the format can move without silently
breaking modules nobody here can see (#919).

**What is promised, and what is not.** `/api/v1` and the public browser libraries are the
contract, and breaking changes to them are called out in the CHANGELOG. Direct database
access, private helpers under `server/` and undocumented response fields sit outside that
line and may change in any release. Nothing gates loading on a compatibility range either,
so a module calling an endpoint a later release moved keeps loading and fails in front of
the user - [MODULES.md](../MODULES.md) describes how to check for that and how to degrade.

**The known gap, stated rather than hidden:** the API is read and write, not a change feed.
Pushing data in works today; anything that wants to *stay* in sync has to poll and diff, and
deletions cannot be learned at all. Tracked as #1002.

### Where the line falls in practice

- **Health providers** - Google Takeout / Health Connect / Fitbit (#743) and Apple Health
  (#639) both sit outside the core and are supported by the API. Worth being honest about
  the Apple half: a HealthKit bridge has to run on Apple's platform and keep working across
  iOS releases, so living outside this repository moves that maintenance rather than
  removing it.
- **A native app** - the web app stays the complete product, and it goes on a phone without a
  store, an account or a build step. A Flutter rewrite to replace or sit beside it stays a "not
  this way" (#255): a second implementation of every feature is a second project, on a
  maintainer count of one. A native iOS client is the same shape as every other bridge. It
  lives in its own repository, talks only to `/api/v1`, needs no Yuvomi cloud and no account
  with anyone but the household's own server, and does what a browser cannot do on an iPhone:
  widgets, Shortcuts, NFC, HealthKit. It covers what is useful on a phone and links to the
  browser for the rest. What it does not remove is the store dependency #255 named, and that
  cost is taken on knowingly: the review, the yearly fee and the release cycle sit with the
  client and never with the server. Android has no gap of this kind today, because the web app
  already installs and receives push there, so there is no native Android client on the table;
  the API a client needs is kept free of platform-specific routes either way.
- **Another finance app's cloud** - Wallet by BudgetBakers (#959) is the worked example.
  Its REST API takes a personal token per user, so a sidecar holding that token is a route
  that works today, and the Akahu plugin in #746 is the same shape. Both that API and
  Wallet's own CSV export are Premium features, which is the other half of why this does not
  belong in the core: a built-in feature that only works for one commercial app's
  subscribers.
- **A password vault** (#947) is not a sidecar case, it is out of the app entirely. A
  credible vault needs zero-knowledge encryption, a key hierarchy that survives password
  resets, audited crypto and a threat model for every place a secret is shown - and half of
  that is worse than none. Vaultwarden runs happily on the same box and does organisation
  sharing properly. What does fit is the metadata *without* the secret: which account,
  whose it is, and where the password actually lives. A username without its password is a
  phone-book entry.
- **A product database with nutrition and package sizes** (#714) is declined, and the
  precise reason matters because the first one given was wrong. Not privacy - the reporter
  correctly pointed out you can type nutrition off the packaging, no outside server
  involved. The reason is that a field only earns its place if it stays true without
  anybody tending it. A price is a fact about a purchase and stays true forever; nutrition
  is a fact about a *product*, and manufacturers change recipes and package sizes. Yuvomi
  would be asking a family to hand-maintain a product catalogue, and a half-filled table
  that looks like an answer is worse than no table. The price on a shopping item is the
  part that fits, and that part has shipped (#1003).

  **What this does not decline, since #1293:** nutrition itself. A figure a household types
  about its own recipe - this pot serves four, one portion is roughly this much - is a
  statement about their own thing and not a fact about a product, and so are a daily target
  per person and a meal somebody logs. Those are agreed and ticketed (#1326 to #1329): the
  daily target and the logged intake shipped in v2.69.0 (#1326), the values per portion on a
  recipe are built (#1327) and a recipe mirrored from Mealie brings its own (#1329); #1328 is
  not yet built. They carry a fixed set of eight values: the seven the EU requires on a
  package, plus fibre. What stays declined is the step
  between them, deriving a total from what the ingredients *are*, which is the catalogue
  again and nothing else. The line and its reasons are entry 8 in
  [DECISIONS.md](DECISIONS.md).
- **One event in several CalDAV calendars** (#1297) is declined for now, and this one is *not this
  way* rather than *not at all*. An event has one CalDAV target (`target_caldav_account_id` and
  `target_caldav_calendar_url` on `calendar_events`); for an event with several people on it the
  dialog says since #1346 that the assignment picks no calendar, and which one is used instead.
  Several targets do exist for Outlook (`outlook_event_links`, one row per event and account), and
  only because nothing ever comes back from Outlook. CalDAV reads back, and the return path
  recognises an event by its UID alone, without the calendar it came from
  (`server/services/caldav-sync/run.js`, the lookup on `external_calendar_id`, the column that holds
  the UID): three copies would fall onto one row, and whichever calendar was read last would win.
  Several targets would be a rebuild at the core of the sync, and every one of its conflict cases -
  moving an event, deleting it, editing it in two calendars at once - multiplies with the number of
  copies.

  **The route that works today** is the usual one in CalDAV: a shared family calendar that everybody
  subscribes to, set as the target for such events. That also matches how Yuvomi reads an event
  with several people on it, as a family event. Two routes stay out even if this comes back:
  matching copies by date, time and title, which stores a guessed identity (entry 7 in
  [DECISIONS.md](DECISIONS.md)), and a fingerprint in the notes field, because `description` is a
  mirrored field and would travel as visible text with every edit. *Opens with:* a return path that
  knows which calendar an event came from.
- **Address lookup for a calendar location** (#1047) is *not this way* rather than *not at all*.
  The request had two halves. The map half shipped in v2.66.0 (#1110): an action on the event that
  opens its location in a map, built on the device from the location text, so nothing is sent
  anywhere until somebody taps it. The other half - type "Sydney Opera House" and get the address
  suggested - means sending what is being typed to somebody's geocoder, once per keystroke. That
  is the case of #656 in section 3 in a sharper form: where a family goes is not less sensitive
  than what it eats, and in an app whose promise is that nothing leaves the machine, a lookup
  against a public endpoint cannot be the default, however clearly it is labelled. So a lookup
  that works out of the box is declined.

  There is a second reason that has nothing to do with privacy. `location` is free text and a
  sync surface: it is written to and read from ICS and CalDAV (`ics-export.js`, `ics-parser.js`,
  `caldav-sync.js`, `caldav-outbound.js` and `apple-calendar.js` under `server/services/`). A
  resolved address that replaced what somebody typed would not stay local, it would travel to
  every calendar that mirrors the event - and the field holds "Zoom", "Kitchen" and "Room 3B" as
  often as it holds an address.

  *Opens with:* a geocoder URL the household configures itself - its own Nominatim, for example -
  that is off unless set, with nothing sent while it is unset. That shape is settled, the work is
  not scheduled; the person who asked said a self-hosted lookup would be enough for them.
- **Gravatar import for the profile picture** (#1791; #254 set it aside) is *here, in that shape*.
  It is an import on click, not a provider: a household member presses a button, the server
  fetches the picture once and stores it like an upload. What it sends is a stable identifier of a
  person - the hash of a known address can be recomputed - to a company outside the household, so
  it is off unless the operator sets `GRAVATAR_BASE_URL` (to gravatar.com or a Libravatar mirror),
  with nothing sent and no button while it is unset. Same shape as the geocoder above and #656 in
  section 3.
- **A training log** (#1733) - exercises with sets and repetitions, weights over time, saved
  routines such as "Push day" - is *not here*. Yuvomi coordinates what several people in one home
  have to settle together; a training log is one person's tool, with a data model as large as one
  of the bigger modules and no tie to anything the family shares, and dedicated apps do it well.
  What fits today is everything around the log: the gym slot as a recurring calendar event or
  task, the session itself as a Health activity (type, duration, intensity, a note), and body
  weight under Health. The full log is a third-party module, with a page of its own in the app
  and its state in a separate service beside Yuvomi rather than in `yuvomi.db`
  ([MODULES.md](../MODULES.md)).
- **Updating the app from its own interface** (D#2348) is *not here*. In Docker or Podman the app
  cannot replace its own image without being handed the host's container engine, and a web
  interface that holds that key is a far larger target than a button is worth. Each install route
  also updates differently, so one button would mean something different on each. Settings says
  when a newer version is out; the update itself stays outside the app, with the tools of the
  install route.
- **A permanent link to Homebox** ([D#3694](https://github.com/ulsklyc/yuvomi/discussions/3694)) is *not here*, for the reason this section
  opens with: every connection to another service has to be kept working for as long as it
  exists. What works is a one-time transfer: a script with an API token limited to the inventory
  reads the Homebox items and creates them in Yuvomi.
- **A built-in connection to Bring!** ([D#2463](https://github.com/ulsklyc/yuvomi/discussions/2463), [D#3692](https://github.com/ulsklyc/yuvomi/discussions/3692)) is *not here*, for the
  same reason, and it would rest on an unofficial API with stored credentials. The way that is open
  is a small bridge with an API token limited to shopping, which reads the open items and passes
  them on. Pushing them to a chosen address is open as #2502 and would make such a bridge simpler.
- **Ready-drawn images for e-ink panels** ([#2888](https://github.com/ulsklyc/yuvomi/issues/2888)) are *not here*. Rendering them would
  bring an image library, font shaping for every language and a layout per panel size and card into
  the server, all of it to be maintained for hardware nobody here can test. A small service next
  to Yuvomi can read `/api/v1` with a token limited to the areas it needs and serve the PNG with an
  ETag, so the panel still makes one plain GET.
- **A legacy build or a lite wall page for old tablets** ([D#3186](https://github.com/ulsklyc/yuvomi/discussions/3186)), such as an iPad that
  stops at iOS 12, is *not here*. Either one would bring back a second set of code for old
  browsers, which was removed on purpose, and every change to the wall would have to be made and
  checked twice. A small service that reads the overview through the API and serves plain HTML
  works today, on an account without private entries, because a token sees what its account sees; a
  guide with an example is open as #3796.

---

## 3. Dependencies

The rule is often stated as "Yuvomi has no dependencies". That is not true, and stating it
that way has cost more than one request a proper answer. What is true splits in two:

- **In the browser: nothing arrives at runtime, and this half is absolute.** Not because
  third-party code is bad, but because a household's browser should load only what its own
  server ships. Since November 2026 the app is built (Vite), and a frontend dependency enters
  as an npm package with an exact version that the build bundles or copies, listed in the generated
  third-party notices; a load from a CDN or any other host at runtime stays excluded
  permanently. Every new browser dependency needs an issue first, because it ends up in every
  household's browser (the five guarantees in CONTRIBUTING.md, "Hard Constraints").
- **On the server: small, deliberate, and emphatically not zero.** See `package.json` for
  the current list - it is all infrastructure, and it is chosen rather than accumulated.

@aizaimosaou put the better formulation in #642: not "no dependencies", but *"only small,
well-audited dependencies with a clear purpose"*. That is accurate, and it is already what
the backend does. Writing every specialist domain in-house would make Yuvomi the maintainer
of leap-month rules, per-country phone formats and PDF rendering, which is worse than
depending on the people who do that for a living. `libphonenumber` is exactly that trade,
already made: one pinned npm package for the browser and the server.

So a proposal does not have to argue that a dependency is permitted. It has to answer four
questions:

1. **Would writing it ourselves make Yuvomi the maintainer of a specialist domain?** If
   yes, a vendored library is usually the cheaper long-term answer, not the more expensive
   one.
2. **Does it run in the browser?** Then it is an npm package with an exact version, bundled by
   the build and announced in an issue first, or it does not happen.
3. **Does it need the network at runtime?** Then it is the CDN rule wearing a different
   coat, whoever is hosting the endpoint. "Just fetch today's value once a day" is the
   usual shape this takes, and it is a no for the same reason as the rest.
4. **Does it earn a permanent place now, or is it an abstraction for a future that has not
   arrived?** A provider layer with one implementation is a guess.

### The two cases that produced this rule

- **#642, non-Gregorian birthdays.** This one is in the list as a warning, because the
  dependency question was answered before it was asked. Converting a lunar date looks like
  it needs vendored astronomical data - and it needs nothing at all: `Intl.DateTimeFormat`
  with `-u-ca-chinese` does it from the ICU data the runtime already carries, in Node and
  in the browser, with leap months preserved (`6bis`, not `6`), and `dangi`, `islamic` and
  `hebrew` come along with it. The reverse direction is a short search using the same API.
  Before question 1 gets asked, it is worth asking whether the platform already answers it.
  What remains is product design: which calendar a birthday is stored in, and what a
  birthday in a leap month does in a year that has no such month.
- **#656, filling forms from free text.** Here the dependency question mostly dissolves:
  the deterministic tier needs no library, and a local model speaks HTTP, so it needs no
  SDK either. What remains is question 4 and one thing that is not about dependencies at
  all - a hosted-API tier sends appointment titles, health notes and shopping habits to a
  third party. In an app whose whole promise is that nothing leaves the machine, that
  cannot be a setting somebody switches on without understanding it, however clearly it is
  labelled opt-in.


---

## 4. How the project is run

The three sections above are about the product. This one is about the project, because the same
six questions come back in discussions and pull requests, and each deserves the same shape of
answer: the rule, the reason, and what would change it. All six are practice today, not plans;
writing them down changes nothing except that the next person asking gets a link instead of an
argument.

- **No LTS branch.** Only the latest release receives fixes, and a security fix reaches it as a
  patch release cut from that release's tag ([SECURITY.md](../SECURITY.md#supported-versions),
  [RELEASING.md](RELEASING.md)). One maintainer can keep one line current; a second line would
  be a promise that erodes exactly when it is needed. *Opens with:* a second maintainer who
  commits to the older line.
- **No four-eyes merge.** Every merge is decided by a human, and that human is the maintainer
  ([CONTRIBUTING.md](../CONTRIBUTING.md#what-a-human-guarantees)); two automated reviewers
  comment on every pull request and merge nothing. A required second approval with one person
  holding the key would be theatre. *Opens with:* the same second maintainer.
- **No translation platform.** The 28 locales live in the repository as JSON, and a guard
  (`test:i18n-translated`) refuses a locale that regresses toward untranslated English. A hosted
  platform would not run that guard, so a pull request from it could turn a translated file back
  into a copy of the reference without anyone seeing it. Translations arrive as pull requests
  against the files. *Opens with:* a platform that runs the repository's checks before it
  writes.
- **No hosted demo.** Yuvomi's promise is that a household's data stays on the household's
  machine; a public instance filled with a fictional family's health notes and finances would
  be the opposite of that promise as a first impression, and it would be one more server to
  keep patched. What exists instead is a seed that fills a fresh installation with a realistic
  household in one command, in English or German, so anyone can have a demo that is theirs.
  It reads the same `.env` as the server, so an encrypted database works too:

  ```bash
  node scripts/seed-demo.js --db ./yuvomi.db --locale en
  ```

  This is the one "not at all" outside the product: there is no condition under which a public
  demo instance appears.
- **No CLA.** The licence is MIT and a contribution stays the author's, under that licence, with
  the author's name in the history. A contributor licence agreement exists to let a project
  relicense later; this one has no intention to. *Opens with:* nothing foreseeable - a change of
  licence would be discussed in the open first, and a CLA would be the last step of that, not
  the first.
- **No dated roadmap.** [ROADMAP.md](ROADMAP.md) names the themes the open threads add up
  to and what is decided in each; it carries no dates and no versions, because with several
  releases a week a date written down is wrong the next morning, and a plan with dates would
  claim that somebody is planning. *Opens with:* a second maintainer, which is the same
  condition as the first two points, because a date is a promise about somebody's time.
- **No fuzzing harness.** Input reaches the server as JSON through a schema check on every route
  (`validateRequest()`), and the parsers for formats written by other machines have their own
  test suites with the malformed cases that were reported: ICS and vCard, from the servers,
  feeds and files a household picks, and the CSV bank import (#1000), which reads its file in
  the browser. The bank import is also checked against generated files, with a seeded generator
  and no further dependency (`test:bank-csv`). The cycle import takes two date columns in
  the order of this app's own export and is not one of them. *Opens with:* a malformed file
  that gets past those suites and does damage, or a parser for another foreign format.

---

## 5. Inside the app

These requests need no outside service. They are about Yuvomi's own pages and data, and the answer
to each is *not this way*: the thread gave the reason or the route named here.

- **A separate kiosk mode** with rotating panels ([#2887](https://github.com/ulsklyc/yuvomi/issues/2887)). A wall is open to everyone in
  the room, so budget figures, health curves and lab values do not belong there, and a second
  surface next to wall mode would have to be kept in step with it for the same screen. What exists
  is a paired wall tablet with wall mode; an arrangement of its own per paired display is open as
  #1833.
- **A second main navigation** with five sections, as the default or as an option
  ([D#3695](https://github.com/ulsklyc/yuvomi/discussions/3695)). Every page, guide and test would have to serve both. "Mobile navigation"
  under Settings → Modules → Navigation takes three destinations of each person's choice between
  Overview and More.
- **Overview tiles dragged to any size** ([D#966](https://github.com/ulsklyc/yuvomi/discussions/966)). The sizes stay a fixed set: Small, Wide,
  Tall and Square. Since v2.82.0 a tile is as tall as what it shows, with the chosen size as the
  upper limit, and a height dragged by hand would work against that. Tiles can be moved by dragging
  the grip in "Customize". The rule is entry 24 in [DECISIONS.md](DECISIONS.md).
- **A free-text unit in the pantry** ([#3276](https://github.com/ulsklyc/yuvomi/issues/3276)). It cannot be converted, it splits one
  product into several because a product is its name plus its unit, and it has no singular and
  plural in the other languages. The fixed list can still grow: tube, roll, box and portion came in
  that way (#2607), and a counting unit that is missing in practice is worth an issue that names it.
- **HTML, SVG, audio and video files in Documents** ([D#3080](https://github.com/ulsklyc/yuvomi/discussions/3080)). HTML and SVG can carry
  scripts; an upload is held in memory as a whole, and media files would fill every backup. ODT, ODS
  and ODP can go in and are open as #3797. ZIP archives are not decided.
- **An endpoint that sends a notification with free text** ([D#3461](https://github.com/ulsklyc/yuvomi/discussions/3461)). It would let whoever
  holds the token write to everybody's phone, while a summary only repeats what the person can see
  anyway. That summary, personal and at a time each member chooses, is open as #3798.
- **Renaming "Kitchen"** ([D#1077](https://github.com/ulsklyc/yuvomi/discussions/1077)). The need behind it is the short way to the shopping
  list, and Shopping as its own destination in the phone's bottom bar is open as #2919. Hiding
  Meals, Recipes and Pantry in your own navigation gives a direct entry today.
