/**
 * The source files of the pages, for suites that read every page (phase 4, B4, decision E1).
 *
 * A page is `public/pages/<module>.js` or, once cut, the folder `public/pages/<module>/` with
 * `index.ts` as its one entry and private parts next to it. A suite that lists the directory
 * with `readdirSync()` and keeps the `.js` files sees the flat pages only; a folder page would
 * drop out of its guard without an error. `pageSourceFiles()` lists both forms, recursively,
 * and test:page-folders keeps every suite on it.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PAGES_DIR = fileURLToPath(new URL('../public/pages/', import.meta.url));

/**
 * Every `.js` and `.ts` file under the pages directory, as a path relative to it with `/`
 * separators (`budget.js`, `notes/index.ts`, `notes/grid.ts`), sorted. The result works with
 * `new URL(file, pagesDirUrl)`, `join(PAGES_DIR, file)` and `../public/pages/${file}` alike.
 * @param {string} [dir]
 * @returns {string[]}
 */
export function pageSourceFiles(dir = PAGES_DIR) {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((file) => file.split('\\').join('/'))
    .filter((file) => /\.(js|ts)$/.test(file))
    .sort();
}

/**
 * The entry of each page: `<module>.js` at the top or `<module>/index.ts`, sorted. These are the
 * files the router loads (`import.meta.glob` in public/router.js).
 * @param {string} [dir]
 * @returns {string[]}
 */
export function pageEntries(dir = PAGES_DIR) {
  return pageSourceFiles(dir).filter((file) => /^[^/]+\.js$/.test(file) || /^[^/]+\/index\.ts$/.test(file));
}

/**
 * The modules that stand in both forms, `<module>.js` and `<module>/index.ts`: the router would
 * load one of the two by the route table and the other would be dead code that its guards still
 * read. Sorted module names, empty when every module has one form.
 * @param {string} [dir]
 * @returns {string[]}
 */
export function pagesInBothForms(dir = PAGES_DIR) {
  const entries = pageEntries(dir);
  const flat = new Set(entries.filter((file) => !file.includes('/')).map((file) => file.slice(0, -'.js'.length)));
  return entries.filter((file) => file.includes('/')).map((file) => file.split('/')[0]).filter((name) => flat.has(name)).sort();
}

/**
 * The source of one page as one text: `<module>.js`, or every file of the folder
 * `<module>/` joined in sorted order. Suites that read the page as text keep reading the
 * whole page after it is cut into a folder (phase 4, C, step 2 of a page).
 * @param {string} module
 * @param {string} [dir]
 * @returns {string}
 */
export function pageSource(module, dir = PAGES_DIR) {
  // TRANSITIONAL (tasks PR 3 removes it): the page as the text readers knew it.
  if (module === 'tasks' && dir === PAGES_DIR) return tasksSource();
  // TRANSITIONAL (rewards PR 3 removes it): the page as the text readers knew it.
  if (module === 'rewards' && dir === PAGES_DIR) return rewardsSource();
  // TRANSITIONAL (birthdays PR 3 removes it): the page as the text readers knew it.
  if (module === 'birthdays' && dir === PAGES_DIR) return birthdaysSource();
  const flat = join(dir, `${module}.js`);
  if (existsSync(flat)) return readFileSync(flat, 'utf8');
  return pageSourceFiles(join(dir, module)).map((file) => readFileSync(join(dir, module, file), 'utf8')).join('\n');
}

/**
 * TRANSITIONAL: the overview as the suites that read render() knew it. The overview's own suites
 * no longer read it (phase 4 C3); it stays for the spelling blocks of the suites whose fate falls
 * with another file (detail-view, frontend-audit, household-zone-hint, motion, start-handoff,
 * wall-timer, see test/text-reader-inventory.json) and goes with the last of them. render() now builds through a session object `ses`
 * and feature modules under `dashboard/session/`; this view drops the `ses.` prefix and puts the
 * build files first in build order and writes the installed functions as declarations again, so a reader that looks for `data.schedule = undefined;` or
 * slices between two functions of the build still finds the code it checks.
 * @returns {string}
 */
export function overviewBuildSource() {
  const dir = join(PAGES_DIR, 'dashboard');
  const first = ['index.ts', 'session/start.ts', 'session/slices.ts', 'session/config.ts', 'session/grid.ts', 'session/customize.ts', 'session/draw.ts', 'session/refresh.ts'];
  const rest = pageSourceFiles(dir).filter((file) => !first.includes(file));
  return [...first, ...rest].map((file) => {
    const text = readFileSync(join(dir, file), 'utf8');
    // An installed function ends in `  };`, a function in render() ended in `  }`.
    return file.startsWith('session/') ? text.replace(/^ {2}\};$/gm, '  }') : text;
  }).join('\n').replace(/\bses\./g, '')
    // `f = async function f(` was `async function f(` inside render().
    .replace(/^(\s*)([\w$]+) = (async )?function \2\(/gm, '$1$3function $2(')
    // `{ user: user }` was the shorthand `{ user }`.
    .replace(/\b([\w$]+): \1(?=[,\s}])/g, '$1');
}

/**
 * The part of the overview's render() that runs before its first await. render() calls phase1()
 * synchronously before it awaits phase2(); this returns phase1() as it reads in overviewBuildSource().
 * Throws when that order changes, so a reader never measures the wrong slice.
 */
export function overviewSyncPart() {
  const src = overviewBuildSource();
  const render = src.slice(src.indexOf('export async function render('));
  const call = render.indexOf('phase1(ses)');
  if (call < 0 || call > render.indexOf('await ')) throw new Error('render() no longer calls phase1() before its first await');
  const start = src.indexOf('export function phase1(');
  const part = src.slice(start, src.indexOf('export async function phase2(', start));
  if (start < 0 || part.includes('await ')) throw new Error('phase1() is missing or awaits');
  return part;
}

/**
 * The parts of the calendar page in the order their code stood in calendar.js before the cut
 * (phase 4 C5): a reader that slices between two neighbouring functions still finds them in
 * this order. A part that is missing here throws in calendarSource().
 */
export const CALENDAR_PART_ORDER = [
  'constants.ts', 'icon-picker.ts', 'colors.ts', 'state.ts', 'dates.ts', 'filters-model.ts', 'time-text.ts', 'bands.ts',
  'day-items.ts', 'data.ts', 'index.ts', 'toolbar.ts', 'period-title.ts', 'navigation.ts', 'views/dispatch.ts',
  'views/month-fit.ts', 'views/period-swipe.ts', 'views/month.ts', 'views/month-keys.ts', 'views/month-list.ts',
  'page-listeners.ts', 'overlays.ts', 'views/week.ts', 'views/time-grid.ts', 'views/day.ts', 'sidebar.ts',
  'views/agenda.ts', 'filters-sheet.ts', 'local-calendars.ts', 'search.ts', 'test-hooks.ts', 'detail.ts',
  'reminders.ts', 'sync-targets.ts', 'event-form.ts', 'series-scope.ts', 'event-save.ts', 'event-delete.ts',
];

/**
 * TRANSITIONAL: the calendar page as the suites that read it as one file knew it. Since the cut
 * (phase 4 C5) the module variables that the parts reassign are fields of `calState`, and two
 * calls against the layers run through `calHooks` (calendar/state.ts); this view drops both
 * prefixes and the `export` the cut added, and joins the parts in CALENDAR_PART_ORDER, so a reader that looks for
 * `_monthCollapsed = true` or slices between two neighbouring functions still finds the code it
 * checks. With `part` (`views/week.ts`) it reads that one file the same way. The readers whose
 * fate was the calendar folder are gone (C, step 3); the view stays for test-calendar.js and
 * test-motion.js, whose blocks fall with calendar.css and layout.css, and goes with their last one.
 * @param {string} [part]
 * @returns {string}
 */
export function calendarSource(part) {
  const dir = join(PAGES_DIR, 'calendar');
  const files = pageSourceFiles(dir);
  const missing = files.filter((file) => !CALENDAR_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`calendarSource: parts without a place in CALENDAR_PART_ORDER: ${missing.join(', ')}`);
  const names = part ? [part] : CALENDAR_PART_ORDER;
  return names.map((file) => readFileSync(join(dir, file), 'utf8')).join('\n')
    .replace(/\bcal(?:State|Hooks)\./g, '')
    // `export` that the cut put in front of a definition another part imports; the four
    // exports of calendar.js (render, openEventById, openNewEvent, __test) keep theirs.
    .replace(/^export (?=(?:async )?function (?!render\(|openEventById\(|openNewEvent\()|const (?!__test\b)|let )/gm, '');
}

/**
 * TRANSITIONAL: the health page as the suites that read it as text knew it, before it was cut
 * into public/pages/health/ (phase 4 C, health PR 2). The parts in the order of the old file
 * (the line numbers of the cut map), the module lets read through `healthState.` and the calls up
 * to an area through `healthHooks.` written bare again, and the `export ` the cut put before a
 * shared name dropped. The types go as Node strips them (the code that runs), and the blanks
 * the stripping leaves inside a line close up again, so `(el as HTMLElement).focus()` reads
 * `el.focus()` and `f(id: number)` reads `f(id)` as in health.js. Goes with the health text
 * readers (health PR 3).
 * @returns {string}
 */
export function healthSource() {
  const dir = join(PAGES_DIR, 'health');
  return HEALTH_PART_ORDER.map((file) => typesClosedUp(readFileSync(join(dir, file), 'utf8')))
    .join('\n')
    .replace(/\bhealth(State|Hooks)\.(?=[A-Za-z_$])/g, '')
    .replace(/^export (?!async function (render|update)\b|const __test\b)/gm, '');
}

/**
 * The parts of the tasks page in the order their code first stood in tasks.js before the cut
 * (phase 4 C, tasks PR 2). Most parts hold several stretches of the old file; a reader that
 * slices between two neighbouring functions reads one part. A part missing here throws in
 * tasksSource().
 */
export const TASKS_PART_ORDER = [
  'common.ts', 'access.ts', 'state.ts', 'groups.ts', 'views/card.ts', 'dialogs/sync-target.ts', 'views/list.ts',
  'dialogs/tag-editor.ts', 'dialogs/rotation.ts', 'dialogs/task-form.ts', 'filters-store.ts', 'data.ts', 'row-motion.ts',
  'status-toggle.ts', 'dialogs/reminder.ts', 'dialogs/task-modal.ts', 'dialogs/tags.ts', 'dialogs/task-save.ts',
  'views/kanban.ts', 'views/history.ts', 'views/filters.ts', 'list-events.ts', 'reorder.ts', 'views/chrome.ts', 'bulk.ts',
  'master-detail.ts', 'pane-sync.ts', 'index.ts', 'views/skeleton.ts', 'test-hooks.ts', 'types.ts',
];

/**
 * TRANSITIONAL: the tasks page as the suites that read tasks.js as text knew it, before it was
 * cut into public/pages/tasks/ (phase 4 C, tasks PR 2). The parts in TASKS_PART_ORDER, typed
 * code as Node runs it with the room of the types closed up (typesClosedUp, as healthSource),
 * the module lets read through `taskState.` and the calls up through `taskHooks.` written bare
 * again, and the `export ` the cut put before a shared name dropped. Goes with the tasks text
 * readers (tasks PR 3).
 * @returns {string}
 */
export function tasksSource() {
  const dir = join(PAGES_DIR, 'tasks');
  const missing = pageSourceFiles(dir).filter((file) => !TASKS_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`tasksSource: parts without a place in TASKS_PART_ORDER: ${missing.join(', ')}`);
  // The head of each part (its comment and imports) goes first, so the code reads on from part
  // to part as it stood in tasks.js, with no import list in between.
  const parts = TASKS_PART_ORDER.map((file) => partHeadAndBody(typesClosedUp(readFileSync(join(dir, file), 'utf8'))));
  return [...parts.map((p) => p.head), ...parts.map((p) => p.body)]
    .join('\n')
    .replace(/\btask(State|Hooks)\.(?=[A-Za-z_$])/g, '')
    .replace(/^export (?!(async )?function (render|openNewTask|openTaskById)\b|const __test\b)/gm, '')
    .replace(/^const state = \{/m, 'let state = {')
    // The fields of taskState were the module lets of tasks.js.
    .replace(/^const taskState = \{\n([\s\S]*?)^\};$/m, (block, body) => body.replace(/^ {2}([A-Za-z_$][\w$]*): (.*),$/gm, 'let $1 = $2;'));
}

/**
 * The parts of the rewards page in the order their code first stood in rewards.js before the
 * cut (phase 4 C, rewards PR 2). A part missing here throws in rewardsSource().
 */
export const REWARDS_PART_ORDER = [
  'route.ts', 'state.ts', 'common.ts', 'data.ts', 'shell.ts', 'views/overview.ts', 'views/catalog.ts', 'views/ledger.ts',
  'dialogs/redeem.ts', 'dialogs/bonus.ts', 'dialogs/reward.ts', 'dialogs/participants.ts', 'dialogs/member-detail.ts',
  'money/format.ts', 'money/section.ts', 'money/request.ts', 'money/book.ts', 'money/plan.ts', 'money/account.ts',
  'money/detail.ts', 'index.ts', 'types.ts',
];

/**
 * TRANSITIONAL: the rewards page as the suites that read rewards.js as text knew it, before it
 * was cut into public/pages/rewards/ (phase 4 C, rewards PR 2). The parts in REWARDS_PART_ORDER,
 * typed code as Node runs it with the room of the types closed up (typesClosedUp, as
 * healthSource), the module lets read through `rewardsState.` and the call up through
 * `rewardsHooks.` written bare again, and the `export ` the cut put before a shared name
 * dropped. Goes with the rewards text readers (rewards PR 3).
 * @returns {string}
 */
export function rewardsSource() {
  const dir = join(PAGES_DIR, 'rewards');
  const missing = pageSourceFiles(dir).filter((file) => !REWARDS_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`rewardsSource: parts without a place in REWARDS_PART_ORDER: ${missing.join(', ')}`);
  return REWARDS_PART_ORDER.filter((file) => existsSync(join(dir, file)))
    .map((file) => typesClosedUp(readFileSync(join(dir, file), 'utf8')))
    .join('\n')
    .replace(/\brewards(State|Hooks)\.(?=[A-Za-z_$])/g, '')
    .replace(/^export (?!async function (render|update)\b|const __test\b)/gm, '')
    .replace(/^const state = \{/m, 'let state = {')
    // The fields of rewardsState were the module lets of rewards.js.
    .replace(/^const rewardsState = \{\n([\s\S]*?)^\};$/m, (block, body) => body.replace(/^ {2}([A-Za-z_$][\w$]*): (.*),$/gm, 'let $1 = $2;'));
}

/**
 * The parts of the birthdays page in the order their code first stood in birthdays.js before the
 * cut (phase 4 C, birthdays PR 2). A part missing here throws in birthdaysSource().
 */
export const BIRTHDAYS_PART_ORDER = [
  'state.ts', 'common.ts', 'reminders.ts', 'name-day.ts', 'data.ts', 'views/list.ts', 'shell.ts',
  'dialogs/form-parts.ts', 'dialogs/birthday-form.ts', 'dialogs/read.ts', 'dialogs/contact-link.ts', 'dialogs/import.ts', 'delete.ts',
  'views/detail.ts', 'master-detail.ts', 'deep-link.ts', 'index.ts', 'types.ts',
];

/**
 * TRANSITIONAL: the birthdays page as the suites that read birthdays.js as text knew it, before
 * it was cut into public/pages/birthdays/ (phase 4 C, birthdays PR 2). The parts in
 * BIRTHDAYS_PART_ORDER, typed code as Node runs it with the room of the types closed up
 * (typesClosedUp, as healthSource), the module lets read through `state._` and the calls up
 * through `birthdaysHooks.` written bare again, and the `export ` the cut put before a shared
 * name dropped. Goes with the birthdays text readers (birthdays PR 3).
 * @returns {string}
 */
export function birthdaysSource() {
  const dir = join(PAGES_DIR, 'birthdays');
  const missing = pageSourceFiles(dir).filter((file) => !BIRTHDAYS_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`birthdaysSource: parts without a place in BIRTHDAYS_PART_ORDER: ${missing.join(', ')}`);
  return BIRTHDAYS_PART_ORDER.filter((file) => existsSync(join(dir, file)))
    .map((file) => typesClosedUp(readFileSync(join(dir, file), 'utf8')))
    .join('\n')
    .replace(/\bstate\.(_(?:container|md|search))\b/g, '$1')
    .replace(/\bbirthdaysHooks\.(?=[A-Za-z_$])/g, '')
    .replace(/^export (?!(async )?function (render|reminderToSave|daysInNameDayMonth|normalizeNameDaySelection|renderNameDayField|ageMeta|countBirthdaysSoon|birthdayItemHtml)\b|const __test\b)/gm, '');
}

/**
 * TRANSITIONAL (goes with tasksSource): a part split into its head (the leading comment, the
 * imports and re-exports) and the code after it.
 * @param {string} src
 * @returns {{ head: string, body: string }}
 */
function partHeadAndBody(src) {
  const lines = src.split('\n');
  let i = 0;
  let inComment = false;
  for (; i < lines.length; i += 1) {
    const line = lines[i];
    if (inComment) { if (line.includes('*/')) inComment = false; continue; }
    if (line.startsWith('/**') || line.startsWith('/*')) { inComment = !line.includes('*/'); continue; }
    if (line === '' || /^import\b.*;$/.test(line) || /^export \{[^}]*\} from '[^']+';$/.test(line)) continue;
    break;
  }
  // A comment right above the first statement belongs to it.
  let j = i;
  while (j > 0 && lines[j - 1] !== '' && !/^(import|export \{)/.test(lines[j - 1])) j -= 1;
  return { head: lines.slice(0, j).join('\n'), body: lines.slice(j).join('\n') };
}

/**
 * TRANSITIONAL (goes with healthSource, tasksSource and rewardsSource): the code as Node runs it, with the room the types
 * TRANSITIONAL (goes with healthSource, tasksSource and birthdaysSource): the code as Node runs it, with the room the types
 * took closed up. Node strips a type to blanks of the same length; here each blanked stretch
 * goes with the blanks around it on its line, one blank stays where two words or a `=`, `{`, `}`
 * meet, and a cast left alone in its parentheses (`(el as T).focus()`) drops them. Strings and
 * comments keep every blank: only stretches the stripping blanked close up.
 * @param {string} src
 * @returns {string}
 */
function typesClosedUp(src) {
  // A non-null assertion (`x!.y`, `f!()`) blanks to one character between two tokens.
  // `(a?.b)!` was `a?.b` before the typing.
  const ts = src.replace(/(?<![\w$)\]])\(([\w$.?]+)\)!(?=[,);.[(])/g, '$1').replace(/(?<=[\w$)\]])!(?=[.([])/g, '');
  const js = stripTypeScriptTypes(ts);
  const GAP = '\u0000';
  let out = '';
  for (let i = 0; i < js.length; ) {
    if (!(js[i] === ' ' && ts[i] !== ' ' && ts[i] !== '\n')) { out += js[i]; i += 1; continue; }
    let end = i;
    while (end < js.length && (js[end] === ' ' || js[end] === '\t')) end += 1;
    while (out.endsWith(' ') || out.endsWith('\t')) out = out.slice(0, -1);
    const left = out.at(-1) ?? '';
    const right = js[end] ?? '';
    const word = /[\w$]/;
    // An operator after a stripped cast or `!` (`x as T ? a : b`, `n! > 0`) keeps its blank.
    const blank = left !== '\n' && left !== '' && (/[={}]/.test(right) || (word.test(left) && word.test(right))
      || (/[\w$)\]]/.test(left) && /[<>?:|&+*%-]/.test(right)));
    out += blank ? ' ' : GAP;
    i = end;
  }
  return castParensDropped(out
    .replace(new RegExp(`(?<![\\w$)\\]])\\(([\\w$.?]+)${GAP}\\)(?=[.[?(,);])`, 'g'), '$1'), GAP)
    .replaceAll(GAP, '');
}

/**
 * TRANSITIONAL (goes with typesClosedUp): a cast around a longer expression that is then read on
 * (`(f(x) as T[]).map(`, `(a || b as T)(`) leaves its parentheses with the stripped room before
 * the closing one; the untyped code had none there. Drops such a pair when it is not a call
 * (nothing callable before the opening one) and the code goes on with `.`, `[`, `?.` or `(`.
 * @param {string} src
 * @param {string} gap
 * @returns {string}
 */
function castParensDropped(src, gap) {
  let out = src;
  for (let close = out.indexOf(`${gap})`); close >= 0; close = out.indexOf(`${gap})`, close + 1)) {
    const end = close + gap.length;
    if (!/^\s*(?:[.[(]|\?\.)/.test(out.slice(end + 1, end + 40))) continue;
    let depth = 0;
    let open = -1;
    for (let i = end; i >= 0; i -= 1) {
      if (out[i] === ')') depth += 1;
      else if (out[i] === '(') { depth -= 1; if (depth === 0) { open = i; break; } }
    }
    if (open < 0 || /[\w$)\]]/.test(out[open - 1] ?? '')) continue;
    out = `${out.slice(0, open)}${out.slice(open + 1, end)}${out.slice(end + 1)}`;
  }
  return out;
}

/** The parts of the health page in the order their code stood in health.js; every part once. */
const HEALTH_PART_ORDER = [
  'state.ts', 'types.ts', 'common.ts', 'access.ts', 'vitals-state.ts', 'charts.ts', 'panels.ts', 'fab.ts', 'detail-chrome.ts',
  'areas-nav.ts', 'area-status.ts', 'index.ts', 'views/vitals.ts', 'ui-parts.ts', 'views/vitals-cards.ts',
  'undo-delete.ts', 'views/vital-sheet.ts', 'views/vital-chart.ts', 'dialogs/vital.ts', 'reload.ts', 'format.ts',
  'views/meds-model.ts', 'views/meds.ts', 'views/meds-doses.ts', 'dialogs/med-log.ts', 'dialogs/med.ts',
  'views/labs-model.ts', 'views/labs.ts', 'dialogs/lab.ts', 'views/activity-model.ts', 'views/activity.ts',
  'dialogs/activity.ts', 'views/prevention-model.ts', 'views/prevention.ts', 'dialogs/prevention.ts',
  'views/nutrition-model.ts', 'views/nutrition.ts', 'dialogs/nutrition.ts', 'views/overview-model.ts',
  'views/overview.ts', 'views/overview-tiles.ts', 'views/cycle-model.ts', 'views/fasting-mount.ts', 'views/cycle.ts',
  'views/cycle-bubble.ts', 'views/cycle-calendar.ts', 'views/cycle-trends.ts', 'views/cycle-history.ts',
  'dialogs/period.ts', 'dialogs/cycle-import.ts', 'dialogs/day-log.ts', 'dialogs/cycle-settings.ts', 'test-hooks.ts',
];
