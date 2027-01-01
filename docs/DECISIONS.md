# Decisions made once

[SCOPE.md](SCOPE.md) says what Yuvomi will not become. This page is for the other kind of
answer: something Yuvomi does build, where the *shape* was argued out once in a thread and
would otherwise be argued again in the next one. Each entry states the rule in a sentence or
two, the reason, where the rule lives in the code, and what would reopen it. The full
reasoning stays where it was made - in the thread and in the CHANGELOG entry of the release
that shipped it - and this page points there rather than restating it a third time.

An entry earns its place when a decision reached in one thread has been reached again,
independently, in another. That is the sign it will be argued a third time. How a single
feature works belongs in [SPEC.md](SPEC.md); anything not built yet lives in its thread, and
the direction those threads add up to is in [ROADMAP.md](ROADMAP.md).

---

## 1. Privacy beats admin convenience

**Access to a member's private data is never implied by a role, and never widened by an
update.** It is granted per person, by an explicit and visible act, and the default is
closed.

Yuvomi is a household planner, not a company tool. The admin is usually a parent, and the
other members are partners, teenagers and grandparents with a privacy of their own. Somebody
who marked an entry private did so trusting that private means private. A right that reaches
into existing private data cannot be inferred from a field people filled in for another
purpose, and cannot be narrowed silently on update: permissions can be opened later, but what
somebody has already seen cannot be unseen.

The same rule was reached four times, each time from a different module:

- **Health, v1.83.0 (#584).** Asked for as a property of the family role - dad, mum,
  guardian. Built as a per-person grant an admin sets under Settings → Family, because the
  role version would have given two people read access to the private health data of
  everyone carrying the role "child" the moment they updated, including the seventeen-year-
  old who has that role only because it fit best. Until somebody sets a grant, nothing
  changes for anybody. A grant covers reading as well as writing, since a caregiver who could
  write but not read would lose sight of the reading they just took; the cycle diary is
  excluded, because giving medicine is care and reading someone's cycle diary is not.
- **Invitations, v2.62.0 (#869).** A new member used to start with every module. That was
  never decided for invitations: it was inherited from migration v74, where storing
  permissions sparsely was the right call so that existing households behaved exactly as
  before. The invite path got its own answer - a *starting permissions* field, preselected to
  *Without personal areas*, which locks Health, Budget and Documents, with the resolved set
  stored on the invitation. The stored default was left alone, so no household changed on
  update. There is deliberately no "full access" template: a member override cannot widen a
  role profile, and a template that quietly does nothing would be a promise that does not
  hold.
- **Documents, review of PR #989 (September 2026).** The destructive folder delete skipped
  the ownership check for admins, so an admin could permanently delete a member's private
  document that the single-document path would not even show them. Decided in review: the
  visibility rule stands and admins do not override it. The subtree is selected through the
  one visibility rule, and a row in it that is invisible to the caller is never deleted - at
  first by refusing the whole subtree, later by leaving that row in place with only its folder
  cleared, because a refusal that depends on a hidden row tells the caller it is there;
  sharing a single document deliberately is the owner's act, and that path already exists.
- **Gravatar, review of PR #1791 (October 2026).** The profile picture import was proposed on in
  every install, with gravatar.com as the built-in target. Decided in review: off unless the
  operator sets `GRAVATAR_BASE_URL`, with nothing sent and no button while it is unset, and only
  for household members, because a split-expense guest's address is typed by whoever manages the
  group, not by the guest. Sending the hash of somebody's address to an outside company stays
  that member's own click on a server whose operator opened the door.

The task lock in v2.30.0 rests on the same reasoning from the other side: a family role says
who somebody is, not what they may do, and Yuvomi had already replaced that inference with
explicit grants once.

### Where the rule lives

One rule, one place, so a future change cannot be forgotten in a copy:

- **Documents:** `documentVisibleWhere()` in `server/authorize/rows/documents.ts`
  (`documentVisibleSql()` is a wrapper around it) has exactly three branches - creator, family
  visibility, explicit share - and no admin branch. Every path that hands out documents goes
  through it, including the modules that only link them: mostly by way of
  `visibleWhere('documents', ...)` or `filterVisible(database, 'documents', ...)` from
  `server/authorize/index.ts`, and inside the permission module itself for reminders on a
  document (`visibleWhere('reminders', ...)`) and for calendar attachments
  (`documentClonePredicate`, `documentWidenPredicate`).
- **Tasks and events:** `visibilityWhere()` in `server/authorize/rows/assignees.ts`, enforced on
  the server and without an admin bypass (#474); the one deliberate exception is the personal ICS
  feed, an export of the household calendar that only drops other members' unshared ICS
  subscriptions (`icsSubscriptionVisibleWhere()`, SPEC "deliberately not filtered").
- **Health:** `server/routes/health/caregivers.js` manages the grants; the rule they feed
  (`canWriteFor()`, `careAwareClause()`, `writableClause()`) lives in `server/authorize/care.ts`.
  Grants are per person, managed by admins, and every member can read their own.
- **Invitations:** `INVITE_PRESETS` in `server/authorize/catalog.ts`, default `restricted`, and the
  invite handler in `server/auth/routes/invites.ts`, where a *missing* field means the narrow template so
  that an older client cannot invite with full access by accident.

### What would reopen it

Whether an admin should ever see past the visibility rule is a real question, and it has an
address: #1007, member visibility as its own axis. If the answer there is ever yes, the change
goes into `server/authorize/rows/documents.ts` - one rule, all paths, one test - and never into an `isAdmin`
check at a single call site. Until then, an admin who cannot see a document still has the
non-destructive path, and a pull request that adds an admin exception to any of the four
places above is undoing this decision rather than extending it.

---

## 2. A rule lives in one place, not at a call site

**Whatever decides who may see, write or store something exists once, as a function every
path calls, and never as a second copy at the place that happens to need it.** A copy is not
a shortcut. It is a second answer, waiting to diverge from the first.

Every copy is a place a future change can miss, and a missed copy fails silently: nothing
errors, one path simply answers differently from the other. Each time that happened here it
was found from outside, after it had shipped, by somebody comparing two paths to the same
data.

The rule was reached three times within the same two days of September 2026, from three
different shapes of copy:

- **An inlined check, review of PR #989.** The destructive folder delete selected its subtree
  without the document visibility rule and put an `isAdmin` check of its own in its place. Two
  paths to the same document gave two answers: the single-document path told an admin that a
  member's private document did not exist, the folder path deleted it. Decided in review: the
  subtree goes through the one visibility rule, and if admins are ever to see past it, that
  change goes into `server/authorize/rows/documents.ts` - one rule, all paths, one test.
- **A second regex, #1013.** The storage check for dashboard widget ids was written without
  ever seeing how `fullWidgetId()` composes them, so it knew nothing of the colon in
  `<module-id>:<widget-id>`, and every layout containing a third-party widget was refused
  whole. Fixed in #1015 by moving the notation to where the composition is, with the storage
  check built from the same parts instead of imitating them.
- **A condition on a future build, #1007.** Member visibility, if it is built, comes with two
  conditions: every list of people goes through a single predicate, the way documents go
  through `visibleWhere('documents', ...)`, and all screens change at once, because a person hidden in a
  picker but visible in a mention is not hidden, only inconsistently visible.

An older instance shows the third shape of copy, a rule living inside a middleware. In
v2.25.1 (#823) the MCP tools ran in-process past Express, and so past the only place the
module permission had been written; a member with a module set to none got its data through
that door while the REST path refused. The fix moved the verdict into a function both
surfaces call - a call, not a rebuild. Earlier still, #583 folded three verbatim copies of the
document visibility SQL into one file, and that file's header records why.

### Where the rule lives

- **Documents:** the rule in `server/authorize/rows/documents.ts`, reached through
  `server/authorize/index.ts` - mostly `visibleWhere('documents', ...)` and
  `filterVisible(database, 'documents', ...)`, for reminders and calendar attachments the
  reminder rule and the attachment predicates that call it; used by documents, dms, tasks and
  the document links every other module uses.
- **Tasks and events:** `visibilityWhere()` in `server/authorize/rows/assignees.ts`, reached
  through `visibleWhere('tasks', ...)` and `visibleWhere('events', ...)`. **Budget:**
  `server/authorize/rows/budget.ts`, owner-based and without an admin bypass, reached through
  `visibleWhere('budget', ...)` and the budget helpers `index.ts` exports with it.
- **Module permission:** `moduleAccessVerdict()` and `deniedModules()` in
  `server/authorize/modules.ts`. The path middleware and the MCP tool layer call the same verdict,
  and a route that carries several modules sorts with `deniedModules()`, because a middleware
  that reads the path cannot know what such a route returns.
- **Widget and module id notation:** `server/services/module-capabilities.js`, where
  `fullWidgetId()` composes them and `isWidgetId()` is built from the same parts.

Since phase 2 (B1 to B4) the SQL visibility rules and the module verdict stand in
`server/authorize/`, and `server/authorize/index.ts` is its one door. Three guards in
`npm run lint` keep them there (B5): `RIGHTS-SQL` reports a visibility or scope literal in SQL anywhere
else under `server/`, and the few that stay - a write, never a read - are listed in
`lint-baseline-reasons.json` with their reason; `RIGHTS-MODULE` fails on a module level
(`x.modules.y`) compared with `'none'` outside the permission module; and the import rule
`rights-only-through-authorize` fails on any import of an inner file of `server/authorize/` from
outside, tests apart. The schema, its test mirror and the API documentation may spell visibility
values, because they write or describe them. B8b moved the read rules that compared a row's
visibility in JavaScript into `server/authorize/`, and a fourth guard keeps them there (B8c):
`RIGHTS-ROW` reports a visibility level compared with a string literal in JavaScript outside the
permission module (`row.visibility === 'all'`, a variable named `visibility`, a `case` of a
switch on it, a literal list's `includes`, one side of a `||` or `??`), and the few that stay - a write filter or data
upkeep, never a read rule - are listed in `lint-baseline-reasons.json` with their reason. A level
under another name, passed through a call first or compared through a named list, and a module level read under a computed
key, are seen by no guard; review those.

### What counts as undoing it

An `isAdmin` or ownership check inlined at a call site instead of the shared predicate. A
regex for a format that already has an owner. A permission rule written inside a middleware
or a guard, which binds it to that guard's construction and leaves the next surface without
it. The test that protects such a rule kills it at its home and expects every path to go red;
a test that only reads the source for the right name stays green over dead code.

---

## 3. One head, one width

**A page head holds the edge of its widest body and does not move when the view changes.**
Where the bodies of a page differ in width, the narrow ones keep their own lane underneath;
the head is not narrowed along with them.

A head that follows its body is right in exactly one view and jumps in every other. The
calendar settled this on 27 August 2026 (v2.50.3): its head stood over four bodies, three of
them full width, and once the view switcher had moved into the toolbar row the full title
line no longer fit on one line inside the 720px reading cap. The answer was not a wider cap
but a rule: the head keeps the edge of its widest body, and the agenda list keeps its reading
lane underneath.

Tasks reached the same point in #1012, reported by @Kyrodan: three views, two head widths,
and the actions on the right moved 354px on every switch at 1358px. It was the same coupling,
and Tasks had not followed when the calendar changed course. The one-line fix did not exist:
PAGE-016 requires that a measure which caps anything on a page is visible in its head, so a
reading page cannot simply release its head. The page had to be built the calendar's way
first - no measure on the root, the reading lane taken back per view on the page root, the
head untouched - and only then did the jump stop, with the task rows still ending at 720px.

### Where the rule lives

- **The construction:** `app-page--full` on the page root, and `is-reading-measure` toggled
  on that root per view (`public/pages/calendar/`, `public/pages/tasks/views/chrome.ts`).
  `.app-page.is-reading-measure` in `public/styles/layout.css` sets the measure, and rows and
  filter rows cap themselves at it; the head reads nothing from it.
- **The guards** in `test/test-frontend-audit.js`. "EIN Kopf, EINE Breite" recognises the
  shape by how it is written - a measure toggle on the body with no toggle on the head - and
  requires a narrowed head on the list pages it scans. PAGE-016 closes the other door: a page
  with a measured mode and a full-width head may cap nothing.
- **The mechanism** of a narrowed head, the `::after` slot that pulls the row end to the
  measure, is described in [PAGE-COMPOSITION.md](PAGE-COMPOSITION.md).

### What counts as undoing it

Toggling a head's width modifier with the view. Releasing the head of a reading page without
changing the page's mode, which PAGE-016 reports. A new page with mixed body widths that
narrows its head to the narrow body: it will be right in one view and jump in the others,
and it will be reported by whoever switches views first.

---

## 4. A household is people, not accounts

**A person in the household is a row in `users`. Whether that person can sign in is a state
of that row, not a second table beside it; and what kind of person they are - member, staff,
guest, display - is a property of the row too, never a relationship between two people.**

The question arrives in different clothes: a pet that should be assignable (#846), a cleaner
who has a schedule but will never log in (#787), a wall tablet that must not count as a family
member (#913), a babysitter who is in the house for one evening (#777), and finally the
question underneath all of them, whether being *visible as a person* is a property or a
relationship (#1007). Yuvomi had already answered it twice in the code before anybody asked:
housekeeping staff are `users` rows filtered out of the member list, split-expense guests are
`users` rows with `access_scope = 'split_guest'`. Two kinds of person without a normal login,
each with its own side table and its own predicate. The decision is to say that out loud
rather than to add a third mechanism.

- **#1007, September 2026.** Decided: member visibility stays a property of a person, not a
  "who may see whom" matrix; what it rules in is a third kind of account alongside the two
  that exist. Two conditions attached: every list of people goes through one predicate, and
  the rollout is all of it or none of it, because somebody hidden from a picker but visible in
  a mention is not hidden, they are inconsistently visible.
- **#913, August 2026.** The display account is not a new type from scratch: `access_scope`
  already carries one non-member scope, and the real work is the exclusion list - every
  surface that lists people today reads the member list through its own query.
- **#787, August 2026.** Whether a staff member is a person with an account or a record about
  a person has two honest answers - the live-in helper is the first, the plumber who comes
  twice a year is the second - and the module is right for the first. The record-about-a-
  person case does not need an account model; it needs the module to work without billing.

The alternative, a `persons` table with an optional `user_id` (the shape Home Assistant and
Splitwise use), was considered and declined: every assignment, birthday, contact and balance
in this schema points at `users.id`, and a second table would make every new feature answer
"person or user?" again.

### Where the rule lives

- `server/services/household-members.js` - `householdMemberSql()`, the member predicate (a
  `users` row minus staff minus guests), and `accessScopeSql()`, which resolves `access_scope`
  per account to `family` or `split_guest`. The predicate has one form, decided in #1207: no
  staff and no guests, in every list of members, and `npm run test:household-member-guard`
  turns red when a new list reads `users` without it. Lists of accounts rather than members
  stand in the guard's allowlist with a reason, among them user administration
  (`GET /auth/users`, which no picker reads any more), sign-in, the permission matrix, API token
  subjects, background jobs per account and the two-factor overview, which shows every account
  because the second factor protects accounts, not membership.
- Choosing follows listing (#1007, all or nothing): the routes that take people for these
  lists - task assignees, calendar attendees, budget responsibles, schedule owners, reward
  enrolment, the default assignee of a synced calendar, the Outlook account owner and the cook
  of a meal or of a repeating meal (#1679) - refuse a
  newly chosen non-member through `newNonMembers()`, while a reference already stored stays
  valid, so an old record keeps its staff member or guest and still saves. Split expenses are
  the one place guests belong: the candidates are members plus the guests of that group, and
  adding a group member refuses staff only.
- `server/routes/housekeeping/workers.ts` (`createWorkerUser`) - a worker is a `users` row with a
  random password, role `member`, family role `other`.
- `server/services/oidc.js` - the `$oidc$` placeholder: "this account has no password" is a
  state of the column itself, which is the pattern "can sign in" follows.

### What is not built yet

"Can sign in" as an explicit state of the row, with a migration that classifies today's staff
and guests; the Family page adding a person with a login as an option rather than a
prerequisite. The order and the threads are in [ROADMAP.md](ROADMAP.md). A `persons` table, a second list-of-people query that
bypasses the predicate, or a per-pair visibility setting would each be this decision undone.

---

## 5. One visibility vocabulary

**"Who may see this row" is answered in one vocabulary across modules: `private` (the owner),
a named set (assignees, or an explicit access list), and `all` (the household). A module keeps
storing what it stores; the read side maps `family` and `shared` to `all`. Stored values are
never rewritten by a migration, and the interface uses the same three words everywhere.**

The same question had grown three answers. Tasks and calendar say `all | assignees | private`
through one function. Health says `private | family`, default private. Budget says
`private | shared | shared_amount`, default shared, and its third value is not a visibility
level at all but a second axis ("what of it": the amount counts, the details stay). Documents
carry `family` plus a named list. The interface followed suit: "Alle Familienmitglieder",
"Ganze Familie", "Familie", "Mit dem Haushalt teilen" and "Alle im Haushalt" are five German
phrasings of one state.

- **#699, September 2026.** The maintainer's own correction after re-reading the schema: not
  three copies of one pattern but two patterns that disagree in both directions - health is
  private by default and calls the open state `family`, budget is shared by default and calls
  it `shared` - and the earlier answer had silently picked one vocabulary and the opposite
  default. The fork was real and had been presented as settled.
- **PR #1019, September 2026.** A new health tab arrived with its own `visibility` column in
  the health pair, default private, chosen alone as every module before it. Two vocabularies
  left "deliberately" means every new module picks, and the count grows.

Normalising on read rather than by migration follows #984 (read-side transformation) and
entry 1: a visibility default never changes existing data. `shared_amount` stays budget's own,
because it answers a different question.

### Where the rule lives

- `server/authorize/rows/assignees.ts` - `VISIBILITY_VALUES` and `visibilityWhere()`, the canonical
  set and the one WHERE fragment tasks and calendar share (#474).
- `server/authorize/care.ts` - the health pair (`OPEN_FAMILY`, `OPEN_ALL`), to be read through an adapter.
- `server/authorize/rows/budget.ts` - the budget triple, with `shared_amount` as the
  second axis.
- `server/authorize/rows/documents.ts` - `documentVisibleWhere()` (with `documentVisibleSql()` as a
  wrapper), `family` plus the access list.
- `public/locales/*.json` - the visibility labels under tasks, documents, health, budget and
  quick links, the place the family sees first.

### What is not built yet

The shared labels in the interface, the read adapters per module, and the register of which
module has moved; new modules take the canonical set from the start. A fourth stored
vocabulary, a migration that rewrites `family` or `shared`, or a module-local label set would
each be this decision undone.

---

## 6. One model, not two

**Two threads describing the same arithmetic get one model, and a view of that model lives
where the model lives.** A fixed weekly timetable and a rotating shift rota are one feature
with two cycle lengths. A screen that shows either of them belongs to the module that owns the
rows, not to the page people happen to open most often.

The first half was settled on 24 August 2026, in #786 against #749. Benoit had asked for a
weekly timetable with a Week A and a Week B; @mclgoerg had proposed a shift planner with an
Early-Early-Late-Late-Night-Night-Off-Off rotation. They are the same thing: a "Week A / Week
B" timetable is a 14-day cycle anchored to a date, the rota an 8-day one. Building the
timetable separately would have meant writing the same cycle arithmetic a second time six
months later. One module went in, named `schedule` rather than `shifts`, so that the timetable
case would not be a guest in its own module.

A week after Schedule shipped, #1018 arrived from @matthiasNX: a module of its own,
`timetables`, with its own tables and a `week_type IN ('all','A','B')` column. The PR carried
its own proof. `week_type` had no anchor anywhere, so nothing in the module could answer "is
this week A or B?" - the user picked it from a dropdown, which is a label rather than a
recurrence. Every entry then stored its own subject, times and colour, which forced a
`POST /copy` endpoint that Schedule does not need, because a second pattern there points at the
same shift types. What was genuinely new in it - room, instructor, period number, and more than
one block per cycle day - was a change to the existing tables, and that is the shape #1022
built.

The same thread reached the rule a third time the following day, and that is the part worth
keeping. @mclgoerg asked, before building, where a side-by-side timetable overview should live:
a mode inside the calendar's week view, or a tab in Schedule. The answer came from the data
rather than from the traffic. Every schedule entry carries a `user_id` - `resolveEntries()`
stamps it on both the override and the pattern branch - so a lane per person is something the
rows already are. Holidays, events and tasks carry no person at all, and the calendar's week
view puts all three into one all-day cell per day, with a single column count shared by three
grid rows. Splitting a day column into person lanes would have meant answering "whose holiday
is Christmas?", a question the schema does not ask. The overview became a Schedule tab (today the Week view of Schedule).

The calendar side of this had already been answered, from the other direction and for other
data. #670 asks for a multi-column family calendar, one column per member, and the reply on 24
August said that organising by person first and time second is a genuinely different layout
rather than a variant of week view, which is why it cannot be a switch on the existing one.
That request is open and welcome; it is about calendar events, which do carry assignments per
member. What this entry rules out is not a person-first view, but putting one module's data
into another module's page to get one.

The rule was reached a fourth time in September 2026, from household chores. #736 asked for a
cleaning plan for households without a cleaning helper, and @Kyrodan's daily routines, in the
same thread and in his wall-display vision in #913, asked for chores that reset, credit the
person who did them and stay out of the calendar. Yuvomi already had two answers to "do this
again some days after it was last done": the Housekeeping decay tasks (`frequency_days` counted
from `last_completed`) and tasks with `recurrence_from_completion`. It is the same arithmetic,
and only the task side carries assignees, points, a completion history and reminders. Growing
the decay tasks into the chores feature would have meant building each of those a second time.
Routines therefore become a kind of task, with their own tab in the tasks module; the decay
tasks move into them, and Housekeeping keeps the helper side (#787). The first step is #1205.

### Update: why timetable plans stand beside the rotation (migration 336)

A "Week A / Week B" timetable is still a cycle, and a household that needs no more than that can still build it as a
rotation. What a real school, university or club week asks for does not fit on a cycle day: several timetables for one
person at the same time (school and sports club), a validity from and until a date with a new version from a date on,
block weeks, pauses in the holidays, one single lesson changed or cancelled on one day, and a subject and a room of its
own for each lesson. Carried by `schedule_pattern_days`, each of these would need either a rotation rewritten by hand
or columns on the rota that mean nothing to it. So migration 336 adds plans (`schedule_plans` with `weeks` and
`anchor_date`, `schedule_plan_items` with `week_index`) next to `schedule_patterns`.

The line between the two: a **rotation** is a cycle of any length that says which shift type a day has; a **plan** is a
list of lessons on weekdays or dates, with a validity and pauses.

What still holds: one module and no second one; nothing is materialised, plans are computed on read; one place resolves
a day (`scheduleData()` in `server/services/schedule.js`, which the entries, the calendar, the feed, the reminders and
the overview all go through); the server computes the position in a cycle with `cyclePosition()` alone, which the week letter of
a plan uses too. The anchor answers which week is which, the gap #1018 left open.

What changes against the text above: a `week_index` column and an anchored week cycle exist, on plans, and a second
source of entries stands beside the Schedule pattern. The plan editor repeats the week letter in the browser
(`weekIndexOf()` in `public/pages/schedule/plan-model.ts`) to show it before anything is saved, and the
rotation editor the cycle position (`cyclePositionOf()` in `public/pages/schedule/rotation.ts`);
`npm run test:schedule-plan-editor` holds it to the server's answer.

### Where the rule lives

- **The model:** migration 165 (`server/migrations/0165.ts`) - `schedule_patterns` with `anchor_date` and
  `cycle_length`, `schedule_pattern_days` for the ordered cycle, `schedule_overrides` for a
  single day. Described under "Schedule" in [SPEC.md](SPEC.md).
- **Plans:** migration 336, `server/services/schedule-plans.ts`, covered by `npm run test:schedule-plans`.
- **The arithmetic, once:** `cyclePosition()` in `server/services/schedule-cycle.ts` and `resolveEntries()` in
  `server/services/schedule.js`, covered by `npm run test:schedule`. There is exactly one
  implementation of cycle-position-from-anchor-date in the tree.
- **Computed on read, never materialised:** `GET /schedule/entries` resolves patterns and
  overrides per request and writes nothing. The calendar renders the result as a layer it can
  switch off; it does not own the rows.
- **The same move elsewhere:** cycle reminders (migration 177) anchor to
  `cycle_reminder_anchors` for a stable reminder id, but reuse `predictCycle()` from
  `public/shared/health-cycle/` rather than keeping a second copy of the prediction maths.

### What counts as undoing it

A module that stores its own weekly or rotating pattern instead of a Schedule pattern or plan. A
`week_type`, `week_parity` or similar column without an anchor, anywhere: it cannot say which week
is which. Materialising a pattern into rows,
which trades one pattern row plus its overrides for roughly seven hundred rows per person per
two years, and makes every edit a reconciliation. And placing an editor or a comparison view
for schedule data inside the calendar because that is where people look first: the calendar
renders schedule entries as a layer, it does not host them. A person-first view of the
calendar's own events is a different question, asked in #670 and still open. A second model
for recurring household work next to tasks, whether as a module of its own or by giving the
Housekeeping decay tasks people, points or a history of their own.

---

## 7. Data the household owns, not data we tend

**A field or a row earns its place when it stays true without anybody tending it.** A fact the
household states about its own things is that kind of data, and Yuvomi stores it. A catalogue of
facts about the world, which somebody here would have to keep correct forever, is not, and Yuvomi
declines it even when the same screen would benefit from both.

The rule was written down first as a refusal, in [SCOPE.md](SCOPE.md) against #714: a product
database with nutrition values and package sizes. The reason recorded there matters more than the
refusal, because the first reason given was the wrong one. It was not privacy - the reporter
correctly pointed out that you can type nutrition off the packaging with no outside server
involved. It is that such a table is only useful while it is accurate, and nothing in a
self-hosted household planner keeps it accurate.

It was reached again, independently, in #1298: "what can I cook from what I have". The matching
between a recipe ingredient and a stock row looks like the same product-identity problem, and a
shipped catalogue of canonical ingredient names would indeed be that tended table. But a match the
household confirms itself, between two rows it created itself, is the other kind of data entirely:
it is a statement about their own recipe and their own shelf, and it keeps being true with nobody
tending it. So the answer split along the line rather than along the feature, and stage one became
reachable (#1314) while the catalogue stayed declined.

That is what the rule is for. Both threads asked "may Yuvomi know what this ingredient is", and the
answer is that Yuvomi may know what *you* said it is.

### Where the rule lives

Not in one function, because it is a rule about which columns get written at all. The visible
consequences: `recipe_ingredients` keeps a quantity as free text and `pantry_items` keeps a number
plus a unit, and the comment above `pantry_items.quantity` (`server/migrations/0108.ts`) says why - a stepper and
a minimum need a number. Bridging the two is a household statement, not a computation over a
catalogue. Since migration 222 (#1335) that statement has a table of its own, and it is written on
confirmation only: `PUT /recipes/:id/ingredient-match` in `server/routes/recipes.js` is the one
route that creates a match. Since migration 288 (#1448, step 4) the table is
`pantry_product_matches`, and the statement is the household's: "this wording means this product",
confirmed once for every recipe that uses the wording. That is still the household's own word
about its own wording and its own products, not an identity Yuvomi infers; the same wording in
another recipe is the same statement, not a guess.

### What counts as undoing it

Guessing an identity from a name and storing the guess: that is the tended table again, one
inference at a time, and it is wrong exactly where a household's own wording differs from ours.
Shipping a seed list of canonical ingredients, products or nutrition values, whether in a migration
or as a download. Importing such a list from an outside service and keeping it. And presenting an
unmatched ingredient as missing rather than unknown, which makes an answer built on partial data
read as complete.

### Where the criterion was applied next

#1293 asked for nutrition values on recipes and daily targets per person, and was answered with
this criterion in hand: the values a family types about its own recipe are its own data, the
arithmetic over ingredients would be the catalogue. Entry 8 records where that put the line.

---

## 8. A number somebody typed, not a number somebody looked up

**Nutrition enters Yuvomi as a figure a person states about their own recipe or their own meal.
Values per portion on a recipe, a daily target per person and a logged intake are the household's
own data, and a recipe mirrored from Mealie brings the values its source states (#1329); #1328 is
agreed and ticketed, not yet built. What stays declined is the step
in between: turning "200 g flour"
into grams of carbohydrate, which needs a table of facts about products that somebody would have
to keep correct forever.**

#1293 asked for macros and nutrition across Health and Recipes - nutrients on a recipe, a daily
target per person, a log at dinnertime and the progress on the dashboard. The answer is yes to all
four, and the thread also asked the right question: whether this is the product database #714 was
refused for. It is not, and the difference is worth writing down, because the two look identical
on the screen where they meet.

The criterion is entry 7's: a field earns its place when it stays true without anybody tending it.
"This pot serves four and one portion is about 650 kcal" passes that test the way a price passes
it. It is a statement about one household's own recipe, made once, wrong only if they typed it
wrong, and an old value is a usable old value. "200 g of flour contains 152 g of carbohydrate"
fails it: that is a fact about a product, manufacturers change recipes and package sizes, and it
is only useful while every row of it is accurate.

**The line is already drawn in the schema, and this entry only names it.** Migration 13 made
`recipe_ingredients.quantity` a TEXT column and nothing has altered it since; the comment above
`pantry_items.quantity` says why the pantry is the exception - it is the one kitchen table that
has to do arithmetic. A recipe ingredient has always been prose, because nothing was ever meant to
compute over it. Per-portion nutrition sits on the prose side: typed and stored, never derived.
Per-ingredient nutrition sits on the other side and would need the catalogue first. So the
boundary is not a compromise reached for this thread; it is where the kitchen module has kept it
from the beginning.

Two consequences follow from the same reasoning rather than from taste:

- **Eight named columns, fixed, and the same eight everywhere.** Energy in kilocalories, fat,
  saturates, carbohydrate, sugars, protein, salt and fibre. Those are the seven the EU requires on
  a package plus fibre - the set a person is reading off the packet in front of them, rather than
  a number picked here. Fixed matters twice over: a ninth column later is a migration every
  install has to take, and a `nutrient_key` / `value` pair instead would say the answer is
  "whatever anybody types", which is the shape a catalogue grows in one row at a time. Eight
  columns say the answer is macros and stays macros.
- **A logged intake stores numbers, not a reference.** Editing a recipe next month must not
  rewrite what somebody ate last week. Same reason migration 193 stores a paid price on the
  shopping item rather than pointing at a product.

### Where the rule lives

Not in one function, for the same reason as entry 7: it is a rule about which columns get written
at all. Most of it exists: #1326 built the daily target, the logged intake and the dashboard
progress, in `health_nutrition_targets` and `health_nutrition_entries`, and #1327 the values per
portion on a recipe and "Log as eaten". #1329 fills those values for a recipe mirrored from Mealie: eight
values per serving, copied, salt as sodium times 2.5, anything that is not a bare number left empty.
Tandoor stays out until somebody has read a real answer of it.
#1328 is still ahead, so what follows is partly
a description of the schema and partly what the rule requires of the tickets that remain:

- `recipe_ingredients.quantity` stays TEXT (`server/migrations/0013.ts`), and no code path parses
  it into a number and a unit. `server/services/recipe-providers/mealie.js`
  (`flattenIngredient()`) deliberately flattens the provider's structured quantity, unit and food
  into that text, and the comment there says so.
- Nutrition lives on `recipes` as a fixed set of nullable per-portion columns beside a servings
  count, never on `recipe_ingredients`. NULL means "not stated" and must render as nothing, never
  as a zero, so a recipe nobody filled in does not claim to contain no fat.
- The intake log and the daily target belong in Health as rows per person, under the `health` API
  scope (`server/scopes.js`), and they take **the canonical set from entry 5** - `private`, a named
  set, `all` - with `private` as the default. Not the `private` / `family` pair Health stores today:
  entry 5 names that pair among the vocabularies it exists to normalize, and it records the failure
  case by name, a new health tab that arrived with its own `visibility` column in that pair
  (PR #1019). "New modules take the canonical set from the start" is the sentence this has to obey,
  and nutrition is a new module's worth of rows. None of them carries a column named `calories`:
  `health_activities.calories` is energy **burnt**, and one word for both directions would be a
  bug waiting in the vocabulary.

### What counts as undoing it

A nutrition value on an ingredient row, whether typed, imported or inferred. Parsing
`recipe_ingredients.quantity` into a number and a unit in order to total something up - that is
the catalogue's first half arriving on its own. A shipped or downloaded list of foods, products or
nutrition values, including a barcode lookup against an outside database, which is entry 7's
refusal wearing a scanner. A key/value nutrient table, or a ninth nutrient added without asking
what the eight were for. And a logged intake that points at a recipe for its numbers instead of
copying them, which makes an edit today change what somebody ate last month.

---

## 9. A shipped name follows the reader until somebody renames it

**What Yuvomi ships as a starting point - a category, a payment method, and with step 4 of #736 a
set of chores - carries a translation key and a name on its row. As long as nobody renames it,
every reader sees it in their own language (`label_key ? t(label_key) : name`); a rename drops the
translation key and makes the text the household's. A shipped chore also carries a fixed key
beside the two, which a rename does not touch, and that fixed key is what recognises the row
later, including after the household deleted it on purpose.**

#736 asked for a cleaning plan, and the direction settled there makes routines a kind of task
(entry 6). Its step 4 is template sets: an area with its usual routines, applied in one go, drawn
from the list @elmocito wrote down in the thread. How a shipped set is stored was left open on
purpose, between a translation key per chore and sets as data in one language, translated once per
set or shipped in the household's language and edited afterwards. Decided on 21 September 2026:
neither alone, but translation key and name together, the pair five tables already carry, and
beside them a fixed key of the chore's own.

The pair was reached table by table, each time from a list that read wrong in some language. A
fixed key beside it is not part of the pair, and not every one of the five has one:

- **Tasks and contacts, migrations 83 and 84.** When their categories became editable, the seeded
  ones got a stable `key` and a `label_key`, and a category somebody creates carries a `name`
  instead.
- **Inventory, migration 143.** The five seeded categories had been German literals and stayed
  German in every language until they moved to the same shape.
- **Subscriptions, migration 170 (#950).** The payment methods were stored as English text and read
  English to every reader, next to categories in the reader's own language. The comment above the
  migration records why a lookup table in the frontend could not fix it: keyed on names, it cannot
  tell a default from a row the household created under the same name. Whether a row is a default
  is a property of the row. The subscription categories had a fixed key already
  (`budget_subcategory_key`, migration 59); the payment methods have none, and their translation
  key was matched on the name alone.

Document folders reached the other half. Until migration 157 a module's folder was found by its
translated name, and two people with different languages created two folders, "Belege" and
"Receipts", each holding half of the receipts. Since then a module folder is found by its
`module_key`, while its name stays in the language of whoever created it: the identity without the
translation.

What this shape does for chores:

- **A mixed-language household sees one entry in two languages, each reader in their own.** A set
  stored as data in one language cannot do that: every entry stays in the language of whoever
  applied the set, which is the effect #950 had to remove.
- **The fixed key is the identity the deletion record needs.** @Kyrodan's condition in #736 was
  that a shipped chore somebody deleted must not come back with the next update of its set, and
  recognising it needs something to match on. Today's eight suggestions have nothing: they are
  entries in the source (`TASK_TEMPLATES` in `server/routes/housekeeping/workers.ts`), and applying one
  stores the translated name and nothing else. The translation key cannot be the identity either: a
  rename drops it, on purpose, because the new name belongs to whoever typed it. So a shipped
  chore gets a fixed key of its own, the way the task, contact and inventory categories keep a
  `key` beside the `label_key` a rename clears. Without it, a chore that was renamed and then
  deleted comes back with the next update.
- **The text is always filled.** Some readers have no language to ask. A routine is a task, and a
  task's title leaves the app as the `SUMMARY` of a CalDAV to-do
  (`server/services/caldav-todo-outbound.js`) and as the reason of a points booking
  (`awardForCompletion()` in `server/services/rewards.js` copies `tasks.title` into
  `reward_ledger.reason`). So a chore from a set is created with its text already resolved beside
  the translation key, never with the text left NULL the way the seeded categories leave `name`.
  The app reads the translation key; a reader without a language reads the text.

**The price is translation, and it sets the size.** Every shipped chore costs one entry in each of
the 24 locale files. So the first sets are small, three or four with about twenty chores between
them, picked from @elmocito's list rather than all 74 of it. Whatever a household adds beyond that,
it adds in its own words, which cost nothing to translate.

**How this stands to entry 7.** Entry 7 declines "a seed list of canonical ingredients, products or
nutrition values", and a shipped chore set is a seed list. It is not the kind entry 7 means. The
criterion there is whether a row stays true without anybody tending it, and a nutrition table fails
it because it states facts about products that change under it. A chore set states no fact:
"clean the shower every 14 days" is a suggestion the household accepts, changes or deletes, and
once applied the row is theirs, with their interval and, after a rename, their words. Nothing
computes over it, and a suggestion that has aged is still a usable suggestion rather than a wrong
answer. What it costs to keep is translation, which the size of the sets bounds, not correctness,
which nothing would bound.

### Where the rule lives

- The five tables in `server/migrations/`: `task_categories` and `contact_categories` (migrations 83 and
  84), `inventory_categories` (143), `subscription_categories` and `subscription_payment_methods`
  (170). A rename clears `label_key` in `server/routes/tasks/categories.ts`, `server/routes/contacts.js`,
  `server/routes/inventory/categories.js` and `server/routes/subscriptions.js`, and the pages read
  `label_key ? t(label_key) : name`, for instance `public/utils/task-fields.ts`.
- The fixed key beside the pair, where there is one: `key` in the three category tables,
  `budget_subcategory_key` on the subscription categories. The payment methods have none.
- The identity half alone: `family_document_folders.module_key`, resolved by `ensureModuleFolder()`
  in `server/services/document-folders.js`.
- The chore sets are not built yet. They are step 4 of #736 and wait for areas that a household
  creates and reuses (step 3).

### What counts as undoing it

A shipped set stored as text in one language, or applied by copying the translated text into the
row and keeping neither key: the first reads in the applier's language forever, the second forgets
where the row came from. A translation key without text beside it, which leaves the CalDAV title
and the points history with nothing to write. The translation key used as the identity, which a
rename erases, so a renamed chore loses where it came from and returns after it was deleted. A
rename that keeps the translation running, so the household's own words are replaced the next time
somebody with another language opens the page. Offering a shipped
chore again that the household deleted. And sets that grow past what their translations can carry:
the size is the price of the shape, not a first draft to be extended.

---

## 10. A follow-on entry belongs to the action that made it

**What an action writes into another module as its automatic consequence belongs to that action
and needs only the action's right, on both axes, member permission and token scope. The other
module's right is asked only for an explicit transfer, where a person sends something into that
module: then the route asks `mayWriteModule(req, '<target>')`, and the page asks the same at the
control before it draws it.**

The path guard in `server/index.js` judges a request by its path prefix (`moduleForPath()` in
`server/scopes.js`), so a route that writes across that line has to ask for the second right itself,
or nobody does. Whether it has to was decided three times, twice in one direction and once in the
other:

- **#1290, September 2026.** Three meal and recipe routes put items on the shopping list, and the
  shopping list's meal-plan import flipped meal-plan flags, each judged only by its own path.
  Decided: writing into a module needs write access to that module. #1303 built it: the
  `to-shopping-list` routes ask for `shopping`, `import-meal-plan` asks for `meals`, and undoing a
  transfer asks for `meals` only when one of its items came from the meal plan.
- **#1351, September 2026.** A housekeeping supply request creates a shopping item, and a shopping
  list when there is none. Decided the same way, built in #1353.
- **#1349, September 2026.** Checking a housekeeper in creates a calendar event for the visit and,
  if the household keeps payment tasks, a task to pay; marking the visit paid completes that task,
  and editing or deleting the visit moves or removes both. The read-only work on the Housekeeping
  page asked whether #1290 reaches this far. Decided: it does not. With the calendar right asked
  there, a member with `calendar: read` could no longer check anybody in, for a reason the
  Housekeeping page cannot show: it has no calendar control to leave out, only a check-in button
  that would refuse.

That last reason is the whole line. An explicit transfer names its target on its control - "to
shopping list", "import meal plan" - so the page can ask the target's right there and leave the
control out (rule 1 in the header of `public/utils/module-access.ts`), and a refusal matches
something the person can see. A follow-on entry has no control of its own. Asking its module's
right would make an action fail for a reason that, seen from the page it stands on, does not exist.

### How to sort the next case

1. **Does the control name the other module?** "Add to shopping list" does, "Check in" does not.
2. **Is the row in the other module what the person asked for, or what the action leaves behind?**
   Without its shopping item a supply request has done nothing; without its calendar event a
   check-in has still recorded the visit.
3. **Who keeps the row afterwards?** A follow-on entry is kept in step by its source: the event and
   the payment task of a visit move and disappear with the visit. A transferred item lives on in
   the target and is bought, edited and deleted there.

A yes to the first question, or "what the person asked for" in the second, makes it a transfer.
A route without a control, reached over the API, is sorted by the second question alone, which is
how the supply request, with no caller in `public/`, landed on the transfer side. The third
question is the check: a follow-on entry the source does not keep in step is a transfer somebody
forgot to ask about.

### Where the rule lives

- `mayWriteModule()` in `server/authorize/modules.ts`, both axes in one call. The transfer routes ask it
  before any lookup that could answer 404, so a refusal does not confirm that an id exists: the
  `to-shopping-list` routes in `server/routes/meals.js` and `server/routes/recipes.js` for
  `shopping`, `import-meal-plan` and the undo of a meal transfer in `server/routes/shopping/` for
  `meals`, `PUT /recipes/:id/ingredient-match` for `pantry`, because it hooks a row of the pantry
  into a recipe, the housekeeping supply request with #1353, and a calendar attachment upload for
  `documents` (#1358, `attachmentUploadRefused()` in `server/routes/calendar/helpers.js`): the
  attachment lands in the Documents module as a document of its own, named on the dialog's upload
  area.
- `mayReadModule()` beside it for the other half: a route that reads another module's rows asks
  for read access to that module, built on `hiddenModulesFor()` so there is one rule. A transfer
  that copies rows out of a module refuses without it: `POST /pantry/import-shopping` asks for
  `shopping`, `POST /shopping/:listId/import-pantry` for `pantry`, both before the list lookup,
  and the controls need no second check because each stands on its source's own page. A response
  that merely carries fields from another module leaves them out instead: the member candidates of
  a shared-expense group (contacts, and birthdays under `calendar`), the budget bookings linked to
  an inventory item (`budgetViewer()` in `server/routes/inventory/entry-links.js`). Adding a
  contact to a shared-expense group reads the contact, so it needs `contacts`, and a contact without
  an account is linked to the new guest, which writes it and needs `contacts` write; the birthday the
  new guest gets is a follow-on entry of the guest and asks nothing of `calendar`.
- `npm run test:cross-module-write` (`test/test-cross-module-write-rights.js`) holds those routes on
  both axes and checks the effect after each refusal, not only the status.
  `npm run test:split-expenses-routes` holds the member candidates and adding a contact,
  `npm run test:inventory-item-entries` the budget bookings of an inventory item.
- The follow-on entries of a visit in `server/routes/housekeeping/visits.ts`: `createVisitCalendarEvent()`
  and `createPaymentTask()` at check-in, the completed task at payment, `updateVisitLinks()` and
  `deleteVisitLinks()` on edit and delete. None of them asks for more than `housekeeping`.
- The same shape, older than the question: a task's status change books its points and takes them
  back through `syncTaskRewards()` in `server/services/rewards.js`, called from
  `server/routes/tasks/`, and asks nothing of `rewards`.
- On the page: rule 8 in the header of `public/utils/module-access.ts`.

### What counts as undoing it

A `mayWriteModule()` call for the module of a follow-on entry, which lets an action refuse for a
right its page never mentions. A transfer that asks only for its own path's right, which is #1290
again. And a new route that writes into another module without deciding which of the two it is:
the next reader of this entry should find the answer in the route's comment, not by guessing.

---

## 11. Switching a module off is not a lock

**Switching a module off for the household (`disabled_modules`, Settings → Modules → Active
modules) means the household does not use it. What the server does on its own, or hands over
unasked, follows the switch. The module's own routes stay open, for sessions and API tokens
alike.**

Taking access away already has two instruments with their own gate and their own error wording:
member permissions and token scopes (entry 2 names where they live). A second lock on the same
path map would be that rule a third time, and the switch is the wrong carrier for it: it has
neither a confirmation nor an undo, three modules ship switched off (`inventory`, `schedule`,
`waste`), and `/api/v1` is a promised surface. A path gate would have turned a tidy-up click into
a broken integration.

The line was reached in three places before it was written down:

- **Countdowns, #647 (review of #793).** The tile belongs to two modules, so its filter could not
  sit in the browser like every other tile's: with the calendar off, the five nearest countdowns
  were events, the browser dropped all five, and the flagged task behind them had never been
  sent. `getCountdowns()` merged the household switch and the member's rights into one set.
- **Reminders, #1279.** Only pantry, schedule and waste reminders respected the switch. Task,
  calendar, subscription, inventory, document, cycle and birthday reminders kept arriving for a
  module that was off, and tapping one opened a page that turned you away. Delivery and
  `GET /reminders/pending` now skip them.
- **Background jobs and mixed answers, #1660.** Measured against 2.72.0 with ten modules off:
  every module route answered 200 and wrote, by session and by token, and that was left as it is.
  What changed is the medication scheduler (it wrote doses and sent pushes with Health off), the
  prevention sync, the hourly recipe provider sync, the overview, and the birthdays that travel in
  the calendar, the overview and the calendar feed.

### How to sort the next case

1. **Did a person ask for exactly this module?** A request to the module's own path, a button
   pressed on its page or in its settings ("Sync now"), its own export, its own ICS feed: open.
   So is a follow-on entry of a person's action in another module (entry 10) - a completed task
   still books its points with Rewards off.
2. **Does the server start it by itself?** A timer, a periodic sync, a push, a notification on a
   channel: it follows the switch. Sources a run recreates clear what is pending and bring it
   back when the module is switched on again; anything a person set by hand is held back, never
   deleted (#1279).
3. **Does one answer carry several modules?** The overview, the global search, the reminder list,
   another module's rows blended into the calendar: the part that belongs to a switched-off
   module is left out. The field stays in the response with its empty value, so no `/api/v1`
   consumer trips over a missing key.

Two switches have no permission of their own: `birthdays` sits under the `calendar` right and
`recipes` under `meals`. As rights they go with their parent, as switches they stand alone - a
household with the calendar off and birthdays on keeps its birthday tile and its birthday
reminders.

Left open on purpose: the module routes, exports and the database backup, the OpenAPI document,
each module's own ICS feed, and incoming calendar, reminder and contact sync.

### Where the rule lives

- `server/services/household-modules.js`: `householdDisabledModules()` is the one reading of the
  stored value. `modulesLeftOut()` merges it with what `hiddenModulesFor()` in
  `server/authorize/modules.ts` withholds from this caller, one set for a mixed answer.
  `birthdaysSwitchedOff()` and `notBirthdayEventSql()` are for the birthday events that live in
  `calendar_events`. Not in a middleware: the path of a mixed answer names none of the modules it
  carries.
- Mixed answers: `GET /dashboard` (`server/routes/dashboard.js`, the same empty forms as a denied
  module), `getCountdowns()` in `server/services/countdowns.js`, the global search
  (`server/routes/search.js`), `GET /reminders/pending`
  (`withoutSwitchedOffModules()` in `server/services/reminder-origins.js`), and the birthday
  events wherever calendar rows are read for a list: `GET /calendar` and `/calendar/search`
  (`server/routes/calendar/read.js`), the shared reader behind `/calendar/upcoming`, the overview
  and the MCP tool `list_upcoming_events` (`birthdayFilter()` in
  `server/services/calendar-event-reader.js`, in the reader so that a caller cannot forget to
  ask), the event bucket of the global search, event countdowns, and `buildFeed()`
  (`server/services/ics-export.js`).
- Background work: delivery in `server/services/notifications.js`, the reminder syncs for pantry,
  schedule, waste, cycle, fasting, birthdays and prevention, the medication scheduler, the waste
  URL sources and the hourly recipe provider sync.
- The calendar's other layers (waste, schedule, cycle) are fetched by the page from each module's
  own route and are left out there, in the browser; the server blends only the birthdays in.
- `npm run test:disabled-module-reminders`, `npm run test:disabled-module-mixed-answers` and the
  switch tests in `npm run test:dashboard-permissions` hold it, each with the other half: the
  module's own route still answers.

### What counts as undoing it

A check of `disabled_modules` in the path guard of `server/index.js` or at the top of a module
router, which makes the switch a lock and breaks tokens for a module that is merely off. A new
timer, push or periodic sync that never asks the switch, which is #1279 again. A mixed answer
that drops the key instead of emptying the value. And treating `hidden_modules` the same way:
that one is a member tidying their own navigation and takes nothing away anywhere (#673).

---

## 12. A module gets in by the operator's choice, and stays off until somebody looked

**Installing a module from Settings is the operator's choice (`MODULES_ALLOW_WEB_INSTALL`, off
by default). A module installed that way stays off until an admin approves it in a browser
session, and that state travels with the folder. The web interface removes or replaces only
what it installed.**

Module code never runs in the Node process: `modules/<id>/` is read as data and served as
assets, so installing one is not code execution on the server. In the browser it is something
else. A module is same-origin script with the session of whoever opens it, an admin included.
Until #1671 (Settings → Modules → Add custom module, 2026-10), putting such script on the server
took filesystem access. With the feature, a foothold in an admin's browser session is enough,
an XSS or a module that is already enabled, and what it writes stays after the session ends,
after a password change and after a token is revoked. The session requirement on the routes
stops a leaked admin token, but it cannot stop that case, because that case runs inside the
session. No design closes it completely. So it is a risk the operator chose where `modules/`
is mounted, not something every installation receives with an update: the switch is a hard
gate on purpose, unlike the household switch of entry 11, which is a tidy-up and never a lock.

The three parts of the rule answer the three ways the gate could leak once it is open:

- **Off by default.** Two settings decide it, the switch and the browser session, and both
  have to be set by a person: the operator in `.env`, the Unraid template or the Portainer
  stack, the admin by signing in. An API token, and therefore the MCP bridge, installs
  nothing, deletes nothing and enables nothing; disabling by token stays, because taking code
  away is the safe direction.
- **Off until approved, and the approval lives in the folder.** Every install and every
  replace writes `approved: false` into `.yuvomi-install.json` next to the module. Enabling
  the module from a browser session rewrites it to `true` and clears the household switch;
  disabling sets the household switch first and then writes `approved: false` back, so
  `approved` means exactly "an admin has this version switched on". The state is in the
  folder and not only in the database because no backup contains `modules/`: a database
  restored from before the install, or a fresh one over a kept modules volume, must not turn
  on a module nobody looked at, must not turn off one that was approved, and must not turn
  back on one the admin switched off. The write on disable is best effort (the household
  switch alone already decides): taking code away never fails because the folder is read-only,
  and never waits for an install. It rewrites the record only when the install lock is free;
  while an install or delete holds it, the record is left as it is, because a replace landing
  between its read and its rewrite would carry the old version's source and install date into
  the new folder (which arrives with `approved: false` of its own).
  A replace resets
  the approval even from "the same" GitHub repository, since the ref is a branch or a movable
  tag and the comparison would be on a name that can change hands. A folder without the
  record was copied by hand and behaves as before: the household switch alone.
- **The web removes or replaces only what the web installed.** A hand-copied folder can be a
  working checkout with uncommitted work, and `rm -r` has no undo; a replace moves the old
  folder aside and removes it, which is the same thing with one step in between. Without the
  record, delete and replace both answer 409 `not_web_installed`: the page shows no delete
  button and asks no replace question, it says to remove the folder on the server first.

### How to sort the next case

1. **Does it put script in front of members, or take it away?** Putting it there (install,
   replace, enable) sits behind both the switch and the session. Taking it away (disable) is
   open to a token.
2. **Would a fresh database change what runs?** Then the state belongs in the folder, next to
   the code it describes, not in `sync_config`.
3. **Did the web put it there?** Only then may the web take it away or swap it out.

### Where the rule lives

- The switch: `MODULES_ALLOW_WEB_INSTALL` in `tools/installer/env-schema.js`, `.env.example`,
  `templates/yuvomi.xml`, `docs/docker-compose.portainer.yml` and the installer page; read
  once at startup by `isWebInstallEnabled()` in `server/services/module-install.js`, with the
  parse rule of the private-network opt-ins (exactly `true` or `1`). `requireWebInstall` in
  `server/routes/modules.js` answers 403 `module_web_install_disabled` before the body is
  read; `GET /modules/install/info` reports `webInstall`, and the page shows the manual way.
  The default itself is pinned: `npm run test:module-install` imports the service afresh with
  the variable unset, `yes`, `TRUE `, empty, `false` and `0` and expects the switch shut, so a
  constant in place of the environment read turns the suite red.
- The session: `requireBrowserSession` and `sessionRefusal` in `server/routes/modules.js`
  (403 `module_session_required`) on install, delete and `PATCH /:id` with `enabled: true`;
  the install and delete operations carry `x-mcp-exclude` in `server/openapi/paths/modules.js`.
- The approval: `approved: false` in the install record written by `installFilesUnlocked()`
  in `server/services/module-install.js`; `readInstallRecord()` and `writeInstallApproval()`
  in `server/services/modules.js`, where `readModule()` keeps a module with a record off until
  the record says `approved: true`, and `setModuleEnabled(id, true)` writes that. It writes
  it under the install lock (`acquireInstallLock()` in `server/services/modules.js`, the same
  lock install and delete take), so a replace cannot land between the read of the record and
  its rewrite and collect an approval meant for the version before it; while the lock is held
  enabling answers 409 `busy`, and a folder the server cannot write answers 503
  `not_writable` with no server path in the message. `setModuleEnabled(id, false)` takes the
  same lock without waiting: free, it writes `approved: false` under it; held, the household
  switch alone turns the module off and the record write is skipped with a warning in the log.
  For a module from GitHub an approval also writes the commit as `approvedCommit`. On a
  replace from the same repository, `installFilesUnlocked()` reads the commit last approved
  from the old record before staging and writes it as `previousCommit` when the incoming
  commit differs (#2064, entry 15): the base of the compare link. Neither binds the approval
  to the commit.
- The delete and the replace: `deleteModule()` and the record check in `installFilesUnlocked()`
  in `server/services/module-install.js`, 409 `not_web_installed` without a record, checked
  before the overwrite question. An unreadable record counts as none for both; `readModule()`
  reports it as an error to fix on the server.
- `npm run test:module-install` holds all of it: the switch off before the body and
  `info.webInstall`, a record over an empty database, approval written on enable and reset on
  disable and on replace from every source, enabling by token refused and by session accepted, disabling by
  token, delete and replace refused without a record (ZIP and GitHub, with and without
  overwrite). `npm run test:modules` holds the reading of the
  record, the atomic rewrite, the literal `true` and the disable that leaves the record
  untouched while the lock is held; `npm run test:installer-schema` holds the
  switch in the schema, `.env.example` and the Portainer stack; `npm run test:mcp` holds what
  the bridge lists and says about enabling.

### What counts as undoing it

A default of on. Enabling, installing or replacing by token, which hands the step that makes
code live to a long-lived secret in a script. A review state that a fresh database forgets,
which is the deny-list in `sync_config` deciding alone again. A replace that keeps the switch
because the source "is the same". And a delete or a replace that reaches a folder without an
install record.

---

## 13. Comments stay in the source and stay off the wire

> **Superseded in November 2026 by entry 20.** The web app ships built since then: the build
> minifies the bundle and keeps the reasons in the source and in the source maps it ships, so
> the comment cut at delivery time, its cutter and `test:strip-comments` are gone. What this
> entry wanted still holds: comments stay in the repository, and a stack trace from a bug report
> still points at a line in it, now through the map. The text below is kept as it was decided.

**The files under `public/` keep their comments. The server removes them from Yuvomi's own
JavaScript and CSS when it serves them, keeps the result in memory, and gives it the ETag of the
bytes it sends. There is no build step, and line numbers stay where they are.**

Yuvomi has no bundler on purpose, and its comments carry the reasons a reader needs: why a guard
exists, which measurement a value came from, which issue a branch closes. They are also most of
what goes over the wire. Measured on 2026-10-16 over `public/`: 59 % of the CSS and 41 % of the
JavaScript are comments, and after Brotli the share is larger still, because German prose packs
worse than code - JavaScript went from 2.0 to 0.9 MB, CSS from 621 to 129 KB. Critique R18
(2026-10-07) had decided to keep the comments and save on transport only; R19 measured that this
was not enough on a phone and moved the cut to delivery time, decided by Ulas on 2026-10-16.

The cut happens where it can be checked rather than where it is cheapest. A build step would put
a second copy of every file into the image and leave the operator reading code without its
reasons. Doing it per request would cost CPU on every load. So the server cuts each file once, on
its first request, and holds the result next to its Brotli version (`server/utils/static-assets.js`).
A comment is replaced by the line breaks it contained, so a stack trace from a bug report points
at the same line in the repository. Comments marked `/*!`, `@license` or `@preserve` stay, and
vendored code (`public/vendor/`, `*.min.js`) is never touched.

The risky half is JavaScript: a tokenizer that mistakes a `//` inside a regular expression for a
comment deletes code. The rule for whether a `/` starts a regular expression is the usual one for a
tokenizer without a parser, and the proof is not that rule but a comparison with a real parser on
every file that ships.

### How to sort the next case

1. **Is it our own text file under `public/`?** Then it is cut. A vendored or minified file is not.
2. **Does a new file type need it?** Add a cutter with its own proof against a real parser or the
   browser before it joins; until then it goes as it is.
3. **Does the served text differ from the file?** Then the ETag is the hash of the served text,
   and any path that serves the file itself uses the file's hash. The same ETag must mean the same
   bytes, or the service worker's revalidation keeps a stale copy.

### Where the rule lives

- `server/utils/strip-comments.js` does the cut (`stripJsComments`, `stripCssComments`).
- `server/utils/static-assets.js` (point 4 of its header) decides which files are cut, stores the
  result, compresses it, and serves it with its own ETag; `server/index.js` mounts it with the
  default `strip: true`. The over-limit path past the in-memory store serves the raw file under the
  raw file's ETag.
- `npm run test:strip-comments` compares the comments the cutter finds with acorn's (shipped with
  Node, reached with `--expose-internals` in that suite only) for every JavaScript file under
  `public/`, runs `node --check` on every result, and checks every stylesheet rule by rule.
- `npm run test:static-assets` holds the transport: same bytes on br, gzip and identity under one
  ETag, raw vendor files, raw over-limit responses under their own ETag, re-cutting a changed file.

### What counts as undoing it

Stripping comments in the repository or in a build step. Serving a cut file under the raw file's
ETag, or the other way round. Cutting vendored code. And a cutter for a new file type that ships
without a check against a real parser.

---

## 14. Cascade layers wait for the browser floor

**No `@layer` until the supported floor reaches Chrome 99, Firefox 97 and Safari 15.4; until
then the number of real `!important` declarations in `public/styles/` may only go down** (R20,
2026-10-18: the floor in [installation.md](installation.md) is Chrome 87 / Firefox 79 / Safari
14.1, which drop a layered stylesheet whole, and wrapping the current sheets in layers changed
52 of 76 measured screens; the ceiling lives in `npm run test:frontend-audit`,
"!important-Sperrklinke"; raising the floor reopens it).

> **The floor moved in November 2026** (Phase 1a of the architecture roadmap, PR #2640): Chrome
> 105, Firefox 115, Safari and iOS 15.4, so `@layer` is no longer held back by this entry.
> Nothing uses it yet; phase 4 of the roadmap introduces the layers with the stylesheet rework.
> The `!important` ratchet stays until then.

---

## 15. No index of modules until a module can be held to what was reviewed

**Yuvomi keeps no list of third-party modules, neither in this repository nor in the app.
Authors set the GitHub topic `yuvomi-module`, and [MODULES.md](../MODULES.md) points to that
topic with the note that nothing found there is tested or recommended** (D#746, #1671; decided
by Ulas on 2026-10-18).

A list the maintainer keeps reads as a recommendation, and nothing in Yuvomi lets the maintainer give one.
A module is same-origin script with the session of every member who opens it (entry 12): there
is no permission model a manifest could declare and the server could enforce, and no sandbox.
And what gets installed is a movable ref, a branch or a tag, not the commit somebody read, so
a module reviewed today can be something else after its next push. Once #1671 put an install
one step away from a link, an entry in a list became an install path. Projects without a
sandbox land in the same place: Paperless-ngx keeps "Related Projects" in its wiki with a
note that it does not endorse them, Immich has the community-run awesome-immich. Obsidian's
manual review of its plugin directory could not keep up, and VS Code extensions were hit by
GlassWorm through malicious updates to extensions that had already been accepted.

### Where the rule lives

- [MODULES.md](../MODULES.md), "Finding Modules", with the topic link and the disclaimer, and
  the topic hint under "Preparing a module for installation".
- No index file in the repository, no list of modules in the app, and no built-in source in
  Settings -> Modules -> Add custom module: the admin pastes an address they chose.
- What makes the admin's own review easier instead (#2064): Details in Active modules show
  the commit that was installed, linked to it on GitHub, and after a replace from the same
  repository a link to GitHub's compare view from the commit last approved to the new one. That
  shows the commit; it does not bind the approval to it, so it is not the second condition
  below.

### What would reopen it

All three of these, not one of them: a permission model in the manifest that the server
enforces (the `/api/v1` scopes a module declares, and nothing beyond them), an approval bound
to a commit SHA instead of a ref, so that an update needs a new approval, and a second
reviewer besides the maintainer. Only then is a list pinned to reviewed SHAs worth discussing.
A community-run list linked from MODULES.md is not undoing this decision; a list in this
repository or in the app, curated or not, is.

---

## 16. A tile on the overview is as tall as its data

**From tablet width up, every tile on the overview takes the height of what it shows: the rows
its data gives, at most as many as its chosen size allows, plus its header and padding; an empty
tile is one line. The grid packs densely in fine tracks, and only a hole is closed by a
neighbour: empty space with a tile below it, or the end of a column that stops more than one tile
gap short of the others** (DW-P1-3, critique of the overview widgets 2026-10-26, decided by Ulas on
2026-10-26 as option b, written down 2026-10-27; this revises R10 L9 and R21 D5; the column end
added after F9 on 2026-10-27).

The grid had been closed against holes twice before: R10 L9 let a tile grow into the rest of its
row, R21 D5 into the cell below it ("no hole - right, then down"). Both stretched a tile to the size
of its grid cells, and a grid row was as tall as its tallest tile. Measured with every tile shown,
19 % of the card area at 1440px and 27 % at 1920px was blank card below the last line of content -
the empty waste tile 629 of 759px, the shift plan 608 of 759px. Four ways were weighed: (a) let the
browser pack masonry-style with `grid-lanes` - no major browser ships it, and the fallback brings
the holes of R21 D5 back; (b) take each tile's height from its data before drawing; (c) measure
each tile after drawing and set its span in JavaScript - exact, but a layout read after every
build, against the work on return speed; (d) leave it. (b) was chosen: the height comes from the
same source as the content, the same in every browser, and the skeleton and the layout hint know
it before the data arrives.

### Where the rule lives

- `contentSpanRows` and `TILE_GEOMETRY` in `public/utils/dashboard-widgets.ts`: rows times row
  height plus header and padding, in tracks of `--dashboard-row-unit` (4px). Each renderer under
  `public/pages/dashboard/` describes its content as a function of size (`tileSpanAttrs`,
  `TILE_PARTS` for tiles that are not lists) and writes `data-span-rows`; `dashboard.css` turns
  `--tile-rows` into the span. A row in a tile has one fixed height from tablet width up, so its
  title stays on one line there.
- `fillGridSpans`: dense packing with one deviation (a wide tile that fits in several places
  almost equally early - at most one tile gap, `GRID_END_SLACK` - takes the one with the smallest
  hole above it, `packGrid`, and keeps that column), then the weather grows into free width, a hole
  is filled from above, what is still a hole by a neighbour growing sideways (right or left), and a
  column end longer than one tile gap by its last tile growing down. Customize shows the same grid,
  filled height as a dashed slot; filled width has no slot, because the content runs across it.
- Why the column end counts (F9, found 2026-10-27 in the first build): with only "a tile below it"
  as a hole, the weather took a place 8px earlier in columns 2-3, every later wide tile followed it,
  and column 1 stood empty for 536px beside three tiles in the demo household at 1440px (588px for
  a child). The hole count reported zero. `gridHoleCount` now counts a column end beyond one tile
  gap.
- Height becomes content (U14, decided by Ulas on 2026-10-27, option b of the open question after
  the first build): a list tile that gets more height while filling shows further rows it already
  loaded (the server sends the supply for the tallest size, the size shows fewer), whole rows only,
  and "+N more" counts down or goes. Without more data the space stays empty. The renderer carries
  those rows hidden (`data-fill-row`) and says how many tracks it would need with one, two ... more
  (`data-fill-steps`, same `contentSpanRows`); `applyRowFill` shows as many as fit after packing
  (`fillRowCount`). The span stays the one of the chosen size, so the extra rows never feed back into
  the packing, and nothing is measured. Weighed against it: (a) accept the empty space, (c) let a
  later narrow tile move ahead of a wide one - fewer gaps, but the order would no longer be the
  ranking. The overview loads eight birthdays and five expense categories for this, both already
  sorted or grouped in one query. Tasks and expiring food keep their limit because the Today sheet
  reads the same list or constant, notes because their preview has a contract test; countdowns keep
  theirs for now (no measured stretch needed it).
- `npm run test:dashboard` ("U1 b", "F9", "U14") holds the equivalence with the data rows, the measurements
  against `dashboard.css`, no hole and no empty column end in the demo household at two, three and
  four columns, fewer than 5 % of 3000 random grids with a hole, and that filling never moves a
  tile.

### What counts as undoing it

A tile that gets height its content does not have in the normal grid when no hole needs it -
stretching rows to their tallest tile, a fixed height per size, filling a column end that stops
within one tile gap of the others. A column left empty beside full ones. A tile whose height is measured
after drawing instead of taken from its data. And a tile on the overview that does not report its
height. Extra rows that change a tile's span, trigger a second packing pass or are fitted by
measuring, a tile with loaded rows that leaves its filled height blank, and a second fill
mechanism beside the one all lists share.

## 17. The two week grids share one build: own port, head that folds

**The calendar and the shift schedule are built the same way: the page is capped, the view
scrolls in its own port, the period stepper and the view switch stand in the module head, and the
head folds by class while the view scrolls. Neither module lets the page itself scroll** (decided
for what was then one time grid in both modules, see the update below: R24
S7-F1, decided by Ulas on 2026-10-28; this takes back R22 D6 "the page scrolls, not a box in
it" for the shift schedule).

R22 D6 put the shift overview on the calendar's grid (#2034 thread, critique a3 "two week
grids") and took it out of a 70vh box, because the head above that box never docked and the
grid began at y 315 on a phone. The answer then was to let the page scroll: the head docked by a
negative `top`, and a sticky content row carried the stepper, the view switch, the people and the
day heads underneath it. Two rounds later the same question came back from the other side
(critique G1-Schichtplan-P2-1/P3-3, R24): aligning to the current hour scrolled the page, so the
head was docked before anyone touched it, the period stood in a content row while calendar and
budget carry it in the head, and the title of a running shift had to be pushed below the sticky
edge by script because `position: sticky` stuck to the horizontal scroller. Three options were
weighed: (a) keep the content row - no rebuild, but a second place for the period; (b) the
stepper in the head only from 1024px - the calendar's head on desktop, but two layouts of the same
tools; (c) the calendar's build in every width. (c) was chosen: one head pattern for both week
grids, and the problem D6 solved - a head that never moved - is solved by the head that folds.

### Where the rule lives

- `public/styles/schedule.css` caps `.schedule-page` (`overflow: hidden`); the schedule's head is the module toolbar
  `.sv-head` (`public/pages/schedule/index.ts`, `headHtml()`) with the view switch, the period stepper, the people and
  the menu, and every view scrolls in `.schedule-content.page-scrollport`.
- `scrollGridToNow()` in `public/utils/time-grid.ts` aligns the calendar's grid to the current hour, from the earliest
  block in the morning, without counting the area behind the tab bar.
- `npm run test:schedule` ("Kopf: Personenwahl kompakt", "R24 S7b: scrollGridToNow rechnet ohne die verdeckte
  Tab-Leiste", "R24 S7b: ein kurzer Reiter braucht keinen Nachlauf") and `npm run test:calendar` ("R24 G1 P1-1").

### Update: the schedule's week is no longer a time grid

The schedule's Week view is a roster (people by days) and only its Day view offers a timeline, with its own hour labels
(`hourAxisText()`) and one day at a time; there is nothing to align to the current hour, so `scrollGridToNow` is now
the calendar's alone, and the schedule takes only the day head from `public/utils/time-grid.ts`. What this decision
settled about the **head** is unchanged for both modules: the page is capped, the view scrolls in its own port, and
the period stepper and view switch stand in the module head, never in a sticky row of the content.

### What counts as undoing it

The page scrolling through the hours of either grid again; a period stepper or view switch of a
week grid placed in a sticky content row instead of the head; a second alignment rule beside
`scrollGridToNow`; a shift title pinned by script instead of `position: sticky` in the port; a
head that is docked or folded by the alignment rather than by the user's scroll.

---

## 18. A native client is a client, not a second app

**Anything native lives outside this repository and talks only to `/api/v1`. The web app stays the
complete product, and no server feature exists for one platform alone.**

The question came up as a Flutter app beside the web app (#255), as a bridge to Apple Health (#639)
and as tapping an NFC tag (#914), and the answer came out the same each time: the API is the
contract, the bridge is a client. A native iOS client is that shape at full size. It is allowed to be
useful without being complete, so a new feature is never owed twice, and it can go away without
taking anything with it.

What this rules out on the server is the slow version of a second app: a route only the client can
use, a field shaped for one screen, or a credential with powers the web app does not have. A
signed-in device is a person on their own device, with less reach than a browser session rather than
more. Its device credential expires after 90 days without use, like a session, ends with the same
acts that end a session, cannot issue another credential, cannot pass `requireAdmin` and reaches
only an allowlist of `/api/v1/auth`, so a lost phone never reaches the running of the household or
the account itself. An administrator can sign a member out of all devices, but not see which devices
they use or when ([entry 1](#1-privacy-beats-admin-convenience)). Platform is a value in a field, not
a code path.

**The client contract only grows.** `client_api` states what a server can do at the least: it keeps
a new app away from an old server, and it does nothing for an old app talking to a server that took
something away. So an operation in `CLIENT_OPERATIONS`, a required field of one of its 2xx responses
or a value of one of their enums is removed or given a new meaning only once the current app release
(TestFlight or App Store) no longer uses it, and the server PR names that app version. Adding is
deliberate too: an installed app shows a new enum value as an unknown value, so the recorded list
moves in the same PR as the value.

A field added to one of these responses stays optional, even when the server always sends it.
`client_api` does not move for an extension, so an app built against the newer spec still talks to
older servers, and a new required field makes its decoder fail there (`familyStatuses` in v2.98.0,
yuvomi-ios#59). Required is allowed only inside a field that is itself new and optional, because an
older server leaves out the whole field. The recorded list therefore holds the optional fields too.

### Where the rule lives

- `server/auth/routes/devices.ts` (`POST /api/v1/auth/devices`), `server/auth/tokens.ts`
  (`DEVICE_AUTH_ROUTES`) and `server/auth/require-auth.ts` (`requireAuth`), where a
  device becomes a member whatever the person's role.
- `apiTokenUsableSql()`: the one place that says when a credential still counts.
- `invalidateUserSessions()`: the one way a session ends also ends the devices.
- `test:signed-in-devices`.
- `test:openapi-client-contract`: `test/openapi-client-contract.json` records the operations,
  required fields and enum values of the client's 2xx responses; anything that disappears or appears
  turns it red.

### What would reopen it

A need that cannot be met through `/api/v1` at all. A hosted push relay does not reopen this entry;
it is a decision about running a service, and it is made in its own thread. Admin features in a
native client do not reopen it either: each one opens with a fresh sign-in, not by widening what a
device can do on its own.

---

## 19. A revoked module goes quiet, it is not cleared away

**When a member's permission for a module is `none`, nothing the server sends or serves without
being asked in that moment reaches them from that module: no push, no channel message, no feed
content. What is held back is skipped, never deleted, and arrives again once the permission is
given back. `read` is not a lock, and an admin is never affected.**

A member permission is an administrative decision about one person, and it can be reversed. The
route gate in `server/index.js` covers everything a request asks for under `/api/v1`, but not what
the server does on its own or what sits outside that path, and revoking a right leaves reminder rows
and feed tokens in place. Deleting them on revoke would only hold at the write side, a role profile
hits many members at once, and giving the right back would restore nothing. A feed answers 200 with
an empty calendar rather than 404, because calendar apps report a failing subscription or drop it.

The same line was reached three times:

- **Delivery, #1289.** Web Push and the channels never asked the recipient's permissions; a member
  with `tasks: none` lost the toast but kept the task title on their phone. The rows now stay
  pending and go out after the permission is back.
- **Medication scheduler, #2602.** It sends without `reminders` rows and asks the same recipient
  verdict.
- **ICS feeds, #2615.** A member with `calendar: none` kept every household event in their personal
  feed, other members' private ones included. All six user feeds now answer an empty calendar under
  the same headers.

This is the member axis only. The household switch (entry 11) stays open for each module's own
feed, and token scopes belong to a request, which a delivery run or a feed poll is not. A member
handing somebody a snapshot - the shopping list by mail (#944) - is that member's act, not the
server's, and the recipient's own permission is not asked there.

### Where the rule lives

- `authorize(actor, 'receive', { module })` in `server/authorize/` (phase 2 B2), with the actor
  from `actorForUser()`: `resolvePermissions()` -> `buildSessionModuleAccess()`, the same
  resolution `req.sessionModuleAccess` takes; only `none` refuses, no token scopes, and an owner
  that does not resolve has no actor and receives nothing. Since phase 2
  `actorForUser()` classifies a display account and a split guest as the request path does: a
  guest receives from no module, a display only from its scope card (never more than its matrix
  rights), and `mayReceiveFeed()` gives a display no feed at all; a failed lookup closes. Until B2 this was a helper of its own
  in `server/services/reminder-origins.js`; phase 2 B9 removed it.
- `ORIGIN_MODULE` and `FEED_MODULE` next to it, the one map per kind of output;
  `withoutModulesDeniedToRecipient()` for the delivery in `server/services/notifications.js`,
  `feedModuleDenied()` for the feeds in `server/index.js`, `emptyFeed()` in
  `server/services/ics-export.js` for the empty answer.
- `npm run test:denied-module-reminders` and `npm run test:denied-module-feeds`, each with the
  counter cases `read`, admin and role profile, and a guard that every map value is a key of
  `PERMISSION_MODULES`.

### What would reopen it

A permission model with a per-row axis for feeds (a member allowed some calendars and not others),
which would make "empty" too coarse. Not a request to clear feed tokens on revoke: that is the write
side again.

---

## 20. A build step, and what it may not take away

**The web app ships built: Vite turns `public/` into `dist/`, the server serves `dist/`, and
the release carries two attested artifacts, the container image and the `dist` tarball. The
build may change how the bytes are packed, never what the project promised about them: no
runtime CDN, no telemetry, third-party code pinned and listed, markup built as DOM, and a build
that anyone can repeat from the source tarball and compare byte for byte.**

For two years the rule was "no frameworks, no build tools", and it did its job: it kept a
one-person project readable and kept every dependency decision visible. It also named the means
rather than the ends. By autumn 2026 the means were in the way: `index.html` carried 128 hand-kept
`modulepreload` lines, the service worker a hand-kept list of 368 paths that changed in 268 commits
over 90 days, the server stripped comments at delivery time to keep the transport bearable, and
the cold start of the calendar loaded 226 files. The architecture review of 7 and 8 November 2026
(decisions 3, 10 and 12 of the internal architecture roadmap) separated the two: a build is a tool,
the guarantees are the promise.
Measured on the first built release: 0 preload lines, the precache from the manifest, 103 files to
the calendar's first paint instead of 226, median largest contentful paint on a slow connection
2.9 s instead of 5.6 s, and no change on screen.

What the build may not take away is written down as the five guarantees in CONTRIBUTING.md
("Hard Constraints"), and each has a guard rather than a sentence. The three facades `/api.js`,
`/i18n.js` and `/utils/html.js` keep their paths, because third-party modules import them
(MODULES.md); everything else ships hashed. The build is reproducible: two builds of the same
source give the same bytes, the build in the checkout equals a build from `git archive`, and the
release attestation covers the tarball that results. The source stays in `public/`, plain and
commented, and the source maps ship, so an operator reading the delivered code reads the reasons
too.

### How to sort the next case

1. **Does it change what the browser loads from where?** A CDN, a font service, an update ping
   with an identifier: no, whatever it saves. Guarantee 1 and 2.
2. **Does it add third-party code to the browser?** An issue first, then an exact pin, the
   `IMPORTED_PACKAGES` list and the notices file. Code that must keep an address of its own
   (a worker or a classic script loaded by URL) is not bundled but copied from the npm package
   by the build: an entry in `PACKAGE_COPIES` (`scripts/build/static-files.ts`), the
   `COPIED_PACKAGES` list, and the same pin and notices. A file copied into the repository by
   hand is the old path and is not extended.
3. **Does it change how markup is made?** `insertAdjacentHTML`, `replaceChildren()`, the DOM
   API and `esc()`; no virtual DOM, no component framework. A renderer that writes to the real
   DOM (phase 3 of the roadmap considers lit-html) is a question for that phase, not a loophole
   in this entry.
4. **Does it put a path, a time or a random value into `dist/`?** Then the attestation signs
   something nobody can rebuild. Fix it before it ships.

### Where the rule lives

- `vite.config.ts` and `scripts/build/` (copy list, service worker, notices, dev proxy);
  `server/utils/frontend-dir.js` refuses to start without `dist/index.html` and `dist/sw.js`.
- `scripts/check-build-determinism.mjs` on every pull request; `.github/workflows/release-assets.yml`
  builds the tarball in a job without a token and attests it in a second job.
- `npm run test:module-facades` (the three facades and the MODULES.md example),
  `npm run test:vendor-policy` (exact pins, `IMPORTED_PACKAGES`, `COPIED_PACKAGES`, notices),
  `npm run test:static-copy-list` and `npm run test:sw-precache` (every shipped file is reached
  or named), `npm run test:dist-css` (no declaration lost in minification),
  `npm run test:frontend-audit` (no `innerHTML` assignment).

### What counts as undoing it

A runtime load from another host. A dependency with a caret. A fourth facade added without a
MODULES.md entry, or one of the three renamed. A build whose output depends on the machine that
ran it. Committing `dist/`. And a second copy of the source in the image: `public/` stays the
one place the code is written.

---

## 21. The Node floor follows the LTS calendar

**Yuvomi runs on Node.js 24.12 or newer and on 26 (`engines.node` in `package.json`,
`^24.12.0 || >=26.0.0`); the container image stays on the older of the two supported lines, and
the floor moves at most once a year, when the next even line is in active LTS and the older one
is six months from its end. The floor is also what the test suite and the type checker run on, so
nothing in the repository needs a flag or a transpiler to start.**

The floor was Node 22 until November 2026 (entry 18 of this page kept the native client on a
runtime this project does not install; this one is about the runtime it does). Two things made
24.12 the line: `node:sqlite` left its flag there, which removed `--experimental-sqlite` from 300
script lines and 155 test headers, and type stripping became stable, which lets the build scripts
and later the server run TypeScript as written. A floor below that would have meant two
code paths. A floor above it would have dropped the LTS line every NAS image and YunoHost ship
with. The decision is in the architecture roadmap (decision 1) and in section B of the
internal phase plan.

### How to sort the next case

1. **Is the older supported line within six months of its end of life, and is the next even
   line in active LTS?** Then raise the floor to the newer line's first version that has what the
   code needs, announce it one release ahead and ship it in a foundation release. Otherwise wait.
2. **Does a feature need a newer Node than the floor?** Then it waits for the floor, or it ships
   behind a runtime check with the older behaviour kept. A flag on the command line is not a
   third option: a bare-metal install does not pass flags.
3. **Does a dependency raise its own floor?** The dependency waits, not the project.

### Where the rule lives

- `package.json` `engines.node`, read at start by `server/utils/node-runtime.js`, which prints
  the supported range and exits on an older Node; `.nvmrc` names the floor for local work.
- `.github/workflows/ci.yml` runs the tests on both lines (24.x and 26.x), the type check on the
  floor; the `Dockerfile` base image is the older line.
- `npm run test:node-runtime` holds the check and its message; `npm run test:tsc-baseline` runs
  the TypeScript scripts natively, which only works on the floor or newer.

### What would reopen it

An even Node line that drops `node:sqlite`, type stripping or Node-API 10 (the database driver),
or an LTS schedule that stops being yearly. A request to support an odd-numbered line is not a
reopening: odd lines are never LTS and never supported here.

---

## 22. If ever hosted, then without the operator holding the key

**Yuvomi is self-hosted and offers no hosting service. Should one ever exist, from the project
or from anyone else, it must work without the operator being able to read a household's data:
the key stays with the household. Nothing is built for that today, and nothing may be built that
rules it out: no shortcut across households, no server-side feature that needs the plaintext of
every household at once.**

The question comes up in every second thread about adoption ("could you just host it?"), and
the answer has always been the same for the same reason. A household planner holds a family's
calendar, health notes, documents and money. Self-hosting is not a preference here but the
mechanism that keeps the operator and the reader the same person. A hosted Yuvomi would separate
them, and then the only acceptable design is one where the operator cannot read what they host.
That is a hard design (search, reminders, feeds and the MCP interface all read data on the
server), which is exactly why it is written down before anyone starts: it is a condition, not a
feature. The decision is from the architecture review of 8 November 2026 (roadmap decision 13);
the database already encrypts at rest per installation (SQLCipher), which is the shape such a
design would build on.

### How to sort the next case

1. **A request to host Yuvomi, as a service or a demo with real households?** The answer is the
   rule above: not without a design in which the operator holds no key. A public demo with seed
   data is not hosting.
2. **A feature that reads across households on one server?** There is one household per
   database by design; a feature that needs more than one at once is building the thing this
   entry forbids.
3. **An operator convenience that needs the plaintext key on the server beyond what SQLCipher
   needs to open the database?** It conflicts with the direction and needs a thread before any
   code.

### Where the rule lives

- [SCOPE.md](SCOPE.md) says there is no hosting service; this entry says what one would have to
  look like. One encrypted SQLite file per household (`server/db.js`, `DB_ENCRYPTION_KEY`), no
  table and no route that spans households.
- There is no code for hosting, and there is no test for an absence. The guard is this page: a
  pull request that adds a cross-household table or a server-held key store cites this entry or
  reopens it.

### What would reopen it

A credible design for end-to-end encrypted hosting, with search and reminders solved, discussed
in a thread of its own. Not a request for a hosted plan, however often it comes.

---

## 23. A budget month may start on payday, and changing that day rewrites nothing

**The household picks one start day (1 to 28, default 1) and every reader of "budget month"
asks one helper which days `YYYY-MM` covers. Nothing stored depends on the day, so changing it
recomputes and reverses without loss.**

Discussions #1481 and #2039 asked for a month that runs from payday to payday (#2063).

- **Naming.** A period is named by its start day: with 1 to 15 it carries the month it starts in,
  with 16 to 28 the month it ends in. #1481 (27 Sep - 26 Oct, "October") and #2039 (6 Oct - 5 Nov,
  "October") both come out as their threads expect. Naming it after the month that holds most of
  its days was rejected: from day 16 two periods in a row would both be "March" and every year
  would skip February. The date range stands next to the name whenever it is not the calendar month.
- **Recompute, do not keep.** Category limits and the savings goal are one amount per category with
  no month of their own, so they simply apply to the new periods. Month comparisons and past months
  are regrouped. A stored history of start days would be a second definition of the month.
- **The running period turns on the household's day.** Off the calendar month, a request without a
  month takes the household time zone's day.
- **Calendar facts stay calendar facts.** Booking dates, a loan's first month and due day and a
  subscription's payment date are not rewritten; only the month they are listed under changes. The
  loan contract, the dates of a recurring series, housekeeping, allowances and the monthly subscription
  budget keep counting calendar months.
- **A loan without a due day counts in budget months.** It knows a month and no day, so its installment
  belongs to the budget month of the same name and is booked there: today while that month runs, a day
  inside it once it is over. Paid ahead of its month it is dated today, like any advance payment.
- **The server says which days it summed.** `period` in the summary and the plan is what the page shows
  beside the name, so a page left open across a change of the day never names other days than its figures.

### Where the rule lives

- `public/shared/budget-period.ts`, the only place that turns a month into days, for server and
  client. `server/services/budget-month-start.js` reads the household's setting
  (`budget_month_start`, admin only, `server/settings/registry.ts`).
- `npm run test:budget-month-start`.

### What would reopen it

Households that need closed months frozen as they were after moving the day, or a start day per
member or per account.

---

## 24. A tile on the overview has one of four sizes

**The size of a tile is picked from a fixed set - Small, Wide, Tall and Square - and there is no
corner to drag it to any size. The size is the upper limit; the height below it comes from the
tile's data (entry 16).**

The question came up twice, from two directions:

- **[PR #456](https://github.com/ulsklyc/yuvomi/pull/456), closed on 15 August 2026.** It added more sizes to the picker. The picker had gone the
  opposite way in the meantime: many size choices times many widgets turn Customize into a series of
  small decisions, for something a family is meant to set once.
- **[D#966](https://github.com/ulsklyc/yuvomi/discussions/966), closed on 26 December 2026.** It asked for a corner to drag, so that the tasks
  tile ends level with the bottom row. Entry 16 had changed the ground since: a tile is as tall as
  what it shows, tiles pack below one another, and a neighbour closes a gap that would still open
  up. A height dragged by hand would work against that. An earlier answer in the thread leaned
  towards more shapes in the picker; the closing one settled on the fixed set.

PR #456 argued that self-hosting is about control, so the ceiling should sit higher than in a hosted
product, and D#966 weighed that argument again. What stays free is which tiles are shown, their order
(dragged by the grip in Customize) and the size of each from the set.

### Where the rule lives

- `WIDGET_SIZE_PRESETS` in `public/utils/dashboard-widgets.ts` holds the four sizes, and Customize
  offers exactly these. `nearestPreset()` maps every other stored size onto one of them.
- The server still accepts sixteen sizes, `1x1` to `4x4` (`VALID_WIDGET_SIZES` in
  `server/settings/values.ts`), so that a layout stored by an older version stays valid. That list
  is not an offer.
- `npm run test:dashboard-clarity` holds the four values and their names.

### What would reopen it

An arrangement on a current version that the four sizes cannot reach, shown with a screenshot and
the sizes picked. The wish for more control alone has been weighed in both threads.

---

## 25. A module gets two functions from the app, handed to it

**The app hands every entry of a third-party module a frozen object, `app`, with `navigate` and
`showToast`. The global `window.yuvomi` keeps these two for modules that also run on older
versions; everything else on it is internal and goes away after 90 days' notice.**

The global was never decided as an interface. The router put its functions there for its own pages,
and modules found them. When the build closed every import but the three facades (entry 20), it
became the only way to a toast or to another page, and nothing said so. By December 2026 the app's
own code had stopped reading it, which left the question of what it promises to everyone else.

Measured on 28 December 2026 in the 18 public repositories with a `module.json`: five use the
global, and all five use only `showToast` or `navigate`. The other 17 functions switch parts of the
app (the order of the navigation, the session, the theme) and appear in none of them. Modules in
private use cannot be seen, which is why the 17 leave with notice instead of at once.

Three other shapes were weighed:

- **A fourth facade to import.** On a version without that file the import fails and the module does
  not load at all. Yuvomi does not check versions before it loads a module (MODULES.md,
  "Compatibility Across Yuvomi Releases"), so a module has to be able to ask, and a missing field can
  be asked for.
- **The global alone, with a documented core.** It cannot know who calls. The object can: it ties a
  toast to the module it was handed to, so a late success stays out of the next one.
- **Promising all 19.** It would bind the router to its own switches for as long as modules exist.

This is a contract, not a barrier: a module runs with the session of the member who opens it
(entry 12), and no shape of this object changes that.

### Where the rule lives

- `public/shell/module-app.ts`: `moduleApp()` builds the object, `moduleGlobal()` the global, and one
  constant holds the day the 17 leave.
- [MODULES.md](../MODULES.md), "Talking To The App", is the promise to authors.
- `npm run test:shell-slots` holds the names, the warning and the day: it compares the day with the
  release dates in the CHANGELOG, so the release that must no longer carry the 17 is red with them.
  `npm run test:extension-widgets`, `npm run test:settings-loading-browser` and
  `npm run test:router-shell-browser` hold the three entries.
- Lint `SHELL-GLOBAL` keeps the app's own code off the global.

### What would reopen it

A module that needs a third function, named in an issue with what it does and where it gets stuck.
The object can grow by a name; it does not grow in advance.
