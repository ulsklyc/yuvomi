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
  // TRANSITIONAL (split expenses PR 3 removes it): the page as the text readers knew it.
  if (module === 'split-expenses' && dir === PAGES_DIR) return splitExpensesSource();
  // TRANSITIONAL (waste PR 3 removes it): the page as the text readers knew it.
  if (module === 'waste' && dir === PAGES_DIR) return wasteSource();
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
 * The parts of the split expenses page in the order their code first stood in
 * split-expenses.js before the cut (views/groups.ts ahead of index.ts: the group list head
 * stood before render()) (phase 4 C, split expenses PR 2). A part missing here
 * throws in splitExpensesSource().
 */
export const SPLIT_EXPENSES_PART_ORDER = [
  'state.ts', 'views/groups.ts', 'index.ts', 'common.ts', 'data.ts', 'shell.ts', 'views/summary.ts', 'views/main.ts',
  'views/category-filter.ts', 'views/totals.ts', 'views/expenses.ts', 'recurring-model.ts', 'views/recurring.ts',
  'dialogs/recurring-missed.ts', 'views/activity.ts', 'group-actions.ts', 'dialogs/split-form.ts', 'split-values.ts',
  'dialogs/group-defaults.ts', 'dialogs/member.ts', 'dialogs/group.ts', 'dialogs/expense.ts', 'dialogs/recurring.ts',
  'dialogs/settlement.ts', 'test-hooks.ts', 'types.ts',
];

/**
 * TRANSITIONAL: the split expenses page as the suites that read split-expenses.js as text
 * knew it, before it was cut into public/pages/split-expenses/ (phase 4 C, split expenses
 * PR 2). The parts in SPLIT_EXPENSES_PART_ORDER, typed code as Node runs it with the room
 * of the types closed up (typesClosedUp, as healthSource), the module lets read through
 * `splitState.` and the redraw through `splitHooks.` written bare again, and the `export `
 * the cut put before a shared name dropped. Goes with the split expenses text readers
 * (split expenses PR 3).
 * @returns {string}
 */
export function splitExpensesSource() {
  const dir = join(PAGES_DIR, 'split-expenses');
  const missing = pageSourceFiles(dir).filter((file) => !SPLIT_EXPENSES_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`splitExpensesSource: parts without a place in SPLIT_EXPENSES_PART_ORDER: ${missing.join(', ')}`);
  return SPLIT_EXPENSES_PART_ORDER.map((file) => typesClosedUp(readFileSync(join(dir, file), 'utf8')))
    .join('\n')
    .replace(/\bsplit(State|Hooks)\.(?=[A-Za-z_$])/g, '')
    .replace(/^export (?!(async )?function (render|prefillSplitExpense|canAddSplitExpense|openNewSplitExpense|debtSentence)\b|const __test\b)/gm, '');
}

/**
 * The parts of the waste page in the order their code first stood in waste.js before the cut
 * (phase 4 C, waste PR 2). A part missing here throws in wasteSource().
 */
export const WASTE_PART_ORDER = [
  'constants.ts', 'dates.ts', 'state.ts', 'common.ts', 'data.ts', 'views/upcoming.ts', 'views/types.ts',
  'views/onboarding.ts', 'page-mode.ts', 'type-actions.ts', 'views/sources.ts', 'dialogs/type-select.ts', 'dialogs/type.ts',
  'dialogs/schedule.ts', 'dialogs/pickup.ts', 'dialogs/import-wizard.ts', 'dialogs/label-types.ts', 'dialogs/source.ts',
  'dialogs/url-source.ts', 'dialogs/reminders.ts', 'occurrence-actions.ts', 'shell.ts', 'deep-link.ts', 'index.ts',
  'test-hooks.ts', 'types.ts',
];

/**
 * TRANSITIONAL: the waste page as the suites that read waste.js as text knew it, before it was
 * cut into public/pages/waste/ (phase 4 C, waste PR 2). The parts in WASTE_PART_ORDER, typed
 * code as Node runs it with the room of the types closed up (typesClosedUp, as healthSource),
 * the module lets read through `wasteState.` and the calls up through `wasteHooks.` written bare
 * again, and the `export ` the cut put before a shared name dropped. Goes with the waste text
 * readers (waste PR 3).
 * @returns {string}
 */
export function wasteSource() {
  const dir = join(PAGES_DIR, 'waste');
  const missing = pageSourceFiles(dir).filter((file) => !WASTE_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`wasteSource: parts without a place in WASTE_PART_ORDER: ${missing.join(', ')}`);
  return WASTE_PART_ORDER.filter((file) => existsSync(join(dir, file)))
    .map((file) => typesClosedUp(readFileSync(join(dir, file), 'utf8')))
    .join('\n')
    .replace(/\bwaste(State|Hooks)\.(?=[A-Za-z_$])/g, '')
    .replace(/^export (?!async function render\b|const __test\b)/gm, '');
}

/**
 * TRANSITIONAL (goes with healthSource, splitExpensesSource and wasteSource): the code as Node runs it, with the room the types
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

/**
 * TRANSITIONAL: the meals page as the suites that read it as text knew it, before it was cut
 * into public/pages/meals/ (phase 4 C, meals PR 2). The parts in the order their code stood in
 * meals.js: an entry `file#name` is the stretch of `file` from its top-level declaration `name`
 * up to the next stretch of that file, so a reader that slices between two functions that stood
 * next to each other still finds them in that order. The module lets read through `mealsState.`
 * and the calls up to a higher layer through `mealsHooks.` are written bare again, and the
 * `export ` the cut put before a shared name is dropped; types go as in healthSource(). Goes
 * with the meals text readers (meals PR 3).
 * @returns {string}
 */
export function mealsSource() {
  const dir = join(PAGES_DIR, 'meals');
  const named = MEALS_PART_ORDER.map((entry) => entry.split('#')[0]);
  const missing = pageSourceFiles(dir).filter((file) => !named.includes(file));
  if (missing.length) throw new Error(`mealsSource: parts without a place in MEALS_PART_ORDER: ${missing.join(', ')}`);
  /** @type {Map<string, string[]>} the stretches of each file, in file order */
  const stretches = new Map();
  for (const file of new Set(named)) {
    const text = typesClosedUp(readFileSync(join(dir, file), 'utf8'));
    const cuts = MEALS_PART_ORDER.filter((entry) => entry.startsWith(`${file}#`)).map((entry) => {
      const name = entry.slice(file.length + 1);
      const at = text.search(new RegExp(`^(?:export )?(?:async )?(?:function|const|let|class) ${name}\\b`, 'm'));
      if (at < 0) throw new Error(`mealsSource: ${entry} not found`);
      return at;
    });
    const bounds = [0, ...cuts, text.length];
    stretches.set(file, bounds.slice(0, -1).map((start, i) => text.slice(start, bounds[i + 1])));
  }
  const taken = new Map();
  return MEALS_PART_ORDER.map((entry) => {
    const file = entry.split('#')[0];
    const n = taken.get(file) ?? 0;
    taken.set(file, n + 1);
    return /** @type {string[]} */ (stretches.get(file))[n];
  })
    .join('\n')
    .replace(/\b([\w$]+): meals(?:State|Hooks)\.\1\b/g, '$1')
    .replace(/\bmeals(State|Hooks)\.(?=[A-Za-z_$])/g, '')
    .replace(/^export (?!async function render\b|const __test\b|\{ __test \})/gm, '');
}

/** The parts of the meals page in the order their code stood in meals.js; see mealsSource(). */
const MEALS_PART_ORDER = [
  'common.ts', 'state.ts', 'types.ts', 'access.ts', 'common.ts#getWeekStartOf', 'plan-model.ts', 'views/recipe-rail.ts',
  'plan-model.ts#mealTitleSuggestions', 'dialogs/meal-title-combobox.ts', 'views/week-nav.ts', 'common.ts#isToday',
  'plan-model.ts#buildRandomMealAssignments', 'data.ts', 'cook.ts', 'data.ts#loadPreferences', 'views/week-nav.ts#weekNavHtml',
  'views/frame.ts', 'views/week-nav.ts#startWeek', 'index.ts', 'views/recipe-rail.ts#RAIL_STORAGE_KEY',
  'views/week-nav.ts#updateWeekLabel', 'views/week-grid.ts', 'views/recipe-rail.ts#renderRecipeSidebar', 'views/meal-slot.ts',
  'views/frame.ts#setWeekBusy', 'views/week-grid.ts#wireGrid', 'views/recipe-rail.ts#wireRecipeSidebar',
  'views/week-grid.ts#clearRecipeDropTargets', 'meal-actions.ts', 'dialogs/randomize.ts', 'drag.ts',
  'meal-actions.ts#_mealMoves', 'dialogs/read-rows.ts', 'dialogs/meal-read.ts', 'access.ts#mealCanTransfer', 'dialogs/meal.ts', 'dialogs/meal-cook.ts',
  'dialogs/meal-form.ts', 'dialogs/meal-save.ts', 'meal-actions.ts#mealDeleteScopeQuestion', 'test-hooks.ts',
];
