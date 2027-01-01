/**
 * The source files of the pages, for suites that read every page (phase 4, B4, decision E1).
 *
 * A page is `public/pages/<module>.js` or, once cut, the folder `public/pages/<module>/` with
 * `index.ts` as its one entry and private parts next to it. A suite that lists the directory
 * with `readdirSync()` and keeps the `.js` files sees the flat pages only; a folder page would
 * drop out of its guard without an error. `pageSourceFiles()` lists both forms, recursively,
 * and test:page-folders keeps every suite on it.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from './read-source.js';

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
 * files the router loads (`import.meta.glob` in public/router.ts).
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
  if (module === 'pantry' && dir === PAGES_DIR) return pantrySource();
  if (module === 'schedule' && dir === PAGES_DIR) return scheduleSource();
  if (module === 'recipes' && dir === PAGES_DIR) return recipesSource();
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
  'page-listeners.ts', 'overlays.ts', 'views/week.ts', 'views/time-grid.ts', 'views/day.ts', 'views/blocks.ts', 'views/people.ts', 'sidebar.ts',
  'views/agenda.ts', 'filters-sheet.ts', 'local-calendars.ts', 'search.ts', 'test-hooks.ts', 'detail.ts',
  'reminders.ts', 'sync-targets.ts', 'calendar-presets.ts', 'event-form.ts', 'series-scope.ts', 'event-save.ts', 'event-delete.ts', 'event-duplicate.ts',
];

/**
 * TRANSITIONAL: the calendar page as the suites that read it as one file knew it. Since the cut
 * (phase 4 C5) the module variables that the parts reassign are fields of `calState`, and two
 * calls against the layers run through `calHooks` (calendar/state.ts); this view drops both
 * prefixes and the `export` the cut added, and joins the parts in CALENDAR_PART_ORDER, so a reader that looks for
 * `_monthCollapsed = true` or slices between two neighbouring functions still finds the code it
 * checks. With `part` (`views/week.ts`) it reads that one file the same way. The readers whose
 * fate was the calendar folder are gone (C, step 3); the view stays for test-calendar.js and goes
 * with its last block.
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
 * TRANSITIONAL: a component of public/components/ as the suites that read it as text knew it
 * before its types (phase 4, R3): the code Node runs, the room of the types closed up. Goes
 * with those readers when the component is redrawn.
 * @param {string} name  the file without its ending
 * @returns {string}
 */
export function componentSource(name) {
  return typesClosedUp(readFileSync(join(PAGES_DIR, '../components', `${name}.ts`), 'utf8'));
}

/**
 * TRANSITIONAL: a settings sheet (`public/settings/pages/`) as the suites that read it as text knew
 * it before its types: the code as Node runs it, the room of the types closed up. Goes with the
 * last text reader of a sheet (phase 4 R2, part 2).
 * @param {string | URL} path its path or URL; what stands before the file name does not count
 * @returns {string}
 */
export function settingsLeafSource(path) {
  const file = String(path).replace(/^(?:.*\/)?settings\/pages\//, ''); // a cut sheet keeps its parts in a folder
  const src = readFileSync(join(PAGES_DIR, '../settings/pages', file), 'utf8');
  if (!file.endsWith('.ts')) return src;
  // A type over several lines leaves its line breaks: close them up as well.
  return typesClosedUp(src)
    .replace(/\}\n\s*\) \{/g, '}) {')
    .replace(/^(\s*(?:const|let) \w+)\n\s*= /gm, '$1 = ')
    .replace(/\basync\(/g, 'async (');
}

/** One settings sheet read as a whole: `<name>.ts`, then its parts in `<name>/`. @param {string} name @returns {string} */
export function settingsSheetSource(name) {
  const parts = join(PAGES_DIR, '../settings/pages', name);
  const files = existsSync(parts) ? readdirSync(parts).sort().map((file) => `${name}/${file}`) : [];
  return [`${name}.ts`, ...files].map(settingsLeafSource).join('\n');
}

/**
 * TRANSITIONAL (goes with healthSource and componentSource): the code as Node runs it, with the room the types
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
  'views/meds-model.ts', 'views/meds.ts', 'views/meds-doses.ts', 'views/meds-history.ts', 'dialogs/med-log.ts', 'dialogs/med.ts',
  'views/labs-model.ts', 'views/labs.ts', 'dialogs/lab.ts', 'views/activity-model.ts', 'views/activity.ts',
  'dialogs/activity.ts', 'views/prevention-model.ts', 'views/prevention.ts', 'dialogs/prevention.ts',
  'views/nutrition-model.ts', 'views/nutrition.ts', 'dialogs/nutrition.ts', 'views/overview-model.ts',
  'views/overview.ts', 'views/overview-tiles.ts', 'views/cycle-model.ts', 'views/fasting-mount.ts', 'views/cycle.ts',
  'views/cycle-bubble.ts', 'views/cycle-calendar.ts', 'views/cycle-trends.ts', 'views/cycle-history.ts',
  'dialogs/period.ts', 'dialogs/cycle-import.ts', 'dialogs/day-log.ts', 'dialogs/cycle-settings.ts', 'test-hooks.ts',
];

/**
 * TRANSITIONAL (goes with pantrySource and scheduleSource): a part split into its head (the leading comment, the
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
 * The name a guard that walks every page reads a file of pageSourceFiles() under: a flat page by
 * its own name, a part of a folder page by the folder's former file name (`calendar.js`).
 * @param {string} file
 * @returns {string}
 */
export function formerPageName(file) {
  return file.includes('/') ? `${file.split('/')[0]}.js` : file;
}

/**
 * The parts of the pantry page in the order their code first stood in pantry.js before the cut
 * (phase 4 C, pantry PR 2). A part that is missing here throws in pantrySource().
 */
export const PANTRY_PART_ORDER = [
  'state.ts', 'types.ts', 'write-queue.ts', 'outbox.ts', 'stock.ts', 'format.ts', 'products.ts', 'data.ts', 'index.ts', 'views/filters.ts',
  'views/bulk-bar.ts', 'common.ts', 'views/list.ts', 'views/row.ts', 'views/product.ts', 'events.ts', 'quantity.ts',
  'to-shopping.ts', 'dialogs/item.ts', 'dialogs/new-choice.ts', 'dialogs/take.ts', 'delete.ts', 'dialogs/locations.ts', 'dialogs/product.ts', 'test-hooks.ts',
];

/**
 * TRANSITIONAL: the pantry page as the suites that read pantry.js as text knew it, before it was
 * cut into public/pages/pantry/ (phase 4 C, pantry PR 2). The parts in PANTRY_PART_ORDER, the
 * heads of all parts (comment, imports) first, typed code with the room of the types closed up,
 * the module lets read through `pantryMod.` and the calls up through `pantryHooks.` written bare
 * again, the fields of pantryMod written as the lets they were, and the `export ` the cut put
 * before a shared name dropped. Since pantry PR 3 only the guards over several pages read it
 * (test-frontend-audit.js); it goes with the last of them.
 * @returns {string}
 */
export function pantrySource() {
  const dir = join(PAGES_DIR, 'pantry');
  const missing = pageSourceFiles(dir).filter((file) => !PANTRY_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`pantrySource: parts without a place in PANTRY_PART_ORDER: ${missing.join(', ')}`);
  const parts = PANTRY_PART_ORDER.filter((file) => existsSync(join(dir, file)))
    .map((file) => partHeadAndBody(typesClosedUp(readFileSync(join(dir, file), 'utf8'))));
  return [...parts.map((p) => p.head), ...parts.map((p) => p.body)]
    .join('\n')
    // The hooks object and its installation are the cut's own wiring.
    .replace(/^export const pantryHooks(?:: [\w<>]+)? = \{\n[\s\S]*?^\};\n/m, '')
    .replace(/^pantryHooks\.([A-Za-z_$][\w$]*) = \1;\n/gm, '')
    // The door was the exported object itself before it got its loose type.
    .replace(/^const testDoor = \{$/m, 'export const __test = {')
    .replace(/^export const __test: LooseDoor<typeof testDoor> = testDoor;\n/m, '')
    .replace(/\bpantry(Mod|Hooks)\.(?=[A-Za-z_$])/g, '')
    .replace(/^export (?!async function render\b|const __test\b)/gm, '')
    // The fields of pantryMod were the module lets of pantry.js.
    .replace(/^const pantryMod(?:: [\w<>]+)? = \{\n([\s\S]*?)^\};$/m, (block, body) => body
      .replace(/^ {2}([A-Za-z_$][\w$]*): (.*?),( +\/\/ .*)?$/gm, (/** @type {string} */ line, /** @type {string} */ name, /** @type {string} */ init, comment = '') => `let ${name} = ${init};${comment}`)
      .replace(/^ {2}/gm, ''));
}

/**
 * The parts of the schedule page in the order their code first stood in schedule.js before the
 * cut (phase 4 C, schedule PR 2): a reader that slices between two neighbouring functions still
 * finds them in this order. A part that is missing here throws in scheduleSource().
 */
export const SCHEDULE_PART_ORDER = [
  'state.ts', 'types.ts', 'presets.ts', 'form-values.ts', 'access.ts', 'model.ts', 'errors.ts', 'range-fields.ts', 'data.ts',
  'form-fields.ts', 'views/statistics.ts', 'views/shell.ts', 'views/shift-types.ts', 'views/patterns.ts',
  'views/occurrences.ts', 'views/planning.ts', 'entry-detail.ts', 'views/overview.ts', 'index.ts', 'dialogs/editor.ts',
  'dialogs/occurrence-edit.ts', 'dialogs/create.ts', 'dialogs/custom-field.ts', 'dialogs/shift-type.ts',
  'dialogs/pattern.ts', 'forms.ts', 'actions.ts', 'test-hooks.ts',
];

/**
 * TRANSITIONAL: the schedule page as the suites that read schedule.js as text knew it, before it
 * was cut into public/pages/schedule/ (phase 4 C, schedule PR 2). The parts in
 * SCHEDULE_PART_ORDER, the heads of all parts (comment, imports) first, typed code with the room
 * of the types closed up, the module lets read through `scheduleMod.` and the calls up through
 * `scheduleHooks.` written bare again, the fields of scheduleMod written as the lets they were,
 * and the `export ` the cut put before a shared name dropped. Goes with the schedule text readers
 * (schedule PR 3).
 * @returns {string}
 */
export function scheduleSource() {
  const dir = join(PAGES_DIR, 'schedule');
  const missing = pageSourceFiles(dir).filter((file) => !SCHEDULE_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`scheduleSource: parts without a place in SCHEDULE_PART_ORDER: ${missing.join(', ')}`);
  const parts = SCHEDULE_PART_ORDER.map((file) => partHeadAndBody(typesClosedUp(readFileSync(join(dir, file), 'utf8'))));
  return [...parts.map((p) => p.head), ...parts.map((p) => p.body)]
    .join('\n')
    // The hooks object and its installation are the cut's own wiring.
    .replace(/^export const scheduleHooks = \{\n[\s\S]*?^\};\n/m, '')
    .replace(/^scheduleHooks\.([A-Za-z_$][\w$]*) = \1;\n/gm, '')
    // The door was the exported object itself before it got its loose type.
    .replace(/^const testDoor = \{$/m, 'export const __test = {')
    .replace(/^export const __test(?:: LooseDoor<typeof testDoor>)? = testDoor;\n/m, '')
    .replace(/\bschedule(Mod|Hooks)\.(?=[A-Za-z_$])/g, '')
    .replace(/^export (?!async function render\b|async function update\b|const __test\b)/gm, '')
    // The fields of scheduleMod were the module lets of schedule.js.
    .replace(/^const scheduleMod(?:: [A-Za-z]+)? = \{\n([\s\S]*?)^\};$/m, (block, body) => body
      .replace(/^ {2}([A-Za-z_$][\w$]*): (.*?),( +\/\/ .*)?$/gm, (/** @type {string} */ line, /** @type {string} */ name, /** @type {string} */ init, comment = '') => init === 'undefined' ? `let ${name};${comment}` : `let ${name} = ${init};${comment}`)
      .replace(/^ {2}/gm, ''));
}

/**
 * The parts of the recipes page in the order their code first stood in recipes.js before the cut
 * (phase 4 C, recipes PR 2): a reader that slices between two neighbouring functions still finds
 * them in this order. A part that is missing here throws in recipesSource().
 */
export const RECIPES_PART_ORDER = [
  'state.ts', 'types.ts', 'access.ts', 'errors.ts', 'data.ts', 'views/list.ts', 'index.ts', 'actions.ts',
  'views/source-filter.ts', 'views/cookable-filter.ts', 'views/master-detail.ts', 'views/detail.ts', 'views/pantry-match.ts', 'views/usual-ingredient.ts', 'views/nutrition.ts', 'pantry-choices.ts',
  'stock-refresh.ts', 'dialogs/pantry-match.ts', 'dialogs/recipe-form.ts', 'dialogs/recipe-import.ts', 'dialogs/plan.ts', 'dialogs/log-eaten.ts', 'transfer.ts', 'take.ts',
  'usual-ingredient-actions.ts', 'recipe-actions.ts', 'views/select.ts', 'test-hooks.ts',
];

/**
 * TRANSITIONAL: the recipes page as the suites that read recipes.js as text knew it, before it
 * was cut into public/pages/recipes/ (phase 4 C, recipes PR 2). The parts in RECIPES_PART_ORDER,
 * the heads of all parts (comment, imports) first, typed code
 * with the room of the types closed up, the module lets read through `recipesMod.` and the calls
 * up through `recipesHooks.` written bare again, the fields of recipesMod written as the lets
 * they were, and the `export ` the cut put before a shared name dropped. Goes with the recipes
 * text readers (recipes PR 3).
 * @returns {string}
 */
export function recipesSource() {
  const dir = join(PAGES_DIR, 'recipes');
  const missing = pageSourceFiles(dir).filter((file) => !RECIPES_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`recipesSource: parts without a place in RECIPES_PART_ORDER: ${missing.join(', ')}`);
  const parts = RECIPES_PART_ORDER.map((file) => partHeadAndBody(typesClosedUp(readFileSync(join(dir, file), 'utf8'))));
  return [...parts.map((p) => p.head), ...parts.map((p) => p.body)]
    .join('\n')
    // The hooks object and its installation are the cut's own wiring.
    .replace(/^export const recipesHooks(?:: [A-Za-z]+)? = \{\n[\s\S]*?^\};\n/m, '')
    .replace(/^recipesHooks\.([A-Za-z_$][\w$]*) = \1;\n/gm, '')
    // The door was the exported object itself before it got its loose type.
    .replace(/^const testDoor = \{$/m, 'export const __test = {')
    .replace(/^export const __test(?:: LooseDoor<typeof testDoor>)? = testDoor;\n/m, '')
    .replace(/\brecipes(Mod|Hooks)\.(?=[A-Za-z_$])/g, '')
    .replace(/^export (?!async function render\b|const __test\b)/gm, '')
    // The fields of recipesMod were the module lets of recipes.js.
    .replace(/^const recipesMod(?:: [A-Za-z]+)? = \{\n([\s\S]*?)^\};$/m, (block, body) => body
      .replace(/^ {2}([A-Za-z_$][\w$]*): (.*?),( +\/\/ .*)?$/gm, (/** @type {string} */ line, /** @type {string} */ name, /** @type {string} */ init, comment = '') => init === 'undefined' ? `let ${name};${comment}` : `let ${name} = ${init};${comment}`)
      .replace(/^ {2}/gm, ''));
}

/**
 * The parts of the settings shell in the order their code mostly stood in settings/shell.js
 * before the cut (phase 4 R1, 1b). A part that is missing here throws in settingsShellSource().
 */
export const SETTINGS_SHELL_PART_ORDER = ['common.ts', 'navigation.ts', 'overview.ts', 'leaf-header.ts', 'reveal.ts', 'leaf.ts', 'index.ts'];

/**
 * TRANSITIONAL: the settings shell as the suites that read settings/shell.js as text knew it,
 * before it was cut into public/settings/shell/ (phase 4 R1, 1b). The parts in
 * SETTINGS_SHELL_PART_ORDER, the heads of all parts (comment, imports) first, typed code with the
 * room of the types closed up, and the `export ` the cut put before a shared name dropped (the
 * shell exported renderSettingsShell and __test). Goes with the shell text readers (R1, 3a/3b).
 * @returns {string}
 */
export function settingsShellSource() {
  const dir = fileURLToPath(new URL('../public/settings/shell/', import.meta.url));
  const missing = pageSourceFiles(dir).filter((file) => !SETTINGS_SHELL_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`settingsShellSource: parts without a place in SETTINGS_SHELL_PART_ORDER: ${missing.join(', ')}`);
  const parts = SETTINGS_SHELL_PART_ORDER.map((file) => partHeadAndBody(typesClosedUp(readFileSync(join(dir, file), 'utf8'))));
  return [...parts.map((p) => p.head), ...parts.map((p) => p.body)]
    .join('\n')
    .replace(/^export (?!async function renderSettingsShell\b|const __test\b)/gm, '');
}

/**
 * Functions of the router that many readers look for, one or more from each area it is cut into.
 * routerSource() finds each exactly once: a part that leaves the text, or stands in it twice, is
 * an error here instead of a reader that finds nothing and stays green. A count of files would
 * not notice a cut.
 */
export const ROUTER_LANDMARKS = [
  'topLevelSection', 'loadPageStyle', 'applyChosenTheme', 'importPage', 'renderError', 'initKeyboardShortcuts', 'showHelpModal', 'renderChangelog',
  'navItems', 'sidebarNavItems', 'rebuildNavigation', 'updateNav', 'refreshModuleCounts', 'initMoreSheet', 'confirmAndLogout',
  'initSearch', 'renderSearchResults', 'adoptPageFab', 'renderPage', 'renderAppShell', 'syncPreferencesOnce', 'forgetSessionState',
];

/**
 * The parts of the router below public/shell/router/ in the order their code stood in router.js
 * before the cut (phase 4, R4); `''` is the entry. A reader that slices between two neighbouring
 * functions still finds them in this order. A part that is missing here throws in routerSource().
 */
export const ROUTER_PART_ORDER = [
  'viewport.ts', 'page-style.ts', 'scroll-ports.ts', 'page-loader.ts', 'branding.ts', 'focus.ts', 'offline.ts', '',
  'session-sync.ts', 'routes.ts', 'sidebar-account.ts', 'nav-counts.ts', 'more-sheet.ts', 'render-page.ts', 'app-shell.ts',
  'fab-dock.ts', 'shortcuts.ts', 'changelog.ts', 'search-palette.ts', 'search-results.ts', 'state.ts', 'nav-elements.ts',
  'nav-items.ts', 'nav-indicator.ts', 'nav-update.ts', 'error-card.ts', 'global-events.ts', 'account-document.ts', 'ports.ts',
];

/** The parts of the router below public/shell/, relative to that folder, sorted; none before the cut. */
const routerParts = () => pageSourceFiles(fileURLToPath(new URL('../public/shell/', import.meta.url))).filter((file) => file.startsWith('router/'));

/** The files of the router, relative to public/: its entry, then its parts, sorted. */
export const routerFiles = () => ['router.ts', ...routerParts().map((file) => `shell/${file}`)];

/**
 * Files with their text, for a guard that counts per file: the router counts as one file. A
 * layer is built in one of its parts and opened, registered and released in another.
 * @param {string[]} files as `../public/...`
 * @param {(file: string) => string} read
 * @returns {[string, string][]}
 */
export function routerAsOne(files, read) {
  const router = new Set(routerFiles().map((file) => `../public/${file}`));
  const rest = files.filter((file) => !router.has(file));
  assert.equal(files.length - rest.length, router.size, 'routerAsOne(): the list names every part of the router');
  return [...rest.map((file) => /** @type {[string, string]} */ ([file, read(file)])), ['../public/router.ts', routerSource()]];
}

/**
 * TRANSITIONAL: the router as one text, for the suites that read it: public/router.ts and its parts
 * under public/shell/router/ (phase 4, R4), in ROUTER_PART_ORDER, the heads of all parts (comment,
 * imports) first. The module variables that the parts reassign are fields of `shellState`
 * (router/state.ts); this view drops that prefix, the `export` the cut added, and the types with
 * their room, so a reader written for the one file still finds the code it checks. Comments stay
 * (withoutCommentsKeepingLines() in test/source-text.js drops them). Most readers that say "this
 * does not stand here" would go green in silence if they kept reading the entry alone. Goes with
 * the last of them.
 *
 * The paths stand here in full, and the parts are listed by pageSourceFiles() instead of the
 * collector over all of public/ (test/app-sources.js): test:text-reader-inventory reads off them
 * what a suite reads, and every reader of the router would count as a reader of the whole app.
 * @returns {string}
 */
export function routerSource() {
  const files = routerParts().map((file) => file.slice('router/'.length));
  const missing = files.filter((file) => !ROUTER_PART_ORDER.includes(file));
  if (missing.length) throw new Error(`routerSource: parts without a place in ROUTER_PART_ORDER: ${missing.join(', ')}`);
  const entry = readFileSync(new URL('../public/router.ts', import.meta.url), 'utf8');
  const parts = ROUTER_PART_ORDER.filter((file) => file === '' || files.includes(file))
    .map((file) => partHeadAndBody(typesClosedUp(file === '' ? entry : readFileSync(new URL(`../public/shell/router/${file}`, import.meta.url), 'utf8'))));
  return joinRouterParts([...parts.map((part) => part.head), ...parts.map((part) => part.body)])
    .replace(/\bshellState\.(?=[A-Za-z_$])/g, '')
    .replace(/^export /gm, '');
}

/**
 * The parts of the router as one text, each landmark in it exactly once.
 * @param {string[]} parts
 * @returns {string}
 */
export function joinRouterParts(parts) {
  const text = parts.join('\n');
  const found = (/** @type {string} */ name) => [...text.matchAll(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'gm'))].length;
  const lost = ROUTER_LANDMARKS.filter((name) => found(name) !== 1).map((name) => `${name} (${found(name)}x)`);
  assert.deepEqual(lost, [], 'routerSource(): each of these functions stands in the router once');
  return text;
}

/**
 * The sheets of the settings as one text: the frame (settings-shell.css, `@layer pages`) and
 * what stands in a section (settings.css, also `pages`, which imports the first). One sheet
 * until phase 4 R1; a suite that asks for a rule of the settings, or that none is there, asks
 * both, so that a rule that moves between them is not lost from its view.
 * @returns {string}
 */
export function settingsStyles() {
  return ['settings-shell.css', 'settings.css'].map((file) => readFileSync(join(PAGES_DIR, '..', 'styles', file), 'utf8')).join('\n');
}
