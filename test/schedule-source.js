// The Schedule page is a shell (pages/schedule/index.ts) plus view files
// beside it in pages/schedule/. Source-text assertions about "the schedule page" read all of
// them as one text, so a rule holds wherever the code lives.
import { readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
// read-source.js: a cut stylesheet arrives whole (test:css-parts).
import { readFileSync } from './read-source.js';

// The page is TypeScript; the assertions are about what it does, so they read it without its
// annotations. stripTypeScriptTypes() blanks each type in place (same offsets): drop every blank
// run that stands for removed syntax, keeping one space where the source had one before the next token.
const code = (/** @type {any} */ url) => {
  const text = readFileSync(url, 'utf8');
  if (!url.pathname.endsWith('.ts')) return text;
  return stripTypeScriptTypes(text).replace(/[ \t]+/g, (run, at) => {
    const was = text.slice(at, at + run.length);
    if (/^[ \t]+$/.test(was)) return run;
    return /[ \t]$/.test(was) ? ' ' : '';
  });
};

const PAGES = new URL('../public/pages/', import.meta.url);

export function scheduleSourceFiles() {
  const views = readdirSync(new URL('schedule/', PAGES)).filter((name) => name.endsWith('.ts') && !['index.ts', 'shared.ts', 'types.ts'].includes(name)).sort();
  // utils/schedule-today.ts: die reinen Uhr- und Titelregeln, aus shared.ts ausgelagert (die Startseiten-Kachel laedt sie ohne die Seite).
  return ['schedule/index.ts', 'schedule/shared.ts', '../utils/schedule-today.ts', ...views.map((name) => `schedule/${name}`)];
}

// `scheduleSource()` is every file as one text; `scheduleSource('setup')` is one
// view (`'shell'` is pages/schedule/index.ts), for assertions that slice between two
// markers and therefore must stay inside one file.
export function scheduleSource(part = /** @type {any} */ (undefined)) {
  const files = part ? [part === 'shell' ? 'schedule/index.ts' : `schedule/${part}.ts`] : scheduleSourceFiles();
  return files.map((file) => code(new URL(file, PAGES))).join('\n');
}

// schedule.css holds the shell and shared rules and @imports one sheet per tab.
// Rule assertions about "the schedule styles" read them all as one text.
const STYLES = new URL('../public/styles/', import.meta.url);
const SCHEDULE_SHEETS = ['schedule.css', 'schedule-views.css', 'schedule-statistics.css', 'schedule-setup.css', 'schedule-dialogs.css'];

// Reihenfolge der Quelldateien, nicht die der Kaskade: im Browser laden die
// @import-Blaetter VOR schedule.css. Fuer "erster Treffer"-Suchen egal; wer "die
// letzte Regel gewinnt" pruefen will, muss das beachten.
export function scheduleCss() {
  return SCHEDULE_SHEETS.map((file) => readFileSync(new URL(file, STYLES), 'utf8')).join('\n');
}
