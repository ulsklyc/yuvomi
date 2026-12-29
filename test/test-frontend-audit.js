/**
 * Frontend audit regression tests.
 * Guards the accessibility and hard-constraint fixes from the UX audit.
 */
import { COMPOSITION_PENDING as PENDING_PAGES } from './composition-pending.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SETTINGS_DOMAINS, SETTINGS_LEAVES } from '../public/settings/registry.ts';
import { eachRule, rootBody } from './css-rules.js';
import { keySetDiff } from './i18n-plural-keys.js';
import { withoutHtmlComments, withoutBlockComments, withoutCommentsKeepingLines } from './source-text.js';
import { distPrecache, readDist } from './dist-build.js';
import {
  dialogSegments, submitOutsideFooter, footerWithoutCancel, saveBranchPartners,
  fixedSaveOnTwoCaseDialog, foreignCreateVerbs, aliasFieldClasses,
} from './dialog-grammar.js';
import { lateModalCalls } from './late-modal-close.js';
import { reloadsAfterWrite } from './reload-after-write.js';
import { pageEntries, pageSourceFiles, pageSource, overviewBuildSource, healthSource, formerPageName, settingsLeafSource, settingsSheetSource, settingsShellSource, routerAsOne, routerFiles, routerSource, settingsStyles } from './page-files.js';
import { appSourceAsJs, appSourceDirs, appSources } from './app-sources.js';
import { readFileSync } from './read-source.js';
import { ROUTER_COMPONENTS } from './router-components.js';

// A page cut into a folder (`public/pages/<module>/`, phase 4 C) still answers to its old
// name: `read('../public/pages/<module>.js')` returns the whole folder as one text.
/** @param {string} path */
const folderPage = (path) => {
  const m = /^\.\.\/public\/pages\/([\w-]+)\.js$/.exec(path);
  return m && !existsSync(new URL(path, import.meta.url)) && existsSync(new URL(`../public/pages/${m[1]}/index.ts`, import.meta.url)) ? m[1] : null;
};
const read = (path) => {
  const page = folderPage(path);
  return (page === 'dashboard' ? overviewBuildSource() : page ? pageSource(page) : path.startsWith('../public/settings/pages/') ? settingsLeafSource(path) : readFileSync(new URL(path, import.meta.url), 'utf8')).replace(/\r/g, '');
};
// A removed module stays removed under either ending.
const moduleGone = (/** @type {string} */ path) => ['.js', '.ts'].every((ending) => !existsSync(new URL(path + ending, import.meta.url)));

/** `../public/pages/` -> `pages`: the directory under public/ that appSources() takes. */
const underPublic = (dir) => {
  assert.ok(dir.startsWith('../public/'), `${dir} is not under public/`);
  return dir.slice('../public/'.length).replace(/\/$/, '');
};

// The files come from test/app-sources.js: `.js` and `.ts`, without vendor, with a floor.
const walkJsFiles = (dir) => appSources({ dirs: [underPublic(dir)] }).map((file) => `../public/${file}`);

/**
 * The directories a check of dialogs and focus walks folder by folder. Derived, not listed: with
 * `settings/pages` written by hand five checks never saw settings/*.ts and settings/shell/.
 */
const SCREEN_DIRS = ['pages', ...appSourceDirs('components'), ...appSourceDirs('settings')].map((dir) => `../public/${dir}`);

/**
 * The `.js` and `.ts` files of one directory; under pages/ also each folder page by its former
 * file name (`calendar.js`), which read() reads as the whole page. A guard that lists the
 * directory flat lost a page the moment it was cut into a folder (phase 4, C), and a file the
 * moment it became `.ts` (R4: the sign-in pages, R5: utils; measured 21.12.2026).
 * @param {string} dir
 */
function flatJsWithFolderPages(dir) {
  const own = underPublic(`${dir}/`.replace(/\/\/$/, '/'));
  const names = appSources({ dirs: [own] }).map((f) => f.slice(own.length + 1)).filter((f) => !f.includes('/'));
  if (!/\/public\/pages\/?$/.test(dir)) return names;
  return [...names, ...pageEntries().filter((e) => e.includes('/')).map((e) => `${e.split('/')[0]}.js`)];
}

const walkFrontendFiles = (dir) => appSources({ dirs: [underPublic(dir)], html: true }).map((file) => `../public/${file}`);

/**
 * Die beiden Dark-Bloecke von tokens.css - ueber `eachRule()`, nicht ueber ein
 * eigenes Muster.
 *
 * Zehn Guards suchten sie mit `/\n\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/`,
 * also ueber die SPALTE der Klammern: Selektor auf Spalte 0, schliessende
 * Klammer auf Spalte 0. Das haelt genau so lange, wie niemand die Einrueckung
 * anfasst - und am 2026-08-09 wanderten beide Bloecke unter `@media screen`
 * (Papier druckt keine Bildschirmfarben, Begruendung in tokens.css). Zehn
 * Zusicherungen ueber Dark-Kontraste wurden in derselben Sekunde rot, ohne dass
 * sich ein einziger Farbwert geaendert haette.
 *
 * Das Muster war zehnmal kopiert - zehn Gelegenheiten fuer denselben Fehler,
 * genau die Falle, die `test/css-rules.js` fuer CSS schon einmal geloest hat.
 * Der Scanner kennt die At-Kette einer Regel und findet die Bloecke deshalb
 * unabhaengig davon, wie tief sie liegen und wie sie eingerueckt sind.
 *
 * Beide geben den Rumpf als String zurueck, in der Form
 * `{ 1: body }` - das ist die Signatur eines `String.match()`, damit die
 * Aufrufer unveraendert `block[1]` lesen koennen.
 */
function darkSchemeBlock(tokensCss) {
  for (const rule of eachRule(tokensCss)) {
    const chain = rule.at.join(' ');
    if (/prefers-color-scheme:\s*dark/.test(chain) && /:root/.test(rule.selector)) {
      return { 1: rule.body };
    }
  }
  return null;
}

function darkAttrBlock(tokensCss) {
  for (const rule of eachRule(tokensCss)) {
    if (/^\[data-theme="dark"\]$/.test(rule.selector.trim())) return { 1: rule.body };
  }
  return null;
}

// Zerlegt jedes `Promise.allSettled([...])` einer Datei in die Namen der
// Destrukturierung und die Top-Level-Eintraege des Arrays, damit der Index eines
// Aufrufs zu seinem Ergebnis-Bezeichner passt.
function settledCalls(source) {
  const marker = 'Promise.allSettled([';
  const calls = [];
  let from = 0;

  for (;;) {
    const start = source.indexOf(marker, from);
    if (start === -1) return calls;

    const names = source.slice(0, start).match(/const\s*\[([^\]]*)\]\s*=\s*await\s*$/);
    const entries = [''];
    let depth = 1;
    let index = start + marker.length;

    while (index < source.length && depth > 0) {
      const char = source[index];
      if ('([{'.includes(char)) depth += 1;
      else if (')]}'.includes(char)) depth -= 1;
      if (depth === 0) break;
      if (char === ',' && depth === 1) entries.push('');
      else entries[entries.length - 1] += char;
      index += 1;
    }

    if (names) calls.push({ names: names[1].split(',').map((name) => name.trim()), entries });
    from = index + 1;
  }
}

// Schneidet das Objektliteral heraus, in dem eine Fundstelle steht - rueckwaerts
// bis zur oeffnenden Klammer der eigenen Ebene, dann vorwaerts bis zu ihrem
// Partner. Dieselbe Klammerzaehlung wie in settledCalls; ein Regex kann eine
// Richtung mit verschachteltem Rumpf nicht abgrenzen.
function enclosingObject(source, at) {
  let start = at;
  let depth = 0;
  while (start >= 0) {
    const char = source[start];
    if (char === '}') depth += 1;
    else if (char === '{') { if (depth === 0) break; depth -= 1; }
    start -= 1;
  }
  if (start < 0) return null;

  let end = start;
  depth = 0;
  while (end < source.length) {
    const char = source[end];
    if (char === '{') depth += 1;
    else if (char === '}') { depth -= 1; if (depth === 0) break; }
    end += 1;
  }
  return source.slice(start, end + 1);
}

// Rumpf einer im Modul definierten Funktion, damit ein Guard der Kante von einem
// Aufruf zu seiner Definition folgen kann statt nur den Aufrufer zu lesen.
function functionBody(source, name) {
  const match = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(|(?:const|let)\\s+${name}\\s*=`).exec(source);
  if (!match) return null;
  const open = source.indexOf('{', match.index + match[0].length);
  if (open === -1) return null;

  let depth = 0;
  let end = open;
  while (end < source.length) {
    const char = source[end];
    if (char === '{') depth += 1;
    else if (char === '}') { depth -= 1; if (depth === 0) break; }
    end += 1;
  }
  return source.slice(open, end + 1);
}

function resolveLocaleKey(obj, key) {
  return key.split('.').reduce((value, part) => (value != null ? value[part] : undefined), obj);
}

function assertKeysExistInEveryLocale(keys) {
  const localeFiles = readdirSync(new URL('../public/locales/', import.meta.url))
    .filter((file) => file.endsWith('.json'));
  const locales = localeFiles.map((file) => ({
    file,
    data: JSON.parse(read(`../public/locales/${file}`)),
  }));
  const missing = [];

  for (const key of keys) {
    for (const locale of locales) {
      if (resolveLocaleKey(locale.data, key) === undefined) {
        missing.push(`${key}:${locale.file}`);
      }
    }
  }

  assert.deepEqual(missing, []);
}

// Jeder aus Quelltext gelesene Bezeichner, der in ein RegExp-Literal wandert,
// muss vollstaendig escaped werden - ein Teil-Escape (nur `.`) laesst
// Backslash und die uebrigen Metazeichen stehen und baut ein anderes Muster
// als gemeint (CodeQL js/incomplete-sanitization).
const escapeForRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Der EINE Regelscanner liegt seit 2026-08-08 in test/css-rules.js - er wird
// inzwischen von zwei Suiten gebraucht, und eine Kopie waere die fuenfte
// Gelegenheit gewesen, dieselbe Falle wieder einzubauen. Seine Geschichte
// (drei bezahlte Blindstellen) steht dort im Kopfkommentar.

function cssRuleBody(css, selector) {
  const match = css.match(new RegExp(`${escapeForRegExp(selector)}\\s*\\{([^}]*)\\}`, 'm'));
  return match?.[1] ?? '';
}

// innerHTML/outerHTML writes are a lint rule since phase 1b (section D): the selectors
// HTML-STRING-WRITE in .oxlintrc.json, the forms this text guard tested are the fixture
// test/fixtures/lint/a.js (npm run test:lint-baseline), the gate is npm run lint.

/**
 * Ein Backtick in einem HTML-Kommentar sprengt das Template-Literal, in dem er
 * steht.
 *
 * GEMESSENER ANLASS (2026-08-11): ein erklaerender Kommentar im Markup der
 * Einkaufsseite nannte eine CSS-Klasse in Backticks - so, wie es in JS-Kommentaren
 * ueberall im Repo ueblich ist. Nur stand dieser INNERHALB von
 * insertAdjacentHTML(`...`): das erste Backtick schloss das Literal, der Rest
 * wurde ein Tagged Template, und die Seite starb mit "TypeError: toolbar is not
 * a function". Sie renderte gar nichts mehr.
 *
 * WARUM ALS GUARD: die volle Suite war dabei gruen - 145 Suiten, kein einziger
 * Fehlschlag. Kein Test laedt eine Seite wirklich, und ein Tagged Template ist
 * syntaktisch voellig legal, also faellt auch kein Parser darueber. Der Defekt
 * war nur im Browser sichtbar. Die Falle trifft jeden, der einen Kommentar ins
 * Markup schreibt, und kostet jedes Mal eine ganze Seite.
 */
test('kein HTML-Kommentar im Markup enthält ein Backtick', () => {
  const offenders = [];
  let scanned = 0;

  for (const file of walkJsFiles('../public/')) {
    if (file.includes('/vendor/')) continue;
    const source = read(file);
    const comments = [...source.matchAll(/<!--[\s\S]*?-->/g)];
    if (!comments.length) continue;
    scanned += comments.length;
    for (const [comment] of comments) {
      if (!comment.includes('`')) continue;
      offenders.push(`${file}: ${comment.replace(/\s+/g, ' ').slice(0, 120)}`);
    }
  }

  assert.ok(
    scanned >= 10,
    `Nur ${scanned} HTML-Kommentare gefunden - der Scan ist blind geworden. `
    + 'Werden Seiten noch über Template-Literale gerendert?',
  );
  assert.deepEqual(
    offenders,
    [],
    'Ein Backtick in einem HTML-Kommentar schließt das umgebende Template-Literal '
    + 'und macht aus dem Rest ein Tagged Template - die Seite rendert dann gar nicht '
    + 'mehr. Klassennamen dort ohne Backticks schreiben.',
  );
});

// #1997: eine spaete Antwort trifft nur ihren EIGENEN Dialog. Die Regel steht
// in components/modal/ (`closeModal({ force, context })`, fuer das Oeffnen
// der Oeffnungswunsch `beginModalOpen()`); hier zaehlt der Bestand der Stellen, die
// erst mit einer Antwort schliessen oder oeffnen - hinter einem `await` oder in
// einem `.then()` - und dabei nicht pruefen, ob der Dialog von vorher noch der
// offene ist (Scanner und seine Grenzen: late-modal-close.js). Die Zahl je
// Datei und Art darf nur SINKEN - wer eine Stelle umstellt, senkt sie hier
// mit; eine neue Datei steht bei 0.
const LATE_MODAL_BESTAND = {
  close: {
    'components/quick-links-manager.ts': 0,
    'pages/birthdays.js': 0,
    'pages/contacts.js': 0,
    'pages/housekeeping.js': 0,
    'pages/inventory.js': 0,
    'pages/pantry.js': 0,
    'pages/rewards.js': 0,
    'pages/schedule.js': 0,
    'pages/shopping.js': 0,
    'pages/split-expenses.js': 0,
    'pages/tasks.js': 0,
    'pages/waste.js': 0,
    'settings/pages/admin-family.ts': 0,
    'settings/pages/modules-health.ts': 0,
    'settings/pages/modules-kitchen.ts': 0,
    'settings/pages/personal-calendar-subscriptions.ts': 0,
    'settings/pages/sync-calendar.ts': 0,
    'settings/pages/sync-contacts.ts': 0,
  },
  open: {
    'components/quick-links-manager.ts': 0,
    'pages/birthdays.js': 0,
    'pages/contacts.js': 0,
    'pages/inventory.js': 0,
    'pages/pantry.js': 0,
    'pages/rewards.js': 0,
    'pages/shopping.js': 0,
    'pages/split-expenses.js': 0,
    'pages/waste.js': 0,
    'settings/pages/admin-family.ts': 0,
  },
  // #2134: confirmModal() geht durch openModal() und verdraengt genauso, was
  // im Slot liegt - als Fehlermeldung nach einer gescheiterten Anfrage oder
  // als Frage, die aus einer Antwort entsteht.
  confirm: {
    'pages/rewards.js': 0,
    'settings/pages/modules-install.ts': 0,
    'settings/pages/modules-rewards.ts': 0,
    'settings/pages/sync-calendar.ts': 0,
  },
};

const LATE_MODAL_RAT = {
  close: 'den Kontext VOR der Anfrage festhalten (captureModalContext()) und closeModal({ force: true, context }) geben',
  open: 'den Wunsch VOR der Anfrage festhalten (const wish = beginModalOpen() - der neueste gilt) und nach der Antwort '
    + '`if (wish.aborted) return;` vor openModal()',
  confirm: 'den Wunsch VOR der Anfrage festhalten (const wish = beginModalOpen()) und confirmModal() nur rufen, solange er steht '
    + '(!wish.aborted) - eine Fehlermeldung geht sonst als Toast, eine Frage entfaellt',
};

test('kein neues closeModal()/openModal()/confirmModal() mit einer Antwort ohne den Kontext des eigenen Dialogs (#1997, #2134, Ratsche)', () => {
  const ist = { close: {}, open: {}, confirm: {} };
  let gescannt = 0;
  for (const path of walkJsFiles('../public/')) {
    if (path.includes('/vendor/') || path.includes('/components/modal/')) continue;
    gescannt += 1;
    for (const call of lateModalCalls(read(path))) {
      if (call.guarded) continue;
      (ist[call.kind][path.slice('../public/'.length)] ??= []).push(call.line);
    }
  }
  assert.ok(gescannt >= 100, `nur ${gescannt} Frontend-Dateien gescannt - der Scan greift nicht mehr`);
  for (const kind of ['close', 'open', 'confirm']) {
    const name = `${kind}Modal()`;
    const files = new Set([...Object.keys(ist[kind]), ...Object.keys(LATE_MODAL_BESTAND[kind])]);
    for (const file of [...files].sort()) {
      const lines = ist[kind][file] ?? [];
      const erlaubt = LATE_MODAL_BESTAND[kind][file] ?? 0;
      assert.ok(lines.length <= erlaubt,
        `${file}: ${lines.length} ${name} mit einer Antwort ohne Kontext (erlaubt ${erlaubt}), Zeilen ${lines.join(', ')} - `
        + LATE_MODAL_RAT[kind]);
      assert.equal(lines.length, erlaubt,
        `${file}: nur noch ${lines.length} statt ${erlaubt} ${name} - die Zahl in LATE_MODAL_BESTAND.${kind} mitsenken`);
    }
  }
});

test('der Spaet-Dialog-Scanner erkennt das Muster, das er zaehlt', () => {
  const zaehle = (src) => lateModalCalls(src).map((call) => `${call.kind}/${call.via}/${call.guarded ? 'geschuetzt' : 'offen'}`);
  // Ungeschuetzt: Speichern, dann schliessen.
  assert.deepEqual(zaehle('async function s() { await api.put(1); closeModal({ force: true }); }'), ['close/await/offen']);
  // Alias aus dem Import, Pfeilfunktion als Handler, await in einem try-Block davor.
  assert.deepEqual(zaehle(`import { closeModal as closeSharedModal } from '/components/modal/index.ts';
    btn.addEventListener('click', async () => { try { await api.post(2); closeSharedModal({ force: true }); } catch {} });`), ['close/await/offen']);
  // Geschuetzt: mit Kontext, oder hinter dem Oeffnungswunsch seit dem letzten await.
  assert.deepEqual(zaehle('async function s() { const d = captureModalContext(); await api.put(1); closeModal({ force: true, context: d }); }'), ['close/await/geschuetzt']);
  assert.deepEqual(zaehle('async function s() { const wish = beginModalOpen(); await api.put(1); if (!wish.aborted) await closeModal({ force: true }); }'), ['close/await/geschuetzt']);
  // Nicht spaet: kein await davor, das await auf das Schliessen selbst, ein
  // await nur in einer verschachtelten Funktion, ein Kommentar.
  assert.deepEqual(zaehle('async function s() { if (x) return; await closeModal({ force: true }); }'), []);
  assert.deepEqual(zaehle('function s() { const f = async () => { await api.put(1); }; closeModal({ force: true }); }'), []);
  assert.deepEqual(zaehle('async function s() { await api.put(1); // closeModal({ force: true })\n}'), []);

  // Form 1: der Rueckruf eines Versprechens laeuft immer erst mit der Antwort -
  // als Ausdruck, als Block, als function, als blosser Name, als zweites
  // Argument, in .catch und .finally.
  assert.deepEqual(zaehle('function s() { api.put(1).then(() => closeModal({ force: true })); }'), ['close/then/offen']);
  assert.deepEqual(zaehle('function s() { api.put(1).then(async (r) => { closeModal({ force: true }); }); }'), ['close/then/offen']);
  assert.deepEqual(zaehle('function s() { api.put(1).then(function () { closeModal({ force: true }); }); }'), ['close/then/offen']);
  assert.deepEqual(zaehle('function s() { api.put(1).then(closeModal); }'), ['close/then/offen']);
  assert.deepEqual(zaehle('function s() { api.put(1).then(ok, () => closeModal()); }'), ['close/then/offen']);
  assert.deepEqual(zaehle('function s() { api.put(1).catch((e) => { report(e); closeModal({ force: true }); }); }'), ['close/then/offen']);
  assert.deepEqual(zaehle('function s() { api.put(1).finally(() => closeModal({ force: true, context: d })); }'), ['close/then/geschuetzt']);
  assert.deepEqual(zaehle('function s() { api.put(1).then(() => openModal({})); }'), ['open/then/offen']);
  assert.deepEqual(zaehle('function s() { const wish = beginModalOpen(); api.put(1).then(() => { if (!wish.aborted) openModal({}); }); }'), ['open/then/geschuetzt']);
  // Kein Rueckruf: das Schliessen selbst startet die Kette, ein Klick-Handler.
  assert.deepEqual(zaehle('function s() { closeModal({ force: true }).then(() => reload()); }'), []);
  assert.deepEqual(zaehle("function s() { btn.addEventListener('click', () => closeModal()); }"), []);

  // Form 2: ein Dialog, der erst nach dem Laden aufgeht, ersetzt den, der
  // inzwischen offen ist. Geschuetzt nur hinter dem Oeffnungswunsch - das
  // Oeffnen nimmt keinen Kontext.
  assert.deepEqual(zaehle('async function s() { const r = await api.get(1); openModal({ content: r }); }'), ['open/await/offen']);
  assert.deepEqual(zaehle(`import { openModal as openSharedModal } from '/components/modal/index.ts';
    async function s() { await api.get(1); openSharedModal({}); }`), ['open/await/offen']);
  assert.deepEqual(zaehle('async function s() { if (x) { await api.get(1); } openModal({}); }'), ['open/await/offen']);
  // The open wish of the dialog handle (beginModalOpen(), Phase 3 E4) guards: its signal falls with a newer wish, any dialog that opens meanwhile and the page. Only a name
  // bound to beginModalOpen() counts; another signal (the page, a request) sees the page, not the dialog.
  assert.deepEqual(zaehle(`async function s() { const wish = beginModalOpen(); await load();
    if (wish.aborted) return; openModal({}); }`), ['open/await/geschuetzt']);
  assert.deepEqual(zaehle(`async function s(signal) { const wish = beginModalOpen(); await load();
    if (signal.aborted) return; openModal({}); }`), ['open/await/offen']);
  assert.deepEqual(zaehle(`async function s() { const wish = beginModalOpen(); if (wish.aborted) return;
    await load(); openModal({}); }`), ['open/await/offen']);
  assert.deepEqual(zaehle('async function s() { await api.get(1); openModal({ onSave() { const context = 1; } }); }'), ['open/await/offen'],
    'ein `context` in den Optionen des Oeffnens ist kein Schutz');
  // Ein await, das nie zum Aufruf fuehrt: der Block davor endet mit return.
  assert.deepEqual(zaehle('async function s() { if (!x) { await confirmModal("a"); return; } openModal({}); }'), []);
  assert.deepEqual(zaehle('async function s() { try { r = await api.get(1); } catch (e) { await confirmModal("a"); return; } openModal({}); }'),
    ['open/await/offen', 'confirm/await/offen'],
    'das await im try fuehrt weiter, nur das im catch nicht - und die Meldung im catch kommt selbst erst mit der Antwort');

  // #2134: confirmModal() oeffnet ueber openModal() - als Meldung nach einem
  // Fehlschlag und als Frage aus einer Antwort, auch unter einem Alias.
  assert.deepEqual(zaehle('async function s() { try { await api.del(1); } catch (e) { await confirmModal(e.message); } }'), ['confirm/await/offen']);
  assert.deepEqual(zaehle(`import { confirmModal as ask } from '/components/modal/index.ts';
    async function s() { const r = await api.get(1); if (await ask("a")) go(); }`), ['confirm/await/offen']);
  assert.deepEqual(zaehle(`async function s() { const wish = beginModalOpen(); try { await api.del(1); }
    catch (e) { if (!wish.aborted) await confirmModal(e.message); else toast(e.message); } }`), ['confirm/await/geschuetzt']);
  // Die Antwort auf eine Rueckfrage gibt der Nutzer im offenen Dialog: eine
  // zweite Frage danach ist keine spaete - wohl aber, wenn davor eine Anfrage lief.
  assert.deepEqual(zaehle('async function s() { if (!(await confirmModal("a"))) return; await confirmModal("b"); }'), []);
  assert.deepEqual(zaehle('async function s() { await api.get(1); if (!(await confirmModal("a"))) return; await confirmModal("b"); }'),
    ['confirm/await/offen', 'confirm/await/offen']);
  // Ein anderer Zweig derselben Weiche erreicht den Aufruf nie; ein Zweig mit
  // demselben Wert oder einer anderen Bedingung schon.
  assert.deepEqual(zaehle(`async function s(a) { if (a.x === 'test') { await api.post(1); }
    if (a.x === 'delete') { await confirmModal("a"); } }`), []);
  assert.deepEqual(zaehle(`async function s(a) { if (a.x === 'test') { await api.post(1); }
    if (a.y === 'delete') { await confirmModal("a"); } }`), ['confirm/await/offen']);
  assert.deepEqual(zaehle(`async function s(a) { if (a.x === 'test') { await api.post(1); }
    if (a.x === 'test') { await confirmModal("a"); } }`), ['confirm/await/offen']);
  // Ein frueherer Zweig derselben if/else-Kette ebenso - hinter der Kette nicht.
  assert.deepEqual(zaehle('async function s() { if (a) { await api.get(1); } else { await confirmModal("a"); } }'), []);
  assert.deepEqual(zaehle('async function s() { if (a) { await api.get(1); } else if (b) { x(); } else { await confirmModal("a"); } }'), []);
  assert.deepEqual(zaehle('async function s() { if (a) { await api.get(1); } else { y(); } await confirmModal("a"); }'), ['confirm/await/offen']);
});

// #2069: ist das Schreiben angekommen, gilt der Eintrag als gespeichert. Ein
// Nachladen, das im selben try wie das Schreiben wartet, macht aus einem
// Netzwackler beim Nachladen ein "nicht gespeichert" - der Dialog bleibt offen,
// und das zweite Speichern legt den Eintrag doppelt an. Das Nachladen laeuft
// deshalb ueber reloadAfterSave() (utils/reload-after-save.ts), das seinen
// Fehler selbst faengt und als Aktualisierungsproblem meldet. Scanner und
// Grenzen: reload-after-write.js.
//
// Eine Ausnahme braucht hier einen Eintrag `'datei:Aufruf': 'Grund'`, und der
// Grund muss sagen, warum das Nachladen dort nie im catch des Speicherns landet.
const RELOAD_AFTER_WRITE_ERLAUBT = {
  'pages/health/dialogs/vital.ts:healthHooks.reloadVitalsAfterSave':
    'faengt den Fehler von loadVitals() selbst und zeichnet den Ladefehler in die Vitalwerte-Flaeche; es wirft nie',
};

test('kein Nachladen im selben try wie das Speichern, dessen catch einen Fehler meldet (#2069)', () => {
  const offen = [];
  for (const path of walkJsFiles('../public/')) {
    if (path.includes('/vendor/') || path.endsWith('/utils/reload-after-save.ts')) continue;
    const file = path.slice('../public/'.length);
    for (const hit of reloadsAfterWrite(read(path))) {
      if (RELOAD_AFTER_WRITE_ERLAUBT[`${file}:${hit.call}`]) continue;
      offen.push(`${file}:${hit.line} ${hit.call}`);
    }
  }
  assert.deepEqual(offen, [],
    'Nachladen nach dem Schreiben im selben try - ein Fehler dort gaelte als "nicht gespeichert", '
    + 'und ein zweites Speichern legte doppelt an. Als `await reloadAfterSave(() => ...)` schreiben:\n  '
    + offen.join('\n  '));
  for (const key of Object.keys(RELOAD_AFTER_WRITE_ERLAUBT)) {
    assert.ok(String(RELOAD_AFTER_WRITE_ERLAUBT[key]).trim().length > 20, `${key}: die Ausnahme braucht einen Grund`);
  }
});

test('eine Dosis bucht ihren Bestandsabzug in derselben Anfrage, nicht als zweites PATCH (#2069)', () => {
  // Zwei Anfragen fuer eine Aktion: scheiterte das PATCH stock_qty, stand die
  // Dosis gebucht und der Bestand nicht gezaehlt. Der Server bucht beides in
  // einer Transaktion (routes/health/medications.js, stock_deduct).
  const src = withoutCommentsKeepingLines(healthSource());
  assert.doesNotMatch(src, /api\.patch\([^)]*\{\s*stock_qty\s*:\s*next/, 'kein selbst gerechneter Rest per PATCH nach einer Dosis');
  // Bedarfsdosis und der gemeinsame Weg der geplanten Dosis schicken den Abzug mit.
  assert.equal((src.match(/stock_deduct\s*:\s*dose/g) ?? []).length, 2, 'Bedarfsdosis + sendScheduledDose schicken stock_deduct');
});

test('jede Dosis-Buchung traegt einen Idempotency-Key, den ein Wiederholversuch behaelt (#2069)', () => {
  // Seit die Dosis den Bestand in derselben Anfrage abzieht, kostet eine
  // verlorene Antwort mit erneutem Tipp nicht nur einen doppelten Log, sondern
  // einen doppelten Abzug. Der Schluessel laesst die Idempotenz-Middleware die
  // erste Antwort wiedergeben (Regeln: utils/health-meds.ts createDoseAttempts).
  const src = withoutCommentsKeepingLines(healthSource());
  const fn = (name) => {
    const at = src.search(new RegExp(`(?:async )?function ${name}\\(`));
    assert.ok(at >= 0, `${name}() fehlt`);
    return src.slice(at, src.indexOf('\n}\n', at));
  };
  assert.match(fn('postDose'), /api\.post\(path, body, \{ headers: \{ 'Idempotency-Key': key \} \}\)/);
  assert.match(fn('postDose'), /doseAttempts\.attempt\(actionKey, buildBody, medId\)/);
  // Kein Dosis-Endpunkt wird an postDose vorbei angesprochen.
  assert.doesNotMatch(src, /api\.post\(`\/health\/medications\/\$\{medId\}\/logs`/, 'Dosis-Log nur ueber postDose()');
  assert.doesNotMatch(src, /api\.post\(`\/health\/logs\/\$\{logId\}/, 'take/skip nur ueber postDose()');
  // Alle drei Wege: Bedarfsdosis direkt, Medikamente-Tab und Uebersicht ueber sendScheduledDose.
  assert.match(src, /postDose\(`prn:\$\{medId\}`/);
  assert.match(fn('handleDose'), /await sendScheduledDose\(/);
  assert.match(fn('handleOverviewDose'), /await sendScheduledDose\(/);
  assert.equal((fn('sendScheduledDose').match(/return postDose\(/g) ?? []).length, 2);
  // Der offene Versuch gilt nur bis zum naechsten Stand (Codex an #2073): beide
  // Ladewege der Dosis-Daten merken ihren Start und klaeren danach die Versuche
  // ihrer Medikamente - sonst spielte eine spaetere Bedarfsdosis die alte Antwort ab.
  for (const loader of ['loadMeds', 'loadOverview']) {
    const body = fn(loader);
    assert.match(body, /^async function \w+\([^)]*\) \{\n\s*const startedAt = Date\.now\(\);/, `${loader}: Start vor dem ersten Abruf`);
    assert.match(body, /doseAttempts\.confirmedBy\(startedAt, \w+\.(?:list|meds)\.map\(\(m\) => m\.id\)\);\s*(?:return true;\s*)?$/, `${loader}: klaert am Ende`);
  }
});

test('der Nachlade-Scanner erkennt das Muster, das er meldet (#2069)', () => {
  const calls = (src) => reloadsAfterWrite(src).map((hit) => hit.call);
  const toast = 'window.yuvomi.showToast(err.message, "danger");';
  // Gemeldet: Schreiben, dann Nachladen im selben try, catch meldet.
  assert.deepEqual(calls(`async function s() { try { const r = await api.post('/p', b); await loadPantry(); close(); } catch (err) { ${toast} } }`), ['loadPantry']);
  assert.deepEqual(calls(`async function s() { try { await api.put(\`/x/\${id}\`, b); if (await reload(o, { owner })) f(); } catch (err) { showError(err); } }`), ['reload']);
  assert.deepEqual(calls(`async function s() { try { if (a) { await api.patch('/x', b); } await Promise.all([loadA(), loadB()]); } catch (err) { ${toast} } }`), ['Promise.all(loadA)']);
  assert.deepEqual(calls(`async function s() { try { await api.post('/x', b); await this.refreshList(); } catch (err) { ${toast} } }`), ['this.refreshList']);
  // Nicht gemeldet: ueber den Helfer, Nachladen VOR dem Schreiben, nur in einer
  // verschachtelten Funktion, in einem eigenen try oder im Fehlerpfad eines
  // verschachtelten catch, leerer catch, try ohne catch, ein Kommentar.
  assert.deepEqual(calls(`async function s() { try { await api.post('/x', b); await reloadAfterSave(() => loadPantry()); } catch (err) { ${toast} } }`), []);
  assert.deepEqual(calls(`async function s() { try { await loadPantry(); await api.post('/x', b); } catch (err) { ${toast} } }`), []);
  assert.deepEqual(calls(`async function s() { try { await api.post('/x', b); later(async () => { await loadPantry(); }); } catch (err) { ${toast} } }`), []);
  assert.deepEqual(calls(`async function s() { try { await api.post('/x', b); try { await loadPantry(); } catch {} } catch (err) { ${toast} } }`), []);
  assert.deepEqual(calls(`async function s() { try { try { await api.delete('/x'); await api.post('/y'); } catch (e) { await loadPantry(); return; } } catch (err) { ${toast} } }`), []);
  assert.deepEqual(calls(`async function s() { try { await api.post('/x', b); await loadPantry(); } catch {} }`), []);
  assert.deepEqual(calls(`async function s() { try { await api.post('/x', b); await loadPantry(); } finally { done(); } }`), []);
  assert.deepEqual(calls(`async function s() { try { await api.post('/x', b); // await loadPantry();\n } catch (err) { ${toast} } }`), []);
  // Lesen ist kein Schreiben: ein GET davor macht das Nachladen nicht verdaechtig.
  assert.deepEqual(calls(`async function s() { try { await api.get('/x'); await loadPantry(); } catch (err) { ${toast} } }`), []);
});

test('kein __test-Export listet denselben Namen zweimal', () => {
  // ZWEIMAL DERSELBE SCHLUESSEL IST STILL. JavaScript behaelt den spaeteren
  // Wert, also aendert sich nichts am Verhalten, und kein Guard schlug an -
  // gefunden hat es erst ein Review (PR #1252). Beide Faelle entstanden gleich:
  // jemand ergaenzte den Block, ohne die Liste darueber ganz zu lesen, und beim
  // zweiten kam die Doppelung durch einen Rebase, den git nicht als Konflikt
  // sah. Der Preis ist Lesezeit: wer sucht, was ein Modul den Tests anbietet,
  // findet denselben Namen zweimal und muss pruefen, ob die Eintraege
  // auseinandergelaufen sind.
  //
  // Kommentare fallen VOR dem Zaehlen weg - in diesen Bloecken steht die
  // Begruendung je Gruppe, und sie nennt die Funktionen beim Namen.
  const doppelte = [];
  for (const file of walkJsFiles('../public/')) {
    const block = read(file).match(/export const __test = \{([\s\S]*?)\n\};/);
    if (!block) continue;
    const ohneKommentar = withoutCommentsKeepingLines(block[1], { blankLiterals: true });
    // Nur die oberste Ebene des Objekts: Parameter (auch typisierte, `data: T`) und
    // Objekte in Methodenkoerpern sind keine Schluessel von __test.
    let tiefe = 0;
    const oben = [...ohneKommentar].map((c) => {
      if ('({['.includes(c)) { tiefe += 1; return tiefe === 1 ? c : ' '; }
      if (')}]'.includes(c)) { tiefe -= 1; return tiefe === 0 ? c : ' '; }
      return tiefe === 0 || c === '\n' ? c : ' ';
    }).join('');
    const namen = [...oben.matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)\s*(?=[,:}\n(])/g)].map((m) => m[1]);
    const zaehler = new Map();
    for (const name of namen) zaehler.set(name, (zaehler.get(name) ?? 0) + 1);
    for (const [name, anzahl] of zaehler) {
      if (anzahl > 1) doppelte.push(`${file}: ${name} (${anzahl}x)`);
    }
  }
  assert.deepEqual(doppelte, [],
    'derselbe Name zweimal im selben __test-Objekt - der spaetere gewinnt lautlos');
});

test('static frontend translation keys exist in every locale', () => {
  const keys = new Set();

  for (const file of walkJsFiles('../public/')) {
    const source = read(file);
    [...source.matchAll(/\bt\(\s*(['"])([^'"]+)\1/g)].forEach((match) => keys.add(match[2]));
    [...source.matchAll(/labelKey:\s*['"]([^'"]+)['"]/g)].forEach((match) => keys.add(match[1]));
  }

  for (const file of walkFrontendFiles('../public/')) {
    const source = read(file);
    [...source.matchAll(/data-i18n=["']([^"']+)["']/g)].forEach((match) => keys.add(match[1]));
  }

  assertKeysExistInEveryLocale(keys);
});

test('app locale values do not ship German placeholder markers', () => {
  const localeFiles = readdirSync(new URL('../public/locales/', import.meta.url))
    .filter((file) => file.endsWith('.json'));
  const violations = [];

  function collect(value, path, file) {
    if (typeof value === 'string') {
      if (value.includes('[de:')) violations.push(`${file}:${path}`);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) collect(child, path ? `${path}.${key}` : key, file);
  }

  for (const file of localeFiles) {
    collect(JSON.parse(read(`../public/locales/${file}`)), '', file);
  }

  assert.deepEqual(violations, []);
});

test('English and French user multi-select none labels are localized', () => {
  const en = JSON.parse(read('../public/locales/en.json'));
  const fr = JSON.parse(read('../public/locales/fr.json'));

  assert.equal(en.userMultiSelect.nobody, 'No one');
  assert.equal(fr.userMultiSelect.nobody, 'Personne');
});

// „NIEMAND" IST EIN RUHIGER EINTRAG, KEINE PERSON (Critique 2026-09-24). Der
// Chip trug einen grauen Kreis mit einem Gedankenstrich, und das Wort stand in
// Strichen („- Niemand -") - ein Platzhalter-Gesicht neben echten Initialen.
// Geprueft am gerenderten Markup der Komponente und am Wortlaut jeder Sprache.
test('user multi-select: „Niemand" ohne Avatar und ohne Strich-Dekoration', () => {
  const src = read('../public/components/user-multi-select.ts');
  const start = src.indexOf('export function renderUserMultiSelect(');
  const body = src.slice(start, src.indexOf('\n}', start));
  const none = /<label class="([^"]*)">\s*<input[^>]*user-ms__none[^>]*>([\s\S]*?)<\/label>/.exec(body);
  assert.ok(none, 'die „Niemand"-Option ist nicht mehr als eigene Zeile gerendert');
  assert.doesNotMatch(none[2], /user-ms__avatar/, '„Niemand" traegt wieder einen Avatar');
  assert.match(none[1], /\buser-ms__option--none\b/, 'ohne Avatar braucht der Chip sein eigenes Polster');
  assert.match(read('../public/styles/user-multi-select.css'), /\.user-ms__option--none\s*\{[^}]*padding-inline-start/);
  const offenders = [];
  for (const file of readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'))) {
    const value = JSON.parse(read(`../public/locales/${file}`)).userMultiSelect?.nobody ?? '';
    if (/^[-\u2013\u2014]\s|\s[-\u2013\u2014]$/.test(value)) offenders.push(`${file}: ${value}`);
  }
  assert.deepEqual(offenders, [], '„Niemand" steht wieder in Strichen');
});

test('dynamic frontend translation key domains exist in every locale', () => {
  const familyRoles = ['dad', 'mom', 'parent', 'child', 'grandparent', 'relative', 'other'];
  const documentCategories = ['medical', 'school', 'identity', 'insurance', 'finance', 'home', 'vehicle', 'legal', 'travel', 'pets', 'warranty', 'taxes', 'work', 'other'];
  const documentVisibilities = ['family', 'restricted', 'private'];
  const dashboardBudgetLabels = ['catHousing', 'catFood', 'catTransport', 'catPersonalHealth', 'catLeisure', 'catShoppingClothing', 'catEducation', 'catFinancialOther', 'catEarnedIncome', 'catInvestmentIncome', 'catTransferGiftIncome', 'catGovernmentBenefits', 'catOtherIncome'];
  const splitGroupTypes = ['household', 'couple', 'travel', 'event', 'shopping', 'general'];
  const splitMethods = ['equal', 'exact', 'percentage', 'shares'];
  // Handpflege dieser Liste reicht nicht — sie hatte member_removed jahrelang
  // nicht. Der Guard „split activity feed translates every type the backend
  // writes" leitet die Typen direkt aus dem Server-Code ab.
  const splitActivityTypes = ['group_created', 'group_updated', 'group_archived', 'member_added', 'member_removed', 'guest_created', 'expense_created', 'expense_edited', 'expense_deleted', 'comment_added', 'payment_registered', 'payment_reversed', 'recurring_created', 'recurring_paused', 'recurring_resumed', 'recurring_generated'];

  const keys = [
    ...familyRoles.map((role) => `settings.familyRole${role.replace(/(^|_)([a-z])/g, (_, __, c) => c.toUpperCase())}`),
    ...documentCategories.map((category) => `documents.category.${category}`),
    ...documentVisibilities.map((visibility) => `documents.visibility.${visibility}`),
    ...dashboardBudgetLabels.map((key) => `budget.${key}`),
    ...splitGroupTypes.map((type) => `splitExpenses.groupType.${type}`),
    ...splitMethods.map((method) => `splitExpenses.splitHint.${method}`),
    ...splitActivityTypes.map((type) => `splitExpenses.activityType.${type}`),
  ];

  assertKeysExistInEveryLocale(keys);
});

test('settings information-architecture keys exist in every locale', () => {
  const keys = new Set();

  // Registry-derived labels/descriptions — the source of truth, never duplicated here.
  for (const domain of SETTINGS_DOMAINS) keys.add(domain.labelKey);
  for (const leaf of SETTINGS_LEAVES) {
    keys.add(leaf.labelKey);
    keys.add(leaf.descriptionKey);
  }

  // Shared Settings-IA copy that lives outside the registry but is part of the same surface.
  [
    // Shell chrome + overview headings.
    'settings.title',
    'settings.navigationLabel',
    'settings.breadcrumbLabel',
    'settings.backToSettings',
    'settings.loadError',
    'settings.retry',
    // Status-first integration copy + progressive disclosure.
    'settings.providerSpecific',
    'settings.moreProviders',
    // Apple-legacy copy.
    'settings.legacy',
    'settings.appleLegacyHint',
    // Document backup warning.
    'settings.documentStorageBackupWarning',
    // Kitchen active count.
    'settings.kitchenActiveCount',
    // App navigation section labels.
    'nav.sectionOverview',
    'nav.sectionPlan',
    'nav.sectionHousehold',
    'nav.sectionPeople',
    'nav.sectionFinance',
    'nav.sectionCustomModules',
    // Unauthorized / access-redirected notice.
    'settings.accessRedirected',
  ].forEach((key) => keys.add(key));

  assertKeysExistInEveryLocale([...keys]);
});

test('service worker knows every supported locale file', () => {
  // Seit R18 (Entscheidung 2026-10-07) ist APP_LOCALES die ZULASSUNG, nicht mehr
  // die Precache-Liste: vorab gecacht wird nur die Rueckfallsprache
  // (PRECACHED_LOCALES), jede andere beim ersten Abruf oder auf Zuruf der Seite
  // (CACHE_LOCALE) - und der Worker nimmt nur an, was in APP_LOCALES steht.
  // Seit dem Build (Phase 1a, Abschnitt D) schreibt Vite beide Listen in
  // dist/sw.js (`self.__LOCALES__`, `self.__PRECACHE__`); gelesen wird das Artefakt.
  const i18n = read('../public/i18n.ts');
  const sw = readDist('sw.js');
  const supportedLocales = [...i18n.match(/SUPPORTED_LOCALES\s*=\s*\[([^\]]+)\]/)?.[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  const localeFiles = readdirSync(new URL('../public/locales/', import.meta.url))
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.replace(/\.json$/, ''))
    .sort();
  const appLocalesBlock = sw.match(/^self\.__LOCALES__ = (\[.*\]);$/m)?.[1] ?? '[]';
  const knownLocales = /** @type {string[]} */ (JSON.parse(appLocalesBlock)).map((p) => p.replace(/^\/locales\/(.+)\.json(?:\?v=[\w-]+)?$/, '$1')).sort();

  assert.deepEqual(supportedLocales.sort(), localeFiles, 'SUPPORTED_LOCALES must match public/locales/*.json');
  assert.deepEqual(knownLocales, supportedLocales.sort(), 'Service worker APP_LOCALES must list every supported locale');
  assert.deepEqual(distPrecache().filter((p) => p.startsWith('/locales/')).map((p) => p.split('?')[0]), ['/locales/de.json'], 'the fallback locale is precached, no other');
});

test('service worker release caches track package and deployment revisions and include the early locale bootstrap', () => {
  // Quelle: beide Werte sind Tokens, die der Build einsetzt (scripts/build/service-worker.ts).
  // Artefakt: dist/sw.js traegt die Version aus package.json.
  const pkg = JSON.parse(read('../package.json'));
  const sw = read('../public/sw.js');
  const built = readDist('sw.js');
  const release = built.match(/const APP_RELEASE\s*=\s*['"]([^'"]+)['"]/)?.[1];

  assert.equal(release, pkg.version, 'Service worker APP_RELEASE must match package.json');
  assert.match(sw, /const APP_RELEASE\s*=\s*['"]__YUVOMI_APP_RELEASE__['"]/);
  assert.match(sw, /const APP_BUILD_REVISION\s*=\s*['"]__YUVOMI_BUILD_REVISION__['"]/);
  assert.match(sw, /const CACHE_RELEASE\s*=\s*`\$\{APP_RELEASE\}-\$\{APP_BUILD_REVISION\}`/);
  for (const cache of ['shell', 'locales', 'assets', 'api']) {
    assert.match(sw, new RegExp(`yuvomi-${cache}-\\$\\{CACHE_RELEASE\\}`));
  }
  assert.ok(distPrecache().some((url) => url.split('?')[0] === '/lang-init.js'), 'early lang/dir bootstrap must be available offline');
});

test('an announced update stops the router from loading further page modules (#616)', () => {
  const router = routerSource();

  // Die Modul-Map eines Dokuments lässt sich nicht leeren. Wird nach einem
  // SW-Update noch ein Seitenmodul nachgeladen, bindet der Browser es gegen die
  // bereits geladenen, alten geteilten Module - ein neu hinzugekommener Export
  // fliegt dann als SyntaxError auf. Erlaubt ist deshalb nur noch der Reload.
  assert.match(router, /shellStale\s*=\s*true;/, 'SW_UPDATED must mark the running shell as stale');
  assert.match(router, /if \(shellStale && reloadOnce\(\)\)/, 'importPage() must reload instead of importing a page module');
  assert.match(router, /function prefetchRoute\(path(?:, \{ now = false(?:, priority = null)? \} = \{\})?\) \{[\s\S]*?if \(shellStale\) return;/, 'prefetchRoute() must stop warming modules after an update');
  assert.doesNotMatch(
    router,
    /SW_UPDATED[\s\S]{0,400}moduleCache\.clear\(\)/,
    'moduleCache.clear() on SW_UPDATED is ineffective - it empties only the router map, not the document module map',
  );
});

test('runtime locale changes keep language and writing direction synchronized', () => {
  const i18n = read('../public/i18n.ts');
  const router = routerSource();

  assert.match(i18n, /const RTL_LOCALES\s*=\s*new Set\(\[['"]ar['"],\s*['"]fa['"]\]\)/);
  assert.match(i18n, /function applyDocumentLocale\(locale: string\)/);
  assert.match(i18n, /document\.documentElement\.lang\s*=\s*locale/);
  assert.match(i18n, /document\.documentElement\.dir\s*=\s*RTL_LOCALES\.has\(locale\)\s*\?\s*['"]rtl['"]\s*:\s*['"]ltr['"]/);
  assert.equal((i18n.match(/applyDocumentLocale\(/g) || []).length, 3);
  assert.match(
    router,
    /window\.addEventListener\(['"]locale-changed['"],\s*\(\)\s*=>\s*\{[\s\S]*rebuildNavigation\(\);[\s\S]*refreshCurrentRoute\(\);[\s\S]*\}\);/
  );
});

/**
 * DIE WERKZEUGE DER SEITENLEISTE SPRECHEN DIE NEUE SPRACHE (Codex an #1477,
 * Thread 4112556723). Suche und Einklappen stehen seit der Critique
 * 2026-09-26 in der Logo-Zeile - ausserhalb von `.nav-sidebar__items`, das
 * `rebuildNavigation()` neu baut. Ihre Namen wurden nur beim Aufbau der Shell
 * gesetzt, nach einem Sprachwechsel las der Screenreader (und der Tooltip)
 * weiter die alte Sprache. Gefahren wird die echte Funktion aus shell/router/sidebar-account.ts,
 * dazu die Zusage, dass der Sprachpfad sie aufruft.
 */
test('Suche und Einklappen der Seitenleiste folgen dem Sprachwechsel', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const router = routerSource();
  const fnSource = (name) => {
    const start = router.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `router.ts hat keine Funktion ${name}() mehr`);
    let depth = 0;
    for (let i = router.indexOf('{', start); i < router.length; i += 1) {
      if (router[i] === '{') depth += 1;
      else if (router[i] === '}' && --depth === 0) return router.slice(start, i + 1);
    }
    throw new Error(`${name}: keine schliessende Klammer`);
  };
  const el = () => {
    const attrs = new Map();
    return { attrs, setAttribute: (k, v) => attrs.set(k, String(v)), getAttribute: (k) => attrs.get(k) ?? null };
  };
  const search = el();
  const toggle = el();
  const root = { querySelector: (sel) => ({ '.nav-sidebar__search': search, '.nav-sidebar__toggle': toggle })[sel] ?? null };
  let locale = 'de';
  let collapsed = false;
  const context = createContext({
    t: (key) => `${locale}:${key}`,
    navigator: { platform: 'MacIntel' },
    document: {
      querySelector: (sel) => (sel === '.nav-sidebar__logo-actions' ? root : null),
      documentElement: { classList: { contains: (c) => c === 'sidebar-collapsed' && collapsed } },
    },
  });
  const sync = runInContext(`${['isApplePlatform', 'searchShortcutLabel', 'syncSidebarTools'].map(fnSource).join('\n')}\n;syncSidebarTools`, context);

  sync();
  assert.equal(search.getAttribute('aria-label'), 'de:nav.search (\u2318K)');
  assert.equal(toggle.getAttribute('aria-label'), 'de:nav.sidebarCollapse');
  locale = 'en';
  collapsed = true;
  sync();
  assert.equal(search.getAttribute('aria-label'), 'en:nav.search (\u2318K)', 'die Suche nennt sich nach dem Wechsel in der alten Sprache');
  assert.equal(search.getAttribute('title'), 'en:nav.search (\u2318K)', 'der Tooltip der Suche bleibt in der alten Sprache');
  assert.equal(toggle.getAttribute('aria-label'), 'en:nav.sidebarExpand', 'Einklappen nennt sich in der alten Sprache oder im falschen Zustand');
  assert.equal(toggle.getAttribute('title'), 'en:nav.sidebarExpand');

  const rebuild = /function rebuildNavigation\([\s\S]*?\n\}/.exec(router)?.[0] ?? '';
  assert.match(rebuild, /if \(updateLabels\) \{[\s\S]*?syncSidebarTools\(\);[\s\S]*?\n  \}/,
    'der Sprachpfad (rebuildNavigation mit updateLabels) zieht die Namen der Logo-Zeile nicht nach');
});

test('install prompt waits for initial translations before rendering text', () => {
  const i18n = read('../public/i18n.ts');
  const prompt = read('../public/components/yuvomi-install-prompt.ts');

  assert.match(i18n, /export function whenI18nReady/);
  assert.match(prompt, /import \{ t,\s*whenI18nReady \} from '\/i18n\.js';/);
  assert.match(prompt, /await whenI18nReady\(\)/);
});

test('date helpers produce local YYYY-MM-DD keys without toISOString slicing', async () => {
  const { toLocalDateKey } = await import('../public/shared/date.ts');
  const date = new Date(2026, 4, 24, 2, 30, 0);
  assert.equal(toLocalDateKey(date), '2026-05-24');
});

test('meals, budget and waste pages do not slice toISOString for date keys', () => {
  for (const file of ['../public/pages/meals.js', '../public/pages/budget.js', '../public/pages/waste.js']) {
    assert.doesNotMatch(read(file), /toISOString\(\)\.slice\(0,\s*10\)/, `${file} must use local date keys`);
  }
});

/**
 * Die geteilte Leiste trägt ZWEI Semantiken, und der Aufrufer muss sagen welche.
 *
 * Gemessener Anlass: sie schrieb unbesehen `role="tab"` samt `aria-controls` auf
 * eine Panel-ID, die nur `syncTabPanels` vergeben hätte - und die suchte
 * `[data-panel]`, ein Attribut, das der Guard weiter unten in dieser Datei
 * verbietet. Zehn Tabs zeigten damit auf nichts (Audit 2026-08-08, P1-1). Vier
 * davon waren gar keine Tabs, sondern Modulwechsel.
 *
 * Der Guard prüft die Bauform, nicht die Aufrufer: ein Default für `semantics`
 * wäre der Weg, auf dem sich die falsche Variante wieder still verbreitet.
 */
test('die geteilte Sub-Tab-Leiste verlangt eine erklärte Semantik und verspricht kein Panel ohne Panel', () => {
  const source = read('../public/utils/sub-tabs.ts');

  assert.match(source, /semantics !== 'nav' && semantics !== 'tabs'/,
    'renderSubTabs muss eine unbekannte Semantik ablehnen');
  assert.doesNotMatch(source, /semantics\s*=\s*['"]/,
    'semantics darf keinen Default haben - ein Default verbreitet die falsche Variante still');
  assert.match(source, /semantics === 'tabs' && typeof panelFor !== 'function'/,
    "eine Tablist ohne Panels ist eine Navigation - 'tabs' muss panelFor verlangen");

  // Navigation: echte Links mit aria-current, kein Tab-Vokabular.
  assert.match(source, /createElement\(isNav \? 'a' : 'button'\)/,
    'Zielorte sind Links, Sichten sind Buttons');
  assert.match(source, /setAttribute\('aria-current', 'page'\)/,
    'der aktive Zielort braucht aria-current="page"');

  // Tablist: aria-controls entsteht NUR mit aufgelöstem Panel.
  assert.match(source, /const panel = panelFor\(btn\.dataset\.tabId\);/,
    'die Panels kommen vom Aufrufer, nicht aus einer Attributsuche im Baum');
  assert.match(source, /if \(!panel\) \{\s*\n\s*btn\.removeAttribute\('aria-controls'\);/,
    'ohne Panel muss aria-controls WEG statt ins Leere zu zeigen');
  assert.match(source, /btn\.setAttribute\('aria-controls', panel\.id\)/,
    'aria-controls muss auf die ID des gefundenen Panels zeigen');
  assert.match(source, /panel\.setAttribute\('aria-labelledby', btn\.id\)/);
  // Auf die SUCHE prüfen, nicht auf die Zeichenfolge: der Kopf der Datei nennt
  // `[data-panel]` als abgelöstes Muster, und das soll er auch dürfen.
  assert.doesNotMatch(source, /querySelectorAll\(\s*'\[data-panel\]'\s*\)/,
    'die Suche nach dem gesperrten data-panel darf nicht zurückkommen');
});

/**
 * `will-change` ist ein Hinweis auf eine BEVORSTEHENDE Aenderung, keine
 * Grundausstattung: jedes Element damit haelt eine eigene Compositor-Ebene
 * samt Speicher, dauerhaft.
 *
 * Gemessener Anlass: die Regel stand fest auf `.swipe-row .shopping-item` und
 * `.swipe-row .task-card`. Im Demo-Seed trugen sie 26 Einkaufszeilen und 11
 * Aufgabenkarten gleichzeitig, im Ruhezustand - 54 Ebenen und ~15,2 MB auf
 * /tasks (Audit 2026-08-08, P2-1).
 *
 * HIER STEHT NUR DIE BAUFORM. Die eigentliche Groesse - waechst die Zahl der
 * Ebenen mit der Zeilenzahl? - kann ein Stylesheet-Scanner nicht sehen:
 * `.nav-sidebar__indicator` und `.nav-bottom__indicator` tragen dasselbe
 * `will-change` und sind einmalig, `.task-card` ist es nicht, und dem Selektor sieht man das
 * nicht an. Diese Frage misst Sonde 9 der Dokument-Guards am gerenderten
 * Dokument, ueber die Wiederholung der Klassensignatur.
 */

/**
 * Eine endlose Animation und ein `filter` gehoeren nicht auf DENSELBEN Kasten.
 *
 * Ein Filter wird fuer seinen Inhalt gerastert. Bewegt sich dieser Inhalt, faellt
 * die Rasterung in jedem Frame an - und eine endlose Animation laeuft, solange
 * die Seite offen ist, auch wenn niemand sie bedient. Gemessener Anlass:
 * `.lg-blob` trug `filter: blur(90px)` neben `animation: lg-drift ... infinite`
 * ueber vier Flaechen von 30-46vw; im Leerlauf fielen 60 auf ~20 fps, ein Melder
 * sah 100 % GPU (Issue #716). Die Reparatur trennte beides auf zwei Knoten. Den
 * Backdrop selbst gibt es seit R18 (2026-10-07) nicht mehr - die Regel bleibt,
 * weil sie fuer jedes kuenftige Lichtfeld gilt (das der Zugangsseiten steht
 * still und traegt keinen Filter).
 *
 * DIESER GUARD SIEHT NUR DEN FALL, IN DEM BEIDES IN EINER REGEL STEHT - und das
 * ist genau der Bestandsfall, aber nicht die ganze Regel: Filter und Animation
 * koennen ueber zwei Regeln zusammenkommen (Basis- und Variantenklasse), und
 * welche Werte am Ende auf einem Kasten liegen, weiss nur das gerenderte
 * Dokument. Die vollstaendige Fassung ist Sonde 16 der Dokument-Guards; sie ist
 * genauer und laeuft nicht in dieser Kette mit. Was hier steht, ist die
 * schnelle Rueckmeldung, nicht der Nachweis.
 */
test('kein endlos animiertes Element traegt in derselben Regel einen filter', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);
  const offenders = [];
  let seenEndless = 0;

  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    for (const { selector, body, at } of eachRule(read(`../public/styles/${file}`))) {
      if (!/\banimation(-iteration-count)?\s*:[^;]*\binfinite\b/.test(body)) continue;
      seenEndless += 1;
      // `backdrop-filter` filtert, was HINTER dem Kasten liegt, nicht seinen
      // Inhalt - es haengt nicht an der Bewegung dieses Elements. Gemessen
      // (Issue #716): Glasflaechen abzuschalten brachte 20 → 24 fps, der
      // Blur auf dem bewegten Element allein 20 → 60.
      const own = body.replace(/-webkit-backdrop-filter\s*:[^;]*;?/g, '')
        .replace(/\bbackdrop-filter\s*:[^;]*;?/g, '');
      const m = own.match(/(?:^|[;{\s])filter\s*:\s*([^;]+)/);
      if (!m || m[1].trim() === 'none') continue;
      offenders.push(`${file}${at.length ? ` [${at.join(' ')}]` : ''}: ${selector} -> filter: ${m[1].trim()}`);
    }
  }

  // Ohne diese Zusicherung waere der Guard gruen, sobald der Scanner das
  // Verzeichnis nicht mehr faende - eine leere Liste ist keine Zusicherung.
  assert.ok(seenEndless >= 5,
    `Nur ${seenEndless} endlose Animationen gefunden - der Scanner findet public/styles/ `
    + 'nicht mehr, statt nichts zu beanstanden.');

  assert.deepEqual(offenders.sort(), [],
    'Bewegung und Filter liegen auf demselben Element: der Browser rastert den Filter '
    + 'damit pro Frame neu, im Leerlauf und solange die Seite offen ist (Issue #716). '
    + 'Beides gehoert auf zwei Knoten - die aeussere Huelle bewegt sich, das Kind traegt '
    + `den Filter und steht still.\n${offenders.join('\n')}`);
});

/**
 * Eine Bewegung nennt ihre Kurve aus einem Token.
 *
 * DIE REGEL, NICHT DIE LISTE: geprueft wird die BAUART - eine `cubic-bezier(`-
 * Klammer in einem Stylesheet ausserhalb von tokens.css. Eine Allowlist der
 * bekannten Suender waere hier der falsche Bau gewesen: sie sagt zu jeder
 * NEUEN Datei ja, und genau so sind die drei Treffer entstanden, die diesen
 * Guard ausgeloest haben (Critique 2026-08-28).
 *
 * DER ANLASS: `rewards.css:250` fuehrte `cubic-bezier(0.22, 1, 0.36, 1)` - eine
 * VIERTE Kurve, die tokens.css nicht kennt und die niemand entschieden hat.
 * `layout.css:4909` und `settings.css:2985` schrieben dagegen `--ease-glass`
 * bzw. `--ease-out` woertlich aus: derselbe Wert, am Token vorbei. Der
 * Unterschied ist unsichtbar, solange niemand die Kurve aendert - und genau
 * dann faellt er auf, weil zwei Elemente der Aenderung nicht folgen.
 *
 * `tokens.css` ist ausgenommen, weil dort die Kurven DEFINIERT werden. Die vier
 * Namen (`--ease-out`, `--ease-in-out`, `--ease-glass`, `--ease-sidebar-glide`)
 * sind die vollstaendige Liste; wer eine fuenfte braucht, gibt ihr dort einen
 * Namen und einen Grund, statt sie in ein Bauteil zu schreiben. `--ease-in-out`
 * kam in Runde 3 (2026-09-26) fuer Hoehenwechsel dazu - mit Grund in tokens.css.
 */
test('keine Bewegungskurve steht ausserhalb von tokens.css als Literal', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);
  const offenders = [];
  let seenCurveTokens = 0;

  for (const { selector, body, at } of eachRule(read('../public/styles/tokens.css'))) {
    seenCurveTokens += (body.match(/--ease-[a-z-]+\s*:/g) || []).length;
  }

  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    if (file === 'tokens.css') continue;
    for (const { selector, body, at } of eachRule(read(`../public/styles/${file}`))) {
      if (!/cubic-bezier\s*\(/.test(body)) continue;
      const m = body.match(/[^;{]*cubic-bezier\s*\([^)]*\)[^;}]*/);
      offenders.push(`${file}${at.length ? ` [${at.join(' ')}]` : ''}: ${selector} -> ${(m ? m[0] : '').trim()}`);
    }
  }

  // Eine leere Liste ist keine Zusicherung: faende der Scanner tokens.css nicht
  // mehr, waere dieser Guard gruen, waehrend er nichts mehr liest.
  assert.ok(seenCurveTokens >= 3,
    `Nur ${seenCurveTokens} --ease-*-Definitionen in tokens.css gefunden - der Scanner `
    + 'liest die Token-Datei nicht mehr, statt nichts zu beanstanden.');

  assert.deepEqual(offenders.sort(), [],
    'Eine Bewegungskurve steht als Literal in einem Bauteil statt als Token. Wer '
    + '`--ease-out` oder `--ease-glass` woertlich ausschreibt, folgt einer spaeteren '
    + 'Aenderung des Tokens nicht mehr; wer eine unbekannte Kurve schreibt, fuehrt eine '
    + 'vierte Bewegungssprache ohne Entscheidung ein. Kurven werden in tokens.css '
    + `benannt und hier nur benutzt.\n${offenders.join('\n')}`);
});

/**
 * Das Wetter-Vokabular haelt an vier Enden zusammen.
 *
 * DIE LAGEN UND BAENDER STEHEN NICHT ALS LISTE HIER, sondern werden aus
 * dashboard.js gelesen - `weatherToneKey()` erzeugt sie, also ist sie die
 * Quelle. Eine Liste im Test waere die zweite Wahrheit, und genau die ist in
 * diesem Repo schon dreimal auseinandergelaufen (Modulzahl, Waehrungen,
 * Familientoene). Kommt eine siebte Lage dazu, faellt dieser Guard von selbst
 * um, statt sie durchzulassen.
 *
 * VIER ENDEN, WEIL EIN TON AN VIER STELLEN GLEICHZEITIG STEHEN MUSS:
 *   1. der Light-Wert in `:root`,
 *   2. der Dark-Wert - in BEIDEN Dark-Bloecken. Das ist die eigentliche
 *      Drift-Gefahr: tokens.css fuehrt @media(prefers-color-scheme) UND
 *      [data-theme="dark"], und wer nur einen bedient, baut einen Fehler, den
 *      genau die Haelfte der Nutzer sieht.
 *   3. die Aufloesungsregel in dashboard.css, die `[data-weather-tone="x"]`
 *      auf das Token abbildet - ohne sie steht das Attribut im DOM und faerbt
 *      nichts,
 *   4. und fuer jede Gangart eine Animation samt reduced-motion-Ausschalter.
 *
 * Guard-Ebene: Struktur (aus der JS-Abbildung abgeleitet) + Wert.
 */
test('jede Wetterlage traegt ihren Ton in beiden Themes und loest ihn auch auf', () => {
  const page = overviewBuildSource();
  const tokens = read('../public/styles/tokens.css');
  const css = read('../public/styles/dashboard.css');

  const toneFn = page.match(/function weatherToneKey\([\s\S]*?\n}/);
  assert.ok(toneFn, 'weatherToneKey() nicht gefunden - die Quelle der Lagen ist weg.');
  const tones = [...new Set([...toneFn[0].matchAll(/return '([a-z]+)'/g)].map((m) => m[1]))];
  assert.ok(tones.length >= 6, `Nur ${tones.length} Wetterlagen gelesen - die Signatur greift nicht mehr.`);

  const bandsDecl = page.match(/const WEATHER_BANDS = \[([^\]]+)\]/);
  assert.ok(bandsDecl, 'WEATHER_BANDS nicht gefunden.');
  const bands = [...bandsDecl[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  assert.ok(bands.length >= 5, `Nur ${bands.length} Temperaturbaender gelesen.`);

  const darkScheme = darkSchemeBlock(tokens);
  const darkAttr = darkAttrBlock(tokens);
  assert.ok(darkScheme && darkAttr, 'Ein Dark-Block von tokens.css ist nicht auffindbar.');

  const missing = [];
  const check = (name, attr) => {
    if (!new RegExp(`\\n\\s*--_${name}:\\s*#`).test(tokens)) missing.push(`tokens.css :root --_${name}`);
    if (!new RegExp(`--_${name}:\\s*#`).test(darkScheme[1])) missing.push(`tokens.css prefers-color-scheme --_${name}`);
    if (!new RegExp(`--_${name}:\\s*#`).test(darkAttr[1])) missing.push(`tokens.css [data-theme=dark] --_${name}`);
    if (!new RegExp(`--${name}:\\s*var\\(--_${name}\\)`).test(tokens)) missing.push(`tokens.css oeffentliches --${name}`);
    if (!css.includes(attr)) missing.push(`dashboard.css ${attr}`);
  };

  for (const tone of tones) check(`weather-${tone}`, `[data-weather-tone="${tone}"]`);
  for (const band of bands) check(`weather-band-${band}`, `[data-weather-band="${band}"]`);

  assert.deepEqual(missing, [], `Wetter-Vokabular unvollstaendig:\n${missing.join('\n')}`);
});

test('jede Bewegung des Wetter-Widgets steht unter einer Bewegungs-Bedingung', () => {
  const page = overviewBuildSource();
  const css = read('../public/styles/dashboard.css');

  // Seit 2c-1 liefert `weatherMotionKey` die Gangart als Wert; Kachel und Wand
  // (seit 2c-3 beide lit) binden ihn. Die Gangarten stehen deshalb als
  // Rueckgabewerte dort, nicht als Attributtext.
  const motionFn = page.match(/function weatherMotionKey\([\s\S]*?\n}/);
  assert.ok(motionFn, 'weatherMotionKey() nicht gefunden.');
  assert.match(page, /data-weather-motion=\$\{weatherMotionKey\(current\.icon\) \|\| nothing\}/,
    'die Wand-Flaeche nimmt dieselbe Gangart');
  assert.match(page, /data-weather-motion=\$\{motion \? motion : nothing\}/, 'die Kachel bindet dieselbe Gangart');
  const motions = [...new Set([...motionFn[0].matchAll(/(?:return|:)\s*'([a-z]+)'/g)].map((m) => m[1]))];
  assert.ok(motions.length >= 4, `Nur ${motions.length} Gangarten gelesen - die Signatur greift nicht mehr.`);

  // DIE SIGNATUR IST „Wetter-Selektor + animation", NICHT EINE LISTE VON
  // GANGARTEN. Ein Guard ueber die vier bekannten Namen waere beim fuenften
  // gruen geblieben - genau der Fehler, den die Umstellung auf
  // `no-preference` gerade behoben hat. Er faellt hier ueber die BAUART:
  // jede Regel, die eine Wetter-Flaeche animiert, muss unter einer
  // prefers-reduced-motion-Bedingung stehen.
  const stray = [];
  let seen = 0;
  for (const rule of eachRule(css)) {
    if (!/weather-widget|weather-forecast|wall-weather|data-weather-motion/.test(rule.selector)) continue;
    if (!/\banimation(-name|-delay|-duration)?\s*:\s*(?!none)/.test(rule.body)) continue;
    seen += 1;
    const gated = rule.at.some((at) => /prefers-reduced-motion/.test(at));
    // ZWEI BAUARTEN BRAUCHEN DIE BEDINGUNG NICHT, und beide sind das Gegenteil
    // von Umgebungsbewegung:
    //   - der Wand-Nachtmodus HAELT Bewegung an, statt sie zu starten;
    //   - der Ladekringel des Aktualisieren-Knopfs ist Rueckmeldung auf eine
    //     angestossene Aktion und laeuft nur, solange die Anfrage laeuft. Auch
    //     unter reduzierter Bewegung muss erkennbar bleiben, dass etwas
    //     passiert - Apple laesst seine Aktivitaetsanzeigen aus demselben Grund
    //     drehen. Die Zusicherung darunter belegt, dass er wirklich fluechtig
    //     ist; ohne sie waere das hier eine Ausnahme auf Zuruf.
    const transient = /--spinning/.test(rule.selector);
    if (!gated && !/data-wall-night/.test(rule.selector) && !transient) {
      stray.push(`${rule.selector} -> ${rule.body.trim().slice(0, 60)}`);
    }
  }
  assert.ok(seen >= 6, `Nur ${seen} animierte Wetter-Regeln gesehen - die Signatur greift nicht mehr.`);
  assert.deepEqual(stray, [],
    'Bewegung am Wetter-Widget ohne Bewegungs-Bedingung. Sie gehoert in den\n'
    + '`@media (prefers-reduced-motion: no-preference)`-Block in dashboard.css -\n'
    + 'eine nachgeschobene `animation: none`-Gegenregel verliert gegen jeden\n'
    + `Selektor mit einem Zusatz mehr (gemessen am fallenden Regen).\n${stray.join('\n')}`);

  // Und die Gegenrichtung: der Block muss jede Gangart auch wirklich fuehren.
  const inBlock = [...eachRule(css)]
    .filter((rule) => rule.at.some((at) => /prefers-reduced-motion:\s*no-preference/.test(at)))
    .map((rule) => rule.selector).join('\n');
  const missing = motions.filter((m) => !inBlock.includes(`[data-weather-motion="${m}"]`));
  assert.deepEqual(missing, [], `Gangart ohne Animation: ${missing.join(', ')}`);
  assert.match(inBlock, /weather-widget__glyph::before/, 'der Lichthauch muss im Bewegungsblock atmen');

  // Die Ausnahme oben gilt nur, solange sie fluechtig IST: die Klasse wird um
  // die Anfrage herum gesetzt und wieder entfernt. Bliebe sie stehen, waere
  // aus der Rueckmeldung eine Dauerbewegung ohne Ausschalter geworden.
  // Seit DW-P3-3 die Statusdrehung der Knoepfe (`.btn--loading`): die Klasse
  // `weather-widget__refresh--spinning` hatte keine Regel, der Kringel drehte nie.
  assert.match(page, /classList\.add\('btn--loading'\)/,
    'der Ladekringel muss beim Anstossen gesetzt werden');
  assert.match(page, /classList\.remove\('btn--loading'\)/,
    'der Ladekringel muss wieder entfernt werden - sonst ist er keine Rueckmeldung, sondern Dauerbewegung');
});

/**
 * Jedes benutzte Token muss auch existieren.
 *
 * DIE GEGENRICHTUNG WAR ABGEDECKT, DIESE NICHT. Alle Token-Guards des Repos
 * pruefen „kein Literal im Stylesheet". Dass ein *benutztes* Token auch
 * *definiert* ist, prueft keiner - und ein `var(--x)` ohne Fallback auf ein
 * undefiniertes Token ist ungueltig: die ganze Deklaration faellt weg, der
 * Wert wird geerbt. Das sieht man nicht im Diff, sondern nur im Browser, und
 * auch dort nur, wenn man weiss, wie es aussehen sollte.
 *
 * Vier Faelle standen so in der App (Audit 2026-08-08); der Scanner fand einen
 * fuenften, den der Audit nicht hatte:
 *   --color-warning-text  ein Warnhinweis, der wie normaler Text aussah
 *   --color-primary       Endglied einer var()-Kette, damit die ganze Kette
 *   --text-tertiary       heisst --color-text-tertiary
 *   --space-1h/-2h        Namen, die die Skala nicht kannte
 *
 * MIT FALLBACK ZAEHLT AUCH. `var(--space-1h, 6px)` funktioniert und ist
 * trotzdem der Fehler: der Fallback verdeckt, dass die Stufe fehlt, und der
 * Wert steht dann ausserhalb der Skala statt in ihr.
 * Guard-Ebene 3 (statisch ueber public/).
 */
test('jedes benutzte Design-Token ist auch definiert', () => {
  // walkFrontendFiles kennt nur html/js - die Tokens leben aber in CSS.
  const walkCss = (dir) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })
    .flatMap((entry) => {
      const path = `${dir}${entry.name}`;
      if (entry.isDirectory()) return entry.name === 'vendor' ? [] : walkCss(`${path}/`);
      return entry.isFile() && entry.name.endsWith('.css') ? [path] : [];
    });
  const files = [...walkFrontendFiles('../public/'), ...walkCss('../public/')];
  assert.ok(files.length > 100, `Nur ${files.length} Dateien gescannt - der Scanner findet public/ nicht mehr.`);
  assert.ok(files.some((f) => f.endsWith('tokens.css')), 'tokens.css muss im Scan liegen');

  // Kommentare raus: der Kopf von tokens.css erklaert die Konvention anhand von
  // `--_name` und `--neutral-*`, und ein Scanner, der das fuer Nutzung haelt,
  // meldet die Doku als Verstoss.
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

  const defined = new Set();
  const setFromJs = new Set();
  const used = new Map();

  for (const file of files) {
    const src = strip(read(file));
    for (const m of src.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) defined.add(m[1]);
    // Zur Laufzeit gesetzte Properties (--active-module-accent u.a.) sind
    // definiert, nur eben nicht im Stylesheet.
    for (const m of src.matchAll(/(?:setProperty|styleProps)\(\s*['"`](--[a-zA-Z0-9_-]+)/g)) setFromJs.add(m[1]);
    for (const m of src.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)(\$\{)?\s*(,)?/g)) {
      // `var(--chart-series-${i})` ist ein zusammengesetzter Name; welches
      // Glied dabei herauskommt, weiss erst die Laufzeit.
      if (m[2]) continue;
      const entry = used.get(m[1]) ?? { withFallback: false, bare: false, files: new Set() };
      if (m[3]) entry.withFallback = true; else entry.bare = true;
      entry.files.add(file.replace('../public/', ''));
      used.set(m[1], entry);
    }
  }

  assert.ok(defined.size > 300, `Nur ${defined.size} Tokens gefunden - der Scanner liest tokens.css nicht mehr.`);
  assert.ok(used.size > 300, `Nur ${used.size} Token-Nutzungen gefunden - der Scanner misst nichts.`);

  const offenders = [...used]
    .filter(([name]) => !defined.has(name) && !setFromJs.has(name))
    .map(([name, entry]) => `${name} (${entry.bare ? 'ohne Fallback' : 'mit Fallback'}) in ${[...entry.files].join(', ')}`);

  assert.deepEqual(offenders, [],
    'Benutzte Tokens ohne Definition:\n  ' + offenders.join('\n  ')
    + '\nOhne Fallback faellt die ganze Deklaration weg. Mit Fallback funktioniert sie und der Wert '
    + 'steht trotzdem ausserhalb der Skala - dann fehlt die Stufe, nicht der Fallback.');
});

/**
 * Wer einen Shadow Root aufmacht, bringt den Motion-Schutz selbst mit.
 *
 * Der globale `*, *::before, *::after`-Block in reset.css endet an der
 * Schattengrenze - ein Selektor steigt nicht in einen Shadow Tree hinab.
 * Gemessen: unter emuliertem `prefers-reduced-motion: reduce` lieferte
 * dieselbe Deklaration im Light DOM 0s und im Shadow Tree 0.35s (Audit
 * 2026-08-08, P2-2). Betroffen war der PWA-Installationsbanner, also die erste
 * Begegnung mit der App auf dem Telefon.
 *
 * Der Guard prueft eine REGEL ueber alle Komponenten, keine Datei: heute gibt
 * es genau einen Shadow-DOM-Bewohner, und die naechste Komponente mit
 * `attachShadow` faende die Zusage sonst wieder offen.
 */
test('jede Shadow-DOM-Komponente bringt ihren eigenen reduced-motion-Block mit', () => {
  const offenders = [];

  for (const file of walkFrontendFiles('../public/components/')) {
    const source = read(file);
    if (!/attachShadow\(/.test(source)) continue;
    // Nur Bewegung zaehlt: eine Komponente ohne Transition/Animation braucht
    // keinen Schutz und soll auch keinen leeren Block tragen muessen.
    if (!/transition:\s*(?!none)|animation:\s*(?!none)/.test(source)) continue;

    if (!/@media \(prefers-reduced-motion: reduce\)/.test(source)) {
      offenders.push(file.replace('../public/', ''));
    }
  }

  assert.deepEqual(offenders, [],
    'Shadow-DOM-Komponenten mit Bewegung, aber ohne eigenen reduced-motion-Block:\n  '
    + offenders.join('\n  ')
    + '\nDer globale Block in reset.css erreicht keinen Shadow Tree. PRODUCT.md sagt zu, dass jede '
    + 'Animation prefers-reduced-motion respektiert - diese Zusage muss die Komponente selbst halten.');
});

test('das Install-Banner faellt nicht in die abgeloeste Welt zurueck', () => {
  const source = read('../public/components/yuvomi-install-prompt.ts');

  // Acht Token-Fallbacks stammten aus der Vor-Redesign-Palette (#5b2fd4 Violett,
  // #e8e7e2 warmes Beige, ...). Alle acht Token existieren heute, die Fallbacks
  // waren also tot - und haetten die Komponente beim Wegfall eines Tokens in die
  // abgeloeste Welt zurueckgefaerbt (Audit 2026-08-08, P3-2). Ein var() ohne
  // Fallback ist hier das ehrlichere Verhalten: der Token-Existenz-Guard
  // oben deckt den Wegfall ab, ein Fallback wuerde ihn nur verstecken.
  assert.doesNotMatch(source, /var\(\s*--[a-zA-Z0-9_-]+\s*,/,
    'Token-Fallbacks in der Komponente - der Token-Existenz-Guard deckt den Wegfall ab, '
    + 'ein Fallback konserviert nur eine alte Palette.');

  // Der Rueckweg darf nicht an einem Ereignis haengen, das ohne Transition
  // ausbleibt - sonst bleibt das Host-Element samt Listenern im Dokument.
  assert.match(source, /setTimeout\(finish/,
    '_remove() braucht eine Frist als zweiten Weg hinaus (transitionend feuert ohne Transition nie)');
});

/**
 * DER NACHLAUF HAENGT AM ZUSTAND, NICHT AN DER ANWESENHEIT.
 *
 * `:root:has(yuvomi-install-prompt)` war immer wahr: das Element steht statisch
 * in index.html, rendert 0x0 solange keine Anzeigebedingung erfuellt ist, und
 * auf iOS feuert `beforeinstallprompt` nie. Der 89px-Fallback sprang damit
 * dauerhaft an - JEDER Scrollport der App reservierte 105px fuer ein Banner,
 * das keiner je gesehen hat (gemessen: 21,2% der Kalender-Rasterhoehe bei
 * 390px, 23,9% bei 320px, dieselben 105px in den Notizen).
 *
 * Zwei Enden, zwei Zusicherungen: das CSS muss den Zustand ABFRAGEN, und das
 * Bauteil muss ihn SETZEN. Nur eines von beiden zu pruefen laesst die Regel
 * still zerfallen, sobald die andere Seite umgebaut wird.
 */
test('der Install-Nachlauf haengt am gerenderten Banner, nicht an seiner Existenz', () => {
  const layout = read('../public/styles/layout.css');
  const source = read('../public/components/yuvomi-install-prompt.ts');

  const setzer = layout.match(/:root:has\(yuvomi-install-prompt([^)]*)\)\s*\{[^}]*--install-prompt-tail/);
  assert.ok(setzer, 'die Regel, die --install-prompt-tail setzt, muss ueber :root:has(yuvomi-install-prompt...) laufen');
  assert.match(setzer[1], /\[[a-z-]+\]/,
    'das :has()-Argument braucht ein Zustands-Attribut. Ohne eines fragt der Selektor nur, ob das '
    + 'Element im DOM steht - und das ist es immer (index.html). Gemessen: 105px Nachlauf unter '
    + 'jedem Scrollport der App, dauerhaft, ohne je ein Banner zu zeigen.');

  const attr = setzer[1].match(/\[([a-z-]+)\]/)[1];
  assert.match(source, new RegExp(`setAttribute\\(\\s*SHOWN_ATTR|setAttribute\\(\\s*['"\`]${attr}['"\`]`),
    `das Bauteil muss ${attr} setzen, wenn das Banner steht - sonst fragt das CSS einen Zustand ab, den niemand meldet`);
  assert.match(source, new RegExp(`removeAttribute\\(\\s*SHOWN_ATTR|removeAttribute\\(\\s*['"\`]${attr}['"\`]`),
    `das Bauteil muss ${attr} beim Abbau wieder entfernen`);
});

/**
 * EINE LIFECYCLE-METHODE JE KLASSE - und das ist keine Stilfrage.
 *
 * `yuvomi-install-prompt` hatte ZWEI `disconnectedCallback`. In einer
 * JS-Klasse gewinnt die spaetere Definition kommentarlos: der Listener-Abbau
 * der ersten lief nie. Nach jedem Entfernen blieben `beforeinstallprompt`,
 * `locale-changed` und ein Click-Zaehler auf `document` haengen - letzterer
 * schrieb bei JEDEM Klick der Sitzung weiter in localStorage, obwohl das
 * Banner weg war. Beide Fassungen sahen fuer sich richtig aus; nur ihre
 * Koexistenz war der Fehler.
 *
 * Als REGEL ueber alle Komponenten, nicht als Einzelfall: eine Namensliste
 * haette den naechsten Fall in der naechsten Datei nicht gesehen.
 */
/**
 * JS UND CSS SCHALTEN AN DERSELBEN SCHWELLE.
 *
 * Der Kalender fragte viermal `(max-width: 639px)` ab, waehrend
 * `calendar.css` bei `max-width: 640px` schaltete. Bei GENAU 640px war die
 * Seite in zwei Zustaenden zugleich: das CSS hatte die Termin-Chips schon auf
 * Punkte reduziert, das JS hielt noch die Desktop-Klicklogik - ein Tap musste
 * einen 10px-Punkt treffen statt die ganze Zelle.
 *
 * Als REGEL ueber alle Seiten: jede `matchMedia`-Grenze muss eine Grenze
 * sein, die im CSS derselben Seite (oder in layout.css) auch vorkommt. Eine
 * Zahl, die nur eine der beiden Seiten kennt, ist per Konstruktion eine
 * Schwelle, an der sie auseinanderlaufen.
 */
test('jede matchMedia-Grenze einer Seite kennt ihr CSS auch', () => {
  // SEITENWEISE, NICHT UEBER ALLE STYLESHEETS - die erste Lehre aus diesem
  // Guard. Die Urfassung sammelte die Grenzen aller Dateien in EINEN Satz;
  // damit war `639px` „gedeckt", weil schedule.css und split-expenses.css es
  // fuehren, und der Guard blieb gruen, als ich den Fehler zur Gegenprobe
  // wieder einbaute. Ein Breakpoint ist nur dort eine Deckung, wo er auf
  // DIESELBEN Elemente wirkt - deshalb baut `own` je Seite auf.
  //
  // GEZAEHLT WIRD DIE SCHWELLE, NICHT DIE ZAHL - die zweite Lehre.
  // `max-width: 639px` und `min-width: 640px` sind DIESELBE Schwelle (die
  // Grenze gehoert der grossen Seite, siehe test:typography);
  // `max-width: 640px` ist dagegen die Schwelle 641, die kein Stylesheet
  // fuehrt. Die Vorfassung sammelte nackte Zahlen: als der Breakpoint-Sweep
  // das CSS auf die Paarung 639 zog und die matchMedia-Aufrufe von Kalender,
  // Essensplan und Dokumenten bei 640 stehen blieben, deckte ausgerechnet das
  // `min-width: 640px` aus layout.css die falsche Zahl ab. Der Guard blieb
  // gruen an genau dem Fehler, gegen den er geschrieben wurde.
  const threshold = (kind, px) => (kind === 'max' ? Number(px) + 1 : Number(px));
  const BOUNDARY = /\(\s*(min|max)-width:\s*(\d+)px\s*\)/g;

  const shared = new Set();
  for (const file of ['layout.css', 'tokens.css', 'list-row.css', 'panel.css', 'sub-tabs.css']) {
    for (const m of read(`../public/styles/${file}`).matchAll(BOUNDARY)) {
      shared.add(threshold(m[1], m[2]));
    }
  }

  const offenders = [];
  for (const path of walkJsFiles('../public/pages/')) {
    // The stylesheet belongs to the page, also for a part of a folder page (pages/tasks/views/list.ts -> tasks.css).
    const page = path.slice('../public/pages/'.length).split('/')[0].replace(/\.(?:js|ts)$/, '');
    const cssPath = `../public/styles/${page}.css`;
    const own = new Set(shared);
    if (existsSync(new URL(cssPath, import.meta.url))) {
      for (const m of read(cssPath).matchAll(BOUNDARY)) own.add(threshold(m[1], m[2]));
    }

    // JEDES Media-Query-LITERAL der Datei, nicht nur die direkt an
    // `matchMedia()` uebergebenen. Die erste Fassung suchte
    // `matchMedia('(max-width: …` - und wurde in dem Moment blind, in dem der
    // Kalender seine vier Literale zu EINER Konstante zusammenzog, also genau
    // durch die Aufraeumarbeit, die dieser Guard absichern soll. Beide
    // Gegenproben (639px, 641px) blieben gruen. Ein Guard, der die gute Form
    // nicht mehr prueft, prueft nichts.
    for (const m of withoutBlockComments(read(path)).matchAll(/['"`]\(\s*(min|max)-width:\s*(\d+)px\s*\)['"`]/g)) {
      if (!own.has(threshold(m[1], m[2]))) {
        offenders.push(`${path}: schaltet an der Schwelle ${threshold(m[1], m[2])}px (${m[1]}-width: ${m[2]}px), aber weder ${page}.css noch die geteilten Stylesheets kennen diese Schwelle`);
      }
    }
  }

  assert.deepEqual(offenders, [],
    'matchMedia-Grenze ohne Entsprechung im eigenen CSS - an genau dieser Zahl laufen Layout und '
    + 'Verhalten auseinander:\n  ' + offenders.join('\n  '));
});

test('keine Komponente definiert dieselbe Lifecycle-Methode zweimal', () => {
  const LIFECYCLE = ['connectedCallback', 'disconnectedCallback', 'adoptedCallback', 'attributeChangedCallback'];
  const offenders = [];

  for (const file of walkJsFiles('../public/components/')) {
    const src = read(file);
    for (const name of LIFECYCLE) {
      const treffer = [...src.matchAll(new RegExp(`^\\s{2}(?:async\\s+)?${name}\\s*\\(`, 'gm'))];
      if (treffer.length > 1) {
        offenders.push(`${file}: ${name} ist ${treffer.length}x definiert`);
      }
    }
  }

  assert.deepEqual(offenders, [],
    'doppelte Lifecycle-Methode - die spaetere ueberschreibt die fruehere lautlos:\n  '
    + offenders.join('\n  '));
});

test('der Hinweis am Formularlabel ist eine Klasse, kein Inline-Design-Wert', () => {
  assert.match(read('../public/styles/layout.css'), /\.form-label__hint \{[\s\S]{0,200}?color: var\(--color-text-tertiary\)/,
    'die abgestufte Label-Ergaenzung gehoert ins Stylesheet');
  assert.match(read('../public/pages/notes.js'), /<span class="form-label__hint">/,
    'notes.js muss die Klasse nutzen statt drei Werte inline zu schreiben');
});

// R18: AN DER AUSLOESESCHWELLE IST DAS ETIKETT GANZ ZU LESEN. Das Reveal-Panel
// ist die halbe Zeile breit und zentrierte Icon und Wort in dieser Haelfte -
// bei 390px also 97px von der Kante, waehrend die Geste nach 80px ausloest. Bei
// 86px aufgedeckter Breite standen "Abh" und ein halber Haken. Der Inhalt
// gehoert in den Streifen, den die Schwelle aufdeckt; die Flaeche darf breiter
// bleiben. Gehalten wird die RECHNUNG, nicht ein Wortlaut: Schwelle in JS und
// CSS sind derselbe Wert, und der Inhaltskasten jeder Seite ist genau sie breit.
test('R18: das Wisch-Etikett steht im Streifen, den die Ausloeseschwelle aufdeckt', () => {
  const swipe = read('../public/utils/swipe-row.ts');
  const threshold = Number(swipe.match(/export const SWIPE_THRESHOLD = (\d+);/)?.[1]);
  assert.ok(threshold > 0, 'SWIPE_THRESHOLD in swipe-row.js nicht gefunden');
  const token = read('../public/styles/tokens.css').match(/--swipe-threshold:\s*(\d+)px;/)?.[1];
  assert.equal(Number(token), threshold, '--swipe-threshold (tokens.css) und SWIPE_THRESHOLD (swipe-row.js) sind derselbe Weg');

  const rules = [...eachRule(read('../public/styles/layout.css'))];
  const bodies = (selector) => rules.filter((r) => r.at.length === 0 && r.selector.trim() === selector).map((r) => r.body).join(';');
  const base = bodies('.swipe-reveal');
  const width = base.match(/(?:^|;)\s*width:\s*(\d+)%/)?.[1];
  assert.ok(width, 'Reichweite: die Panelbreite steht in Prozent der Zeile');

  // Was vom Panel hinter der Karte bleibt, wird Polster: Panelbreite minus
  // Schwelle, auf der Seite, die NICHT aufgedeckt wird.
  const hidden = new RegExp(`calc\\(\\s*${width}%\\s*-\\s*var\\(--swipe-threshold\\)\\s*\\)`);
  for (const [side, prop, wrong] of [
    ['leading', 'padding-inline-end', 'padding-inline-start'],
    ['trailing', 'padding-inline-start', 'padding-inline-end'],
  ]) {
    const body = bodies(`.swipe-reveal--${side}`);
    assert.match(body, new RegExp(`${prop}:\\s*${hidden.source}`),
      `.swipe-reveal--${side}: der Inhalt steht nicht im aufgedeckten Streifen (${prop} fehlt)`);
    assert.doesNotMatch(body, new RegExp(`${wrong}\\s*:`), `.swipe-reveal--${side}: Polster auf der aufgedeckten Seite`);
    assert.doesNotMatch(body, /padding-(?:left|right)\s*:/, 'logische Seiten - in RTL liegt der Streifen am anderen Ende');
  }
  // Und das Wort darf im Streifen umbrechen, statt ueber seine Kante zu laufen.
  assert.match(base, /overflow-wrap:\s*anywhere/);
  assert.match(base, /text-align:\s*center/);
});

test('die Wischgeste setzt und loest das Compositor-Versprechen selbst', () => {
  const swipe = read('../public/utils/swipe-row.ts');
  const layout = read('../public/styles/layout.css');

  // `:not(.swipe-reveal)` und nicht `:first-child`: die Reveal-Panels stehen im
  // Markup VOR der Karte, der alte Selektor promotete also das falsche Element
  // (und faerbte im Geschwister-Guard darunter das fuehrende Panel um).
  assert.match(layout, /\.swipe-row--armed > :not\(\.swipe-reveal\) \{\s*\n\s*will-change: transform;/,
    'die geteilte Buehne traegt das Versprechen, nicht die einzelnen Module');
  assert.match(layout, /\.swipe-row--swiping > :not\(\.swipe-reveal\) \{/,
    'die Traegerflaeche gehoert auf die bewegte Karte, nicht auf ein Reveal-Panel');
  assert.doesNotMatch(layout, /\.swipe-row--(?:armed|swiping) > :first-child/,
    ':first-child trifft in einer Wischzeile immer das Panel, nie die Karte');
  assert.match(swipe, /addEventListener\('touchstart'[\s\S]{0,900}?arm\(\);/,
    'gesetzt wird bei touchstart - bei der ersten Bewegung waere es einen Frame zu spaet');
  assert.match(swipe, /addEventListener\('touchcancel'/,
    'ein abgebrochener Kontakt muss die Ebene ebenfalls freigeben');
  assert.match(swipe, /disarm\(animate \? SWIPE_RESET_MS : 0\)/,
    'die Ebene faellt erst nach der Rueckfeder-Animation weg');

  for (const [file, selector] of [['shopping.css', '.shopping-item'], ['tasks.css', '.task-card']]) {
    const css = read(`../public/styles/${file}`);
    const body = [...eachRule(css)].find((rule) => rule.selector === `.swipe-row ${selector}`)?.body ?? '';
    assert.doesNotMatch(body, /will-change/,
      `${file}: die Dauerregel auf ${selector} darf nicht zurueckkommen`);
  }
});

/**
 * Der Wischhinweis kostet hoechstens eine Einblendung je Seitenbesuch.
 *
 * Sein Budget ist app-weit und drei Einblendungen gross. Alle vier rufenden
 * Module rufen ihn aus einem NEU-RENDER-Pfad heraus - `updateItemsList`,
 * `bindContent`, `renderList`, `renderTaskList` haengen an Sortier-, Filter-
 * und Loeschvorgaengen. Ohne Sperre verbrauchten drei Filterklicks das ganze
 * Budget, bevor der Nutzer je eine Zeile gesehen hatte, und die Nudge-Animation
 * spielte nach jedem Loeschen erneut.
 *
 * Die Sperre gehoert ins geteilte Modul und nicht an die vier Aufrufstellen:
 * vier richtig gesetzte Aufrufe waeren vier Annahmen, die beim naechsten Umbau
 * wieder wandern - genau so ist der Aufruf aus `renderListContent` in die
 * Render-Pfade gerutscht.
 */
test('der Wischhinweis feuert hoechstens einmal je Seitenbesuch', () => {
  const swipe = appSourceAsJs('utils/swipe-row.ts');
  const fn = swipe.match(/export function maybeShowSwipeHint\([\s\S]*?\n\}/);
  assert.ok(fn, 'expected maybeShowSwipeHint to exist');

  assert.match(fn[0], /if \(hintShownForPath === location\.pathname\) return;/,
    'die Sperre muss VOR der Arbeit stehen, sonst zaehlt jeder Re-Render mit');
  assert.match(swipe, /^let hintShownForPath\s*= null;$/m,
    'die Sperre gehoert auf Modulebene - der Pfad als Schluessel laesst den Hinweis bei einem spaeteren Besuch wieder zu');
  assert.ok(
    fn[0].indexOf('hintShownForPath = location.pathname') > fn[0].indexOf("querySelector('.swipe-row')"),
    'gesetzt wird die Sperre erst, wenn eine Zeile da war - eine leere Liste darf den Besuch nicht verbrauchen',
  );

  // localStorage kann werfen (Safari privat, blockierter Storage), und dieser
  // Aufruf steht mitten im Render-Pfad - in shopping.js sogar VOR
  // updateCheckedActions(). noticeSwappedSides im selben Modul bringt dafuer
  // seit jeher ein try/catch mit.
  for (const access of fn[0].matchAll(/localStorage\.\w+\(/g)) {
    const before = fn[0].slice(0, access.index);
    assert.ok(
      before.lastIndexOf('try {') > before.lastIndexOf('} catch'),
      `ungeschuetzter localStorage-Zugriff in maybeShowSwipeHint: ${access[0]}`,
    );
  }
  assert.ok([...fn[0].matchAll(/localStorage\.\w+\(/g)].length >= 2,
    'Reichweiten-Nachweis: kein localStorage-Zugriff gefunden - der Guard prueft nichts mehr');
});

/**
 * Jede Frontend-Datei parst.
 *
 * KLINGT TRIVIAL, IST ES NICHT: eine Datei unter `public/` wird nur dann
 * geparst, wenn irgendein Test sie importiert. Wer keinen hat, faellt erst im
 * Browser auf - und ein Modul, das beim Laden wirft, laesst die Seite leer,
 * waehrend die Dokument-Sonden dort brav „keine Verstoesse" melden.
 *
 * Gemessener Anlass: ein HTML-Kommentar IN einem Template-Literal enthielt
 * Backticks (`<!-- KEIN \`aria-controls\` ... -->`) - die schliessen das
 * Literal, und calendar.js parste nicht mehr. Aufgefallen ist es erst in
 * `test:calendar`, mitten in einem Suite-Lauf, und in einer parallel laufenden
 * Browser-Suite fuehrte es zu gruenen Sonden auf einer kaputten Seite.
 *
 * Der Preis ist ein Bruchteil einer Sekunde je Datei; der Nutzen ist, dass der
 * Fehler dort gemeldet wird, wo er entstanden ist.
 */
test('jede .js- und .ts-Datei unter public/ ist syntaktisch gueltiges ESM', () => {
  const files = walkJsFiles('../public/');

  const offenders = [];
  for (const file of files) {
    try {
      // TypeScript parst im Prozess (0,5 s fuer alle): das Entfernen der Typen wirft bei jedem Syntaxfehler
      // und bei jeder Syntax, die sich nicht entfernen laesst (enum, namespace).
      if (file.endsWith('.ts')) { appSourceAsJs(file.slice('../public/'.length)); continue; }
      // `node --check` liest den Modultyp aus package.json ("type": "module"),
      // parst also als ESM - `import`/`export` auf oberster Ebene sind erlaubt.
      execFileSync(process.execPath, ['--check', fileURLToPath(new URL(file, import.meta.url))], { stdio: 'pipe' });
    } catch (err) {
      const detail = String(err.stderr || err.message).split('\n').find((l) => /SyntaxError/.test(l)) || String(err.message).slice(0, 120);
      offenders.push(`${file.replace('../public/', '')}: ${detail.trim()}`);
    }
  }

  assert.deepEqual(offenders, [],
    'Dateien, die nicht parsen:\n  ' + offenders.join('\n  ')
    + '\nHaeufigste Ursache: ein Backtick in einem Kommentar INNERHALB eines Template-Literals.');
});

/**
 * ZU DIESER REGEL GIBT ES HIER BEWUSST KEINEN GUARD.
 *
 * „Loest dieses `aria-controls` auf, wenn das Element sichtbar ist?" ist eine
 * Frage an das DOKUMENT, und jede statische Naeherung ist entweder blind oder
 * falsch - beides gemessen, nicht vermutet:
 *
 *   Massstab DATEI    gruen mit wieder eingebautem Verstoss. `#cal-search-bar`
 *                     steht sehr wohl in calendar.js, nur in einem Template,
 *                     das erst beim Oeffnen der Suche eingefuegt wird.
 *   Massstab TEMPLATE rot beim Verstoss, aber zusaetzlich drei Fehltreffer
 *                     (budget-body, housekeeping-content, rewards-content) -
 *                     dort liegt das Ziel in einem anderen Template, das
 *                     IMMER mitgerendert wird. Der Verweis loest auf.
 *
 * Die Regel gehoert deshalb auf Guard-Ebene 4: Sonde 10 der Dokument-Guards
 * loest jedes `aria-controls`/`aria-labelledby`/`aria-describedby` im
 * gerenderten Dokument auf - ueber 16 Routen und 6 anonyme Seiten, beide
 * Groessenklassen. Sie hat den Fall auch gefunden (Audit-Nachmessung
 * 2026-08-08); der Audit selbst hatte ihn uebersehen.
 *
 * Ein Guard, der nicht rot werden kann, ist eine Hoffnung - und einer, der bei
 * korrektem Code rot wird, wird abgeschaltet. Beide waeren schlechter als der
 * ehrliche Verweis auf die Ebene, die es messen kann.
 */

test('module-specific settings leaves only reference their owned preferences and endpoints', () => {
  const ownership = {
    '../public/settings/pages/modules-kitchen.ts': {
      endpoints: ['/preferences'],
      preferences: ['meal_type_names', 'visible_meal_types'],
    },
    '../public/settings/pages/modules-calendar.ts': {
      endpoints: [
        '/preferences',
        '/preferences/holidays/countries',
        '/preferences/holidays/groups/',
        '/preferences/holidays/subdivisions/',
        '/preferences/holidays/sync',
      ],
      preferences: [
        'calendar_default_duration',
        'week_start',
        'holiday_country',
        'holiday_subdivision',
        'holiday_group',
        'holiday_show_public',
        'holiday_show_school',
        'holiday_public_color',
        'holiday_school_color',
        'holiday_extra_regions',
        'holiday_last_sync',
      ],
    },
    '../public/settings/pages/modules-options.ts': {
      endpoints: ['/preferences'],
      preferences: ['budget_mode', 'budget_month_start', 'health_cycle_enabled', 'housekeeping_payment_tasks', 'tasks_subtasks_expanded', 'tasks_show_creator', 'schedule_hidden_templates', 'contact_name_order'],
    },
  };

  for (const [file, approved] of Object.entries(ownership)) {
    /* OHNE KOMMENTARE ZAEHLEN. Der Schluessel-Regex unten ist
     * `preferences\.<wort>`, und genau so liest sich auch ein DATEINAME im
     * Fliesstext: ein Kommentar, der auf `routes/preferences.js` verweist,
     * wurde als Praeferenz-Schluessel `js` gezaehlt und der Guard rot, obwohl
     * die Datei nichts Neues anfasste. Gemessen, bevor das hier stand: von den
     * drei Blaettern verliert keines einen echten Schluessel durch das
     * Strippen - alle stehen im Code, nicht nur in der Beschreibung. */
    const source = settingsSheetSource(file.replace(/^.*\/|\.ts$/g, '')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
    const endpoints = [
      ...source.matchAll(/\bapi\.(?:get|put|post|patch|delete)\(\s*`([^`$]*)/g),
      ...source.matchAll(/\bapi\.(?:get|put|post|patch|delete)\(\s*['"]([^'"]+)/g),
    ].map((match) => match[1]);
    // getPreferences()/savePreferences() sind `/preferences` - der Cache steht
    // dazwischen, der Endpunkt bleibt derselbe (Critique 2026-07-27).
    if (/\b(?:get|save)Preferences\(/.test(source)) endpoints.push('/preferences');
    const preferenceKeys = new Set(
      [...source.matchAll(/\b(?:preferences|preferenceData)\.([a-z][a-z0-9_]*)/g)]
        .map((match) => match[1]),
    );
    for (const match of source.matchAll(/savePreferences\(\s*\{([\s\S]*?)\}\s*\)/g)) {
      for (const keyMatch of match[1].matchAll(/\b([a-z][a-z0-9_]*)\s*:/g)) {
        preferenceKeys.add(keyMatch[1]);
      }
    }

    assert.deepEqual(
      [...new Set(endpoints)].sort(),
      [...approved.endpoints].sort(),
      `${file} must only call its approved endpoints`,
    );
    assert.deepEqual(
      [...preferenceKeys].sort(),
      [...approved.preferences].sort(),
      `${file} must only reference its owned preference keys`,
    );
  }
});

// `api.get('/preferences')` liefert den `{ data }`-Envelope, `getPreferences()`
// dagegen das bereits entpackte Objekt. Beim Umstellen der Blaetter auf den
// Cache blieb in modules-navigation.ts ein `?.data` stehen: `preferences` war ab
// v1.49.0 dauerhaft leer, `disabled_modules` kam nie an, und jede abgehakte
// Checkbox sprang beim Re-Render zurueck (#615). Der Guard laeuft ueber jede
// Datei, die den Cache benutzt - eine Allowlist deckte nur diese eine Datei ab,
// nicht die Regel.
test('preferences cache consumers never unwrap a data envelope', () => {
  const consumers = walkJsFiles('../public/').filter((file) => /\bgetPreferences\(/.test(read(file)));
  assert.ok(consumers.length >= 8, 'expected the settings leaves to read preferences through the cache');

  for (const file of consumers) {
    const source = read(file);
    assert.doesNotMatch(
      source,
      /getPreferences\(\)\s*\)*\s*\??\.data\b/,
      `${file} must not read .data off getPreferences() - it already returns the preferences object`,
    );

    const bindings = [...source.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+getPreferences\(\)/g)]
      .map((match) => match[1]);
    for (const call of settledCalls(source)) {
      call.entries.forEach((entry, index) => {
        if (/\bgetPreferences\(/.test(entry) && call.names[index]) bindings.push(`${call.names[index]}.value`);
      });
    }

    for (const binding of bindings) {
      assert.doesNotMatch(
        source,
        new RegExp(`${escapeForRegExp(binding)}\\s*\\??\\.data\\b`),
        `${file} must not read .data off the cached preferences (${binding})`,
      );
    }
  }
});

test('wer an der Frische haengt UND offline gecacht wird, liest ueber getWithSource', () => {
  // DIE KOPPLUNG, DIE SONST STILL IST. Eine Seite, deren Entscheidung von der
  // FRISCHE einer Antwort abhaengt, darf eine aus dem Offline-Cache nicht wie
  // eine frische behandeln: `networkFirstApi` gibt sie mit Status 200 zurueck,
  // sie kann beliebig alt sein, und eine Mutation leert diesen Cache nicht (nur
  // Logout tut das). Der Merker faellt dann, oder es wird gegen veraltete
  // Referenzlisten gefiltert.
  //
  // DIE BETROFFENEN SEITEN WERDEN ABGELEITET, NICHT GEPFLEGT. Die erste Fassung
  // fuehrte eine Liste von drei Dateinamen - und liess damit genau die Sorte
  // Geschwister durch, fuer die sie gedacht war: `pantry.js` fehlte eine Runde
  // lang, `tasks.js` eine weitere. Erkannt wird die Abhaengigkeit stattdessen an
  // zwei Strukturmerkmalen, die eine Seite nicht zufaellig traegt:
  //   - eine `pending…`-Map: ausstehende Schreibvorgaenge, die ein Laden raeumt
  //   - ein `…Stale`-Feld: „diese Referenzlisten sind nicht nachweislich frisch"
  // Woran eine Seite erkannt wird, die an der Frische einer Antwort haengt.
  // Die Liste darf wachsen; dass sie nicht VERALTET, sichert die Selbstprobe
  // ganz unten.
  const MARKER = [
    // `(?:<...>)?`: ein TS-Ordner schreibt den Typ der Karte dazu (`new Map<number, ...>(`).
    /const intents\s*=\s*new Map(?:<[^(]*>)?\(/,        // Absichten neben dem Serverstand
    /const pending[A-Z]\w*\s*=\s*new Map(?:<[^(]*>)?\(/, // aeltere Schreibweise desselben
    /const settledAt\s*=\s*new Map(?:<[^(]*>)?\(/,       // Bestaetigungszeit je Eintrag
    /^\s*\w*[sS]tale:\s/m,                   // Referenzlisten mit Frische-Flag
    /\{\s*fresh:\s/,                         // Ladeergebnis mit Frische-Flag
    /\bstartLiveRefresh\(/,                  // laedt von selbst neu (#2994): eine Kopie waere kein neuer Stand
  ];

  const sw = read('../public/sw.js');
  const whitelist = sw.match(/const API_CACHE_WHITELIST\s*=\s*\[([^\]]*)\]/)?.[1];
  assert.ok(whitelist, 'API_CACHE_WHITELIST in sw.js nicht gefunden - der Guard liest ins Leere');
  const cached = [...whitelist.matchAll(/'([^']+)'/g)].map((m) => m[1]);

  // A folder page (pages/calendar/) counts as one page under its former name, read as a whole.
  const seiten = [...new Set(pageSourceFiles().map(formerPageName))];

  const verletzt = [];
  const ungeprueft = [];
  let geprueft = 0;
  for (const datei of seiten) {
    const src = read(`../public/pages/${datei}`);
    const haengtAnFrische = MARKER.some((re) => re.test(src));
    if (!haengtAnFrische) { ungeprueft.push({ datei, src }); continue; }
    // Der Modulpfad einer Seite traegt ihren Dateinamen - und der Guard glaubt
    // das nicht, sondern verlangt, dass die Seite ihn auch wirklich liest.
    const pfad = `/${datei.replace(/\.js$/, '')}`;
    if (!cached.includes(pfad)) continue;
    if (!new RegExp(`api\\.get(WithSource)?\\([\`'"]${pfad}`).test(src)) continue;
    geprueft += 1;
    if (!/getWithSource\(/.test(src)) verletzt.push(`${datei} (Pfad ${pfad})`);
  }

  // REICHWEITE VOR DEM URTEIL: faende der Guard gar keine Seite, waere er
  // gruen, ohne je etwas geprueft zu haben - dieselbe Falle wie beim
  // Browser-Ketten-Guard weiter oben.
  assert.ok(geprueft > 0,
    'keine einzige Seite geprueft - Merkmale oder Whitelist-Format haben sich geaendert');

  // UND DIE MERKMALE PRUEFEN SICH SELBST. Eine Seite, die `getWithSource`
  // benutzt, haengt nachweislich an der Frische - wird sie von keinem Merkmal
  // erkannt, ist die Merkmalsliste veraltet und der Guard blind.
  //
  // Genau das ist am 09.09. passiert: die Merker-Karten hiessen `pendingChecks`
  // und `pendingQuantity`, der Umbau nannte sie `intents`, und damit sah der
  // Guard nur noch `tasks.js`. Die Reichweiten-Zusicherung darueber blieb
  // gruen, weil EINE Seite ja noch erkannt wurde - ein Rueckbau von
  // `shopping.js` auf `api.get()` waere unbemerkt durchgegangen.
  const blind = ungeprueft
    .filter(({ src }) => /getWithSource\(/.test(src))
    .map(({ datei }) => datei);
  assert.deepEqual(blind, [],
    `benutzt getWithSource(), wird aber von keinem Merkmal erkannt: ${blind.join(', ')} - `
    + 'die Merkmalsliste MARKER ist veraltet, und der Guard prueft diese Seite nicht mehr');
  assert.deepEqual(verletzt, [],
    `haengt an der Frische und steht in API_CACHE_WHITELIST, liest aber nicht ueber `
    + `api.getWithSource(): ${verletzt.join(', ')} - eine gecachte Antwort raeumt dort `
    + 'den Merker fuer ausstehende Bearbeitungen oder wird als frische Referenz gelesen');
});

// What a disclosure and a setting row say about their control: test-settings-components-browser.js.

test('die Display-Leiste filtert haushaltweit abgeschaltete Module', () => {
  // ROUTER.JS IST BROWSER-GEKOPPELT UND NICHT IMPORTIERBAR, deshalb misst diese
  // Suite ihn am Quelltext (dieselbe Begruendung wie test-router-guest-guard.js).
  // Der Display-Zweig gibt eine FESTE Liste zurueck - was ein Wandtablett darf,
  // steht fest, was es GIBT, entscheidet der Haushalt. Ohne den Filter stuende
  // ein abgeschalteter Kalender in der Leiste und schickte beim Antippen auf
  // die Uebersicht zurueck, weil `navigate()` ihn ohnehin abweist.
  const source = routerSource();
  const zweig = source.slice(source.indexOf('function navItems(')).match(/access_scope === 'display'\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(zweig, 'der Display-Zweig in navItems() steht noch da');
  assert.match(zweig[0], /_disabledModules\.has\(/, 'er filtert die abgeschalteten Module');
  // Das Dashboard ist die Startseite und laesst sich nicht abschalten - es darf
  // nicht mit herausfallen, sonst haette ein Tablett gar keine Leiste mehr.
  assert.match(zweig[0], /'dashboard'/);
});

test('mobile navigation derives five stable destinations from three favorites', () => {
  const source = routerSource();

  assert.match(source, /const\s+MOBILE_FAVORITE_COUNT\s*=\s*3/);
  assert.match(source, /resolveMobileNavOrder/);
  assert.match(source, /function\s+mobileFavoriteItems/);
  assert.match(source, /function\s+buildBottomNavItems/);
});

test('jede verwendete btn--Variante ist im Stylesheet definiert', () => {
  // `btn--danger-outline` wurde an zehn Stellen verwendet, war aber nirgends
  // definiert: der Button fiel auf die UA-Farbe `buttontext` zurück (im Dark
  // Mode 1.32:1). Undefinierte Utility-Klassen sind unsichtbare Bugs.
  const css = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((file) => file.endsWith('.css'))
    .map((file) => read(`../public/styles/${file}`))
    .join('\n');
  const defined = new Set([...css.matchAll(/\.(btn--[a-z0-9-]+)/g)].map((m) => m[1]));

  const used = new Set();
  for (const file of walkFrontendFiles('../public/')) {
    if (file.includes('/vendor/') || file.includes('lucide')) continue;
    // Lookbehind grenzt gegen fremde Blöcke ab: `task-status-btn--done` ist
    // keine Variante von `.btn`.
    for (const match of read(file).matchAll(/(?<![\w-])btn--[a-z0-9-]+/g)) used.add(match[0]);
  }

  const missing = [...used].filter((cls) => !defined.has(cls)).sort();
  assert.deepEqual(missing, [], `btn-Varianten ohne CSS-Regel: ${missing.join(', ')}`);
});

test('Sync-Kontolisten decken die Grid-Spalte, damit mobil nichts abgeschnitten wird', () => {
  const settings = settingsStyles();
  // Ohne minmax(0, 1fr) wächst die implizite Spalte auf max-content: eine lange
  // Konto-URL schob die Aktionsleiste bei 375px aus dem Viewport.
  assert.match(
    settings,
    /\.settings-sync-accounts\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
  );
  assert.match(
    settings,
    /\.settings-status-summary__details li\s*\{[^}]*overflow-wrap:\s*anywhere/,
  );
  assert.match(
    settings,
    /\.caldav-calendars-summary\s*\{[^}]*min-height:\s*var\(--target-lg\)/,
  );
  // Genau EINE Rahmenebene, und zwar um das Konto: die Karte trägt den Rahmen,
  // die Statuszeile darin ist Kopfzeile ohne eigene Fläche. Ohne diese Grenze
  // verliert „Trennen" bei mehreren Konten seinen Besitzer.
  // Rahmenfarbe aus der Tinte gemischt, nicht --color-border: das ist im Dark
  // Mode dunkler als die Kartenfläche und damit unsichtbar (gemessen 1.06:1).
  assert.match(
    settings,
    /\.caldav-account-item\s*\{[\s\S]*?border:\s*var\(--space-px\) solid color-mix\(in srgb, var\(--color-text-primary\)/,
  );
  assert.match(
    settings,
    /\.caldav-account-item \.settings-status-summary\s*\{[^}]*border:\s*0/,
  );
  assert.match(
    settings,
    /\.caldav-account-item \.settings-disclosure\s*\{[^}]*border:\s*0/,
  );
  // Glas-Tokens sind weiß-transparent und auf der weißen Karte unsichtbar -
  // deshalb Flächen-Tokens, oben positiv gepinnt.
  assert.doesNotMatch(
    settings,
    /\.caldav-account-item\s*\{[^}]*border:\s*var\(--space-px\) solid var\(--glass-border-subtle\)/,
  );
});

test('mobile navigation uses neutral inactive wells and one active indicator', () => {
  const layout = read('../public/styles/layout.css');

  assert.match(
    layout,
    /\.nav-item__icon-well\s*\{[\s\S]*?background:\s*var\(--color-surface-elevated\)/,
  );
  assert.match(
    layout,
    /\.nav-item\[aria-current="page"\] \.nav-item__icon-well,[\s\S]*?background:\s*transparent/,
  );
  assert.doesNotMatch(layout, /\.nav-bottom__indicator\s*\{[\s\S]*?width\s+0\.45s/);
});

test('mobile navigation Quiet Precision keeps state feedback stable and accessible', () => {
  const layout = read('../public/styles/layout.css');
  const glass = read('../public/styles/glass.css');
  // Exakt gelesen: seit R18 steht `html.page-swapping .nav-bottom__indicator`
  // (Uebergangsname) VOR der Regel der Pille, und `cssRuleBody` faende dessen
  // Rumpf - der Guard gegen die width-Transition darunter waere blind.
  const indicatorRule = [...eachRule(layout)].find((r) => r.selector.trim() === '.nav-bottom__indicator')?.body ?? '';
  assert.match(indicatorRule, /position:\s*absolute/, 'Vorbedingung: die Regel der Pille ist gefunden');
  const indicatorSurfaceRule = cssRuleBody(layout, '.nav-bottom__indicator::before');
  const indicatorSurfaceGlass = cssRuleBody(glass, '.nav-bottom__indicator::before');
  const focusRule = cssRuleBody(layout, '.nav-bottom .nav-item:focus-visible');
  const pressedWellRule = cssRuleBody(layout, '.nav-bottom .nav-item:active .nav-item__icon-well');

  assert.match(indicatorSurfaceRule, /inset-inline:\s*var\(--space-1\)/);
  assert.doesNotMatch(indicatorRule, /transition:[^;]*\bwidth\b/);
  // Gesucht ist die REGEL, die das aktive Tab-Bar-Label faerbt, nicht ihre
  // Selektorliste: die Erweiterung um die Sidebar (Runde 6, Phase 3) haette
  // eine wortwoertliche Suche gebrochen, ohne dass sich an der Zusage etwas
  // aendert. Ein Guard auf eine Schreibweise ist ein Guard auf die Formatierung.
  //
  // Die alte Fassung suchte `\{[\s\S]*?color:\s*var\(` und lief dabei ueber die
  // Regelgrenze hinaus - sie matchte irgendwo spaeter in layout.css und war
  // damit grün, ohne die Regel zu lesen. `[\s\S]*?` kennt kein `}`.
  const activeNavLabelRule = [...eachRule(layout)].find(({ selector }) =>
    selector.includes('.nav-bottom .nav-item--active .nav-item__label'))?.body ?? '';
  // Der Ink-Mix aus Phase 0b: 70 % Akzent auf der Primaertinte. Roher Akzent
  // auf akzent-getoenter Flaeche riss AA in zwei von vier Modulen.
  //
  // DIE FARBE IST SEIT 2026-08-10 DIE STIMME, NICHT DER MODULTON. Die Leiste
  // ist Shell: sie sieht in jedem Modul gleich aus, sonst wechselt der Rahmen
  // der App mit dem Zimmer (Eine-Stimme-Regel, DESIGN.md). Der Ink-Mix bleibt,
  // seine Begruendung haengt an der getoenten Flaeche darunter, nicht daran,
  // WELCHE Farbe sie toent.
  assert.match(
    activeNavLabelRule,
    /color:\s*color-mix\(\s*in srgb,\s*var\(--color-accent\)\s*70%,\s*var\(--color-text-primary\)\s*\)/,
  );
  assert.match(
    activeNavLabelRule,
    /font-weight:\s*var\(--font-weight-semibold\)/,
  );
  // Fokusring liegt AUSSEN um die Icon-Well (nicht innen ins Item) — so ist er
  // für Tastatur-/Sehbeeinträchtigte klar zu orten statt hinter Icon+Label zu
  // verschwinden.
  assert.match(focusRule, /outline:\s*none/);
  const focusWellRule = cssRuleBody(layout, '.nav-bottom .nav-item:focus-visible .nav-item__icon-well');
  // Breite und Offset kommen aus den geteilten Fokus-Tokens (tokens.css §7b),
  // vorher aus --space-0h. Die FARBE wich frueher ab (--item-module-accent: ein
  // Nav-Item zeigt auf SEIN Modul); mit der Eine-Stimme-Regel ist die Ausnahme
  // entfallen - ein Fokusring, der pro Tab die Farbe wechselt, macht aus einer
  // Tastatur-Affordanz fuenf.
  assert.match(focusWellRule, /outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring-color\)/);
  assert.match(focusWellRule, /outline-offset:\s*var\(--focus-ring-offset\)/);
  assert.match(focusWellRule, /--focus-ring-color:\s*var\(--color-accent\)/);
  // Die Stufe kommt seit R22 aus dem Druckzustand-Token (tokens.css), kein Literal.
  assert.match(pressedWellRule, /transform:\s*translateY\(var\(--space-px\)\) scale\(var\(--press-scale-sm\)\)/);
  assert.doesNotMatch(layout, /(^|\n)\.nav-item:active\s*\{[\s\S]*?transform:/);
  assert.doesNotMatch(layout, /\.nav-bottom \.nav-item:active\s*\{[\s\S]*?transform:/);
  // EINE Tint-Schicht: der Akzent-Fill sitzt am Indikator selbst; das ::before
  // trägt nur noch den Specular-Highlight (kein zweiter Tint → keine matschige
  // Kante der gleitenden Pille).
  assert.match(
    glass,
    /\.nav-bottom__indicator\s*\{[\s\S]*?background:\s*color-mix\(in srgb,\s*var\(--color-accent\)/,
  );
  assert.doesNotMatch(indicatorSurfaceGlass, /background:/);
  assert.match(
    glass,
    /@media \(prefers-reduced-transparency: reduce\)[\s\S]*?\.nav-bottom__indicator\s*\{[\s\S]*?background:/,
  );
  assert.match(
    layout,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.nav-bottom \.nav-item:active \.nav-item__icon-well\s*\{[\s\S]*?transform:\s*none/,
  );
  assert.match(
    layout,
    /@media \(prefers-contrast: more\)[\s\S]*?\.nav-item\[aria-current="page"\],\s*\.nav-item--active\s*\{[\s\S]*?text-decoration:\s*underline/,
  );
  assert.match(
    layout,
    /@media \(forced-colors: active\)[\s\S]*?\.nav-item\[aria-current="page"\],\s*\.nav-item--active\s*\{[\s\S]*?border-bottom:\s*2px solid Highlight/,
  );
});

test('More-Sheet honours prefers-reduced-motion (no vestibular slide-up)', () => {
  const layout = read('../public/styles/layout.css');

  // Normalzustand: der Slide trägt einen transform-Transition.
  assert.match(cssRuleBody(layout, '.more-sheet'), /transition:\s*transform/);

  // Reduced-Motion: der translateY-Slide wird durch einen bewegungsfreien
  // Opacity-Fade ersetzt — der Transform snappt ohne Bewegung.
  assert.match(
    layout,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.more-sheet\s*\{[\s\S]*?transition:\s*opacity[\s\S]*?opacity:\s*0/,
  );
  assert.match(
    layout,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.more-sheet\[aria-hidden="false"\]\s*\{[\s\S]*?opacity:\s*1/,
  );

  // Das Such-Overlay der More-Sheet teilt denselben Slide und muss ebenfalls
  // bewegungsfrei faden.
  assert.match(cssRuleBody(layout, '.search-overlay'), /transition:\s*transform/);
  assert.match(
    layout,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.search-overlay\s*\{[\s\S]*?transition:\s*opacity[\s\S]*?opacity:\s*0/,
  );
});

test('bottom-nav labels wrap to two lines instead of clipping across locales', () => {
  const layout = read('../public/styles/layout.css');
  const labelRule = cssRuleBody(layout, '.nav-bottom .nav-item__label');

  // Zweizeiliges Wrapping statt Single-Line-Ellipsis; Langwörter brechen um.
  assert.match(labelRule, /white-space:\s*normal/);
  assert.match(labelRule, /-webkit-line-clamp:\s*2/);
  assert.match(labelRule, /overflow-wrap:\s*anywhere/);

  // Die Items-Reihe wächst mit dem Inhalt (min-height statt fixer Höhe).
  // Die Regel, deren Selektor GENAU die Kapsel ist: `cssRuleBody` findet auch
  // das Ende eines laengeren Selektors, und seit R18 steht davor
  // `html.page-swapping .nav-bottom__items` (der Uebergangsname sitzt am Glas).
  // Dieselbe Falle wie in test-mobile-scroll-layout.js (G1, 2026-09-28).
  const itemsRule = [...eachRule(layout)].find((r) => r.selector.trim() === '.nav-bottom__items')?.body ?? '';
  assert.match(itemsRule, /min-height:\s*var\(--nav-height-mobile\)/);
  assert.doesNotMatch(itemsRule, /(^|[^-])height:\s*var\(--nav-height-mobile\)/);

  // Longest-String-Guard: kein bottom-bar-Nav-Label darf so lang werden, dass
  // selbst zwei Zeilen in einem ~72px-Slot es nicht mehr fassen.
  const NAV_KEYS = [
    'dashboard', 'calendar', 'tasks', 'notes', 'kitchen', 'contacts', 'birthdays',
    'budget', 'documents', 'housekeeping', 'rewards', 'health', 'settings', 'more',
    'shopping', 'meals', 'recipes',
  ];
  const localeFiles = readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'));
  const offenders = [];
  for (const file of localeFiles) {
    const nav = JSON.parse(read(`../public/locales/${file}`)).nav || {};
    for (const key of NAV_KEYS) {
      const value = nav[key];
      if (typeof value === 'string' && value.length > 24) offenders.push(`${file}:nav.${key} (${value.length}) "${value}"`);
    }
  }
  assert.deepEqual(offenders, [], `bottom-bar nav labels over 24 chars need a shorter canonical label:\n${offenders.join('\n')}`);
});

test('bottom-nav icon-well fills the 44x44 touch-comfort zone', () => {
  const layout = read('../public/styles/layout.css');
  const tokens = read('../public/styles/tokens.css');
  const wellRule = cssRuleBody(layout, '.nav-bottom .nav-item__icon-well');

  // Sichtbares Well: 44 breit × 40 hoch (kein 32px-Streifen mehr).
  assert.match(wellRule, /width:\s*var\(--target-base\)/);
  assert.match(wellRule, /height:\s*var\(--target-md\)/);
  assert.doesNotMatch(wellRule, /height:\s*var\(--target-sm\)/);

  // Bar-Höhe innerhalb der iOS/Android-Norm (≥60px exkl. Safe-Area).
  assert.match(tokens, /--nav-height-mobile:\s*6[0-4]px/);
});

test('bottom nav keeps a navigation landmark with a disclosure button, not a tablist', () => {
  const source = routerSource();

  // Landmark statt ARIA-Tablist (Navigation, keine Tabs in einem Tabpanel).
  assert.match(source, /bottomNav\.setAttribute\('aria-label', t\('nav\.navigation'\)\)/);
  assert.doesNotMatch(source, /'role',\s*'tablist'/);
  assert.doesNotMatch(source, /setAttribute\('role', 'tab'\)/);

  // More bleibt ein korrekter Disclosure-Button.
  assert.match(source, /moreBtn\.setAttribute\('aria-expanded', 'false'\)/);
  assert.match(source, /moreBtn\.setAttribute\('aria-controls', 'more-sheet'\)/);
});

test('kitchen tab discloses its (variable) destination in the accessible name', () => {
  const source = routerSource();

  // Beide Zustände legen die Sektion offen — inaktiv nicht mehr nur "Küche".
  assert.match(
    source,
    /function kitchenNavAriaLabel\(path\)\s*\{[\s\S]*?nav\.kitchenActiveLabel[\s\S]*?nav\.kitchenGoLabel[\s\S]*?\}/,
  );
  assertKeysExistInEveryLocale(['nav.kitchenGoLabel']);

  // Der Zielhinweis trägt den {{section}}-Platzhalter in jeder Locale.
  const localeFiles = readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'));
  for (const file of localeFiles) {
    const value = JSON.parse(read(`../public/locales/${file}`)).nav?.kitchenGoLabel;
    assert.match(value ?? '', /\{\{section\}\}/, `${file}: nav.kitchenGoLabel must interpolate {{section}}`);
  }
});

test('mobile bottom navigation remains visible while content scrolls', () => {
  const source = routerSource();
  const layout = read('../public/styles/layout.css');

  assert.doesNotMatch(source, /initNavHideOnScroll/);
  assert.doesNotMatch(layout, /\.nav-bottom--hidden\s*\{/);
});

test('More sheet closes route clicks through delegated handler after rebuilds', () => {
  const source = routerSource();

  assert.match(source, /sheet\.addEventListener\('click',\s*\(e\) =>/);
  assert.match(source, /e\.target\.closest\('\[data-route\]'\)/);
  assert.doesNotMatch(source, /sheet\.querySelectorAll\('\[data-route\]'\)\.forEach/);
});

test('More sheet search trigger is a native button with visible focus styling', () => {
  const router = routerSource();
  const layout = read('../public/styles/layout.css');
  const focusRule = cssRuleBody(layout, '.more-sheet__search:focus-visible');

  assert.match(router, /const moreSearchBar = document\.createElement\('button'\)/);
  assert.match(router, /moreSearchBar\.type = 'button'/);
  assert.doesNotMatch(router, /moreSearchBar\.setAttribute\('role',\s*'button'\)/);
  assert.match(focusRule, /outline:/);
  assert.match(focusRule, /box-shadow:/);
});

test('SPA navigation can move focus to main content after route changes', () => {
  const source = routerSource();

  assert.match(source, /main\.tabIndex\s*=\s*-1/);
  assert.match(source, /function\s+focusMainContentAfterNavigation/);
  // Der Aufruf steht seit #1657 in navigate() im eigenen Modul; der Router
  // reicht die Funktion als Abhaengigkeit hinein.
  assert.match(source, /createNavigate\(routerState, \{[^}]*\bfocusMainContentAfterNavigation\b[^}]*\}\)/);
  assert.match(read('../public/utils/router-navigate.ts'), /focusMainContentAfterNavigation\(basePath/);
});

test('bottom navigation labels are constrained against localized overflow', () => {
  const layout = read('../public/styles/layout.css');
  const labelRule = cssRuleBody(layout, '.nav-item__label');

  assert.match(labelRule, /max-width:\s*100%/);
  assert.match(labelRule, /overflow:\s*hidden/);
  assert.match(labelRule, /text-overflow:\s*ellipsis/);
  assert.match(labelRule, /white-space:\s*nowrap/);
});

test('mobile bottom navigation avoids clipped Android labels and sparse icon spacing', () => {
  const layout = read('../public/styles/layout.css');
  const navItemRule = cssRuleBody(layout, '.nav-bottom .nav-item');
  const iconWellRule = cssRuleBody(layout, '.nav-bottom .nav-item__icon-well');
  const labelRule = cssRuleBody(layout, '.nav-item__label');

  assert.match(navItemRule, /padding-block:\s*var\(--space-0h\)/);
  assert.match(iconWellRule, /width:\s*var\(--target-base\)/);
  // Well 44×40 (--target-md) füllt die Komfortzone besser als das alte 44×32.
  assert.match(iconWellRule, /height:\s*var\(--target-md\)/);
  assert.match(iconWellRule, /border-radius:\s*var\(--radius-full\)/);
  assert.match(labelRule, /line-height:\s*1\.2/);
});

/**
 * Verborgene Reveal-Aktionen bleiben nicht klickbar.
 *
 * Ein Element, das im Ruhezustand `opacity: 0` trägt und per :hover/:focus-within
 * eingeblendet wird, ist ohne `pointer-events: none` ein volles Trefferziel, das
 * niemand sieht. Gefunden wurde das Muster in der Küchen-Critique vom
 * 2026-07-30 (18 unsichtbare 146x40-Bänder im Wochenboard); der Guard zeigte,
 * dass es repo-weit auftrat - unter anderem an einem unsichtbaren
 * Löschen-Button in Notizen.
 *
 * Bewusste Ausnahmen: Textbeschriftungen, die INNERHALB eines sichtbaren,
 * klickbaren Elternteils ausblenden. Sie erzeugen kein eigenes Trefferziel, der
 * Elternteil bleibt das Ziel.
 */
test('verborgene Reveal-Aktionen bleiben nicht klickbar', () => {
  const ALLOW = new Set(['nav-item__label', 'nav-section-label']);
  const findings = [];

  for (const file of readdirSync(new URL('../public/styles/', import.meta.url))) {
    if (!file.endsWith('.css')) continue;
    const rules = cssRules(read(`../public/styles/${file}`));

    // Klassen, die im Ruhezustand unsichtbar sind (Keyframe-Schritte ausgenommen).
    const hidden = new Map();
    for (const { selectors, body } of rules) {
      if (selectors.some((s) => /^(from|to|\d+%)$/.test(s))) continue;
      if (!/(^|[\s;])opacity:\s*0\s*;/.test(body)) continue;
      const guarded = /pointer-events/.test(body);
      for (const selector of selectors) {
        // Nur die RECHTESTE Klasse: sie benennt das Element, das versteckt wird.
        // Vorfahren im Selektor (`html.sidebar-collapsed .nav-sidebar .x`) sind
        // selbst nicht unsichtbar und dürfen nicht mitgezählt werden.
        const classes = [...selector.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
        const subject = classes[classes.length - 1];
        if (subject && !hidden.has(subject)) hidden.set(subject, guarded);
      }
    }

    // Wer davon wird per Hover/Fokus eingeblendet?
    for (const { selectors, body } of rules) {
      if (!selectors.some((s) => /:hover|:focus-within/.test(s))) continue;
      if (!/opacity:\s*1/.test(body)) continue;
      for (const selector of selectors) {
        const classes = [...selector.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
        const cls = classes[classes.length - 1];
        if (!cls || !hidden.has(cls) || hidden.get(cls) || ALLOW.has(cls)) continue;
        hidden.delete(cls);
        findings.push(`${file} .${cls}`);
      }
    }
  }

  assert.deepEqual(findings, [], `opacity:0 ohne pointer-events:none in Reveal-Regeln:\n${findings.join('\n')}`);
});

/**
 * KEINE Seite baut Leerzustände von Hand - app-weit, nicht nur die Küche.
 *
 * `utils/empty-state.ts` erzwingt Reihenfolge (Icon, Titel, Beschreibung,
 * Hinweis, CTA), die Überschriften-Semantik des Titels und die ARIA-Rolle je
 * Variante. Solange Seiten das Markup daneben von Hand zusammensetzen, driften
 * die Zustände wieder auseinander - genau das war der Ausgangsbefund (drei
 * Grammatiken, drei vertikale Achsen).
 *
 * Vorgeschichte dieses Guards: Er stand von 2026-07-30 bis 2026-08-24 auf einer
 * Allowlist der vier Küchen-Seiten, mit dem Vermerk „die übrigen 15 Seiten
 * bauen ihre Leerzustände noch von Hand (152 Fundstellen)". Eine Allowlist
 * deckt die Dateien ab, die schon in Ordnung sind, und schweigt über die
 * anderen - der Rückstand war grün. Beim Ausrollen fand sich in diesen 15
 * Seiten: 52 handgebaute Zustände, davon **keiner einzige** mit `role`, 48 mit
 * einem `<div>` statt einer Überschrift als Titel, und vier Ladefehler ohne
 * jeden Ausweg. Deshalb ist die Regel jetzt die Regel und nicht die Liste.
 *
 * Geprüft wird der CONTAINER (`class="empty-state"`), nicht die Teilklassen.
 * `empty-state__icon` allein ist erlaubt: die Dashboard-Kacheln führen mit
 * `.widget__empty` bewusst eine eigene, kleinere Grammatik und teilen sich nur
 * das Icon-Format.
 */
test('keine Seite baut .empty-state-Markup von Hand', () => {
  // Der Renderer selbst ist die eine Stelle, an der das Markup entstehen darf.
  const RENDERER = '../public/utils/empty-state.ts';
  const offenders = [];
  for (const file of walkFrontendFiles('../public/')) {
    if (file === RENDERER || file.startsWith('../public/vendor/')) continue;
    const src = read(file);
    const hits = [
      ...src.matchAll(/class="empty-state(?:["\s])/g),
      ...src.matchAll(/className\s*=\s*['"]empty-state(?:['"\s])/g),
    ];
    if (hits.length) offenders.push(`${file} (${hits.length}x)`);
  }
  assert.deepEqual(offenders, [],
    'Leerzustands-Markup von Hand statt emptyStateEl()/emptyStateHTML()/mountEmptyState():\n'
    + offenders.join('\n'));
});

/**
 * Der Renderer ist die einzige Quelle der Grammatik - auch für die String-Form.
 *
 * `emptyStateHTML()` ist bewusst `emptyStateEl(...).outerHTML` und keine zweite
 * Komposition. Eine parallele String-Fassung wäre exakt der Mechanismus, der
 * die Zustände überhaupt auseinanderlaufen liess: zwei Stellen, die dasselbe
 * bauen, halten nie lange dasselbe.
 */
test('die String-Ausgabe des Leerzustands leitet sich aus der Element-Fassung ab', () => {
  const src = read('../public/utils/empty-state.ts');
  assert.match(src, /export function emptyStateHTML[\s\S]{0,600}?return emptyStateEl\(opts\)\.outerHTML;/,
    'emptyStateHTML() baut eigenes Markup statt emptyStateEl() zu serialisieren');
  assert.match(src, /export function emptyHintHTML[\s\S]{0,300}?return emptyHintEl\(text, opts\)\.outerHTML;/,
    'emptyHintHTML() baut eigenes Markup statt emptyHintEl() zu serialisieren');
  // Ein onClick überlebt die Serialisierung nicht. Ohne diese Schranke wäre der
  // CTA still tot - sichtbar, klickbar, ohne Wirkung.
  assert.match(src, /emptyStateHTML[\s\S]{0,400}?action\?\.onClick[\s\S]{0,300}?throw new TypeError/,
    'emptyStateHTML() nimmt ein onClick entgegen, das die String-Ausgabe nicht überlebt');
});

/**
 * Kein Fehlerzustand ohne Ausweg.
 *
 * Die Variante `error` ist die einzige, bei der die Sackgasse teuer ist: die
 * Seite ist leer, die Ursache liegt am Server, und ohne CTA bleibt nur der
 * Neuladeknopf des Browsers - den auf einem Telefon in einer installierten PWA
 * nicht jeder findet. `mountLoadError()` erzwingt den Ausweg ueber seine
 * Signatur; wer die Variante direkt setzt, umgeht diese Zusicherung.
 *
 * Belegt an vier Stellen, die vor dem Ausrollen der Grammatik genau so
 * dastanden: Abonnements, Haushaltshilfe, Belohnungen und die geteilten
 * Ausgaben im Budget zeigten bei HTTP 500 eine Meldung ohne jede Handlung.
 * Die Haushaltshilfe setzte als Erklaerung obendrein `err.message` - bei allen
 * Routen das unlokalisierte englische „Internal server error.".
 *
 * Geprueft wird die REGEL (jede error-Variante fuehrt eine Aktion), nicht eine
 * Liste erlaubter Dateien: der globale Fehlerbildschirm im Router setzt die
 * Variante zu Recht selbst und besteht den Guard, weil er einen Ausweg hat.
 */
test('jeder Fehler-Leerzustand fuehrt eine Aktion', () => {
  const offenders = [];
  for (const file of walkFrontendFiles('../public/')) {
    if (file.startsWith('../public/vendor/')) continue;
    // Ohne Blockkommentare: die Doku des Renderers nennt `variant: 'error'`
    // selbst, um vor genau diesem Aufruf zu warnen. Ein Guard, der seine eigene
    // Begruendung als Verstoss liest, zwingt zum Umschreiben der Erklaerung.
    const src = withoutBlockComments(read(file));
    for (const match of src.matchAll(/variant:\s*'error'/g)) {
      // Der Aufruf-Rumpf ab der Variante bis zur schliessenden Klammer der
      // Optionen - grosszuegig gefenstert, die Aufrufe sind kurz.
      const window_ = src.slice(match.index, match.index + 700);
      const end = window_.search(/\n\s*\}\);/);
      const call = end === -1 ? window_ : window_.slice(0, end);
      if (!/\baction\b|\bactions\b|\bonRetry\b/.test(call)) {
        offenders.push(`${file} -> ${call.replace(/\s+/g, ' ').slice(0, 90)}`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    'Fehler-Leerzustand ohne Aktion - eine Sackgasse. mountLoadError() nutzen '
    + 'oder eine action mitgeben:\n' + offenders.join('\n'));
});

/**
 * Ein Leerzustand ohne Titel ist ausschliesslich die kompakte Form.
 *
 * Die Flächenform ist auf einer leeren Seite der einzige Inhalt; ohne Titel
 * hätte der erste Bildschirm eines Moduls keine Überschrift. Umgekehrt darf die
 * kompakte Form (`emptyHintEl`) keinen führen - sie steht in einem Abschnitt,
 * dessen Kopf den Kontext schon nennt.
 */
test('der Leerzustands-Titel ist eine Überschrift, und die kompakte Form hat keine', () => {
  const src = read('../public/utils/empty-state.ts');
  assert.match(src, /if \(title\) parts\.push\(`<h2 class="empty-state__title">/,
    'der Titel ist keine <h2> mehr oder wird auch ohne Text gesetzt');
  assert.doesNotMatch(src, /<div class="empty-state__title"/,
    'der Renderer setzt den Titel als <div> - damit ist der Leerzustand strukturlos');
  assert.match(src, /export function emptyHintEl[\s\S]{0,400}?emptyStateEl\(\{ compact: true/,
    'emptyHintEl() baut wieder eigenes Markup statt den Renderer zu rufen');
});

/**
 * Ein fehlgeschlagener Ladevorgang zeigt nie den Leerzustand.
 *
 * Ausgangsbefund (Critique P0, 2026-07-30): bei erzwungenem HTTP 500 sagte
 * `/shopping` „Keine Listen · [Neue Liste erstellen]" bei 31 vorhandenen
 * Artikeln, `/meals` dasselbe bei 28 geplanten Mahlzeiten. Beide Loader fingen
 * den Fehler, leerten den State und legten die Meldung in einen Toast - von den
 * zwei Aussagen überlebte damit die falsche, denn der Toast verging und der
 * Leerzustand blieb. Ein Leerzustand ist die schädlichste Antwort auf einen
 * Serverfehler: er behauptet Datenverlust und bietet als einzige Handlung eine
 * schreibende an.
 *
 * Der Guard hält die drei Bedingungen fest, die den Defekt strukturell
 * ausschließen. Die dritte ist die eigentliche: Reihenfolge im Rumpf. Ein
 * Fehler-Feld, das erst NACH dem Leer-Zweig geprüft wird, ist wirkungslos -
 * `state.items` ist nach einem Fehler ebenfalls leer, und nur die Reihenfolge
 * trennt „nichts angelegt" von „nicht geladen".
 */
test('die Küchen-Seiten zeigen bei einem Ladefehler den Fehlerzustand, nicht den Leerzustand', () => {
  for (const page of ['meals', 'recipes', 'shopping', 'pantry']) {
    const src = read(`../public/pages/${page}.js`);

    // 1. Es gibt überhaupt einen Fehlerzustand.
    assert.match(src, /\bmountLoadError\s*\(/,
      `${page}.js ruft den geteilten Fehler-Renderer mountLoadError() nicht auf`);

    // 2. Jedes gesetzte Fehler-Feld wird auch gelesen. Ein Feld, das nur
    //    geschrieben wird, ist genau der Zustand vor dem Fix: der Fehler ist
    //    bekannt und wird trotzdem nicht gezeigt.
    const assigned = new Set(
      [...src.matchAll(/\bstate\.(\w*[eE]rror)\s*=/g)].map((m) => m[1]),
    );
    for (const field of assigned) {
      const readPattern = new RegExp(`(if\\s*\\(|&&|\\|\\||!)\\s*!?state\\.${field}\\b`);
      assert.match(src, readPattern,
        `${page}.js setzt state.${field}, prüft es aber nirgends - der Fehler bleibt unsichtbar`);
    }

    // 3. Wo beide Zustände im selben Funktionsrumpf gerendert werden, kommt der
    //    Fehlerzustand zuerst.
    for (const [name, body] of topLevelFunctions(src)) {
      const errorAt = body.search(/\bmountLoadError\s*\(/);
      const emptyAt = body.search(/\bmountEmptyState\s*\(/);
      if (errorAt === -1 || emptyAt === -1) continue;
      assert.ok(errorAt < emptyAt,
        `${page}.js: ${name}() rendert den Leerzustand vor dem Fehlerzustand - `
        + 'nach einem Ladefehler ist die Sammlung ebenfalls leer, der Leer-Zweig greift also zuerst');
    }

    // 4. Kein Ladefehler wird nur noch in einen Toast gelegt.
    for (const [name, body] of topLevelFunctions(src)) {
      if (!/\bcatch\b/.test(body)) continue;
      const toastOnly = /showToast\s*\(\s*t\(\s*['"][\w.]*[lL]oadError/.test(body);
      assert.ok(!toastOnly,
        `${page}.js: ${name}() meldet einen Ladefehler per Toast - der vergeht, `
        + 'während der falsche Zustand darunter stehen bleibt');
    }
  }
});

/**
 * Der Fokusring hat genau eine Spezifikation.
 *
 * Ausgangsbefund (Critique P1, 2026-07-30): sechs. Zwei konkurrierende
 * Basisregeln - reset.css (2px, App-Akzent, offset 2px) und glass.css, das den
 * Offset global auf 3px hob - plus rund 45 lokale Regeln darüber. Auf
 * /shopping alternierte der Ring beim Durchtabben violett → orange → violett →
 * orange, sechs Farbwechsel in 15 Tabstops, weil ein Teil der Komponenten
 * `--active-module-accent` las und der andere `--color-accent` festverdrahtet
 * hatte. Der Fokusring ist das einzige Bauteil, das ein Tastaturnutzer
 * ununterbrochen sieht; ein Farbwechsel darin liest sich als Kontextwechsel.
 *
 * Der Guard erlaubt genau zwei Formen: die Tokens lesen, oder - für die
 * begründeten Ausnahmen - `--focus-ring-color` lokal überschreiben. Eine eigene
 * `outline`-Farbe in einer Fokusregel ist die siebte Spezifikation.
 */
test('Fokusringe lesen die Tokens aus tokens.css §7b', () => {
  const tokens = read('../public/styles/tokens.css');
  for (const token of ['--focus-ring-width', '--focus-ring-color', '--focus-ring-offset', '--focus-ring-offset-inset']) {
    assert.ok(tokens.includes(`${token}:`), `tokens.css führt ${token} nicht`);
  }

  const findings = [];
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url))) {
    if (!file.endsWith('.css')) continue;
    const lines = read(`../public/styles/${file}`).split('\n');

    lines.forEach((line, i) => {
      const decl = line.split('/*')[0];
      // `outline` muss eine Deklaration sein, kein Namensteil: `\b` matcht auch
      // in `.btn--danger-outline:focus-visible`. Also nur nach Zeilenanfang,
      // `{` oder `;`.
      if (!/(^|[{;])\s*outline(-color|-offset|-width)?\s*:/.test(decl)) return;
      if (/outline\s*:\s*(none|0)\s*[;}]/.test(decl)) return;
      if (/var\(--focus-ring/.test(decl)) return;

      // Nur Fokusregeln. Eine `outline` als Zustandsmarkierung (Drop-Target,
      // „heute", aria-current) ist kein Fokusring und darf eigene Werte tragen.
      let selector = null;
      let depth = 0;
      for (let j = i; j >= 0; j--) {
        depth += (lines[j].match(/\}/g) || []).length - (lines[j].match(/\{/g) || []).length;
        if (depth < 0) { selector = lines[j]; break; }
      }
      if (!selector || !/:focus-visible|:focus-within/.test(selector)) return;

      findings.push(`${file}:${i + 1}  ${selector.split('{')[0].trim().slice(0, 50)} → ${decl.trim().slice(0, 50)}`);
    });
  }

  assert.deepEqual(findings, [],
    'Fokusregeln mit eigenen Werten statt der --focus-ring-*-Tokens. Begründete '
    + 'Ausnahmen überschreiben --focus-ring-color lokal und lesen Breite/Offset '
    + `weiter aus den Tokens:\n${findings.join('\n')}`);
});

/**
 * Zerlegt eine Modulquelle in ihre Top-Level-Funktionen.
 * Grob, aber ausreichend: die Küchen-Seiten deklarieren durchgängig mit
 * `function name()` an der linken Spalte.
 */
/**
 * Kein Ladefehler lebt nur in einem Toast.
 *
 * Das ist die Schwester des Kuechen-Guards darueber, app-weit statt auf vier
 * Seiten. Sie musste kommen, weil die Live-Probe (2026-08-24, HTTP 500 auf die
 * Modul-API) genau zwei Seiten fand, die den Defekt der Kueche vom 2026-07-30
 * nie mitbekommen hatten:
 *
 *   /tasks   "Keine Aufgaben - alles erledigt?"  [Aufgabe erstellen]
 *   /budget  "Keine Eintraege diesen Monat"      [Eintrag erstellen]
 *
 * Bei /tasks ist es die schlimmere Formulierung: der Serverfehler wurde als
 * ERLEDIGUNG gemeldet. Beide Loader taten dasselbe wie Einkauf und Essensplan
 * damals - Sammlung leeren, Meldung in einen Toast, fertig. Von den zwei
 * Aussagen ueberlebte die falsche, denn der Toast verging und der Leerzustand
 * blieb.
 *
 * Geprueft wird die Kombination, nicht der Toast an sich: ein Toast NEBEN einem
 * gesetzten Fehlerfeld oder einem `throw` ist in Ordnung. Verboten ist nur,
 * eine Sammlung zu leeren und den Fehler danach ausschliesslich verklingen zu
 * lassen.
 */
test('kein Ladefehler wird nur in einen Toast gelegt', () => {
  const offenders = [];
  for (const file of walkFrontendFiles('../public/')) {
    if (!/\.(js|ts)$/.test(file) || file.startsWith('../public/vendor/')) continue;
    const src = withoutBlockComments(read(file));
    for (const [name, body] of topLevelFunctions(src)) {
      const block = body.slice(body.search(/\bcatch\s*[({]/));
      if (!/\bcatch\s*[({]/.test(body)) continue;
      const toastsLoadError = /showToast\s*\(\s*t\(\s*['"][\w.]*[lL]oadError/.test(block);
      if (!toastsLoadError) continue;
      // Leert der Rumpf eine Sammlung? Dann steht danach ein Leerzustand.
      const clearsCollection = /\.\w+\s*=\s*\[\]/.test(block);
      if (!clearsCollection) continue;
      // Ein Ausweg ist da, wenn der Fehler festgehalten oder weitergereicht wird.
      const keepsError = /\.\w*[eE]rror\s*=\s*(?!null|false)/.test(block)
        || /\bthrow\b/.test(block)
        || /\bmountLoadError\s*\(/.test(block);
      if (!keepsError) offenders.push(`${file}: ${name}()`);
    }
  }
  assert.deepEqual(offenders, [],
    'Ladefehler nur als Toast, waehrend die geleerte Sammlung darunter einen '
    + 'Leerzustand zeigt - der Toast vergeht, die falsche Aussage bleibt:\n'
    + offenders.join('\n'));
});

function topLevelFunctions(src) {
  const out = [];
  const pattern = /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/gm;
  const starts = [...src.matchAll(pattern)];
  starts.forEach((match, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index : src.length;
    out.push([match[1], src.slice(match.index, end)]);
  });
  return out;
}

/**
 * Die Küchen-Listen teilen EINE Zeilen-Grammatik.
 *
 * Ausgangsbefund (Critique 2026-07-30, gemessen bei 1440px): die vier Tabs
 * teilten Akzent, Kopf, Tab-Leiste und Leerzustand - und darin vier verschiedene
 * Zeilen. Radius 8/20/12/14px, drei weiße Zeilen und eine transparente, vier
 * Innenpolsterungen, zwei Sichtbarkeitsregeln für dieselbe Aktion, acht
 * Eigenbau-Klassen in Aktionsrolle neben `.row-action`.
 *
 * Jede einzelne Assertion hier hätte einen der gemessenen Defekte gefunden.
 * Der Essensplan ist bewusst NICHT dabei: sein 148px-Slot im Wochenraster kann
 * keine 48px-Aktionsgruppe tragen (begründet in meals.css), er erbt nur die
 * Token. Das ist eine dokumentierte Ausnahme, kein vergessener Tab.
 */
test('die Küchen-Listen teilen eine Zeilen-Grammatik', () => {
  const shared = read('../public/styles/list-row.css');
  const indexHtml = read('../public/index.html');

  assert.match(indexHtml, /<link rel="stylesheet" href="\/styles\/list-row\.css" \/>/,
    'list-row.css muss in index.html eingehängt sein (Router lädt nur EIN Page-CSS pro Seite)');

  // Die Gruppe trägt die Fläche, die Zeile nur Inhalt.
  const rowsBlock = shared.match(/\.list-rows\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(rowsBlock, /background-color:\s*var\(--color-surface-work\)/,
    '.list-rows muss die opake Arbeitsfläche tragen (DESIGN.md: kein Glas unter Fließtext)');
  assert.match(rowsBlock, /border-radius:\s*var\(--radius-md\)/,
    '.list-rows muss den Inhaltsflächen-Radius aus DESIGN.md §5 tragen');

  // Keine Zeilenaktion an der rechten Zeilenkante: das ist die Ecke, die der
  // fixierte FAB besetzt (87% Überdeckung auf dem Vorrats-Warenkorb im
  // Ruhezustand, Critique 2026-07-30). Kontextuelle Aktionen sitzen in einem
  // festen Slot am Anfang der Bedienzone.
  assert.doesNotMatch(shared.replace(/\/\*[\s\S]*?\*\//g, ''), /\.list-row__end-action/,
    'an der Zeilenkante verankerte Aktionen liegen in der FAB-Ecke - fester Slot am Anfang der Bedienzone stattdessen');

  /* WER MITTEN IM WORT BRICHT, SETZT EINEN TRENNSTRICH (Etappe 7, 2026-08-13).
   *
   * `overflow-wrap: anywhere` heisst genau das: brich INNERHALB eines Wortes,
   * statt überzulaufen. Ohne `hyphens: auto` geschieht das ohne jedes Zeichen -
   * gemessen bei 320x568 standen 11 von 26 Einkaufszeilen als „Kirschtoma /
   * ten". Die Begründung der Regel („umbrechen, nicht abschneiden") stimmte
   * die ganze Zeit; geprüft hat nie jemand, WIE sie umbricht.
   *
   * DIE ZUSICHERUNG IST DIE PAARUNG, KEIN KLASSENNAME: jede Regel dieser Datei,
   * die einen Umbruch im Wort erlaubt, trägt in DERSELBEN Regel ihre
   * Trennhilfe. Ein Guard auf `.list-row__name` allein wäre eine Allowlist von
   * einem und liesse den nächsten geteilten Textknoten ungedeckt.
   *
   * `break-word` ist ausdrücklich NICHT gemeint und steht deshalb nicht in der
   * Bedingung: es bricht ein Wort nur, wenn es allein auf keiner Zeile
   * unterkommt, und `hyphens: auto` würde dort auch dann trennen, wenn ein
   * Umbruch an einer Leerstelle möglich ist. Die Metazeile behält es. */
  const bruchOhneStrich = [...eachRule(shared)]
    .filter((r) => /overflow-wrap:\s*anywhere/.test(r.body) && !/hyphens:\s*auto/.test(r.body));
  assert.deepEqual(bruchOhneStrich.map((r) => r.selector.trim()), [],
    'in der geteilten Zeilengrammatik braucht jeder Umbruch im Wort seinen Trennstrich - '
    + 'sonst steht dort bei 320px „Kirschtoma / ten"');

  /* Und kein Modul nimmt die Entscheidung still zurück. Die Grammatik ist
   * geteilt, ihre Stylesheets laden nach list-row.css, und eine Zeile
   * `hyphens: manual` in einem der neun Module wäre bei gleicher Spezifität die
   * spätere und damit die geltende - ohne dass hier etwas rot würde. */
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((f) => f.endsWith('.css') && f !== 'list-row.css')) {
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      if (!/\.list-row__(?:name|meta)\b/.test(rule.selector)) continue;
      assert.doesNotMatch(rule.body, /hyphens:/,
        `${file} (${rule.selector.trim()}) darf die Trennung der geteilten Grammatik nicht überschreiben`);
    }
  }

  // Umbrechen statt abschneiden. Ein gekürzter Artikelname ("Broc…") war bei
  // 320px der Verlust des einzigen Zwecks der Einkaufsliste.
  const nameBlock = shared.match(/\.list-row__name\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.doesNotMatch(nameBlock, /text-overflow|white-space:\s*nowrap/,
    '.list-row__name darf nicht ellipsieren: bei 320px blieben vier lesbare Zeichen');
  assert.match(nameBlock, /overflow-wrap:\s*anywhere/,
    '.list-row__name muss umbrechen dürfen');

  // Keine Zeile bringt ihre eigene Fläche mit.
  //
  // Geprüft wird `padding:` exakt, nicht die gerichteten Varianten: eine
  // dokumentierte Reserve am Zeilenende ist erlaubt (Vorrat für den Warenkorb
  // über --reserve-end, Einkauf für den Swipe-Hinweis-Pfeil aus layout.css).
  // Ein vollständiges padding wäre dagegen eine zweite Zeilen-Geometrie.
  const perTab = {
    shopping: ['.shopping-item', '../public/styles/shopping.css'],
    pantry:   ['.pantry-row',    '../public/styles/pantry.css'],
  };
  for (const [tab, [selector, path]] of Object.entries(perTab)) {
    const css = read(path);
    const blocks = [...css.matchAll(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`, 'g'))]
      .map((m) => m[1]).join('\n');
    for (const prop of ['border-radius', 'background-color', 'padding']) {
      assert.doesNotMatch(blocks, new RegExp(`^\\s*${prop}:`, 'm'),
        `${tab}: ${selector} darf kein eigenes ${prop} setzen - das trägt .list-row bzw. .list-rows`);
    }
  }

  // Alle drei Listen-Tabs benutzen die geteilten Klassen im Markup. Der
  // Traeger ist seit dem Komponenten-Kanon (2026-09-26) `.row-carrier`;
  // `.list-rows` laeuft aus (test:control-dialect haelt den Ratchet).
  for (const page of ['shopping', 'pantry', 'recipes']) {
    const src = read(`../public/pages/${page}.js`);
    for (const cls of ['list-scroller', 'row-carrier', 'list-row', 'list-row__main', 'list-row__name', 'list-row__actions']) {
      assert.ok(src.includes(cls), `${page}.js muss ${cls} verwenden`);
    }
  }

  // Zeilenaktionen sind dauerhaft sichtbar, nicht hover-enthüllt. Die Enthüllung
  // per opacity hat in diesem Repo zweimal dieselbe Defektklasse produziert.
  for (const path of ['../public/styles/shopping.css', '../public/styles/pantry.css', '../public/styles/recipes.css']) {
    const css = read(path);
    assert.doesNotMatch(css, /@media\s*\(hover:\s*hover\)\s*\{[^}]*opacity:\s*0/,
      `${path}: Zeilenaktionen der Listen-Tabs dürfen nicht per hover-Reveal versteckt werden`);
  }

  // `hidden` muss durchgesetzt sein, wo eine Klasse `display` setzt.
  //
  // Dritte Fundstelle derselben Defektklasse in diesem Repo: .recipe-detail
  // trägt `display: grid` und schlägt damit das UA-`[hidden] { display: none }`
  // bei gleicher Spezifität. Das Panel stand offen, während sein Chevron „zu"
  // zeigte - und ein Prüfskript, das nur die DOM-Property `hidden` liest, sieht
  // das nicht. Vorgänger: .page-fab/.btn/.form-group, dann .page-toolbar.
  const recipesCssForHidden = read('../public/styles/recipes.css');
  // Seit D13 (Critique R21) holt EINE Regel in reset.css jedes `[hidden]`
  // zurueck; die Liste in layout.css ist gegangen. Verlangt wird diese Regel.
  if (/\.recipe-detail\s*\{[^}]*display:/.test(recipesCssForHidden)) {
    assert.match(read('../public/styles/reset.css'), /\[hidden\]:not\(\[hidden="until-found"\]\) \{\s*display: none !important;/,
      '.recipe-detail setzt display - die globale [hidden]-Regel in reset.css muss es zurueckholen');
  }

  // Die Content-Spalte darf pro Ahnenkette genau einmal gesetzt werden.
  // #list-content trägt sie im Einkauf; .items-list trug sie ein zweites Mal und
  // begann deshalb 16px neben Kopf, Rezepten und Vorrat.
  const shoppingCss = read('../public/styles/shopping.css');
  const itemsList = shoppingCss.match(/^\.items-list\s*\{([^}]*)\}/m)?.[1] ?? '';
  assert.doesNotMatch(itemsList, /padding-inline:|padding:\s*\S+\s+\S+/,
    '.items-list darf kein horizontales Polster setzen: #list-content trägt schon --page-inline-pad');
  assert.doesNotMatch(shared.match(/\.list-scroller\s*\{([^}]*)\}/)?.[1] ?? '', /padding-inline:/,
    '.list-scroller darf kein padding-inline setzen: wo der Spalten-Träger sitzt, ist pro Tab verschieden');

  // Die Kappung aufs Lesemaß sitzt an den KINDERN des Scrollers, nicht am
  // Scroller selbst (PR #614). Die Begründung dafür stand bisher nur als
  // Kommentar im CSS.
  //
  // Gescannt wird JEDE Regel JEDER Stylesheet-Datei, nicht der erste Textblock
  // je Selektor. Zwei Wege führen sonst am Guard vorbei: ein zweiter Block
  // hinter einem Breakpoint, und das Modul-CSS, das später lädt und auf
  // demselben Element sitzt (`class="list-scroller items-list"`).
  //
  // Und jede Regel weiß, OB sie bedingt gilt. cssRules() wirft das At-Rule-
  // Präludium weg; eine geforderte Kappung, die nur unter `@media (max-width:
  // 640px)` steht, ist auf jedem breiteren Fenster keine.
  const styleDir = new URL('../public/styles/', import.meta.url);
  const allRules = readdirSync(styleDir).filter((f) => f.endsWith('.css'))
    .flatMap((file) => scopedRules(read(`../public/styles/${file}`)).map((rule) => ({ file, ...rule })));

  // Der WIRKSAME Wert einer Eigenschaft, oder null. Drei Fallen stecken darin:
  //
  //   - Eine Deklaration ist kein Textvorkommen: `--eigene-max-width: 40rem`
  //     setzt keine Breite, und `--x: var(--content-max-width-narrow)` erfüllt
  //     keine Zusage.
  //   - Die LETZTE Deklaration gewinnt, wie im Browser. Sonst gilt
  //     `max-width: var(--content-max-width-narrow); max-width: none` als
  //     erfüllt, obwohl das Element bildschirmbreit läuft.
  //   - Kurzschreibweisen setzen dieselbe Eigenschaft mit: `place-self:
  //     stretch` setzt `align-self` zurück. Deshalb nimmt die Funktion eine
  //     Liste und gibt bei `place-*` den ersten Teilwert (die Block-Achse).
  //   - `!important` schlägt die Quellreihenfolge. `max-width: none !important;
  //     max-width: var(…)` sieht sonst erfüllt aus, obwohl das `none` gewinnt.
  const declaredValue = (body, props, axis = 'block') => {
    const list = [].concat(props);
    const alternatives = list.map((p) => escapeForRegExp(p)).join('|');
    // Standard-Eigenschaften sind ASCII-case-insensitiv (`MAX-WIDTH` wirkt),
    // Custom Properties dagegen nicht: `--Foo` und `--foo` sind zwei Namen.
    const flags = list.some((p) => p.startsWith('--')) ? 'gm' : 'gmi';
    const hits = [...body.matchAll(new RegExp(`(?:^|;)\\s*(${alternatives})\\s*:\\s*([^;]+)`, flags))]
      .map(([, prop, raw]) => ({ prop, raw: raw.trim() }));
    if (!hits.length) return null;
    const important = hits.filter(({ raw }) => /!\s*important$/i.test(raw));
    const { prop, raw } = (important.length ? important : hits).at(-1);
    const value = raw.replace(/!\s*important$/i, '').trim();
    if (!prop.toLowerCase().startsWith('place-')) return value;
    // `place-self: <align> <justify>` - fehlt der zweite Wert, gilt der erste
    // fuer beide Achsen.
    const parts = value.split(/\s+/);
    return axis === 'inline' ? (parts[1] ?? parts[0]) : parts[0];
  };
  const NARROW = 'var(--content-max-width-narrow)';
  // Seit das Lesemass an der SEITE haengt (`--page-measure`, layout.css), steht
  // an den Traegern die Variablenform mit der Konstante als Rueckfall. Sie ist
  // dieselbe Zusicherung: faellt die Rolle weg, greift der Rueckfall, und die
  // Kappung ist damit genauso unbedingt wie vorher.
  const NARROW_VAR = `var(--page-measure, ${NARROW})`;
  const istLesemass = (wert) => wert === NARROW || wert === NARROW_VAR;
  const ALIGN_SELF = ['align-self', 'place-self'];
  // Eine Kappung ist eine Kappung, egal wie buchstabiert: die logischen Formen
  // wirken im Schreibmodus dieser App auf dieselbe Achse. Dasselbe Paar prüft
  // der Modul-Root-Breiten-Guard weiter unten schon.
  // ZWEI Gruppen, nicht eine Liste: `width` und `max-width` konkurrieren nicht,
  // sie beschränken die Box gemeinsam. Als eine Liste gelesen gewönne bei
  // `max-width: 20rem; width: 100%` das erlaubte `100%` - und die Kappung auf
  // 20rem stünde ungeprüft daneben. Innerhalb einer Gruppe konkurrieren die
  // Schreibweisen sehr wohl (logisch gegen physisch, gleiche Achse).
  const WIDTH_AXES = [['width', 'inline-size'], ['max-width', 'max-inline-size']];
  const MAX_WIDTH = ['max-width', 'max-inline-size'];
  // Werte, die dem Scroller NICHTS wegnehmen. Ein Modul darf `max-width: none`
  // ausdrücklich hinschreiben - verboten ist die Kappung, nicht die Erwähnung.
  const FREE_WIDTH = ['none', 'auto', 'initial', 'unset', 'revert', '100%'];
  // Ausrichtungen, die das Element seine Spur füllen lassen.
  const FILLS = ['stretch', 'normal', 'auto', 'initial', 'unset', 'revert'];

  // Die WIRKSAMEN Inline-Margen einer Regel. In Deklarationsreihenfolge
  // aufgelöst, weil der Shorthand die Langformen zurücksetzt: nach
  // `margin-inline-end: 20rem; margin: 0` ist die Marge null, und wer nur
  // sammelt statt zu kaskadieren, meldet dort einen Verstoß, den es
  // nicht gibt.
  const inlineMargins = (body) => {
    let start = null;
    let end = null;
    let startFixed = false;   // von einer !important-Deklaration gesetzt
    let endFixed = false;
    const setStart = (value, important) => {
      if (startFixed && !important) return;
      start = value;
      startFixed = startFixed || important;
    };
    const setEnd = (value, important) => {
      if (endFixed && !important) return;
      end = value;
      endFixed = endFixed || important;
    };
    const pattern = /(?:^|;)\s*(margin|margin-inline|margin-inline-start|margin-inline-end|margin-left|margin-right)\s*:\s*([^;]+)/gim;
    for (const [, rawProp, rawValue] of body.matchAll(pattern)) {
      const prop = rawProp.toLowerCase();
      // Eine wichtige Langform überlebt einen späteren gewöhnlichen
      // Shorthand - sonst meldete `margin-inline-end: 20rem !important;
      // margin: 0` eine Marge von null, die der Browser nie sieht.
      const important = /!\s*important$/i.test(rawValue.trim());
      const value = rawValue.replace(/!\s*important$/i, '').trim();
      const parts = value.split(/\s+/);
      if (prop === 'margin') {
        const [top, right = top, , left = right] = parts;
        setStart(left, important);
        setEnd(right, important);
      } else if (prop === 'margin-inline') {
        const [first, second = first] = parts;
        setStart(first, important);
        setEnd(second, important);
      } else if (prop === 'margin-inline-start' || prop === 'margin-left') {
        setStart(value, important);
      } else {
        setEnd(value, important);
      }
    }
    return [['margin-inline-start', start], ['margin-inline-end', end]].filter(([, value]) => value !== null);
  };

  // Zielt der Selektor auf das Element selbst, nicht auf einen Nachfahren?
  // Geprüft wird der LETZTE Compound, damit auch `.list-scroller#items-list`,
  // `.list-scroller:hover` und `:is(.list-scroller)` als Treffer gelten -
  // `.list-scroller .row` dagegen nicht.
  //
  // `:not(…)` und `:has(…)` fallen vorher weg, und zwar VOR dem Zerlegen:
  // beide nennen die Klasse, ohne dass die Regel sie stylt. `.page:has(
  // .list-scroller)` gestaltet den Vorfahren, nicht den Scroller - dort rot zu
  // werden hieße, eine korrekte Layoutregel zu blockieren.
  // Das Token ist `.klasse` oder `#id`: dasselbe Element lässt sich über beide
  // ansprechen, und eine Regel auf der ID nennt keine seiner Klassen.
  const targets = (selector, token) => {
    const subject = selector.replace(/:(?:not|has)\([^)]*\)/g, '');
    const compound = subject.trim().split(/[\s>+~]+/).pop() ?? '';
    // Ein Pseudo-Element ist ein eigener Kasten, nicht das Element selbst:
    // `.recipes-list::before { width: 1rem }` kappt den Scroller nicht, und
    // dort rot zu werden hieße, eine harmlose Dekoration zu verbieten.
    if (/::|:(?:before|after|first-line|first-letter|marker|backdrop|selection|placeholder)\b/.test(compound)) return false;
    return new RegExp(`${escapeForRegExp(token)}(?![\\w-])`).test(compound);
  };
  const rulesFor = (token) => allRules.filter(({ selectors }) => selectors.some((s) => targets(s, token)));

  // 1. Der Scroller selbst darf nicht gekappt werden. Er ist das Element mit
  //    `overflow-y: auto`; kappt man es aufs Lesemaß, endet damit auch sein
  //    eigener Trefferbereich fürs Mausrad an der Lesespalten-Kante, und auf
  //    einem breiten Fenster greift das Rad rechts davon ins Leere.
  //
  //    Welche Klassen den Scroller mitbenennen, sagt das Markup, nicht diese
  //    Liste: wer auf demselben Element sitzt, kann seine Breite kappen.
  //    JEDE geprüfte Seite muss ihre eigene Kombination liefern. Eine globale
  //    Mindestzahl genügt nicht: fiele nur eine Seite aus der Erkennung, würden
  //    die beiden anderen sie weiter erfüllen, und deren Modul-Klasse wäre
  //    ungeprüft.
  const scrollerTokens = new Set(['.list-scroller']);
  for (const page of ['shopping', 'pantry', 'recipes']) {
    const src = read(`../public/pages/${page}.js`);
    const combos = [...src.matchAll(/class(?:Name)?\s*=\s*(['"`])([^'"`]*\blist-scroller\b[^'"`]*)\1/g)];
    assert.ok(combos.length > 0,
      `${page}.js hängt seine Klasse nicht mehr literal an .list-scroller - dieser Scan findet sie dann nicht und prüft den Scroller des Tabs ungewollt gar nicht`);
    combos.forEach(([, , combo]) => combo.trim().split(/\s+/).forEach((cls) => scrollerTokens.add(`.${cls}`)));

    // Und über die ID, die alle drei Scroller tragen: `#recipes-list` trifft
    // dasselbe Element, ohne eine seiner Klassen zu nennen. Keine ID im
    // Markup heißt umgekehrt, dass kein ID-Selektor es treffen kann - deshalb
    // ist hier nichts zu fordern, nur einzusammeln.
    const inTag = (src.match(/<[^>]*\blist-scroller\b[^>]*>/g) ?? [])
      .map((tag) => tag.match(/\bid="([^"]+)"/)?.[1]);
    const nextToClassName = [...src.matchAll(
      /(\w+)\.className\s*=\s*['"`][^'"`]*\blist-scroller\b[^'"`]*['"`];\s*\1\.id\s*=\s*['"`]([^'"`]+)/g)]
      .map(([, , id]) => id);
    [...inTag, ...nextToClassName].filter(Boolean).forEach((id) => scrollerTokens.add(`#${id}`));

    // Inline-Styles stehen in keiner der gescannten Dateien und schlagen
    // trotzdem jede Regel darin. Der Scroller wird im JS gebaut, also muss
    // der Scan dort nachsehen - an derselben Variablen, die die Klasse bekommt,
    // und im Tag, das sie im Markup trägt.
    for (const [, variable] of src.matchAll(/(\w+)\.className\s*=\s*['"`][^'"`]*\blist-scroller\b/g)) {
      const name = escapeForRegExp(variable);
      assert.doesNotMatch(src, new RegExp(`\\b${name}\\.style\\.(?:max)?(?:Width|InlineSize)\\s*=`, 'i'),
        `${page}.js setzt eine Inline-Breite am Scroller - die schlägt jede Regel im Stylesheet und damit auch diesen Guard`);
      assert.doesNotMatch(src, new RegExp(`\\b${name}\\.style\\.(?:alignSelf|placeSelf)\\s*=`),
        `${page}.js setzt align-self inline am Scroller - das nimmt ihm die volle Breite`);
      assert.doesNotMatch(src, new RegExp(`\\b${name}\\.style\\.setProperty\\(\\s*['"\`](?:(?:max-)?(?:width|inline-size)|align-self|place-self|margin(?:-inline)?(?:-start|-end)?|margin-left|margin-right)`, 'i'),
        `${page}.js setzt eine Breite, Ausrichtung oder Marge inline am Scroller (setProperty)`);
      assert.doesNotMatch(src, new RegExp(`\\b${name}\\.style\\.cssText\\s*=`),
        `${page}.js überschreibt den Stil des Scrollers per cssText - was darin steht, sieht dieser Guard nicht`);
      assert.doesNotMatch(src, new RegExp(`\\b${name}\\.setAttribute\\(\\s*['"\`]style`, 'i'),
        `${page}.js setzt den Stil des Scrollers per setAttribute - derselbe Inline-Stil über einen anderen Weg`);
      assert.doesNotMatch(src, new RegExp(`\\b${name}\\.style\\.margin(?:Inline|Left|Right)?[A-Za-z]*\\s*=`),
        `${page}.js setzt eine Inline-Marge am Scroller - die zieht als gestrecktes Flex-Item direkt von seiner Breite ab`);
    }
    (src.match(/<[^>]*\blist-scroller\b[^>]*>/g) ?? []).forEach((tag) => {
      assert.doesNotMatch(tag, /\sstyle\s*=/,
        `${page}.js gibt dem Scroller ein style-Attribut - Inline-Stile schlagen jede Regel im Stylesheet`);
    });
  }
  assert.ok(rulesFor('.list-scroller').length > 0,
    '.list-scroller ist nirgends definiert: ein leerer Treffer darf hier nicht still grün bleiben');
  for (const cls of scrollerTokens) {
    for (const { file, selectors, body } of rulesFor(cls)) {
      for (const axis of WIDTH_AXES) {
        const cap = declaredValue(body, axis);
        assert.ok(cap === null || FREE_WIDTH.includes(cap),
          `${file} ${selectors.join(', ')}: ${axis[0]}: ${cap} kappt den Scroller - dann endet sein Mausrad-Trefferbereich an der Lesespalten-Kante`);
      }

      // Dieselbe Verengung ohne Breitenangabe: als gestrecktes Flex-Item zieht
      // eine Inline-Marge direkt von der Randbox ab. `margin-inline-end: 20rem`
      // beendet den Trefferbereich 20rem vor der Seitenkante.
      for (const [prop, value] of inlineMargins(body)) {
        assert.ok(/^0[a-z%]*$/.test(value),
          `${file} ${selectors.join(', ')}: ${prop}: ${value} nimmt dem Scroller Breite - der Trefferbereich endet dann davor`);
      }

      // Dieselbe Kante ohne jede Breitenangabe: der Scroller ist Flex-Item
      // seines Modul-Roots (.recipes-page & Co. sind flex column). Ein
      // `align-self: start` nimmt ihm das voreingestellte Strecken und lässt
      // ihn auf Inhaltsbreite schrumpfen - der Trefferbereich fürs Mausrad
      // endet dann genau dort. Erlaubt bleibt nur, was ihn füllen lässt.
      const spread = declaredValue(body, ALIGN_SELF);
      assert.ok(spread === null || FILLS.includes(spread),
        `${file} ${selectors.join(', ')}: align-self: ${spread} nimmt dem Scroller die volle Breite - dann greift das Mausrad rechts daneben ins Leere`);

      // `all` setzt jede der oben geprüften Eigenschaften mit zurück, ohne
      // eine davon zu nennen.
      assert.equal(declaredValue(body, 'all'), null,
        `${file} ${selectors.join(', ')}: die all-Kurzschreibweise setzt Breite und Ausrichtung des Scrollers zurück`);
    }
  }

  //    Und das Lesemaß behält EINE Quelle. Definierte ein Modul
  //    --content-max-width-narrow lokal um, trüge das Kind zwar weiter die
  //    geforderte Deklaration, löste sie aber auf ein anderes Maß auf - der
  //    Guard unten vergliche dann zwei Texte, die dasselbe sagen und
  //    Verschiedenes bedeuten.
  for (const { file, selectors, body } of allRules) {
    // Ausgenommen ist die KANONISCHE Deklaration, nicht die Datei: eine auf
    // einen Selektor gescopte Neudefinition in tokens.css selbst umginge
    // dieselbe Invariante, die dieser Block schützt.
    if (file === 'tokens.css' && selectors.every((s) => /^:root\b/.test(s.trim()))) continue;
    assert.equal(declaredValue(body, '--content-max-width-narrow'), null,
      `${file} ${selectors.join(', ')}: --content-max-width-narrow wird hier lokal umdefiniert - das Lesemaß kommt aus tokens.css und nirgendwo sonst`);
  }

  //    Und es muss sie geben: fehlt die :root-Deklaration, wird jedes
  //    `var(--content-max-width-narrow)` ungültig und das max-width fällt auf
  //    `none` zurück - die Listen liefen bildschirmbreit, während dieser Test
  //    weiter zwei Texte vergleicht, die zueinander passen.
  // Die GEWINNENDE Deklaration über alle kanonischen Regeln. Weder „die
  // letzte" noch „die erste" genügt: `!important` schlägt die
  // Quellreihenfolge auch zwischen zwei :root-Blöcken. Deshalb werden die
  // Rümpfe in Quellreihenfolge aneinandergehängt und einmal ausgewertet -
  // declaredValue() kennt die Vorrangregel bereits.
  const canonicalBodies = allRules
    .filter(({ file, selectors, conditional }) => file === 'tokens.css' && !conditional
      && selectors.some((sel) => /^:root\b/.test(sel)))
    .map(({ body }) => body).join(';');
  const tokenValue = declaredValue(canonicalBodies, '--content-max-width-narrow');
  assert.ok(tokenValue !== null,
    'tokens.css muss --content-max-width-narrow unbedingt in :root definieren - ohne die Deklaration löst var(…) auf nichts auf und die Kappung entfällt');
  assert.match(tokenValue, /^(?:\d+(?:\.\d+)?(?:px|rem|em|ch|ex|vw|vmin|vmax|%)|(?:min|max|clamp|calc)\(.*\))$/,
    `--content-max-width-narrow ist auf "${tokenValue}" gesetzt - das ist keine Breite, und die Kappung der Kinder läuft ins Leere`);

  // 2. Tragen muss die Kappung stattdessen jedes Kind, das ALLEIN Kind des
  //    Scrollers sein kann: .list-group bei gruppierten Tabs (Einkauf,
  //    Vorrat), .list-rows ungruppiert (Rezepte). Fehlt sie an einem der
  //    beiden, läuft der betroffene Tab bildschirmbreit - und ein zweiter
  //    Block darf sie auch nicht auf einen abweichenden Wert ziehen.
  for (const cls of ['.list-group', '.list-rows']) {
    const rules = rulesFor(cls);
    // Unbedingt heißt dreierlei: nicht hinter einem Breakpoint, nicht an einen
    // Zustand gebunden, und nicht an einen Vorfahren geknüpft.
    // `.list-rows:hover` kappt nur unter dem Mauszeiger;
    // `.shopping-page .list-rows` kappt die Rezeptliste gar nicht, obwohl
    // der Selektor die Klasse nennt und dieser Scan ihn findet.
    // Anders als in targets() bleiben :not() und :has() hier STEHEN. Dort
    // sagen sie nur, dass die genannte Klasse nicht das Subjekt ist; hier
    // sagen sie, dass die Kappung an eine Bedingung geknüpft ist -
    // `.list-rows:not(.uncapped)` lässt jede Zeile mit dieser Klasse
    // ungekappt. `:is()`/`:where()` gehören zum Subjekt: Inhalt behalten.
    const plain = (sel) => {
      const bare = sel.replace(/:(?:is|where)\(([^)]*)\)/g, '$1');
      return !/:/.test(bare) && !/[\s>+~,]/.test(bare);
    };
    assert.ok(rules.some(({ body, conditional, selectors }) =>
      !conditional && selectors.some(plain) && istLesemass(declaredValue(body, MAX_WIDTH))),
    `${cls} muss das Lesemaß UNBEDINGT tragen: eine Kappung hinter einem Breakpoint, an einem Zustand (:hover) oder unter einem Vorfahren (.foo ${cls}) greift nicht in jedem Kontext, in dem das Element gerendert wird`);
    for (const { file, body } of rules) {
      // Eine feste Breite schlägt die Kappung, ohne sie anzufassen: mit
      // `width: 20rem` bleibt das max-width korrekt stehen und die Liste steht
      // trotzdem schmal. Prozentwerte und `auto` sind unschädlich - sie messen
      // den (ungekappten) Scroller, und das max-width begrenzt weiter.
      const definite = declaredValue(body, ['width', 'inline-size']);
      assert.ok(definite === null || definite === 'auto' || definite === '100%',
        `${file}: ${cls} bekommt hier eine feste Breite (${definite}) - gekappt wird über max-width, sonst steht die Liste unabhängig vom Lesemaß schmal`);

      // Dasselbe ohne Breitenangabe: als Grid-Item von .list-scroller füllt das
      // Kind seine Spur per Voreinstellung. `justify-self: start` nimmt ihm
      // das, und die auto-Breite fällt auf den Inhalt zusammen - das Lesemaß
      // bleibt dabei unangetastet und unwirksam.
      const inline = declaredValue(body, ['justify-self', 'place-self'], 'inline');
      assert.ok(inline === null || FILLS.includes(inline),
        `${file}: ${cls} bekommt justify-self: ${inline} - dann schrumpft die Gruppe auf ihren Inhalt, statt das Lesemaß auszufüllen`);
      assert.equal(declaredValue(body, 'all'), null,
        `${file}: ${cls} wird per all-Kurzschreibweise zurückgesetzt - das nimmt Kappung und Ausrichtung mit`);

      const width = declaredValue(body, MAX_WIDTH);
      if (width === null) continue;
      assert.ok(istLesemass(width),
        `${file}: ${cls} bekommt hier eine zweite, abweichende Breite - das Lesemaß ist EIN Wert`);
    }
  }

  // 3. Und wer aufs Lesemaß kappt UND clippt, muss auf seine Inhaltshöhe
  //    wachsen dürfen.
  //
  //    Absichtlich eine Regel und keine Allowlist: `overflow: hidden` (hier für
  //    die Eckenradien) macht aus dem gekappten Kind einen Clipper. Ohne
  //    `align-self: start` streckt das voreingestellte `align-items: stretch`
  //    es auf die volle Spurhöhe, und es schneidet alles darüber still ab,
  //    bevor .list-scroller den Überlauf je sieht. Gemessen an einer Rezeptliste
  //    mit 50 gespiegelten Einträgen: scrollHeight 3249px gegen clientHeight
  //    657px, kein Scrollbalken, kein Weg an die übrigen Zeilen. Harmlos ist
  //    das nur, solange mehrere kurze Gruppen dieselbe Spur teilen.
  //
  //    Der Scan bleibt auf list-row.css, wo die geteilten Bausteine
  //    definiert werden. Andere Module kappen mit demselben Token Elemente, die
  //    nie Grid-Item dieses Scrollers werden (shopping.css die Eingabezeile,
  //    layout.css den Leerzustand) - für die wäre `align-self: start` falsch.
  //    Innerhalb dieser Datei gilt dieselbe Einschränkung für .list-bulkbar:
  //    sie steht ÜBER dem Scroller (siehe dort) und trägt das Lesemaß, clippt
  //    aber nicht. Käme dort ein `overflow: hidden` dazu, meldet dieser Guard
  //    einen Fall, den ein Mensch entscheiden muss.
  //    Kombiniert wird über REGELGRENZEN hinweg: der Browser sammelt die
  //    Deklarationen aller passenden Regeln, bevor er den Wert bestimmt.
  //    Stünden Kappung und `overflow` in zwei getrennten Blöcken, sähe eine
  //    Prüfung pro Block in keinem von beiden ein gekapptes, clippendes
  //    Element - und genau das ist es.
  //    Gruppiert wird nach dem ELEMENT, nicht nach dem Selektortext: `.list-rows`
  //    und `ul.list-rows` treffen dasselbe `ul`, stünden als zwei Einträge
  //    aber je unvollständig da. Maßgeblich sind die Klassen und IDs im
  //    Subjekt; eine Regel zählt zu jedem Element, dessen Merkmale sie
  //    vollständig enthält.
  const subjectKeys = (selector) => {
    const subject = selector
      .replace(/:(?:not|has)\([^)]*\)/g, '')
      .replace(/:(?:is|where)\(([^)]*)\)/g, '$1')
      .trim().split(/[\s>+~]+/).pop() ?? '';
    return new Set(subject.match(/[.#][\w-]+/g) ?? []);
  };
  //    Der Vorfahren-Kontext bleibt dabei erhalten. Ohne ihn landeten
  //    `.context-a .list-rows { overflow: hidden }` und
  //    `.context-b .list-rows { align-self: start }` im selben Topf,
  //    obwohl kein Element je beide Regeln sieht - der Guard hielte das
  //    Clipping für ausgeglichen, das es in Kontext A nicht ist.
  const contextOf = (selector) => {
    const parts = selector.replace(/:(?:is|where)\(([^)]*)\)/g, '$1').trim().split(/[\s>+~]+/);
    return parts.slice(0, -1).join(' ');
  };
  // Der Zustand des Subjekts gehört ebenfalls zum Schlüssel: sonst gliche
  // `.list-rows:hover { align-self: start }` eine Lücke aus, die im
  // Ruhezustand - also fast immer - besteht.
  const stateOf = (selector) => {
    const subject = selector.replace(/:(?:is|where)\(([^)]*)\)/g, '$1')
      .trim().split(/[\s>+~]+/).pop() ?? '';
    return (subject.match(/:(?!:)[\w-]+(?:\([^)]*\))?/g) ?? []).sort().join('');
  };
  const sharedRules = scopedRules(shared)
    .flatMap(({ selectors, body }) => selectors.map((sel) => ({
      keys: subjectKeys(sel), context: contextOf(sel), state: stateOf(sel), sel, body,
    })))
    .filter(({ keys }) => keys.size > 0);
  const elements = new Map();
  for (const { keys, context, state, sel } of sharedRules) {
    const id = `${context}|${state}|${[...keys].sort().join('')}`;
    if (!elements.has(id)) elements.set(id, { keys, context, state, label: sel });
  }
  for (const [, { keys, context, state, label }] of elements) {
    const body = sharedRules
      // Eine kontext- und zustandsfreie Regel trifft das Element immer; eine
      // gebundene nur in ihrem eigenen Kontext beziehungsweise Zustand.
      .filter(({ keys: own, context: ownContext, state: ownState }) =>
        [...own].every((key) => keys.has(key))
        && (ownContext === '' || ownContext === context)
        && (ownState === '' || ownState === state))
      .map(({ body: part }) => part).join(';');
    const selectors = [label];
    if (!istLesemass(declaredValue(body, MAX_WIDTH))) continue;
    // `clip` kappt wie `hidden`, nur ohne Scrollport - und die Block-Achse
    // lässt sich auch als Langform setzen. Der Grund für die Zusicherung ist
    // das Abschneiden, nicht die eine Schreibweise dafür.
    const overflow = declaredValue(body, ['overflow', 'overflow-y', 'overflow-block']);
    if (overflow === null || !/\b(?:hidden|clip)\b/.test(overflow)) continue;
    assert.equal(declaredValue(body, ALIGN_SELF), 'start',
      `${selectors.join(', ')} kappt aufs Lesemaß und clippt zugleich, ist also ein gekapptes Kind des Scroller-Grids: ohne align-self: start schneidet es den Überlauf ab, bevor .list-scroller ihn sieht`);
  }

  // Und kein später geladenes Modul-Stylesheet biegt den Wert wieder um -
  // auch nicht über die Kurzschreibweise place-self.
  for (const { file, body } of rulesFor('.list-rows')) {
    const align = declaredValue(body, ALIGN_SELF);
    if (align === null) continue;
    assert.equal(align, 'start',
      `${file}: .list-rows bekommt hier ein anderes align-self - genau der Rückfall, den die Regel darüber verhindert`);
  }

  // 4. Die BEIDEN Träger tragen DASSELBE Lesemaß.
  //
  //    `.list-rows` trug es, `.row-carrier` nicht - mit der ausgeschriebenen
  //    Begründung, die Listen ausserhalb der Küche seien nun einmal breiter.
  //    Das war eine Beschreibung des Bestands: gemessen bei 1440px stand die
  //    Aufgabenliste auf 720px und die Kontaktliste auf 1156px, also sprang die
  //    Inhaltsspalte beim Modulwechsel um 436px (Critique 2026-08-13).
  //    Welche der beiden Klassen eine Zeilenfolge trägt, ist eine Frage ihrer
  //    Verschachtelung; ihre Breite ist es nicht.
  for (const carrier of ['.list-rows', '.row-carrier']) {
    const body = scopedRules(shared)
      .filter(({ selectors }) => selectors.some((s) => s.trim() === carrier))
      .map(({ body: part }) => part).join(';');
    assert.ok(istLesemass(declaredValue(body, MAX_WIDTH)),
      `${carrier} muss auf dasselbe Lesemaß kappen wie der andere Träger - zwei Zahlen sind ein sichtbarer Sprung beim Modulwechsel, keine zwei Grammatiken`);
  }
});

/**
 * Der Kopf fluchtet mit dem Körper, den er überschreibt - AUCH wenn der Körper
 * die Ansicht wechselt.
 *
 * `.page-toolbar--narrow` zieht das Zeilenende des Kopfes auf das Lesemaß
 * (layout.css). Steht der Modifier fest im Markup einer Seite, die zwischen
 * einer gekappten und einer breiten Ansicht umschaltet, dann stimmt er in genau
 * einer der beiden: gemessen auf /tasks bei 1440px endete der Kopf im Kanban
 * bei x=972, das Board aber bei x=1408 - derselbe Versatz wie vorher, nur
 * andersherum.
 *
 * Die Kopplung ist deshalb: wer den Modifier setzt UND einen Ansichtsumschalter
 * hat, muss ihn beim Wechsel pflegen. Eine Regel, keine Allowlist - die nächste
 * Seite mit zwei Ansichten fällt genauso hinein.
 */
/**
 * Wer eine Sammelaktions-Pille zeigt, gibt seinem Scrollport den Nachlauf.
 *
 * Die Pille ist eine fixierte Shell-Flaeche ueber der Liste und verdeckt am
 * Scroll-Ende sonst genau die Zeilen, auf die sie sich bezieht. Der Nachlauf
 * dafuer stand an `.app-content` - und dort scrollt bei keinem der drei Module
 * mit Pille etwas: Einkauf und Vorrat scrollen in `.list-scroller`, die
 * Kontakte in `.contacts-list`. Gemessen blieben 16.334px² verdeckte
 * Zeilenflaeche auf /contacts und 16.732px² auf /shopping, waehrend die Regel
 * im Quelltext aussah, als taete sie ihre Sache (Critique 2026-08-13).
 *
 * Geprueft wird die KOPPLUNG, nicht eine Liste von Modulen: jede Seite, die
 * `setBulkPill` aufruft, muss die Rolle `has-bulk-safe-zone` vergeben. Damit
 * waechst die Zusicherung mit dem naechsten Modul mit, statt es zu vergessen.
 */
/**
 * Das Lesemass ist eine Eigenschaft der SEITE, nicht des Traegers.
 *
 * Es hing an `.list-rows` und `.row-carrier`, also an der untersten Schicht,
 * und galt damit fuer den Koerper und fuer nichts sonst. Gemessen bei 1440px
 * lag die Filterreihe der Kontakte 489px, der Gruppierungsschalter der Aufgaben
 * 434px und die Monatsnavigation des Budgets 436px rechts neben der Liste, auf
 * die sie wirken - sieben von zehn Routen ohne gemeinsame rechte Kante
 * (Critique 2026-08-13, zweite Runde). Der Fix davor hatte genau eine Schicht
 * erreicht, die angedockte Primaeraktion.
 *
 * Geprueft wird die Kopplung an beiden Enden: die Rolle setzt die Variable, die
 * Traeger lesen sie, und wer eine Zeilenliste UND einen eigenen Modul-Root hat,
 * traegt die Rolle auch.
 */
test('das Lesemass haengt an der Seite, nicht am Traeger', () => {
  const layout = read('../public/styles/layout.css');
  const shared = read('../public/styles/list-row.css');

  assert.match(layout, /\.(?:page-measure--narrow|app-page--reading)\s*\{[\s\S]*?--page-measure:\s*var\(--layout-reading\)/,
    'die Rolle muss die Variable setzen - sonst liest der Rest hier nichts');

  // Die Traeger lesen die Variable, mit der alten Konstante als Rueckfall.
  for (const carrier of ['.list-group', '.list-rows', '.row-carrier']) {
    const at = shared.indexOf(`\n${carrier} {`);
    assert.ok(at !== -1, `${carrier} muss es geben`);
    const body = shared.slice(at, shared.indexOf('\n}', at));
    assert.match(body, /max-width:\s*var\(--page-measure,\s*var\(--content-max-width-narrow\)\)/,
      `${carrier} muss das Lesemass der SEITE lesen, mit der Konstante als Rueckfall`);
  }

  // Und jede Seite, die eine Zeilenliste zeigt, traegt die Rolle - oder hat
  // einen ausgeschriebenen Grund, es nicht zu tun. Der Scan geht ueber die
  // Seiten, die `.list-row` rendern; Dokumente ist die benannte Ausnahme
  // (zweispaltig, Begruendung im Quelltext).
  const ZWEISPALTIG = /ZWEISPALTIG/;
  for (const entry of pageEntries()) {
    const page = `../public/pages/${entry.split('/')[0].replace(/\.js$/, '')}.js`;
    const src = read(page);
    if (!/class="[^"]*\blist-row\b/.test(src)) continue;
    if (ZWEISPALTIG.test(src)) continue;
    // Calendar agenda toggles reading measure per view (is-reading-measure).
    if (/is-reading-measure/.test(src) && /app-page--full|data-composition="full"/.test(src)) continue;
    assert.match(src, /page-measure--narrow|app-page--(?:reading|data|dashboard|form)|data-composition="(?:reading|data|dashboard|form)"|mode:\s*'(?:reading|data|dashboard|form)'|renderAppPage\s*\(/,
      `${page}: zeigt eine Zeilenliste, traegt das Lesemass der Seite aber nicht - `
      + 'Kopf und Bedienzeilen enden dann neben ihrem eigenen Koerper');
  }
});

test('wer eine Pille zeigt, markiert seinen Scrollport', () => {
  const layout = read('../public/styles/layout.css');
  assert.match(layout, /\.page-scrollport[^{]*\{[^}]*padding-block-end:[^;]*--shell-tail/,
    'die Rolle muss den Nachlauf auch wirklich setzen - sonst prueft der Rest hier eine Klasse ohne Wirkung');

  // STANDARD-PORT: Dokumente hat keinen eigenen Scrollport, es scrollt in
  // `.app-content`. Dort traegt der Platzhalter `.page-transition::after` den
  // Nachlauf, und --shell-tail enthaelt --bulk-pill-tail (R11 H4, gemessen 390px:
  // 156px = Leiste 76 + Pille 80). Die Regel dazu steht hier mit.
  const STANDARD_PORT = ['/documents/select-mode.ts'];
  assert.match(layout, /\.app-content:not\(:has\(\.page-scrollport\)\) > \.page-transition::after\s*\{[^}]*block-size:\s*var\(--shell-tail\)/,
    'der Standard-Port muss den Nachlauf am Platzhalter tragen - sonst deckt die Ausnahme unten nichts');
  for (const page of walkJsFiles('../public/pages/')) {
    const src = read(page);
    if (!/\bsetBulkPill\s*\(/.test(src)) continue;
    if (STANDARD_PORT.some((name) => page.endsWith(name))) continue;
    // A folder page marks its scrollport in another part than the one that shows the pill.
    const folder = /\/pages\/([^/]+)\//.exec(page)?.[1];
    assert.match(folder ? pageSource(folder) : src, /page-scrollport/,
      `${page}: zeigt eine Sammelaktions-Pille, markiert aber seinen Scrollport nicht - `
      + 'sie verdeckt dann am Listenende die Zeilen, auf die sie sich bezieht');
  }
});

/**
 * Und sie steht NUR dort - der Ersatz raeumt seinen Vorgaenger weg.
 *
 * Die Regel darueber kam 2026-08-13, weil die Pillenzone an `.app-content`
 * bei keinem der drei Module etwas ausrichtete. Entfernt wurde die alte dabei
 * nicht, und weil beide fuer sich richtig aussehen, fiel sieben Tage lang
 * niemandem auf, dass jedes Modul mit Pille sie zweimal zahlt: einmal als
 * Nachlauf IM Scrollport (wirksam) und einmal als toter Streifen darunter
 * (76px bei 1440x900 und 1680x1050, 80px bei 390x844, in allen drei Modulen
 * gleich, gemessen 2026-08-20).
 *
 * Geprueft wird die Abwesenheit an der Box, die NICHT scrollt. Das ist die
 * Gegenrichtung zum Guard darueber: der sagt „die Zone muss am Scrollport
 * stehen", dieser sagt „und sonst nirgends". Ein Guard, der nur das
 * Vorhandensein prueft, ist gegen doppelt gemoppelt blind - genau das ist hier
 * passiert.
 */
/**
 * Wer seinen eigenen Scrollport mitbringt, markiert ihn - app-weit.
 *
 * Die App hat zwei Scrollport-Architekturen, und die Nachlauf-Regel in
 * layout.css unterscheidet sie ueber `.page-scrollport`. Faellt die Rolle bei
 * einer Seite aus, greift die Regel dort an `.app-content` - also an der Box,
 * die den Scrollport ENTHAELT statt an ihm. Das Padding verkuerzt dann den
 * Scrollport, statt am Inhaltsende zu reiten: Sichtflaeche weg, und der
 * Streifen darunter scrollt nicht mit. Genau dieser Defekt lief von 2026-08-12
 * bis 2026-08-20, erst nur beim Install-Banner, dann doppelt bei der Pille.
 *
 * DAS KRITERIUM IST DER MODUL-ROOT, nicht eine Liste von Modulnamen: wer
 * `height: 100%` UND `overflow: hidden` an seiner `*-page`-Regel traegt, kann
 * nicht selbst scrollen und hat folglich ein Kind, das es tut. Damit waechst
 * die Zusicherung mit dem naechsten Modul mit, statt es zu vergessen.
 */
test('wer seinen eigenen Scrollport mitbringt, markiert ihn', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);

  // 1. Alle Seiten mit eigenem Scrollport, aus den Stylesheets gelesen.
  const eigenerPort = [];
  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      const selector = rule.selector.trim();
      // Nur der Modul-Root selbst: `.notes-page`, nicht `.notes-page .foo` und
      // nicht `.document-viewer__pdf-page` (eine PDF-Seite, kein Modul).
      if (!/^\.[a-z-]+-page$/.test(selector)) continue;
      if (!/height:\s*100%/.test(rule.body)) continue;
      if (!/overflow:\s*hidden/.test(rule.body)) continue;
      eigenerPort.push(selector.slice(1));
    }
  }
  assert.ok(eigenerPort.length >= 8,
    `es muessen mindestens die acht bekannten Seiten mit eigenem Scrollport gefunden werden, `
    + `gefunden: ${eigenerPort.join(', ')}`);

  // 2. Und jede von ihnen vergibt die Rolle in der Datei, die sie rendert.
  // A folder page (pages/<module>/) renders its root in one part and its scrollports in
  // others: it counts as one page, read as a whole (pageSource).
  const seiten = [...new Map(walkJsFiles('../public/pages/').map((f) => {
    const folder = /^\.\.\/public\/pages\/([\w-]+)\//.exec(f);
    return folder
      ? [folder[1], { f: `../public/pages/${folder[1]}/`, src: pageSource(folder[1]) }]
      : [f, { f, src: read(f) }];
  })).values()];
  for (const root of new Set(eigenerPort)) {
    const traeger = seiten.filter(({ src }) => src.includes(root));
    assert.ok(traeger.length > 0, `keine Seite unter public/pages/ rendert ${root}`);
    for (const { f, src } of traeger) {
      assert.match(src, /page-scrollport/,
        `${f}: rendert ${root} (height:100% + overflow:hidden, scrollt also nicht selbst), `
        + 'vergibt die Rolle page-scrollport aber nicht - der Nachlauf der fixierten '
        + 'Shell-Flaechen landet dann an .app-content und verkuerzt den Scrollport, '
        + 'statt am Inhaltsende zu reiten');
    }
  }
});

/**
 * Und die Rolle sitzt an etwas, das wirklich scrollt.
 *
 * Die Gegenrichtung zum Guard darueber: eine Klasse, die an einer Box klebt,
 * die gar keinen Ueberlauf hat, legt den Nachlauf ins Leere und sieht dabei
 * genauso richtig aus wie eine, die ihre Sache tut.
 */
/**
 * Und ein Scrollport nennt sein Bodenpolster nicht selbst.
 *
 * DIE ACHTE KOPIE. 2026-08-12 wurden sieben `padding-bottom: *-fab-clearance`
 * in vier Dateien abgeschafft und ein Guard dagegen gesetzt - er sucht nach
 * Eigenbau-TOKENS. Eine achte ueberlebte trotzdem, in calendar.css:
 *
 *   padding: var(--space-2) var(--space-4) calc(var(--space-16) + var(--space-4));
 *
 * Kein Token beim Namen, nur der dritte Wert eines Shorthands - 80px Reserve
 * fuer einen FAB, der in der Agenda am Zeiger ausgeblendet ist. Der alte Guard
 * konnte sie nicht sehen, weil er die falsche Sache suchte: nicht das Token ist
 * das Problem, sondern dass ein Scrollport seinen Bodenfreiraum ueberhaupt
 * selbst festlegt.
 *
 * Geprueft wird deshalb die BAUART: an einem Scrollport ist der dritte Wert
 * eines `padding`-Shorthands verboten, ebenso ein eigenes `padding-bottom`.
 * Sein Bodenpolster gehoert in `--scrollport-pad`, damit `.page-scrollport`
 * den Shell-Nachlauf DARAUF legen kann statt ihn zu ersetzen. Die Zwei-Wert-
 * Form (`padding: a b`) bleibt erlaubt: sie meint die Achsen, und die Rolle
 * ueberschreibt ihren Boden ohnehin.
 */
test('ein Scrollport nennt seinen Bodenfreiraum nicht selbst', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);

  const markiert = new Set();
  for (const file of walkJsFiles('../public/pages/')) {
    for (const m of read(file).matchAll(/["'`]([^"'`]*\bpage-scrollport\b[^"'`]*)["'`]/g)) {
      for (const cls of m[1].split(/\s+/)) {
        if (cls && cls !== 'page-scrollport' && /^[a-z][\w-]*$/.test(cls)) markiert.add(cls);
      }
    }
  }

  const verstoesse = [];
  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      // Nur Regeln, deren LETZTES Glied ein markierter Scrollport ist - eine
      // Regel auf ein Kind darin (`.agenda-view .agenda-day`) polstert das Kind.
      const letztes = rule.selector.trim().split(/\s+/).pop() || '';
      const klassen = [...letztes.matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]);
      if (!klassen.some((c) => markiert.has(c))) continue;

      for (const decl of rule.body.matchAll(/(^|[;{])\s*(padding(?:-bottom|-block-end)?)\s*:([^;]*)/g)) {
        const [, , prop, wert] = decl;
        // `revert-layer` legt keinen fest: es gibt den Boden an die Rolle zurueck.
        if (wert.trim() === 'revert-layer') continue;
        if (prop !== 'padding') {
          verstoesse.push(`${file}: ${rule.selector.trim()} → ${prop}:${wert.trim()}`);
          continue;
        }
        // Werte zaehlen, ohne calc(...)/var(...) mit ihren Leerzeichen zu zerlegen.
        const teile = wert.trim().replace(/\b(?:calc|var|min|max|clamp)\([^()]*(?:\([^()]*\)[^()]*)*\)/g, 'X').split(/\s+/).filter(Boolean);
        if (teile.length >= 3) {
          verstoesse.push(`${file}: ${rule.selector.trim()} → padding mit ${teile.length} Werten (${wert.trim()})`);
        }
      }
    }
  }

  assert.deepStrictEqual(verstoesse, [],
    'diese Scrollports legen ihren Bodenfreiraum selbst fest, statt ihn als '
    + '--scrollport-pad anzumelden. Genau so ueberlebte die achte FAB-Reserve den '
    + `Umbau von 2026-08-12: ${verstoesse.join(' | ')}`);
});

test('die Scrollport-Rolle sitzt an einer Box mit Ueberlauf', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);

  // Jede KLASSENGRUPPE, in der `page-scrollport` steht - nicht jede Klasse
  // einzeln. Die Scroll-Achse liegt am geteilten Baustein (`.list-scroller`,
  // `.budget-tab-panel`), waehrend `items-list` oder `--loans` nur benennen,
  // welche Liste es ist. Eine Pruefung je Klasse verlangte von jedem Namen
  // seine eigene Achse und waere an genau diesen Namen zerbrochen.
  const gruppen = [];
  for (const file of walkJsFiles('../public/pages/')) {
    for (const m of read(file).matchAll(/["'`]([^"'`]*\bpage-scrollport\b[^"'`]*)["'`]/g)) {
      const klassen = m[1].split(/\s+/).filter((c) => /^[a-z][\w-]*$/.test(c) && c !== 'page-scrollport');
      if (klassen.length) gruppen.push({ file, klassen });
    }
  }
  assert.ok(gruppen.length >= 10, `zu wenige markierte Scrollports gefunden: ${gruppen.length}`);

  const scrollend = new Set();
  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      if (!/overflow(-y)?:\s*(auto|scroll)/.test(rule.body)) continue;
      for (const cls of rule.selector.matchAll(/\.([a-z][\w-]*)/g)) scrollend.add(cls[1]);
    }
  }
  const blind = gruppen
    .filter(({ klassen }) => !klassen.some((c) => scrollend.has(c)))
    .map(({ file, klassen }) => `${file}: ${klassen.join('.')}`);
  assert.deepStrictEqual(blind, [],
    'diese Markierungen tragen page-scrollport, aber keine ihrer Klassen hat eine '
    + `Scroll-Achse - die Rolle legt dort einen Nachlauf ins Leere: ${blind.join(' | ')}`);
});

/* Ein Scrollport clippt nur, wessen Containing Block er ist. Ein absolut
 * positioniertes Kind ohne Versatz (`.sr-only`) steht an seiner statischen
 * Stelle, gehoert aber dem naechsten POSITIONIERTEN Vorfahren - war der
 * Scrollport `position: static`, entkam es seinem Clipping und blaehte den
 * Vorfahren auf. Gemessen im Vorrat (Critique 2026-09-26): 21 "Bearbeiten"-
 * Spans unten in der Liste machten #main-content zu einem zweiten Scroller
 * (scrollHeight 1766 bei 768), eine Wischgeste neben der Liste schob Kopf und
 * Liste weg. Budget trug dieselbe Anlage, nur zufaellig ohne Folgen. */
test('die Scrollport-Rolle ist Containing Block ihrer absoluten Nachfahren', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);
  const layoutRules = [...eachRule(read('../public/styles/layout.css'))].filter((rule) => rule.at.length === 0);
  const rolle = layoutRules.filter((rule) => rule.selector.split(',').some((s) => /\.page-scrollport\s*$/.test(s.trim())
    && !/:has\(/.test(s)));
  assert.ok(rolle.some((rule) => /(^|[;\s])position\s*:\s*(relative|absolute|sticky|fixed)\b/.test(rule.body)),
    'layout.css muss der Rolle .page-scrollport eine Positionierung geben - sonst entkommen .sr-only-Nachfahren dem Clipping des Scrollports');

  // Und keine Modulregel nimmt sie einem markierten Scrollport wieder weg.
  const markiert = new Set();
  for (const file of walkJsFiles('../public/pages/')) {
    for (const m of read(file).matchAll(/["'`]([^"'`]*\bpage-scrollport\b[^"'`]*)["'`]/g)) {
      for (const cls of m[1].split(/\s+/)) {
        if (cls && cls !== 'page-scrollport' && /^[a-z][\w-]*$/.test(cls)) markiert.add(cls);
      }
    }
  }
  const statisch = [];
  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      if (!/(^|[;\s])position\s*:\s*static\b/.test(rule.body)) continue;
      const letztes = rule.selector.trim().split(/\s+/).pop() || '';
      if ([...letztes.matchAll(/\.([a-z][\w-]*)/g)].some((m) => markiert.has(m[1]))) statisch.push(`${file}: ${rule.selector.trim()}`);
    }
  }
  assert.deepStrictEqual(statisch, [], `diese Regeln setzen einen Scrollport auf position: static: ${statisch.join(' | ')}`);
});

test('die Pillenzone steht nur am markierten Scrollport', () => {
  const layout = read('../public/styles/layout.css').replace(/\/\*[\s\S]*?\*\//g, '');

  // Jede Regel, deren Selektor auf `.app-content` endet und ein Padding aus
  // einer der drei Zonen setzt. Geprueft werden alle drei und nicht nur die
  // Pille: der Defekt ist die BAUART, nicht die Flaeche - der Install-Banner
  // machte 2026-08-19 exakt denselben Fehler auf demselben Selektor.
  //
  // `.app-content:not(:has(.page-scrollport))` ist ausgenommen und ist das
  // Gegenteil des Defekts: dieser Selektor sagt ausdruecklich „nur, wenn die
  // Seite KEINEN eigenen Scrollport mitbringt" - dann ist .app-content der
  // Scrollport und der Nachlauf gehoert ihm.
  const ZONEN = /--(?:fab-safe-zone|bulk-pill-safe-zone|install-prompt-tail|shell-tail)/;
  const treffer = [];
  for (const m of layout.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim().replace(/\s+/g, ' ');
    if (!/\.app-content\s*$/.test(selector)) continue;
    if (/:not\(:has\([^)]*\.page-scrollport[^)]*\)\)\s*$/.test(selector)) continue;
    if (!/padding/.test(m[2]) || !ZONEN.test(m[2])) continue;
    treffer.push(selector);
  }

  assert.deepStrictEqual(treffer, [],
    'diese Regeln polstern .app-content mit einer Shell-Zone, ohne den Fall '
    + 'auszuschliessen, in dem die Seite ihren eigenen Scrollport mitbringt. Dort '
    + 'scrollt .app-content nicht, das Padding verkuerzt den echten Scrollport und '
    + `wird zum toten Band darunter: ${treffer.join(', ')}`);
});

test('ein Kopf mit --narrow pflegt ihn beim Ansichtswechsel', () => {
  for (const page of walkJsFiles('../public/pages/')) {
    const src = read(page);
    if (!src.includes('page-toolbar--narrow')) continue;
    // Ein Umschalter im Sinne dieser Regel wechselt den KÖRPER, nicht einen
    // Filter: er trägt `data-view` und schreibt seinen Wert in den Zustand.
    if (!/data-view/.test(src) || !/viewMode|state\.view\b/.test(src)) continue;
    assert.match(src, /classList\.toggle\(\s*'page-toolbar--narrow'/,
      `${page}: setzt --narrow und wechselt die Ansicht, pflegt den Modifier aber nicht mit - in einer der beiden Ansichten endet der Kopf dann neben seinem eigenen Körper`);
  }
});

/**
 * EINE Antwort auf den FAB, nicht zwei entgegengesetzte.
 *
 * Ausgangslage (Critique 2026-07-30): der FAB ist fixiert in der unteren rechten
 * Ecke und lag über den Zeilenaktionen. Es gab zwei Antworten im selben Modul.
 * Einkauf und Vorrat reservierten eine 76px-Gasse in JEDER Zeile
 * (`padding-inline-end: var(--fab-lane)`) - kollisionsfrei in 12/12 Messungen,
 * aber bei 320px 24% der Viewportbreite und Artikelnamen auf rund vier lesbare
 * Zeichen gekürzt. Mahlzeiten und Rezepte reservierten nichts und sammelten
 * 14 Überdeckungen bis 53.2%.
 *
 * Die Antwort ist ein kürzerer Scrollport (`--fab-safe-zone`), nicht Platz in
 * der Zeile - und ausdrücklich auch kein Wegfahren des FAB mehr (siehe unten,
 * #634).
 */
test('der FAB weicht der Zeile, statt eine Gasse zu reservieren', () => {
  const layout = read('../public/styles/layout.css');
  const tokens = read('../public/styles/tokens.css');
  const router = routerSource();

  // Die Gasse darf nicht zurückkehren - in keinem Modul-CSS.
  const styleDir = new URL('../public/styles/', import.meta.url);
  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    const css = read(`../public/styles/${file}`);
    const live = css
      .replace(/\/\*[\s\S]*?\*\//g, '')  // Kommentare dürfen die Historie nennen
      .match(/var\(--fab-lane\)/g);
    assert.equal(live, null, `${file} reserviert wieder eine FAB-Gasse (var(--fab-lane))`);
  }
  assert.doesNotMatch(tokens.replace(/\/\*[\s\S]*?\*\//g, ''), /--fab-lane\s*:/,
    '--fab-lane ist stillgelegt und darf nicht wieder definiert werden');

  // Die FAB-Zone ist eine Höhe, kein Padding. `padding-bottom` am scrollenden
  // Element sitzt am Inhaltsende und wandert beim Scrollen mit - es wirkte
  // deshalb nur, wenn der Nutzer schon unten war, und ließ bei scrollTop=0 bis
  // 80,6% einer Zeilenaktion verdeckt (Critique P1, 2026-07-30).
  //
  // WO SIE UEBERHAUPT NOCH GILT, IST SEIT 2026-08-10 EINE FRAGE DER LEISTE.
  // Solange der FAB ueber dem Scrollport schwebte, war die Zone der einzige
  // Weg, die #634-Zusicherung zu halten - und sie kostete auf dem Telefon 92px
  // ueber die volle Breite (11 % des Geraets). Sitzt er dagegen IN der
  // Nav-Kapsel, steht unter ihm Chrome statt Inhalt, und dieselbe Zusicherung
  // haelt ohne reservierten Streifen. Beides wird hier geprueft, weil beides
  // gleichzeitig gilt: Desktop schwebend MIT Zone, mobil eingesetzt OHNE.
  assert.match(tokens, /--fab-safe-zone:\s*calc\([^;]*--fab-gap[^;]*--fab-size[^;]*;/,
    'der SCHWEBENDE Fall braucht seine Zone weiter, abgeleitet aus --fab-gap und --fab-size');
  assert.match(
    tokens,
    /@media\s*\(max-width:\s*1023px\)\s*\{\s*:root\s*\{[^}]*--fab-safe-zone:\s*0px/,
    'wo die Bottom-Nav steht, faellt --fab-safe-zone auf 0 - der FAB sitzt dort in der Kapsel'
  );
  // Der eingesetzte FAB rechnet aus der Kapselgeometrie, nicht aus --fab-gap:
  // er soll in der Bar-Zeile ZENTRIERT sitzen, und das haengt an der Barhoehe
  // und an seiner eigenen Groesse.
  assert.match(
    tokens,
    /--fab-offset-bottom:\s*calc\([^;]*var\(--nav-capsule-height,\s*var\(--nav-height-mobile\)\)[^;]*--fab-size[^;]*\)/s,
    'der eingesetzte FAB zentriert sich aus der GEMESSENEN Kapselhoehe (Fallback --nav-height-mobile) und --fab-size'
  );
  // Dieselbe Hoehe fuer den hinteren Abstand: mit zweizeiligen Labels (el,
  // fil) waechst die Kapsel auf 72px, und mit der Sollhoehe sass der Knopf
  // 16/8px statt mittig (Nav-Polish 2026-10-15).
  assert.match(
    tokens,
    /--nav-fab-inset:\s*calc\(\(var\(--nav-capsule-height,\s*var\(--nav-height-mobile\)\)\s*-\s*var\(--fab-size\)\)\s*\/\s*2\)/,
    'der hintere FAB-Abstand rechnet aus derselben gemessenen Kapselhoehe'
  );
  // Und die Kapsel macht ihm denselben Platz frei, aus derselben Groesse -
  // sonst stuende der Knopf halb auf dem letzten Tab.
  assert.match(
    layout,
    /\.nav-bottom__items\s*\{[^}]*padding-inline-end:\s*calc\(var\(--fab-size\)/,
    'die Nav-Kapsel muss ihr hinteres Ende aus --fab-size freihalten'
  );
  // PADDING, NICHT MARGE - seit 2026-08-12, und der Wechsel ist eine Korrektur
  // der Invariante, nicht des Mechanismus. Die Marge verkuerzte den Scrollport um
  // 96px ueber die volle Breite und sicherte damit „bei KEINEM Scrollstand liegt
  // etwas Bedienbares unter dem Knopf" zu. Notwendig ist „nichts ist
  // UNERREICHBAR", und der gemessene Schaden lag beide Male am SCROLL-ENDE. Dort
  // legt der Nachlauf leeren Raum unter den Knopf; mitten im Scrollen laesst sich
  // Inhalt unter ihm wegschieben. Der Preis der Strenge war das
  // Dashboard-Raster, das 96px ueber der Fensterkante abbrach.
  //
  // Die Marge darf nicht zurueckkommen: sie ist das eine, was die Sichtflaeche
  // kostet.
  // SEIT 2026-08-20 IST DIE FAB-ZONE EIN SUMMAND, KEIN FERTIGES PADDING.
  // Hier stand die Forderung, sie als `padding-block-end` an `.app-content` zu
  // finden - und genau diese Bauart war der Defekt: bei den acht Seiten mit
  // eigenem Scrollport verkuerzt ein Padding dort die Bezugshoehe des
  // Modul-Roots, statt am Inhaltsende zu reiten. Der Nachlauf haengt jetzt an
  // `.page-scrollport`; die FAB-Zone erreicht ihn als `--fab-tail`.
  //
  // Geprueft wird die KETTE, weil jedes Glied fuer sich harmlos aussieht: die
  // Bedingung setzt den Summanden, die Summe zaehlt ihn, die Regel legt sie an.
  assert.match(layout, /:has\([^)]*\.page-fab[^{]*\{[^}]*--fab-tail:\s*var\(--fab-safe-zone\)/,
    'die FAB-Zone muss unter der FAB-Bedingung zum Summanden --fab-tail werden');
  assert.match(layout, /--shell-tail:\s*calc\([^;]*--fab-tail[^;]*\)/,
    'und --fab-tail muss in der Summe --shell-tail auftauchen, sonst zaehlt ihn niemand');
  assert.match(layout, /\.page-scrollport[^{]*\{[^}]*padding-block-end:[^;]*--shell-tail/,
    'und --shell-tail muss als padding-block-end am Scrollport landen - am Scroll-Ende '
    + 'liegt damit leerer Raum unter dem Knopf, und der Scrollport bleibt porthoch');
  assert.doesNotMatch(layout.replace(/\/\*[\s\S]*?\*\//g, ''), /margin-block-end:\s*var\(--fab-safe-zone\)/,
    'die FAB-Zone darf den Scrollport nicht wieder verkuerzen (Marge statt Nachlauf): '
    + 'das schnitt das Dashboard-Raster 96px ueber der Fensterkante ab');

  // Die drei auseinandergedrifteten Kopien bleiben abgeschafft. Sie rechneten
  // `--target-lg + --space-6 + --space-4` = 88px und zählten --nav-bottom-height
  // nicht mit - mobil also um mehr als 60px zu klein.
  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    const live = read(`../public/styles/${file}`).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(live, /--[\w-]*fab-clearance/,
      `${file} führt wieder ein eigenes FAB-Freiraum-Token statt --fab-safe-zone`);
  }

  // #634: Der FAB darf sich beim Scrollen nicht mehr zurückziehen.
  //
  // Er tat es einmal, um die Zeilenaktion unter sich freizugeben - eine
  // Begründung, die `--fab-safe-zone` (oben geprüft) vollständig übernommen hat.
  // Übrig blieb ein Zustand an einer Klasse, den nur ein weiteres Scroll-
  // Ereignis wieder abnahm: ein einziges Abwärts-Delta ohne Nutzergeste (die
  // iOS-Adressleiste, Scroll-Anchoring beim Nachladen einer Liste) machte die
  // Primäraktion des Moduls unerreichbar. Gemeldet für /tasks auf iPhone-Safari,
  // möglich in jedem Modul mit FAB.
  //
  // Diese Zusicherung ist absichtlich eine Regel und keine Allowlist: sie
  // verbietet die MECHANIK, nicht den einen Klassennamen, unter dem sie stand.
  assert.doesNotMatch(layout.replace(/\/\*[\s\S]*?\*\//g, ''), /\.page-fab--retracted/,
    '.page-fab--retracted ist entfallen (#634) und darf nicht zurückkehren');
  assert.doesNotMatch(router, /fab-scroll\.[jt]s|installFabRetract/,
    'router.ts darf keinen Scroll-Mechanismus mehr am FAB verdrahten (#634)');
  assert.equal(moduleGone('../public/utils/fab-scroll'), true,
    'utils/fab-scroll.js ist entfallen (#634)');
  assert.doesNotMatch(read('../public/sw.js'), /fab-scroll\.[jt]s/,
    'sw.js darf die entfallene Datei nicht precachen - ein 404 lässt die gesamte SW-Installation scheitern');

  // Und niemand baut sie unter anderem Namen nach: kein Modul darf dem FAB seine
  // Bedienbarkeit nehmen und sie an einen Zustand hängen, den der Nutzer nicht
  // selbst wieder auflöst.
  //
  // AUSGENOMMEN ist `.keyboard-visible` - der einzige Zustand, der den FAB
  // legitim verbirgt. Hier stand, er ende „immer, wenn der Nutzer die Tastatur
  // schließt". Das war die unbelegte Annahme, die den Melder ein zweites Mal
  // traf: die Erkennung las nur den Viewport, und den schrumpft die
  // iOS-Adressleiste ohne jede Tastatur. Was die Ausnahme trägt, ist nicht der
  // Klassenname, sondern die Bedingung dahinter - und die prüft der Test
  // „die Tastatur-Erkennung hängt am Fokus, nicht nur am Viewport".
  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    const live = read(`../public/styles/${file}`).replace(/\/\*[\s\S]*?\*\//g, '');
    const fabRules = (live.match(/[^{}]*\.page-fab[^{]*\{[^}]*\}/g) ?? [])
      .filter((rule) => !/keyboard-visible/.test(rule));
    for (const rule of fabRules) {
      assert.doesNotMatch(rule, /opacity:\s*0\s*[;}]/,
        `${file} blendet den FAB per opacity aus - genau der Zustand aus #634`);
      assert.doesNotMatch(rule, /pointer-events:\s*none/,
        `${file} nimmt dem FAB die Bedienbarkeit - genau der Zustand aus #634`);
    }
  }
});

/**
 * WER DEN FAB VERSTECKT, NIMMT IHM SEINEN NACHLAUF (Etappe 6, 2026-08-13).
 *
 * `--fab-safe-zone` haengt an `:has(.fab-layer .page-fab:not([hidden])) `. Das
 * ist ein STELLVERTRETER fuer „hier schwebt ein Knopf ueber dem Scrollport",
 * und er wird falsch, sobald CSS statt der Seite versteckt: der Knoten bleibt
 * ohne `hidden` stehen, der Selektor trifft, und der Nachlauf reserviert Platz
 * fuer eine Flaeche von 0x0. Gemessen bei 1440x900 auf sechs Routen (/tasks,
 * /calendar, /shopping, /contacts, /budget, /notes): 96px, auf /shopping 156
 * statt 60.
 *
 * DER GUARD PRUEFT DIE PAARUNG, NICHT DIE VIER STELLEN. Vier Regeln in drei
 * Dateien verstecken heute einen FAB, aus vier verschiedenen Gruenden - eine
 * Allowlist waere in dem Moment veraltet, in dem eine fuenfte dazukommt, und
 * genau so ist dieser Befund entstanden. Verlangt wird deshalb: zu jeder Regel,
 * die einen `.page-fab` per `display: none` versteckt, steht im selben
 * Stylesheet eine Regel derselben Bedingung, die `--fab-safe-zone` nullt.
 *
 * AUSGENOMMEN ist `.page-fab[hidden]` - dort deckt das `:not([hidden])` der
 * Nachlauf-Regel den Fall bereits ab. Das ist keine Ausnahme von der Regel,
 * sondern ihre andere Haelfte. Die Bedingung muss am FAB SELBST haengen: eine
 * erste Fassung schloss jeden Selektor aus, in dem `[hidden]` irgendwo vorkam,
 * und uebersah damit ausgerechnet die Dock-Regel
 * `body:has(.toolbar-new-btn:not([hidden])) …` - den Anlassfall.
 */
test('jede CSS-Ausblendung des FAB nullt seinen Nachlauf', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);
  const versteckt = [];
  const nullt = [];
  const norm = (s) => s.replace(/\s+/g, ' ').trim();

  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    for (const { selector, body } of eachRule(read(`../public/styles/${file}`))) {
      const trifftFab = /\.page-fab\b|#fab-new-item\b/.test(selector);
      const nurHidden = /\.page-fab\[hidden\]|#fab-new-item\[hidden\]/.test(selector);
      if (trifftFab && /display:\s*none/.test(body) && !nurHidden) {
        versteckt.push({ file, selector: norm(selector) });
      }
      if (/--fab-safe-zone:\s*0/.test(body)) nullt.push({ file, selector: norm(selector) });
    }
  }

  // Reichweite zuerst: ein Guard ueber eine leere Liste ist keine Zusicherung.
  // Drei seit Runde 7 (2026-09-27): die Dock-Weiche
  // `body:has(.toolbar-new-btn:not([hidden])) #fab-layer .page-fab` fiel mit
  // dem letzten handgebauten Kopfknopf - samt ihrer Nachlauf-Paarung.
  assert.ok(versteckt.length >= 3,
    `Reichweite: nur ${versteckt.length} Ausblende-Regeln gefunden - der Scanner greift nicht mehr`);

  // Die Bedingung ist der Selektor OHNE sein FAB-Ziel. Statt ihn zu zerlegen
  // (`:has()` haelt beliebige Klammern), wird die Verwandtschaft ueber die
  // Teilzeichenkette gepruefet: `body:has(.toolbar-new-btn:not([hidden]))` steckt in
  // `body:has(.toolbar-new-btn:not([hidden])) #fab-layer .page-fab`, und
  // `#fab-layer #fab-new-item` steckt in `body:has(#fab-layer #fab-new-item)`.
  const ohnePaar = versteckt.filter(({ file, selector }) => !nullt.some((z) =>
    z.file === file && (selector.includes(z.selector) || z.selector.includes(selector))));

  assert.deepEqual(ohnePaar.map((x) => `${x.file}: ${x.selector}`), [],
    'diese Regeln verstecken den FAB, ohne --fab-safe-zone zu nullen - dort reserviert '
    + 'der Nachlauf am Scroll-Ende Platz fuer einen Knopf ohne Flaeche');
});

/**
 * #634, dritte Runde: der FAB gehört nicht in den Scrollport.
 *
 * Nach Retract und Tastatur-Erkennung meldete derselbe Nutzer den Defekt ein
 * drittes Mal - in der PWA, ohne Adressleiste, ohne Tastatur. Was blieb, war der
 * Ort: der FAB ist `position: fixed`, hing aber im Modul-Root und damit INNERHALB
 * von `.app-content`, dem Container, der auf den meisten Routen scrollt. Ein
 * fixiertes Kind eines Scrollers ist auf iOS nicht verlässlich viewport-fest; es
 * wird gegen den gescrollten Inhalt aufgelöst und wandert mit der wachsenden
 * Liste aus dem Bild. Genau die Falle, die die Bottom-Nav schon aus
 * `position: fixed` geholt hatte - der FAB war das letzte fixierte Element, das
 * noch im Scrollport stand.
 *
 * Die Zusicherung ist der ORT, nicht der Weg dorthin: der FAB hängt in einer
 * Shell-Layer neben `.app-content`, und kein Stylesheet darf ihn wieder über
 * einen Modul-Kontext adressieren - eine solche Kette existiert nach dem Umzug
 * nicht mehr und wäre still wirkungslos.
 */
test('der Page-FAB hängt in der Shell, nicht im Scrollport', () => {
  const router = routerSource();
  const layout = read('../public/styles/layout.css');
  const styleDir = new URL('../public/styles/', import.meta.url);

  // 1. Die Layer ist ein Geschwister von .app-content, kein Kind.
  //
  // Auf die REIHENFOLGE geprüft, nicht auf die unmittelbare Nachbarschaft: die
  // Zusicherung ist „hinter dem Scrollport, vor der Nav", und das war sie schon
  // immer. Als wörtliches `main, fabLayer, bottomNav` schlug sie fehl, sobald
  // ein weiteres Shell-Kind dazwischen einsortiert wurde (der Pillen-Stapel,
  // Critique 2026-08-13) - eine Zusicherung, die eine Nachbarschaft festnagelt,
  // prüft die Nachbarschaft, nicht die Sache.
  assert.match(router, /shellNodes\s*=\s*\[[^\]]*\bmain\b\s*,[^\]]*\bfabLayer\b\s*,[^\]]*\bbottomNav\b/,
    'die FAB-Layer muss als Shell-Kind hinter dem Scrollport und vor der Bottom-Nav hängen (#634)');
  assert.match(layout, /\.fab-layer\s*\{[^}]*position:\s*absolute/,
    '.fab-layer braucht einen eigenen Kasten an der Shell-Ecke (#634)');

  // 2. Jede Seite zieht ihren FAB dorthin um - auch die, die ihn erst nach den
  //    Daten anlegt, und auch die Soft-Navigation zwischen Tabs.
  assert.ok((router.match(/adoptPageFab\(\)/g) ?? []).length >= 4,
    'adoptPageFab() muss definiert und an allen Renderpfaden aufgerufen werden (#634)');
  assert.match(router, /clearPageFab\(\)/,
    'der FAB der alten Seite muss mit ihrem Inhalt verschwinden, nicht später (#634)');

  // 3. Und niemand adressiert ihn wieder über einen Modul-Vorfahren. Das ist eine
  //    Regel über alle Stylesheets, keine Allowlist: erlaubt sind nur Wurzeln,
  //    die den Umzug überleben (Dokument, Shell, Layer).
  const ALLOWED_ROOT = /^(html|body|:root|\.app-shell|\.fab-layer|\.keyboard-visible)/;
  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    // eachRule: a `[^{}]*\{[^}]*\}` scan swallows the first rule of every block, and since
    // phase 4 (D1) every sheet stands in `@layer` blocks.
    for (const { selector: list } of eachRule(read(`../public/styles/${file}`))) {
      const selectors = list.split(',');
      for (const selector of selectors) {
        if (!selector.includes('.page-fab')) continue;
        const prefix = selector.slice(0, selector.indexOf('.page-fab')).trim();
        assert.ok(prefix === '' || ALLOWED_ROOT.test(prefix),
          `${file}: "${selector.trim()}" adressiert den FAB über einen Modul-Kontext - `
          + 'seit #634 hängt er in der Shell, die Kette greift nicht mehr');
      }
    }
  }
});

/**
 * #634, zweite Runde: auch eine falsch erkannte Tastatur darf den FAB nicht
 * nehmen.
 *
 * Nach dem Entfernen des Scroll-Retracts meldete derselbe Nutzer denselben
 * Defekt weiter, jetzt in /tasks UND /pantry. Übrig war der zweite Zustand, der
 * den FAB verbirgt: `.keyboard-visible`. Er wurde allein aus einem geschrumpften
 * visualViewport geschlossen - eine Messung, die auf iOS auch die ausfahrende
 * Adressleiste auslöst, ganz ohne Tastatur. Und er hing an genau einem
 * `resize`: blieb ein zweites aus, blieb der FAB weg.
 *
 * Damit hatte der Retract-Fix die Mechanik entfernt, aber nicht ihre Form. Die
 * Form ist: ein Zustand, der die Primäraktion verbirgt, aus einem Signal
 * geschlossen wird, das nicht bedeutet was es soll, und keinen Rückweg hat, der
 * garantiert kommt. Dieser Test hält die Gegenform fest - nicht den Namen der
 * Funktion, sondern die drei Eigenschaften.
 */
test('die Tastatur-Erkennung hängt am Fokus, nicht nur am Viewport', () => {
  const router = routerSource();

  const sync = router.match(/function syncKeyboardVisible\(\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  assert.ok(sync, 'syncKeyboardVisible() muss es geben - sie hält die Bedingung an einer Stelle');

  // 1. Das Signal muss bedeuten, was es behauptet: eine Tastatur ist offen,
  //    wenn ein Texteingabefeld den Fokus hat. Der Viewport bestätigt nur.
  assert.match(sync, /isTextEntry\(document\.activeElement\)/,
    'die Tastatur gilt nur als offen, wenn ein Texteingabefeld den Fokus hat (#634)');
  assert.match(sync, /focused && shrunk|shrunk && focused/,
    'Fokus UND Viewport - eine der beiden Bedingungen allein reicht nicht (#634)');

  // 2. Der Rückweg, der dem Retract fehlte: focusout kommt immer, und jede
  //    Navigation fokussiert #main-content, was die Bedingung ebenfalls löst.
  assert.match(router, /addEventListener\('focusout', scheduleKeyboardSync\)/,
    'focusout muss den Zustand auflösen - der Rückweg, der nicht ausbleiben kann (#634)');
  assert.match(router, /addEventListener\('focusin', scheduleKeyboardSync\)/,
    'focusin muss den Zustand nachziehen');

  // 3. Eine Stelle, nicht zwei: ein zweiter Setzer hätte einen eigenen Rückweg,
  //    und genau daran ist die erste Fassung gestorben.
  assert.equal((router.match(/keyboard-visible/g) ?? []).length, 1,
    'keyboard-visible darf nur in syncKeyboardVisible() gesetzt werden (#634)');

  // 4. Und der Rückweg selbst darf nicht wieder an einem Ereignis hängen, das
  //    ausbleiben kann: `requestAnimationFrame` ruht in verborgenen Tabs. Beim
  //    Nachmessen im Browser blieb der Zustand damit stehen - dieselbe Form wie
  //    der Defekt, nur eine Ebene tiefer. Timer werden gedrosselt, aber laufen.
  const scheduler = router.match(/function scheduleKeyboardSync\(\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  assert.ok(scheduler, 'scheduleKeyboardSync() muss es geben');
  assert.doesNotMatch(scheduler, /requestAnimationFrame/,
    'der Rückweg darf nicht an rAF hängen - das ruht in verborgenen Tabs (#634)');
  assert.match(scheduler, /setTimeout/,
    'der aufgeschobene Abgleich läuft über einen Timer, der auch verborgen feuert (#634)');

  // Picker öffnen keine Tastatur. Ohne diese Trennung verschwände der FAB,
  // sobald jemand ein Datums- oder Farbfeld antippt.
  const nonText = router.match(/NON_TEXT_INPUT_TYPES = new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? '';
  for (const type of ['date', 'checkbox', 'radio', 'color', 'file', 'range']) {
    assert.match(nonText, new RegExp(`'${type}'`),
      `input[type=${type}] öffnet keine Tastatur und darf den FAB nicht verbergen`);
  }
});

// --------------------------------------------------------
// Küche: der Weg in eine fremde Liste
// --------------------------------------------------------

/**
 * Alle Aufrufe, mit denen eine Seite Artikel in einen anderen Tab schiebt.
 *
 * Erkannt am Muster, nicht an einer Liste: letztes Segment `to-shopping-list`
 * oder `import-<etwas>`. Ein künftiger Geschwister-Pfad fällt damit auf, ohne
 * dass jemand daran denken muss, ihn hier einzutragen.
 */
function transferCalls(source) {
  return [...source.matchAll(/api\.post\(\s*[`'"]([^`'"]+)[`'"]/g)]
    .map((match) => match[1])
    .filter((url) => /\/to-shopping-list$|\/import-[a-z-]+$/.test(url));
}

/** Dieselben Pfade auf der Serverseite. */
function transferRoutes(source) {
  // Indented too: since S7 a route folder registers its routes inside a function.
  const heads = [...source.matchAll(/^[ \t]*router\.(get|post|put|patch|delete)\('([^']+)'/gm)];
  return heads
    .map((head, index) => ({
      method: head[1],
      path: head[2],
      body: source.slice(head.index, heads[index + 1]?.index ?? source.length),
    }))
    .filter(({ method, path }) => method === 'post' && /[/-]to-shopping-list$|\/import-[a-z-]+$/.test(path));
}

/**
 * Wege mit eigenem Dialog AUF DEM ZIEL: dort gibt es die Liste schon, die
 * Vorpruefung "keine Einkaufsliste" faellt weg. Seit R23 (D2, D3) haben beide
 * trotzdem ein Rueckgaengig - der Dialog schuetzt vor dem Fehlgriff, nicht vor
 * dem Irrtum, den man erst am Ergebnis sieht (der Import las bis dahin die
 * Rezept-Mahlzeiten nicht, die Uebernahme leerte die Liste).
 */
const CONFIRMED_TRANSFERS = new Map([
  ['import-meal-plan', 'Einkauf holt sich den Essensplan: eigener Dialog mit Zeitraum-Wahl und '
    + 'Vorschau („X Zutaten aus Y Mahlzeiten"), bestätigt auf der Zielliste selbst.'],
  ['import-shopping', 'Einkauf räumt in den Vorrat ein: eigener Dialog, in dem Menge, Einheit und '
    + 'Lagerort pro Artikel gesetzt werden - kein versehentlich auslösbarer Knopf.'],
]);

const isConfirmedTransfer = (url) => [...CONFIRMED_TRANSFERS.keys()].some((name) => url.endsWith(name));

/**
 * EINE Dublettenregel an allen Uebergaben in den Einkauf (R23, D2).
 *
 * Gemessen (Critique R23, G3 P1): drei Regeln an vier Wegen. Das Rezept
 * uebersprang Offenes gleichen Namens, der Vorrat auch (per NOCASE, nur ASCII),
 * Mahlzeit-Karte und beide Essensplan-Importe schrieben alles neu - zweimal
 * "Zwiebeln" nach zwei Mahlzeiten aus einem Rezept. Die Regel steht jetzt in
 * server/services/kitchen-handover.js; dieser Guard sucht den Routenbestand ab,
 * damit kein Weg sie wieder selbst schreibt.
 */
test('jede Übergabe in den Einkauf geht über die eine Dublettenregel', () => {
  const routesDir = new URL('../server/routes/', import.meta.url);
  let checked = 0;
  // recursive: since S7 a large module is a folder of route files.
  for (const entry of readdirSync(routesDir, { recursive: true, encoding: 'utf8' })) {
    // .ts too: a route file written in TypeScript (phase 2 onward) is a route file.
    if (!/\.(js|ts)$/.test(entry)) continue;
    for (const route of transferRoutes(read(`../server/routes/${entry}`))) {
      if (route.path.endsWith('import-shopping')) continue;
      checked += 1;
      assert.match(route.body, /handOverToShoppingList\(/,
        `POST ${route.path} (${entry}) muss über handOverToShoppingList() schreiben`);
      assert.doesNotMatch(route.body, /INSERT INTO shopping_items/,
        `POST ${route.path} (${entry}) schreibt selbst in den Einkauf - dann gilt dort eine eigene Regel`);
      assert.doesNotMatch(route.body, /is_checked = 0|COLLATE NOCASE/,
        `POST ${route.path} (${entry}) prüft Dubletten selbst`);
    }
  }
  assert.ok(checked >= 5, `fünf Übergaben erwartet (Rezept, Karte, Woche, Essensplan, Vorrat), gefunden: ${checked}`);

  const service = read('../server/services/kitchen-handover.js');
  assert.match(service, /is_checked = 0/, 'nur OFFENE Artikel zählen - was gekauft ist, braucht das nächste Gericht wieder');
  assert.match(service, /ingredientMatchKey/, 'der Name wird wie jede Küchen-Identität normalisiert, nicht per SQLite-NOCASE');
  for (const route of ['meals.js', 'shopping/handover.ts']) {
    assert.match(read(`../server/routes/${route}`), /mealPlanSource\(db\.get\(\), \{ (?:mealId|from, to) \}\)|mealPlanSource\(db\.get\(\), range/,
      `${route}: der Essensplan wird über die eine Quelle gelesen, die Rezept-Mahlzeiten mitnimmt`);
  }
});

/**
 * Der Zustand „es gibt noch keine Einkaufsliste" hatte VIER Antworten.
 *
 * Gemessen (Audit 2026-07-30, P1-A): zwei Zeichenketten, zwei Töne und genau ein
 * Ausweg. `pantry.js` sagte in `warning`, was zu tun ist; `recipes.js` und
 * `meals.js` benannten in `danger` nur den Zustand - rot behauptet dabei, etwas
 * sei kaputt, obwohl eine noch nicht angelegte Liste bloß eine fehlende
 * Voraussetzung ist. Im Mahlzeiten-Modal stand derselbe Satz ein viertes Mal als
 * deaktiviertes `<option>` neben einem Knopf, der nichts tat. Und `recipes.js`
 * lieh sich dafür `meals.noShoppingLists`: ein Refactor im Essensplan hätte den
 * Text der Rezepte stillschweigend mitgenommen.
 *
 * Der Guard hält die Regel, nicht die vier Dateien: er findet JEDEN Transfer im
 * Seitenbestand und verlangt, dass dessen Vorprüfung aus dem geteilten Baustein
 * kommt.
 */
test('der Zustand „keine Einkaufsliste" hat genau eine Antwort', () => {
  const de = JSON.parse(read('../public/locales/de.json'));
  const helper = read('../public/utils/kitchen-transfer.ts');

  // Der Helfer kapselt Prüfung UND Antwort. Ein geteilter Locale-Key allein
  // hätte Ton, Ausweg und Vorprüfung unberührt gelassen - genau die Teile, die
  // auseinandergelaufen waren.
  assert.match(helper, /export async function resolveShoppingTarget/,
    'die Vorprüfung gehört in den geteilten Baustein, nicht in die drei Aufrufer');
  assert.match(helper, /showToast\(message, 'warning', TRANSFER_TOAST_MS, action\)/,
    'Ton warning statt danger: eine fehlende Voraussetzung ist keine Störung');
  assert.match(helper, /navigate\('\/shopping'\)/,
    'die Antwort muss einen Ausweg tragen, nicht nur den Zustand benennen');
  assert.match(helper, /isModuleDisabled\('shopping'\)/,
    'ist der Einkauf abgeschaltet, wäre der Ausweg eine Sackgasse - dann entfällt er');

  let checked = 0;
  // A folder page counts as one page (its former file name, read() joins its parts): the
  // import and the call can stand in two parts of it.
  for (const entry of new Set(pageSourceFiles().map(formerPageName))) {
    const source = read(`../public/pages/${entry}`);
    for (const url of transferCalls(source)) {
      if (isConfirmedTransfer(url)) continue;
      checked += 1;
      assert.match(source, /from '\/utils\/kitchen-transfer\.(?:js|ts)'/,
        `${entry} überträgt nach ${url} und muss dafür den geteilten Baustein importieren`);
      assert.match(source, /resolveShoppingTarget\(/,
        `${entry} muss sein Transfer-Ziel über resolveShoppingTarget() bestimmen, nicht selbst prüfen`);
    }
  }
  assert.ok(checked >= 3, `mindestens die drei erzeugenden Pfade müssen erfasst sein, gefunden: ${checked}`);

  // Keine Seite hält eine EIGENE Antwort auf diesen Zustand. Die beiden
  // verbliebenen Vorkommen sind ein anderer Zustand: dort hat der Nutzer gar
  // keine Liste UND steht auf der Fläche, auf der er eine anlegt - beide tragen
  // ihren eigenen Anlege-CTA und sind keine Vorbedingung eines Transfers.
  const ownEmptyStates = new Set(['shopping.noLists', 'dashboard.noShoppingLists']);
  for (const entry of pageSourceFiles()) {
    for (const [, key] of read(`../public/pages/${entry}`)
      .matchAll(/t\('([a-zA-Z]+\.(?:noShoppingLists|noLists))'/g)) {
      assert.ok(
        key.startsWith('kitchen.') || ownEmptyStates.has(key),
        `${entry} beantwortet „keine Einkaufsliste" mit ${key} statt über den geteilten Baustein`,
      );
    }
  }

  // Der Key gehört der Gruppe, nicht einem der drei Aufrufer.
  assertKeysExistInEveryLocale(['kitchen.noShoppingLists', 'kitchen.createShoppingList']);
  assert.equal(de.meals.noShoppingLists, undefined,
    'der Text darf nicht in meals.* liegen - die Rezepte liehen ihn sich von dort');
  assert.equal(de.pantry.noLists, undefined, 'auch der Vorrat besitzt den Zustand nicht mehr allein');
  assert.doesNotMatch(de.kitchen.noShoppingLists, /Tab/,
    'den Zielort nennt der Knopf; ein zweites Mal im Satz wäre der Tab-Name doppelt');
});

/**
 * Zurücknehmen konnte man nur im Vorrat.
 *
 * Gemessen (Audit 2026-07-30, P1-B): drei Wege erzeugen mit EINEM Tippen Artikel
 * in einer Liste, die der Nutzer gerade nicht ansieht - und nur `pantry.js` bot
 * eine Rücknahme an. Das Rezept überträgt dabei am meisten auf einmal, eine
 * ganze Zutatenliste. Dazu zwei Abweichungen auf demselben Pfad: die Standzeit
 * des Toasts (Vorrat 5000, sonst Default) und das Sperren des Knopfes während
 * des Transfers (Rezepte ja, Vorrat nein).
 *
 * Auch dieser Guard sucht den Bestand ab: jeder Transfer-Aufruf im Seitenbestand
 * und jeder Transfer-Handler im Routenbestand muss die Regel erfüllen. Ausnahmen
 * stehen mit Begründung in CONFIRMED_TRANSFERS.
 */
test('jeder Ein-Tipp-Transfer in eine fremde Liste ist rücknehmbar', () => {
  const helper = read('../public/utils/kitchen-transfer.ts');

  // Eine Standzeit für alle, und sie ist länger als der Default: diese Toasts
  // tragen eine Aktion, der Nutzer muss lesen UND entscheiden können.
  assert.match(helper, /export const TRANSFER_TOAST_MS = 5000/);
  assert.match(helper, /showToast\(message, 'success', TRANSFER_TOAST_MS, undo\)/,
    'der Erfolgs-Toast muss die Rücknahme tragen');
  assert.match(helper, /\(ids\.length \|\| updatedItems\.length\)\s*\?/,
    'ohne IDs darf kein Undo-Knopf erscheinen, der nichts zurücknehmen kann');
  assert.match(helper, /api\.post\('\/shopping\/items\/undo-transfer', \{\s*ids,\s*\.\.\.\(ingredient_ids\.length \? \{ ingredient_ids \} : \{\}\),\s*\.\.\.\(updatedItems\.length \? \{ updated_items: updatedItems \} : \{\}\),\s*\}\)/,
    'die Rücknahme läuft über EINEN Aufruf - N einzelne DELETEs können zur Hälfte scheitern - und nimmt die markierten Zutaten mit (R23, D2)');
  assert.match(helper, /refreshKitchenBadges\(\)/,
    'die Zahl des Einkaufs-Tabs ändert sich in beide Richtungen, beide Male hier');

  // Serverbestand: was einen Transfer entgegennimmt, liefert die erzeugten IDs.
  // Ohne sie gibt es nichts zurückzunehmen - die Anzahl kennt erst der Server,
  // weil er Duplikate überspringt.
  const routesDir = new URL('../server/routes/', import.meta.url);
  let routesChecked = 0;
  // recursive: since S7 a large module is a folder of route files.
  for (const entry of readdirSync(routesDir, { recursive: true, encoding: 'utf8' })) {
    // .ts too: a route file written in TypeScript (phase 2 onward) is a route file.
    if (!/\.(js|ts)$/.test(entry)) continue;
    for (const route of transferRoutes(read(`../server/routes/${entry}`))) {
      // Der Weg in den VORRAT nimmt ueber seine eigene Route zurueck (R23, D3);
      // dafuer steht unten eine eigene Zusicherung.
      if (route.path.endsWith('import-shopping')) continue;
      routesChecked += 1;
      assert.match(route.body, /added_ids/,
        `POST ${route.path} (${entry}) muss die erzeugten IDs zurückgeben`);
      // Seit R23 (D2) sammelt die EINE Uebergabe-Funktion die IDs beim Einfuegen.
      assert.match(route.body, /handOverToShoppingList\(/,
        `POST ${route.path} (${entry}) muss über die geteilte Übergabe schreiben, die die IDs einsammelt`);
      assert.match(route.body, /added_ids: \[\]/,
        `POST ${route.path} (${entry}) muss auch im Leerfall added_ids liefern, damit der Client nicht raten muss`);
    }
  }
  assert.ok(routesChecked >= 4, `mindestens vier Transfer-Routen erwartet, gefunden: ${routesChecked}`);
  assert.match(read('../server/services/kitchen-handover.js'), /addedIds\.push\(Number\(info\.lastInsertRowid\)\)/,
    'die Übergabe muss die IDs beim Einfügen einsammeln');

  // Einkauf -> Vorrat (R23, D3): die Uebernahme war der einzige Kuechenweg, der
  // ohne Ruecknahme schrieb und dabei die Liste leerte.
  const pantryRoute = read('../server/routes/pantry.js');
  assert.match(pantryRoute, /router\.post\('\/import-shopping\/undo'/, 'die Übernahme in den Vorrat braucht ihre Rücknahme');
  assert.match(pantryRoute, /changes\.push\(\{ pantry_item_id: match\.id, kind: 'merged'/,
    'die Übernahme muss je Zeile melden, was sie wo dazugelegt hat');

  // Die Rücknahme nimmt den GANZEN Übertrag zurück, nicht nur seine Artikel: der
  // Mahlzeit-Pfad setzt beim Übertragen `on_shopping_list`. Wer nur die
  // Einkaufsartikel löscht, lässt die Zutaten für immer als „schon übertragen"
  // zurück - weder auf der Liste noch erneut übertragbar.
  const shoppingRoute = read('../server/routes/shopping/items.ts');
  // Nur die Undo-Route selbst: bis zum naechsten `router.` danach, sonst treffen
  // die Pruefungen unten auch spaetere Routen der Datei.
  const undoStart = shoppingRoute.indexOf("router.post('/items/undo-transfer'");
  const undoEnd = shoppingRoute.indexOf('router.', undoStart + 1);
  const undoBlock = shoppingRoute.slice(undoStart, undoEnd === -1 ? undefined : undoEnd);
  assert.match(undoBlock, /UPDATE meal_ingredients SET on_shopping_list = 0/,
    'das Undo muss das Zutaten-Flag mit zurücknehmen');
  assert.match(undoBlock, /withTx\(db\.get\(\),/,
    'die Rücknahme ist eine Handlung und gehört in eine Transaktion');

  // Seitenbestand: jeder Transfer meldet über den geteilten Baustein - damit
  // erbt er Standzeit, Tab-Zahl und Rücknahme, statt sie je Modul zu setzen.
  for (const entry of pageSourceFiles()) {
    const source = read(`../public/pages/${entry}`);
    for (const url of transferCalls(source)) {
      if (url.endsWith('import-shopping')) continue;
      assert.match(source, /announceTransfer\(\{/,
        `${entry} überträgt nach ${url} und muss den Erfolg über announceTransfer() melden`);
      assert.match(source, /added_ids/,
        `${entry} muss die added_ids der Antwort weiterreichen, sonst gibt es nichts zurückzunehmen`);
      assert.doesNotMatch(source, /showToast\([^)]*'success',\s*\d+/,
        `${entry} darf keine eigene Toast-Standzeit für einen Transfer setzen`);
    }
  }

  // Knopf-Sperre während des Transfers in allen drei Aufrufern: ohne sie erzeugt
  // jedes weitere Tippen einen eigenen Toast mit eigenem Undo, von denen nur der
  // letzte etwas zurücknimmt.
  // Die Rezepte misst test-recipes-page.js an einer laufenden Uebernahme.
  for (const page of ['pantry.js', 'meals.js']) {
    assert.match(read(`../public/pages/${page}`), /if \(btn\) btn\.disabled = true;/,
      `${page} muss den auslösenden Knopf während des Transfers sperren`);
  }

  assertKeysExistInEveryLocale(['kitchen.transferUndone']);
});

/**
 * Der Einkauf trug mobil 439 von 852px Chrome, bevor ein Artikel sichtbar war.
 *
 * Ausgangslage (Critique 2026-07-30, P1), selbst nachgemessen: erste Datenzeile bei
 * y=439 von 852 (52%) bei 393px, y=495 von 720 (69%) bei 320px. Darüber sieben
 * gestapelte Bänder, 17 Tabstops bis zum ersten Artikel (gegen 3 in den Rezepten).
 * Der Kopf allein war 173px hoch (229px bei 320px), weil fünf Bedienelemente nicht
 * in 361px passen - drei davon unbeschriftete Icons, darunter „Liste löschen" für
 * die Liste des ganzen Haushalts.
 *
 * Drei Züge, jeder mit eigener Begründung:
 *   1. Die drei dauerhaften Aktionen wandern MIT LABEL in ein Überlaufmenü.
 *   2. Die zwei Abschluss-Aktionen wandern in die geteilte .list-bulkbar -
 *      dieselbe Leiste, in der der Vorrat seine Sammelaktion trägt.
 *   3. Das Quick-Add klappt auf Touch ein; der FAB öffnet es und tut damit
 *      dasselbe wie in den drei Geschwistertabs.
 *
 * Gemessen danach: Kopf 65px auf beiden Breiten, erste Zeile y=308 (36% / 43%),
 * 11 Tabstops.
 */
test('der Einkaufs-Kopf trägt mobil keine unbeschrifteten Aktionen', () => {
  const page = pageSource('shopping');
  const css = read('../public/styles/shopping.css');
  const menu = read('../public/utils/popover-menu.ts');
  const layout = read('../public/styles/layout.css');

  // Das Menü ist der geteilte Baustein, keine vierte private Kopie.
  for (const name of ['pageToolsMenuHtml', 'installPopoverMenus']) {
    assert.match(page, new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from '/utils/popover-menu\\.(?:js|ts)'`),
      'shopping.js muss das geteilte Werkzeugmenü nutzen (Kopfregel mobil: pageToolsMenuHtml)');
  }
  assert.match(layout, /^\.popover-menu \{/m, '.popover-menu muss in layout.css stehen, nicht im Modul-CSS');
  assert.match(layout, /\.popover-menu:popover-open\s*\{\s*display:\s*flex/,
    'das Panel braucht display erst bei :popover-open, sonst schlägt es das UA-display:none');

  // JEDER Eintrag trägt ein Label. Das ist der ganze Zweck: die drei Kopf-Aktionen
  // waren mobil nackte Glyphen.
  assert.match(menu, /<span>\$\{esc\(item\.label\)\}<\/span>/,
    'jeder Menü-Eintrag muss ein sichtbares Textlabel tragen');
  const menuStart = page.indexOf("id: 'list-actions-menu'");
  assert.ok(menuStart > 0, 'das Überlaufmenü der Einkaufsliste ist nicht auffindbar - der Guard misst dann nichts');
  // Die Eintraege baut seit R16 `listToolsItems()` (vier Gruppen); das Menue
  // muss sie auch wirklich von dort beziehen, sonst misst der Guard eine
  // Funktion, die niemand ruft.
  assert.match(page.slice(menuStart, page.indexOf('})}', menuStart)), /items:\s*listToolsItems\(\)/,
    'das Überlaufmenü bezieht seine Einträge aus listToolsItems()');
  const builderStart = page.indexOf('function listToolsItems()');
  assert.ok(builderStart > 0, 'listToolsItems() ist nicht auffindbar - der Guard misst dann nichts');
  const items = page.slice(builderStart, page.indexOf('\n}\n', builderStart));
  // Umbenennen kam 2026-08-11 dazu: es hing bis dahin als einzige Affordanz am
  // Listen-Titel im Kopf, und der Kopf ist entfallen (Titelwiederholung).
  // "In den Vorrat" und "Abgehakt löschen" kamen mit R16 dazu: sie lebten nur
  // in der Fuenf-Sekunden-Pille.
  for (const key of ['shopping.renameListLabel', 'shopping.importMeals', 'shopping.manageCategories', 'shopping.deleteListLabel', 'shopping.toPantry']) {
    assert.ok(items.includes(`t('${key}')`), `das Überlaufmenü muss ${key} als Label führen`);
  }
  assert.match(items, /danger:\s*true/, '„Liste löschen" muss im Menü als destruktiv gekennzeichnet sein');
  assert.match(items, /t\('shopping\.clearChecked',/, 'das Überlaufmenü muss „Abgehakt löschen" führen');

  // Der Trigger muss die Liste NENNEN. Er stand früher neben einer Überschrift,
  // die den Bezug herstellte; in der Chip-Leiste steht er allein, und ein bloßes
  // „Weitere Aktionen" ließe offen, worauf sich „Löschen" bezieht - das löscht
  // die Liste des ganzen Haushalts.
  assert.match(page, /label:\s*t\('shopping\.listActionsLabel',\s*\{\s*name:/,
    'der Menü-Trigger muss die gewählte Liste im zugänglichen Namen nennen');

  // EINE Fassung, nicht zwei. Hier standen zwei Assertions über
  // `.list-header__more` und `.list-header__inline-actions`: die drei Aktionen
  // lagen doppelt im DOM (Buttonleiste ab 768px, Menü darunter) und CSS blendete
  // je eine aus. Seit dem Wegfall des Kopfes gibt es nur noch das Menü, auf
  // allen Breiten - das Risiko doppelter Tabstops entsteht gar nicht erst.
  // Geprüft wird deshalb, dass die Doppelfassung nicht zurückkommt.
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(cssNoComments, /\.list-header__(more|inline-actions)\s*\{/,
    'die responsive Doppelfassung der Listen-Aktionen ist entfallen - eine Darstellung auf allen Breiten');
  assert.doesNotMatch(page, /list-header__(more|inline-actions)/,
    'die responsive Doppelfassung der Listen-Aktionen ist entfallen - eine Darstellung auf allen Breiten');

  // Seit der Kopfregel mobil (2026-09-26) steht das Menü im __actions-Slot
  // des Kopfs (#shopping-tools) statt klebend am Ende der Chip-Leiste - dort
  // scrollt nichts mehr darunter durch, die opake Zone entfällt. Geprüft wird,
  // dass der Träger im Slot steht und die Kapsel-Leiste ihn nicht mehr trägt
  // (Verhalten: test-shopping-readonly-ui.js).
  assert.match(page, /<div class="page-toolbar__actions">\s*<div class="shopping-tools" id="shopping-tools"><\/div>/,
    'das Listenmenü steht im Aktions-Slot des Kopfs');
  assert.doesNotMatch(cssNoComments, /\.list-tabs-bar__actions\s*\{/,
    'keine zweite, klebende Aktionszone in der Kapsel-Leiste');

  // Das Icon-only-Import-Label darf nicht zurückkommen: es war der Grund, warum
  // drei unbeschriftete Glyphen nebeneinander standen.
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /\.list-header__import-btn span\s*\{\s*display:\s*none/,
    '„Aus dem Essensplan" darf mobil nicht auf ein nacktes Icon reduziert werden - es steht mit Label im Menü');

  // Quick-Add als Disclosure, und der FAB meldet den Zustand.
  assert.match(css, /@media \(hover: none\)[\s\S]{0,600}\.quick-add\s*\{\s*display:\s*none/,
    'das Quick-Add muss auf Touch eingeklappt sein');
  assert.match(css, /\.shopping-page--adding \.quick-add\s*\{\s*display:\s*block/,
    'der FAB muss es aufklappen können');
  assert.match(page, /fab\.setAttribute\('aria-expanded', String\(open\)\)/,
    'der FAB muss seinen Aufklapp-Zustand melden');
  assert.match(page, /fab\.removeAttribute\('aria-expanded'\)/,
    'auf Zeigergeräten klappt der FAB nichts auf und darf keinen Zustand behaupten');
  assert.match(page, /e\.key !== 'Escape'/, 'Esc muss das Quick-Add wieder schließen');

  // `common.moreActions` stand hier, solange der Einkauf ihn nutzte; sein
  // Trigger führt jetzt shopping.listActionsLabel (er muss die Liste nennen).
  // Den geteilten Key prüft weiterhin, wer ihn benutzt - aktuell recipes.js.
  assertKeysExistInEveryLocale([
    'shopping.listActionsLabel', 'shopping.checkedHint', 'shopping.checkedHint_one',
    // Der Vorrat trägt seit Etappe 5 dieselbe Rolle in der Pille: was „Alles"
    // umfasst. Sein früherer Satz („Diese Artikel sind aufgebraucht oder unter
    // dem Mindestbestand.") sagte, was der aktive Filterchip daneben schon
    // sagt, und ließ auf einer einzeiligen Fläche nur eine Ellipse übrig.
    'pantry.bulkPillLabel', 'pantry.bulkPillLabel_one',
  ]);
});

/**
 * Eine Sammelaktions-Leiste, zwei Tabs - und sie kostet die Liste nichts mehr.
 *
 * Der Vorrat hatte `.pantry-bulkbar`, der Einkauf zwei Buttons im Kopf; seit der
 * Küchen-Zusammenführung war es EIN Baustein über dem Scroller. Sein eigener
 * Preis stand nie in der Rechnung: gemessen 358x103px bei y=113 auf /shopping,
 * also 103 von 552px Listenfläche, ausgelöst von einem einzigen abgehakten
 * Artikel. Seit Etappe 5 ist die Leiste eine Pille in der unteren Shell-Zone.
 *
 * DREI ZUSAGEN, und jede hat ihren eigenen Anlass:
 *   1. EINE Schreibweise - der Baustein wohnt in der Shell, kein Modul baut ihn nach.
 *   2. EINZEILIG - ohne das war sie der Block von vorher in dunkel.
 *   3. Sie verdeckt am Scroll-Ende nichts - derselbe Defekt, den Sonde 18 für
 *      den FAB misst, und der FAB löst ihn seit #634 über einen Nachlauf.
 */
/**
 * Die Pille tritt vor jedem Dialog ab (Critique R23, G3/K2). Der Shell-Stapel
 * liegt ueber Dialogen, damit Meldungen sichtbar bleiben - die Pille ist aber
 * eine Bedienung fuer die Liste darunter: ueber „In den Vorrat" stand sie als
 * zweite Fusszeile mit einem Löschen, das ins Leere griff. Generisch im CSS,
 * damit kein Aufrufer sie einzeln abraeumen muss.
 */
test('die Sammel-Pille steht nie über einem Dialog oder Blatt', () => {
  const css = read('../public/styles/layout.css');
  for (const surface of ['\\.modal-overlay', '\\.more-sheet\\[aria-hidden="false"\\]', '\\.search-overlay--visible']) {
    assert.match(css, new RegExp(`html:has\\(${surface}\\) \\.bulk-pill-layer[^{]*\\{[^}]*display:\\s*none`),
      `die Pille muss unter ${surface.replace(/\\\\/g, '')} abtreten`);
  }
});

test('die Sammelaktions-Pille wohnt in der Shell und kostet die Liste keine Zeile', () => {
  const layout    = read('../public/styles/layout.css');
  const listRow   = read('../public/styles/list-row.css');
  const tokens    = read('../public/styles/tokens.css');
  const router    = routerSource();

  // --- 1. EINE Schreibweise -------------------------------------------------
  const bulkbarRules = [...eachRule(layout)].filter((r) => /^\.list-bulkbar\b/.test(r.selector.trim()));
  assert.ok(bulkbarRules.length,
    '.list-bulkbar gehört in die Shell-Schicht (layout.css), wo auch der Toast steht');

  // Über eachRule, nicht über die Datei: die Begründung des Umzugs nennt den
  // alten Wohnort beim Namen, und ein `doesNotMatch` über den Quelltext läse
  // den Kommentar als Regel (diese Falle hat in Etappe 4 einen Guard rot
  // gemacht, der recht hatte).
  for (const [file, css] of [
    ['list-row.css', listRow],
    ['pantry.css',   read('../public/styles/pantry.css')],
    ['shopping.css', read('../public/styles/shopping.css')],
  ]) {
    for (const rule of eachRule(css)) {
      assert.doesNotMatch(rule.selector, /\.list-bulkbar|\.pantry-bulkbar/,
        `${file} darf die Sammelaktions-Leiste nicht nachbauen - sie steht in layout.css`);
    }
  }

  for (const page of ['shopping', 'pantry']) {
    const src = read(`../public/pages/${page}.js`);
    assert.match(src, /from '\/utils\/bulk-pill\.(?:js|ts)'/,
      `${page}.js muss die geteilte Shell-Oberfläche verwenden, nicht selbst rendern`);
    assert.match(src, /setBulkPill\(/, `${page}.js muss die Pille über setBulkPill setzen`);
    assert.match(src, /clearBulkPill\(/,
      `${page}.js muss die Pille wegnehmen, sobald es keine Teilmenge mehr gibt`);
    // Der Schnitt kommt aus `source-text.js` und liest Kommentare dort wie der
    // Browser: die Kette `.replace().replace()` liess bei verschachtelten
    // Klammern ein `<!--` stehen (CodeQL js/incomplete-multi-character-
    // sanitization, high), der spaetere Fixpunkt einen offenen Kommentar.
    // `test-budget-ui.js` hatte die Schleife samt Begruendung schon, diese
    // Datei die Kette ohne sie - dieselbe Kopie, andere Blindstelle.
    assert.doesNotMatch(withoutHtmlComments(withoutBlockComments(src)),
      /class="[^"]*\blist-bulkbar\b/,
      `${page}.js darf die Leiste nicht wieder in den Seitenfluss schreiben`);
  }

  // --- 1b. WO DAS SUBJEKT WEGFÄLLT, TRÄGT DIE AKTION DIE ZAHL --------------
  //
  // Anlass (Etappe 6, 2026-08-13, am Gerät gesehen): unter 21rem Pillenbreite
  // fällt `.list-bulkbar__subject` weg, und übrig blieben zwei Kapseln ohne
  // genanntes Objekt - über einer Liste mit 23 Artikeln, bei „Löschen" ohne
  // Rückfrage. Für einen Screenreader stimmte die alte Begründung („die Zahl
  // steht im aria-label"), für das Auge nicht.
  //
  // DIE ZUSICHERUNG IST EINE PAARUNG, KEIN KLASSENNAME: dieselbe Container-
  // Bedingung, die das Subjekt wegnimmt, muss die Marke einsetzen. Zwei
  // getrennte Grenzen wären genau die zweite Zahl daneben, die die Pille sich
  // schon einmal verboten hat.
  // Nicht über `bulkbarRules`: dessen `\b` nach `.list-bulkbar` trifft den
  // Unterstrich nicht, die BEM-Kinder fallen dort heraus.
  const subjektWeg = [...eachRule(layout)].filter((r) => /\.list-bulkbar__subject\b/.test(r.selector)
    && /display:\s*none/.test(r.body) && r.at.some((a) => /bulk-pill/.test(a)));
  assert.equal(subjektWeg.length, 1,
    'erwartet genau eine Container-Regel, die das Subjekt der Pille wegnimmt');
  const markeDa = [...eachRule(layout)].find((r) => /__action-count\b/.test(r.selector)
    && /display:\s*(inline|flex|inline-flex|inline-block)/.test(r.body));
  assert.ok(markeDa, 'ohne Subjekt muss die Zahl an der Aktion sichtbar werden');
  assert.deepEqual(markeDa.at, subjektWeg[0].at,
    'die Marke tritt unter GENAU der Bedingung ein, unter der das Subjekt geht - '
    + 'sonst stünde die Zahl irgendwo zweimal oder nirgends');

  // Und sie steht nur dort. Ausserhalb der Bedingung wäre sie das Echo der
  // Zahl, die das Subjekt zwei Zentimeter weiter links schon trägt.
  const markeBasis = [...eachRule(layout)].find((r) => r.selector.trim() === '.list-bulkbar__action-count' && !r.at.length);
  assert.ok(markeBasis && /display:\s*none/.test(markeBasis.body),
    'die Marke ist standardmässig weg - neben dem Subjekt wäre sie dessen Echo');

  // Die Seite muss sie an der Aktion setzen, bei der ein fehlendes Objekt teuer
  // ist. Geprüft an der Sache, nicht am Wort: die Kapsel mit dem `aria-label`
  // der Sammellöschung trägt sie.
  const shoppingSrc = pageSource('shopping');
  const loeschAktion = shoppingSrc.match(/actions\.push\(\{[\s\S]*?clearChecked[\s\S]*?\n {2}\}\);/);
  assert.ok(loeschAktion, 'die Löschen-Aktion der Einkaufs-Pille nicht gefunden');
  // AUF EINER EIGENEN ZEILE, und das ist keine Formfrage. Eine erste Fassung
  // suchte `count:\s*checkedCount` irgendwo im Block - und fand es in der
  // t()-Interpolation des aria-labels (`{ count: checkedCount }`), die
  // ohnehin dasteht. Der Guard blieb bei entfernter Eigenschaft grün.
  assert.match(loeschAktion[0], /^\s*count:\s*checkedCount,\s*$/m,
    'die Löschen-Kapsel muss ihre Zahl als eigene Eigenschaft mitgeben - ohne Subjekt '
    + 'liest sich ein blosses „Löschen" über einer vollen Liste wie „die Liste löschen"');

  // --- 2. EINZEILIG per Konstruktion ---------------------------------------
  const pillBase = bulkbarRules.find((r) => r.selector.trim() === '.list-bulkbar' && !r.at.length);
  assert.ok(pillBase, '.list-bulkbar braucht eine Basisregel ohne At-Block');
  assert.doesNotMatch(pillBase.body, /flex-wrap:\s*wrap/,
    'ein Umbruch macht aus der Pille wieder den 103px-Block, den sie ersetzt');
  assert.match(pillBase.body, /min-height:\s*var\(--bulk-pill-height\)/,
    'die Pille muss die Höhe halten, mit der --bulk-pill-safe-zone rechnet');
  assert.match(tokens, /--bulk-pill-safe-zone:\s*calc\([^;]*--bulk-pill-height[^;]*\)/,
    'der Nachlauf leitet sich aus der Pillenhöhe ab und darf nicht davon wegdriften');

  // --- 3. Nachlauf am Scroll-Ende ------------------------------------------
  // HIER STAND EINE FORDERUNG NACH ZWEI REGELN an `.app-content` - eine mit
  // FAB, eine ohne, beide mit der Pillenzone als Summand. Sie stammte aus der
  // Zeit, als der Nachlauf dort stand, und ueberlebte den Umzug an
  // `.has-bulk-safe-zone` (2026-08-13) unveraendert: der Guard verlangte
  // seitdem genau die Regel, die der Umzug ersetzt hatte, und zementierte
  // damit den doppelten Abzug (Messung an der Regel in layout.css).
  //
  // Geprueft wird jetzt die Sache statt der alten Bauart: die Zone haengt an
  // der Rolle, und die Rolle haengt an einer Bedingung - ohne Pille kein
  // Nachlauf, sonst reservierte jede der drei Listen ihn dauerhaft.
  const pillenSummand = [...eachRule(layout)].filter((r) =>
    /--bulk-pill-tail:\s*var\(--bulk-pill-safe-zone\)/.test(r.body));
  assert.strictEqual(pillenSummand.length, 1,
    'die Pillenzone wird an GENAU EINER Stelle zum Summanden --bulk-pill-tail');
  assert.match(pillenSummand[0].selector, /:has\([^)]*\.list-bulkbar[^)]*\)/,
    'und nur, solange eine Pille da ist - sonst reserviert jeder Scrollport den '
    + 'Streifen auch dann, wenn nichts ausgewaehlt ist');
  assert.match(layout, /--shell-tail:\s*calc\([^;]*--bulk-pill-tail[^;]*\)/,
    'und der Summand muss in der Summe --shell-tail auftauchen, sonst zaehlt ihn niemand');

  // --- Der Stapel: Reihenfolge IST die Zusage ------------------------------
  // Die Spalte ist unten verankert, also steht oben, wer zuerst im DOM steht.
  // Stünde die Pille hinten, wanderte der TOAST - und der ist der mit der
  // Fünf-Sekunden-Frist. Gegengeprüft: mit `order: 9` auf der Pillen-Schicht
  // sprang der Toast von y=698 auf y=642.
  const stackAppend = router.match(/bottomStack\.append\(([^)]*)\)/);
  assert.ok(stackAppend, 'die Shell muss einen .shell-bottom-stack füllen');
  const order = stackAppend[1].split(',').map((s) => s.trim());
  assert.equal(order[0], 'bulkPillLayerEl',
    'die Pille steht ZUERST im Stapel, damit sie dem Toast ausweicht und nicht umgekehrt');
  assert.ok(order.length === 3 && order.every((n) => /toastContainer|bulkPillLayer/.test(n)),
    'in den Stapel gehören genau die Pillen-Schicht und die beiden Toast-Container');

  // Eine leere Zelle zieht trotzdem ihre `gap`-Lücke. Gegengeprüft: ohne diese
  // Regel stand ein einzelner Toast 8px zu hoch.
  const emptyRule = [...eachRule(layout)].find((r) => /\.shell-bottom-stack\s*>\s*:empty/.test(r.selector));
  assert.ok(emptyRule && /display:\s*none/.test(emptyRule.body),
    'leere Zellen des Stapels müssen aus dem Fluss - sonst verschiebt ihre Lücke den Toast');
});

/**
 * JEDE Pille, deren Subjekt wegfallen kann, gibt die Zahl an eine Kapsel weiter.
 *
 * Der Guard darüber prüfte den Einkauf beim Namen (`clearChecked`) - und das war
 * richtig für die Kapsel, die ohne Objekt gefährlich ist. Als der Vorrat
 * dieselbe Lücke bekam, deckte er sie nicht: seine Kapsel heisst „Alles auf die
 * Einkaufsliste", ein Quantor ohne Bezugswort, und keine Zeichenkette des alten
 * Guards kam darin vor. Zwei benannte Stellen wären eine Allowlist gewesen, und
 * die dritte Pille käme wieder ungedeckt.
 *
 * DIE REGEL HÄNGT AN DER PILLE, NICHT AN DER SEITE: wer `setBulkPill` aufruft,
 * baut eine Fläche, deren Subjekt unter 21rem verschwindet (layout.css) - also
 * muss in dieser Datei mindestens eine Aktion ihre Zahl mitgeben. Gefunden wird
 * das Aktions-Literal über sein `onClick`, per Klammerzählung statt per Regex:
 * `[^{}]*` scheitert an der `t()`-Interpolation im aria-label, die selbst
 * geschweifte Klammern trägt.
 */
test('jede Sammelaktions-Pille gibt ihre Zahl an eine Kapsel weiter', () => {
  /** Die Aktions-Literale einer Quelle: von jedem `onClick:` zur umschliessenden Klammer. */
  const actionLiterals = (src) => {
    const out = [];
    for (const m of src.matchAll(/\bonClick:/g)) {
      let depth = 0;
      let start = -1;
      for (let i = m.index; i >= 0; i--) {
        if (src[i] === '}') depth += 1;
        else if (src[i] === '{') {
          if (depth === 0) { start = i; break; }
          depth -= 1;
        }
      }
      if (start === -1) continue;
      let end = -1;
      depth = 0;
      for (let i = start; i < src.length; i++) {
        if (src[i] === '{') depth += 1;
        else if (src[i] === '}') { depth -= 1; if (depth === 0) { end = i; break; } }
      }
      if (end !== -1) out.push(src.slice(start, end + 1));
    }
    return out;
  };

  const pages = pageSourceFiles()
    .map((f) => [f, read(`../public/pages/${f}`)])
    .filter(([, src]) => /from '\/utils\/bulk-pill\.(?:js|ts)'/.test(src) && /setBulkPill\(/.test(src));

  assert.ok(pages.length >= 2,
    'erwartet mindestens Einkauf und Vorrat als Pillen-Aufrufer - findet der Scan keine, prüft er nichts');

  for (const [name, src] of pages) {
    const literals = actionLiterals(src);
    assert.ok(literals.length, `${name}: keine Aktion mit onClick gefunden`);
    // AUF EIGENER ZEILE, siehe den Guard darüber: `count:` steht auch in jeder
    // t()-Interpolation mit Pluralform, und die steht in diesen Dateien ohnehin.
    const mitZahl = literals.filter((lit) => /^\s*count:\s*[^,\s][^\n]*,\s*$/m.test(lit));
    assert.ok(mitZahl.length >= 1,
      `${name}: mindestens eine Kapsel muss ihre Zahl als eigene Eigenschaft mitgeben - `
      + 'unter 21rem fällt das Subjekt der Pille weg, und was dann ohne Objekt dasteht, '
      + 'ist entweder gefährlich („Löschen") oder mehrdeutig („Alles")');
  }
});

/**
 * Die Marke ist für das Auge, nicht für das Ohr.
 *
 * Sie steht NUR dort, wo das Subjekt weggefallen ist - und für einen
 * Screenreader ist es nie weg: `aria-labelledby` zieht den per `display: none`
 * versteckten Knoten weiterhin in den Namen der Gruppe. Ohne `aria-hidden`
 * ginge die Zahl zusätzlich in den Namen jeder Kapsel ein, die keinen eigenen
 * `aria-label` trägt. Der Vorrat ist genau dieser Fall: „Alles auf die
 * Einkaufsliste 10" neben einer Gruppe, die schon „10 Artikel fast leer" heisst.
 */
test('die Zählmarke der Pille geht nicht in den Namen der Kapsel ein', () => {
  const pill = read('../public/utils/bulk-pill.ts');

  // ÜBER DIE KLASSE, NICHT ÜBER DIE EINRÜCKUNG. Die erste Fassung suchte
  // `if (action.count != null) {` samt seiner vier Spalten Einzug und starb an
  // dem Tag, an dem der Zweig aus der Schleife in eine Kapsel-Fabrik zog - der
  // Zweig war unverändert da, der Guard fand ihn nicht mehr. Ein Guard, der
  // eine Position prüft statt einer Sache, meldet einen Umzug als Defekt.
  const at = pill.indexOf('list-bulkbar__action-count');
  assert.notEqual(at, -1, 'die Marke der Kapsel wird nirgends gesetzt');

  // Der umschliessende Block, per Klammerzählung rückwärts und vorwärts.
  let depth = 0;
  let start = -1;
  for (let i = at; i >= 0; i--) {
    if (pill[i] === '}') depth += 1;
    else if (pill[i] === '{') { if (depth === 0) { start = i; break; } depth -= 1; }
  }
  assert.notEqual(start, -1, 'kein umschliessender Block um die Marke gefunden');
  let end = -1;
  depth = 0;
  for (let i = start; i < pill.length; i++) {
    if (pill[i] === '{') depth += 1;
    else if (pill[i] === '}') { depth -= 1; if (depth === 0) { end = i; break; } }
  }
  const block = pill.slice(start, end + 1);

  assert.match(block, /setAttribute\('aria-hidden', 'true'\)/,
    'die Marke muss aus dem Namen der Kapsel heraus - die Zahl steht bereits im Namen der '
    + 'Gruppe (aria-labelledby überlebt display:none) und, wo es eine gibt, im aria-label');
});

/**
 * WER LÖSCHT, FRAGT - und die Frage kappt nicht.
 *
 * Anlass (Critique 2026-08-13, P0): die Löschen-Kapsel nahm die abgehakten
 * Artikel ohne Zwischenstufe, und sie sah dabei aus wie die harmlose Kapsel
 * daneben („In den Vorrat") und wie das „Verwerfen" des Toasts 8px darunter -
 * dieselbe Form, dieselbe Grösse, dieselbe Tinte. Die Rücknahme war als Grund
 * geführt, es dabei zu lassen; sie ist der Weg für einen Irrtum, den man
 * BEMERKT.
 *
 * DIE ZUSICHERUNG IST EINE PAARUNG, KEINE LISTE VON ZWEI SEITEN. Geprüft wird
 * jede Datei, die `setBulkPill` aufruft, und in ihr jedes Aktions-Literal:
 *   - was sich als gefährlich MARKIERT (`danger`), muss fragen (`confirm`);
 *   - was ein destruktives VERB trägt, muss beides tragen.
 * Die zweite Richtung ist die wichtigere: sie fängt die Aktion, die gefährlich
 * IST und sich nicht markiert. Sie hängt am i18n-Vokabular, nicht an
 * Dateinamen - eine dritte Pille mit einem `common.delete` ist damit gedeckt,
 * bevor es sie gibt.
 */
test('eine destruktive Sammelaktion fragt zurück, bevor sie ausführt', () => {
  /** Die Aktions-Literale einer Quelle: von jedem `onClick:` zur umschliessenden Klammer. */
  const actionLiterals = (src) => {
    const out = [];
    for (const m of src.matchAll(/\bonClick:/g)) {
      let depth = 0;
      let start = -1;
      for (let i = m.index; i >= 0; i--) {
        if (src[i] === '}') depth += 1;
        else if (src[i] === '{') { if (depth === 0) { start = i; break; } depth -= 1; }
      }
      if (start === -1) continue;
      let end = -1;
      depth = 0;
      for (let i = start; i < src.length; i++) {
        if (src[i] === '{') depth += 1;
        else if (src[i] === '}') { depth -= 1; if (depth === 0) { end = i; break; } }
      }
      if (end !== -1) out.push(src.slice(start, end + 1));
    }
    return out;
  };

  // Das Vokabular der Zerstörung, an den i18n-Keys statt an deutschen Wörtern:
  // die Oberfläche spricht 24 Sprachen, der Quelltext genau eine.
  const DESTRUKTIV = /\bt\(\s*['"][^'"]*\.(delete|remove|clear|destroy)[^'"]*['"]|\bt\(\s*['"]common\.delete['"]/i;

  const pages = pageSourceFiles()
    .map((f) => [f, read(`../public/pages/${f}`)])
    .filter(([, src]) => /from '\/utils\/bulk-pill\.(?:js|ts)'/.test(src) && /setBulkPill\(/.test(src));

  assert.ok(pages.length >= 2,
    'erwartet mindestens Einkauf und Vorrat als Pillen-Aufrufer - findet der Scan keine, prüft er nichts');

  // NUR die Aktionen DER PILLE, nicht jedes Objekt mit `onClick` in der Datei.
  // Der Scan las bisher alle Literale einer Pillen-Datei - bei Einkauf und
  // Vorrat war das zufaellig deckungsgleich, weil dort sonst keine stehen. Mit
  // den Kontakten kam die erste Datei dazu, die daneben eine Detail-Aktion
  // fuehrt (`variant: 'danger-ghost'`, `icon`, `id`), und die wurde als
  // Pillen-Kapsel ohne Rueckfrage gemeldet, obwohl sie in einem Blatt sitzt,
  // das seine eigene Bestaetigung mitbringt.
  //
  // Erkannt wird die Pillen-Kapsel an ihrer FORM: die Pille kennt genau
  // `label`, `ariaLabel`, `count`, `danger`, `confirm` und `onClick`
  // (utils/bulk-pill.ts). Ein Literal mit einem fremden Schluessel gehoert
  // einer anderen Grammatik und wird hier nicht beurteilt.
  const PILLEN_SCHLUESSEL = new Set(['label', 'ariaLabel', 'count', 'danger', 'confirm', 'onClick']);
  const istPillenKapsel = (lit) => {
    const keys = [...lit.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*:/gm)].map((m) => m[1]);
    return keys.length > 0 && keys.every((k) => PILLEN_SCHLUESSEL.has(k));
  };

  let destruktiveGefunden = 0;
  for (const [name, src] of pages) {
    for (const lit of actionLiterals(src).filter(istPillenKapsel)) {
      const markiert = /^\s*danger:\s*true,\s*$/m.test(lit);
      const fragt    = /^\s*confirm:\s*\{/m.test(lit);
      const verb     = DESTRUKTIV.test(lit);

      if (markiert) {
        assert.ok(fragt, `${name}: eine als gefährlich markierte Kapsel muss zurückfragen - `
          + 'die Tinte allein unterscheidet sie vom Nachbarn, nicht von einem Fehltipp');
      }
      if (verb) {
        destruktiveGefunden += 1;
        assert.ok(markiert && fragt,
          `${name}: eine Kapsel mit destruktivem Verb braucht BEIDES - die Tinte, damit sie `
          + 'sich von der harmlosen Kapsel daneben unterscheidet, und die Rückfrage, damit '
          + 'ein Fehltipp folgenlos bleibt');
      }
    }
  }
  // Eine Zusicherung über eine leere Menge ist keine. Findet der Scan gar keine
  // destruktive Aktion mehr, hat sich das Vokabular geändert - nicht die Regel.
  assert.ok(destruktiveGefunden >= 1,
    'keine destruktive Sammelaktion gefunden - entweder ist der Einkauf umgebaut oder das '
    + 'Muster DESTRUKTIV trifft die Keys nicht mehr');

  // UND DIE FRAGE MUSS EINEN DOPPELTIPP ÜBERLEBEN.
  //
  // Gemessen: die Bestätigungs-Kapsel liegt bei 390 und 414px auf EXAKT der
  // Stelle der auslösenden (dx=0, dy=0) - beide heissen „Löschen", sind gleich
  // breit und stehen am rechten Ende der Pille. Ohne Frist wäre die Rückfrage
  // für den hektischen Doppeltipp wirkungslos, also für genau den Fall, für den
  // sie gebaut ist. Der Ort liess sich nicht verlässlich verschieben (bei 360px
  // ergab die Zählmarke zufällig 76px Versatz, bei den anderen Breiten keinen).
  const pill = read('../public/utils/bulk-pill.ts');
  assert.match(pill, /confirmBtn\.disabled = true;\s*\n\s*setTimeout\(\(\) => \{ confirmBtn\.disabled = false; \}, CONFIRM_GRACE_MS\);/,
    'die Bestätigung muss nach dem Aufmachen der Frage kurz gesperrt sein - sie liegt auf '
    + 'der Kapsel, die sie ausgelöst hat');
  const grace = pill.match(/const CONFIRM_GRACE_MS = (\d+);/);
  assert.ok(grace, 'die Schutzfrist braucht einen benannten Wert, keine Zahl im Aufruf');
  const ms = Number(grace[1]);
  assert.ok(ms >= 250 && ms <= 500,
    `die Frist liegt zwischen einem Doppeltipp und einer gelesenen Antwort (250-500ms), ist aber ${ms}ms`);

  // Der Rückweg ist frei. Eine gesperrte Abbrechen-Kapsel wäre eine Falle mit
  // Wartezeit, kein Schutz.
  assert.doesNotMatch(pill, /cancel\.disabled = true/,
    'wer abbricht, darf das sofort - nur die Bestätigung wartet');
});

/**
 * DIE FRAGE BRICHT UM, SIE KAPPT NICHT - und zwar ohne eine Zahl über Sprachen.
 *
 * Der Ruhezustand der Pille kürzt sein Subjekt (es benennt nur, worauf die
 * Kapseln wirken, und dasselbe steht in der Liste darüber). Die Frage steht
 * nirgendwo sonst: „9 Artikel lösch…" verlangt eine Antwort, die sie nicht mehr
 * nennt.
 *
 * KEINE CONTAINER-SCHWELLE FÜR DIE FRAGE. Die 21rem des Subjekts sind an dessen
 * Bedarf gemessen. Gemessen bei 390px: Deutsch passt mit 115 von 149px, aber
 * Niederländisch verlangt „9 artikelen verwijderen?" neben „Annuleren" und
 * „Verwijderen" und reisst mit 153 von 149px. Eine Schwelle, die für eine
 * Sprache stimmt, ist eine Annahme über 23 andere - die drei Deklarationen
 * unten fragen stattdessen den echten Bedarf. Gemessen über 5 Locales x 4
 * Breiten x 2 Themen: 0 gekappte Fälle.
 *
 * Die drei sind EINE Zusicherung: ohne `flex-wrap` bleibt die Frage in der
 * Zeile und kappt, ohne `flex-shrink: 0` schrumpft sie, statt umzubrechen, und
 * ohne `overflow: visible` erbt sie die Ellipse des Ruhezustands und kappt
 * lautlos in einer Zeile, die Platz hätte.
 */
test('die Rückfrage der Pille bricht um, statt zu kappen', () => {
  const layout = read('../public/styles/layout.css');
  const rules  = [...eachRule(layout)];

  const wrap = rules.find((r) => r.selector.trim() === '.list-bulkbar--confirming' && !r.at.length);
  assert.ok(wrap && /flex-wrap:\s*wrap/.test(wrap.body),
    'der Bestätigungszustand muss umbrechen dürfen - sonst kappt die Frage bei der ersten '
    + 'Sprache, die länger ist als Deutsch');

  const frage = rules.find((r) => /\.list-bulkbar--confirming\s+\.list-bulkbar__subject/.test(r.selector)
    && !r.at.length);
  assert.ok(frage, 'die Frage braucht eine eigene Regel gegen die Kürzung des Ruhezustands');
  assert.match(frage.body, /flex:\s*1\s+0\s+auto/,
    'die Frage darf nicht schrumpfen - sie soll die Kapseln in die nächste Zeile schieben');
  assert.match(frage.body, /overflow:\s*visible/,
    'ohne das erbt die Frage die Ellipse des Subjekts und kappt in einer Zeile, die Platz hätte');

  // Die Wahl ist ein Paar. Ohne diesen Knoten entscheidet die Restbreite, WELCHE
  // Kapsel umbricht - gemessen stand die Frage mit „Annuleren" in Zeile eins und
  // „Verwijderen" allein darunter.
  const choices = rules.find((r) => r.selector.trim() === '.list-bulkbar__choices' && !r.at.length);
  assert.ok(choices, 'Abbrechen und Bestätigen brauchen einen gemeinsamen Träger');
  assert.match(choices.body, /flex-shrink:\s*0/,
    'das Paar wandert als Ganzes, es schrumpft nicht');
  // Seit R19 baut dieselbe Fabrik auch die Auswahl in der Detailspalte - die
  // Klasse steht dort als Zweig (`pane ? ... : 'list-bulkbar__choices'`).
  assert.match(read('../public/utils/bulk-pill.ts'), /class(?:Name)?\s*=\s*(?:pane \? '[\w-]+' : )?'list-bulkbar__choices'/,
    'die Fabrik muss das Paar auch bauen - eine CSS-Regel ohne Knoten ist keine Zusicherung');

  // UND KEINE SCHWELLE DANEBEN. Stünde der Bestätigungszustand zusätzlich in
  // einem @container-Block, wäre die Locale-Annahme wieder da, nur leiser.
  //
  // `:not()` ZUERST WEG, sonst prüft der Guard eine Zeichenkette statt einer
  // Sache: `.list-bulkbar:not(.list-bulkbar--confirming)` trägt den Namen und
  // meint das Gegenteil. Die Regel, die dort legitim steht (der Ruhezustand
  // zentriert bei 320px), machte den Guard beim ersten Lauf rot.
  const ohneNot = (sel) => sel.replace(/:not\([^)]*\)/g, '');
  for (const rule of rules) {
    if (!/\.list-bulkbar--confirming/.test(ohneNot(rule.selector))) continue;
    assert.equal(rule.at.filter((a) => /bulk-pill/.test(a)).length, 0,
      'der Bestätigungszustand darf an keiner Container-Schwelle hängen - sein Bedarf hängt '
      + 'an der Sprache, nicht an einer Zahl');
  }
});

/**
 * Ein Etikett sagt nicht dasselbe wie der Chip daneben.
 *
 * Anlass (Critique 2026-08-13): auf /tasks stand „• Dringend" direkt neben dem
 * gespiegelten CalDAV-Etikett „dringend" - zwei Formen, dasselbe Wort, in einer
 * Metazeile, die seit dem Zeilenschnitt einzeilig ist und jedes Element
 * bezahlt. Eine VTODO traegt ihre Dringlichkeit als PRIORITY und noch einmal
 * als CATEGORIES.
 *
 * Geprueft wird die PAARUNG, nicht der Wortlaut: die Etiketten-Funktion muss die
 * Prioritaet kennen und gegen deren Label filtern, und beide Aufrufstellen
 * muessen sie mitgeben. Eine davon zu vergessen ist der stille Fall - die
 * Zeile sieht dann genauso aus wie vorher.
 */
test('ein Etikett verschwindet, wenn es heisst wie die eigene Prioritaet', () => {
  const src = read('../public/pages/tasks.js');

  const fn = src.match(/function renderTagBadges\([^)]*\)(?::\s*\w+)?\s*\{[\s\S]*?\n\}/);
  assert.ok(fn, 'renderTagBadges nicht gefunden');
  assert.match(fn[0], /priority(?::[^=,)]*)?\s*=\s*null/,
    'die Etiketten-Funktion muss die Prioritaet kennen, sonst kann sie sie nicht vergleichen');
  // DER RUMPF, NICHT DIE SIGNATUR. Eine erste Fassung prueft nur, dass die
  // Bestandteile irgendwo im Rumpf vorkommen - und blieb gruen, als die
  // Filterzeile entfernt wurde: `PRIORITY_LABELS()[priority]` und die
  // Kleinschreibung standen weiter da, sie taten nur nichts mehr. Also wird der
  // Name der Label-Variablen gelesen und verlangt, dass GENAU DER in einem
  // Filter ueber die Etiketten vorkommt.
  const labelVar = fn[0].match(/const\s+(\w+)\s*=[^;]*PRIORITY_LABELS\(\)\[priority\]/);
  assert.ok(labelVar,
    'verglichen wird gegen das ANGEZEIGTE Label, nicht gegen den Schluessel - das Etikett kommt '
    + 'aus einer fremden Liste und ist in der Sprache geschrieben, in der es dort steht');
  const filterMitLabel = new RegExp(`tags\\s*=\\s*tags\\.filter\\([\\s\\S]{0,160}?\\b${labelVar[1]}\\b`);
  assert.match(fn[0], filterMitLabel,
    `das Label (\`${labelVar[1]}\`) muss die Etiketten wirklich filtern - eine Variable, die nur `
    + 'berechnet und nie benutzt wird, ist ein Guard ohne Gegenstand');
  assert.match(fn[0], /toLocaleLowerCase|toLowerCase/,
    'gross/klein darf den Vergleich nicht entscheiden - „Dringend" und „dringend" sind dasselbe Wort');

  // BEIDE Aufrufstellen, sonst greift der Fix nur in einer Ansicht.
  const aufrufe = [...src.matchAll(/renderTagBadges\(([^)]*)\)/g)]
    .map((m) => m[1]).filter((args) => !/\blimit\b[^,]*=/.test(args));
  assert.ok(aufrufe.length >= 2, `erwartet mindestens zwei Aufrufstellen, gefunden ${aufrufe.length}`);
  for (const args of aufrufe) {
    assert.match(args, /task\.priority/,
      `eine Aufrufstelle gibt die Prioritaet nicht mit (\`${args}\`) - dort steht das Etikett `
      + 'weiter neben seinem Zwilling');
  }
});

/**
 * EINE ZEILE DARF ABWEICHEN, ABER NICHT WIEDERHOLEN.
 *
 * Anlass (Critique 2026-08-13, P2): `.list-row` stand im gerenderten Dokument
 * auf /shopping 26x, /pantry 21x, /budget 23x, /birthdays 8x, /housekeeping 5x
 * und /recipes 6x - und auf /tasks, /calendar und /contacts null Mal. Die drei
 * bauten die Grammatik nach: `.agenda-event` und `.contact-item` mit sieben
 * bzw. fuenf zeichengleichen Deklarationen, `.contact-group__list` als
 * Wert-fuer-Wert-Kopie von `.row-carrier`. Gemessen sah man davon nichts - die
 * Zeilen standen richtig da. Was fehlte, war die Reichweite: die naechste
 * Korrektur an der geteilten Zeile haette drei von neun Modulen nicht erreicht,
 * und zwar lautlos. Genau die Form, in der `.filter-toggle-btn` dreimal
 * unentdeckt neben `.filter-chip` stand.
 *
 * DER GUARD VERBIETET NICHT DIE ABWEICHUNG, SONDERN DIE DOPPELUNG. Die drei
 * Zeilen haben begruendete Eigenheiten - die Agenda richtet gestreckt aus, weil
 * ihr Farbstreifen die Hoehe nimmt; die Aufgabe polstert ueber `--task-row-pad`,
 * weil die Trefferflaeche des Titels damit rechnet. Wer eine Eigenschaft mit
 * einem ANDEREN Wert setzt, trifft eine Entscheidung. Wer sie mit DEMSELBEN
 * Wert setzt, hat abgeschrieben.
 *
 * Und er haengt nicht an einer Liste von drei Klassen: geprueft wird, was im
 * Markup neben `list-row` steht - eine vierte Zeile ist gedeckt, bevor es sie
 * gibt.
 */
test('eine Zeile wiederholt die geteilte Grammatik nicht', () => {
  const listRowCss = read('../public/styles/list-row.css');
  const basis = [...eachRule(listRowCss)]
    .find((r) => r.selector.trim() === '.list-row' && !r.at.length);
  assert.ok(basis, '.list-row braucht eine Basisregel - ohne sie prueft der Guard nichts');

  // Die Deklarationen der geteilten Zeile, normalisiert auf `eigenschaft:wert`.
  const geteilt = new Map();
  for (const decl of basis.body.split(';')) {
    const [prop, ...rest] = decl.split(':');
    if (!rest.length) continue;
    const p = prop.trim().replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (!p || p.startsWith('--')) continue;
    geteilt.set(p, rest.join(':').trim().replace(/\s+/g, ' '));
  }
  assert.ok(geteilt.size >= 5,
    `erwartet mindestens fuenf geteilte Deklarationen, gefunden ${geteilt.size}`);

  // Was steht im Markup neben `list-row`? Genau das sind die Zeilen-Klassen.
  const begleiter = new Set();
  for (const file of pageSourceFiles()) {
    const src = read(`../public/pages/${file}`);
    for (const m of src.matchAll(/class="([^"]*\blist-row\b[^"]*)"/g)) {
      for (const cls of m[1].split(/\s+/)) {
        // Template-Ausdruecke und die Basisklasse selbst sind keine Begleiter.
        if (!cls || cls === 'list-row' || cls.includes('$') || cls.includes('{')) continue;
        begleiter.add(cls);
      }
    }
  }
  assert.ok(begleiter.size >= 3,
    'erwartet mindestens die drei nachgezogenen Zeilen als Begleitklassen - findet der Scan '
    + 'keine, prueft er nichts');

  const alleCss = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((f) => f.endsWith('.css') && f !== 'list-row.css')
    .map((f) => [f, read(`../public/styles/${f}`)]);

  const verstoesse = [];
  for (const [file, css] of alleCss) {
    for (const rule of eachRule(css)) {
      // Nur die Regel der Zeile selbst, keine Kinder, keine Zustaende: eine
      // `.contact-item__meta` teilt den Namen, nicht die Rolle.
      const sel = rule.selector.trim();
      if (!begleiter.has(sel.replace(/^\./, ''))) continue;
      for (const [prop, wert] of geteilt) {
        const treffer = new RegExp(`(^|;)\\s*${prop}\\s*:\\s*${wert.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(;|$)`);
        if (treffer.test(rule.body)) verstoesse.push(`${file} ${sel} { ${prop}: ${wert} }`);
      }
    }
  }
  assert.deepEqual(verstoesse, [],
    'diese Zeilen setzen eine Eigenschaft auf DENSELBEN Wert, den `.list-row` schon setzt - '
    + 'das ist ein Nachbau, kein Unterschied. Abweichen ist erlaubt, wiederholen nicht');
});

/**
 * Wer eine Zeilenliste baut, legt geteilte Zeilen hinein.
 *
 * Die Gegenrichtung zum Guard darueber: dort ging es um Zeilen, die die Klasse
 * TRAGEN und trotzdem abschreiben. Hier um die, die sie gar nicht erst tragen -
 * der Fall, mit dem /tasks, /calendar und /contacts durchkamen.
 *
 * NUR `.list-rows`, NICHT JEDER TRAEGER. Die erste Fassung prueft auch
 * `.row-carrier` und `.row-divided` und wurde sofort rot - zu Recht gemeldet und
 * falsch geurteilt: `budget-plans.js` legt `.budget-plan-row` in einen
 * `.row-carrier`, und die ist `flex-direction: column`, also ein gestapelter
 * Block mit Fortschrittsbalken, keine Zeile. Der Traeger ist die allgemeinere
 * Grammatik („eine Folge gleichartiger Elemente, getrennt durch Haarlinien"),
 * `.list-rows` die spezielle. Ein Guard, der beide gleichsetzt, verlangt eine
 * Zeilenklasse fuer etwas, das keine Zeile ist.
 */
test('eine Seite mit Zeilenliste hat auch geteilte Zeilen', () => {
  for (const file of pageSourceFiles()) {
    const src = read(`../public/pages/${file}`);
    if (!/class="[^"]*\blist-rows\b/.test(src)) continue;
    assert.match(src, /class="[^"]*\blist-row\b/,
      `${file} baut eine Zeilenliste, aber keine geteilte Zeile - genau so standen Agenda, `
      + 'Kontakte und Aufgaben mit ihrem eigenen Nachbau darin');
  }
});

/**
 * Der Toast stand im Reduced-Transparency-Fallback des Filter-Chips.
 *
 * Beide verlieren dort ihr Glas, aber sie haben nicht denselben Grund darunter:
 * der Chip ist hell mit dunkler Schrift, der Toast ist die dunkle Fläche der
 * Shell und trägt `color: var(--neutral-50)`. Auf `--color-accent-light`
 * (#F3EFFE) stand damit Weiss auf Fast-Weiss - GEMESSEN 1.08:1 gegen 13.69:1
 * jetzt, mit emulierter Medienabfrage im gerenderten Dokument. Ein Fallback,
 * der die Lesbarkeit sichern soll und sie abschafft.
 *
 * Über eachRule, weil die Begründung des Fixes den alten Wert beim Namen nennt.
 */
test('das Shell-Material behält im Reduced-Transparency-Fallback seinen dunklen Grund', () => {
  const glass = read('../public/styles/glass.css');
  let seen = 0;

  for (const rule of eachRule(glass)) {
    if (!rule.at.some((a) => /prefers-reduced-transparency/.test(a))) continue;
    if (!/\.toast\b|\.list-bulkbar\b/.test(rule.selector)) continue;
    seen += 1;
    const bg = rule.body.match(/background-color:\s*([^;]+)/)?.[1]?.trim();
    assert.ok(bg, `${rule.selector} muss im Fallback einen opaken Grund setzen`);
    assert.match(bg, /--toast-bg/,
      `${rule.selector} braucht seinen EIGENEN dunklen Grund - der helle Akzent gehört dem Chip, `
      + 'und die Schrift auf diesem Material ist --toast-text');
  }

  assert.ok(seen >= 1,
    'Toast und Pille tragen Glas und brauchen deshalb einen Reduced-Transparency-Fallback');
});

/**
 * Der Kreislauf lebt nicht mehr nur im Leerzustand.
 *
 * Die vier Leerzustands-Hinweise erzählten planen → kochen → einkaufen → lagern
 * vollständig - und verschwanden mit dem ersten Datensatz. Übrig blieben vier
 * Schubladen (Critique 2026-07-30, P1). Die Tab-Leiste trägt den Zustand jetzt
 * dauerhaft: „Mahlzeiten 10" neben „Einkaufen 23" neben „Vorrat 10".
 */
test('die Küchen-Tab-Leiste trägt den Zustand des Kreislaufs', () => {
  const route = read('../server/routes/kitchen.js');
  const tabs = read('../public/utils/kitchen-tabs.ts');
  const sub = read('../public/utils/sub-tabs.ts');
  const index = read('../server/index.js');

  // Eine Abfrage, vier Zahlen - keine drei Fremd-Endpunkte pro Seitenaufruf.
  assert.match(index, /app\.use\('\/api\/v1\/kitchen', kitchenRouter\)/,
    'der Kitchen-Router muss gemountet sein');
  assert.match(read('../server/openapi/paths/kitchen.js'), /'\/api\/v1\/kitchen\/summary'/,
    'die Route muss in der OpenAPI-Spec stehen');
  // Seit #2810 (Phase 2 E) beantwortet der zentrale Fehlerhandler einen
  // unerwarteten Fehler; ein eigener catch mit 500 waere eine zweite Stelle.
  assert.doesNotMatch(route, /status\(500\)/,
    'ein unerwarteter Fehler geht an den zentralen Fehlerhandler (server/middleware/error-handler.js)');

  // `today` kommt vom Client: „abgelaufen" hängt am lokalen Kalendertag, der Server
  // rechnet in UTC. Dieselbe Entscheidung wie im Kopf von pantry-status.js.
  // Seit #829 Teil 3 heisst die Frage nach dem heutigen Tag `todayKey()` und
  // folgt der Haushaltszone; die Zusicherung ist dieselbe geblieben.
  assert.match(tabs, /kitchen\/summary\?today=\$\{encodeURIComponent\(todayKey\(\)\)\}/,
    'der Client muss seinen lokalen Tag mitgeben, sonst rechnet der Server in UTC');
  assert.match(route, /DATE_RE\.test\(req\.query\.today/, 'die Route muss `today` validieren');

  // Die Zählbedingungen müssen mit pantryItemStatus() übereinstimmen, sonst zeigt
  // die Leiste eine andere Zahl als die Filter-Chips daneben.
  const status = read('../public/utils/pantry-status.ts');
  assert.match(status, /const out = quantity <= 0/);
  assert.match(route, /quantity <= 0/, 'leer: dieselbe Bedingung wie pantryStockStatus');
  assert.match(route, /min_quantity IS NOT NULL AND quantity <= min_quantity/,
    'fast leer: dieselbe Bedingung wie pantryStockStatus');
  assert.match(route, /expires_on IS NOT NULL AND (pi\.)?expires_on < \?/,
    'abgelaufen: reiner Stringvergleich wie im Client (YYYY-MM-DD ist lexikografisch chronologisch)');
  // #1448, step 3: low and out are a PRODUCT's, read over the sum of its
  // batches against the product's minimum, on both sides. The route builds one
  // row per product (a product without batches included, total 0) and rounds
  // the sum as normalizePantryQuantity does; the client sums per product key.
  assert.match(route, /FROM pantry_products p\s+LEFT JOIN pantry_items pi ON pi\.product_id = p\.id\s+GROUP BY p\.id/,
    'die Leiste zaehlt knapp und leer je Produkt, nicht je Charge');
  assert.match(route, /ROUND\(COALESCE\(SUM\(pi\.quantity\), 0\), 2\) AS quantity/,
    'die Summe gerundet wie normalizePantryQuantity');
  assert.match(route, /p\.min_quantity AS min_quantity/, 'das Minimum des Produkts, nicht der Charge');
  assert.match(status, /export function pantryProductStock[\s\S]*?normalizePantryQuantity\(sum, \{ fallback: 0 \}\)[\s\S]*?pantryStockStatus\(entry\.total, entry\.min\)/,
    'der Client liest knapp und leer ueber die gerundete Summe des Produkts');
  // "One item needing attention, not two": attention counts the product rows.
  assert.match(route, /WHEN expired > 0 OR is_out OR is_low/, 'attention: ein Produkt einmal, abgelaufen oder knapp oder leer');
  // #2118, point 3: a product without batches is out only when it has a
  // minimum above 0, on both sides; a batch at 0 is out with or without one.
  assert.match(route, /CASE WHEN batches > 0 THEN quantity <= 0 ELSE COALESCE\(min_quantity > 0, 0\) END AS is_out/,
    'leer ohne Charge: nur mit Minimum ueber 0, wie hasPantryMinimum');
  assert.match(status, /export function hasPantryMinimum[\s\S]*?return Number\.isFinite\(min\) && min > 0;/,
    'der Client: ein Minimum ist nicht null und ueber 0');
  assert.match(status, /entry\.batches\.length\s*\? pantryStockStatus\(entry\.total, entry\.min\)\s*: \{ out: hasPantryMinimum\(entry\.min\), low: false \}/,
    'der Client: ein Produkt ohne Charge ist nur mit Minimum leer und nie knapp');
  assert.match(status, /for \(const entry of pantryProductStock\(items, products\)\.values\(\)\) \{\s*if \(entry\.low \|\| entry\.out\) counts\.low \+= 1;/,
    'der Chip "Fast leer" zaehlt Produkte wie die Leiste');

  // Kein Badge auf dem aktiven Tab: dort sagt die Seite es vollständiger, und eine
  // Zahl dort müsste nach jeder Mutation nachgezogen werden.
  assert.match(tabs, /route === _activeRoute \? 0 :/,
    'der aktive Tab darf kein Badge tragen - sonst veraltet es bei jeder eigenen Mutation');

  // Das aria-label ERSETZT den Tab-Namen, es ergänzt ihn nicht.
  for (const [tabKey, stateKey] of [['nav.shopping', 'nav.shoppingOpen'], ['nav.pantry', 'nav.pantryAttention']]) {
    assert.ok(tabs.includes(`\${t('${tabKey}')}: \${t('${stateKey}'`),
      `${stateKey} muss den Tabnamen voranstellen, sonst hört ein Screenreader nur die Zahl`);
  }
  assert.match(sub, /badge\.setAttribute\('aria-hidden', 'true'\)/,
    'die Zahl ist redundant, sobald das Label sie nennt');
  // `display: inline-flex` schlägt das UA-`[hidden]`: der aktive Tab trug ohne diese
  // Regel ein 16 x 0px breites totes Innenmaß. Fünfte Fundstelle dieser Falle.
  // Seit R21 S9a haelt das die EINE globale Regel in reset.css (D13), nicht
  // mehr eine Rettung je Klasse.
  const subCss = read('../public/styles/sub-tabs.css');
  assert.match(read('../public/styles/reset.css'), /\[hidden\]:not\(\[hidden="until-found"\]\)\s*\{\s*display:\s*none\s*!important/,
    'ohne die globale [hidden]-Regel bliebe das leere Badge 16px breit stehen');
  // Getönter Grund plus currentColor ergab auf inaktiven Tabs 4.02:1 bei 12px/600,
  // unter der AA-Schwelle 4.5. Gemessen nach dem Fix: 11.0 hell, 16.43 dunkel.
  assert.match(subCss, /\.sub-tab__badge\s*\{[\s\S]*?color:\s*var\(--color-text-primary\)/,
    'die Zahl braucht Ink, nicht die zurückgenommene Tab-Tinte');
  assertKeysExistInEveryLocale([
    'nav.shoppingOpen', 'nav.shoppingOpen_one',
    'nav.pantryAttention', 'nav.pantryAttention_one',
  ]);

  // Ein Badge zählt, was WARTET - nie, was fehlt.
  //
  // Rezepte bekamen nie eins („6 Rezepte" ist eine Bestandszahl), der Essensplan
  // hatte eins und es zählte die Gegenrichtung: freie Slots der Woche, also
  // Mahlzeitentypen × 7 minus die belegten. Bei leerer Woche stand dort 28 - das
  // Maximum, die lauteste Zahl der Leiste, ausgerechnet für „nichts geplant" -
  // und mitgezählt wurden Tage, die schon vorbei waren. Übrig bleiben die zwei
  // Stationen mit echtem offenem Vorrat.
  //
  // Nur die BADGES-Liste prüfen - `/meals` und `/recipes` stehen
  // selbstverständlich weiter in TABS().
  const badges = tabs.slice(tabs.indexOf('const BADGES = ['), tabs.indexOf('/** Aktuelle Leiste'));
  assert.ok(badges.includes("route: '/shopping'") && badges.includes("route: '/pantry'"),
    'die zwei Stationen mit offenem Zustand brauchen ein Badge');
  for (const route of ['/recipes', '/meals']) {
    assert.ok(!badges.includes(`route: '${route}'`),
      `${route}: ein Badge, das Bestand oder Abwesenheit zählt, entwertet die zwei, die etwas verlangen`);
  }
  // Und die Rechnung dahinter ist mit weg: kein toter COUNT auf jedem
  // Seitenaufruf. Ohne Kommentare geprüft - beide Dateien erklären in ihrem Kopf,
  // was hier entfallen ist, und würden sich sonst selbst auslösen.
  const code = (src) => src.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
  assert.doesNotMatch(code(route), /\bgaps\b|FROM meals\b|visible_meal_types/,
    'server/routes/kitchen.js: die Lücken-Rechnung ist ohne Badge tot - sie darf nicht stehenbleiben');
  assert.doesNotMatch(code(tabs), /meals\?\.gaps|mealsGaps/,
    'kitchen-tabs.js: kein Rest des entfallenen Mahlzeiten-Badges');
});

/**
 * EIN Vokabular für den Kreislauf.
 *
 * Gemessen (Critique 2026-07-30, P1/P2): dieselbe Aktion hieß in drei Keys
 * („meals.transferToShoppingList", „recipes.toShoppingList", „pantry.toShopping") -
 * auf Deutsch zufällig gleich, auf Englisch schon auseinandergelaufen („To the
 * shopping list" gegen „Add to shopping list"). Der Transfer-Toast nannte sein Ziel
 * nicht („5 Zutaten übernommen." - wohin?). Der Tab hieß „Mahlzeiten", die Seite
 * darunter „Essensplan". Dasselbe Feld hieß „Titel" und „Bezeichnung". Und
 * gelöscht wurde „entfernt" im Einkauf und „gelöscht" in Mahlzeiten und Rezepten.
 */
test('die Küche benutzt ein Vokabular für eine Sache', () => {
  const de = JSON.parse(read('../public/locales/de.json'));
  const pages = Object.fromEntries(['meals', 'recipes', 'shopping', 'pantry']
    .map((p) => [p, read(`../public/pages/${p}.js`)]));

  // EIN Transfer-Label und EIN „auf welche Liste?" für alle vier Tabs. Die
  // BENANNTE Fassung („{{title}} auf die Einkaufsliste setzen", seit 2026-08-27
  // fuer aria-labels der Mahlzeitkarten) gehoert zur selben Familie und lebt
  // deshalb ebenfalls unter common - ein meals-eigener Named-Key waere der
  // Anfang genau der Drift, die dieser Test beendet hat.
  assertKeysExistInEveryLocale(['common.toShoppingList', 'common.toShoppingListWhich', 'common.toShoppingListNamed']);
  for (const dead of ['meals.transferToShoppingList', 'meals.toShoppingListNamed', 'recipes.toShoppingList', 'recipes.toShoppingListTitle', 'pantry.toShopping', 'pantry.chooseList']) {
    const [block, key] = dead.split('.');
    assert.equal(de[block]?.[key], undefined,
      `${dead} ist durch common.toShoppingList(Named) ersetzt - zwei Keys für ein Label laufen auseinander (auf Englisch war das schon passiert)`);
  }
  for (const page of ['meals', 'recipes', 'pantry']) {
    assert.ok(
      pages[page].includes("t('common.toShoppingList')")
        || pages[page].includes("t('common.toShoppingListNamed'"),
      `${page}.js muss das geteilte Transfer-Label nutzen (common.toShoppingList oder die benannte Fassung)`,
    );
  }

  // Jeder Transfer-Toast nennt sein ZIEL.
  for (const key of ['meals.transferSuccess', 'recipes.toShoppingSuccess', 'pantry.toShoppingDone']) {
    const [block, name] = key.split('.');
    assert.match(de[block][name], /\{\{list\}\}/,
      `${key} muss die Ziel-Liste nennen: „übernommen" allein sagt nicht, wohin`);
  }
  assert.match(de.shopping.toPantryDoneAt, /\{\{location\}\}/,
    'der Weg in den Vorrat muss den gewählten Lagerort nennen');
  // Geprüft wird der AUFRUF, nicht die Zeile, aus der der Name stammt: die drei
  // holten ihn vorher je anders (`state.lists.find`, eine lokale `listName`), und
  // ein Guard auf diese Schreibweisen scheiterte am nächsten Refactor, obwohl die
  // Regel weiter galt.
  for (const [page, key] of [['meals', 'meals.transferSuccess'], ['recipes', 'recipes.toShoppingSuccess'], ['pantry', 'pantry.toShoppingDone']]) {
    assert.match(pages[page], new RegExp(`(?:\\bt|transferMessage)\\('${key}',\\s*\\{[^}]*list:`),
      `${page}.js muss den Listennamen an ${key} übergeben`);
  }

  // EIN Name pro Modul: der sichtbare Tab und die sr-only-Überschrift derselben
  // Seite dürfen nicht zwei verschiedene Wörter sein.
  for (const dead of ['meals.title', 'recipes.title', 'shopping.title', 'pantry.title']) {
    const [block, key] = dead.split('.');
    assert.equal(de[block]?.[key], undefined,
      `${dead} ist durch nav.${block} ersetzt - ein Screenreader hörte sonst „Mahlzeiten" im Tab und „Essensplan" in der Überschrift`);
  }
  for (const [page, key] of [['meals', 'nav.meals'], ['recipes', 'nav.recipes'], ['shopping', 'nav.shopping'], ['pantry', 'nav.pantry']]) {
    assert.ok(pages[page].includes(`t('${key}')`), `${page}.js muss ${key} als Seitentitel nutzen`);
  }

  // EIN Feld-Label für „wie heißt dieses Ding".
  assertKeysExistInEveryLocale(['common.nameLabel', 'common.nameRequired']);
  for (const dead of ['meals.titleLabel', 'meals.titleRequired', 'recipes.titleLabel', 'recipes.titleRequired', 'pantry.nameLabel', 'pantry.nameRequired']) {
    const [block, key] = dead.split('.');
    assert.equal(de[block]?.[key], undefined, `${dead} ist durch common.nameLabel/nameRequired ersetzt`);
  }

  // EIN Verb fürs Löschen. „entfernt" bleibt genau dort, wo etwas von einer Liste
  // genommen wird, ohne zu verschwinden: das Undo des Vorrats-Transfers.
  for (const key of ['meals.deletedToast', 'meals.seriesDeletedToast', 'recipes.deleted', 'pantry.deleted', 'shopping.deletedListToast', 'shopping.itemDeletedToast', 'shopping.itemsRemovedToast']) {
    const [block, name] = key.split('.');
    assert.match(de[block][name], /gelöscht/,
      `${key} muss „gelöscht" sagen - „entfernt" im Einkauf gegen „gelöscht" in Mahlzeiten war dieselbe Handlung mit zwei Verben`);
    // Toast-Interpunktion: ganze Sätze enden auf einen Punkt. „Mahlzeit gelöscht"
    // stand ohne, „Rezept gelöscht." mit (Critique 2026-07-30).
    assert.match(de[block][name], /\.$/, `${key} muss auf einen Punkt enden`);
  }
  assert.match(de.kitchen.transferUndone, /entfernt/,
    'das Undo nimmt den Artikel von der Einkaufsliste, ohne ihn zu löschen - hier ist „entfernt" korrekt');
});

/**
 * Zwei Editoren für dieselbe Handlung, und einer davon war ein halber.
 *
 * Gemessen (Critique 2026-07-30, P2): der Einkaufs-Dialog trug den DATENWERT als
 * Titel („Cherry tomatoes"), hatte zwei Felder (Link, Notiz), Schließen und
 * Speichern - kein Abbrechen -, und Name und Menge waren dort nicht änderbar. Das
 * strukturgleiche Vorrats-Modal hieß „Artikel bearbeiten", hatte acht Felder und
 * Löschen / Abbrechen / Speichern.
 */
test('die beiden Küchen-Editoren sind derselbe Dialog', () => {
  const shopping = pageSource('shopping');
  const pantry = read('../public/pages/pantry.js');
  const de = JSON.parse(read('../public/locales/de.json'));

  // Ein Titel-Key für beide.
  assertKeysExistInEveryLocale(['common.editItem']);
  assert.equal(de.pantry?.editItem, undefined, 'pantry.editItem ist durch common.editItem ersetzt');
  for (const [name, src] of [['shopping', shopping], ['pantry', pantry]]) {
    assert.ok(src.includes("t('common.editItem')"), `${name}.js muss den geteilten Dialog-Titel nutzen`);
  }
  // Seit Phase 4 (2c) ist der Dialog geteilt: Vorlage, Oeffnen, Verdrahten,
  // Speichern - der Leser nimmt den ganzen Lauf.
  const detailsStart = shopping.indexOf('function itemEditMarkup(');
  const details = shopping.slice(detailsStart, shopping.indexOf('\n}\n', shopping.indexOf('function saveItemDetails(', detailsStart)) + 2);
  assert.match(details, /function openItemDetails\(/, 'der Lauf reicht vom Formular ueber das Oeffnen bis zum Speichern');
  assert.doesNotMatch(details, /title: item\.name/,
    'der Datenwert ist kein Dialogtitel - er sagt nicht, was der Dialog tut');

  // Abbrechen neben Speichern, wie im Vorrat.
  assert.match(details, /id="item-details-cancel"/, 'der Dialog braucht ein Abbrechen');
  assert.match(details, /#item-details-cancel'\)\?\.addEventListener\('click', \(\) => closeModal\(\)\)/,
    'Abbrechen muss auch verdrahtet sein');

  // Name, Menge und Kategorie editierbar.
  for (const field of ['item-details-name', 'item-details-qty', 'item-details-cat']) {
    assert.ok(details.includes(`id="${field}"`), `${field} muss im Dialog editierbar sein`);
  }
  assert.match(details, /reportFieldError\(nameEl, t\('common\.nameRequired'\)\)/,
    'ein leerer Name muss am Feld gemeldet werden, nicht per Toast');

  // Die zwei Modal-Checkboxen tragen das geteilte Control.
  const layout = read('../public/styles/layout.css');
  assert.match(layout, /^\.form-check \{/m, '.form-check gehört in layout.css, nicht in ein Modul-CSS');
  // DIE CHECKBOX TRAEGT DIE STIMME, NICHT DEN MODULTON (Eine-Stimme-Regel,
  // 2026-08-10). Hier stand eine dreistufige Kette
  // (--module-accent → --active-module-accent → --color-accent), und sie hatte
  // ihren Grund: das Modal haengt im Top-Layer ausserhalb der Modul-Wurzel, mit
  // --module-accent allein blieb die Box violett, waehrend der Dialog um sie
  // herum #C2410C trug. Seit ein Zustandsschalter app-weit dieselbe Farbe hat,
  // ist violett die richtige Antwort - und die Kette ueberfluessig. Bekleidet
  // sein muss sie weiterhin: nackte System-Checkboxen waren der Anlass.
  assert.match(layout, /\.form-check input\[type="checkbox"\]\s*\{[\s\S]*?accent-color:\s*var\(--color-accent\)/,
    'die Checkbox muss eingekleidet sein und die Stimme tragen, auch im Modal');
  // Seit R23 (D8) ein Schalter der Moduldialoge statt einer Checkbox.
  assert.match(shopping, /formSwitchRowHtml\(\{ label: t\('shopping\.toPantryClearList'\), checked: true, attrs: \{ id: 'pantry-transfer-clear' \} \}\)/,
    'die folgenreichste Option des Moduls („Artikel von der Einkaufsliste löschen", standardmäßig aktiv) war die unauffälligste');
  // Die Mahlzeit-Typen im Rezept-Formular waren die zweite nackte System-
  // Checkbox; seit der Re-Critique 2026-09-28 (A4 P2-7) sind sie Umschalt-Chips
  // (filter-chip, aria-pressed) statt Checkbox plus Farbbadge.
  // Gemessen in test-recipes-page.js.
  // Die Modul-CSS dürfen die Geometrie nicht zurückholen.
  assert.doesNotMatch(read('../public/styles/shopping.css'), /\.pantry-transfer__clear/, 'kein Modul-Eigenbau fuer den Schalter');

  // R24 (Dialogregel primary-disabled, test:control-dialect): „Übernehmen" ist
  // immer bedienbar; die Vorschau sagt, was passiert, und ein leerer Zeitraum
  // meldet sich beim Absenden an derselben Zeile statt als grauer Knopf.
  assert.doesNotMatch(shopping, /id="shopping-import-submit" disabled/, 'der Import-Knopf startet bedienbar');
  assert.doesNotMatch(shopping, /submitBtn\.disabled/, 'und wird nie gesperrt');
  assert.match(shopping, /if \(previewEl\) previewEl\.textContent = [^;\n]*t\('shopping\.importMealsEmpty'\)/,
    'ein leerer Zeitraum sagt es an der Vorschauzeile');
});

/**
 * DESIGN.md und tokens.css widersprachen sich über die Touch-Zielgröße.
 *
 * DESIGN.md (damals englisch, vor der Nachziehung `fab73ac0`): „size touch targets
 * at 48px (mobile) or 40px (desktop) minimum. The --target-lg and --target-md
 * tokens encode this - never go below them."
 * tokens.css: `--target-base: 44px` mit der Begründung „iOS-Minimum 44pt", benutzt
 * an 111 Stellen in 18 Modulen - darunter sechs der meistbenutzten Bedienelemente
 * der Küche (.sub-tab, .item-check, #item-qty-input, .quick-add__btn,
 * .pantry-stepper__btn, #week-randomize). Auf Touch lagen die damit 4px unter dem
 * eigenen dokumentierten Minimum (Critique 2026-07-30: „Eine der beiden Zahlen ist
 * falsch.").
 *
 * Falsch war die 44 - und nur auf Touch. Der Wert kennt jetzt die
 * Zeigerfähigkeit: Desktop unverändert 44 (über der 40er-Grenze), Touch 48.
 * Nachgemessen über 4 Routen × 3 Viewports: kein Bedienelement der Küche mehr
 * unter 48px, und kein horizontaler Dokumentüberlauf.
 */
test('die Touch-Zielgröße folgt DESIGN.md statt einer dritten Zahl', () => {
  const tokens = read('../public/styles/tokens.css');

  // Die Quelle der Untergrenze ist DESIGN.md - und sie wird GELESEN, nicht zitiert.
  //
  // Der Guard hat beide Begründungen fürs Zitieren überlebt. Die erste war
  // sachlich: DESIGN.md stand in .gitignore, lag nur lokal und fehlte der CI - ein
  // Guard, der eine ignorierte Datei liest, ist lokal grün und im Build rot (so ist
  // dieser Test beim Release v1.59.0 aufgefallen). Seit c0df06ec (2026-08-08) ist
  // die Datei committed, das Argument war damit erledigt.
  //
  // Die zweite hielt sich länger: die Zahl gehöre in die ASSERTION, damit ein Edit
  // an DESIGN.md den Guard nicht stillschweigend mitverschiebt. Genau das ist
  // schiefgegangen, nur andersherum. Der zitierte englische Satz existiert in
  // DESIGN.md seit der deutschen Nachziehung `fab73ac0` (2026-08-15) nicht mehr;
  // die Zitat-Fassung wurde am 2026-08-18 mit `455c00c2` noch einmal bekräftigt,
  // drei Tage nach dem Tod des Satzes, und kein Test hat es gemerkt. Ein Zitat
  // verschiebt sich nicht mit - es VERWAIST, und zwar grün.
  //
  // Gelesen fällt ein Drift auf BEIDEN Seiten auf. Gegen ein Mitverschieben sichert
  // nicht mehr das Zitat, sondern --target-md: die Desktop-Untergrenze steht als
  // Token und wird unten gegen die Zahl aus DESIGN.md geprüft.
  const design = read('../DESIGN.md');
  const bulletStart = design.indexOf('- **Touch-Targets:**');
  assert.notStrictEqual(bulletStart, -1,
    'DESIGN.md muss den Touch-Targets-Absatz führen - er ist die Quelle der Untergrenze');
  const bulletEnd = design.indexOf('\n- ', bulletStart + 1);
  const bullet = design
    .slice(bulletStart, bulletEnd === -1 ? undefined : bulletEnd)
    .replace(/\s+/g, ' ');

  // Beide Zahlen kommen aus EINEM Match, damit die Zuordnung mitgeprüft wird: welche
  // gilt am Zeiger, welche am Finger. Zwei getrennte Muster wären gegen ein
  // Vertauschen blind. Die Umschrift ist tolerant, weil DESIGN.md in diesem Absatz
  // ohne Umlaute schreibt - eine Rückumstellung auf „Zeigergeräten" ist kein Drift
  // der Zusage.
  const stated = bullet.match(
    /`--target-base` (\d+)px auf Zeigerger[äa]e?ten.*?`@media \(hover: none\)` auf (\d+)px/);
  assert.ok(stated,
    `DESIGN.md muss beide Zielgrößen mit ihrem Kriterium nennen, gefunden: „${bullet}"`);
  const pointerPx = Number(stated[1]);
  const touchPx = Number(stated[2]);

  // Die 40er-Grenze steht als Token, nicht als Prosa-Zahl: --target-md IST die
  // Desktop-Untergrenze, und die Zeigergröße darf nicht darunter fallen. Das ist die
  // Bremse gegen ein stilles Absenken über einen DESIGN.md-Edit.
  const floor = tokens.match(/--target-md:\s*(\d+)px/);
  assert.ok(floor, '--target-md ist die Desktop-Untergrenze und muss in tokens.css stehen');
  assert.ok(pointerPx >= Number(floor[1]),
    `die Zeigergröße aus DESIGN.md (${pointerPx}px) darf die Untergrenze --target-md `
    + `(${floor[1]}px) nicht unterschreiten`);

  // Zahl gegen Zahl, nicht Muster gegen Datei: ein Mismatch ist hier der erwartete
  // Rot-Fall, und `assert.match` würde dafür die ganze tokens.css in die Meldung legen.
  const base = tokens.match(/--target-base:\s*(\d+)px/);
  assert.ok(base, '--target-base muss in tokens.css eine Zahl tragen');
  assert.strictEqual(Number(base[1]), pointerPx,
    `auf Zeigergeräten gilt die Zahl aus DESIGN.md (${pointerPx}px)`);
  const lg = tokens.match(/--target-lg:\s*(\d+)px/);
  assert.ok(lg, '--target-lg muss in tokens.css eine Zahl tragen');
  assert.strictEqual(Number(lg[1]), touchPx,
    `--target-lg muss die Fingergröße aus DESIGN.md tragen (${touchPx}px)`);
  assert.match(tokens, /@media \(hover: none\)\s*\{\s*:root\s*\{\s*--target-base:\s*var\(--target-lg\)/,
    `auf Fingergeräten muss --target-base die ${touchPx}px aus DESIGN.md erreichen`);

  // Das Kriterium ist die Zeigerfähigkeit, nicht die Breite: ein schmales
  // Desktop-Fenster wird mit der Maus bedient, ein 1180px-Tablet mit dem Finger.
  const anchor = tokens.indexOf('Touch-Ziele auf Fingergeräten');
  assert.notStrictEqual(anchor, -1,
    'der Abschnitt der Touch-Ziele muss in tokens.css auffindbar bleiben - ohne Anker '
    + 'prüft die nächste Zusicherung das Dateiende');
  assert.doesNotMatch(tokens.slice(anchor, anchor + 1400), /--target-base[\s\S]{0,80}@media \(max-width/,
    'die Touch-Größe darf nicht an einer Viewport-Breite hängen');
});

/**
 * Nicht-Text-Kontrast: gemessen, entschieden, dokumentiert.
 *
 * Die Kanten der Bedienelemente erreichten die 3:1 aus WCAG 1.4.11 nicht. Der
 * Betreiber hatte am 2026-07-30 entschieden, das nur zu dokumentieren; am
 * 2026-09-15 fiel die Entscheidung fuer ein eigenes --color-border-control
 * (#1230, Option A). Ob das Token die 3:1 HAELT, prueft
 * "Feldkanten tragen --color-border-control" - dieser Guard haelt das WISSEN
 * fest: warum es ein eigenes Token ist und nicht --color-border angehoben
 * wurde, und auf welchen Gruenden es am knappsten steht. Verschwindet der
 * Kommentar, verschwindet auch der Grund, und die naechste Aufraeumrunde legt
 * beide Kanten wieder zusammen.
 *
 * Bis #1230 hielt dieser Guard die OFFENE Messung fest (1,13 / 1,26 / 1,60:1,
 * Zielwert #949494). Er war damit der erste, der beim Umsetzen rot wurde - zu
 * Recht: eine Doku, die einen behobenen Befund als offen fuehrt, ist falsch.
 */
test('der entschiedene Nicht-Text-Kontrast bleibt an den Tokens dokumentiert', () => {
  const tokens = read('../public/styles/tokens.css');
  const block = tokens.slice(0, tokens.indexOf('--color-border:'));
  assert.match(block, /WCAG 1\.4\.11/, 'der Befund muss an den Kanten-Tokens dokumentiert bleiben');
  assert.match(block, /#1230/, 'der Vorgang, in dem entschieden wurde, gehoert dazu');
  assert.match(block, /--color-border-control ist die\s+\*?\s*vorhandene Rampenstufe --neutral-500/,
    'welcher Wert das Token ist und woher er kommt, gehoert dazu');
  assert.match(block, /3,18 auf der Buehne/, 'der knappste helle Grund gehoert dazu');
  assert.match(block, /3,86\s+\*?\s*auf -raised/, 'der knappste dunkle Grund gehoert dazu');
  assert.match(block, /NUR FELDKANTEN/,
    'die Abgrenzung Feldkante gegen Kartenkante gehoert dazu - der Critique warf beides zusammen');
  assert.match(tokens, /--color-border-control:\s*var\(--neutral-500\)/, 'das Token selbst muss so stehen, wie der Kommentar es beschreibt');
});

/**
 * Feinschliff: benannte Transitions, eine Abbrechen-Optik, dokumentierte
 * Nicht-Entscheidungen.
 */
test('die Küche animiert benannte Properties und sagt Abbrechen überall gleich', () => {
  // `transition: all` zieht implizit Layout-Properties mit. Im Modul wurden sonst
  // 0 animierte Layout-Properties gemessen - drei Stellen in shopping.css waren die
  // einzige Lücke in dieser Zusage (Critique 2026-07-30).
  // filter-chip.css und sub-tabs.css gehören dazu: die Küche nutzt beide (Vorrats-
  // Filter, Tab-Leiste), und `transition: all` auf .filter-chip war der Rest, den
  // die auf die vier Modul-CSS beschränkte Prüfung nicht sah.
  for (const file of ['shopping.css', 'meals.css', 'recipes.css', 'pantry.css', 'list-row.css', 'kitchen-tabs.css', 'filter-chip.css', 'sub-tabs.css']) {
    const css = read(`../public/styles/${file}`);
    assert.doesNotMatch(css, /transition:\s*all\b/,
      `${file}: transition: all animiert implizit auch Layout-Properties`);
  }

  // EINE Abbrechen-Optik. Sie war `btn--secondary` in den Seiten-Modalen und
  // `btn--ghost` in den drei geteilten Helfern - also genau im Löschen-Confirm,
  // wo sie am wichtigsten ist, am unauffälligsten.
  const modal = ['questions', 'dialog'].map((part) => read(`../public/components/modal/${part}.ts`)).join('\n');
  for (const which of ['prompt', 'select', 'confirm']) {
    assert.match(modal, new RegExp(`class="btn btn--secondary" id="${which}-modal-cancel"`),
      `${which}Modal: Abbrechen muss dieselbe Optik tragen wie in den Seiten-Modalen`);
  }
  assert.doesNotMatch(modal, /btn--ghost" id="\w+-modal-cancel"/,
    'kein Abbrechen darf als Ghost zurückkommen');

  // Zwei geprüfte Nicht-Änderungen. Ohne die Begründung im Code wird beides beim
  // nächsten Lauf erneut als Befund gemeldet und erneut untersucht.
  assert.match(read('../public/styles/filter-chip.css'), /WARUM DIE LANGEN LISTEN KEINEN Y-FADE BEKOMMEN/,
    'die Entscheidung gegen den vertikalen Fade gehört an die geteilte Konvention');
  assert.match(read('../public/styles/tokens.css'), /Semantik-Kollision|GEPRÜFT UND BEWUSST SO GELASSEN/,
    'die Farbgleichheit der Mahlzeit-Punkte mit warning/accent gehört an die Tokens');
  assert.match(read('../public/styles/meals.css'), /1920px\s+Content-Spalte gedeckelt auf 1280 → passt/,
    'die Wochenboard-Rechnung gehört ins CSS: „auf keiner Desktop-Breite" stimmt nicht, es fehlen 52px bei 1440');
});

/**
 * Der geteilte Zeilenname überlebt auch einen FLEX-Elternteil.
 *
 * Die schwerste Regression des Umbaus (Critique 2026-07-30, P0), gemessen bei 320px:
 * `.list-row__name` = **8px breit, 432px hoch**. „Chicken Tikka Masala" stand ein
 * Zeichen pro Zeile, eine Zeile war 448px hoch, auf den Bildschirm passte EIN
 * Rezept.
 *
 * Die Ursache ist die Kombination zweier für sich richtiger Entscheidungen:
 *   - `overflow-wrap: anywhere` am Namen (rettete den Artikelnamen im Einkauf, der
 *     bei 320px auf vier lesbare Zeichen ellipsiert war)
 *   - `.recipe-row__toggle { display: flex }` in den Rezepten
 * Als Flex-Item löst `flex-basis: auto` auf min-content auf, und mit
 * `overflow-wrap: anywhere` ist min-content die Breite des breitesten
 * EINZELZEICHENS. Drei von vier Aufrufstellen hatten einen Grid-Elternteil und
 * blieben unauffällig.
 *
 * Danach: Namensbreite 182px bei 320px, Zeilenhöhe 69px, Desktop unverändert.
 */
test('der Zeilenname bricht in Wörtern, nicht in Zeichen', () => {
  const shared = read('../public/styles/list-row.css');
  const recipes = read('../public/styles/recipes.css');

  const nameBlock = shared.match(/\.list-row__name\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(nameBlock, /overflow-wrap:\s*anywhere/,
    'der Name muss umbrechen dürfen - die Ellipse war der P0 des vorigen Laufs');
  assert.match(nameBlock, /flex:\s*1 1 auto/,
    'ohne flex-basis fällt der Name in einem Flex-Elternteil auf min-content, also auf ein Zeichen');

  // Die Rezeptzeile hatte drei Zeilenaktionen: 3 × 48 + 2 × 8 = 152px von 262px
  // Zeilenbreite bei 320px. Sie wandern unter 30rem ins geteilte Überlaufmenü.
  // Das Menue je Zeile und die Zutatenzahl im Slot: test-recipes-page.js.

  assert.match(recipes, /@container list-rows \(max-width: 30rem\)/,
    'die Stapelung haengt an der ZEILENbreite, wie beim Vorrats-Stepper');
  const query = recipes.indexOf('@container list-rows');
  const compact = recipes.slice(query);
  // R21 (Zeilen-Endzone D10): die drei Aktionen stehen auf JEDER Breite im
  // Ueberlaufmenue - ab 30rem standen sie sichtbar, samt Papierkorb.
  assert.doesNotMatch(recipes, /recipe-row__inline-actions/, 'und keine Regel mehr fuer sie');
  assert.match(recipes.slice(0, query), /\.recipe-row__more\s*\{\s*display:\s*flex/,
    'der Mehr-Knopf steht im Basiszustand, nicht erst in der schmalen Zeile');
  // Die Zutatenzahl steht seit R4 im Slot `.recipe-row__sub` (zusammen mit
  // "Diese Woche geplant"); das Flex-Kind der Zeile ist damit der Slot, und ER
  // muss schmal die volle zweite Zeile nehmen.
  assert.match(compact, /\.recipe-row__sub\s*\{[^}]*display:\s*block[^}]*flex:\s*1 0 100%/,
    'die Zutatenzahl muss unter den Namen rücken - sie ist flex-shrink: 0 und nähme ihm sonst 70px');
});

test('phase 3 high-frequency controls use tokenized touch targets', () => {
  const tasks = read('../public/styles/tasks.css');
  const shopping = read('../public/styles/shopping.css');
  const notes = read('../public/styles/notes.css');
  const layout = read('../public/styles/layout.css');

  assert.match(tasks, /\.task-status-btn::before[\s\S]*var\(--target-base\)/);
  // Der Auswahlkreis ist seit R8 ein Shell-Baustein (layout.css), den Aufgaben,
  // Kontakte und Dokumente teilen.
  assert.match(layout, /\.select-circle\s*\{[^}]*width:\s*var\(--target-base\)/);
  assert.match(tasks, /\.task-card__inline-action[\s\S]*width:\s*var\(--target-base\)/);
  assert.match(tasks, /\.task-card__inline-action[\s\S]*height:\s*var\(--target-base\)/);
  assert.match(shopping, /\.item-check[\s\S]*(?:min-width|width):\s*var\(--target-base\)/);
  // Die Zeilenhöhe liegt seit der geteilten Zeilen-Grammatik in
  // list-row.css und ist dort mit --target-lg (48px) strenger als die alte
  // --target-base-Untergrenze (44px) auf .shopping-item. Ein Tab-lokales
  // min-height gibt es nicht mehr - es wäre genau die Divergenz, die der Guard
  // „die Küchen-Listen teilen eine Zeilen-Grammatik" verbietet.
  assert.match(read('../public/styles/list-row.css'),
    /\.list-row\s*\{[\s\S]*?min-height:\s*var\(--target-lg\)/);
  // Die beiden Zeilenaktionen der Einkaufsliste trugen bis zum Audit
  // 2026-07-29 eigene .item-details/.item-delete-Regeln mit --target-base.
  // Sie nutzen jetzt die geteilte .row-action-Komponente aus layout.css, die
  // mit --target-lg (48px) über der alten Größe liegt - die Invariante
  // („tokenisierte Trefferfläche, nicht kleiner als --target-base") gilt
  // dadurch strenger, aber an einer anderen Stelle. Deshalb hier auf die
  // Komponente geprüft statt auf die entfallenen Modul-Klassen.
  const shoppingPage = pageSource('shopping');
  // Seit R18 (2026-10-07, "zwei sichtbar, Rest im Mehr-Knopf") stehen
  // Bearbeiten und Loeschen als Eintraege im Mehr-Knopf der Zeile. Der Knopf
  // ist selbst eine `.row-action` (rowMenuHtml), die Trefferflaeche also
  // dieselbe; geprueft wird, dass beide Handlungen dort ankommen.
  const itemMenu = shoppingPage.slice(shoppingPage.indexOf('id: `shopping-item-menu-${item.id}`'));
  assert.match(shoppingPage, /rowMenuHtml\(\{\s*id: `shopping-item-menu-\$\{item\.id\}`/);
  assert.match(itemMenu.slice(0, 600), /action: 'item-details', id: item\.id/);
  assert.match(itemMenu.slice(0, 600), /action: 'delete-item', id: item\.id[^}]*danger: true/);
  assert.match(read('../public/utils/row-action.ts'), /triggerClass: \['row-action', 'row-action--more', extra\]/,
    'der Mehr-Knopf traegt die geteilte .row-action (48px)');
  assert.match(layout, /\.row-action\s*\{[\s\S]*?width:\s*var\(--target-lg\)/);
  assert.match(layout, /\.row-action\s*\{[\s\S]*?height:\s*var\(--target-lg\)/);
  assert.match(notes, /\.note-card__pin[\s\S]*width:\s*var\(--target-base\)/);
  // Seit D6 (Critique 2026-10-16) loescht die Karte ueber ihren Mehr-Knopf.
  assert.match(notes, /\.note-card__more[\s\S]*width:\s*var\(--target-base\)/);
});

test('Tasks toolbar follows the mobile header rule: one tools menu, "Filter (n)", no chip row', () => {
  const tasksPage = read('../public/pages/tasks.js');
  const tasksCss = read('../public/styles/tasks.css');

  // Das frühere <details>-Overflow-Panel versteckte Ansicht/Gruppierung hinter
  // einem Klick und zeigte deren Zustand nicht — dasselbe Muster wurde in
  // Dokumente (#506) verworfen. Die Antwort darauf ist NICHT, alles lose in den
  // Kopf zu stellen: das waren bis 2026-09-26 sechs Knoepfe plus Chipzeile,
  // Kopf 176px, erste Aufgabe bei y=287 (A3 P1-2). Die Kopfregel mobil
  // (DESIGN.md) verlangt EIN beschriftetes Werkzeugmenue und einen Filterknopf
  // mit Zahl; ihr Zustand bleibt sichtbar (Haken im Menue, Zahl am Knopf).
  assert.doesNotMatch(tasksPage, /<details class="tasks-toolbar__secondary"/);
  assert.doesNotMatch(tasksCss, /tasks-toolbar__secondary/);
  // Auf die ABSICHT prüfen, nicht auf die wörtliche Klassenkette (`--narrow`,
  // Critique 2026-08-13).
  assert.match(tasksPage, /class="page-toolbar[^"]*\bpage-toolbar--wrap\b[^"]*\btasks-toolbar\b/);

  const markup = tasksPage.slice(tasksPage.indexOf('class="page-toolbar page-toolbar--wrap page-toolbar--title-tools tasks-toolbar"'),
    tasksPage.indexOf('<div class="tasks-body">'));
  assert.ok(markup.length > 200, 'der Aufgabenkopf ist nicht mehr auffindbar - der Guard misst nichts');
  const actions = markup.slice(markup.indexOf('<div class="page-toolbar__actions">'));
  // Ansicht, Filter und Menue stehen in DERSELBEN Zeile wie die Suche.
  assert.match(actions, /id="view-toggle"[\s\S]*filterButtonHtml\(\{ id: 'tasks-filter-btn'[\s\S]*pageToolsMenuHtml\(\{ id: 'tasks-tools-menu'/);
  // Keine losen Verwaltungsknoepfe mehr im Kopf - sie sind Menue-Eintraege.
  for (const id of ['btn-bulk-select', 'btn-manage-categories', 'btn-manage-tags']) {
    assert.doesNotMatch(tasksPage, new RegExp(`id="${id}"`), `#${id} steht wieder lose im Kopf`);
  }
  for (const action of ['bulk-select', 'view-history', 'manage-categories', 'manage-tags']) {
    assert.match(tasksPage, new RegExp(`action: '${action}'`), `das Werkzeugmenue bietet "${action}" nicht an`);
  }
  // R19 (Critique 2026-10-16): der Verlauf ist die DRITTE Ansicht im Segment.
  // Als Menue-Schalter zeigte das Segment waehrend des Verlaufs nichts aktiv.
  assert.match(markup, /data-view="kanban"[\s\S]*?data-view="history"[\s\S]*?aria-pressed="\$\{isHistory\}"/, 'der Verlauf hat ein Segment mit aria-pressed');
  assert.doesNotMatch(tasksPage, /action: 'toggle-history'/, 'kein Haken-Schalter mehr fuer den Verlauf');
  // D1/D2 (Critique 2026-10-16): die Ansichtswahl ist das Kanon-Segment, der
  // Filter ein Kopf-Icon mit Zaehler, und mobil steht der Kopf in EINER Zeile
  // (`page-toolbar--title-tools`) - die Ansicht dann als Einfachauswahl im Menue.
  assert.match(markup, /<div class="segmented segmented--icons tasks-view-toggle" id="view-toggle"/, 'Ansichtswahl = .segmented');
  assert.doesNotMatch(markup, /class="group-toggle/, 'kein eigenes .group-toggle mehr als Ansichtswahl');
  assert.doesNotMatch(markup, /showLabel:\s*true/, 'der Filter ist ein Icon-Knopf mit Zaehler, keine Text-Pille');
  for (const action of ['view-list', 'view-kanban', 'view-history']) {
    assert.match(tasksPage, new RegExp(`action: '${action}'`), `das Werkzeugmenue bietet "${action}" (mobil) an`);
  }
  assert.ok([...eachRule(tasksCss)].some((r) => r.selector.trim() === '.tasks-view-toggle' && r.at.some((a) => /max-width:\s*767px/.test(a)) && /display:\s*none/.test(r.body)),
    'unter 768px steht die Ansicht im Menue, nicht als Segment');
  // Die Chipzeile unter dem Kopf ist weg - ins Blatt, nicht versteckt.
  assert.doesNotMatch(tasksPage, /tasks-filters-row|id="filter-panel"|id="filter-bar"/);
  assert.doesNotMatch(tasksCss, /\.tasks-filters-row|\.filter-toggle-btn|\.filter-panel:not/);
  assert.match(tasksPage, /openFilterSheet\(\{/, 'die Filter stehen im geteilten Filterblatt');

  // [hidden] muss gegen display:flex/inline-flex gewinnen, sonst bleiben die im
  // Verlauf ausgeblendeten Controls (Suche, Filterknopf) sichtbar.
  // Ausgeblendetes im Kopf haelt die globale [hidden]-Regel (reset.css, D13; R21 S9a).
  assert.match(read('../public/styles/reset.css'), /\[hidden\]:not\(\[hidden="until-found"\]\)\s*\{\s*display:\s*none\s*!important/);
});

test('Notes follow the mobile header rule: chips inside the port, category management in the menu', () => {
  const notesPage = read('../public/pages/notes.js');
  // Die Chipreihe stand fest zwischen Kopf und Port und kostete dauerhaft 65px
  // (A8). Sie ist jetzt das erste Kind des Ports und scrollt mit weg.
  const port = notesPage.indexOf('<div class="notes-scroll page-scrollport" data-scroll-port="notes">');
  const chips = notesPage.indexOf('id="notes-filters"');
  const grid = notesPage.indexOf('<div id="notes-grid"');
  assert.ok(port > -1 && chips > port && grid > chips,
    'die Chipreihe steht nicht als erstes Kind im Scrollport');
  assert.match(notesPage, /class="notes-filters page-chip-row" id="notes-filters"/);
  // „Kategorien verwalten" ist ein Menue-Eintrag, kein Kopfknopf.
  assert.doesNotMatch(notesPage, /<button[^>]*notes-manage-categories/);
  assert.match(notesPage, /pageToolsMenuHtml\(\{ id: 'notes-tools-menu'[\s\S]{0,160}action: 'manage-categories'/);
  // Der Traeger behaelt die Klasse, an der die Shell bei Nur-lesen ausblendet.
  assert.match(notesPage, /class="notes-manage-categories[^"]*"[\s\S]{0,60}pageToolsMenuHtml/);
});

test('Tasks and Notes expose every click target as a real control', () => {
  const tasksPage = read('../public/pages/tasks.js');
  const notesPage = read('../public/pages/notes.js');

  // Filter-Chips waren <span> ohne Tastaturzugang, während Dokumente und
  // Kontakte dieselbe .filter-chip-Klasse als <button aria-pressed> rendern.
  // Seit der Kopfregel mobil stehen sie im Filterblatt - als Buttons, seit
  // D2 (2026-10-16) aus dem geteilten Baustein, den auch der Kalender nutzt.
  const filterSheet = read('../public/utils/filter-sheet.ts');
  assert.match(tasksPage, /filterChipsHtml\(/);
  assert.match(filterSheet, /export function filterChipHtml\(/);
  assert.match(filterSheet, /return `<button type="button" class="filter-chip[\s\S]{0,160}aria-pressed="\$\{active\}"/);
  assert.doesNotMatch(tasksPage, /<span[^>]*class="filter-chip/);

  // Titel öffnet die Aufgabe, Fortschrittsbalken klappt die Unteraufgaben auf,
  // Kanban-Titel öffnet die Karte — alle drei waren Divs.
  assert.match(tasksPage, /<button type="button" class="task-card__title/);
  // R24 (G2-Aufgaben-P3-2): der Stand steht als Knopf in der Metazeile.
  assert.match(tasksPage, /<button type="button" class="subtask-toggle"[\s\S]*aria-expanded=/);
  assert.match(tasksPage, /<button type="button" class="kanban-card__title/);

  // Notizkarte: der einzige Tastaturweg in die Notiz.
  assert.match(notesPage, /class="note-card__open" data-action="open"/);

  // Umschalter melden ihren Zustand nicht nur über Farbe.
  assert.match(tasksPage, /data-view="list"[\s\S]*aria-pressed=/);
  // Die Gruppierung ist eine Einfachauswahl im Blatt: radio mit aria-checked.
  assert.match(tasksPage, /role="radiogroup"[\s\S]{0,400}role="radio"[\s\S]{0,120}aria-checked="\$\{on\}"/);
});

// Re-Critique 2026-10-17 (P1), der Fehlerbildschirm: was er zeichnet, haelt test-load-error.js an `renderError()`,
// seinen Fokus ohne Rahmen test-control-cascade-pages.js. Hier bleiben die beiden Aufrufer und die Texte jeder Sprache.
test('der Seitenwechsel reicht dem Fehlerbildschirm Seitennamen und Rueckweg, der Start ohne Shell nicht', () => {
  const router = routerSource();
  assert.match(router, /renderError\(errorHost, err, \{\s*page: navCatalog\(\)\.find\(\(n\) => n\.path === route\.path\)\?\.label \?\? null,\s*home: route\.path !== '\/',\s*\}\)/);
  assert.match(router, /renderError\(document\.getElementById\('app'\), err\);/);
  for (const loc of readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'))) {
    const common = JSON.parse(read(`../public/locales/${loc}`)).common;
    assert.match(common.pageFailedTitle, /\{\{page\}\}/, loc);
    assert.ok(common.pageFailedHint && common.toOverview, loc);
  }
});

test('phase 4 locales include More active accessible label', () => {
  const localesDir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(localesDir).filter((f) => f.endsWith('.json'));

  assert.ok(files.length >= 16, 'expected at least 16 locale files');
  for (const file of files) {
    const data = JSON.parse(readFileSync(new URL(file, localesDir), 'utf8'));
    assert.equal(typeof data.nav?.moreActiveLabel, 'string', `${file}: nav.moreActiveLabel must be a string`);
    assert.match(data.nav.moreActiveLabel, /\{\{section\}\}/, `${file}: nav.moreActiveLabel must include {{section}}`);
  }
});

test('every locale resolves the grouped navigation section labels', () => {
  const localesDir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(localesDir).filter((f) => f.endsWith('.json'));
  const sectionKeys = ['sectionOverview', 'sectionPlan', 'sectionHousehold', 'sectionPeople', 'sectionFinance', 'sectionCustomModules'];

  assert.ok(files.length >= 16, 'expected at least 16 locale files');
  for (const file of files) {
    const data = JSON.parse(readFileSync(new URL(file, localesDir), 'utf8'));
    for (const key of sectionKeys) {
      assert.equal(typeof data.nav?.[key], 'string', `${file}: nav.${key} must be a string`);
      assert.ok(data.nav[key].length > 0, `${file}: nav.${key} must not be empty`);
    }
    assert.ok(!('section.household' in data.nav), `${file}: nav must not keep the flat "section.household" key (t() cannot resolve it)`);
  }
});

test('Brazilian Portuguese uses localized Help navigation copy', () => {
  const data = JSON.parse(read('../public/locales/pt.json'));

  assert.equal(data.nav?.help, 'Ajuda');
  assert.equal(data.help?.title, 'Ajuda');
  assert.doesNotMatch(JSON.stringify({ nav: data.nav, help: data.help }), /Hilfe/);
});

test('phase 7 locale files keep the de reference key set complete', () => {
  const reference = JSON.parse(readFileSync(new URL('de.json', LOCALE_DIR), 'utf8'));
  const referenceKeys = new Set(flattenLocaleKeys(reference));

  assert.ok(referenceKeys.size > 0, 'de locale should expose reference keys');
  for (const file of LOCALES) {
    const data = JSON.parse(readFileSync(new URL(file, LOCALE_DIR), 'utf8'));
    const keys = new Set(flattenLocaleKeys(data));
    // Zusaetzlich erlaubt: die Pluralvarianten der eigenen Sprache (#1473, Regel
    // in test/i18n-plural-keys.js) - `_few` in cs.json, nicht in en.json.
    const { missing, extra } = keySetDiff(referenceKeys, keys, file.replace(/\.json$/, ''));

    assert.deepEqual(missing, [], `${file} is missing locale keys`);
    assert.deepEqual(extra, [], `${file} has extra locale keys`);
  }
});

test('dark-mode token blocks stay in sync between @media and [data-theme="dark"]', () => {
  const tokens = read('../public/styles/tokens.css');

  const mediaBlock = darkSchemeBlock(tokens);
  const attrBlock = darkAttrBlock(tokens);

  assert.ok(mediaBlock, 'expected a prefers-color-scheme dark block');
  assert.ok(attrBlock, 'expected a [data-theme="dark"] block');

  const parseVars = (block) => {
    const map = new Map();
    for (const [, name, value] of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      map.set(name, value.trim());
    }
    return map;
  };

  const media = parseVars(mediaBlock[1]);
  const attr = parseVars(attrBlock[1]);

  assert.ok(media.size > 0 && attr.size > 0, 'both dark blocks must declare variables');
  const allKeys = new Set([...media.keys(), ...attr.keys()]);
  const divergent = [...allKeys].filter((k) => media.get(k) !== attr.get(k));
  assert.deepEqual(divergent, [], `dark token blocks diverge for: ${divergent.join(', ')}`);
});

/**
 * „Heute wichtig" ist seit dem HIG-Rollout (2026-08) EINE Inset-Grouped-Liste,
 * kein 2×2-Kachelraster mehr.
 *
 * Der abgelöste Guard hielt das 2×2-Glance-Raster fest: vier pastellgefüllte
 * Stat-Kacheln mit fester Mindesthöhe. Genau diese Bauart hat das Finish-Review
 * der Fundament-Phase abgeräumt - vier gerahmte Kacheln in einem gerahmten
 * Masthead waren genestete Karten, und der Hero-Metrik-Look ist der
 * Kategorie-Default, den der Kanon verweigert. Die neue Form ist Apples
 * Grouped-Liste: eine Fläche, Zeilen mit Haarlinien, getönte Icon-Kachel pro
 * Zeile, trailing Count.
 *
 * Der Guard hält jetzt die FORM fest, nicht die alte Geometrie.
 */
test('dashboard „Heute wichtig" is one inset-grouped list, not a tile grid', () => {
  const dashboard = read('../public/styles/dashboard.css');
  const gridBody = cssRuleBody(dashboard, '.today-cockpit__grid');
  const cardBody = cssRuleBody(dashboard, '\n.today-cockpit-card');
  const iconBody = cssRuleBody(dashboard, '.today-cockpit-card__icon');

  // Die GRUPPE trägt Fläche, Rundung und Schatten - genau einmal.
  //
  // DIE RUNDUNG IST EINE ROLLE, KEIN WERT. Hier stand `--radius-lg` fest
  // verdrahtet, und damit hielt der Guard eine Zahl statt seiner eigenen
  // Aussage („die Gruppe ist der gerundete Behälter, nicht die Zeile"). Als das
  // Tagesprogramm seinen Rang bekam - eine Stufe über den Widget-Karten, weil es
  // der Hauptgegenstand der Seite ist -, schlug er auf einen Wechsel an, den er
  // gar nicht bewacht. Gebunden bleibt: die Gruppe rundet über einen TOKEN, und
  // die Zeile rundet gar nicht.
  // Eine Spalte, ob als `1fr` oder als `minmax(0, 1fr)`: seit #2297 traegt sie
  // ihr Minimum ausdruecklich, damit sie nicht ueber die Karte hinaus waechst
  // (gemessen in test-dashboard-surface-browser.js).
  assert.match(gridBody, /grid-template-columns:\s*(?:1fr|minmax\(0,\s*1fr\))\s*;/, 'the group is a single column of rows, not a tile grid');
  assert.match(gridBody, /background:\s*var\(--color-surface\)/, 'the group carries one opaque surface');
  assert.match(gridBody, /border-radius:\s*var\(--radius-[a-z0-9]+\)/, 'the group is the rounded container, and it rounds via a token');
  assert.match(gridBody, /overflow:\s*hidden/, 'rows must clip to the group radius');
  assert.doesNotMatch(gridBody, /repeat\(2,/, 'the 2×2 glance grid belongs to the superseded world');

  // Die ZEILE trägt keine eigene Karte.
  assert.match(cardBody, /background:\s*transparent/, 'rows sit on the group surface, not on their own');
  assert.match(cardBody, /border:\s*none/, 'rows are separated by hairlines, never framed');
  assert.doesNotMatch(cardBody, /border-radius/, 'the row never rounds - only the group does');
  assert.match(cardBody, /min-height:\s*var\(--target-base\)/, 'row height stays tokenized against the touch target');
  assert.match(
    dashboard,
    /\.today-cockpit-card \+ \.today-cockpit-card\s*\{[^}]*border-top:\s*1px solid var\(--color-border-subtle\)/,
    'consecutive rows are divided by a hairline',
  );

  // Modul-Identität lebt im Markensiegel (Block 2): die Kachel leitet ihren
  // Tone-Akzent an den geteilten .module-seal-Baustein weiter, der Baustein
  // trägt das Tönungsrezept, und das Markup bindet beide Klassen aneinander.
  // Reißt eines der drei Glieder, ist die Kachel wieder ein Eigenbau.
  assert.match(iconBody, /--seal-accent:\s*var\(--today-card-accent\)/, 'the icon well forwards its tone accent to the seal');
  const layout = read('../public/styles/layout.css');
  // JEDE REGEL, DIE DAS SIEGEL ANSPRICHT, nicht die eine, die so heisst: seit
  // 2026-08-18 teilt es seine HAUT mit `.vivid-mark` (die Marken der
  // Modulseiten borgen sie, ohne ihre Geometrie aufzugeben), und damit steht
  // das Rezept in einer Regel mit zwei Selektoren. Ein Guard, der nur
  // `.module-seal {` sucht, faellt genau ueber diese Zusammenlegung - und
  // haette sie als Rueckbau des Volltons gemeldet, obwohl sie ihn ausweitet.
  const sealBody = [...eachRule(layout)]
    .filter((r) => r.selector.split(',').some((s) => s.trim() === '.module-seal'))
    .map((r) => r.body)
    .join('\n');
  assert.ok(sealBody, 'keine .module-seal-Regel gefunden - die Signatur greift nicht mehr');
  // DAS SIEGEL HAT EIN GESICHT, UND ES IST DER VOLLTON (2026-08-17).
  //
  // Hier stand das Toenungsrezept (16 % gegen einen parametrischen Grund
  // --seal-base) - der Guard hielt fest, was dark-chroma.mjs am selben Tag
  // widerlegt hat: eine Beimischung hellt im Dark fast nur auf, statt Farbe zu
  // tragen. Im Light war es noch schaerfer: Notizen, Dokumente und Inventar
  // teilen die Familie „records", und ihr Scheibengrund war bei 16 % bitweise
  // derselbe. Der Ton IST jetzt die Flaeche, die Tinte ist --color-ink-on-vivid.
  assert.match(sealBody, /background:[\s\S]*var\(--seal-accent\);/, 'the seal carries its module tone as the disc itself');
  assert.match(sealBody, /color:\s*var\(--color-ink-on-vivid\)/, 'the glyph is the measured ink on a vivid ground');
  // Und die Toenung kommt nicht durch die Hintertuer zurueck: --seal-base war
  // der Parameter, den NUR sie brauchte. Steht er wieder da, steht auch wieder
  // eine Mischung dahinter.
  //
  // UEBER `eachRule`, NICHT UEBER DIE QUELLE: die Begruendung des Rueckbaus
  // nennt den Namen mehrfach im Kommentar, und ein Guard, der die Datei als
  // Text liest, findet seine eigene Erklaerung und faellt darueber. Es ist
  // dieselbe Falle, die test/css-rules.js oben beschreibt.
  const sealGrounds = [];
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((f) => f.endsWith('.css'))) {
    for (const { selector, body } of eachRule(read(`../public/styles/${file}`))) {
      if (/--seal-base\s*:/.test(body)) sealGrounds.push(`${file}: ${selector}`);
      if (selector.includes('.module-seal--vivid')) sealGrounds.push(`${file}: ${selector}`);
    }
  }
  assert.deepEqual(sealGrounds, [],
    'Das Siegel hat ein Gesicht: kein --seal-base (den brauchte nur die Toenung) und '
    + 'kein --vivid (das waehlte zwischen zweien aus).\n' + sealGrounds.join('\n'));
  const dashboardJs = overviewBuildSource();
  assert.match(dashboardJs, /class="module-seal today-cockpit-card__icon"/, 'the cockpit icon well takes its form from the seal');

  // Sehr schmale Container bleiben einspaltig (Container-Query, kein Viewport-BP)
  assert.match(
    dashboard,
    /@container today-cockpit \(max-width:\s*270px\)[\s\S]*grid-template-columns:\s*1fr/,
    'very narrow cockpit container should fall back to a single column'
  );
});

/**
 * Der Speed-Dial des Dashboards ist ein Page-FAB, kein Nachbau.
 *
 * Er war der einzige FAB der App mit eigener Geometrie: `.fab-main` schrieb
 * 52px (48px am Desktop) von Hand und kannte die Touch-Stufe von `--fab-size`
 * dadurch nicht, und `.dashboard` trug seinen eigenen `padding-bottom` als
 * FAB-Freiraum. Beides ist mit dem Folgevorgang zu #634 entfallen: der Knopf
 * ist ein `.page-fab`, `adoptPageFab()` hebt ihn samt Liste aus dem Scrollport,
 * und `--fab-safe-zone` traegt den Freiraum an `.app-content` fuer alle Module
 * aus einer Quelle.
 *
 * Geprueft wird die REGEL, nicht der Klassenname: dashboard.css darf ueberhaupt
 * keine FAB-Geometrie mehr schreiben. Eine Allowlist der drei bekannten
 * Selektoren haette den vierten nicht gesehen.
 */
test('the dashboard speed dial owns no FAB geometry of its own', () => {
  const dashboard = read('../public/styles/dashboard.css');
  const live = dashboard.replace(/\/\*[\s\S]*?\*\//g, '');

  assert.doesNotMatch(live, /\.fab-container|\.fab-main/,
    'der eigene Kasten des Dashboards ist entfallen - der Dial ist eine '
    + '.page-fab-group mit einem .page-fab darin (#634)');
  for (const rule of live.match(/[^{}]*\bfab\b[^{]*\{[^}]*\}/g) ?? []) {
    assert.doesNotMatch(rule, /\b(?:width|height):\s*\d/,
      `dashboard.css schreibt wieder eine FAB-Groesse von Hand statt --fab-size:\n${rule}`);
  }
  assert.doesNotMatch(cssRuleBody(dashboard, '.dashboard'), /padding-bottom/,
    'die FAB-Reserve kommt aus --fab-safe-zone an .app-content; eine zweite '
    + 'Reserve am Modul stapelt sich zu totem Raum (Audit A1-16)');
  assert.doesNotMatch(
    dashboard,
    /@media \(max-width:\s*639px\)[\s\S]*\.dashboard-shell\s*\{[^}]*padding-bottom/,
    'the mobile shell must not stack a second FAB clearance (Audit A1-16)'
  );
});

test('calendar draws its gutter from the shared page token and compacts weekday headers', () => {
  const calendar = read('../public/styles/calendar.css');

  // Bis #577 holte der Kalender seinen Seitenrand aus einem modul-eigenen
  // `padding: var(--space-6) var(--space-8)` plus `padding-inline: var(--space-10)`
  // ab 1440px. Das machte ihn mit 1200px zum schmalsten Modul und setzte den
  // sticky Kopf 24px vom oberen Rand ab, obwohl er top:0 klebt. Der Rand kommt
  // jetzt aus derselben Quelle wie überall.
  assert.match(
    calendar,
    /#cal-body\s*\{[^}]*padding-inline:\s*var\(--page-inline-pad\)/,
    'calendar body should take its gutter from the shared --page-inline-pad',
  );
  assert.doesNotMatch(
    calendar,
    /\.calendar-page\s*\{[^}]*padding(-inline)?:\s*var\(--space-/,
    'calendar must not reintroduce a module-specific page gutter (#577)',
  );
  // Der Tageskopf ist seit R22 (D6) das geteilte Zeitraster (time-grid.css),
  // EINE Form auf jeder Breite (seit 2026-09-24): Kuerzel und Ziffer nebeneinander.
  const grid = read('../public/styles/time-grid.css');
  assert.match(cssRuleBody(grid, '.week-view__day-header'), /display:\s*flex;[\s\S]*?align-items:\s*center;[\s\S]*?justify-content:\s*center/,
    'weekday and date should sit side by side');
  assert.match(cssRuleBody(grid, '.week-view__day-num'), /width:\s*var\(--target-sm\);[\s\S]*?height:\s*var\(--target-sm\)/,
    'date markers should use the compact touch-size token');
  assert.match(calendar, /^@import url\('\/styles\/time-grid\.css'\);/m, 'calendar.css bindet das Zeitraster ein');
});

// Bis Block 2 (2026-08-10) verglich dieser Guard genau zwei Namen
// (--_module-dashboard gegen --_module-calendar) - das Kollisionspaar von
// damals. Seit den Familientoenen ist die Regel allgemein: die Modul-Akzente
// leben in --_family-*-Werten, und KEIN Familienpaar darf denselben Wert
// tragen, sonst kehrt die Kollision (zwei Violetts, zwei Teals) still zurueck.
// Dazu bezieht jedes --module-* seinen Wert aus einer Familie: ein Solo-Hex an
// einem Modul wuerde die Familienregel unterlaufen, ohne dass es ein Paar gibt.
test('module accent families stay pairwise distinct and every module draws from one', () => {
  const tokens = read('../public/styles/tokens.css');
  const rootBlock = rootBody(tokens);
  const darkBlock = darkAttrBlock(tokens);

  assert.ok(rootBlock, 'expected a :root token block');
  assert.ok(darkBlock, 'expected a [data-theme="dark"] block');

  for (const [theme, block] of [['light', rootBlock], ['dark', darkBlock[1]]]) {
    const values = parseTokenMap(block);
    const families = [...values.entries()].filter(([name]) => name.startsWith('--_family-'));
    assert.ok(
      families.length >= 9,
      `${theme}: expected the module accent families in this block, found ${families.length}`,
    );
    const seen = new Map();
    for (const [name, value] of families) {
      const v = value.toLowerCase();
      assert.ok(
        !seen.has(v),
        `${theme}: ${name} shares its value ${v} with ${seen.get(v)} - family accents must stay pairwise distinct`,
      );
      seen.set(v, name);
    }
  }

  const rootValues = parseTokenMap(rootBlock);
  for (const [name, value] of rootValues) {
    if (!name.startsWith('--module-')) continue;
    assert.match(
      value,
      /^var\(--_family-[\w-]+\)$/,
      `${name} must draw its value from a --_family-* token, got: ${value}`,
    );
  }
});

// ============================================================
// UX-Audit Mai 2026 — P2/P3 (docs/UI-UX-AUDIT-2026-05.md)
// ============================================================

const LOCALE_DIR = new URL('../public/locales/', import.meta.url);
const LOCALES = readdirSync(LOCALE_DIR).filter((f) => f.endsWith('.json'));

function flattenLocaleKeys(obj, prefix = '') {
  return Object.entries(obj).flatMap(([key, value]) => {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return flattenLocaleKeys(value, fullKey);
    }
    return [fullKey];
  });
}

// --- Kontrast-Helfer (WCAG 2.x relative luminance) ---
function parseTokenMap(block) {
  const map = new Map();
  // Kommentare zuerst entfernen: eine Prosa-Zeile wie "…gemessen gegen --color-bg:
  // 1.16:1" sieht fuer die Deklarations-Regex wie eine Zuweisung aus und
  // ueberschreibt dann den echten Token-Wert (2026-08-06 genau so passiert).
  for (const [, name, value] of block.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    map.set(name, value.trim());
  }
  return map;
}

function resolveColor(name, map) {
  let value = map.get(name);
  let guard = 0;
  while (value && /^var\(/.test(value) && guard++ < 12) {
    const ref = value.match(/^var\(\s*(--[\w-]+)\s*\)$/);
    if (!ref) break;
    value = map.get(ref[1]);
  }
  return value;
}

function hexToRgb(hex) {
  const m = String(hex).trim().match(/^#([0-9a-f]{6})$/i);
  assert.ok(m, `expected a 6-digit hex color, got: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
}

function relLum([r, g, b]) {
  const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrastRatio(a, b) {
  const l1 = relLum(hexToRgb(a));
  const l2 = relLum(hexToRgb(b));
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

function parseCssRgb(value) {
  const hex = String(value).trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) return [...hexToRgb(value), 1];

  const rgba = String(value).trim().match(/^rgba?\(([^)]+)\)$/i);
  assert.ok(rgba, `expected a hex, rgb, or rgba color, got: ${value}`);
  const parts = rgba[1].split(',').map((part) => Number(part.trim()));
  return [parts[0], parts[1], parts[2], parts[3] ?? 1];
}

function compositeColor(foreground, background) {
  const [fr, fg, fb, fa] = parseCssRgb(foreground);
  const [br, bg, bb] = parseCssRgb(background);
  const channels = [
    fr * fa + br * (1 - fa),
    fg * fa + bg * (1 - fa),
    fb * fa + bb * (1 - fa),
  ];
  return `#${channels.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

test('text/surface token pairs meet WCAG AA 4.5:1 in both themes', () => {
  const tokens = read('../public/styles/tokens.css');
  const rootBlock = rootBody(tokens);
  const darkBlock = darkAttrBlock(tokens);
  assert.ok(rootBlock, 'expected a :root token block');
  assert.ok(darkBlock, 'expected a [data-theme="dark"] block');

  const light = parseTokenMap(rootBlock);
  const dark = new Map(light);
  for (const [k, v] of parseTokenMap(darkBlock[1])) dark.set(k, v);

  // Normaltext-Paare, die laut Design AA erfüllen müssen.
  //
  // DIESE SECHS SIND EINE ZUSAGE, KEINE ABDECKUNG. Sie halten die Grundpaarung
  // der Leseflächen fest, auch wenn heute keine Regel sie zusammen deklariert -
  // ein Vertrag, gegen den jemand ein Token verschieben könnte. Was der Bestand
  // TATSÄCHLICH baut, prüft `jede Regel, die Farbe UND Untergrund setzt, haelt
  // ihr eigenes Paar` (unten, 198 Paare aus dem Stylesheet abgeleitet). Wer hier
  // ein Paar ergänzt, ergänzt einen Vertrag; wer eine Regel absichern will,
  // braucht hier nichts zu tun.
  const pairs = [
    ['--color-text-primary', '--color-surface'],
    ['--color-text-primary', '--color-bg'],
    ['--color-text-secondary', '--color-surface'],
    ['--color-text-secondary', '--color-bg'],
    ['--color-text-tertiary', '--color-bg'],
    ['--color-accent', '--color-surface'],
  ];

  for (const [theme, map] of [['light', light], ['dark', dark]]) {
    for (const [fg, bg] of pairs) {
      const fgHex = resolveColor(fg, map);
      const bgHex = resolveColor(bg, map);
      const ratio = contrastRatio(fgHex, bgHex);
      assert.ok(
        ratio >= 4.5,
        `${theme}: ${fg} (${fgHex}) on ${bg} (${bgHex}) is ${ratio.toFixed(2)}:1, below WCAG AA 4.5:1`,
      );
    }
  }
});

/* ────────────────────────────────────────────────────────────────────────────
 * Jedes Paar, das eine Regel SELBST baut - nicht sechs, die jemand aufschrieb
 *
 * Der Guard darueber prueft eine Liste von sechs Token-Paaren. Am 2026-08-08
 * lagen VIER Kontrastbefunde in der App, und keiner stand darunter:
 *
 *   .btn--danger:hover                dark  2,87:1   (--color-danger-hover)
 *   .settings-module-status--enabled  dark  1,97:1   (--color-success-hover)
 *   .settings-banner--error u. a.     light 4,45:1   (Semantik auf eigener Fuellung)
 *   .meal-type-badge--dinner          dark  4,46:1   (dieselbe Bauart, andere Familie)
 *
 * Das ist die Allowlist-Signatur, die dieses Repo bei der Kueche und beim Budget
 * schon zweimal eingeholt hat: ein Guard ueber eine Aufzaehlung deckt keine
 * Regel ab, sondern N Eintraege. Hier kommt das Paar deshalb aus dem
 * STYLESHEET - jede Regel, die Textfarbe UND Untergrund im selben Block setzt,
 * hat sich ihr Paar selbst gebaut und muss es halten. Gemessen: 198 solche
 * Regeln, und der Bestand haelt sie (die Regel meint also den Bestand - Falle 4).
 *
 * WAS ER NICHT SIEHT, UND WER ES SIEHT: eine Regel, die nur `color` setzt und
 * ihren Untergrund vom Vorfahren erbt. Das ist keine Luecke dieses Guards,
 * sondern die Frage einer anderen Ebene - Sonde 2 komponiert die Vorfahrenkette
 * im gerenderten Dokument und hat genau so die drei Settings-Befunde gefunden.
 * Uebersprungen werden ausserdem `color-mix()`-Untergruende (152 Stueck): was
 * eine Toenung ergibt, haengt an der Flaeche darunter, und die kennt nur das
 * Dokument.
 *
 * DIE ZWEI AUSNAHMEN SIND KATEGORIEN AUS DEM STANDARD, keine Einzelfaelle:
 * ein deaktiviertes Bedienelement nimmt WCAG 1.4.3 ausdruecklich aus, und ein
 * Ziel, das ein ICON traegt statt Text, faellt unter 1.4.11 mit 3:1. Wer hier
 * etwas eintraegt, nennt die Kategorie - nicht den Grund „gewachsen".
 * ──────────────────────────────────────────────────────────────────────────── */

// Selektor-Teilstring -> Kategorie. Geprueft wird gegen den Standard, nicht
// gegen eine Meinung; die Stale-Pruefung darunter haelt sie ehrlich.
const COPAIR_CATEGORY = new Map([
  ['.ydp__trigger:hover', { min: 3, why: 'Ziel traegt ein 18px-Icon, keinen Text - WCAG 1.4.11 (3:1), gemessen 3,30:1 dark' }],
]);

test('jede Regel, die Farbe UND Untergrund setzt, haelt ihr eigenes Paar', () => {
  const tokens = read('../public/styles/tokens.css');
  const rootBlock = rootBody(tokens);
  const darkBlock = darkAttrBlock(tokens);
  assert.ok(rootBlock && darkBlock, 'expected :root and [data-theme="dark"] token blocks');
  const light = parseTokenMap(rootBlock);
  const dark = new Map(light);
  for (const [k, v] of parseTokenMap(darkBlock[1])) dark.set(k, v);

  // `var(--x, fallback)` mitnehmen: `.settings-backup-card__icon` schreibt so,
  // und ein Parser, der nur `var(--x)` kennt, uebersieht die Regel still.
  const resolveValue = (value, map, depth = 0) => {
    if (!value || depth > 12) return null;
    const v = value.trim();
    const ref = v.match(/^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/);
    if (ref) return resolveValue(map.get(ref[1]) ?? ref[2], map, depth + 1);
    return /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : null;
  };
  const lastDecl = (body, prop) => {
    let found = null;
    for (const m of body.matchAll(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'g'))) found = m[1].trim();
    return found;
  };

  // Nur die Stufen, die als Textgroesse vorkommen. Ein unbekanntes Token faellt
  // auf 4.5 zurueck - strenger urteilen als noetig ist hier richtig herum.
  const SIZE_PX = {
    '--text-xs': 12, '--text-sm': 14, '--text-base': 16, '--text-lg': 18, '--text-xl': 20, '--text-2xl': 24, '--text-3xl': 30,
  };

  const styles = new URL('../public/styles/', import.meta.url);
  const files = readdirSync(styles).filter((entry) => entry.endsWith('.css') && entry !== 'tokens.css');
  const findings = [];
  const usedCategories = new Set();
  let pairs = 0;

  for (const file of files) {
    for (const rule of eachRule(readFileSync(new URL(file, styles), 'utf8'))) {
      const fgRaw = lastDecl(rule.body, 'color');
      const bgRaw = lastDecl(rule.body, 'background-color') ?? lastDecl(rule.body, 'background');
      if (!fgRaw || !bgRaw) continue;
      // Ein Verlauf hat keinen EINEN Untergrund, eine Toenung keinen ohne die
      // Flaeche darunter, und `currentColor` ist gar keine Farbe an dieser
      // Stelle. Alle drei gehoeren dem Dokument, nicht dem Stylesheet.
      if (/gradient|color-mix|transparent|currentColor|inherit|none/i.test(bgRaw)) continue;
      if (/color-mix|currentColor|inherit/i.test(fgRaw)) continue;
      pairs += 1;

      const category = [...COPAIR_CATEGORY.entries()].find(([needle]) => rule.selector.includes(needle));
      if (category) usedCategories.add(category[0]);
      const sizeToken = lastDecl(rule.body, 'font-size')?.match(/--[\w-]+/)?.[0];
      const px = sizeToken ? SIZE_PX[sizeToken] : null;
      const bold = /bold|[6-9]00/.test(lastDecl(rule.body, 'font-weight') ?? '');
      const large = px !== null && px !== undefined && (px >= 24 || (px >= 18.66 && bold));
      const min = category ? category[1].min : (large ? 3 : 4.5);
      if (min === 0) continue;

      for (const [theme, map] of [['light', light], ['dark', dark]]) {
        const fg = resolveValue(fgRaw, map);
        const bg = resolveValue(bgRaw, map);
        if (!fg || !bg) continue;
        const ratio = contrastRatio(fg, bg);
        if (ratio + 0.005 < min) {
          findings.push(
            `${theme}: ${ratio.toFixed(2)}:1 (soll ${min})  ${fg} auf ${bg}  ${file}  ${rule.selector}`
            + `${rule.at.length ? `  [${rule.at.join(' ')}]` : ''}`,
          );
        }
      }
    }
  }

  // Ein Guard, der nichts gemessen hat, darf nicht urteilen - dieselbe
  // Zusicherung wie bei den Sonden. Ohne sie waere ein kaputter Parser von
  // „alles in Ordnung" nicht zu unterscheiden.
  assert.ok(pairs >= 150,
    `Nur ${pairs} ko-deklarierte Farbpaare gefunden (gemessen: 198). Der Regelscanner `
    + 'oder die Deklarations-Suche greift nicht mehr - der Guard misst nichts, statt nichts zu finden.');

  assert.deepEqual(findings.sort(), [],
    'Regeln, die ihr eigenes Farbpaar nicht halten. Die Antwort ist fast nie ein neuer '
    + 'Sonderwert: eine Semantikfarbe auf ihrer EIGENEN blassen Fuellung nimmt die lesbare '
    + 'Stufe (`--color-<n>-ink` / `--meal-<n>-ink`, tokens.css). Wer die Fuellung stattdessen '
    + 'aufhellt, tauscht den Textkontrast gegen die Sichtbarkeit der Flaeche.');

  // Eine Kategorie fuer eine Regel, die es nicht mehr gibt, ist eine Allowlist,
  // die niemand mehr liest (dieselbe Pruefung wie bei SHAPE_EXEMPT).
  const stale = [...COPAIR_CATEGORY.keys()].filter((needle) => !usedCategories.has(needle));
  assert.deepEqual(stale, [],
    'COPAIR_CATEGORY nennt Selektoren, die in keinem Stylesheet mehr ein Farbpaar bauen.');
});

/* ────────────────────────────────────────────────────────────────────────────
 * Die Kante eines Eingabefelds haelt 3:1 (WCAG 1.4.11) - mit einem eigenen
 * Token, nicht mit der Kartenkante
 *
 * Bis #1230 zogen die Felder ihre Ruhekante aus --color-border, derselben
 * Stufe wie jede Karten- und Gruppenkante. Gerendert lag sie bei 1,26 bis
 * 1,47:1 in beiden Themes, auf allen Flaechen (Login, Modals, Settings-Blaetter,
 * Glas). Die Entscheidung (Ulas, 2026-09-15, Option A): ein eigenes
 * --color-border-control = --neutral-500, NUR fuer Feldkanten; Trennlinien und
 * Kartenkanten behalten --color-border.
 *
 * Zwei Zusagen, zwei Haelften:
 *   1. das Token haelt 3:1 gegen jeden Grund, auf dem ein Feld gemessen stand,
 *      in beiden Themes;
 *   2. keine Feldregel zieht ihre Kante noch aus der Kartenkante. Welche Regel
 *      ein Feld ist, entscheidet eine LISTE von Selektor-Fragmenten (`FIELD`:
 *      input/select/textarea, .input, .form-input, `__input`, `__select`, die
 *      Such-Huelle, die Quick-Add-Felder). Eine Liste laesst das naechste Feld
 *      ungeprueft, deshalb steht ein NETZ dahinter: jede Regel, deren letztes
 *      Glied `search`, `input`, `field`, `select` oder `textarea` im Namen
 *      traegt und ihre Kante aus --color-border* zieht, muss entweder ein Feld
 *      nach der Liste sein oder als BENANNTE Ausnahme mit Grund in
 *      `NOT_A_FIELD` stehen - sonst ist der Guard rot. Eine Ausnahme, die keine
 *      Regel mehr trifft, ist ebenfalls rot.
 *
 * Was das Netz nicht faengt: ein Feld ohne eines dieser Woerter im Namen. Der
 * bewusst ausgenommene `.event-icon-picker__trigger` (ein Knopf, der einen
 * Icon-Waehler oeffnet) traegt keins und liegt deshalb ausserhalb - ein
 * Knopf identifiziert sich ueber Glyphe und Beschriftung, nicht ueber die
 * Kante (WCAG 1.4.11 verlangt die Grenze nur, wo sie das Bedienelement
 * erkennbar macht).
 * ──────────────────────────────────────────────────────────────────────────── */
// Was ein Eingabefeld ist, am LETZTEN Glied eines Selektors: die Elemente
// selbst, die zwei Feldklassen, `__input`/`__select`, die Such-Huelle und die
// Quick-Add-Felder. Auf Modulebene, weil zwei Guards es lesen (die Feldkante
// hier, das gesperrte Feld weiter unten) - zwei Muster fuer dieselbe Frage
// laufen auseinander, und das engere wird blind.
const FIELD_SELECTOR = /(?:^|[\s>+~])(?:input|select|textarea)(?![\w-])|\.(?:input|form-input)(?![\w-])|__input(?![\w-])|search__control(?![\w-])|quick-add__(?:qty|cat)(?![\w-])|__select(?![\w-])/;

test('Feldkanten tragen --color-border-control und halten 3:1 auf jedem Feldgrund', () => {
  const { light, dark } = themeTokenMaps();
  // Die Gruende, auf denen ein Feld in der Messung stand: Karte/Modal/Login
  // (surface, surface-work), Settings-Blatt (surface-raised), Modal-Feldgrund
  // (surface-2) und die Buehne (bg).
  const GROUNDS = ['--color-surface', '--color-surface-work', '--color-surface-raised', '--color-surface-2', '--color-bg'];
  const tokenFindings = [];
  for (const [theme, map] of [['light', light], ['dark', dark]]) {
    const edge = resolveColor('--color-border-control', map);
    assert.ok(/^#[0-9a-f]{6}$/i.test(edge ?? ''), `${theme}: --color-border-control loest nicht auf eine Hex-Farbe auf (${edge})`);
    for (const ground of GROUNDS) {
      const bg = resolveColor(ground, map);
      assert.ok(/^#[0-9a-f]{6}$/i.test(bg ?? ''), `${theme}: ${ground} loest nicht auf eine Hex-Farbe auf (${bg})`);
      const ratio = contrastRatio(edge, bg);
      if (ratio + 0.005 < 3) tokenFindings.push(`${theme}: ${edge} auf ${ground} (${bg}) ${ratio.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(tokenFindings, [], 'Die Feldkante unterschreitet 3:1 (WCAG 1.4.11) auf einem Grund, auf dem Felder stehen.');

  const FIELD = FIELD_SELECTOR;
  const NOT_A_TEXT_FIELD = /\[type="?(?:checkbox|radio|range|color|file|hidden)"?\]|::|:focus|:hover|:disabled|\[disabled\]|is-invalid|--invalid|--error/;
  // Das Netz: Feldwoerter im Namen des letzten Glieds. Jede Regel, die es
  // faengt und die keine Feldregel nach `FIELD` ist, braucht einen Eintrag
  // hier - mit dem Grund, warum sie kein Eingabefeld ist.
  const FIELD_WORD = /search|input|field|select|textarea/i;
  const NOT_A_FIELD = new Map([
    // R21 S9a: die Fusszeile der Tastenhinweise unter der Palette; ihre
    // Haarlinie trennt sie von den Treffern, sie ist kein Feld.
    ['.search-overlay__hints', 'Tastenhinweise der Palette (R21); Trennlinie ueber der Fusszeile, kein Feld'],
    // `.more-sheet__search` stand hier bis 2026-09-26: seit dem Komponenten-
    // Kanon traegt der Knopf die gefuellte Kapsel des EINEN Suchfelds, in Ruhe
    // ohne Kante und im Hover mit --color-border-control - keine Kartenkante mehr.
    // `.cal-search` stand hier bis D1 (2026-10-16): die aufgedeckte Leiste der
    // Kalendersuche ist entfallen, das Feld steht im Kopf.
    // Die Icon-Form der Kopfsuche (D1): ohne Fokus und ohne Begriff ist die
    // Huelle ein Knopf in der Kopf-Icon-Haut (Ring wie `.btn--secondary`), das
    // Feld darin traegt weder Kante noch Grund. Mit Fokus wird sie wieder Feld.
    ['.page-toolbar .page-search:not(.page-search--field):not(:focus-within):not(:has(input:not(:placeholder-shown)))', 'Icon-Form der Kopfsuche; ein Knopf in der Kopf-Icon-Haut, kein Feld (ausser --field, R19)'],
    ['.section-toolbar .page-search:not(:focus-within):not(:has(input:not(:placeholder-shown)))', 'Icon-Form der Abschnittssuche; derselbe Knopf'],
    // R21 S7 (D9): die kompakte eine Kopfzeile des Kalenders ab 1024px nimmt
    // dieselbe Icon-Form (calendar.css, `cal-toolbar--compact`).
    ['.page-toolbar.cal-toolbar--compact .page-toolbar__tools > label.page-search:not(:focus-within):not(:has(input:not(:placeholder-shown)))', 'Icon-Form der Kalendersuche in der kompakten Kopfzeile; derselbe Knopf'],
    // Ihr Rueckfall ohne `:has()` (R22-F): Stand "Begriff steht" als Klasse.
    ['.page-toolbar.cal-toolbar--compact .page-toolbar__tools > label.page-search:not(:focus-within):not(.is-filled)', 'Icon-Form der Kalendersuche ohne :has(); derselbe Knopf'],
    ['.search-overlay__header', 'Kopf des Such-Overlays; Trennlinie zur Trefferliste'],
    // `.search-overlay__panel` stand hier bis R18 (2026-10-07): die Palette traegt
    // seither die Glaskante der schwebenden Flaechen (--glass-border), keine
    // Kartenkante mehr.
    ['.search-result + .search-result', 'Trennlinie zwischen zwei Treffern'],
    // `.search-scope` stand hier bis R22 (D16): die Kacheln der leeren Palette
    // sind Zeilen geworden.
    ['.rrule-fields', 'Gruppe der Wiederholungsfelder; Gruppenkante, die Felder darin tragen ihre eigene'],
    ['.schedule-day-row-fields', 'Gruppe der Felder eines Wochentags; linke Gruppenlinie'],
    ['.note-category-selection', 'Chip der gewaehlten Notiz-Kategorie; Knopf, kein Feld'],
    // Ein Feld, aber kein BEDIENBARES: WCAG 1.4.11 verlangt die 3:1 fuer die
    // Grenze eines aktiven Bedienelements und nimmt deaktivierte aus. Die
    // Kartenkante ist hier die Aussage (2026-10-08, "ein gesperrtes Feld sieht
    // gesperrt aus"). Genau diese zwei Selektoren, kein Muster: ein gesperrter
    // Modul-Skin mit Kartenkante faellt weiter auf.
    ['.input:disabled', 'gesperrtes Feld; 1.4.11 nimmt deaktivierte Bedienelemente aus, die ruhige Kante zeigt die Sperre'],
    ['.form-input:disabled', 'gesperrtes Feld; 1.4.11 nimmt deaktivierte Bedienelemente aus, die ruhige Kante zeigt die Sperre'],
  ]);
  const styles = new URL('../public/styles/', import.meta.url);
  const offenders = [];
  const unnamed = [];
  const usedExceptions = new Set();
  const controlEdges = new Set();
  for (const file of readdirSync(styles).filter((entry) => entry.endsWith('.css') && entry !== 'tokens.css')) {
    for (const rule of eachRule(readFileSync(new URL(file, styles), 'utf8'))) {
      const parts = rule.selector.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
      const lastOf = (s) => s.split(/\s+|>|\+|~/).filter(Boolean).pop() ?? '';
      const fieldParts = parts.filter((s) => FIELD.test(` ${lastOf(s)}`) && !NOT_A_TEXT_FIELD.test(lastOf(s)));
      const edges = [...rule.body.matchAll(/(?:^|;)\s*border(?:-color|-top|-bottom|-left|-right)?\s*:\s*([^;]+)/g)].map((m) => m[1]);
      const cardEdge = edges.some((v) => /var\(\s*--color-border(?:-subtle|-strong)?\s*[,)]/.test(v));
      if (fieldParts.length) {
        if (edges.some((v) => /var\(\s*--color-border-control\s*\)/.test(v))) fieldParts.forEach((part) => controlEdges.add(`${file} ${part}`));
        if (cardEdge) offenders.push(`${file}: ${fieldParts.join(', ')}${rule.at.length ? `  [${rule.at.join(' ')}]` : ''}`);
      }
      if (!cardEdge) continue;
      for (const part of parts) {
        if (fieldParts.includes(part) || !FIELD_WORD.test(lastOf(part))) continue;
        if (NOT_A_FIELD.has(part)) usedExceptions.add(part);
        else unnamed.push(`${file}: ${part}${rule.at.length ? `  [${rule.at.join(' ')}]` : ''}`);
      }
    }
  }
  // Die Probe, dass der Scan greift, ist das kanonische Feld selbst - keine
  // Mindestzahl. Bis 2026-09-26 stand hier `>= 10`; der Komponenten-Kanon
  // loeschte eigene Suchfeld-Regeln (Abos, Ausgleich), die Zahl sank zu Recht,
  // und ein Literal haette jede weitere Konsolidierung rot gemacht.
  assert.ok(controlEdges.has('layout.css .form-input'),
    `Die Feldregel .form-input (layout.css) mit --color-border-control wurde nicht gefunden - der Selektor-Scan greift nicht mehr, der Guard misst nichts. Gefunden: ${[...controlEdges].join(', ')}`);
  assert.deepEqual(offenders, [],
    'Feldregeln, die ihre Ruhekante aus der Kartenkante ziehen (--color-border*). Ein Eingabefeld nimmt '
    + '--color-border-control (3:1, WCAG 1.4.11); --color-border bleibt Trennlinien und Kartenkanten.');
  assert.deepEqual(unnamed, [],
    'Eine Regel mit Feldwort im Namen (search/input/field/select/textarea) zieht ihre Kante aus --color-border*, '
    + 'ist aber weder ein Feld nach FIELD noch eine benannte Ausnahme in NOT_A_FIELD. Ist es ein Eingabefeld: '
    + '--color-border-control. Ist es keins: in NOT_A_FIELD eintragen, mit Grund.');
  const staleExceptions = [...NOT_A_FIELD.keys()].filter((key) => !usedExceptions.has(key));
  assert.deepEqual(staleExceptions, [],
    'NOT_A_FIELD nennt Selektoren, die keine Regel mit Kartenkante mehr treffen - Eintrag entfernen.');
});

/* ────────────────────────────────────────────────────────────────────────────
 * Die ausgeschaltete Schalterbahn haelt 3:1 (#1572)
 *
 * Die `.toggle`-Bahn stand im Aus-Zustand auf --neutral-300: gerendert 1,65:1
 * auf Weiss und 1,46:1 auf dem dunklen -raised. Ein Schalter, der aus war,
 * verschwand in seiner Zeile - WCAG 1.4.11 verlangt fuer die Grenze eines
 * Bedienelements 3:1. Die Bahn selbst ist die Grenze (randlose Kapsel), also
 * misst der Guard ihre Fuellung.
 *
 * Abgeleitet, nicht behauptet: Bahn- und Knopffarbe liest er aus den Regeln
 * (`.toggle__track` und sein `::after`), nicht aus einem Token-Namen, und
 * rechnet sie gegen jede Flaeche, auf der ein Schalter steht - Karte, Modal,
 * Settings-Blatt (-work, -raised), Modal-Feldgrund (-2), Buehne, erhoehte
 * Flaeche und die Zeile im Hover (`.toggle-row:hover` wechselt auf
 * --color-surface-hover, erhoeht auf -elevated-hover). Dazu der Knopf gegen
 * die Bahn: im Aus-Zustand traegt er den Zustand, eine Bahn in Knopffarbe
 * liesse die Position nicht erkennen. Beide Dark-Bloecke, weil beide gelten.
 * ──────────────────────────────────────────────────────────────────────────── */
test('die ausgeschaltete Schalterbahn haelt 3:1 auf jeder Flaeche, auf der ein Schalter steht', () => {
  const { light, dark } = themeTokenMaps();
  const scheme = darkSchemeBlock(read('../public/styles/tokens.css'));
  assert.ok(scheme, 'prefers-color-scheme-Dark-Block in tokens.css nicht gefunden');
  const darkScheme = new Map(light);
  for (const [k, v] of parseTokenMap(scheme[1])) darkScheme.set(k, v);

  const styles = new URL('../public/styles/', import.meta.url);
  const rules = readdirSync(styles)
    .filter((entry) => entry.endsWith('.css') && entry !== 'tokens.css')
    .flatMap((file) => [...eachRule(readFileSync(new URL(file, styles), 'utf8'))].map((rule) => ({ ...rule, file })));
  const background = (body) => {
    let found = null;
    for (const m of body.matchAll(/(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/g)) found = m[1].trim();
    return found;
  };
  const tokenOf = (value) => String(value ?? '').match(/^var\(\s*(--[\w-]+)\s*\)$/)?.[1] ?? null;

  // Die Bahn im Ruhezustand: jede Regel, deren Glied auf `.toggle__track` endet,
  // ohne :checked (an) und ohne :disabled (von 1.4.11 ausgenommen).
  const offTrack = rules.flatMap(({ selector, body, file }) => selector.split(',')
    .map((part) => part.trim())
    .filter((part) => /\.toggle__track$/.test(part) && !/:checked|:disabled/.test(part))
    .map((part) => ({ part, file, value: background(body) })))
    .filter(({ value }) => value);
  assert.ok(offTrack.some(({ part, file }) => part === '.toggle__track' && file === 'layout.css'),
    `Die Basisregel .toggle__track (layout.css) mit Hintergrund wurde nicht gefunden - der Guard misst nichts. Gefunden: ${offTrack.map(({ file, part }) => `${file} ${part}`).join(', ')}`);
  const knob = rules.find(({ selector, file }) => file === 'layout.css' && selector.trim() === '.toggle__track::after');
  const knobToken = tokenOf(knob && background(knob.body));
  assert.ok(knobToken, 'Der Knopf (.toggle__track::after, layout.css) setzt keinen Token-Hintergrund - der Guard misst nichts.');

  const GROUNDS = [
    '--color-surface', '--color-surface-work', '--color-surface-raised', '--color-surface-2', '--color-bg',
    '--color-surface-elevated', '--color-surface-hover', '--color-surface-elevated-hover',
  ];
  const findings = [];
  for (const { part, file, value } of offTrack) {
    const token = tokenOf(value);
    if (!token) { findings.push(`${file} ${part}: Bahn ohne Token (${value})`); continue; }
    for (const [theme, map] of [['light', light], ['dark [data-theme]', dark], ['dark prefers-color-scheme', darkScheme]]) {
      const track = resolveColor(token, map);
      if (!/^#[0-9a-f]{6}$/i.test(track ?? '')) { findings.push(`${theme}: ${token} loest nicht auf eine Hex-Farbe auf (${track})`); continue; }
      for (const ground of GROUNDS) {
        const bg = resolveColor(ground, map);
        assert.ok(/^#[0-9a-f]{6}$/i.test(bg ?? ''), `${theme}: ${ground} loest nicht auf eine Hex-Farbe auf (${bg})`);
        const ratio = contrastRatio(track, bg);
        if (ratio + 0.005 < 3) findings.push(`${theme}: ${file} ${part} ${token} (${track}) auf ${ground} (${bg}) ${ratio.toFixed(2)}:1`);
      }
      const knobHex = resolveColor(knobToken, map);
      const knobRatio = contrastRatio(knobHex, track);
      if (knobRatio + 0.005 < 3) findings.push(`${theme}: Knopf ${knobToken} (${knobHex}) auf ${token} (${track}) ${knobRatio.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(findings, [],
    'Die ausgeschaltete Schalterbahn unterschreitet 3:1 (WCAG 1.4.11) - gegen eine Flaeche, auf der Schalter stehen, oder gegen ihren Knopf. '
    + 'Die Bahn traegt --color-switch-off (tokens.css, #1572).');
});

/* ────────────────────────────────────────────────────────────────────────────
 * R18: Dark invertiert nicht - Knopf und Daumen sind die HELLERE Flaeche
 *
 * Zwei Bauteile trugen `--color-surface` als "das Helle obenauf". Hell stimmt
 * das (Weiss), dunkel ist --color-surface die Stufe UNTER Bahn und Schiene:
 * der Schalterknopf stand als dunkler Punkt auf heller Bahn, der gewaehlte
 * Segmentdaumen als Mulde in seiner Bahn (Bahn rgb(55,51,46), Daumen
 * rgb(43,40,37)). Der 3:1-Guard darueber sah nichts davon - ein dunkler Knopf
 * auf heller Bahn haelt 3:1 genauso wie ein heller.
 *
 * Gemessen wird deshalb die RICHTUNG: in jedem Theme ist der Knopf heller als
 * seine Bahn (aus UND an), der Daumen heller als die Bahn, in der er liegt,
 * und was darauf steht, haelt seinen Kontrast.
 * ──────────────────────────────────────────────────────────────────────────── */
function r18ThemeMaps() {
  const { light, dark } = themeTokenMaps();
  const scheme = darkSchemeBlock(read('../public/styles/tokens.css'));
  assert.ok(scheme, 'prefers-color-scheme-Dark-Block in tokens.css nicht gefunden');
  const darkScheme = new Map(light);
  for (const [k, v] of parseTokenMap(scheme[1])) darkScheme.set(k, v);
  return [['light', light], ['dark [data-theme]', dark], ['dark prefers-color-scheme', darkScheme]];
}

const r18Lum = (hex) => relLum(hexToRgb(hex));

test('R18: der Schalterknopf ist in jedem Theme heller als seine Bahn - aus und an', () => {
  const rules = [...eachRule(read('../public/styles/layout.css'))];
  const bg = (selector) => {
    // Forced Colors zaehlt nicht: dort stehen Systemfarben statt der Theme-Tokens.
    const rule = rules.filter((r) => r.selector.trim() === selector && /background(?:-color)?\s*:/.test(r.body)
      && !r.at.some((at) => /forced-colors/.test(at))).pop();
    assert.ok(rule, `Regel ${selector} mit Hintergrund nicht gefunden - der Guard misst nichts`);
    const token = rule.body.match(/background(?:-color)?\s*:\s*var\(\s*(--[\w-]+)\s*\)/)?.[1];
    assert.ok(token, `${selector} setzt keinen Token-Hintergrund`);
    return token;
  };
  const knob = bg('.toggle__track::after');
  const tracks = { aus: bg('.toggle__track'), an: bg('.toggle input:checked + .toggle__track') };

  const findings = [];
  for (const [theme, map] of r18ThemeMaps()) {
    const knobHex = resolveColor(knob, map);
    assert.match(knobHex ?? '', /^#[0-9a-f]{6}$/i, `${theme}: ${knob} loest nicht auf eine Hex-Farbe auf`);
    for (const [state, token] of Object.entries(tracks)) {
      const trackHex = resolveColor(token, map);
      assert.match(trackHex ?? '', /^#[0-9a-f]{6}$/i, `${theme}: ${token} loest nicht auf eine Hex-Farbe auf`);
      if (r18Lum(knobHex) <= r18Lum(trackHex)) {
        findings.push(`${theme}, ${state}: Knopf ${knob} (${knobHex}) ist dunkler als die Bahn ${token} (${trackHex})`);
      }
      const ratio = contrastRatio(knobHex, trackHex);
      if (ratio + 0.005 < 3) findings.push(`${theme}, ${state}: Knopf ${knobHex} auf ${trackHex} ${ratio.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(findings, []);
});

test('R18: der Segmentdaumen ist in jedem Theme heller als seine Bahn, und die Modulton-Tinte haelt AA', () => {
  // Die Bahnen, in denen ein Daumen liegt: jede Regel, die einem Traeger eines
  // `--seg-active-bg`-Kinds eine Flaeche gibt, fuehrt eines dieser beiden Tokens
  // (.group-toggle, .segmented, die Sub-Tab-Leiste).
  const TRACKS = ['--color-fill-well', '--color-surface-3'];
  const findings = [];
  let inks = 0;
  for (const [theme, map] of r18ThemeMaps()) {
    const thumb = resolveColor('--seg-active-bg', map);
    assert.match(thumb ?? '', /^#[0-9a-f]{6}$/i, `${theme}: --seg-active-bg loest nicht auf eine Hex-Farbe auf (${thumb})`);
    for (const token of TRACKS) {
      const track = resolveColor(token, map);
      assert.match(track ?? '', /^#[0-9a-f]{6}$/i, `${theme}: ${token} loest nicht auf`);
      if (r18Lum(thumb) <= r18Lum(track)) findings.push(`${theme}: Daumen ${thumb} ist nicht heller als die Bahn ${token} (${track})`);
    }
    // Die Tinte des aktiven Segments, wie sie an jeder Fundstelle steht:
    // color-mix(in srgb, <Modulton> var(--tint-ink), var(--color-text-primary)).
    const share = parseFloat(resolveColor('--tint-ink', map)) / 100;
    assert.ok(share > 0 && share <= 1, `${theme}: --tint-ink ist kein Prozentwert`);
    const text = hexToRgb(resolveColor('--color-text-primary', map));
    for (const name of [...map.keys()].filter((k) => /^--_family-[\w-]+$/.test(k))) {
      const tone = hexToRgb(resolveColor(name, map));
      const ink = `#${tone.map((v, i) => Math.round(v * share + text[i] * (1 - share)).toString(16).padStart(2, '0')).join('')}`;
      const ratio = contrastRatio(ink, thumb);
      inks += 1;
      if (ratio + 0.005 < 4.5) findings.push(`${theme}: Tinte ${name} (${ink}) auf dem Daumen ${thumb} ${ratio.toFixed(2)}:1`);
    }
  }
  assert.ok(inks >= 27, `Reichweite: ${inks} Tinten gemessen (neun Familien, drei Theme-Bloecke)`);
  assert.deepEqual(findings, []);
});

// R23 (Critique G6-1, WCAG 1.4.11): heller als die Bahn reicht nicht - der
// Daumen lag dunkel bei 1,19:1, die Grenze des gewaehlten Segments war keine
// Grafik. Dunkel zeichnet ein 1px-Innenring die Form; er muss gegen jede Bahn
// 3:1 halten, und der Schatten des Daumens muss ihn tragen.
test('R23: der Segmentdaumen hat in jedem Theme eine 3:1-Kante gegen seine Bahn (WCAG 1.4.11)', () => {
  const TRACKS = ['--color-fill-well', '--color-surface-3'];
  const tokens = read('../public/styles/tokens.css');
  const rootShadow = tokens.match(/^\s*--seg-active-shadow\s*:\s*([^;]+);/m)?.[1] ?? '';
  assert.match(rootShadow, /inset 0 0 0 1px var\(--_seg-active-ring\)/, '--seg-active-shadow traegt den Ring');
  const findings = [];
  // Seit R23 S11 auch hell: der Schatten zeichnet die Form dort nur optisch.
  let themes = 0;
  for (const [theme, map] of r18ThemeMaps()) {
    themes += 1;
    const ring = resolveColor('--_seg-active-ring', map);
    if (!/^#[0-9a-f]{6}$/i.test(ring ?? '')) { findings.push(`${theme}: --_seg-active-ring ist keine Hex-Farbe (${ring})`); continue; }
    for (const token of TRACKS) {
      const track = resolveColor(token, map);
      const ratio = contrastRatio(ring, track);
      if (ratio + 0.005 < 3) findings.push(`${theme}: Kante ${ring} auf ${token} (${track}) ${ratio.toFixed(2)}:1`);
    }
  }
  assert.equal(themes, 3, 'hell und beide Dark-Bloecke gemessen');
  assert.deepEqual(findings, []);
});

/* ────────────────────────────────────────────────────────────────────────────
 * Der Schalterknopf spiegelt in RTL (#1572)
 *
 * In `ar` und `fa` setzt die App `dir=rtl`. Apple (und jede RTL-Plattform)
 * spiegelt den Schalter: "an" steht auf der fuehrenden Seite, in RTL also
 * links. Die App liess den Knopf physisch rechts einrasten (`left: 3px`,
 * `translateX(18px)`), der Installer spiegelt seit #1571 - zwei Schalter,
 * zwei Richtungen.
 *
 * Zwei Haelften, beide ueber den Regelscanner:
 *   1. keine Knopfregel setzt `left`/`right` - die Ruhelage ist logisch
 *      (`inset-inline-start`), und mindestens eine Knopfregel setzt sie;
 *   2. jede Knopfregel mit `translateX(N)` hat im selben At-Kontext ihr
 *      `[dir="rtl"]`-Gegenstueck mit `translateX(-N)` - translateX kennt
 *      keine Schreibrichtung, sonst liefe der Knopf in RTL aus der Bahn.
 * ──────────────────────────────────────────────────────────────────────────── */
test('der Schalterknopf spiegelt in RTL: an steht auf der fuehrenden Seite', () => {
  const styles = new URL('../public/styles/', import.meta.url);
  const RTL = /\[dir="rtl"\]\s*/g;
  const KNOB = /\.toggle__track::after$/;
  const physical = [];
  const logical = [];
  const moves = [];
  const rtlMoves = new Map();

  for (const file of readdirSync(styles).filter((n) => n.endsWith('.css'))) {
    for (const { selector, body, at } of eachRule(read(`../public/styles/${file}`))) {
      const parts = selector.split(',').map((part) => part.trim()).filter((part) => KNOB.test(part));
      if (!parts.length) continue;
      const shift = body.match(/(?:^|;)\s*transform\s*:\s*translateX\(\s*(-?[\d.]+)px\s*\)/)?.[1];
      for (const part of parts) {
        const isRtl = RTL.test(part);
        RTL.lastIndex = 0;
        if (/(?:^|;)\s*(?:left|right)\s*:/.test(body)) physical.push(`${file} {${part}}`);
        if (/(?:^|;)\s*inset-inline-start\s*:/.test(body)) logical.push(`${file} {${part}}`);
        if (shift === undefined) continue;
        const key = `${file}||${at.join(' | ')}||${part.replace(RTL, '').trim()}`;
        if (isRtl) rtlMoves.set(key, Number(shift));
        else moves.push({ key, file, part, shift: Number(shift) });
      }
    }
  }

  // Reichweite vor dem Urteil - ohne Fundstellen prueft die Zusicherung nichts.
  assert.ok(moves.length >= 1, `erwartet: eine Knopfregel mit translateX, gefunden: ${moves.length}`);
  assert.deepEqual(physical, [],
    'Der Schalterknopf steht physisch (left/right) - in RTL bleibt er rechts. Ruhelage per inset-inline-start.');
  assert.ok(logical.length >= 1, 'Keine Knopfregel setzt inset-inline-start - die Ruhelage folgt der Schreibrichtung nicht.');
  const unmirrored = moves
    .filter(({ key, shift }) => rtlMoves.get(key) !== -shift)
    .map(({ file, part, shift, key }) => `${file} {${part}}: translateX(${shift}px), RTL-Gegenstueck ${rtlMoves.has(key) ? `translateX(${rtlMoves.get(key)}px)` : 'fehlt'}`);
  assert.deepEqual(unmirrored, [],
    'Der Weg des Schalterknopfs braucht in RTL das umgekehrte Vorzeichen ([dir="rtl"] ... translateX(-N)), sonst rastet "an" auf der falschen Seite ein.');
});

/* ────────────────────────────────────────────────────────────────────────────
 * Das Etikett einer Listenzeile haelt 4.5:1 auch in jedem Zustand, der es
 * zuruecknimmt - gerechnet mit der Deckung, nicht nur mit der Farbe
 *
 * Der Farbpaar-Guard sieht `opacity` nicht: `.shopping-item--checked
 * .list-row__tag` setzte nur `opacity: 0.6` und keine Farbe, baute also kein
 * Paar und fiel durch jede Regel. Gerendert stand das Etikett eines
 * abgehakten Postens bei 2,58:1 (light) und 3,71:1 (dark) auf seiner eigenen
 * Pille (Kontrastmessung nach dem HIG-Redesign, 2026-09-15). Abgehakt ist ein
 * Zustand, kein deaktiviertes Bedienelement - die Zeile laesst sich wieder
 * aufmachen, die WCAG-Ausnahme fuer Deaktiviertes greift nicht. Dieselbe Zeile
 * hat die Frage fuer `.item-meta` schon beantwortet: zurueckgenommen ueber
 * --color-text-tertiary, nicht ueber Deckung.
 *
 * Gerechnet wird der Untergrund der Basisregel (die Pille), die Farbe der
 * Zustandsregel oder ersatzweise der Basis und die Deckung der Zustandsregel.
 * Die Deckung der ganzen Zeile gehoert nicht hierher: `.shopping-item--checked`
 * dimmt seit #1230 gar nicht mehr ueber opacity (entschieden, Ulas
 * 2026-09-15), und das halten "die abgehakte Einkaufszeile nimmt sich ueber
 * Textfarben zurueck" und "zurueckgenommene Karten und Zeilen" weiter unten.
 * ──────────────────────────────────────────────────────────────────────────── */
test('das Etikett einer Listenzeile haelt 4.5:1 in jedem Zustand, der es zuruecknimmt', () => {
  const { light, dark } = themeTokenMaps();
  const resolveHex = (value, map) => {
    const ref = String(value ?? '').trim().match(/^var\(\s*(--[\w-]+)\s*\)$/);
    const hex = ref ? resolveColor(ref[1], map) : String(value ?? '').trim();
    return /^#[0-9a-f]{6}$/i.test(hex ?? '') ? hex : null;
  };
  const declOf = (body, prop) => {
    let found = null;
    for (const m of body.matchAll(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'g'))) found = m[1].trim();
    return found;
  };

  const styles = new URL('../public/styles/', import.meta.url);
  const rules = readdirSync(styles)
    .filter((entry) => entry.endsWith('.css') && entry !== 'tokens.css')
    .flatMap((file) => [...eachRule(readFileSync(new URL(file, styles), 'utf8'))].map((rule) => ({ ...rule, file })));

  // Seit R24 ist die Pille das geteilte Etikett `.tag` (list-row.css); der
  // Einkauf setzt `tag list-row__tag`, die Zustandsregel greift am `.tag`.
  const base = rules.find((rule) => rule.selector.trim() === '.tag');
  assert.ok(base, 'Keine Basisregel `.tag` gefunden - der Guard misst nichts.');
  const baseColor = declOf(base.body, 'color');
  const baseBg = declOf(base.body, 'background-color') ?? declOf(base.body, 'background');

  const states = rules.filter((rule) => rule !== base
    && /\.tag\s*$/.test(rule.selector.trim())
    && (declOf(rule.body, 'opacity') !== null || declOf(rule.body, 'color') !== null));
  assert.ok(states.some((rule) => rule.selector.includes('--checked')),
    'Die Zustandsregel des abgehakten Postens (`…--checked .tag`) fehlt - '
    + 'umbenannt? Dann prueft dieser Guard seit dem Umbenennen nichts mehr.');

  const findings = [];
  for (const rule of states) {
    const opacity = Number(declOf(rule.body, 'opacity') ?? 1);
    for (const [theme, map] of [['light', light], ['dark', dark]]) {
      const fg = resolveHex(declOf(rule.body, 'color') ?? baseColor, map);
      const bg = resolveHex(baseBg, map);
      assert.ok(fg && bg, `${theme}: Farbe oder Pille von ${rule.selector} laesst sich nicht aufloesen`);
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(fg.slice(i, i + 2), 16));
      const ratio = contrastRatio(compositeColor(`rgba(${r}, ${g}, ${b}, ${opacity})`, bg), bg);
      if (ratio + 0.005 < 4.5) {
        findings.push(`${theme}: ${ratio.toFixed(2)}:1  ${fg} x ${opacity} auf ${bg}  ${rule.file}  ${rule.selector.trim()}`);
      }
    }
  }
  assert.deepEqual(findings, [],
    'Ein Zustand nimmt das Etikett unter 4.5:1 zurueck. Zuruecknehmen ueber die Farbe '
    + '(--color-text-tertiary), nicht ueber opacity - die Deckung multipliziert den Kontrast mit herunter.');
});

/* ────────────────────────────────────────────────────────────────────────────
 * Die abgehakte Einkaufszeile nimmt sich ueber Textfarben zurueck, nicht ueber
 * die Deckung (#1230)
 *
 * `.shopping-item--checked { opacity: 0.45 }` griff nur unter
 * prefers-reduced-motion, weil stagger() sonst ein Inline-`opacity: 1`
 * hinterliess. Genau diese Menschen sahen Name und Menge bei 1,99:1 (light)
 * und 2,51:1 (dark). Seit stagger() aufraeumt, gaelte die Deckung fuer alle.
 * Zwei Zusagen: keine Regel des Zustands dimmt ueber opacity, und jede
 * Textfarbe, die er setzt, haelt 4.5:1 auf den Gruenden der Zeile.
 * ──────────────────────────────────────────────────────────────────────────── */
test('die abgehakte Einkaufszeile nimmt sich ueber Textfarben zurueck, nicht ueber opacity', () => {
  const { light, dark } = themeTokenMaps();
  const styles = new URL('../public/styles/', import.meta.url);
  const stateRules = readdirSync(styles)
    .filter((entry) => entry.endsWith('.css') && entry !== 'tokens.css')
    .flatMap((file) => [...eachRule(readFileSync(new URL(file, styles), 'utf8'))].map((rule) => ({ ...rule, file })))
    .filter((rule) => rule.selector.split(',').some((part) => /\.shopping-item--checked(?![\w-])/.test(part)));
  assert.ok(stateRules.length >= 2,
    `Nur ${stateRules.length} Regeln fuer .shopping-item--checked gefunden - umbenannt? Dann prueft dieser Guard nichts mehr.`);

  const dimmed = stateRules.filter((rule) => {
    let value = null;
    for (const m of rule.body.matchAll(/(?:^|;)\s*opacity\s*:\s*([0-9.]+)/g)) value = Number(m[1]);
    return value !== null && value < 1;
  }).map((rule) => `${rule.file}: ${rule.selector.trim()}`);
  assert.deepEqual(dimmed, [],
    'Der abgehakte Posten dimmt ueber opacity. Die Deckung multipliziert den Kontrast jedes Textes der Zeile mit '
    + 'herunter - zuruecknehmen ueber --color-text-secondary/-tertiary.');

  const findings = [];
  let colors = 0;
  for (const rule of stateRules) {
    const decl = [...rule.body.matchAll(/(?:^|;)\s*color\s*:\s*var\(\s*(--[\w-]+)\s*\)/g)].pop();
    if (!decl) continue;
    colors += 1;
    for (const [theme, map] of [['light', light], ['dark', dark]]) {
      const fg = resolveColor(decl[1], map);
      for (const ground of ['--color-surface', '--color-surface-2']) {
        const bg = resolveColor(ground, map);
        const ratio = contrastRatio(fg, bg);
        if (ratio + 0.005 < 4.5) findings.push(`${theme}: ${ratio.toFixed(2)}:1  ${rule.file}  ${rule.selector.trim()}  ${decl[1]} auf ${ground}`);
      }
    }
  }
  assert.ok(colors >= 2, `Nur ${colors} Textfarben im Zustand gefunden - der Guard misst nichts.`);
  assert.deepEqual(findings, [], 'Eine Textfarbe des abgehakten Postens unterschreitet 4.5:1.');
});

/* ────────────────────────────────────────────────────────────────────────────
 * Zurueckgenommene Karten und Zeilen dimmen nicht ueber opacity (#1230)
 *
 * Erledigte und abgelegte Aufgaben, archivierte Konten, pausierte und
 * abgeschlossene Abos, inaktive Medikamente und Praemien, archivierte
 * Abfallarten, pausierte Abfuhrtermine, bereits importierte Zeilen und
 * erwartete Buchungsbetraege nahmen sich ueber `opacity: 0.55` bis `0.78`
 * zurueck. Gerendert fiel damit JEDER Text der Karte unter 4.5:1, die
 * Initialen der Avatare und die Zustands-Badges eingeschlossen: 1,65 bis
 * 3,86:1 light, 2,40 bis 4,23:1 dark. Die Deckung multipliziert den Kontrast
 * mit herunter; eine Stufe, bei der sekundaerer Text 4.5:1 haelt, liegt ueber
 * 0.9 und dimmt nichts mehr.
 *
 * Die Entscheidung (Ulas, 2026-09-15): EIN Muster fuer alles Zurueckgenommene -
 * Flaeche --color-surface-receded, Kante --color-border-receded, Sekundaertext
 * --color-text-receded (tokens.css), Badges und Initialen voll. Die erwartete
 * Buchung behaelt ihre Einnahme-/Ausgabefarbe; das Badge markiert die Zeile.
 *
 * WELCHE REGEL EIN ZUSTAND IST, ENTSCHEIDET EINE WORTLISTE - und das steht
 * hier so, weil es so ist. Ein Selektor verraet nicht, ob `--out` "leer" oder
 * "ausgeblendet" heisst; gezaehlt wird jede Regel mit einem dieser
 * Zustandswoerter als Modifikator (`--done`, `--archived`, ...) oder als
 * `.is-inactive` IRGENDWO im Selektor, auf jeder Klasse - nicht eine Liste von
 * Karten. Ein NEUES Zustandswort muss hier eingetragen werden, sonst sieht der
 * Guard es nicht.
 *
 * BEWUSST NICHT IN DER LISTE, gemessen am 2026-09-15 (#1230), jeweils mit
 * Grund - wer eines davon aufnimmt, macht den Guard rot, ohne dass ein
 * Verstoss vorliegt:
 *   `.is-disabled`, `.is-locked`  deaktivierte bzw. gesperrte Bedienelemente,
 *                                 die WCAG 1.4.3 ausnimmt;
 *   `.pantry-row--out`            dimmt nur den Namen (0.65), gerendert
 *                                 5,34:1 light / 5,20:1 dark;
 *   `.note-md-check.is-checked`   dimmt nur den Text des Punkts (0.65),
 *                                 gerendert 5,26:1 light / 4,63:1 dark.
 * Ausgenommen ist ausserdem, was kein Zustand eines Datensatzes ist: echte
 * deaktivierte Bedienelemente (`:disabled`) und die Drag-Geister von SortableJS.
 *
 * DIE DECKUNG WIRD GELESEN, NICHT NUR DIE ZAHL: `opacity: 60%` ist dieselbe
 * Deckung wie `0.6`, und ein `var(--x)` wird ueber die Tokens aufgeloest. Was
 * sich nicht aufloesen laesst (ein Modul-Token, `calc()`), zaehlt als Verstoss -
 * ein Guard, der Unlesbares durchwinkt, prueft nur die Schreibweise.
 * ──────────────────────────────────────────────────────────────────────────── */
const RECEDED_STATE = /--(?:done|checked|archived|inactive|completed|disabled|paused|exists|pending|settled|ended|expired|cancelled|canceled|dismissed|resolved|redeemed|fulfilled)(?![\w-])|\.is-inactive(?![\w-])/;
const RECEDED_EXEMPT = /:disabled|\[disabled\]|sortable-/;

/** Selektorliste an den Kommas der obersten Ebene trennen - nicht in Klammern. */
function splitSelectorList(selector) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of selector) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** Letztes Glied eines Selektors. Ein Kombinator zaehlt nur ausserhalb von
 * Klammern: das Leerzeichen in `:not(.swipe-row--swiping *)` trennt nichts. */
function lastCompoundOf(selector) {
  let depth = 0;
  let cur = '';
  let last = '';
  for (const ch of selector.trim()) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (depth === 0 && /[\s>+~]/.test(ch)) {
      if (cur) last = cur;
      cur = '';
    } else cur += ch;
  }
  return cur || last;
}

/** Inhalt des Klammerpaars, das bei `open` beginnt, und die Stelle dahinter. */
function parenBody(selector, open) {
  let depth = 0;
  for (let i = open; i < selector.length; i += 1) {
    if (selector[i] === '(') depth += 1;
    if (selector[i] === ')') {
      depth -= 1;
      if (depth === 0) return { inner: selector.slice(open + 1, i), end: i + 1 };
    }
  }
  return null;
}

/** `:is(a, b)` und `:where(a, b)` der obersten Ebene in ihre Varianten
 * aufloesen: `:is(.a, .b):active` trifft `.a:active` UND `.b:active`. Listen
 * IN `:not()`/`:has()` bleiben stehen - sie waehlen kein Element aus, sie
 * schliessen eines aus. Die Spezifitaet einer Variante ist die des ganzen
 * Selektors (das staerkste Glied der Liste zaehlt fuer alle), deshalb rechnet
 * der Aufrufer sie am Original. */
const IS_VARIANTS_MAX = 256;
function expandIsLists(selector) {
  let depth = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (ch === ')' || ch === ']') { depth -= 1; continue; }
    if (ch === '[') { depth += 1; continue; }
    if (ch === '(') { depth += 1; continue; }
    if (depth !== 0 || ch !== ':') continue;
    const head = selector.slice(i).match(/^:(?:is|where)\(/);
    if (!head) continue;
    const body = parenBody(selector, i + head[0].length - 1);
    if (!body) return [selector];
    const out = [];
    for (const alt of splitSelectorList(body.inner)) {
      for (const rest of expandIsLists(selector.slice(body.end))) {
        out.push(`${selector.slice(0, i)}${alt}${rest}`);
        if (out.length > IS_VARIANTS_MAX) throw new Error(`:is()-Liste mit mehr als ${IS_VARIANTS_MAX} Varianten: ${selector.slice(0, 80)}`);
      }
    }
    return out;
  }
  return [selector];
}

/** Die Argumente aller `:not(...)` eines Glieds, an den Kommas getrennt. */
function notArguments(compound) {
  const args = [];
  let depth = 0;
  for (let i = 0; i < compound.length; i += 1) {
    const ch = compound[i];
    if (ch === ')' || ch === ']') { depth -= 1; continue; }
    if (ch === '[') { depth += 1; continue; }
    if (depth === 0 && compound.startsWith(':not(', i)) {
      const body = parenBody(compound, i + 4);
      if (!body) break;
      args.push(...splitSelectorList(body.inner));
      i = body.end - 1;
      continue;
    }
    if (ch === '(') depth += 1;
  }
  return args;
}

test('zurueckgenommene Karten und Zeilen dimmen nicht ueber opacity, und ihre Textfarben halten 4.5:1', () => {
  const { light, dark } = themeTokenMaps();
  const STATE = RECEDED_STATE;
  // Deckung einer Deklaration in beiden Themes: Zahl, Prozent oder var() mit
  // optionalem Rueckfall. NaN heisst "nicht lesbar" und zaehlt als Verstoss.
  const opacityIn = (raw, map, depth = 0) => {
    const v = String(raw).trim().replace(/\s*!important$/i, '');
    const ref = v.match(/^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/);
    if (ref) {
      const next = map.get(ref[1]) ?? ref[2];
      return next === undefined || depth > 12 ? Number.NaN : opacityIn(next, map, depth + 1);
    }
    const pct = v.match(/^(\d*\.?\d+)%$/);
    if (pct) return Number(pct[1]) / 100;
    return /^\d*\.?\d+$/.test(v) ? Number(v) : Number.NaN;
  };
  const EXEMPT = /:disabled|\[disabled\]|sortable-/;
  const styles = new URL('../public/styles/', import.meta.url);
  const dimmed = [];
  const weakText = [];
  let stateRules = 0;
  let colors = 0;

  for (const file of readdirSync(styles).filter((entry) => entry.endsWith('.css') && entry !== 'tokens.css')) {
    for (const rule of eachRule(readFileSync(new URL(file, styles), 'utf8'))) {
      const parts = rule.selector.split(',').map((s) => s.trim()).filter((s) => STATE.test(s) && !EXEMPT.test(s));
      if (!parts.length) continue;
      stateRules += 1;
      const where = `${file}: ${parts.join(', ')}${rule.at.length ? `  [${rule.at.join(' ')}]` : ''}`;

      const opacityDecl = [...rule.body.matchAll(/(?:^|;)\s*opacity\s*:\s*([^;]+)/g)].pop();
      if (opacityDecl) {
        const values = [light, dark].map((map) => opacityIn(opacityDecl[1], map));
        if (values.some((value) => Number.isNaN(value))) {
          dimmed.push(`${where}  opacity ${opacityDecl[1].trim()} (nicht aufloesbar)`);
        } else if (Math.min(...values) < 1) {
          dimmed.push(`${where}  opacity ${opacityDecl[1].trim()} (= ${Math.min(...values)})`);
        }
      }

      const decl = [...rule.body.matchAll(/(?:^|;)\s*color\s*:\s*var\(\s*(--[\w-]+)\s*\)/g)].pop();
      if (!decl) continue;
      // Deaktiviert ist vom Standard ausgenommen (WCAG 1.4.3) - dieselbe
      // Kategorie wie oben, nur an der Farbe statt am Selektor erkannt.
      if (decl[1] === '--color-text-disabled') continue;
      // Eine Regel, die ihre EIGENE Flaeche setzt (`.swipe-reveal--done`: Tinte
      // auf Gruen), steht nicht auf surface - ihr Paar prueft "jede Regel, die
      // Farbe UND Untergrund setzt, haelt ihr eigenes Paar" weiter oben.
      if (/(?:^|;)\s*background(?:-color)?\s*:/.test(rule.body)) continue;
      for (const [theme, map] of [['light', light], ['dark', dark]]) {
        const fg = resolveColor(decl[1], map);
        if (!/^#[0-9a-f]{6}$/i.test(fg ?? '')) continue;
        colors += 1;
        for (const ground of ['--color-surface', '--color-surface-2']) {
          const ratio = contrastRatio(fg, resolveColor(ground, map));
          if (ratio + 0.005 < 4.5) weakText.push(`${theme}: ${ratio.toFixed(2)}:1  ${where}  ${decl[1]} auf ${ground}`);
        }
      }
    }
  }

  assert.ok(stateRules >= 20,
    `Nur ${stateRules} Zustandsregeln gefunden - der Selektor-Scan greift nicht mehr, der Guard misst nichts.`);
  assert.ok(colors >= 10, `Nur ${colors} aufloesbare Textfarben in Zustandsregeln - der Guard misst nichts.`);
  assert.deepEqual(dimmed, [],
    'Ein Zustand dimmt seine Karte oder Zeile ueber opacity. Das zieht jeden Text darin unter 4.5:1, Badges '
    + 'und Initialen eingeschlossen. Zuruecknehmen ueber --color-surface-receded, --color-border-receded und '
    + '--color-text-receded (tokens.css).');
  assert.deepEqual(weakText, [], 'Eine Textfarbe in einer Zustandsregel unterschreitet 4.5:1 auf surface oder surface-2.');
});

/* ────────────────────────────────────────────────────────────────────────────
 * Keine spezifischere Regel ueberschreibt eine zurueckgenommene Zustandsregel
 *
 * Der Guard darueber prueft, was eine Zustandsregel SAGT - nicht, ob sie
 * GILT. Auf /tasks gewann `.tasks-page .task-card` aus glass.css (0-2-0) gegen
 * `.task-card--done` (0-1-0), obwohl tasks.css spaeter laedt: erledigte und
 * abgelegte Listenkarten behielten --color-surface-work statt der
 * zurueckgenommenen Flaeche, in beiden Themes. Und `.kanban-card:hover` (0-2-0)
 * gab der erledigten Kanban-Karte beim Zeigen ihren Schatten zurueck - sie hob
 * sich wie eine aktive (Codex an #1230).
 *
 * WIE DIE KASKADE HIER GERECHNET WIRD: eine Regel, deren letztes Glied dieselbe
 * Karten- bzw. Zeilenklasse traegt, gewinnt, wenn ihre Spezifitaet hoeher ist
 * oder bei Gleichstand spaeter laedt. Die Ladereihenfolge ist die der
 * `<link>`-Tags in index.html (global), danach das Seitenstylesheet, das der
 * Router ans Ende haengt. Zwei Seitenstylesheets sind nie gleichzeitig geladen
 * und konkurrieren nicht. Modifikatoren derselben Klasse (`.due-date--overdue`)
 * sind andere Zustaende, nicht dasselbe Element im selben Zustand.
 *
 * WELCHE ZUSTANDSREGELN: die des Zuruecknehmen-Musters, also jede Regel mit
 * Zustandswort im Selektor, die ein `--color-*-receded`-Token setzt. Ein
 * abgehakter Unteraufgaben-Haken oder eine gruene Wischflaeche ist ein anderer
 * Zustand mit eigenem Hover und gehoert nicht hierher.
 *
 * WELCHE WETTBEWERBER: jede Regel, deren letztes Glied nur Klassen traegt, die
 * am selben Element sitzen koennen. Welche das sind, sagen die
 * `class="..."`-Vorlagen in public/ - `.waste-schedule-row` steht dort zusammen
 * mit `list-row` und `waste-row`, und deren `:hover` uebernahm die Flaeche der
 * pausierten Zeile, ohne dass eine Regel `.waste-schedule-row` hiess.
 *
 * AUCH HOVER, FOKUS UND AKTIV: die zurueckgenommene Flaeche, Kante und Farbe
 * bleiben unter dem Zeiger stehen (Entscheidung zu #1230). ABGEDECKT ist ein
 * Wettbewerber nur durch eine Zustandsregel mit denselben Pseudoklassen
 * (`.kanban-card--done:hover` gegen `.kanban-card:hover`), die dieselbe
 * Eigenschaft setzt und ihn schlaegt.
 * ──────────────────────────────────────────────────────────────────────────── */
test('keine spezifischere Regel ueberschreibt eine zurueckgenommene Zustandsregel', () => {
  const html = read('../public/index.html');
  const globals = [...html.matchAll(/href="\/styles\/([\w-]+\.css)"/g)].map((m) => m[1]);
  assert.ok(globals.includes('glass.css') && globals.includes('layout.css'),
    'index.html nennt glass.css/layout.css nicht mehr als Stylesheets - die Ladereihenfolge ist nicht mehr lesbar.');
  const loadRank = (file) => (globals.includes(file) ? globals.indexOf(file) : globals.length);

  // `:not()` und `:has()` samt Inhalt streichen, in beliebiger Tiefe: was darin
  // steht, sitzt nicht am Element (`:has`) oder gerade nicht (`:not`). Das
  // fruehere Regex trug nur eine Klammerebene - an
  // `:not(:has(:is(a, button):not(.u-row-title):active))` blieb der Rest
  // stehen, und seine Klassen zaehlten als Klassen des Elements.
  const stripFunctional = (s, opener) => {
    let out = '';
    for (let i = 0; i < s.length; i += 1) {
      const head = s.slice(i).match(opener);
      const body = head ? parenBody(s, i + head[0].length - 1) : null;
      if (body) i = body.end - 1; else out += s[i];
    }
    return out;
  };
  const stripNot = (s) => stripFunctional(s, /^:(?:not|has)\(/);
  // Ein Zustandswort NUR in `:not()` macht keine Zustandsregel: der
  // Press-Baustein nennt `[class*="--done"]`, um erledigte Zeilen AUSZUNEHMEN.
  // Als Zustandsregel gelesen, fiele er aus den Wettbewerbern - der Grund,
  // aus dem der Guard ihn nach dem Aufloesen immer noch nicht sah.
  const namesState = (sel) => RECEDED_STATE.test(stripFunctional(sel, /^:not\(/));
  const specificity = (sel) => {
    let a = 0; let b = 0; let c = 0;
    let s = sel.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '');
    s = s.replace(/:(?:is|not|has)\(((?:[^()]|\([^()]*\))*)\)/g, (_, inner) => {
      const best = inner.split(',').map(specificity)
        .sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]).pop();
      a += best[0]; b += best[1]; c += best[2];
      return '';
    });
    a += (s.match(/#[\w-]+/g) || []).length;
    b += (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+(?:\([^)]*\))?/g) || []).length;
    c += (s.match(/(?:^|[\s>+~])[a-z][\w-]*|::[\w-]+/gi) || []).length;
    return [a, b, c];
  };
  const PROPS = { background: 'background', 'background-color': 'background', border: 'border-color', 'border-color': 'border-color', 'box-shadow': 'box-shadow', color: 'color', opacity: 'opacity' };
  const propsOf = (body) => new Set([...body.matchAll(/(?:^|;)\s*([\w-]+)\s*:/g)].map((m) => PROPS[m[1]]).filter(Boolean));
  const GESTURE = /:(?:hover|focus-within|focus-visible|active)(?![\w-])/g;
  const gestures = (compound) => new Set(stripNot(compound).match(GESTURE) ?? []);

  const styles = new URL('../public/styles/', import.meta.url);
  const rules = [];
  const cssClasses = new Set();
  for (const file of readdirSync(styles).filter((entry) => entry.endsWith('.css') && entry !== 'tokens.css')) {
    let index = 0;
    for (const rule of eachRule(readFileSync(new URL(file, styles), 'utf8'))) {
      // Auf oberster Ebene trennen (R18): ein Komma IN `:is(...)`/`:not(...)`
      // trennt keine Selektoren. Der Press-Baustein (list-row.css) ist eine
      // `:is()`-Liste; zerlegt las der Guard jedes Glied als eigene Regel OHNE
      // sein `:active` und meldete acht Ueberschreibungen, die es nicht gibt.
      // Dass der Baustein zurueckgenommene Zeilen ausnimmt, haelt test:motion.
      //
      // UND JEDE `:is()`-LISTE WIRD AUFGELOEST (R18, Schritt 7). Nach dem
      // Trennen stand der Baustein als EIN Selektor da, dessen letztes Glied
      // vierzehn Klassen nannte - "alle am selben Element" traf nie zu, und der
      // Guard verglich ihn mit keiner Zustandsregel mehr. Er sah damit weniger
      // als vor der Kette. Jede Variante ist ein eigener Wettbewerber mit der
      // Spezifitaet des ganzen Selektors; was eine Variante per `:not()`
      // ausnimmt, wird unten an der Zustandsklasse geprueft, nicht geglaubt.
      for (const whole of splitSelectorList(rule.selector)) {
        const spec = specificity(whole);
        const variants = expandIsLists(whole);
        for (const part of variants) {
          rules.push({ file, index, part, whole, fromIs: variants.length > 1, at: rule.at, body: rule.body, props: propsOf(rule.body), spec, last: lastCompoundOf(part) });
          for (const cls of part.match(/\.[a-z][\w-]*/gi) ?? []) cssClasses.add(cls.slice(1));
        }
      }
      index += 1;
    }
  }

  // Mitklassen aus den Vorlagen: jede `class="..."`-Stelle in public/, die die
  // Zustandsklasse nennt, liefert die Klassen, die am selben Element sitzen.
  const templateSources = walkJsFiles('../public/').map((file) => read(file));
  const coClassesOf = (stateClass) => {
    const name = stateClass.replace(/^\./, '');
    const found = new Set();
    for (const src of templateSources) {
      for (const m of src.matchAll(/class="([^"]*)"/g)) {
        if (!m[1].includes(name)) continue;
        for (const token of m[1].match(/[a-z][a-z0-9]*(?:[-_]{1,2}[a-z0-9]+)*/gi) ?? []) {
          if (cssClasses.has(token) && !RECEDED_STATE.test(`.${token}`)) found.add(`.${token}`);
        }
      }
    }
    return found;
  };
  const beats = (x, y) => {
    const d = x.spec[0] - y.spec[0] || x.spec[1] - y.spec[1] || x.spec[2] - y.spec[2];
    if (d !== 0) return d > 0;
    return loadRank(x.file) - loadRank(y.file) > 0 || (x.file === y.file && x.index > y.index);
  };
  const coLoaded = (x, y) => x.file === y.file || globals.includes(x.file) || globals.includes(y.file);

  const allStates = rules.filter((r) => namesState(r.part) && !RECEDED_EXEMPT.test(r.part) && r.props.size && !r.last.includes('::'));
  const states = allStates.filter((r) => /var\(\s*--color-(?:surface|border|text)-receded\s*\)/.test(r.body));
  const offenders = new Set();
  let compared = 0;
  let expanded = 0;
  let viaIs = 0;
  let excludedByIs = 0;
  for (const state of states) {
    const classes = stripNot(state.last).match(/\.[\w-]+/g) ?? [];
    const stateClass = classes.find((cls) => RECEDED_STATE.test(cls));
    const base = stateClass ? stateClass.replace(/--[\w-]+$/, '') : classes.find((cls) => !/^\.is-/.test(cls));
    if (!base) continue;
    // Klassen, die am Element des Zustands sitzen koennen: die Basis, die
    // uebrigen Klassen des letzten Glieds und - sitzt der Zustand dort - die
    // Mitklassen aus den Vorlagen.
    const onElement = new Set([base, ...classes.filter((cls) => !RECEDED_STATE.test(cls))]);
    if (stateClass) {
      const fromTemplates = coClassesOf(stateClass);
      if (fromTemplates.size) expanded += 1;
      for (const cls of fromTemplates) onElement.add(cls);
    }
    // Die Familie: alle Zustandsregeln fuer dasselbe Element im selben Zustand.
    // Sitzt der Zustand im letzten Glied, ist es genau diese Zustandsklasse
    // (`.budget-account--archived` enthaelt `.budget-account` nicht als eigene
    // Klasse); sitzt er an einem Vorfahren, dieselbe Zielklasse unter demselben
    // Zustandswort.
    const marker = (state.part.match(RECEDED_STATE) ?? [''])[0];
    const family = allStates.filter((s) => {
      const own = stripNot(s.last).match(/\.[\w-]+/g) ?? [];
      return stateClass ? own.includes(stateClass) : (s.part.includes(marker) && own.includes(base));
    });
    for (const other of rules) {
      if (namesState(other.part) || RECEDED_EXEMPT.test(other.part) || other.last.includes('::')) continue;
      if (!coLoaded(state, other)) continue;
      const otherClasses = stripNot(other.last).match(/\.[\w-]+/g) ?? [];
      if (!otherClasses.length || !otherClasses.every((cls) => onElement.has(cls))) continue;
      // Nimmt der Wettbewerber GENAU DIESEN Zustand aus, gilt er an dessen
      // Element nicht: `:not(.x--done)` oder `:not([class*="--done"])` im
      // letzten Glied, wenn der Zustand dort sitzt. Ein anderes Zustandswort
      // in der Liste nimmt diesen Zustand nicht aus.
      if (stateClass && notArguments(other.last).some((arg) => arg === stateClass
        || [...arg.matchAll(/^\[class\*=(["'])([^"']+)\1\]$/g)].some((m) => stateClass.includes(m[2])))) {
        if (other.fromIs) excludedByIs += 1;
        continue;
      }
      if (other.fromIs) viaIs += 1;
      const otherGestures = gestures(other.last);
      for (const prop of [...other.props].filter((p) => state.props.has(p))) {
        compared += 1;
        // Eine Zustandsregel schuetzt, wenn sie IMMER gilt, wo der Wettbewerber
        // gilt: ihre Pseudoklassen sind eine Teilmenge seiner. Das nackte
        // `.x--done` gilt auch unter dem Zeiger und schlaegt ein gleich
        // spezifisches, frueher stehendes `.x:hover`; `.x--done:hover` gilt
        // nicht bei `:focus-within` und schuetzt dort nicht.
        const guards = family.filter((s) => s.props.has(prop) && [...gestures(s.last)].every((g) => otherGestures.has(g)));
        if (guards.some((s) => !beats(other, s))) continue;
        offenders.add(`${state.file}: ${state.part} [${state.spec}]  <-  ${other.file}: ${other.part} [${other.spec}]${other.at.length ? ` @${other.at.join(' ')}` : ''}  ${prop}`);
      }
    }
  }
  assert.ok(states.length >= 12, `Nur ${states.length} Zustandsregeln des Zuruecknehmen-Musters gefunden - der Scan greift nicht mehr.`);
  assert.ok(compared >= 10, `Nur ${compared} Wettbewerber verglichen - der Guard misst nichts.`);
  // Der Press-Baustein (list-row.css) ist eine `:is()`-Liste ueber die Zeilen
  // und Karten, an denen die Zustaende sitzen. Trifft keine ihrer Varianten
  // mehr auf eine Zustandsregel, sieht der Guard `:is()` wieder nicht.
  assert.ok(viaIs + excludedByIs >= 4,
    `Nur ${viaIs + excludedByIs} Varianten aus :is()-Listen trafen auf eine Zustandsregel - der Guard sieht :is()-Regeln nicht.`);
  // Die meisten Vorlagen tragen nur Basis + Zustand; gezaehlt wird deshalb, ob
  // die Zustandsklasse ueberhaupt in einer Vorlage gefunden wurde.
  assert.ok(expanded >= 6, `Nur ${expanded} Zustandsregeln fanden ihre Vorlage in public/ - die Vorlagen-Suche greift nicht mehr.`);
  // BENANNTE AUSNAHME, seit der Guard `:has()` nicht mehr fuer eine Klasse der
  // Zeile haelt (R18, Schritt 7): das abgelegte Konto antwortet weiter auf den
  // Zeiger. budget.css sagt das an `.budget-account--archived` ausdruecklich
  // ("Die Zeile darin antwortet weiter auf den Zeiger") - die Zeile bleibt der
  // Weg in die Buchungen des Kontos. Das widerspricht dem Satz zu #1230
  // woertlich und steht deshalb HIER, sichtbar, statt in einem blinden Fleck.
  // Jeder Eintrag muss weiter gefunden werden, sonst ist er zu streichen.
  const SANCTIONED = [
    'budget.css: .budget-account--archived [0,1,0]  <-  budget.css: .budget-account:has(> .budget-account__main:active) [0,3,0]  background',
    'budget.css: .budget-account--archived [0,1,0]  <-  budget.css: .budget-account:has(> .budget-account__main:hover) [0,3,0]  background',
  ];
  for (const entry of SANCTIONED) {
    assert.ok(offenders.delete(entry), `Die benannte Ausnahme trifft nicht mehr zu und ist zu streichen: ${entry}`);
  }
  assert.deepEqual([...offenders].sort(), [],
    'Eine spezifischere (oder gleich spezifische, spaeter ladende) Regel ueberschreibt eine zurueckgenommene '
    + 'Zustandsregel bei derselben Eigenschaft. Den Zustandsselektor so qualifizieren, dass er gewinnt '
    + '(ohne !important), oder eine Zustandsregel mit derselben Pseudoklasse ergaenzen.');
});

test('module accents stay readable as text on the page background in both themes', () => {
  // `.btn--secondary` faerbt seine Beschriftung mit --active-module-accent
  // (layout.css). Steht so ein Button auf dem Seitenhintergrund statt in einer
  // Karte, entscheidet allein die Modulfarbe ueber die Lesbarkeit - im Light-
  // Theme lagen sechs Farben darunter (Settings-Audit 2026-07-27: 4.13:1 bei
  // "Kanal hinzufuegen", 4.20:1 bei "Aus Kontakten importieren").
  const tokens = read('../public/styles/tokens.css');
  const rootBlock = rootBody(tokens);
  const darkBlock = darkAttrBlock(tokens);
  assert.ok(rootBlock && darkBlock, 'expected :root and [data-theme="dark"] token blocks');

  const light = parseTokenMap(rootBlock);
  const dark = new Map(light);
  for (const [k, v] of parseTokenMap(darkBlock[1])) dark.set(k, v);

  const moduleTokens = [...light.keys()].filter((name) => /^--module-[\w-]+$/.test(name));
  assert.ok(moduleTokens.length >= 15, `expected the module palette, found ${moduleTokens.length}`);

  for (const [theme, map] of [['light', light], ['dark', dark]]) {
    const background = resolveColor('--color-bg', map);
    for (const token of moduleTokens) {
      const accent = resolveColor(token, map);
      const ratio = contrastRatio(accent, background);
      assert.ok(
        ratio >= 4.5,
        `${theme}: ${token} (${accent}) on --color-bg (${background}) is ${ratio.toFixed(2)}:1, below WCAG AA 4.5:1`,
      );
    }
  }
});

// Fuellflaechen, die zur Laufzeit entstehen und daher in tokens.css GAR NICHT
// stehen. Sie einfach nachzuschlagen liefert undefined - und ein Guard, der
// undefined still ueberspringt, bewacht genau die Stellen nicht, um die es
// geht (drei von acht Mutationen blieben so gruen):
//
//   --active-module-accent  setzt der Router auf <html>, je nach offener Seite.
//   --module-accent         setzt jedes Modul-CSS scoped auf seiner Page-Root
//                           (`--module-accent: var(--module-birthdays)`).
//
// Die zweite laesst sich pro Datei exakt aufloesen, die erste nicht - dort ist
// jede Modulfarbe moeglich, also zaehlt der schlechteste Fall.
const RUNTIME_FILL_TOKENS = new Set(['--active-module-accent', '--module-accent']);

// Das lokale `--module-accent: var(--module-x)` einer Modul-CSS-Datei.
function localModuleAccent(src) {
  const m = src.match(/--module-accent\s*:\s*var\(\s*(--module-[\w-]+)\s*\)/);
  return m ? m[1] : null;
}

function themeTokenMaps() {
  const tokens = read('../public/styles/tokens.css');
  const rootBlock = rootBody(tokens);
  const darkBlock = darkAttrBlock(tokens);
  assert.ok(rootBlock && darkBlock, 'expected :root and [data-theme="dark"] token blocks');
  const light = parseTokenMap(rootBlock);
  const dark = new Map(light);
  for (const [k, v] of parseTokenMap(darkBlock[1])) dark.set(k, v);
  return { light, dark };
}

// Die Flaechen, die ein Fuell-Token in einem Theme annehmen kann. Fuer
// --active-module-accent sind das alle Modulfarben, sonst genau eine.
function fillColors(token, map, scopedAccent) {
  if (RUNTIME_FILL_TOKENS.has(token)) {
    const names = token === '--module-accent' && scopedAccent
      ? [scopedAccent]
      : [...map.keys()].filter((name) => /^--module-[\w-]+$/.test(name));
    return names.map((name) => ({ label: name, hex: resolveColor(name, map) }));
  }
  const hex = resolveColor(token, map);
  return hex && /^#[0-9a-f]{6}$/i.test(hex) ? [{ label: token, hex }] : [];
}

/**
 * Genau die Flaechen, um die es geht: die, die zwischen den Themes die
 * TEXTPOLARITAET wechseln - im Light gesaettigt-dunkel (weiss traegt), im Dark
 * pastellig-hell (weiss traegt nicht). Das ist das Muster der gesamten
 * Yuvomi-Akzentpalette und der Grund, warum eine statische Textfarbe dort
 * zwangslaeufig in einem der beiden Themes falsch liegt.
 *
 * Ruhige Flaechen (Surfaces, Rahmen) kippen nicht: sie sind in beiden Themes
 * auf derselben Seite. Sie gehoeren nicht unter diese Regel, sonst zieht der
 * Guard jeden gewoehnlichen Text-auf-Karte-Fall herein und misst etwas, das er
 * gar nicht meint.
 */
function flipsTextPolarity(lightHex, darkHex) {
  if (!lightHex || !darkHex) return false;
  return contrastRatio('#ffffff', lightHex) >= 4.5 && contrastRatio('#ffffff', darkHex) < 4.5;
}

/**
 * Die Regel, nicht die Fundstellen.
 *
 * `--color-text-on-accent` ist statisches Weiss und wird in KEINEM Dark-Block
 * redefiniert. Die vividen Fuellfarben kippen dagegen alle: im Light sind sie
 * gesaettigt-dunkel (weiss traegt), im Dark pastellig-hell (weiss traegt nicht).
 * Gemessen lagen alle 18 Modulakzente im Dark zwischen 1,44:1 (Notizen #FCD34D)
 * und 3,21:1 - der Datepicker faerbte den gewaehlten Tag so unlesbar ein.
 *
 * Der Guard listet keine Dateien auf, sondern RECHNET: jede Deklaration, die
 * eine Textfarbe auf eine Fuellflaeche setzt, muss in beiden Themes 4,5:1
 * halten. Damit faellt auch ein kuenftiges Token durch, das heute noch nicht
 * existiert. Eine Allowlist haette genau das nicht geleistet - sie deckt N
 * Dateien ab, nicht die Regel.
 */
test('Textfarbe auf vividen Fuellflaechen haelt WCAG AA in beiden Themes', () => {
  const { light, dark } = themeTokenMaps();
  const dir = new URL('../public/styles/', import.meta.url);
  const violations = [];

  for (const file of readdirSync(dir).filter((n) => n.endsWith('.css') && n !== 'tokens.css')) {
    const src = read(`../public/styles/${file}`);
    const scopedAccent = localModuleAccent(src);
    // Flache Deklarationsbloecke; @media-Verschachtelung faellt in den aeusseren
    // Selektor-Teil, der Block selbst bleibt korrekt.
    for (const [, selector, body] of src.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      // Nur eine PURE Token-Fuellung (ggf. mit var()-Fallback). color-mix und
      // Gradienten sind bewusst ausgenommen: dort entscheidet die Mischung,
      // nicht das Token (`.birthday-chip--today` mischt 72% mit Schwarz und
      // traegt weiss mit gemessenen 4,87:1).
      const fill = body.match(
        /(?:^|[\s;])background(?:-color)?\s*:\s*var\(\s*(--[\w-]+)\s*(?:,\s*var\(\s*(--[\w-]+)\s*\)\s*)?\)\s*(?:;|$)/,
      );
      const textColor = body.match(/(?:^|[\s;])color\s*:\s*var\(\s*(--[\w-]+)\s*\)\s*(?:;|$)/);
      if (!fill || !textColor) continue;

      const fillToken = fill[1];
      const lightFills = fillColors(fillToken, light, scopedAccent);
      const darkFills = new Map(
        fillColors(fillToken, dark, scopedAccent).map((f) => [f.label, f.hex]),
      );

      for (const surface of lightFills) {
        const darkHex = darkFills.get(surface.label);
        if (!flipsTextPolarity(surface.hex, darkHex)) continue;

        for (const [theme, map, surfaceHex] of [
          ['light', light, surface.hex],
          ['dark', dark, darkHex],
        ]) {
          const ink = resolveColor(textColor[1], map);
          if (!ink || !/^#[0-9a-f]{6}$/i.test(ink)) continue;
          const ratio = contrastRatio(ink, surfaceHex);
          if (ratio >= 4.5) continue;
          violations.push(
            `${file} {${selector.trim().split('\n').pop().trim()}}: ${theme} ` +
            `${textColor[1]} (${ink}) auf ${surface.label} (${surfaceHex}) = ${ratio.toFixed(2)}:1`,
          );
        }
      }
    }
  }

  assert.deepEqual(violations, [],
    'Textfarbe auf vivider Fuellflaeche unter 4,5:1 - --color-ink-on-vivid kippt mit dem Theme, --color-text-on-accent nicht');
});

test('--color-ink-on-vivid traegt auf jedem Modulakzent, --color-text-on-accent nicht', () => {
  // Die Gegenprobe zum Guard darueber: sie belegt, dass der vorgeschriebene
  // Token die Schwelle ueberhaupt halten KANN, und dass der alte es nicht tut.
  // Ohne diese Haelfte koennte jemand die Regel erfuellen, indem er auf ein
  // drittes, ebenso untaugliches Token ausweicht.
  const { light, dark } = themeTokenMaps();

  for (const [theme, map] of [['light', light], ['dark', dark]]) {
    const ink = resolveColor('--color-ink-on-vivid', map);
    const modules = [...map.keys()].filter((name) => /^--module-[\w-]+$/.test(name));
    assert.ok(modules.length >= 15, `expected the module palette, found ${modules.length}`);

    for (const token of modules) {
      const surface = resolveColor(token, map);
      const ratio = contrastRatio(ink, surface);
      assert.ok(ratio >= 4.5,
        `${theme}: --color-ink-on-vivid (${ink}) auf ${token} (${surface}) ist ${ratio.toFixed(2)}:1`);
    }
  }

  // Im Dark-Theme muss das statische Weiss messbar durchfallen - sonst waere
  // der ganze Umbau unnoetig und dieser Guard wuerde eine tote Regel bewachen.
  const staticWhite = resolveColor('--color-text-on-accent', dark);
  assert.equal(staticWhite.toLowerCase(), '#ffffff', '--color-text-on-accent ist statisches Weiss');
  const worst = [...dark.keys()]
    .filter((name) => /^--module-[\w-]+$/.test(name))
    .map((name) => contrastRatio(staticWhite, resolveColor(name, dark)));
  assert.ok(Math.min(...worst) < 3,
    'Dark-Modulakzente muessen weissen Text unterschreiten, sonst ist die Regel gegenstandslos');
});

/**
 * Die Schwesterregel - und die Luecke, die der Guard darueber bauartbedingt
 * NICHT sieht.
 *
 * Jene Regel misst eine Fuellung gegen die Textfarbe DESSELBEN Blocks. Die
 * getoenten Flaechen (`--color-*-light`) werden aber fast immer im Zustand
 * gesetzt und die Textfarbe in der Basis:
 *
 *     .popover-menu__item--danger        { color: var(--color-danger); }
 *     .popover-menu__item--danger:hover  { background: var(--color-danger-light); }
 *
 * Zwei Bloecke, ein Bauteil - der Blockguard sah nie beide zusammen. Genau so
 * sind in Runde 8 zwei Stellen davongedriftet: `--color-danger` wanderte von
 * #B91C1C auf #D70015 und stand damit mit 4,45:1 auf der Toenung, waehrend acht
 * andere Stellen laengst `--color-danger-ink` (5,69:1) trugen. Beide Suiten
 * blieben gruen, und im Dark faellt es nicht auf (5,84:1) - eine Pruefung, die
 * nur ein Theme ansieht, haette hier nichts gefunden.
 *
 * Deshalb schluesselt dieser Guard ueber das BAUTEIL: Selektor ohne
 * Zustandsteil, im selben At-Kontext. Trifft dort eine Toenung auf eine
 * Textfarbe, wird gerechnet - in beiden Themes, ohne Allowlist. Eine Toenung
 * ohne eigene Textfarbe (`.settings-retry-state`) erbt Fliesstext und ist kein
 * Paar; sie bleibt zu Recht ungeprueft.
 */
test('Text auf getoenter Flaeche haelt WCAG AA in beiden Themes', () => {
  const { light, dark } = themeTokenMaps();
  const dir = new URL('../public/styles/', import.meta.url);
  const TINT = /^--color-[\w-]+-light$/;
  const PURE_VAR = /^var\(\s*(--[\w-]+)\s*\)$/;

  // Der Zustand gehoert nicht zum Bauteil: `.x`, `.x:hover` und `.x:focus-visible`
  // sind dieselbe Flaeche, und die Kaskade legt ihre Deklarationen uebereinander.
  const componentKeys = (selector, at) => selector
    .split(',')
    .map((part) => part.trim().replace(/::?[\w-]+(?:\([^)]*\))?/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((part) => `${at.join(' | ')}||${part}`);

  const declaration = (body, prop) => {
    const m = body.match(new RegExp(`(?:^|[\\s;])${prop}\\s*:\\s*([^;]+)`));
    return m ? m[1].trim() : null;
  };

  // Bauteil -> { tints, base } - `base` sind die Textfarben, die das Bauteil
  // ausserhalb seiner Toenungsregeln traegt.
  const components = new Map();
  const entryFor = (key) => {
    if (!components.has(key)) components.set(key, { tints: [], base: [] });
    return components.get(key);
  };

  for (const file of readdirSync(dir).filter((n) => n.endsWith('.css') && n !== 'tokens.css')) {
    for (const { selector, body, at } of eachRule(read(`../public/styles/${file}`))) {
      const fill = declaration(body, 'background(?:-color)?')?.match(PURE_VAR)?.[1];
      const text = declaration(body, 'color')?.match(PURE_VAR)?.[1];
      if (!fill && !text) continue;
      const where = `${file} {${selector}}`;

      for (const key of componentKeys(selector, at)) {
        const entry = entryFor(key);
        // Setzt die Toenungsregel ihre Textfarbe selbst, gilt SIE - sie ist
        // durch den Zustandsteil mindestens so spezifisch wie die Basis. Sonst
        // erbt die Flaeche, was das Bauteil sonst traegt.
        if (fill && TINT.test(fill)) entry.tints.push({ token: fill, own: text, where });
        else if (text) entry.base.push({ token: text, where });
      }
    }
  }

  const violations = [];
  for (const { tints, base } of components.values()) {
    for (const tint of tints) {
      const inks = tint.own
        ? [{ token: tint.own, where: tint.where }]
        : base;
      for (const ink of inks) {
        for (const [theme, map] of [['light', light], ['dark', dark]]) {
          const surface = resolveColor(tint.token, map);
          const color = resolveColor(ink.token, map);
          if (!/^#[0-9a-f]{6}$/i.test(surface ?? '') || !/^#[0-9a-f]{6}$/i.test(color ?? '')) continue;
          const ratio = contrastRatio(color, surface);
          if (ratio >= 4.5) continue;
          violations.push(
            `${theme}: ${ink.token} (${color}, ${ink.where}) auf ${tint.token} `
            + `(${surface}, ${tint.where}) = ${ratio.toFixed(2)}:1`,
          );
        }
      }
    }
  }

  assert.deepEqual([...new Set(violations)].sort(), [],
    'Text auf einer -light-Toenung gehoert auf den zugehoerigen -ink-Ton');
});

/**
 * Ein Verlauf kennt keine Schreibrichtung.
 *
 * Die Rand-Fades der Scroll-Leisten heissen logisch (`has-fade-start` /
 * `has-fade-end`), ihre Masken sind aber physisch: `linear-gradient(to right,
 * …)`. In `ar` und `fa` setzt die App `dir=rtl` - dort liegt der Anfang rechts,
 * und dieselbe Maske daempfte die sichtbaren Chips, waehrend die verborgenen
 * hart abgeschnitten blieben. Genau verkehrt herum.
 *
 * Der Guard formuliert die Regel: JEDE horizontale Maskenregel braucht ihr
 * RTL-Gegenstueck. `to bottom` bleibt aussen vor - die Blockrichtung dreht mit
 * `dir` nicht.
 */
test('jede horizontale Fade-Maske hat ihr RTL-Gegenstueck', () => {
  const dir = new URL('../public/styles/', import.meta.url);
  const HORIZONTAL = /mask-image\s*:\s*linear-gradient\(\s*to (?:right|left)/;
  const missing = [];
  let physical = 0;

  for (const file of readdirSync(dir).filter((n) => n.endsWith('.css'))) {
    const rules = [...eachRule(read(`../public/styles/${file}`))];
    const rtl = new Set(
      rules
        .filter(({ selector }) => selector.includes('[dir="rtl"]'))
        .map(({ selector, at }) => `${at.join(' | ')}||${selector.replace(/\[dir="rtl"\]\s*/g, '').trim()}`),
    );

    for (const { selector, body, at } of rules) {
      if (selector.includes('[dir="rtl"]')) continue;
      if (!HORIZONTAL.test(body)) continue;
      physical += 1;
      if (!rtl.has(`${at.join(' | ')}||${selector.trim()}`)) {
        missing.push(`${file} {${selector}}: physische Maskenachse ohne [dir="rtl"]-Spiegelung`);
      }
    }
  }

  // Reichweite vor dem Urteil - ohne Fundstellen prueft die Zusicherung nichts.
  assert.ok(physical >= 4, `erwartet: horizontale Maskenregeln, gefunden: ${physical}`);
  assert.deepEqual(missing, [],
    'eine physische Verlaufsachse muss in RTL gespiegelt werden, sonst fadet die falsche Kante');
});

/**
 * Wer die Zeilenknoepfe auf Touch versteckt, darf sie nicht ENTFERNEN.
 *
 * Geburtstage und Abos blendeten ihre `__actions` unter `(hover: none)` per
 * `display: none` aus - optisch richtig (die Geste traegt dort dieselben zwei
 * Aktionen), fuer die Bedienung aber fatal: `display: none` nimmt die Knoepfe
 * auch aus dem Fokus- und Screenreader-Baum. Die Gesten haengen ausschliesslich
 * an `touchstart`/`touchmove`, die Reveal-Panels sind `aria-hidden`, und die
 * Zeilen selbst tragen keine Aktion. Wer sein Telefon per Tastatur,
 * Schaltersteuerung oder VoiceOver bedient, kam an keinen Eintrag mehr heran.
 *
 * Die Regel, nicht die zwei Fundstellen: JEDE Zeilenaktionsgruppe, die sich auf
 * Touch zurueckzieht, muss fokussierbar bleiben. Das naechste Modul, das die
 * Gesten uebernimmt, faellt sonst in dieselbe Grube.
 */
test('Zeilenaktionen ziehen sich auf Touch zurueck, ohne unerreichbar zu werden', () => {
  const dir = new URL('../public/styles/', import.meta.url);
  const ACTIONS = /(?:^|[\s,>+~])\.[\w-]*(?:row-actions|__actions)\b/;
  const violations = [];
  let seen = 0;

  for (const file of readdirSync(dir).filter((n) => n.endsWith('.css'))) {
    for (const { selector, body, at } of eachRule(read(`../public/styles/${file}`))) {
      if (!at.some((preamble) => /hover:\s*none/.test(preamble))) continue;
      if (!ACTIONS.test(selector)) continue;
      seen += 1;
      if (/(?:^|[\s;])display\s*:\s*none/.test(body)) {
        violations.push(`${file} {${selector}}: display: none nimmt die Knoepfe aus dem Fokusbaum`);
      }
    }
  }

  // Reichweite VOR dem Urteil: ohne Fundstellen prueft die Zusicherung nichts.
  assert.ok(seen >= 2, `erwartet: Zeilenaktionsregeln unter (hover: none), gefunden: ${seen}`);
  assert.deepEqual(violations, [],
    'auf Touch versteckt heisst aus dem Fluss nehmen (clip-path), nicht display: none');
});

/**
 * Die Gegenprobe: der Guard darueber taugt nur, wenn es die Paare, die er
 * pruefen soll, ueberhaupt gibt. Eine Zusicherung ueber eine leere Liste ist
 * keine - die Suite haette den Fall auch gruen gemeldet, wenn der Scanner
 * keine einzige Toenung gefunden haette.
 */
test('der Toenungs-Guard sieht die Toenungsflaechen der App', () => {
  const dir = new URL('../public/styles/', import.meta.url);
  const pairs = [];

  for (const file of readdirSync(dir).filter((n) => n.endsWith('.css') && n !== 'tokens.css')) {
    const src = read(`../public/styles/${file}`);
    if (/background(?:-color)?\s*:\s*var\(\s*--color-[\w-]+-light\s*\)/.test(src)) pairs.push(file);
  }

  assert.ok(pairs.length >= 4,
    `erwartet: mehrere Dateien mit -light-Toenungen, gefunden: ${pairs.join(', ') || 'keine'}`);
});

// The accent on <html> is a snapshot of the theme, so it has one writer, and the switch of the system
// (theme "automatic", no call of applyTheme) has to draw it anew. What a chosen switch does is measured:
// test:shell-slots, test:router-shell-browser "4a".
test('the module accent has one writer, and the switch of the system theme draws it anew', () => {
  const writers = walkJsFiles('../public/')
    .filter((path) => !path.includes('/vendor/'))
    .flatMap((path) => (read(path).match(/setProperty\(\s*'--active-module-accent'/g) ?? []).map(() => path));
  assert.deepEqual(writers, ['../public/shell/router/page-style.ts']);
  // Held in a module binding: an engine may collect a throwaway MediaQueryList, and its listener falls silent.
  assert.match(read('../public/shell/router/page-style.ts'), /^export const darkSchemeQuery = window\.matchMedia/m);
  const listener = /darkSchemeQuery\?\.addEventListener\?\.\('change'[\s\S]{0,200}?\n {4}\}\);/.exec(read('../public/router.ts'))?.[0] ?? '';
  for (const call of ['applyModuleAccentForRoute(currentRoute())', 'refreshThemeColorForTheme()']) assert.ok(listener.includes(call), call);
});

test('budget chart exposes a screen-reader summary (audit 1.7)', () => {
  // The drawn summary (an .sr-only sentence before the chart, with count, top and share) is
  // measured on the rendered overview: test:budget-stats-page, "Textalternative".
  for (const file of LOCALES) {
    const json = JSON.parse(read(`../public/locales/${file}`));
    assert.ok(json.budget?.chartSummary, `${file} must define budget.chartSummary`);
    assert.match(json.budget.chartSummary, /\{\{count\}\}/, `${file} chartSummary must interpolate count`);
    assert.match(json.budget.chartSummary, /\{\{top\}\}/, `${file} chartSummary must interpolate top`);
    assert.match(json.budget.chartSummary, /\{\{pct\}\}/, `${file} chartSummary must interpolate pct`);
  }
});

test('German housekeeping visit copy contains no English fallback strings', () => {
  const locale = JSON.parse(read('../public/locales/de.json'));
  const expected = {
    reports: 'Berichte',
    // R23 S10: ein Wort fuer den Besuch (Reiter "Besuche"), nicht "Einsatz".
    visitRecordedAt: 'Besuch erfasst um',
    editVisit: 'Besuch bearbeiten',
    paymentPaid: 'Bezahlt',
    paymentPending: 'Ausstehend',
    filterMonth: 'Monat',
  };

  for (const [key, value] of Object.entries(expected)) {
    assert.equal(locale.housekeeping[key], value, `housekeeping.${key} must be German`);
  }
});

// Kommentare VOR jeder Prüfung entfernen: ein Regex über rohen CSS-Text matcht
// sonst auch in /* ... */.
const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

// Wie cssRules(), aber jede Regel kennt zusaetzlich ihren Kontext:
//
//   - `conditional` sagt, ob sie nur unter einer Bedingung gilt. Fuer eine
//     GEFORDERTE Deklaration ist das der Unterschied zwischen „gilt immer" und
//     „gilt unterhalb von 640px". Entscheidend ist die SEMANTIK der At-Rule,
//     nicht ihr '@': `@media`/`@supports`/`@container`/`@scope` schraenken ein,
//     `@layer` ordnet nur die Kaskade und gilt ueberall.
//   - Verschachtelte Regeln werden mitgelesen, mit aufgeloestem Selektor.
//     Ein flacher Scanner nimmt die erste schliessende Klammer als Rumpfende
//     und uebersieht `.foo { & { max-width: 20rem } }` vollstaendig - er
//     prueft dann still weniger, als er behauptet.
const CONDITIONAL_AT_RULE = /^@(?:media|supports|container|scope|document|starting-style)\b/i;

// Deklarationen dieser Ebene, ohne die Rumpfe verschachtelter Regeln (die
// kommen als eigene Eintraege) und ohne deren Praeludien.
function ownDeclarations(body) {
  let out = '';
  let depth = 0;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (char === '{') {
      if (depth === 0) {
        const cut = Math.max(out.lastIndexOf(';'), out.lastIndexOf('}'));
        out = out.slice(0, cut + 1);
      }
      depth += 1;
    } else if (char === '}') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      out += char;
    }
  }
  return out;
}

function scopedRules(css) {
  const live = stripCssComments(css);
  const rules = [];

  const parse = (from, to, conditional, parents) => {
    let i = from;
    let start = from;
    while (i < to) {
      const char = live[i];
      // Statement-At-Rules (@import, @charset, @layer x;) oeffnen keinen Block;
      // ohne diesen Zweig waechst das Praeludium ueber sie hinaus und die
      // naechste echte Regel wird als At-Rule-Rumpf verschluckt.
      if (char === ';' || char === '}') {
        i += 1;
        start = i;
        continue;
      }
      if (char !== '{') {
        i += 1;
        continue;
      }

      const prelude = live.slice(start, i).replace(/\s+/g, ' ').trim();
      let depth = 1;
      let j = i + 1;
      while (j < to && depth > 0) {
        if (live[j] === '{') depth += 1;
        else if (live[j] === '}') depth -= 1;
        j += 1;
      }
      const close = j - 1;

      if (prelude.startsWith('@')) {
        const inner = conditional || CONDITIONAL_AT_RULE.test(prelude);
        // Steht die Gruppe IN einer Style-Regel, gelten ihre eigenen
        // Deklarationen dem Elternselektor: `.list-scroller { @media … {
        // max-width: 20rem } }`. Ohne diesen Zweig verschwindet die Kappung.
        if (parents.length) {
          const own = ownDeclarations(live.slice(i + 1, close));
          if (own.trim()) rules.push({ selectors: parents, body: own, conditional: inner });
        }
        parse(i + 1, close, inner, parents);
      } else {
        const own = prelude.split(',').map((sel) => sel.trim()).filter(Boolean);
        const selectors = parents.length
          ? own.flatMap((sel) => parents.map((parent) => (sel.includes('&')
            ? sel.replace(/&/g, parent)
            : `${parent} ${sel}`)))
          : own;
        rules.push({ selectors, body: ownDeclarations(live.slice(i + 1, close)), conditional });
        parse(i + 1, close, conditional, selectors);
      }

      i = close + 1;
      start = i;
    }
  };

  parse(0, live.length, false, []);
  return rules;
}

// Flacher Regelblock-Scanner. At-Rule-Präludien (@media, @supports, @container)
// fallen automatisch weg, weil [^{}]* kein '{' fressen kann und der Selektor
// dann mit '@' beginnt.
function cssRules(css) {
  const rules = [];
  for (const [, rawSelector, body] of stripCssComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = rawSelector.replace(/\s+/g, ' ').trim();
    if (!selector || selector.startsWith('@')) continue;
    rules.push({ selectors: selector.split(',').map((s) => s.trim()), body });
  }
  return rules;
}

// Hier stand `module-head families stay split: in-page tabs vs route clusters`.
// Er schrieb die IMPLEMENTIERUNGSWAHL fest - `wireTablist` gegen
// `renderSubTabs`, je Modul namentlich - und leitete daraus ab, wer einen
// sichtbaren Titel traegt. Genau das war das Kriterium, das Session 8 als
// „aus Layout-Gruenden" entlarvt hat: eine Beobachtung, keine Regel. Er hielt
// deshalb die Gesundheit als Sonderfall fest, statt sie in ein bestehendes
// Muster einzureihen. Die Zusage prueft jetzt
// `ob ein Seitentitel ueber einer Leiste steht, entscheidet der module:-Wert
// der Zielroute` (Redesign Runde 6, Phase 2) - ueber die deklarative
// Routenliste statt ueber drei Modulnamen. Zwei Guards fuer dieselbe Zusage
// waeren zwei Wahrheiten.

test('priority badges and meal labels meet WCAG AA contrast in both themes', () => {
  const tokens = read('../public/styles/tokens.css');
  const rootBlock = rootBody(tokens);
  const darkBlock = darkAttrBlock(tokens);
  assert.ok(rootBlock, 'expected a :root token block');
  assert.ok(darkBlock, 'expected a [data-theme="dark"] block');

  const light = parseTokenMap(rootBlock);
  const dark = new Map(light);
  for (const [key, value] of parseTokenMap(darkBlock[1])) dark.set(key, value);

  const pairs = [
    ['--color-priority-low', '--color-priority-low-bg'],
    ['--color-priority-medium', '--color-priority-medium-bg'],
    ['--color-priority-high', '--color-priority-high-bg'],
    ['--color-priority-urgent', '--color-priority-urgent-bg'],
  ];

  for (const [theme, map] of [['light', light], ['dark', dark]]) {
    const surface = resolveColor('--color-surface-work', map);
    for (const [foregroundToken, backgroundToken] of pairs) {
      const foreground = resolveColor(foregroundToken, map);
      const background = compositeColor(resolveColor(backgroundToken, map), surface);
      const ratio = contrastRatio(foreground, background);
      assert.ok(
        ratio >= 4.5,
        `${theme}: ${foregroundToken} on ${backgroundToken} is ${ratio.toFixed(2)}:1`,
      );
    }

    for (const mealToken of ['--meal-breakfast', '--meal-lunch', '--meal-dinner', '--meal-snack']) {
      const mealColor = resolveColor(mealToken, map);
      const mealRatio = contrastRatio(mealColor, surface);
      assert.ok(mealRatio >= 4.5, `${theme}: ${mealToken} is ${mealRatio.toFixed(2)}:1`);
    }
  }
});

// R19 (Critique 2026-10-16): Fruehstueck #A85D00 und Snack #C2410C waren kaum
// zu trennen, Abendessen trug das Markenviolett. Die vier Mahlzeittoene liegen
// jetzt in beiden Themes deutlich auseinander (Rotanteil-Abstand als grobe
// Huerde), und keiner ist der Akzent.
test('R19: Mahlzeittoene sind vier Toene, und keiner ist der Akzent', () => {
  const tokens = read('../public/styles/tokens.css');
  const rootBlock = rootBody(tokens);
  const light = parseTokenMap(rootBlock);
  const dark = new Map(light);
  for (const [key, value] of parseTokenMap(darkAttrBlock(tokens)[1])) dark.set(key, value);
  const meals = ['--meal-breakfast', '--meal-lunch', '--meal-dinner', '--meal-snack'];
  for (const [theme, map] of [['light', light], ['dark', dark]]) {
    const rgb = (name) => { const h = resolveColor(name, map).replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
    const accent = resolveColor('--color-accent', map).toLowerCase();
    for (const m of meals) assert.notEqual(resolveColor(m, map).toLowerCase(), accent, `${theme}: ${m} ist der Akzent`);
    for (let i = 0; i < meals.length; i++) for (let j = i + 1; j < meals.length; j++) {
      const [a, b] = [rgb(meals[i]), rgb(meals[j])];
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      assert.ok(dist >= 80, `${theme}: ${meals[i]} und ${meals[j]} liegen nur ${dist.toFixed(0)} auseinander`);
    }
  }
});

/**
 * Locks in the Tandoor badge contrast fix from the recipe-provider-adapter
 * review (was 4.24:1, below WCAG AA). Discovers the provider list from the
 * actual `.source-badge--<provider>` CSS rules in recipes.css instead of
 * hardcoding 'mealie'/'tandoor' here - a future third provider's badge falls
 * under this same check automatically, without this test needing an edit.
 */
test('recipe provider source badges meet WCAG AA contrast in both themes', () => {
  const recipesCss = read('../public/styles/recipes.css');
  const providers = [...recipesCss.matchAll(
    /\.source-badge--([\w-]+)\s*\{\s*background:\s*var\(--source-\1-light\);\s*color:\s*var\(--source-\1\);\s*\}/g,
  )].map((m) => m[1]);
  assert.ok(providers.length >= 2, `expected at least the mealie/tandoor badge rules, found ${providers.length}`);

  const { light, dark } = themeTokenMaps();
  for (const [theme, map] of [['light', light], ['dark', dark]]) {
    for (const provider of providers) {
      const foreground = resolveColor(`--source-${provider}`, map);
      const background = resolveColor(`--source-${provider}-light`, map);
      assert.ok(foreground && background, `${theme}: --source-${provider}/-light must resolve to hex colors`);
      const ratio = contrastRatio(foreground, background);
      assert.ok(
        ratio >= 4.5,
        `${theme}: --source-${provider} (${foreground}) on --source-${provider}-light (${background}) ` +
        `is ${ratio.toFixed(2)}:1, below WCAG AA 4.5:1`,
      );
    }
  }
});

// Der Aktivitäts-Feed übersetzt über `splitExpenses.activityType.<type>`, wobei
// <type> ungeprüft aus der DB-Spalte kommt. Fehlt der Key, rendert t() den Key
// selbst (i18n.js: `?? key`) — im Feed stand so sichtbar
// „splitExpenses.activityType.expense_added". Ursache waren zwei Typen, die nur
// scripts/seed-demo.js erfand (expense_added, settlement_added), plus eine echte
// Lücke: member_removed schreibt der Server seit jeher, übersetzt war es nie.
// Handgepflegte Listen haben das nicht gefunden — dieser Guard leitet die Typen
// aus dem Quellcode ab, damit jeder neue activity()-Aufruf seinen Key erzwingt.
test('split activity feed translates every type the backend writes', () => {
  const sources = {
    'server/routes/split-expenses/core.ts': read('../server/routes/split-expenses/core.ts'),
    'server/routes/split-expenses/groups.ts': read('../server/routes/split-expenses/groups.ts'),
    'server/routes/split-expenses/expenses.ts': read('../server/routes/split-expenses/expenses.ts'),
    'server/routes/split-expenses/balances.ts': read('../server/routes/split-expenses/balances.ts'),
    'server/routes/split-expenses/activity.ts': read('../server/routes/split-expenses/activity.ts'),
    'server/routes/split-expenses/recurring.ts': read('../server/routes/split-expenses/recurring.ts'),
    'server/services/split-expenses-scheduler.js': read('../server/services/split-expenses-scheduler.js'),
    'scripts/seed-demo.js': read('../scripts/seed-demo.js'),
    // Migrationen, die selbst in expense_activity schreiben (v226:
    // 'ledger_restored'). Gelesen wird jede Migrationsdatei, die
    // `INSERT INTO expense_activity` enthaelt - nicht die ganze db.js: dort
    // stehen Listen wie IN ('expense', 'expense_reversal', ...) oder
    // ('admin', 'member'), die das Regex als Typen laese. Welche Dateien
    // Migrationen sind, sagt server/migrations/index.ts (die Laufliste).
    ...(() => {
      const index = read('../server/migrations/index.ts');
      const files = [...index.matchAll(/^import m\d{4} from '\.\/(\d{4}\.ts)';$/gm)].map((m) => m[1]);
      assert.ok(files.length >= 284, `server/migrations/index.ts nennt nur ${files.length} Migrationen - Leser passt nicht mehr`);
      const writers = {};
      for (const file of files) {
        const entry = read(`../server/migrations/${file}`);
        if (!entry.includes('INSERT INTO expense_activity')) continue;
        writers[`server/migrations/${file}`] = entry;
      }
      assert.ok(Object.keys(writers).length >= 1, 'keine Migration schreibt in expense_activity - Zerlegung von MIGRATIONS passt nicht mehr');
      return writers;
    })(),
  };

  // activity(groupId, actor, 'type', …) bzw. insertActivity(db, …, 'type', …).
  // Der Typ ist das String-Literal vor dem entity_type-Argument; ein Aufruf
  // wählt ihn per Ternary (recurring_resumed/recurring_paused), daher der
  // optionale Vorlauf-Zweig.
  const ENTITY_TYPES = String.raw`'(?:expense|group|member|settlement|recurring_expense)'`;
  const found = new Map();
  for (const [file, src] of Object.entries(sources)) {
    const pattern = new RegExp(String.raw`(?:'([a-z_]+)'\s*:\s*)?'([a-z_]+)',\s*${ENTITY_TYPES}`, 'g');
    for (const [, ternaryBranch, type] of src.matchAll(pattern)) {
      for (const found_type of [ternaryBranch, type]) {
        if (found_type && !found.has(found_type)) found.set(found_type, file);
      }
    }
  }

  // Ein zu kleiner Treffersatz hieße, das Regex passt nicht mehr auf den
  // Quellcode — der Guard wäre dann still wirkungslos statt rot.
  assert.ok(found.size >= 15, `erwartet mindestens 15 Aktivitätstypen, gefunden: ${[...found.keys()].join(', ')}`);

  const de = JSON.parse(read('../public/locales/de.json'));
  const translated = Object.keys(de.splitExpenses.activityType);

  const untranslated = [...found].filter(([type]) => !translated.includes(type));
  assert.deepEqual(
    untranslated.map(([type, file]) => `${type} (${file})`),
    [],
    'jeder geschriebene Aktivitätstyp braucht splitExpenses.activityType.<type> — sonst rendert der Feed den rohen Key',
  );

  // Gegenrichtung: übersetzte Typen, die niemand schreibt, sind entweder tot
  // oder ein Tippfehler gegenüber dem, was der Server tatsächlich einträgt.
  const unwritten = translated.filter((type) => !found.has(type));
  assert.deepEqual(unwritten, [], 'verwaiste activityType-Keys — kein Codepfad schreibt diesen Typ');
});

// ============================================================
// Konsistenz-Audit (UX/UI): Invarianten, die der Audit hergestellt hat.
// Jeder Guard hier hält genau einen Befund geschlossen — die Befunde
// entstanden alle in Bereichen, in denen vorher kein Test hinsah.
// ============================================================

function stylesheetFiles() {
  return readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((file) => file.endsWith('.css'))
    .map((file) => ({ file, css: read(`../public/styles/${file}`) }));
}

test('Viewport-Breakpoints halten den Kontrakt aus tokens.css §11c', () => {
  // Vier strukturelle Grenzen plus ihre max-width-Komplemente. Alles andere
  // ist eine private Schwelle, an der genau ein Modul anders umbricht als der
  // Rest der App. Komponenten-interne Umbrüche gehören in @container-Queries
  // (die dieser Guard bewusst nicht anfasst) oder in fluide clamp()-Werte.
  const allowed = new Set([639, 640, 767, 768, 1023, 1024, 1439, 1440]);
  const offenders = [];

  for (const { file, css } of stylesheetFiles()) {
    for (const match of css.matchAll(/@media[^{]*?\((?:min|max)-width:\s*(\d+)px\)/g)) {
      const px = Number(match[1]);
      if (!allowed.has(px)) {
        const line = css.slice(0, match.index).split('\n').length;
        offenders.push(`${file}:${line} → ${px}px`);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    'nicht-kanonischer Viewport-Breakpoint — erlaubt sind nur 640/768/1024/1440 (+ Komplemente)',
  );
});

test('die Höhen-Achse der Größenklasse hält denselben Kontrakt', () => {
  // DIE ZWEITE ACHSE BRAUCHT DENSELBEN GUARD, und dass sie ihn bis 2026-08-10
  // nicht hatte, ist der Beleg: der Guard darüber liest ausschließlich
  // `min|max-width`, und so stand seit dem HIG-Rollout ein `max-height: 500px`
  // in layout.css, das §11c gar nicht kannte — genau die private Schwelle, die
  // die Breiten-Achse seit jeher verbietet. Eine Achse ohne Guard driftet, und
  // zwar unbemerkt, weil niemand nach ihr sucht.
  //
  // EINE Grenze (--bp-short) plus ihr Komplement. Wer eine zweite braucht,
  // trägt sie in §11c ein und begründet sie dort — nicht hier.
  //
  // DIE RICHTUNG GEHÖRT ZUR ZAHL, und ohne sie war dieser Guard blind für den
  // einen Verstoß, den es beim Schreiben schon gab: `typography.css` stand auf
  // `max-height: 500px`, alle sieben anderen Blöcke auf 499. Bei exakt 500px
  // Viewporthöhe fiel der Titel damit auf den Inline-Schnitt, während
  // layout.css noch die Large-Title-Zeile baute. Eine Menge aus {499, 500}
  // erlaubt beide Zahlen in beide Richtungen und kann genau das nicht sehen.
  //
  // `max-height` ist das Komplement (< 500, also 499), `min-height` die Grenze
  // selbst (>= 500).
  const allowed = { max: 499, min: 500 };
  const offenders = [];

  for (const { file, css } of stylesheetFiles()) {
    for (const match of css.matchAll(/@media[^{]*?\((min|max)-height:\s*(\d+)px\)/g)) {
      const px = Number(match[2]);
      if (px !== allowed[match[1]]) {
        const line = css.slice(0, match.index).split('\n').length;
        offenders.push(`${file}:${line} → ${match[1]}-height: ${px}px`);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    'nicht-kanonische Höhen-Schwelle — erlaubt sind nur `max-height: 499px` und '
    + '`min-height: 500px`, siehe tokens.css §11c und DESIGN.md „Die Chrome-Regel"',
  );
});

test('Icon-Größen kommen aus der Utility-Skala, nie aus Inline-Styles', () => {
  const offenders = [];
  for (const path of walkFrontendFiles('../public/pages/')
    .concat(walkFrontendFiles('../public/settings/'))
    .concat(walkFrontendFiles('../public/components/'))
    .concat(walkFrontendFiles('../public/utils/'))) {
    const src = read(path);
    // <i data-lucide="…"> mit inline gesetzter Breite/Höhe im selben Tag
    for (const match of src.matchAll(/<i\b[^>]*data-lucide[^>]*>/g)) {
      if (/(?:style="[^"]*(?:width|height)|(?:^|\s)(?:width|height)=)/.test(match[0])) {
        const line = src.slice(0, match.index).split('\n').length;
        offenders.push(`${path}:${line}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'Icon-Größe inline gesetzt — icon-sm/md/lg/xl verwenden (Werte: --icon-* in tokens.css)',
  );
});

// R22 (S4, D8): EIN ZEILENEINZUG. Die geteilte Zeile (`.list-row`) steht
// waagerecht auf --space-3 (12px), die benannte Stufe `--roomy` und Zeilen, die
// mit einem 16er Traeger fluchten (Dosis, Besuche), auf --space-4. Gemessen bei
// 390px standen zwei Listen darunter auf 8px: Aufgaben (die mobile Polsterung
// galt auch waagerecht) und Agenda (eigene Polsterung rundum).
const ROW_CLASSES = ['list-row', 'agenda-event', 'task-card__main', 'shopping-item', 'recipe-row', 'pantry-row',
  'contact-item', 'birthday-item', 'budget-entry', 'document-row', 'documents-folder-item', 'rw-standing',
  'rw-ledger-row', 'health-dose', 'health-area-row', 'housekeeping-visit-row',
  // Die Listen-Kacheln der Uebersicht (DW-P1-4): ihre Zeilen standen auf
  // 0 (Aufgaben, Termine, Geburtstage) oder 8px (Countdown, Vorrat, Schichtplan,
  // Entsorgung) und lehnten sich an das Polster der Kachel; jetzt fluchten sie
  // mit dem 16er Traeger (`.widget__rows > .list-row`, --space-4).
  'task-item', 'event-item', 'birthday-widget-item', 'countdown-item', 'pantry-widget-row', 'schedule-widget-row',
  'waste-widget-row', 'shopping-widget-list', 'rewards-member'];
test('D8: keine Zeilenliste steht waagerecht unter dem Einzug der geteilten Zeile', () => {
  const narrow = /var\(--space-(?:0h|1|1h|2)\)|\b0\b|\d+px/;
  const leaf = new RegExp(`\\.(?:${ROW_CLASSES.join('|')})(?![\\w-])[^\\s>+~]*$`);
  const offenders = [];
  for (const { file, css } of stylesheetFiles()) {
    for (const { selector, body, at } of eachRule(css)) {
      if (!selector.split(',').some((x) => leaf.test(x.trim()))) continue;
      const decl = (prop) => body.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`))?.[1]?.trim();
      const pad = decl('padding');
      const inline = decl('padding-inline');
      const parts = pad ? pad.split(/\s+(?![^(]*\))/) : [];
      const padInline = parts.length === 1 ? parts[0] : parts.length >= 2 ? parts[1] : null;
      const effective = inline ?? (pad && !/--list-row-pad/.test(pad) ? padInline : null);
      if (effective && narrow.test(effective)) offenders.push(`${file}: ${selector.trim().slice(0, 70)} -> ${effective} ${at.join(' ')}`);
      const rowPad = decl('--list-row-pad');
      if (rowPad && narrow.test(rowPad) && !inline) offenders.push(`${file}: ${selector.trim().slice(0, 70)} --list-row-pad ${rowPad} gilt auch waagerecht ${at.join(' ')}`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('Dialoge laufen über die Modal-Komponente, nicht über native Browser-Dialoge', () => {
  // window.confirm blockiert den Thread, ignoriert das Design-System, hat
  // keinen Fokus-Trap und keine Danger-Farbe. confirmModal/promptModal/
  // selectModal aus components/modal/ decken alle Fälle ab.
  const native = /(?:\bwindow\.(?:confirm|alert|prompt)\s*\(|(?:^|[^.\w])(?:confirm|alert|prompt)\s*\()/;
  const offenders = [];

  for (const path of walkFrontendFiles('../public/pages/')
    .concat(walkFrontendFiles('../public/settings/'))
    .concat(walkFrontendFiles('../public/components/'))
    .concat(walkFrontendFiles('../public/utils/'))) {
    read(path).split('\n').forEach((line, index) => {
      if (native.test(line)) offenders.push(`${path}:${index + 1}`);
    });
  }

  assert.deepEqual(offenders, [], 'nativer Browser-Dialog — confirmModal/promptModal aus components/modal/ verwenden');
});

/**
 * DIE KONZENTRIK-REGEL HAT KEINEN GUARD, UND DAS IST DIE ENTSCHEIDUNG.
 *
 * Sie sagt: der innere Radius ist der aeussere minus Abstand
 * (`calc(var(--radius-*) - Npx)`). Statisch ist ablesbar, ob eine
 * Verschachtelung GERECHNET wurde - fuenf Fundstellen tun es -, aber nicht, ob
 * sie RICHTIG gerechnet wurde, und schon gar nicht, wo sie FEHLT.
 *
 * Auf Ebene 4 ist die erste Haelfte messbar, und sie wurde gemessen
 * (`.impeccable/redesign-tools/tree-probe.mjs`, 78 Zustaende): 56 Eltern-Kind-
 * Paare mit zwei Radien, 14 verschiedene, davon 8 anwendbar - alle acht mit
 * einer Abweichung von 0 oder 1px. Die Toleranz waere sogar begruendbar
 * gewesen: der engste Abstand der Radius-Skala betraegt 2px (--radius-sm 10 auf
 * --radius-md 12), also muss sie <= 1px sein, und genau dort endet die
 * gemessene Verteilung.
 *
 * GEBAUT WURDE SIE TROTZDEM NICHT, weil sie die Frage nicht beantwortet. Ein
 * Kind OHNE Radius bildet kein Paar; die Sonde kann deshalb nur bestaetigen,
 * was die Regel bereits anerkennt - dieselbe Signatur wie eine Allowlist, nur
 * in Sondenform. Und sie kostet dafuer einen vollen Baumlauf.
 *
 * ZWEI ANWENDBARKEITSBEDINGUNGEN sind beim Messen aufgefallen und gehoeren
 * hierher, weil ohne sie jede kuenftige Fassung dieselben Fehltreffer meldet:
 *   1. Eine KAPSEL ist keine verschachtelte Rundung. `--radius-full` ist 9999px
 *      und heisst „so rund wie moeglich" - es gibt dort keinen aeusseren
 *      Radius, von dem ein innerer abgeleitet werden koennte. Kapseln machten
 *      22 der ersten 32 Paare aus.
 *   2. Ist der Abstand GROESSER als der aeussere Radius, beruehrt die Ecke des
 *      Kindes die aeussere Kruemmung nicht mehr, und sein Radius ist frei. Die
 *      erste Fassung rechnete dort `max(0, aussen - abstand)` = 0 und meldete
 *      vier Fehltreffer in Folge, alle mit Abstand 20 gegen aussen 16.
 */
test('border-radius wird ausschließlich über Radius-Tokens gesetzt', () => {
  const offenders = [];
  for (const { file, css } of stylesheetFiles()) {
    if (file === 'tokens.css') continue;
    for (const match of css.matchAll(/border-radius(?:-[a-z-]+)?:\s*([^;}]+)/g)) {
      const value = match[1].trim();
      if (/^(0|none|inherit|initial|unset)$/.test(value)) continue;
      if (/%|var\(--radius/.test(value)) continue;
      const line = css.slice(0, match.index).split('\n').length;
      offenders.push(`${file}:${line} → ${value}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'roher border-radius — --radius-* aus tokens.css verwenden (calc(var(--radius-x) ± Npx) ist erlaubt)',
  );
});

test('der neutralisierte Modal-Footer ist eine Klasse, kein Inline-Style', () => {
  // Zwanzig Stellen bauten border/padding/margin desselben Footers inline nach —
  // mit drei verschiedenen Abständen (space-4/5/6) für dieselbe Rolle.
  const offenders = [];
  for (const path of walkFrontendFiles('../public/pages/')
    .concat(walkFrontendFiles('../public/settings/'))
    .concat(walkFrontendFiles('../public/components/'))) {
    const src = read(path);
    for (const match of src.matchAll(/<div[^>]*modal-panel__footer[^>]*>/g)) {
      if (/style="/.test(match[0])) {
        offenders.push(`${path}:${src.slice(0, match.index).split('\n').length}`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'Modal-Footer inline neutralisiert — modal-panel__footer--plain verwenden');

  const layout = read('../public/styles/layout.css');
  assert.match(
    layout,
    /\.modal-panel__footer\.modal-panel__footer--plain\s*\{/,
    'die --plain-Variante braucht Spezifität (0,2,0), sonst gewinnt die Basisregel',
  );
});

// Vier Primitives standen für dieselbe Boolean-Entscheidung nebeneinander:
// `toggle-row`, `settings-toggle`, der iOS-Switch aus `toggle`/`toggle__track`
// und nackte Checkboxen (Critique 2026-07-27). Ursache war die Lücke im
// Komponenten-Set - solange `components.js` keinen Schalter anbot, erfand jedes
// neue Blatt eine weitere Variante.
test('Settings-Schalter kommen aus toggleRowHtml oder switchTemplate, nicht aus handgeschriebenem Markup', () => {
  const components = read('../public/settings/components.ts');
  assert.match(read('../public/components/toggle-row.ts'), /export function toggleRowHtml\(/);
  assert.match(components, /export function switchTemplate\(/);

  const offenders = [];
  for (const path of walkFrontendFiles('../public/settings/')) {
    if (path.endsWith('settings/components.ts')) continue;
    const src = read(path);

    // Handgeschriebenes `<label class="toggle-row">` und die drei Ausweich-
    // Primitives sind ab hier Bugs.
    for (const pattern of [
      /<label[^>]*class="[^"]*\btoggle-row\b/g,
      /class="[^"]*\bsettings-toggle\b/g,
      /class="[^"]*\btoggle__track\b/g,
    ]) {
      for (const match of src.matchAll(pattern)) {
        offenders.push(`${path}:${src.slice(0, match.index).split('\n').length}`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'Schalter über toggleRowHtml()/switchTemplate() bauen');

  // Und die tote Klasse darf nicht zurückkommen: `settings-notice` stand in
  // admin-email im Markup, ohne je in public/styles/ definiert zu sein.
  const styles = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((file) => file.endsWith('.css'))
    .map((file) => read(`../public/styles/${file}`))
    .join('\n');
  assert.ok(!styles.includes('.settings-notice'), 'settings-notice ist keine echte Klasse');
  for (const path of walkFrontendFiles('../public/settings/')) {
    assert.ok(
      !/class(Name)?\s*=\s*["'][^"']*\bsettings-notice\b/.test(read(path)),
      `${path} referenziert die klassenlose settings-notice`,
    );
  }
});

// Neun Blätter holten `GET /preferences` jeweils selbst; fünf Blattwechsel
// kosteten fünf identische Requests (Critique 2026-07-27).
test('Settings-Blätter lesen und schreiben Preferences über den geteilten Cache', () => {
  const offenders = [];
  for (const path of walkFrontendFiles('../public/settings/')) {
    if (path.endsWith('preferences-cache.ts')) continue;
    const src = read(path);
    for (const match of src.matchAll(/api\.(get|put)\(\s*['"]\/preferences['"]/g)) {
      offenders.push(`${path}:${src.slice(0, match.index).split('\n').length}`);
    }
  }
  assert.deepEqual(offenders, [], 'getPreferences()/savePreferences() aus preferences-cache.js verwenden');

  const cache = read('../public/settings/preferences-cache.ts');
  assert.match(cache, /export function resetPreferencesCache\(/);
  // Der Cache muss beim Schreiben fallen, sonst rendert das nächste Blatt einen
  // Stand, den der Server nicht mehr hat.
  assert.match(cache, /finally\s*\{\s*pending = null;/);
  // Dass ein neuer Besuch ihn verwirft, haelt test-settings-loading-browser.js.
});

// Ein fehlender Import ist im Blatt ein ReferenceError zur Render-Zeit, den
// keine Quelltext-Assertion sieht: das Blatt landet im Retry-State, die Suite
// bleibt grün. Genau so ist toggleRowHtml in modules-navigation durchgerutscht.
test('jedes Settings-Blatt importiert die geteilten Helfer, die es aufruft', () => {
  const sharedModules = [
    'settings/components.ts',
    'components/toggle-row.ts',
    'settings/preferences-cache.ts',
    'settings/weather-location.ts',
    'shell/module-order.ts',
    'settings/currency.ts',
    'components/currency-select.ts',
    'utils/region-presets.ts',
  ];
  const owners = new Map();
  for (const mod of sharedModules) {
    const src = read(`../public/${mod}`);
    for (const match of src.matchAll(/export (?:async )?function (\w+)|export const (\w+)/g)) {
      owners.set(match[1] ?? match[2], mod);
    }
  }
  assert.ok(owners.has('toggleRowHtml'), 'Der Guard braucht die Export-Liste, sonst prüft er nichts');

  const missing = [];
  for (const path of walkFrontendFiles('../public/settings/')) {
    if (sharedModules.some((mod) => path.endsWith(mod))) continue;
    const src = read(path);
    const imported = new Set(
      [...src.matchAll(/import\s*\{([^}]*)\}\s*from/gs)]
        .flatMap((match) => match[1].split(','))
        .map((part) => part.trim().split(/\s+as\s+/).pop().trim())
        .filter(Boolean),
    );
    for (const [name, mod] of owners) {
      if (new RegExp(`\\b${name}\\s*\\(`).test(src) && !imported.has(name)) {
        missing.push(`${path}: ruft ${name}() aus ${mod}, importiert es aber nicht`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

// Rechtevergabe war bei 390px die schlechteste Flaeche in Settings, ausgerechnet
// bei der Aufgabe mit den groessten sozialen Folgen: 32px-Chips, 32px-Modus-
// umschalter und 34x30px-Zugriffsstufen, deren Klartext nur im `title` stand -
// und `title` erscheint auf Touch nie (Critique 2026-07-27).
test('Rechtevergabe ist mit dem Finger bedienbar', () => {
  const css = settingsStyles();
  // Die Chips der Subjekt-Auswahl bleiben am Finger ein volles Ziel.
  assert.ok(css.includes('@media (max-width: 1023px), (pointer: coarse)'), 'Touch endet nicht bei 767px');
  assert.match(css, /\.perm-chip \{ min-height: var\(--target-base\); \}/);
  // Die Zeile ist ein Fingerziel hoch: dieselbe Regel wie jede Einstellungszeile.
  assert.match(css, /\.settings-group > \.settings-setting-row \{[^}]*min-height: var\(--target-lg\);/s);
  assert.doesNotMatch(css, /\.perm-seg\b/, 'die Segment-Regeln sind weg');
});

// `hidden` muss auf der Settings-Flaeche wirken: `.settings-form` setzt
// display:flex mit derselben Spezifitaet wie das UA-`[hidden]` und stand
// spaeter im Stylesheet, also blieb ein verborgenes Formular sichtbar. Seit D13
// (Critique R21) fuer die ganze App in reset.css. Dass die Sicherung nach einem
// Ladefehler Meldung und "Erneut versuchen" zeigt statt eines leeren
// Formulars: test:settings-admin-backup-browser.
test('eine Regel in reset.css haelt jedes [hidden], auch gegen display:flex', () => {
  assert.match(
    read('../public/styles/reset.css'),
    /\[hidden\]:not\(\[hidden="until-found"\]\) \{\s*display: none !important;/,
  );
});

// Ueber http im Heimnetz gibt es `navigator.clipboard` nicht. Ein Aufruf
// `await navigator.clipboard?.writeText(x)` wirft dann nicht, sondern liefert
// still `undefined` - und gleich danach stand der Erfolgs-Toast, obwohl nichts
// kopiert war (#2487: API-Token und Feed-URL). Der Guard misst den Aufruf
// selbst: eine optionale Kette direkt vor dem Aufruf von writeText ist immer
// dieser Fehler; die Pruefung `if (navigator.clipboard?.writeText)` davor ist
// erlaubt, weil dort keine Klammer folgt.
test('kein Kopier-Aufruf verschluckt die fehlende Zwischenablage per optionaler Kette', () => {
  const silent = /clipboard\?\.writeText\s*\(|writeText\?\.\s*\(/;
  const files = [
    ...walkFrontendFiles('../public/'),
    ...readdirSync(new URL('../tools/installer/', import.meta.url)).filter((f) => /\.(?:html|js|ts)$/.test(f)).map((f) => `../tools/installer/${f}`),
  ];
  const offenders = [];
  for (const file of files) {
    const lines = withoutCommentsKeepingLines(read(file)).split('\n');
    lines.forEach((line, i) => {
      if (silent.test(line)) offenders.push(`${file.replace(/^\.\.\//, '')}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], 'writeText ohne Zwischenablage meldet sonst Erfolg');
});

// `housekeeping.deleteTaskConfirm` schrieb `{name}` statt `{{name}}` - in allen
// 23 Locales. Der Loesch-Dialog der Haushaltshilfe zeigte woertlich
// `Aufgabe "{name}" wirklich loeschen?` (public/pages/housekeeping.js:507).
// Der Guard prueft die ganze Klasse, nicht den einen Key.
test('kein Locale-String traegt einen einfach geklammerten Platzhalter', () => {
  const offenders = [];
  for (const file of readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'))) {
    const data = JSON.parse(read(`../public/locales/${file}`));
    const walk = (node, path) => {
      for (const [key, value] of Object.entries(node)) {
        const at = path ? `${path}.${key}` : key;
        if (typeof value === 'string') {
          // `{x}` ohne doppelte Klammern - t() interpoliert nur `{{x}}`.
          const single = value.match(/(?<!\{)\{[a-zA-Z_][a-zA-Z0-9_]*\}(?!\})/g);
          if (single) offenders.push(`${file}: ${at} -> ${single.join(', ')}`);
        } else if (value && typeof value === 'object') {
          walk(value, at);
        }
      }
    };
    walk(data, '');
  }
  assert.deepEqual(offenders, []);
});

test('settings.css haelt Zeilenlaenge, Token-Disziplin und keine toten Regeln', () => {
  const css = settingsStyles();

  // Fließtext lief ueber die volle Content-Spalte (gemessene 794-896px bei
  // 1440px). Der Wert ist an echtem Satztext kalibriert, siehe Kommentar dort.
  assert.match(
    css,
    /\.settings-page \.form-hint,\s*\.settings-page \.settings-card-description,\s*\.settings-page \.settings-leaf-header__description \{\s*max-width: 50ch;/,
  );

  // 23x `1px solid` gegen 21x `var(--space-px) solid` in derselben Datei.
  assert.equal([...css.matchAll(/\b1px solid\b/g)].length, 0, 'Rahmenbreite kommt aus --space-px');

  // Tote Regeln: der Mobile-Override auf einen Breadcrumb, der unter 768px
  // `display: none` ist, und eine Klasse, die shell.js nie erzeugt.
  // Auf den Selektor prüfen, nicht auf das Wort: der Kommentar an der Fundstelle
  // nennt die entfernte Klasse absichtlich.
  assert.ok(
    !/^\s*\.settings-breadcrumb__current\b/m.test(css),
    'shell.js erzeugt settings-breadcrumb__item--current, nicht __current',
  );
  const shell = settingsShellSource();
  for (const cls of ['settings-breadcrumb__item--current', 'settings-breadcrumb__link']) {
    assert.ok(shell.includes(cls), `${cls} muss im Markup vorkommen, sonst ist die CSS-Regel tot`);
  }

  // Design-Werte gehoeren nicht ins JS. Die Tonlagen stehen seit 2026-09-24
  // mit `.form-hint` in layout.css (siehe den Guard darunter).
  assert.match(read('../public/styles/layout.css'), /\.form-hint--success \{ color: var\(--color-success\); \}/);
  // Die Regel fuer gesperrte Felder stand hier (`.settings-page
  // .form-input:disabled`) und steht seit 2026-10-08 fuer die ganze App an der
  // Feldhaut. Dass kein Blatt den Zustand auf eigene Art malt, haelt der Guard
  // "ein gesperrtes Feld sieht gesperrt aus" (Schritt 7) - fuer jedes Blatt und
  // ohne eine Zusatzregel zu verbieten, die nur ergaenzt.
});

/*
 * GETEILTE KLASSEN STEHEN IN EINEM BLATT, DAS JEDE ROUTE LAEDT (Critique 2026-09-24).
 *
 * `.form-hint` lebte in settings.css, `.btn--sm` in rewards.css. Der Router
 * laedt pro Route genau EIN Seiten-Blatt, und beide Klassen stehen in fast
 * jedem Modul: ausserhalb ihrer Heimatroute fiel jede Hinweiszeile auf den
 * Koerpertext zurueck (16px, volle Primaertinte; im Termin-Dialog an sieben
 * Stellen), und jeder kleine Knopf war ein normaler (rund hundert Stellen).
 * Kalender, Budget, Kontakte, Dokumente und die Fasten-Bausteine trugen fuer
 * den Hinweis Kopien oder Ersatzklassen.
 *
 * Zwei Fragen je Klasse: Steht die Basisregel genau einmal, und zwar in einem
 * Blatt, das index.html verlinkt? Und traegt kein anderes Blatt eine Kopie
 * davon - eine Regel, deren letztes Glied die Klasse ist und die eine ihrer
 * tragenden Eigenschaften setzt? Eine Anpassung im Kontext, die keine davon
 * setzt (`.settings-page .form-hint { max-width }`, `.caldav-account-actions
 * .btn--sm:first-child { flex }`), bleibt erlaubt.
 */
const SHARED_CLASSES = [
  { cls: 'form-hint', props: ['font-size', 'color'] },
  { cls: 'btn--sm', props: ['min-height', 'padding', 'font-size'] },
];

for (const { cls, props } of SHARED_CLASSES) {
  test(`.${cls} steht in einem global geladenen Blatt, und kein Modul traegt eine Kopie`, () => {
    const html = withoutHtmlComments(read('../public/index.html'));
    const globals = new Set([...html.matchAll(/<link rel="stylesheet" href="\/styles\/([\w-]+\.css)"/g)].map((m) => m[1]));
    assert.ok(globals.has('layout.css'), 'index.html nennt layout.css nicht mehr - die globalen Blaetter sind nicht mehr lesbar');
    const own = new RegExp(`(?:^|[\\s>+~])\\.${cls}$`);
    const sets = new RegExp(`(?:^|[;{\\s])(?:${props.join('|')})\\s*:`);
    const homes = [];
    const copies = [];
    for (const { file, css } of stylesheetFiles()) {
      for (const { selector, body, at } of eachRule(css)) {
        for (const sel of selector.split(',').map((x) => x.trim())) {
          if (sel === `.${cls}` && at.length === 0) homes.push(file);
          else if (sel !== `.${cls}` && own.test(sel) && sets.test(body)) copies.push(`${file}: ${sel}`);
          else if (sel === `.${cls}` && !globals.has(file)) copies.push(`${file}: ${sel} (in ${at.join(' ')})`);
        }
      }
    }
    assert.equal(homes.length, 1, `die Basisregel .${cls} steht ${homes.length}x: ${homes.join(', ')}`);
    assert.ok(globals.has(homes[0]),
      `.${cls} steht in ${homes[0]} - das laedt der Router nur auf seiner Route, ueberall sonst traegt die Klasse nichts`);
    assert.deepEqual(copies, [], `eine Kopie von .${cls} in einem Seiten-Blatt - die Regel ist global, die Kopie verdeckt, wenn sie fehlt`);
  });
}

// R22 (S4): Hinweistexte brechen ohne Waise. `.form-hint` steht in fast jedem
// Modul und unter jeder Einstellungsgruppe (`.settings-group__footer` traegt
// die Klasse mit); der Detektor meldete im Fuss der Konto-Seite ein einzelnes
// Wort in der letzten Zeile.
test('.form-hint bricht seine letzten Zeilen mit text-wrap: pretty', () => {
  const base = [...eachRule(read('../public/styles/layout.css'))]
    .find((r) => r.at.length === 0 && r.selector.split(',').map((x) => x.trim()).includes('.form-hint'));
  assert.ok(base, '.form-hint hat keine Basisregel in layout.css');
  assert.match(base.body, /text-wrap:\s*pretty/, 'der Hinweis bricht wie Fliesstext ohne Ausgleich - ein Wort bleibt allein in der letzten Zeile');
});

// KLEIN HEISST SCHMALER, NICHT UNTER DIE ZIELGROESSE (2026-09-24). Der kleine
// Knopf stand in rewards.css auf `--target-sm` (32px, laut tokens.css „kein
// Touch-Target"); global haette das die Einnehmen-Knoepfe der Gesundheit, die
// in schmalen Karten nur ihr Symbol zeigen, auf 36x32px gedrueckt.
test('.btn--sm haelt die Zielgroesse der Geraetewelt, auch am Zeiger', () => {
  const css = read('../public/styles/layout.css');
  const rules = [...eachRule(css)].filter((r) => r.selector.split(',').map((x) => x.trim()).includes('.btn--sm'));
  const base = rules.find((r) => r.at.length === 0);
  assert.ok(base, '.btn--sm hat keine Basisregel in layout.css');
  assert.match(base.body, /min-height:\s*var\(--target-md\)/, 'am Zeiger unter 40px - ein freistehender kleiner Knopf faellt unter die Zielgroessen-Regel');
  for (const r of rules) {
    assert.doesNotMatch(r.body, /--target-sm/, `.btn--sm liest --target-sm (${r.at.join(' ') || 'Basis'}) - das Token ist keine Zielgroesse`);
  }
  const touch = rules.find((r) => r.at.some((a) => /pointer:\s*coarse/.test(a)));
  assert.ok(touch && /min-height:\s*var\(--target-base\)/.test(touch.body), 'am Finger fehlt --target-base');
});

// Schicht-Chips im Kalender (Critique R17). Der Chip erbte die Vollton-Flaeche
// des Feiertags, aber nicht dessen berechnete Tinte (`--holi-ink`), und stand
// damit in Weiss auf der Schichtfarbe: gemessen 3,26:1 fuer 12px-Schrift auf
// der Fruehschicht (#0891B2). Jetzt traegt er das Rezept des Schichtplans
// (schedule.css, `.schedule-overview__block`): 16-%-Toenung, Vollton-Punkt,
// neutrale Schrift - in Monat, Ganztagszeile und Agenda.
//
// GERECHNET WIRD AUS DEN QUELLEN, nicht aus Literalen hier: die Farben aus der
// Startpalette in schedule.js, Flaeche und Tinte aus tokens.css je Theme, das
// Rezept aus der Regel in calendar.css. Aendert sich eine der drei Seiten,
// rechnet der Guard mit dem neuen Wert.
test('Schicht-Chips im Kalender: getoent wie im Schichtplan, Schrift >= 4,5:1 fuer die Startpalette', async () => {
  const { contrastRatio } = await import('../public/utils/contrast.ts');
  const calendarCss = read('../public/styles/calendar.css');
  const scheduleCss = read('../public/styles/schedule.css');
  const tokensCss = read('../public/styles/tokens.css');
  const scheduleJs = read('../public/pages/schedule.js');
  const calendarJs = read('../public/pages/calendar.js');

  // --- Die Startpalette: jede Farbe der Schicht-Vorlagen ---------------------
  const presets = scheduleJs.slice(scheduleJs.indexOf('const SHARED_PRESETS'), scheduleJs.indexOf('});', scheduleJs.indexOf('const PRESET_TEMPLATES')));
  const palette = [...new Set([...presets.matchAll(/color:\s*'(#[0-9A-Fa-f]{6})'/g)].map((m) => m[1].toUpperCase()))];
  assert.ok(palette.length >= 8, `Startpalette aus schedule.js gelesen (${palette.length} Farben)`);
  assert.ok(palette.includes('#0891B2'), 'die Befund-Farbe (Fruehschicht) ist dabei');

  // --- Das Rezept: eine Regel fuer alle drei Ansichten -----------------------
  const SELEKTOREN = ['.month-day__holiday.schedule-entry', '.allday-holiday.schedule-entry', '.agenda-holiday.schedule-entry'];
  const regeln = [...eachRule(calendarCss)];
  const letzte = (selektor, eigenschaft) => {
    let wert = null;
    for (const { selector, body, at } of regeln) {
      if (at.length) continue;
      if (!selector.split(',').map((t) => t.trim()).includes(selektor)) continue;
      const m = new RegExp(`(?:^|;)\\s*${eigenschaft}\\s*:\\s*([^;]+)`).exec(body);
      if (m) wert = m[1].trim();
    }
    return wert;
  };
  const REZEPT = 'color-mix(in srgb, var(--holi-color) var(--tint-surface), var(--color-surface-work))';
  for (const selektor of SELEKTOREN) {
    assert.equal(letzte(selektor, 'background'), REZEPT, `${selektor}: Flaeche ist die 16-%-Toenung`);
    assert.equal(letzte(selektor, 'color'), 'var(--color-text-primary)', `${selektor}: Schrift neutral, keine Mischtinte aus einer Nutzerfarbe`);
    assert.match(letzte(`${selektor} > span:first-child::before`, 'background') ?? '', /^var\(--holi-color\)$/,
      `${selektor}: den Vollton traegt der Punkt vor dem Namen`);
  }
  // Dasselbe Rezept wie der Block im Schichtplan-Reiter "Vergleich".
  const block = [...eachRule(scheduleCss)].find((r) => r.selector.trim() === '.schedule-overview__block');
  assert.match(block.body, /background:\s*color-mix\(in srgb, var\(--schedule-color\) var\(--tint-surface\), var\(--color-surface-work\)\)/);
  assert.match(block.body, /(?:^|;)\s*color:\s*var\(--color-text-primary\)/);
  // Der Chip bekommt keine eigene Tinte aus dem Markup, die die Regel ueberstimmte.
  for (const m of calendarJs.matchAll(/class="[^"]*schedule-entry"[^>]*style="([^"]*)"/g)) {
    assert.doesNotMatch(m[1], /--holi-ink|(?:^|;)\s*color\s*:/, 'der Schicht-Chip setzt keine Inline-Tinte');
  }
  // Zeit und Zusatz-Marke: Sekundaertinte statt Deckkraft.
  // R23: die Uhrzeit-Regel gilt jeder Chip-Bauform (auch der Agenda), nicht nur .allday-holiday.
  for (const selektor of ['.schedule-entry__start', '.schedule-entry__extra-badge']) {
    assert.equal(letzte(selektor, 'color'), 'var(--color-text-secondary)', `${selektor}: Sekundaertinte`);
    assert.equal(letzte(selektor, 'opacity'), null, `${selektor}: keine Deckkraft - sie liesse den Kontrast mit der Schichtfarbe schwanken`);
  }
  // R23 (Detektor undersized-ui-text): das <small> der Uhrzeit erbt in JEDER
  // Bauform die Schrift seines Chips - in der Agenda fiel es auf 10px zurueck.
  assert.equal(letzte('.schedule-entry__start', 'font'), 'inherit', 'die Uhrzeit erbt die Chip-Schrift, auch in .agenda-holiday');

  // --- Die Werte je Theme, aus tokens.css ------------------------------------
  const roh = (rumpf, name) => new RegExp(`(?:^|[;{\\s])${name}:\\s*(#[0-9A-Fa-f]{6})\\b`).exec(rumpf)?.[1] ?? null;
  const tint = Number(/--tint-surface:\s*(\d+)%/.exec(tokensCss)?.[1]) / 100;
  assert.equal(tint, 0.16, '--tint-surface gelesen');
  const themes = {
    light: tokensCss,
    'dark (System)': darkSchemeBlock(tokensCss)?.[1],
    'dark (Schalter)': darkAttrBlock(tokensCss)?.[1],
  };
  const kanaele = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const hex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  const mische = (farbe, flaeche, anteil) => hex(kanaele(farbe).map((v, i) => v * anteil + kanaele(flaeche)[i] * (1 - anteil)));

  let gemessen = 0;
  for (const [theme, rumpf] of Object.entries(themes)) {
    assert.ok(rumpf, `${theme}: Token-Block gefunden`);
    const flaeche = roh(rumpf, '--_color-surface-work');
    const primaer = roh(rumpf, '--_neutral-900');
    const sekundaer = roh(rumpf, '--_neutral-600');
    assert.ok(flaeche && primaer && sekundaer, `${theme}: Flaeche und Tinten gelesen (${flaeche}, ${primaer}, ${sekundaer})`);
    for (const farbe of palette) {
      const chip = mische(farbe, flaeche, tint);
      const schrift = contrastRatio(primaer, chip);
      const zeit = contrastRatio(sekundaer, chip);
      assert.ok(schrift >= 4.5, `${theme} ${farbe}: Name ${schrift.toFixed(2)}:1 auf ${chip}`);
      assert.ok(zeit >= 4.5, `${theme} ${farbe}: Zeit ${zeit.toFixed(2)}:1 auf ${chip}`);
      gemessen += 2;
    }
  }
  assert.equal(gemessen, palette.length * 3 * 2, 'jede Farbe in jedem Theme fuer Name und Zeit gemessen');

  // --- Gegenprobe der Rechnung: der alte Zustand faellt ----------------------
  // Weiss auf dem 90-%-Vollton ueber der hellen Arbeitsflaeche: genau der
  // Befund. Lieferte die Rechnung hier nichts Rotes, maesse sie nichts.
  const alt = mische('#0891B2', roh(tokensCss, '--_color-surface-work'), 0.9);
  assert.ok(contrastRatio('#FFFFFF', alt) < 4.5, `Vollton mit weisser Schrift riss die Schwelle (${contrastRatio('#FFFFFF', alt).toFixed(2)}:1)`);
});

// Avatare tragen die Farbe, die sich das Mitglied selbst aussucht; die
// Initialen standen darauf immer in Weiss. Gemessen 3,5:1 auf #ec4899 und
// 2,8:1 auf #f97316 - noetig sind 4,5:1 (Critique 2026-07-27).
test('Avatar-Initialen waehlen die lesbare Textfarbe', async () => {
  const { contrastRatio, prefersInkText } = await import('../public/utils/contrast.ts');

  // Die beiden Befund-Farben wechseln auf dunkle Tinte und halten die Schwelle.
  for (const bg of ['#ec4899', '#f97316']) {
    assert.equal(prefersInkText(bg), true, `${bg} traegt Weiss nicht`);
    assert.ok(contrastRatio(bg, '#000000') >= 4.5);
  }

  // Wo Weiss reicht, bleibt es Weiss: kein flaechendeckendes Umfaerben.
  for (const bg of ['#7c3aed', '#2563eb']) {
    assert.equal(prefersInkText(bg), false, `${bg} haelt die Schwelle mit Weiss`);
    assert.ok(contrastRatio(bg, '#ffffff') >= 4.5);
  }

  // Nicht auswertbare Werte fallen auf die Standardfarbe der Komponente zurueck.
  assert.equal(prefersInkText('var(--color-accent)'), false);
  assert.equal(prefersInkText(null), false);
  assert.equal(contrastRatio('#000000', '#ffffff'), 21);
  // Kurzform-Hex muss dasselbe ergeben wie die Langform.
  assert.equal(contrastRatio('#fff', '#000000'), contrastRatio('#ffffff', '#000000'));

  // Und die Blaetter muessen die Utility auch benutzen.
  for (const leaf of ['admin-family/avatar.ts', 'personal-account/profile.ts', 'admin-permissions.ts']) {
    const source = read(`../public/settings/pages/${leaf}`);
    assert.match(source, /import \{ prefersInkText \} from '\/utils\/contrast\.(?:js|ts)'/, `${leaf} importiert sie nicht`);
    assert.match(source, /prefersInkText\(/, `${leaf} ruft sie nicht auf`);
  }
  assert.match(settingsStyles(), /\.settings-avatar--ink,\s*\.perm-chip__avatar--ink \{\s*color: var\(--color-ink-on-bright\);/);
});

// In einer selbstgehosteten Familieninstanz gibt es weder Support noch Undo.
// Wer die Folgen nicht im Dialog liest, liest sie nie - und "{{name}} wirklich
// loeschen?" loeschte einen Menschen, ohne eine davon zu nennen, waehrend der
// harmlosere Budget-Dialog "Zugeordnete Buchungen bleiben erhalten" sagt
// (Critique 2026-07-27, zweiter Lauf).
//
// Der Guard war zuerst eine Allowlist aus fuenf Dateien und deckte damit nicht
// die Regel ab, sondern fuenf Dateien: 25 weitere danger-Dialoge standen ohne
// Folgentext da, ohne dass er anschlug. Er laeuft jetzt ueber ganz public/.
// Acht davon waren `confirmOverModal` - ein Scan, der nur nach `confirmModal(`
// sucht, findet die nie, weil der Name den kuerzeren nicht enthaelt.
//
// `readCall` liest die Argumentliste per Klammer-Balancing statt mit einem
// Fenster fester Laenge. Das Fenster war die zweite Schwachstelle der alten
// Fassung: ein mehrzeiliger Aufruf ragt darueber hinaus, und `detail:` faellt
// still hinten runter - der Test bleibt gruen, der Dialog schweigt trotzdem.
const DIALOG_FNS = ['confirmModal', 'confirmOverModal'];

// Liest ab der oeffnenden Klammer bis zur passenden schliessenden. Strings,
// Template-Literals samt `${}` und Kommentare werden uebersprungen, damit eine
// Klammer im Anzeigetext den Aufruf nicht vorzeitig beendet.
function readCall(src, openIdx) {
  let depth = 0;
  let i = openIdx;
  let quote = null;
  while (i < src.length) {
    const c = src[i];
    const prev = src[i - 1];
    if (quote) {
      if (c === quote && prev !== '\\') quote = null;
      else if (quote === '`' && c === '{' && prev === '$') {
        let d = 1;
        i++;
        while (i < src.length && d > 0) {
          if (src[i] === '{') d++;
          else if (src[i] === '}') d--;
          i++;
        }
        continue;
      }
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i === -1) break; }
    else if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 2; continue; }
    else if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return src.slice(openIdx, i + 1); }
    i++;
  }
  return null;
}

// Schneidet aus einer gelesenen Argumentliste das Options-Objekt heraus - das
// letzte Argument der obersten Ebene, das mit `{` beginnt. Ohne diesen Schnitt
// sucht der Guard im ganzen Aufruf, und ein `detail`-Platzhalter in der
// Titel-Interpolation (`confirmModal(t('x', { detail: … }), { danger: true })`)
// wuerde ihn zufriedenstellen, obwohl der Dialog keine Folgen nennt.
function readOptionsArg(call) {
  const inner = call.slice(1, -1);
  const args = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      if (c === quote && inner[i - 1] !== '\\') quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) { args.push(inner.slice(start, i)); start = i + 1; }
  }
  args.push(inner.slice(start));
  const rest = args.slice(1).map((arg) => arg.trim()).filter(Boolean);
  // Ein Spread im Options-Literal ist genauso undurchsichtig wie eine Variable:
  // `{ ...destructiveOptions }` sieht nach einem lesbaren Objekt aus, waehrend
  // `danger: true` von aussen kommt und der Regex nichts findet.
  const literal = rest.filter((arg) => arg.startsWith('{') && !arg.includes('...')).pop();
  // `null` heisst: es gibt ein Options-Argument, aber es ist von hier aus nicht
  // lesbar (etwa eine Variable). Das darf der Guard nicht als "keine Optionen"
  // verbuchen - sonst faellt `const o = { danger: true }; confirmModal(t, o)`
  // still aus der Pruefung. Der Aufrufer entscheidet, was damit geschieht.
  if (!literal && rest.length) return null;
  return literal ?? '';
}

// Liest den Wert einer Option aus einer gelesenen Argumentliste: ab `name:` bis
// zum Komma, das ihn beendet - Klammern, Strings und Template-Literals werden
// mitgezaehlt, damit ein Komma in `t('key', { count })` nicht vorzeitig trennt.
function readOptionValue(call, name) {
  const at = call.search(new RegExp(`\\b${name}\\s*:`));
  if (at === -1) return '';
  let i = call.indexOf(':', at) + 1;
  const start = i;
  let depth = 0;
  let quote = null;
  for (; i < call.length; i++) {
    const c = call[i];
    if (quote) {
      if (c === quote && call[i - 1] !== '\\') quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { if (depth === 0) break; depth--; }
    else if (c === ',' && depth === 0) break;
  }
  return call.slice(start, i);
}

function collectDialogCalls() {
  const base = new URL('../public/', import.meta.url);
  const calls = [];
  for (const file of appSources().map((f) => new URL(f, base))) {
    const src = readFileSync(file, 'utf8').replace(/\r/g, '');
    const label = decodeURIComponent(file.href.slice(base.href.length));
    for (const fn of DIALOG_FNS) {
      const re = new RegExp(`\\b${fn}\\s*\\(`, 'g');
      let match;
      while ((match = re.exec(src)) !== null) {
        // JSDoc- und Kommentarzeilen nennen die Funktionen ebenfalls, und die
        // Definition selbst ist kein Aufruf: `export async function
        // confirmOverModal(message, opts = {})` sah sonst wie ein Dialog aus,
        // dessen Optionen nicht lesbar sind.
        const lineStart = src.lastIndexOf('\n', match.index) + 1;
        const vorText = src.slice(lineStart, match.index);
        if (/^\s*(\*|\/\/)/.test(vorText)) continue;
        if (/\bfunction\s+$/.test(vorText)) continue;
        const call = readCall(src, match.index + match[0].length - 1);
        const line = src.slice(0, match.index).split('\n').length;
        calls.push({ file: label, line, fn, call });
      }
    }
  }
  return calls;
}

test('jeder als gefaehrlich markierte Dialog nennt seine Folgen', () => {
  const calls = collectDialogCalls();
  // Reisst der Scanner, ist das ein Befund und kein Grund, still nichts zu
  // pruefen - sonst faellt der Guard bei einem Syntaxfehler auf null Dialoge.
  const unparsed = calls.filter((c) => c.call === null);
  assert.deepEqual(unparsed.map((c) => `${c.file}:${c.line}`), [],
    'Aufruf liess sich nicht bis zur schliessenden Klammer lesen');
  assert.ok(calls.length >= 40, `Scanner findet nur ${calls.length} Dialoge - laeuft er noch ueber public/?`);

  // Ab hier zaehlt nur noch das Options-Objekt, nicht der ganze Aufruf.
  const mitOptionen = calls.map((c) => ({ ...c, options: readOptionsArg(c.call) }));

  // Ein Options-Argument, das der Guard nicht lesen kann (eine Variable etwa),
  // faellt sonst lautlos aus der Pruefung - `danger: true` waere dort
  // unsichtbar. Ausgenommen ist die Datei, die die Dialoge selbst definiert:
  // dort IST das Durchreichen fremder Optionen die Implementierung. Das ist
  // eine Eigenschaft des Moduls, keine Namensliste - wer `confirmModal`
  // exportiert, ist die Definitionsstelle.
  const undurchsichtig = mitOptionen.filter((c) => {
    if (c.options !== null) return false;
    const src = readFileSync(new URL(`../public/${c.file}`, import.meta.url), 'utf8');
    return !new RegExp(`export (async )?function ${c.fn}\\b`).test(src);
  });
  assert.deepEqual(
    undurchsichtig.map((c) => `${c.file}:${c.line} (${c.fn})`),
    [],
    'Die Optionen des Dialogs stehen nicht als Objektliteral im Aufruf. So laesst sich '
    + 'nicht pruefen, ob er danger: true traegt - schreib sie direkt in den Aufruf.',
  );

  const gefaehrlich = mitOptionen.filter((c) => /\bdanger\s*:\s*true\b/.test(c.options ?? ''));
  assert.ok(gefaehrlich.length >= 30, `nur ${gefaehrlich.length} danger-Dialoge gefunden`);

  const ohneFolgen = gefaehrlich.filter((c) => !/\bdetail\s*:/.test(c.options));
  assert.deepEqual(
    ohneFolgen.map((c) => `${c.file}:${c.line} (${c.fn})`),
    [],
    'danger: true ohne detail - der Dialog sagt nicht, was er zerstoert. Nennt er keine '
    + 'unwiederbringliche Folge, gehoert danger: true weg statt ein erfundener Detailtext hin.',
  );

  // Jeder Folgentext kommt aus t(), nicht aus einem hartkodierten String. Der
  // Wert wird bis zum trennenden Komma gelesen statt per Regex: `detail` ist
  // nicht immer ein blankes t() - subscriptions.js setzt einen Grundtext und
  // haengt bei belegten Kategorien die Nutzungswarnung davor. Beide Zweige
  // muessen einen Key nennen, ein `: null` faellt damit auf.
  // Grenze: ueber eine Variable eingeschleuste Texte sieht der Guard nicht.
  const detailKeys = new Set();
  for (const call of gefaehrlich) {
    const value = readOptionValue(call.options, 'detail');
    const keys = [...value.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1]);
    // `t(this._…Key)` (in einem Teil der Komponente `t(m._…Key)`) ist die zulaessige
    // zweite Form: eine geteilte Komponente,
    // deren Folgen erst der Aufrufer kennt. Wer so delegiert, wird vom Guard
    // darunter geprueft - dort, wo die Keys tatsaechlich gesetzt werden.
    const delegiert = /\bt\(\s*(?:this|m)\._\w*[Kk]ey\b/.test(value);
    assert.ok(keys.length || delegiert,
      `${call.file}:${call.line}: detail muss aus t('key') kommen, ist aber \`${value.trim()}\``);
    assert.ok(!/(^|[^\w.])null([^\w]|$)/.test(value),
      `${call.file}:${call.line}: detail faellt in einem Zweig auf null zurueck - dann nennt der Dialog nichts`);
    keys.forEach((key) => detailKeys.add(key));
  }

  assertKeysExistInEveryLocale([...detailKeys]);

  // Der Text muss die Folgen benennen, nicht nur warnen: Mindestlaenge als
  // grober Schutz gegen ein spaeteres "Wirklich?" als Detail. Geprueft wird pro
  // Dialog, nicht pro Key - ein Aufruf darf ein kurzes Fragment voranstellen
  // (subscriptions.js haengt die Nutzungswarnung an), solange mindestens ein
  // Key die Folge ausformuliert.
  const de = JSON.parse(read('../public/locales/de.json'));
  const laenge = (key) => {
    const value = key.split('.').reduce((o, k) => o?.[k], de);
    return typeof value === 'string' ? value.length : 0;
  };
  const zuKnapp = gefaehrlich
    .map((call) => ({ call, value: readOptionValue(call.options, 'detail') }))
    .map(({ call, value }) => ({
      call,
      value,
      keys: [...value.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1]),
    }))
    // Delegierte Aufrufe kennen ihren Key hier nicht - deren Laenge prueft der
    // Guard, der die Aufrufer der geteilten Komponente durchgeht.
    .filter(({ value }) => !/\bt\(\s*(?:this|m)\._\w*[Kk]ey\b/.test(value))
    .filter(({ keys }) => !keys.some((key) => laenge(key) >= 80))
    .map(({ call, keys }) => `${call.file}:${call.line} (${keys.join(', ')})`);
  assert.deepEqual(zuKnapp, [], 'kein Folgentext des Dialogs ist lang genug fuer eine Folgenbeschreibung');

  // Alle genannten Keys muessen es trotzdem in jede Locale geschafft haben.
  assert.ok(detailKeys.size >= 25, `nur ${detailKeys.size} Folgen-Keys gefunden`);
});

// Gegenstueck zur Delegation oben. Der Category-Manager bedient fuenf Module,
// und deren Server-Semantik geht auseinander: Budget, Aufgaben und Kontakte
// weisen eine belegte Kategorie mit 409 ab, der Einkauf schiebt die Artikel auf
// die naechste Kategorie, der Vorrat laesst sie unzugeordnet zurueck. Ein
// geteilter Folgentext waere fuer zwei der fuenf schlicht falsch - eine
// Fehlerklasse, die es hier schon einmal gab (der Platzhalter „Neue Kategorie"
// im Lagerort-Dialog). Der Guard sucht die Aufrufer im Bestand, statt sie zu
// kennen: wer die Komponente einbindet, muss den Folgentext mitliefern.
test('jeder Nutzer des Category-Managers liefert seinen eigenen Folgentext', () => {
  const base = new URL('../public/', import.meta.url);
  const walk = () => appSources().map((f) => new URL(f, base));

  const de = JSON.parse(read('../public/locales/de.json'));
  const laenge = (key) => {
    const value = key.split('.').reduce((o, k) => o?.[k], de);
    return typeof value === 'string' ? value.length : 0;
  };

  const nutzer = [];
  for (const file of walk()) {
    const src = readFileSync(file, 'utf8').replace(/\r/g, '');
    const label = decodeURIComponent(file.href.slice(base.href.length));
    if (label.startsWith('components/category-manager/')) continue;
    if (!src.includes('yuvomi-category-manager')) continue;
    // JEDER configure()-Aufruf der Datei, nicht der erste: eine Seite darf zwei
    // Manager mounten, und der zweite waere sonst ungeprueft durchgelaufen.
    // `basePath` ist die Signatur dieser Komponente und haelt fremde
    // configure()-Aufrufe draussen.
    const vorher = nutzer.length;
    const re = /\.configure\s*\(/g;
    let match;
    while ((match = re.exec(src)) !== null) {
      const call = readCall(src, match.index + match[0].length - 1);
      assert.ok(call, `${label}: configure()-Aufruf liess sich nicht lesen`);
      if (!/\bbasePath\s*:/.test(call)) continue;
      const line = src.slice(0, match.index).split('\n').length;
      nutzer.push({ label: `${label}:${line}`, call });
    }
    assert.notEqual(vorher, nutzer.length,
      `${label}: bindet den Category-Manager ein, ruft aber configure() nicht auf`);
  }

  // Faellt die Erkennung aus, soll der Test das sagen und nicht still bestehen.
  assert.ok(nutzer.length >= 5, `nur ${nutzer.length} Nutzer des Category-Managers gefunden`);

  const keys = new Set();
  for (const { label, call } of nutzer) {
    const del = readOptionValue(call, 'deleteDetailKey').match(/'([^']+)'/);
    assert.ok(del, `${label}: configure() braucht deleteDetailKey - was das Loeschen anrichtet, `
      + 'weiss nur der Server dieses Moduls');
    keys.add(del[1]);
    // Unterkategorien hat nur, wer sie einschaltet - dann braucht auch der
    // zweite Dialog seinen eigenen Text.
    if (/\bsupportsSubcategories\s*:\s*true\b/.test(call)) {
      const sub = readOptionValue(call, 'subDeleteDetailKey').match(/'([^']+)'/);
      assert.ok(sub, `${label}: mit supportsSubcategories braucht configure() auch subDeleteDetailKey`);
      keys.add(sub[1]);
    }
  }

  assertKeysExistInEveryLocale([...keys]);
  const zuKnapp = [...keys].filter((key) => laenge(key) < 80);
  assert.deepEqual(zuKnapp, [], 'zu knapp fuer eine Folgenbeschreibung');
});

// Schwesterregel zur Delegation oben: derselbe Kreis von Aufrufern, dieselbe
// Bauart des Guards (Bestand suchen, nicht Namen kennen) - nur geht es hier
// nicht um den Text, sondern um den Zeitpunkt.
//
// Gemessen am 08.09.2026 im laufenden Browser: beim Loeschen fragt die
// Komponente ueber `confirmOverModal`, und das schliesst nach einem Ja das Modal
// darunter gleich mit ab (`closeModal({ force: true })`), BEVOR es zurueckkehrt.
// `api.delete` laeuft erst danach, das `category-manager-changed` kommt also,
// wenn das Element schon aus dem Dokument ist (`document.contains(el)` false).
//
// Wer sich in onClose abmeldet, verpasst damit ausgerechnet die Loeschung - die
// einzige Mutation, nach der ein veralteter lokaler Stand dem Nutzer etwas
// anbietet, das der Server nicht mehr kennt. Sieben Aufrufer taten das, bis auf
// den Laden-Manager im Einkauf. Ein Leck droht durch das Weglassen nicht: das
// Element entsteht je Oeffnen neu und wird mit dem Overlay verworfen.
test('kein Nutzer des Category-Managers meldet sich vom Aenderungs-Ereignis ab', () => {
  const nutzer = walkJsFiles('../public/').filter((file) => (
    !file.startsWith('../public/components/category-manager/') && read(file).includes('yuvomi-category-manager')
  ));

  // Faellt die Erkennung aus, soll der Test das sagen und nicht still bestehen.
  assert.ok(nutzer.length >= 5, `nur ${nutzer.length} Nutzer des Category-Managers gefunden`);

  for (const file of nutzer) {
    const src = withoutBlockComments(read(file)).replace(/^\s*\/\/.*$/gm, '');
    const label = file.slice('../public/'.length);
    // Erst der Gegen-Nachweis, dass ueberhaupt noch jemand zuhoert: ein Aufrufer,
    // der An- UND Abmeldung streicht, kaeme sonst gruen durch.
    assert.match(src, /addEventListener\(\s*'category-manager-changed'/,
      `${label}: bindet den Category-Manager ein, hoert aber nicht auf seine Aenderungen`);
    assert.doesNotMatch(src, /removeEventListener\(\s*'category-manager-changed'/,
      `${label}: meldet sich vom Aenderungs-Ereignis ab und verpasst damit das Loeschen - `
      + 'die Auffrischung gehoert in den Ereignis-Handler, siehe `_notifyChanged` in der Komponente');
  }
});

// Zwei Folgen davon, dass die Auffrischung jetzt WAEHREND des offenen Managers
// laeuft statt nach dem Schliessen. Beide traf der Review zu #1066, beide sind
// je Seite verschieden zu loesen - darum zwei benannte Sonden statt einer Regel.

// Loeschbar ist genau die UNBENUTZTE Kategorie, also gerade die, nach der jemand
// gefiltert haben kann. Bleibt `activeCategory` danach auf ihrem Key stehen,
// findet die Chipleiste keinen Chip zum Hervorheben - auch „Alle" nicht - und
// die Liste filtert weiter jeden Kontakt weg: eine leere Seite ohne sichtbaren
// Grund.
test('der Kontakte-Filter loest sich von einer Kategorie, die geloescht wurde', () => {
  const fn = pageSource('contacts').match(/function openContactCategoryManager[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(fn, 'openContactCategoryManager nicht gefunden');
  assert.match(fn, /state\.activeCategory[\s\S]*?state\.categories\.some\([\s\S]*?state\.activeCategory\s*=\s*null/,
    'der Handler muss den aktiven Filter loesen, wenn seine Kategorie nicht mehr in der frischen Liste steht');
});

// Loeschbar ist die UNBENUTZTE Kategorie - dieselbe Falle wie bei den Kontakten,
// nur haelt Aufgaben ihre Auswahl als Liste von Keys, die in die Server-Abfrage
// wandert. Bleibt ein geloeschter Key darin, fragt die Seite dauerhaft nach
// einer Kategorie, die es nicht mehr gibt.
test('der Aufgaben-Filter loest sich von einer Kategorie, die geloescht wurde', () => {
  const fn = read('../public/pages/tasks.js').match(/function openTaskCategoryManager[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(fn, 'openTaskCategoryManager nicht gefunden');
  assert.match(fn, /state\.filters\.category\.filter\([\s\S]*?state\.filters\.category = /,
    'der Handler muss geloeschte Keys aus state.filters.category werfen');
  // Die Leiste UNBEDINGT, das Nachladen nur bei geaenderter Abfrage: ein hinter
  // dem Manager offenes Panel boete sonst die geloeschte Kategorie weiter an.
  assert.match(fn, /renderFilters\(container\);\n\s*if \(filterBereinigt\) \{/,
    'renderFilters gehoert VOR die Bedingung - das offene Panel veraltet sonst');
  assert.match(fn, /if \(filterBereinigt\) \{[\s\S]*?loadTasks\(container\)/,
    'nur die geaenderte Abfrage rechtfertigt ein Nachladen');
});

// Zwei Fallen des Einkaufs-Handlers, beide erst dadurch erreichbar, dass er
// jetzt NACH dem Schliessen des Modals laeuft.
test('der Einkaufs-Handler schreibt nicht in einen abgehaengten Container', () => {
  const fn = pageSource('shopping').match(/async function openCategoryManager[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(fn, 'openCategoryManager nicht gefunden');
  // Der Deep-Link `?manage=categories` navigiert in onClose sofort weg, und der
  // Router baut die Seite neu auf - beim Loeschen laeuft dieser Handler danach.
  assert.match(fn, /if \(!container\.isConnected\) return;/,
    'der Handler muss aufgeben, wenn der Router die Seite schon ausgetauscht hat');
  // `_notifyChanged()` dispatcht synchron und sieht die Promise dieses Listeners
  // nie: ein Fehler beim Nachladen waere eine unbeobachtete Rejection.
  assert.match(fn, /loadItems\(listId\)[\s\S]*?catch[\s\S]*?state\.itemsError = err/,
    'ein Fehler beim Nachladen der Artikel gehoert in state.itemsError, nicht in eine stille Rejection');
});

// Ein Rundlauf kann von einem Listenwechsel ueberholt werden, und die Antworten
// kommen in beliebiger Reihenfolge. Die Wache gehoert in `loadItems` selbst -
// alle Aufrufer laden die GERADE aktive Liste, also deckt eine Stelle sie alle
// ab (auch `switchList` und den Laden-Manager, die aelter sind als #1066).
test('shopping: eine ueberholte Artikel-Antwort fasst den Stand nicht mehr an', () => {
  const src = pageSource('shopping');
  const fn  = src.match(/async function loadItems\(listId[^)]*\)[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(fn, 'loadItems nicht gefunden');
  // Vor JEDER Zuweisung an den geteilten Stand, nicht irgendwo in der Funktion.
  const wache = fn.indexOf('if (state.activeListId !== listId) return;');
  assert.notEqual(wache, -1, 'loadItems braucht die Wache gegen eine ueberholte Antwort');
  assert.ok(wache < fn.indexOf('state.items'),
    'die Wache muss VOR dem Schreiben stehen - danach ist der Stand schon zerstoert');

  // Und der Handler des Kategorie-Managers darf den Fehlerfall nicht der
  // falschen Liste anhaengen.
  const mgr = src.match(/async function openCategoryManager[\s\S]*?\n\}/)?.[0] ?? '';
  assert.equal((mgr.match(/state\.activeListId !== listId/g) ?? []).length, 2,
    'Erfolg UND Fehler muessen pruefen, ob die Liste noch dieselbe ist');
});

// Der Manager quittiert nur seine EIGENE Mutation: `_notifyChanged()` kommt erst
// nach deren Erfolg. Was im Handler eines Aufrufers ankommt, ist deshalb immer
// ein Fehler der AUFFRISCHUNG - und der erklaert als einziger, warum die Seite
// den alten Stand behaelt, obwohl der Server schon umgeschrieben hat.
//
// Als allgemeine Regel und nicht je Seite: die erste Fassung nannte nur
// inventory, und genau daneben blieben pantry, tasks und contacts mit demselben
// leeren catch stehen (Review-Runde 6). Ein `catch {` ohne Bindung wirft das
// Fehlerobjekt weg und kann per Konstruktion nichts melden; `catch (err)` mit
// Toast besteht, ebenso ein Handler ganz ohne catch, dessen Lader selbst melden
// (so macht es budget).
test('kein Nutzer des Category-Managers verschluckt den Fehler seiner Auffrischung', () => {
  const nutzer = walkJsFiles('../public/').filter((file) => (
    !file.startsWith('../public/components/category-manager/') && read(file).includes('yuvomi-category-manager')
  ));
  assert.ok(nutzer.length >= 5, `nur ${nutzer.length} Nutzer des Category-Managers gefunden`);

  let geprueft = 0;
  for (const file of nutzer) {
    const src = read(file);
    const label = file.slice('../public/'.length);
    // Jede Stelle, nicht die erste: inventory mountet zwei Manager.
    const re = /addEventListener\(\s*'category-manager-changed'/g;
    let treffer;
    while ((treffer = re.exec(src)) !== null) {
      // Die umschliessende Funktion: rueckwaerts bis zur naechsten Deklaration
      // auf Spaltenposition 0, vorwaerts bis zu ihrer schliessenden Klammer.
      // A part of a folder page exports what another part imports (phase 4 C).
      const at = treffer.index;
      const von = Math.max(...['\nfunction ', '\nasync function ', '\nexport function ', '\nexport async function ']
        .map((head) => src.lastIndexOf(head, at)));
      assert.notEqual(von, -1, `${label}: umschliessende Funktion nicht gefunden`);
      const bis = src.indexOf('\n}', treffer.index);
      const fn = src.slice(von, bis);
      geprueft += 1;
      assert.doesNotMatch(fn, /catch\s*\{/,
        `${label}: ein bindungsloses \`catch {\` wirft das Fehlerobjekt weg und kann den `
        + 'Fehler der Auffrischung nicht melden - `catch (err)` mit Toast oder Fehlerzustand');
    }
  }
  // Faellt die Erkennung der Funktionen aus, soll der Test das sagen.
  assert.ok(geprueft >= 7, `nur ${geprueft} Handler gefunden`);
});

// Die frueher hier stehende Sonde `der Budget-Manager haelt den Fokus auf dem
// Knopf, den er austauscht` ist mit ihrem Gegenstand entfallen: der
// seitenlokale `hadFocus`-Griff in `budget.js` wurde durch
// `refocusAfterRender()` aus der geteilten Modal-Schicht ersetzt. Die Sache
// selbst haelt jetzt der Ratchet weiter unten - und zwar fuer ALLE Seiten,
// nicht nur fuer das Budget.

// Der fuenfte, das Einspielen eines Backups, steht in
// test:settings-admin-backup-browser.
//
// Die Dialoge aus dem urspruenglichen Befund bleiben namentlich verankert:
// die Regel oben wuerde auch gruen, wenn jemand `danger: true` entfernte, statt
// die Folgen zu nennen. Bei einem geloeschten Menschen oder einem
// zurueckgespielten Backup ist das keine zulaessige Antwort.
test('die schwersten Settings-Dialoge bleiben als gefaehrlich markiert', () => {
  const dialoge = [
    ['admin-family/members.ts', 'settings.removeMemberConfirm', 'settings.removeMemberConfirmDetail'],
    ['admin-family/invites.ts', 'settings.invites.revokeConfirm', 'settings.invites.revokeConfirmDetail'],
    ['admin-api.ts', 'settings.apiTokenRevokeConfirm', 'settings.apiTokenRevokeDetail'],
    ['admin-permissions.ts', 'settings.permResetConfirm', 'settings.permResetConfirmDetail'],
  ];

  for (const [datei, confirmKey, detailKey] of dialoge) {
    const source = read(`../public/settings/pages/${datei}`);
    const at = source.indexOf(confirmKey);
    assert.notEqual(at, -1, `${datei}: ${confirmKey} kommt nicht mehr vor`);
    // Vom Schluesssel aus rueckwaerts zur oeffnenden Klammer des Aufrufs, dann
    // balanciert lesen - der Confirm-Text interpoliert selbst (`{ name }`).
    const open = Math.max(source.lastIndexOf('confirmModal(', at), source.lastIndexOf('confirmOverModal(', at));
    const block = readCall(source, source.indexOf('(', open));
    assert.ok(block?.includes('danger: true'), `${datei}: ${confirmKey} braucht danger: true`);
    assert.ok(block.includes(detailKey), `${datei}: ${confirmKey} braucht den Folgen-Text ${detailKey}`);
  }
});

// --------------------------------------------------------
// Aufgaben-Tags (#586)
// Drei Entscheidungen, die im Quelltext unscheinbar aussehen und deren Verlust
// sich in der Oberflaeche erst spaet zeigt.
// --------------------------------------------------------

test('Tag-Chips auf Karten sind Filter-Buttons, keine Beschriftungen', () => {
  const source = read('../public/pages/tasks.js');
  const fn = source.slice(source.indexOf('function renderTagBadges'),
                          source.indexOf('function wireTagBadgeFilter'));

  assert.match(fn, /<button type="button" class="tag task-tag task-tag--filter"/,
    'Ein Tag anzuklicken und danach zu filtern ist die erwartete Geste - als <span> gibt es sie nicht');
  // Seit Phase 4 (2c) zeichnet lit-html die Chips: der Wert ist gebunden,
  // nicht maskiert (LIT-ESC hielte ein esc() darin rot).
  assert.match(fn, /data-tag-filter="\$\{tag\}"/, 'Der Wert muss gebunden am Chip haengen');
  assert.match(fn, /aria-label="\$\{t\('tasks\.tagFilterBy'/,
    'Der Button braucht eine Beschriftung, die seine Wirkung nennt');

  // Die Zusammenfassung ab dem vierten Tag darf kein Button sein: sie benennt
  // keinen einzelnen Tag, auf den ein Klick filtern koennte.
  const more = fn.slice(fn.indexOf('task-tag--more') - 120, fn.indexOf('task-tag--more') + 200);
  assert.match(more, /<span/, '+N ist eine Anzeige, kein Ziel');
});

test('der Tag-Klick wird in der Capture-Phase abgefangen', () => {
  const source = read('../public/pages/tasks.js');
  const fn = source.slice(source.indexOf('function wireTagBadgeFilter'),
                          source.indexOf('function wireTagBadgeFilter') + 600);

  assert.match(fn, /e\.stopPropagation\(\)/,
    'Ohne stopPropagation oeffnet derselbe Klick zusaetzlich den Bearbeiten-Dialog');
  // Das `true` am Ende ist der ganze Punkt: der Kanban-Board-Handler sitzt
  // unterhalb des Containers und kaeme beim Bubbling zuerst dran.
  assert.match(fn, /\}, true\);/,
    'Der Listener muss in der Capture-Phase haengen, sonst hat das Board den Dialog schon geoeffnet');
});

test('der Tag-Filter ist ueberall eine Liste, nirgends mehr ein einzelner Wert', () => {
  const source = read('../public/pages/tasks.js');

  // `filters.tag` (Singular) war die Fassung vor der Mehrfachauswahl. Bleibt
  // irgendwo ein Zugriff darauf stehen, ist er still wirkungslos: er liest
  // undefined und filtert nie.
  const singular = [...source.matchAll(/filters\.tag\b(?!s)/g)];
  assert.equal(singular.length, 0,
    `filters.tag (Singular) darf nicht mehr vorkommen, gefunden: ${singular.length}`);

  // Mehrere Tags muessen als eigene Parameter reisen, sonst zerfaellt ein Tag
  // mit Komma im Namen (aus CATEGORIES) am Server in zwei.
  assert.match(source, /params\.append\('tag', tag\)/,
    'Jeder Tag gehoert als eigener Query-Parameter in die Anfrage');
});

/**
 * Speichern darf nicht nach dem Verwerfen fragen.
 *
 * Gemessen (Issue #625): der Einkaufs-Artikel-Dialog schloss nach dem PATCH mit
 * `closeModal()`. Der Dirty-Guard vergleicht die Felder gegen den Snapshot vom
 * Oeffnen, sah die soeben gespeicherten Werte als ungespeicherte Aenderungen und
 * legte „Aenderungen verwerfen?" ueber den fertigen Vorgang - der Klick auf
 * „Verwerfen" schloss dann den Dialog, waehrend die Daten laengst geschrieben
 * waren. Die Frage war also nicht nur ueberfluessig, sie log ueber den Ausgang.
 *
 * Die Regel gilt fuer jeden Schreibvorgang, nicht fuer eine Allowlist von
 * Dateien: ist eine Aenderung erst einmal beim Server, gibt es nichts mehr zu
 * verwerfen, und das Modal gehoert mit `force: true` zu.
 */
// Dieselbe Handlung traegt drei Namen: `closeModal`, den Import-Alias
// `closeSharedModal` (Kueche, Vorrat, Rezepte) und `closeDetailView`, das die
// Detailansicht ueber closeModal legt. Faehrt die Regel nur auf dem ersten,
// laeuft sie an zwei Dritteln der Aufrufer vorbei - und zwar still.
// Die Detailansicht reicht ihren Fusszeilen-Aktionen zusaetzlich ein blankes
// `close` herein; dafuer greift der Guard in test-detail-view.js, weil ein
// ungebundenes `close(` hier auf jeden Popover- und Stream-Aufruf ansprechen
// wuerde.
const CLOSE_MODAL_CALL = /\b(close(Shared)?Modal|closeDetailView)\s*\(/;

test('nach einem Schreibvorgang schliesst das Modal ohne Verwerfen-Frage', () => {
  const WINDOW = 20; // Zeilen zwischen Request und Schliessen, grosszuegig gefasst
  const violations = [];

  for (const file of walkJsFiles('../public/')) {
    const lines = read(file).split('\n');
    lines.forEach((line, index) => {
      if (!/await\s+api\.(post|patch|put|delete)\s*\(/.test(line)) return;
      lines.slice(index, index + WINDOW).forEach((candidate, offset) => {
        // Kueche/Vorrat importieren dieselbe Funktion unter `closeSharedModal`;
        // ohne den Alias liefe die Regel an diesen Modulen vorbei.
        if (!CLOSE_MODAL_CALL.test(candidate)) return;
        // Definition und Import tragen denselben Namen, sind aber kein Aufruf.
        if (/function closeModal|^\s*import|\bfrom\s+'/.test(candidate)) return;
        if (/force/.test(candidate)) return;
        violations.push(`${file}:${index + offset + 1}: ${candidate.trim()}`);
      });
    });
  }

  assert.deepEqual(violations, [],
    'closeModal() im Erfolgspfad eines Schreibvorgangs braucht { force: true }');
});

/**
 * Loeschen fragt nicht nach dem Verwerfen.
 *
 * Dieselbe Regel von der anderen Seite: nicht nur ein erledigter Schreibvorgang
 * macht die Verwerfen-Frage sinnlos, sondern auch eine Entscheidung, die die
 * Eingaben ohnehin mitnimmt.
 *
 * Gemessen (Geburtstage, Schwester von #625): der Loeschen-Knopf im
 * Bearbeiten-Dialog rief `closeModal()` ohne `force`. Hatte der Nutzer vorher
 * ein Feld angefasst, kam erst „Aenderungen verwerfen?" und danach der
 * Loeschvorgang - zwei Rueckfragen fuer eine Entscheidung, und die erste fragte
 * nach Feldern, die der geloeschte Datensatz mitnimmt. Weil der Aufruf zudem
 * nicht awaited war, lief das Loeschen bereits los, waehrend der Verwerfen-
 * Dialog noch im selben Overlay-Slot hing (das Shared-Modal kennt kein
 * Stacking): ein Klick auf „Abbrechen" stellte danach ein Bearbeiten-Modal zu
 * einem bereits entfernten Eintrag wieder her.
 *
 * Die Regel gilt fuer jeden Loeschen-Knopf, nicht fuer eine Allowlist von
 * Dateien: wer loescht, hat ueber die Eingaben schon entschieden.
 */
test('der Loeschen-Knopf im Modal schliesst ohne Verwerfen-Frage', () => {
  // Verdrahtung eines Loeschen-Knopfes: Selektor mit „delete" plus click-Handler.
  const DELETE_BUTTON = /querySelector(All)?\([^)]*delete[^)]*\)[^;]*addEventListener\(\s*'click'/i;
  const WINDOW = 16; // Handler sind kurz; die Grenze faengt unerkannte Enden ab
  const violations = [];

  for (const file of walkJsFiles('../public/')) {
    const lines = read(file).split('\n');
    lines.forEach((line, index) => {
      if (!DELETE_BUTTON.test(line)) return;
      // Nur mehrzeilige Handler haben einen Rumpf zum Pruefen; einzeilige
      // (`=> deleteMed(med));`) delegieren und schliessen selbst nichts.
      if (!/\{\s*$/.test(line)) return;
      const indent = line.search(/\S/);

      for (let offset = 1; offset <= WINDOW; offset += 1) {
        const candidate = lines[index + offset];
        if (candidate === undefined) break;
        // Handler-Ende: schliessende Klammer auf Hoehe der Verdrahtung.
        if (/^\s*\}\)/.test(candidate) && candidate.search(/\S/) <= indent) break;
        if (!CLOSE_MODAL_CALL.test(candidate) || /force/.test(candidate)) continue;
        violations.push(`${file}:${index + offset + 1}: ${candidate.trim()}`);
      }
    });
  }

  assert.deepEqual(violations, [],
    'closeModal() im Loeschen-Pfad braucht { force: true }');
});

/**
 * Ein Dialog aus einem offenen Modal heraus verdraengt es nicht.
 *
 * `confirmModal` laeuft durch `openModal`, und das raeumt ein offenes Modal mit
 * `force: true` weg - das Shared-Modal stapelt bewusst nicht. Aus einem
 * Formular-Modal heraus gefragt heisst das: ausgerechnet der Abbrechen-Pfad -
 * der einzige Grund, aus dem man ueberhaupt fragt - vernichtet die Eingaben,
 * ohne den Dirty-Guard auch nur zu streifen.
 *
 * Gemessen an acht Stellen (Ausgaben-, Konto-, Belohnungs- und fuenf
 * Gesundheits-Formulare); zwei weitere Module hatten sich den Verlust mit
 * Behelfen erkauft (Modal danach neu oeffnen, Inline-Bestaetigung von Hand).
 * `confirmOverModal` parkt das Formular stattdessen und gibt es unveraendert
 * zurueck.
 *
 * Grenze der Regel: sie sieht nur den direkten Aufruf im Handler. Ruft der
 * Handler eine Funktion, die ihrerseits fragt (health.js: deleteMed), faellt
 * das hier nicht auf - eine transitive Aufloesung ueber Modulgrenzen waere
 * raterei und wuerde bei jeder Umbenennung falsch anschlagen.
 */
test('ein Dialog ueber einem offenen Modal nutzt confirmOverModal', () => {
  const violations = [];

  for (const file of walkJsFiles('../public/')) {
    if (file.includes('/components/modal/')) continue; // definiert beide
    const lines = read(file).split('\n');

    lines.forEach((line, index) => {
      if (!/\bconfirmModal\s*\(/.test(line)) return;
      if (/^\s*(import|\/\/|\*)/.test(line)) return;

      // Vorfahren-Kette rein ueber Einrueckung: die jeweils naechste Zeile
      // oberhalb mit kleinerer Einrueckung. Steht ein `onSave` darin, laeuft der
      // Aufruf im Rumpf eines offenen Modals.
      let level = lines[index].search(/\S/);
      for (let i = index - 1; i >= 0 && level > 0; i -= 1) {
        const indent = lines[i].search(/\S/);
        if (indent === -1 || indent >= level) continue;
        level = indent;
        if (!/\bonSave\s*[:({]/.test(lines[i])) continue;
        violations.push(`${file}:${index + 1}: ${line.trim().slice(0, 80)}`);
        break;
      }
    });
  }

  assert.deepEqual(violations, [],
    'confirmModal() aus einem offenen Modal heraus gehoert auf confirmOverModal() umgestellt');
});

/**
 * Wer Lucide-Platzhalter einfuegt, materialisiert sie selbst.
 *
 * Ausgangsbefund (#668): in der Hauswirtschaft blieben die Bearbeiten- und
 * Loeschen-Knoepfe einer Aufgabe leer, sobald sie ueber einen Vorschlag angelegt
 * wurde - erst ein Reload brachte die Icons. `renderTasks()` fuegte
 * `<i data-lucide>` ein, ohne `createIcons` zu rufen; das tat nur
 * `renderCurrentTab()`. Beim Tabwechsel ging das gut, bei den fuenf anderen
 * Aufrufern (Anlegen, Abhaken, Zurueckholen, Loeschen, Bearbeiten-Modal) nicht.
 * `renderReports()` hatte dieselbe Luecke.
 *
 * Die Regel ist deshalb nicht "jede Render-Funktion ruft createIcons", sondern:
 * hat eine Funktion mehr als einen Aufrufer, darf sie das Materialisieren nicht
 * an ihn delegieren - der naechste Aufrufer erbt die Annahme nicht.
 *
 * Zwei Formen zaehlen als erfuellt: der direkte `createIcons`-Aufruf und ein
 * datei-lokaler Helfer, der ihn kapselt (rewards.js: `icons(el)`).
 *
 * Grenzen der Regel: Element-Fabriken sind ausgenommen - sie befuellen ein
 * losgeloestes Element und geben es zurueck, materialisieren laesst sich das
 * erst am eingehaengten Baum (pantry.js: `rowEl`, `cartEl`).
 * Funktionen mit genau einem Aufrufer ebenso: dort ist die Zustaendigkeit
 * eindeutig und nachlesbar (calendar.js: `renderAgendaView`). Beides faellt auf,
 * sobald ein zweiter Aufrufer dazukommt.
 *
 * Aufrufer werden am Namen erkannt, Kommentarzeilen zaehlen deshalb nicht mit -
 * sonst haette der Satz "pro render() genau einmal erzeugt" (shopping.js) einen
 * zweiten Aufrufer vorgetaeuscht.
 *
 * Lit-Seiten zeichnen ueber `draw()` (utils/lit-draw.ts) und stehen hier nicht:
 * der Draw materialisiert die Icons seiner Knoten selbst, bevor er sie
 * einfuegt (#3319, gehalten von test:lit-draw). Die Regel gilt dort durch Bau,
 * nicht durch diesen Textguard.
 */
test('Render-Funktionen mit mehreren Aufrufern materialisieren ihre Icons selbst', () => {
  const violations = [];
  const withoutComments = (body) => body
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((line) => !/^\s*(\/\/|\*)/.test(line)).join('\n');

  for (const file of [...walkJsFiles('../public/pages/'), ...walkJsFiles('../public/components/')]) {
    const fns = topLevelFunctions(read(file)).map(([name, body]) => [name, withoutComments(body)]);

    // Helfer, die nur `createIcons` kapseln, ohne selbst Markup einzufuegen.
    const helpers = fns
      .filter(([, body]) => /createIcons/.test(body) && !/data-lucide=/.test(body))
      .map(([name]) => name);
    // Ein Dialog ueber `openModal({ ... })` materialisiert sein Markup im
    // Baustein selbst (modal.js, „Lucide-Icons rendern" nach dem Einhaengen) -
    // ob ein oder zwei Aufrufer ihn oeffnen, ist dafuer gleich (R24: der
    // Zyklus-FAB oeffnet `openDayLogModal` als zweiter Aufrufer).
    const materialises = (body) => /createIcons/.test(body)
      || /\bopenModal\(\{/.test(body)
      || helpers.some((name) => new RegExp(`\\b${name}\\s*\\(`).test(body));

    for (const [name, body] of fns) {
      if (!/\.(insertAdjacentHTML|replaceChildren)\s*\(/.test(body)) continue;
      // Was in ein `<template>` geht (R22, swipe-row.js `deferredRevealHtml`),
      // materialisiert erst, wer es einhaengt - hier waere es ein Leerlauf.
      if (!/data-lucide=/.test(body.replace(/deferredRevealHtml\(`[\s\S]*?`\)/g, ''))) continue;
      if (materialises(body)) continue;
      if (/document\.createElement\(/.test(body) && /\breturn\b/.test(body)) continue; // Element-Fabrik

      const callers = fns.filter(([other, otherBody]) =>
        other !== name && new RegExp(`\\b${name}\\s*\\(`).test(otherBody));
      if (callers.length <= 1) continue;

      violations.push(`${file}: ${name}() - ${callers.length} Aufrufer `
        + `(${callers.map(([caller]) => caller).join(', ')})`);
    }
  }

  assert.deepEqual(violations, [],
    'Diese Funktionen fügen <i data-lucide> ein, überlassen das Materialisieren aber '
    + `ihren Aufrufern. Ein lucide.createIcons({ el: ... }) gehört ans Ende:\n${violations.join('\n')}`);
});

test('Jeder Sortable-Nutzer hat einen tastaturbedienbaren Reorder-Pfad', () => {
  // Die Regel steht im Kopf von public/utils/sortable.ts: "Drag ist NIE der
  // einzige Weg". Sie gilt für JEDEN Aufrufer, nicht für eine Liste bekannter
  // Dateien - deshalb sucht der Guard die Aufrufer selbst. Ohne ihn wäre die
  // Zusage eine wandernde Annahme: der nächste makeSortable()-Aufruf erbt sie
  // aus einem Kommentar, den niemand liest.
  //
  // Als Pfad zählt eine Tastenbehandlung, die die Reihenfolge ändert: entweder
  // Auf/Ab-Bedienelemente (Kategorie-Manager) oder Pfeiltasten an einem
  // fokussierbaren Griff (Einkaufsliste, #678).
  //
  const violations = [];

  // DRITTER FALL SEIT #808: eine Liste, die gar nicht sortiert (`sort: false`),
  // hat keine Reihenfolge, die eine Pfeiltaste ändern könnte. Das Aufgabenboard
  // schiebt Karten zwischen Spalten, und sein Tastaturweg ist der
  // Weiterschalt-Knopf auf jeder Karte. Der Guard hätte ihn nicht erkannt und
  // wäre beim Richtigstellen rot geworden - dann liegt der Guard falsch, nicht
  // der Code.
  //
  // Geprüft wird die Sache statt der Schreibweise, und zwar genau die, die der
  // Kopf von sortable.js verlangt: ein Pfad, "der DENSELBEN Persistenz-Handler
  // aufruft". Zwei getrennte Wege, die dasselbe zu tun behaupten, laufen
  // auseinander, sobald einer einen Sonderfall bekommt.
  //
  // DIE ERSTE FASSUNG WAR EINE FREIKARTE MIT UMWEG (Review zu #808). Sie schnitt
  // alle namensähnlichen Tokens des ersten onEnd-Blocks mit denen aller
  // Klick-Handler der Datei: `api.patch()` an zwei unabhängigen Stellen ergab
  // den geteilten Namen `patch`, `String()` war nicht ausgeschlossen, und EIN
  // `sort: false` irgendwo in der Datei befreite jeden anderen Sortable darin.
  // Deshalb jetzt: je makeSortable-Aufruf einzeln, nur im Datei-eigenen
  // Funktionsnamen, und keine Methodenaufrufe.

  /** Der Argument-Block eines Aufrufs ab `(`, über Klammerbalance abgegrenzt. */
  function callBlock(source, openParen) {
    let depth = 0;
    for (let i = openParen; i < source.length; i++) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')') { depth--; if (depth === 0) return source.slice(openParen, i + 1); }
    }
    return source.slice(openParen);
  }

  /**
   * Namen, die in DIESEM Block aufgerufen werden und in der Datei auch als
   * Funktion stehen. Ein `x.foo()` zählt nicht: der Name gehört dann einem
   * fremden Objekt, und zwei Aufrufe von `api.patch()` sind kein geteilter Pfad.
   */
  function localCallsIn(block, source) {
    const defined = new Set([
      ...[...source.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]),
      ...[...source.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function\b)/g)].map((m) => m[1]),
    ]);
    return new Set(
      [...block.matchAll(/(^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g)]
        .map((m) => m[2])
        .filter((name) => defined.has(name))
    );
  }

  for (const file of [...walkJsFiles('../public/pages/'), ...walkJsFiles('../public/components/')]) {
    if (!/\bmakeSortable\s*\(/.test(read(file))) continue;
    // Eine Komponente als Ordner ist EIN Baustein: der Zug steht in einem Teil, die Tasten
    // im Element. Seitenordner bleiben je Datei geprueft.
    const folder = file.match(/^\.\.\/public\/components\/[\w-]+\//)?.[0];
    const source = folder ? walkJsFiles(folder).map((part) => read(part)).join('\n') : read(file);

    const hasArrowKeys   = /['"]ArrowUp['"]/.test(source) && /['"]ArrowDown['"]/.test(source);
    const hasMoveButtons = /data-action="(up|down)"/.test(source)
      || /'(up|down)'/.test(source) && /addEventListener\(\s*['"]click['"]/.test(source);
    if (hasArrowKeys || hasMoveButtons) continue;

    // Was aus den Klick-Handlern der Datei heraus läuft - einmal gesammelt.
    const clickNames = new Set();
    for (const m of source.matchAll(/addEventListener\(\s*['"]click['"]/g)) {
      const block = source.slice(m.index, m.index + 2500);
      for (const name of localCallsIn(block, source)) clickNames.add(name);
    }

    // Jeder makeSortable-Aufruf muss FÜR SICH bestehen.
    const offen = [];
    for (const m of source.matchAll(/\bmakeSortable\s*\(/g)) {
      const block = callBlock(source, m.index + m[0].length - 1);
      if (!/sort:\s*false/.test(block)) { offen.push(m.index); continue; }
      const geteilt = [...localCallsIn(block, source)].filter((n) => clickNames.has(n));
      if (!geteilt.length) offen.push(m.index);
    }
    if (!offen.length) continue;

    violations.push(file);
  }

  assert.deepEqual(violations, [],
    'Diese Dateien machen Listen per Drag sortierbar, ohne einen Tastaturpfad daneben. '
    + 'Drag allein ist für Tastatur- und Screenreader-Bedienung kein Weg (siehe den Kopf '
    + `von public/utils/sortable.ts):\n${violations.join('\n')}`);
});

test('Der Sortiergriff nimmt sich die Geste aus der Wischbedienung', () => {
  // Griff und Wischgeste teilen sich dieselbe Zeile. Ohne die Ausnahme im
  // touchstart liefe das seitliche Wackeln beim Hochziehen als Wischweg mit und
  // die Karte rutschte unter dem Finger auf "erledigt".
  //
  // Die Zusage liegt seit dem Herausziehen des Wisch-Helfers (Runde 4, C-2) auf
  // ZWEI Ebenen, und beide werden hier geprueft: das Modul benennt den Griff,
  // der geteilte Helfer nimmt ihn im touchstart aus. Vorher stand beides in
  // shopping.js - der Guard prueft die Zusage, nicht ihren Ort.
  assert.match(pageSource('shopping'), /ignore:\s*'\.list-row__drag'/,
    'Die Einkaufsliste muss ihren Sortiergriff als Ausnahme benennen.');
  assert.match(read('../public/utils/swipe-row.ts'), /touchstart[\s\S]{0,600}ignore[\s\S]{0,120}closest/,
    'Der geteilte Wisch-Helfer muss die Ausnahme im touchstart auswerten.');
});

test('Der Modulkopf trägt kein Glas, und das bleibt so', () => {
  // Eine BEGRÜNDETE Abweichung vom Kanon, und deshalb braucht sie einen Guard:
  // die belegte Liquid-Glass-Linie führt Navigationsleisten transparent. Yuvomi
  // stellt den Kopf nahtlos und opak auf den Seitengrund, weil die
  // kollabierende Large-Title-Leiste davon lebt - Glas zeigte am Scroll-Anfang
  // eine Fläche, wo gerade keine sein soll. Dazu kommt der WebKit-Grund, der an
  // der Regel selbst steht: sticky plus backdrop-filter in einem
  // overflow:auto-Container leert auf iOS den ganzen Scrollport.
  //
  // Ohne diesen Guard liest sich die Abweichung als Auslassung, und jemand baut
  // sie „zurück zum Kanon".
  //
  // Die Klassen, die MIT dem Kopf auf einem Element sitzen, kommen aus dem
  // Markup, nicht aus einer Liste: ein Modul, das seiner eigenen Kopfklasse Glas
  // gäbe, wäre sonst unsichtbar (dieselbe Lehre wie beim Umzug eines geteilten
  // Bausteins - der Konflikt sitzt im ELEMENT, nicht im Selektortext).
  const headClasses = new Set(['page-toolbar']);
  for (const file of walkFrontendFiles('../public/')) {
    for (const [, value] of read(file).matchAll(/class="([^"]*\bpage-toolbar\b[^"]*)"/g)) {
      for (const cls of value.split(/\s+/)) {
        if (cls && !cls.startsWith('${') && !cls.includes('--')) headClasses.add(cls);
      }
    }
  }

  const offenders = [];
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((f) => f.endsWith('.css'))) {
    for (const { selector, body, at } of eachRule(read(`../public/styles/${file}`))) {
      if (!/backdrop-filter\s*:\s*(?!none)/.test(body)) continue;
      const hit = [...headClasses].find((cls) => new RegExp(`\\.${cls}(?![\\w-])`).test(selector));
      if (hit) offenders.push(`${file}: ${at.join(' ')} ${selector} (über .${hit})`);
    }
  }

  assert.deepEqual(offenders, [],
    'Der Modulkopf ist opak - eine begründete Abweichung vom Kanon, siehe DESIGN.md '
    + '„Die Glas-ist-Chrome-Regel".\n  ' + offenders.join('\n  '));

  // Eine Sonde, die nichts gesehen hat, darf nicht urteilen: fände sie den Kopf
  // im Markup nicht mehr, bliebe sie mit jedem Verstoß grün.
  assert.ok(headClasses.size >= 4,
    `Nur ${headClasses.size} Kopf-Klassen im Markup gefunden - erwartet ist .page-toolbar `
    + 'plus die Modul-Klassen, die sich ein Element mit ihr teilen.');
});

test('Eine Wischgeste, die löscht, hat einen Rückgängig-Weg', () => {
  // Der Rechtswisch im Einkauf rief `api.delete` direkt: sofort und endgültig,
  // ohne Undo-Toast, mit flyOut. Es war die einzige Stelle der App, an der eine
  // Geste unwiderruflich Daten entfernt - und wer sie in Aufgaben und
  // Geburtstagen als harmlos gelernt hatte, verlor hier ohne Rückweg.
  //
  // Geprüft wird die ROLLE, nicht der Ort: die Rollenklasse des Reveal-Panels
  // trägt die Bedeutung der Geste (§2, Runde 6: Seite und Rolle sind zwei
  // Achsen). Von der Richtung aus folgt der Guard der Kante zu der Funktion,
  // die sie ruft - `run: (row) => deleteBirthday(...)` liegt eine Definition
  // weiter, und nur dort steht der Rückweg.
  //
  // ES GIBT ZWEI RÜCKWEGE, UND WELCHER RICHTIG IST, ENTSCHEIDET DIE REICHWEITE
  // DER TAT (Ulas, 2026-08-07). Lässt sie sich in einem Satz zurücknehmen,
  // gehört ihr der Undo-Toast: er unterbricht nicht und hält den Weg fünf
  // Sekunden offen. Wirkt sie ÜBER IHR MODUL HINAUS, gehört ihr die
  // Bestätigung - denn dann muss der Rückweg die Nebenwirkung BENENNEN, und
  // das kann nur ein Dialog vor der Tat. Ein Abo zu löschen nimmt seine
  // Erinnerungen und die Budget-Buchung der nächsten Zahlung mit; ein
  // Undo-Toast hätte diese Information stillschweigend verschluckt, um eine
  // Guard-Zeile zu erfüllen.
  //
  // Beides ist ein Rückweg, keines ist die Ausnahme des anderen - dieselbe
  // Trennung, die der Kanon zwischen Undo und Action Sheet zieht.
  //
  // GRENZE: eine Löschgeste ohne `--delete` in ihrer Rollenklasse sieht er
  // nicht. Das ist derselbe Anker, den die Wisch-Semantik-Tabelle benutzt -
  // wer eine Rolle ohne ihre Rollenklasse baut, bricht schon die Achsen-Regel.
  const seen = [];

  // Eine Bestätigung zählt nur als Rückweg, wenn sie als destruktiv AUFTRITT.
  // `confirmModal(...)` ohne `danger` ist ein beliebiger Dialog; die rote
  // Bestätigungstaste ist das, was den Rückweg für den Nutzer erkennbar macht.
  const guardsDestructively = (body) => /confirmModal\s*\(/.test(body) && /danger:\s*true/.test(body);

  // Folder pages whole (read() joins the parts): the reveal and the function it calls can stand
  // in two parts of the page.
  for (const file of flatJsWithFolderPages('../public/pages/')) {
    const source = read(`../public/pages/${file}`);

    const actions = [];
    for (const match of source.matchAll(/reveal:\s*'([^']+)'/g)) {
      if (!match[1].includes('--delete')) continue;
      const body = enclosingObject(source, match.index);
      if (body) actions.push(body);
    }

    // Vollständigkeit: nennt das Markup ein Lösch-Reveal, muss auch eine
    // Richtung dazu geparst sein. Sonst ist der Guard still blind geworden.
    assert.equal(source.includes('swipe-reveal--delete') && actions.length === 0, false,
      `${file} rendert ein Lösch-Reveal, aber keine Wischrichtung verweist darauf.`);

    // A part of a folder page calls a function another part of the same page defines.
    const page = file.includes('/') ? pageSource(file.split('/')[0]) : source;
    for (const body of actions) {
      seen.push(file);
      const hasWayBack = (text) => /scheduleUndoableDelete/.test(text) || guardsDestructively(text);
      const direct = hasWayBack(body);
      // `!?`: ein TS-Ordner ruft ueber den Haken-Hub mit Non-null (`shopHooks.deleteItemUndoable!(`).
      const viaCall = [...body.matchAll(/([A-Za-z_$][\w$]*)!?\s*\(/g)]
        .some(([, name]) => hasWayBack(functionBody(page, name) ?? ''));

      assert.ok(direct || viaCall,
        `${file}: der Löschwisch braucht einen Rückweg - scheduleUndoableDelete, wenn die Tat `
        + 'in einem Satz zurückzunehmen ist, sonst eine confirmModal-Bestätigung mit danger: true, '
        + 'die die Nebenwirkung benennt. Direkt löschen ist keines von beidem.');
    }
  }

  assert.ok(seen.length >= 2,
    `Erwartet: Einkauf und Geburtstage tragen einen Löschwisch. Gefunden: ${seen.join(', ') || 'keinen'}`);
});

// --------------------------------------------------------------------------
// Zeilenlisten-Regel (HIG-Rollout Runde 3, dokumentiert in tokens.css)
//
// Eine Folge gleichartiger Zeilen liegt in GENAU EINEM Traeger; die Zeilen
// darin sind flaechen- und kantenlos und trennen sich ueber den +-Kombinator.
// Der Guard prueft die REGEL, nicht eine Liste von Dateien: er liest ALLE
// Stylesheets, sucht jede Haarlinien-Trennung `X + X { border-top: … }` und
// haelt die zugehoerige Basisregel `X { … }` frei von Karten-Merkmalen.
// Damit greift er auch fuer Zeilenlisten, die es heute noch nicht gibt.
// (Lehre aus der Kuechen-Zusammenfuehrung: ein Guard ueber eine Allowlist
// deckt keine Regel ab, sondern N Dateien.)
// --------------------------------------------------------------------------
test('row lists sit in exactly one carrier', () => {
  const files = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((name) => name.endsWith('.css'));

  // Eine Zeile, die sich per +-Kombinator von der naechsten trennt, ist Teil
  // einer Liste in einem Traeger. Sie darf deshalb selbst keine Karte sein.
  // Werte werden ausgelesen und geprueft, nicht per Lookahead ausgeschlossen:
  // `border-radius:\s*(?!0)` ist wahr, sobald `\s*` leer matchen darf - der
  // Lookahead sieht dann das Leerzeichen statt der Null.
  //
  // UEBER `eachRule()`, NICHT UEBER DEN ROHEN TEXT (#1456). Die erste Fassung
  // las die Stylesheets mit eigenen Regexen, und `(?:^|;)\s*border-radius:`
  // beginnt nie hinter einem Kommentar: in `.countdown-item` steht einer
  // zwischen dem vorigen `;` und dem Radius, und der Guard sah ihn nicht. Das
  // Urteil ueber die Zeile fiel damit am Kommentar, nicht an der Regel.
  // `eachRule()` streift Kommentare vorher ab.
  const declared = (body, prop) => {
    const hits = [...body.matchAll(new RegExp(`(?:^|;)\\s*${prop}:([^;]*)`, 'g'))];
    return hits.map((m) => m[1].trim());
  };
  const CARD_MARKERS = [
    { prop: 'box-shadow', isCard: (v) => v !== 'none' },
    { prop: 'border-radius', isCard: (v) => !/^0(px|rem)?$/.test(v) },
    { prop: 'background', isCard: (v) => /^var\(--color-surface(-work|-raised|-elevated)?\)$/.test(v) },
    { prop: 'background-color', isCard: (v) => /^var\(--color-surface(-work|-raised|-elevated)?\)$/.test(v) },
  ];

  // BENANNTE AUSNAHMEN, und jede muss noch gesehen werden: ein Eintrag, den
  // der Guard nicht mehr trifft, ist eine Ausnahme ohne Gegenstand und faellt
  // unten als veraltet auf. Der Schluessel traegt den WERT - ein anderer
  // Radius an derselben Zeile ist wieder ein Befund.
  // (Hier stand `.countdown-item border-radius: var(--radius-sm)` - die Zeile ist
  // seit DW-P1-4 die geteilte `.list-row` und traegt keinen Radius mehr; #1456
  // ist damit fuer die Uebersicht beantwortet: der Fokusring rueckt nach innen.)
  const EXEMPT = new Map();
  const exemptSeen = new Set();
  let rowCount = 0;

  const offenders = [];
  for (const name of files) {
    const rules = [...eachRule(read(`../public/styles/${name}`))];
    const parts = (rule) => rule.selector.split(',').map((part) => part.trim());
    // `X + X { … border-top … }` - derselbe Selektor auf beiden Seiten ist die
    // Signatur der Haarlinien-Trennung (im Unterschied zu `.a + .b`, das ein
    // Geschwister-Abstand sein kann).
    const rows = new Set();
    for (const rule of rules) {
      if (!/(?:^|;)\s*border-top:/.test(rule.body)) continue;
      for (const part of parts(rule)) {
        const pair = part.match(/^(\.[\w-]+)\s*\+\s*\1$/);
        if (pair) rows.add(pair[1]);
      }
    }

    rowCount += rows.size;

    // Basisregel des Selektors: exakt `X`, nicht `.foo X` und nicht
    // `X--modifier` - in jeder Regel, die ihn fuehrt, auch in einem At-Block.
    for (const selector of rows) {
      for (const rule of rules) {
        if (!parts(rule).includes(selector)) continue;
        for (const marker of CARD_MARKERS) {
          for (const value of declared(rule.body, marker.prop)) {
            if (!marker.isCard(value)) continue;
            const id = `${name} ${selector} ${marker.prop}: ${value}`;
            if (EXEMPT.has(id)) {
              exemptSeen.add(id);
              continue;
            }
            offenders.push(`${name} ${selector} traegt ${marker.prop}: ${value} - eine Zeile in einer Liste ist keine Karte`);
          }
        }
      }
    }
  }

  // DIE LISTEN-KACHELN DER UEBERSICHT (Critique DW 2026-10-26, DW-P1-4). Ihre
  // Zeilen trennten sich auf drei Arten: Haarlinie per `border-bottom` samt
  // `:last-child`-Ausnahme und Radius (Aufgaben, Termine - die Linie bog an
  // beiden Enden hoch, DW-P3-1), eigene `X + X`-Linie (Geburtstage, Vorrat,
  // Countdown, Einkauf), oder gar nicht (Schichtplan, Entsorgung). Der Traeger
  // ist die Kachel: die Folge traegt `.row-divided` (`widgetRows`), die Zeile
  // ist die geteilte `.list-row` und zeichnet weder Linie noch Karte selbst.
  const dash = [...eachRule(read('../public/styles/dashboard.css'))];
  const DASH_ROWS = ['task-item', 'event-item', 'birthday-widget-item', 'countdown-item', 'pantry-widget-row',
    'schedule-widget-row', 'waste-widget-row', 'shopping-widget-list', 'rewards-member', 'family-member'];
  const lastBorderNone = new Set(dash.filter((r) => /(?:^|;)\s*border-bottom:\s*(?:none|0)/.test(r.body))
    .flatMap((r) => r.selector.split(',').map((x) => x.trim()))
    .map((x) => x.match(/^(\.[\w-]+):last-child$/)?.[1]).filter(Boolean));
  for (const rule of dash) {
    for (const part of rule.selector.split(',').map((x) => x.trim())) {
      if (lastBorderNone.has(part) && /(?:^|;)\s*border-bottom:\s*1px/.test(rule.body)) {
        offenders.push(`dashboard.css ${part} trennt per border-bottom + :last-child - die Linie gehoert dem Traeger (+-Kombinator)`);
      }
      const leaf = part.split(/\s*[\s>+~]\s*/).pop();
      const row = DASH_ROWS.find((cls) => new RegExp(`^\\.${cls}(?![\\w-])(?::[\\w-]+(?:\\([^)]*\\))?)*$`).test(leaf));
      if (!row) continue;
      for (const prop of ['border-top', 'border-bottom']) {
        for (const value of declared(rule.body, prop)) {
          if (!/^(?:0|none)$/.test(value)) offenders.push(`dashboard.css ${part} zeichnet ${prop}: ${value} selbst - die Haarlinie zieht der Traeger (.row-divided)`);
        }
      }
      for (const marker of CARD_MARKERS) {
        for (const value of declared(rule.body, marker.prop)) {
          if (marker.isCard(value)) offenders.push(`dashboard.css ${part} traegt ${marker.prop}: ${value} - eine Zeile in einer Kachel ist keine Karte`);
        }
      }
    }
  }
  const page = overviewBuildSource();
  assert.match(page, /function widgetRows\([^)]*\) \{\s*const classes = `widget__rows row-divided\$\{[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*return tag === 'ul' \? html`<ul class=\$\{classes\}>\$\{rows\}<\/ul>` : html`<div class=\$\{classes\}>\$\{rows\}<\/div>`;/,
    'die Zeilenfolge einer Kachel traegt `.row-divided`: die Kachel ist ihr EINER Traeger');
  for (const row of DASH_ROWS) {
    const uses = [...page.matchAll(new RegExp(`class="([^"]*\\b${row}\\b(?![\\w-])[^"]*)"`, 'g'))].map((m) => m[1]);
    assert.ok(uses.length, `${row}: steht nicht mehr im Markup`);
    for (const cls of uses) {
      if (/--more\b/.test(cls)) continue;
      assert.match(cls, /(?:^|\s)list-row(?:\s|$)/, `${row} ist die geteilte Zeile (class="${cls}")`);
    }
  }

  // Ein Guard, der keine Zeilenliste gefunden hat, darf nicht urteilen.
  assert.ok(rowCount > 0, 'Keine `X + X { border-top }`-Zeile gefunden - der Guard hat nichts gemessen.');
  assert.deepEqual(offenders, []);
  assert.deepEqual([...EXEMPT.keys()].filter((id) => !exemptSeen.has(id)), [],
    'Ausnahmen, die der Guard nicht mehr trifft - Eintrag streichen');
});

// --------------------------------------------------------------------------
// Zeilenlisten-Regel, ZWEITE HAELFTE (Runde 6, Phase 5a) - Ebene 3, Signatur.
//
// Die erste Haelfte oben sucht `X + X { border-top }` und findet damit NUR,
// wer die Regel schon befolgt. Eine Liste, die sie nie angewandt hat, hat
// keine solche Deklaration und wird nie besucht - genau deshalb blieben
// `.task-card` und `.agenda-event` bis zum Finish-Review unentdeckt.
//
// DIE SIGNATUR EINER KARTE PRO ZEILE, in zwei Teilen:
//   (1) Die Klasse wird in einer Render-Schleife WIEDERHOLT ausgegeben - sie
//       steht also fuer eine Folge gleichartiger Elemente, nicht fuer ein
//       Einzelstueck. Abgeleitet aus `.map(`-Rueckgaben in public/pages/,
//       nicht aus einer Dateiliste.
//   (2) Sie traegt eine eigene KARTENFLAECHE (`--color-surface*`) UND ihren
//       Stapelabstand SELBST (`margin-bottom` / `margin-block-end`). Das ist
//       der Kern: eine Karte pro Zeile ist die Flaeche UND der Abstand zur
//       naechsten. In einer Zeilenliste gehoert beides dem Traeger - die
//       Flaeche der Gruppe, die Trennung `.list-rows > * + *`.
//
// WARUM DER SCHATTEN NICHT DAS MERKMAL IST: er hebt, was schon eine Flaeche
// hat. `.cal-task-chip` traegt einen Schatten auf einer color-mix-Toenung und
// ist eine Tint-Bar im Monatsraster, keine Karte in einer Zeilenliste.
//
// AUSNAHME, MECHANISCH STATT NAMENTLICH: wer `break-inside: avoid` traegt,
// fliesst in einer Multicolumn-Masonry (`.health-overview__grid`), und dort
// IST der eigene Aussenabstand der einzige Weg, Kacheln zu trennen - `gap`
// wirkt zwischen Spalten, nicht zwischen Elementen einer Spalte. Das ist die
// Raster-Ausnahme der Regel, an der Kachel selbst ablesbar.
//
// GRENZE, BEWUSST BENANNT: eine Kartenspalte, die ihre Trennung dem `gap`
// ihres Traegers ueberlaesst (`.documents-list--list > .document-row`), sieht
// diese Haelfte NICHT - der Traeger einer Liste ist in dieser Codebasis
// statisch nicht aufloesbar (`list.insertAdjacentHTML(..., docs.map(...))`).
// Vollstaendig ist das nur im gerenderten Dokument (Ebene 4).
// --------------------------------------------------------------------------

// Wurzelklassen, die in einer Render-Schleife wiederholt ausgegeben werden.
// Quelle ist das Markup, nicht eine Namensliste: jede `.map(`-Rueckgabe, die
// ein Element oeffnet, und jede render*-Funktion, die aus einer solchen
// Rueckgabe heraus aufgerufen wird (`renderSwipeRow(t, renderTaskCard(t))`
// liefert BEIDE - der Wrapper und die Karte darin).
function repeatedRootClasses() {
  const firstClass = (text) => {
    const value = text.match(/class="([^"$]*)/)?.[1]?.trim().split(/\s+/)[0];
    return value && /^[a-z][\w-]*$/.test(value) ? value : null;
  };
  // Klammerweise statt per Regex: ein Callback enthaelt selbst Klammern.
  const callArgs = (source, parenIndex) => {
    let depth = 0;
    for (let i = parenIndex; i < source.length; i += 1) {
      if (source[i] === '(') depth += 1;
      else if (source[i] === ')') {
        depth -= 1;
        if (depth === 0) return source.slice(parenIndex + 1, i);
      }
    }
    return '';
  };

  const roots = new Map();
  for (const path of walkJsFiles('../public/pages/')) {
    const source = read(path);

    // Wurzelklasse je Funktion: die erste Klasse NACH ihrem `return \``, nicht
    // die erste der Funktion - sonst gewinnt eine innere Schleife (in
    // renderTaskCard steht die Subtask-Zeile vor dem return).
    const returned = new Map();
    for (const match of source.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
      const slice = source.slice(match.index, match.index + 6000);
      const start = slice.indexOf('return `');
      const value = start >= 0 ? firstClass(slice.slice(start, start + 900)) : null;
      if (value) returned.set(match[1], value);
    }

    for (const match of source.matchAll(/\.map\s*\(/g)) {
      const body = callArgs(source, match.index + match[0].length - 1);
      if (!body) continue;
      const found = new Set();
      const inline = firstClass(body.slice(0, 600));
      if (inline) found.add(inline);
      for (const call of body.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
        if (returned.has(call[1])) found.add(returned.get(call[1]));
      }
      if (returned.has(body.trim())) found.add(returned.get(body.trim()));
      for (const value of found) {
        if (!roots.has(value)) roots.set(value, new Set());
        roots.get(value).add(path.replace('../public/pages/', ''));
      }
    }
  }
  return roots;
}

test('row lists: a repeated sheet that stacks itself is a card per row', () => {
  const roots = repeatedRootClasses();
  assert.ok(roots.size > 50,
    `Nur ${roots.size} wiederholte Wurzelklassen gefunden - die Ableitung aus den `
    + 'Render-Schleifen greift nicht mehr, und ein Guard, der nichts gesehen hat, '
    + 'darf nicht urteilen.');

  const rules = new Map(); // Klasse -> [{ file, body }]
  for (const name of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    for (const { selector, body } of eachRule(read(`../public/styles/${name}`))) {
      for (const part of selector.split(',')) {
        const single = part.trim().match(/^\.([\w-]+)$/);
        if (!single) continue;
        if (!rules.has(single[1])) rules.set(single[1], []);
        rules.get(single[1]).push({ file: name, body });
      }
    }
  }

  const values = (body, prop) =>
    [...body.matchAll(new RegExp(`(?:^|;)\\s*${prop}:([^;]*)`, 'g'))].map((m) => m[1].trim());
  const CARD_SURFACE = /^var\(--color-surface(-work|-raised|-elevated)?\)$/;
  const isZero = (value) => /^0(px|rem|em)?$/.test(value);

  const offenders = [];
  for (const [cls, files] of [...roots].sort()) {
    const own = rules.get(cls) ?? [];
    const sheet = own.find((rule) =>
      [...values(rule.body, 'background'), ...values(rule.body, 'background-color')]
        .some((value) => CARD_SURFACE.test(value)));
    if (!sheet) continue;
    const spacing = own.find((rule) =>
      [...values(rule.body, 'margin-bottom'), ...values(rule.body, 'margin-block-end')]
        .some((value) => !isZero(value)));
    if (!spacing) continue;
    // Multicolumn-Masonry: der eigene Rand ist dort der einzige Trennweg.
    if (own.some((rule) => values(rule.body, 'break-inside').includes('avoid'))) continue;

    offenders.push(
      `.${cls} (${[...files].join(', ')}) traegt in ${sheet.file} eine eigene Kartenflaeche `
      + 'UND ihren Stapelabstand selbst - das ist eine Karte pro Zeile. '
      + 'Flaeche und Trennung gehoeren dem Traeger (Muster: .list-rows > * + *).');
  }
  assert.deepEqual(offenders, []);
});

// --------------------------------------------------------------------------
// Buttonform (HIG-Rollout Runde 3): die Kapsel, app-weit EINE.
//
// Der Befund, den dieser Guard fernhaelt, war nie eine falsche Zahl, sondern
// eine zweite Regel: `.btn` stand auf --radius-md, glass.css zog
// `.btn--primary`/`.btn--secondary` auf --radius-full, und `.btn--icon` blieb
// bei --radius-sm - welche Form ein Button bekam, entschied die
// Ladereihenfolge. Der Guard prueft deshalb nicht den Wert der Basisregel,
// sondern dass ueberhaupt KEINE andere Regel den Buttonradius neu setzt.
// --------------------------------------------------------------------------
test('one button shape app-wide', () => {
  const files = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((name) => name.endsWith('.css'));

  const base = cssRuleBody(read('../public/styles/layout.css'), '\n.btn');
  assert.match(base, /border-radius:\s*var\(--radius-full\)/,
    'Die Kapsel steht in der .btn-Basisregel (Direction Contract: „Kapsel-Controls").');

  const offenders = [];
  for (const name of files) {
    for (const { selector, body } of eachRule(read(`../public/styles/${name}`))) {
      // Jede Regel, deren Selektorliste eine .btn-Variante enthaelt.
      if (!/\.btn[\w-]*/.test(selector)) continue;
      if (name === 'layout.css' && selector === '.btn') continue;
      const radius = body.match(/(?:^|;)\s*border-radius:\s*([^;]+)/)?.[1]?.trim();
      if (!radius) continue;
      // Die Regel verbietet eine ZWEITE Form, nicht das Wiederholen der einen.
      // Der Lade-Spinner `.btn--loading::after` ist ein Kreis aus --radius-full
      // und stand nur deshalb nicht in dieser Liste, weil der alte Scanner
      // jede zweite Regel uebersprang (siehe eachRule).
      if (/--radius-full/.test(radius)) continue;
      offenders.push(`${name}: ${selector} setzt eine zweite Buttonform (${radius})`);
    }
  }
  assert.deepEqual(offenders, []);

  // ZWEITE HAELFTE, nachgeruestet in Runde 5: der Guard oben prueft nur
  // Selektoren, die `.btn` ENTHALTEN - und lief damit an drei Knoepfen vorbei,
  // die die Kapsel gar nicht erst beanspruchten. „Aktuell" (Budget), „Heute"
  // (Kalender) und „Heute" (Wochenplan) waren dieselbe Funktion in drei Formen
  // und zwei Farbgrammatiken; der Budget-Knopf war Deklaration fuer Deklaration
  // eine .btn--secondary, nur mit --radius-sm statt der Kapsel. Eine Allowlist
  // dieser drei haette den vierten nicht gefangen (Handoff §6).
  //
  // Geprueft wird deshalb die SIGNATUR der geteilten Variante: wer ihre Kante
  // (--color-border) mit ihrer Tinte (Modul-/App-Akzent) kombiniert, baut sie
  // nach und gehoert auf die Klasse. Bewusst nicht geprueft wird „jedes
  // klickbare Element traegt die Kapsel" - Toggles, Checkboxen, Wochentags-
  // waehler und Drop-Ziele sind Griffe mit eigener Form, und eine Regel, die
  // sie einzeln ausnehmen muesste, waere wieder eine Allowlist. Fuer die
  // Gegenprobe am gerenderten Dokument gibt es
  // .impeccable/redesign-tools/button-shapes.mjs.
  const handCopied = [];
  for (const name of files) {
    for (const { selector, body } of eachRule(read(`../public/styles/${name}`))) {
      if (/\.btn(?![\w-])|\.btn--/.test(selector)) continue;
      if (!/border:\s*[\d.]+px\s+solid\s+var\(--color-border\)/.test(body)) continue;
      if (!/color:\s*var\(--(?:module-accent|active-module-accent|color-accent)/.test(body)) continue;
      // AUSNAHME als Kategorie, nicht als Name: ein MEDIENRAHMEN traegt
      // dieselbe Kante und dieselbe Tinte wie .btn--secondary, hat aber feste
      // Bildmasse in Pixeln und clippt seinen Inhalt - er zeigt etwas, statt
      // etwas zu beschriften (`.dms-result__media`, die 72x96-Dokumentvorschau
      // im Papierverhaeltnis). Ein beschrifteter Knopf hat keine feste
      // Pixelhoehe mit overflow: hidden.
      if (/width:\s*\d+px/.test(body) && /height:\s*\d+px/.test(body)
        && /overflow:\s*hidden/.test(body)) continue;
      handCopied.push(
        `${name}: ${selector} baut .btn--secondary nach `
        + '- die Klasse nehmen statt die Grammatik kopieren',
      );
    }
  }
  assert.deepEqual(handCopied, []);
});

/**
 * REGEL (Redesign Runde 6, Phase 3): Ein quadratischer Icon-Knopf traegt die
 * Kapsel, und bei gleicher Breite und Hoehe ist die Kapsel ein Kreis. Apples
 * eigene Icon-Buttons sind rund.
 *
 * WARUM GENAU DIESER AUSSCHNITT. Die Buttonform-Regel gilt fuer „jedes
 * Element, das eine Aktion ausloest und eine eigene Flaeche oder Kante
 * traegt" - im Stylesheet ist das nicht scharf, weil dort weder `role` noch
 * Tag steht. Was DORT scharf ist, ist die Form eines umgrenzten Ziels:
 * gleiche Breite und Hoehe. Der Rest der Regel gehoert auf Ebene 4, wo das
 * gerenderte Dokument Tag, Rolle und Kategorie kennt (test-document-guards).
 * Zwei Ebenen fuer eine Regel, jede prueft, was auf ihr pruefbar IST.
 *
 * Die vier Ausnahme-KATEGORIEN stehen im Sektionskommentar von tokens.css.
 * Hier unten stehen ihre quadratischen Vertreter - jeder mit seiner
 * Kategorie, keiner mit „historisch gewachsen". Das ist die Umkehrung einer
 * Allowlist: geprueft werden ALLE quadratischen Formen, benannt sind nur die
 * begruendeten Ausnahmen, und alles Neue faellt durch.
 */
test('ein quadratischer Icon-Knopf ist ein Kreis', () => {
  const files = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((name) => name.endsWith('.css'));

  // Ausnahmen mit KATEGORIE. Die Kategorie ist der Pruefstein: wer hier einen
  // Eintrag ergaenzt, muss ihn einer der vier Kategorien zuordnen koennen.
  const EXEMPT = new Map([
    // 1. Zustandsschalter
    ['.item-check', 'Zustandsschalter: Checkbox der Einkaufsliste'],
    ['.subtask-item__checkbox', 'Zustandsschalter: Checkbox einer Teilaufgabe'],
    ['.rrule-day', 'Zustandsschalter: Wochentagswaehler der Wiederholung'],
    ['.health-weekday', 'Zustandsschalter: Wochentagswaehler der Gesundheit'],
    // 3. Zellen eines Rasters
    ['.ydp-cal__day', 'Rasterzelle: Tag im Datepicker-Monat'],
    ['.cycle-cal__day', 'Rasterzelle: Tag im Zyklus-Monat'],
    // Griffe mit eigener Form (Kasten-in-Kasten: Bedienelemente behalten ihre
    // Kante). Ein FELD ist kein Knopf, auch wenn es sich anklicken laesst.
    ['.ydp__trigger', 'Feld: Oeffner des Datepickers, traegt Feldkante'],
  ]);

  const decl = (body, prop) =>
    body.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`))?.[1]?.trim();

  const offenders = [];
  for (const name of files) {
    for (const { selector, body } of eachRule(read(`../public/styles/${name}`))) {
      const radius = decl(body, 'border-radius');
      if (!radius || /--radius-full|9999px|50%/.test(radius)) continue;

      // Quadratisch heisst: gleiche Breite und Hoehe, als fester Wert. Eine
      // prozentuale oder auf 100% gesetzte Breite ist eine Zeile, keine Form.
      const width = decl(body, 'width') ?? decl(body, 'min-width');
      const height = decl(body, 'height') ?? decl(body, 'min-height');
      if (!width || !height || width !== height) continue;
      if (/%|auto/.test(width)) continue;

      // Klickbar: eigener `cursor: pointer`/`grab`, oder der Selektor nennt
      // sich Knopf. Icon-KACHELN (`__icon`, `__avatar`, `__swatch`) sind
      // Traeger eines Bildes und loesen nichts aus.
      const clickable = /cursor:\s*(?:pointer|grab)/.test(body)
        || /(?:__|-)(?:btn|button)(?![\w-])/.test(selector);
      if (!clickable) continue;

      const exemptKey = [...EXEMPT.keys()].find(
        (key) => new RegExp(`${escapeForRegExp(key)}(?![\\w-])`).test(selector),
      );
      if (exemptKey) continue;

      offenders.push(`${name}: ${selector} (${width}) traegt ${radius} statt der Kapsel`);
    }
  }

  assert.deepEqual(offenders, [],
    'Ein quadratischer, klickbarer Icon-Knopf ist ein Kreis. Wer hier steht, '
    + 'traegt entweder die Kapsel oder gehoert in EXEMPT - mit seiner Kategorie.');

  // Die Ausnahmeliste ist nur so ehrlich wie ihre Eintraege: jeder muss noch
  // existieren. Eine Ausnahme fuer einen Selektor, den es nicht mehr gibt,
  // ist eine Allowlist, die niemand mehr liest.
  const allCss = files.map((name) => read(`../public/styles/${name}`)).join('\n');
  for (const key of EXEMPT.keys()) {
    assert.ok(allCss.includes(key), `EXEMPT nennt ${key}, das es nicht mehr gibt.`);
  }
});

/**
 * REGEL (Redesign Runde 6, Phase 3b): Verliert ein beschriftetes Bedienelement
 * sein Label, wechselt es in die Icon-Form seiner Familie, BEHAELT die
 * Zielgroesse `--target-base` und traegt seinen Zustand ueber getoente Flaeche
 * plus gefuelltes Icon. Wortlaut und Herleitung: Sektion 11b in tokens.css.
 *
 * WAS DIESER GUARD PRUEFT UND WARUM GENAU DAS. Pruefbar im Stylesheet ist die
 * Zielgroesse - und sie ist der Kern der Regel: ein Label zu verlieren darf ein
 * Ziel nie verkleinern. Genau das war viermal passiert, jedes Mal in einer
 * eigenen Antwort: 28x28 im Kalender, ein 50x48-Oval in den Geburtstagen,
 * 34x30 in den Einstellungen, und nur die Dokumente hatten es richtig.
 *
 * ER SUCHT DIE SIGNATUR, NICHT DIE VIER NAMEN. Gesucht wird die Regel, die ein
 * Label AUSBLENDET (`display: none` auf einem `span` oder einem `__label`/
 * `__text`/`__name`-Element). Wer diese Regel schreibt, hat den Label-Verlust
 * gebaut - und muss im selben At-Block seinem Traeger die Zielgroesse geben.
 * Damit faellt auch das fuenfte Modul durch, das die Regel noch nie kannte;
 * eine Liste der vier haette genau das nicht getan (Handoff §6).
 *
 * DAFUER BRAUCHT ER DEN AT-KONTEXT. „Im selben Block" ist die eigentliche
 * Zusage: eine Zielgroesse, die in einer ANDEREN Media-Query steht, gilt bei
 * der Breite, bei der das Label faellt, nicht. Genau diese Angabe hat der
 * Regelscanner bis Phase 3b weggeworfen (siehe eachRule).
 */
test('wer sein Label verliert, bleibt ein volles Ziel', () => {
  const files = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((name) => name.endsWith('.css'));

  // Ein LABEL ist ein `span` als letzter Teil eines Nachfahren-Selektors oder
  // ein BEM-Element, das sich Label/Text/Name/Titel nennt.
  const LABEL_PART = /^(?:span|[a-z]*\.[\w-]+__(?:label|text|name|title))$/;
  // `--target-md` (40px) zaehlt bewusst NICHT: die Regel nennt --target-base,
  // und ein Zielmass, das sie unterschreitet, waere ein Guard, der laxer ist als
  // sein Regeltext. Braucht ein kuenftiger Fall am Zeiger die 40px, ist das eine
  // Aenderung der Regel und keine stille Ausnahme im Guard.
  const targetOf = (value) => {
    if (/var\(--target-(?:base|lg)\)/.test(value)) return true;
    const px = Number.parseFloat(value);
    return Number.isFinite(px) && px >= 44;
  };
  const decl = (body, prop) =>
    body.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`))?.[1]?.trim();

  // Klickbar aus dem MARKUP, nicht aus dem Klassennamen. Die erste Fassung
  // dieses Guards fragte nur nach `cursor: pointer` und nach Namen auf `-btn`
  // - und war damit blind fuer jeden Knopf, der seine Klickbarkeit von `.btn`
  // erbt und sich nach seiner Funktion nennt. `.birthdays-toolbar__import` ist
  // genau das: der wiedereingebaute Verstoss blieb gruen. Dieselbe Signatur wie
  // die .btn-Guard-Luecke aus Session 8 - ein Guard ueber „wer sich Knopf
  // nennt" ist eine Allowlist mit extra Schritten.
  const markupControls = new Set();
  for (const file of walkFrontendFiles('../public/')) {
    for (const tag of read(file).matchAll(/<(button|a)\b([^>]*)>/g)) {
      const attrs = tag[2];
      const classAttr = attrs.match(/class=["']([^"']*)["']/)?.[1] ?? '';
      const isControl = tag[1] === 'button'
        || /role=["']button["']/.test(attrs)
        || /\bbtn\b/.test(classAttr);
      if (!isControl) continue;
      for (const token of classAttr.split(/\s+/)) {
        if (/^[\w-]+$/.test(token)) markupControls.add(`.${token}`);
      }
    }
  }
  assert.ok(markupControls.size > 50,
    'Die Knopfklassen kommen aus dem Markup - findet der Scanner keine, prueft der Guard nichts.');

  const offenders = [];

  for (const name of files) {
    const rules = [...eachRule(read(`../public/styles/${name}`))];
    // Klickbar heisst hier: das Markup baut daraus einen Knopf, irgendeine Regel
    // gibt dem Selektor einen Zeiger, oder er nennt sich Knopf. Eine Leiste,
    // deren TITEL ausgeblendet wird (`.kitchen-tabs-bar .sub-tabs-bar__title`),
    // ist damit draussen - sie loest nichts aus.
    const pointers = new Set();
    for (const rule of rules) {
      if (!/cursor:\s*(?:pointer|grab)/.test(rule.body)) continue;
      for (const sel of rule.selector.split(',')) pointers.add(sel.trim());
    }
    const isControl = (sel) => markupControls.has(sel)
      || pointers.has(sel)
      || [...pointers].some((p) => p.startsWith(`${sel}.`) || p.startsWith(`${sel}:`))
      || /(?:__|-)(?:btn|button|opt)(?![\w-])/.test(sel);

    for (const rule of rules) {
      if (!/(?:^|;)\s*display:\s*none/.test(rule.body)) continue;

      for (const raw of rule.selector.split(',').map((s) => s.trim())) {
        const parts = raw.split(/\s+/);
        const last = parts.at(-1).replace(/:not\([^)]*\)/g, '');
        if (!LABEL_PART.test(last)) continue;

        // Der Traeger: bei `X span` das X, bei `.X__label` das `.X` - und
        // zusaetzlich dessen klickbare Kinder, denn nicht jeder BEM-Block ist
        // selbst das Bedienelement (`.perm-seg` traegt, `.perm-seg__opt` klickt).
        const owners = parts.length > 1
          ? [parts.slice(0, -1).join(' ')]
          : (() => {
            const block = last.match(/^\.([\w-]+)__/)?.[1];
            if (!block) return [];
            const kin = [...pointers].filter((p) => p.startsWith(`.${block}__`)
              && !LABEL_PART.test(p));
            return kin.length ? kin : [`.${block}`];
          })();

        for (const owner of owners) {
          if (!isControl(owner)) continue;

          // Im SELBEN At-Kontext muss der Traeger beide Achsen als Zielmass
          // bekommen. Die Basisregel zaehlt nur, wenn auch das Label dort faellt.
          const sized = rules.filter((r) => r.at.join('|') === rule.at.join('|')
            && r.selector.split(',').some((s) => s.trim() === owner));
          const width = sized.map((r) => decl(r.body, 'width') ?? decl(r.body, 'min-width'))
            .find(Boolean);
          const height = sized.map((r) => decl(r.body, 'height') ?? decl(r.body, 'min-height'))
            .find(Boolean);

          if (width && height && targetOf(width) && targetOf(height)) continue;
          const at = rule.at.join(' | ') || 'Basisebene';
          offenders.push(
            `${name} [${at}]: ${owner} verliert sein Label (${last}), `
            + `bleibt aber ohne Zielgroesse (${width ?? 'keine Breite'} x ${height ?? 'keine Hoehe'})`,
          );
        }
      }
    }
  }

  assert.deepEqual(offenders, [],
    'Ein Label zu verlieren darf ein Ziel nie verkleinern: wer ein Label '
    + 'ausblendet, gibt seinem Traeger im selben At-Block --target-base.');
});

/**
 * DIE ANDERE HAELFTE DER LABEL-VERLUST-REGEL: WER SEIN LABEL VERLIEREN KANN,
 * TRAEGT SEINEN NAMEN AM KNOPF (#1068).
 *
 * Der Guard darueber prueft, was ein Element beim Label-Verlust an GROESSE
 * behaelt. Was es an NAMEN behaelt, stand nirgends - und genau das ging
 * verloren: die Personenauswahl im Aufgaben-Verlauf bestand nur aus
 * `<span class="group-toggle__label">Name</span>`, und unter 640px nimmt die
 * Regel dieses Kind weg. Auf dem Telefon stand dort eine Reihe leerer Flaechen.
 *
 * `display: none` nimmt den Text auch aus dem Accessibility-Tree. Der Knopf war
 * also nicht nur fuers Auge namenlos, sondern ebenso fuer eine Vorlesehilfe -
 * der Verlust sah nach einem reinen Anzeigefehler aus und war keiner.
 *
 * Deshalb die Zusage: der Name gehoert an den TRAEGER, nicht in ein Kind, das
 * eine Media-Query entfernen darf. Geprueft wird `.group-toggle__btn`, weil
 * genau dessen Label die beiden Regeln in tasks.css ausblenden. Der Guard bleibt
 * bewusst bei dieser einen Familie statt jedes `__label` im Haus zu verfolgen:
 * dafuer muesste er CSS und Markup verbinden und raet, sobald eine Klasse
 * dynamisch zusammengesetzt wird. Eine enge Zusage, die haelt, ist mehr wert als
 * eine weite, die auf Vermutungen steht.
 */
test('ein Umschalt-Knopf traegt seinen Namen selbst, nicht in einem Kind', () => {
  const dateien = appSources({ html: true }).map((f) => new URL(`../public/${f}`, import.meta.url));

  const namenlos = [];
  for (const datei of dateien) {
    const quelle = readFileSync(datei, 'utf8');
    for (const treffer of quelle.matchAll(/<button\b[^>]*group-toggle__btn[^>]*>/g)) {
      const tag = treffer[0];
      if (/aria-label(?:ledby)?[=\s]/.test(tag)) continue;
      const zeile = quelle.slice(0, treffer.index).split('\n').length;
      namenlos.push(`${datei.pathname.split('/public/')[1]}:${zeile}`);
    }
  }

  assert.deepEqual(namenlos, [],
    `Umschalt-Knopf ohne eigenen Namen - unter 640px faellt sein Label und mit ihm die Beschriftung: ${namenlos.join(', ')}`);
});

/**
 * REGEL (Redesign Runde 6, Phase 3c): Die Groesse des Icon-Knopfs gehoert der
 * SHELL, und sie schaltet nach der ZEIGERFAEHIGKEIT.
 *
 * Warum ein eigener Guard und warum auf dieser Ebene. Die Zielgroessen-Regel
 * selbst haengt an Nachbarschaft und Trefferflaeche und ist damit nur im
 * Dokument pruefbar (Sonde 4, test-document-guards.js). Dieser Fall ist etwas
 * anderes: `.btn--icon` mass 40px in Kalender und Kontakten und 44px in Aufgaben
 * und Dokumenten - ZWEI ANTWORTEN AUF EINE FRAGE, und beide hielten die
 * Zielgroessen-Regel. Ein Dokument-Guard sieht ihn deshalb prinzipiell nicht;
 * im Stylesheet steht er offen da.
 *
 * Die Ursache war ein Kriterium, das keines war: die Shell-Regel schaltete ueber
 * `@media (min-width: 1024px)`, also nach der BREITE, waehrend tokens.css als
 * Kanon fuehrt „das Kriterium ist die Zeigerfaehigkeit, nicht die Breite". Ein
 * Tablet ab 1024px bekam damit 40px. Zwei Module hatten den Shell-Fehler je fuer
 * sich lokal repariert - und genau das ist die Signatur einer Shell-Frage, die
 * ein Modul neu beantwortet.
 */
test('die Groesse des Icon-Knopfs gehoert der Shell', () => {
  const SIZE = /^(?:width|height|min-width|min-height)$/;
  const shell = [...eachRule(read('../public/styles/layout.css'))]
    .filter((rule) => rule.selector.split(',').some((s) => s.trim() === '.btn--icon'));

  const base = shell.find((rule) => rule.at.length === 0);
  assert.ok(base, '.btn--icon braucht eine Basisregel in layout.css.');
  assert.match(base.body, /min-height:\s*var\(--target-base\)/,
    '.btn--icon nimmt --target-base - es schaltet ueber (hover: none) von 44px auf 48px '
    + 'und ist damit das einzige Mass, das dem tokens.css-Kanon folgt.');
  assert.match(base.body, /min-width:\s*var\(--target-base\)/);

  // Keine zweite Antwort in einem At-Block: ein Breakpoint, der die Groesse
  // umschaltet, ist genau das Kriterium, das hier verworfen wurde.
  const inAt = shell.filter((rule) => rule.at.length > 0
    && rule.body.split(';').some((d) => SIZE.test(d.split(':')[0]?.trim() ?? '')));
  assert.deepEqual(inAt.map((r) => r.at.join(' | ')), [],
    'Die Groesse von .btn--icon steht in genau einer Regel. Ein @media-Block, der '
    + 'sie umschaltet, macht die Viewport-Breite wieder zum Kriterium.');

  // Und kein Modul beantwortet sie neu.
  const offenders = [];
  for (const name of readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((file) => file.endsWith('.css') && file !== 'layout.css')) {
    for (const rule of eachRule(read(`../public/styles/${name}`))) {
      for (const raw of rule.selector.split(',').map((s) => s.trim())) {
        // Nur zusammengesetzte Selektoren: `.btn--icon-sm` ist eine eigene
        // Variante mit eigenem Namen, kein Override.
        if (!/(?:^|[\s>+~.])\.btn--icon(?![\w-])/.test(raw)) continue;
        if (raw === '.btn--icon') continue;
        const sized = rule.body.split(';')
          .map((d) => d.split(':')[0]?.trim())
          .filter((prop) => SIZE.test(prop ?? ''));
        if (!sized.length) continue;
        offenders.push(`${name}: ${raw} setzt ${sized.join(', ')}`);
      }
    }
  }
  assert.deepEqual(offenders.sort(), [],
    'Ein Modul, das die Groesse von .btn--icon neu setzt, gibt eine zweite Antwort '
    + 'auf eine Shell-Frage. Genau so entstanden die 40px in Kalender/Kontakten '
    + 'neben den 44px in Aufgaben/Dokumenten. Farbe und Abstand darf ein Modul '
    + 'setzen, die Zielgroesse nicht.');
});

/**
 * REGEL (2026-10-22): Auch der Textknopf schaltet seine Hoehe nach der
 * ZEIGERFAEHIGKEIT, nicht nach der Breite.
 *
 * `.btn` stand ab `@media (min-width: 1024px)` auf `--target-md` - derselbe
 * Fehler, den der Guard darueber fuer `.btn--icon` schon festhaelt. Ein Tablet
 * im Querformat (1180px, `hover: none`) bekam damit 40px statt `--target-lg`,
 * jeder Knopf im Kopf und der angedockte Primaerknopf ("+ Nomen") mit ihm
 * (gemessen in test:page-fab-docked-browser). Die 40px am Zeiger bleiben: die
 * Regel bekommt die Zeigerfaehigkeit als zweite Bedingung, die Breite allein
 * schaltet nichts mehr.
 */
test('die Hoehe des Textknopfs schaltet nach der Zeigerfaehigkeit', () => {
  const rules = [...eachRule(read('../public/styles/layout.css'))]
    .filter((rule) => rule.selector.split(',').some((s) => s.trim() === '.btn'))
    .filter((rule) => /(?:^|;)\s*min-height\s*:/.test(rule.body));

  const base = rules.find((rule) => rule.at.length === 0);
  assert.ok(base, '.btn braucht eine Basisregel mit min-height in layout.css.');
  assert.match(base.body, /min-height:\s*var\(--target-lg\)/,
    'Die Basis ist die Fingergroesse: was nicht weiss, dass ein Zeiger da ist, bekommt 48px.');

  const bare = rules
    .filter((rule) => rule.at.length > 0)
    .filter((rule) => !rule.at.some((at) => /\(\s*hover\s*:\s*hover\s*\)|\(\s*pointer\s*:\s*fine\s*\)/.test(at)))
    .map((rule) => rule.at.join(' | '));
  assert.deepEqual(bare, [],
    'Ein Block, der die Hoehe von .btn nur nach der Breite umschaltet, gibt einem '
    + 'Touch-Tablet ab 1024px die Zeigergroesse (40px statt 48px).');
  assert.ok(rules.some((rule) => rule.at.length > 0 && /min-height:\s*var\(--target-md\)/.test(rule.body)),
    'Am Zeiger bleibt .btn bei --target-md - der Guard misst nur, solange es die Stufe gibt.');
});

/**
 * REGEL (Redesign Runde 6, Phase 0): Der Modulkopf ist genau EINE
 * `.page-toolbar`, verdrahtet von der Shell. Kein Modul setzt eine eigene
 * Flex-Richtung, keine zweite Titelgroesse und kein `--page-toolbar-lead`. Eine
 * Tab-Leiste im Kopf ist eine eigene, horizontal scrollende Zeile.
 *
 * WARUM ER ANDERS SUCHT ALS DIE ALTE FASSUNG DIESER IDEE: eine Suche nach
 * Regeln, deren Selektor `.page-toolbar` ENTHAELT, findet die Verstoesse nicht.
 * Die Module schreiben ihre Kopf-Klasse allein - `.housekeeping-toolbar`,
 * `.rewards-toolbar`, `.cal-toolbar` -, und `page-toolbar` steht nur im
 * Markup daneben. Der Guard leitet die Menge deshalb aus dem MARKUP ab: jede
 * Klasse, die in einem class-Attribut neben `page-toolbar` steht, ist eine
 * Kopf-Klasse. Das ist Guard-Ebene 2 (Struktur, aus deklarativer Quelle) plus
 * Ebene 3 (Signatur im CSS) - und es findet auch das achtzehnte Modul.
 *
 * Gemessener Anlass: `.housekeeping-toolbar` und `.rewards-toolbar` kippten
 * unter 768px auf `flex-direction: column`, waehrend die Shell-Regel der
 * Large-Title-Zone `flex-wrap: wrap` und `flex-basis: 100%` setzt. In
 * Spaltenrichtung ist `flex-basis` die HOEHE und `wrap` erzeugt eine zweite
 * SPALTE: der Kopf der Haushaltshilfe ragte bei 375px 79px ueber die rechte
 * Viewport-Kante (uk 129px, vi 117px), verdeckt vom `overflow-x: hidden` des
 * Scrollports. Die Gegenprobe am gerenderten Dokument ist Sonde 1 in
 * `npm run test:document-guards`.
 */
/**
 * REGEL (Redesign Runde 6, Phase 1): Eine Zeile mit eigenen Aktionen verspricht
 * keine Navigation. Ein Chevron entfaellt, WO die Zeile Aktionen traegt - eine
 * Zeile ohne Aktionen darf ihn behalten, dort ist Oeffnen das Einzige, was sie
 * tut.
 *
 * Gemessener Anlass: in den Kontaktzeilen stand der Chevron als letztes Kind des
 * Oeffnen-Knopfes, waehrend `.row-actions` als GESCHWISTER folgen - er landete
 * damit optisch in der Zeilenmitte und versprach Navigation, wo die Knoepfe
 * daneben etwas anderes liefern. Der Auftrag nannte diesen einen Fall; die
 * Suche nach Geschwistern fand einen zweiten, in derselben Bauart: die
 * Budget-Konten (Chevron im Oeffnen-Knopf, Bearbeiten-Knopf daneben).
 *
 * WAS DIE SIGNATUR TRENNT: eine Zeilen-Affordanz traegt eine eigene
 * `*__chevron`-Klasse, weil sie gestylt werden muss. Ein Zeitraum-Stepper
 * (Kalender, Budget, Wochenplan) rendert den Chevron dagegen als blossen Inhalt
 * eines `.btn--icon` - dort IST der Chevron der Knopf, und die Regel meint ihn
 * nicht.
 *
 * DIE DRITTE ROLLE (2026-08-13): ein AUFKLAPP-Zeiger. Er sitzt im Knopf, der
 * `aria-expanded` traegt, dreht sich mit dem Zustand und verspricht kein
 * Anderswo, sondern Mehr-davon-hier. Der Ordner-Auslöser in den Dokumenten ist
 * der erste Fall; er hat diese Zusicherung gerissen, weil sie ihn nicht kannte.
 * Er traegt eine eigene Klasse aus demselben Grund wie die Zeilen-Affordanz
 * (er muss gestylt werden), also trennt die Klasse hier nicht - `aria-expanded`
 * am besitzenden Knopf tut es. Ein Chevron ohne diesen Zustand bleibt ein
 * Navigationsversprechen und faellt weiter unter die Regel.
 */
test('eine Zeile mit eigenen Aktionen verspricht keine Navigation', () => {
  const offenders = [];
  for (const file of walkJsFiles('../public/pages/')) {
    const src = read(file);
    // Template-Literale einzeln betrachten: ein Zeilen-Markup steht in genau
    // einem, und „danach noch ein <button" ist damit eine Aussage ueber DIESE
    // Zeile statt ueber die Datei.
    for (const literal of src.match(/`[^`]*`/g) || []) {
      const chevron = literal.search(/class="[^"]*__chevron/);
      if (chevron === -1) continue;
      if (!/<button/.test(literal.slice(chevron))) continue;
      // Der Knopf, IN dem der Chevron steht: das letzte <button vor ihm. Traegt
      // er aria-expanded, ist der Chevron ein Aufklapp-Zeiger, kein Wegweiser.
      const owner = literal.slice(0, chevron).lastIndexOf('<button');
      if (owner !== -1) {
        const ownerTag = literal.slice(owner, chevron);
        if (/aria-expanded/.test(ownerTag) && !/<\/button>/.test(ownerTag)) continue;
      }
      const name = literal.slice(chevron).match(/class="([^"]*__chevron[^"]*)"/)?.[1] ?? '?';
      offenders.push(`${file.replace(/^\.\.\//, '')}: ${name} steht in einer Zeile, die danach noch einen Knopf traegt`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('der Modulkopf gehoert der Shell - kein Modul setzt seine Richtung oder seinen Lead', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);
  const cssFiles = readdirSync(styleDir).filter((name) => name.endsWith('.css'));

  // 1. Kopf-Klassen aus dem Markup ableiten, nicht aus einer Liste im Test.
  const headClasses = new Set(['page-toolbar']);
  for (const file of walkFrontendFiles('../public/')) {
    for (const m of read(file).matchAll(/class="([^"]*\bpage-toolbar\b[^"]*)"/g)) {
      for (const cls of m[1].split(/\s+/)) {
        if (cls && !cls.startsWith('${') && !cls.startsWith('page-toolbar__')) headClasses.add(cls);
      }
    }
  }
  assert.ok(
    headClasses.size >= 4,
    `Aus dem Markup kamen nur ${headClasses.size} Kopf-Klassen - der Guard misst dann nichts. `
    + 'Hat sich die Schreibweise des class-Attributs geaendert?',
  );

  const selectorMatchesHead = (selector) =>
    [...headClasses].some((cls) => new RegExp(`\\.${escapeForRegExp(cls)}(?![\\w-])`).test(selector));

  const offenders = [];
  for (const name of cssFiles) {
    for (const { selector, body } of eachRule(read(`../public/styles/${name}`))) {
      if (selector.startsWith('@')) continue;

      // (a) Die Richtung des Kopfes gehoert der Shell.
      if (selectorMatchesHead(selector) && /flex-direction:/.test(body)) {
        offenders.push(`${name}: ${selector} setzt flex-direction auf einer Kopf-Klasse`);
      }
      // (b) Die Lead-Hoehe misst `wireCollapsingHeader` (utils/collapsing-header.ts). Ein
      //     geschriebener Wert waere eine zweite Wahrheit ueber dieselbe Zahl.
      //     `the collapsing header is wired once, by the shell` prueft dasselbe
      //     im JS; das CSS war dort nicht abgedeckt.
      if (name !== 'layout.css' && /--page-toolbar-lead:/.test(body)) {
        offenders.push(`${name}: ${selector} setzt --page-toolbar-lead - das misst die Shell`);
      }
      // Die dritte Haelfte der Regel - keine zweite Titelgroesse - haelt bereits
      // `one page-head title scale, owned by the shell`. Sie hier zu wiederholen
      // waere eine zweite Wahrheit ueber dieselbe Zusage.
    }
  }
  assert.deepEqual(offenders, []);
});

/**
 * REGEL (Redesign Runde 6, Phase 2): Ob ein Seitentitel ueber einer Leiste
 * steht, entscheidet der `module:`-Wert der Zielroute.
 *
 *   Wechselt die Leiste ihn, ist SIE die Kopf-Navigation und traegt keinen
 *   Titel ueber sich - der Tab-Name IST der Modulname (Kueche: vier
 *   eigenstaendige Module unter einer Leiste).
 *   Wechselt sie ihn nicht, oder wechselt sie gar keine Route, gehoert sie
 *   unter den Large Title in den kanonischen `page-toolbar`-Kopf (Gesundheit,
 *   Budget, Belohnungen, Haushaltshilfe).
 *   Sektionen mit eigener Shell (Einstellungen) fuehren ihren Titel in ihrem
 *   eigenen Kopf - seit 2026-09-26 (Kopfregel mobil) ist das der geteilte
 *   kanonische Kopf, den die Shell selbst baut.
 *
 * DER DRITTE FALL IST EINE REGEL, KEINE AUSNAHME. Die Einstellungen tragen
 * `module: 'settings'` auf allen Blaettern und fielen nach Fall 2 unter „Titel
 * ueber der Leiste" - sie haben aber eine eigene Shell mit eigenem Kopf. Waere
 * das hier eine Ausnahme, stuende sie beim achtzehnten Modul wieder offen.
 * Erkennbar ist der Fall an seiner deklarativen Quelle: eine Sektion mit
 * eigener Shell speist ihre Routen aus einer BLATT-REGISTRY (`*_LEAVES`), die
 * neben dem Pfad auch Label und Loader fuehrt - genau die Angaben, aus denen
 * die Shell ihre eigene Navigation und ihren eigenen Kopf baut. Eine blosse
 * Pfadliste (`HEALTH_ROUTES`) tut das nicht. Der Fall wird deshalb nicht
 * uebersprungen, sondern anders geprueft: die Sektion MUSS einen eigenen
 * sichtbaren Titel fuehren, und zwar in EINEM Kopf. Traegt sie einen
 * `page-toolbar__title`, dann im kanonischen Kopf und ohne einen zweiten
 * Seitenkopf (`page__header`) daneben - das waren die zwei Koepfe fuer einen
 * Titel, gegen die diese Pruefung stand. Bis 2026-09-26 hiess sie „kein
 * `page-toolbar__title`"; sie pruefte damit die Schreibweise statt der Regel
 * und sperrte die Einstellungen aus dem Large Title aller Module aus.
 *
 * WARUM DIE ROUTE UND NICHT DER HELFERNAME: `renderSubTabs` gegen
 * `wireTablist` ist eine Implementierungswahl, keine Regel. Sie faellt bei der
 * Gesundheit auseinander, deren Tabs echte Routen sind und trotzdem alle
 * `module: 'health'` tragen. Ein Guard auf den Helfernamen waere nach Phase 2
 * entweder verletzt oder falsch. `ROUTES` (shell/router/routes.ts) ist deklarativ und damit
 * die einzige Groesse, die mechanisch pruefbar UND semantisch gemeint ist.
 * Guard-Ebene 2 (Struktur, aus deklarativer Quelle).
 *
 * KEIN DATEINAME UND KEIN HELFERNAME IM TEST: Modulliste, Seitendateien und
 * Sektions-Erkennung kommen alle aus router.ts; die Quellen eines Moduls sind
 * seine Seitendatei plus deren eigene Importe.
 *
 * Gemessener Anlass: die Gesundheit war das einzige Modul mit Sichtwechsel ohne
 * Seitentitel - ihr h1 stand `.sr-only` und der Modulname lief als dekorative
 * Beschriftung in der Leiste mit. Der Titelwiederholungs-Guard in
 * test-typography.js prueft die zweite Haelfte derselben Frage: dass unter der
 * Leiste kein Panel ihren Namen wiederholt.
 */
test('ob ein Seitentitel ueber einer Leiste steht, entscheidet der module:-Wert der Zielroute', () => {
  const router = routerSource();

  // 1. Routentabelle aus der deklarativen Liste.
  const routes = [];
  for (const m of router.matchAll(/path:\s*'([^']+)'\s*,\s*page:\s*'([^']+)'\s*,\s*requiresAuth:\s*\w+\s*,\s*module:\s*(null|'[^']*')/g)) {
    routes.push({ path: m[1], page: m[2], module: m[3] === 'null' ? null : m[3].slice(1, -1) });
  }

  // 1b. UND die programmatisch erzeugten Unterrouten. Genau hier war die erste
  //     Fassung dieses Guards blind: `HEALTH_PAGE_ROUTES` und `SETTINGS_ROUTES`
  //     schreiben ihren Pfad als Shorthand (`{ path, page: …, module: … }`),
  //     also stand `module: 'health'` in KEINEM Eintrag mit ausgeschriebenem
  //     Pfad - die Gesundheit fehlte in der Tabelle und wurde nie geprueft. Der
  //     Guard war gruen mit wieder eingebautem Verstoss. Die Pfade stehen in der
  //     importierten Konstante; von dort kommen sie jetzt.
  const importedFrom = new Map();
  for (const m of router.matchAll(/import\s*\{([^}]+)\}\s*from\s*'([^']+)'/g)) {
    for (const symbol of m[1].split(',')) {
      const name = symbol.split(/\s+as\s+/).pop().trim();
      if (name) importedFrom.set(name, m[2]);
    }
  }
  for (const m of router.matchAll(/(\w+)\.map\(([\s\S]{0,300}?)module:\s*'([^']+)'/g)) {
    const [, symbol, block, mod] = m;
    const page = block.match(/page:\s*'([^']+)'/)?.[1];
    const file = importedFrom.get(symbol);
    if (!page || !file) continue;
    // A folder page (`/pages/x/index.ts`) is read as a whole, under its former name.
    const folder = /^\/pages\/([\w-]+)\/index\.ts$/.exec(file);
    const source = read(folder ? `../public/pages/${folder[1]}.js` : `../public${file}`);
    const declaration = source.slice(source.indexOf(`export const ${symbol}`));
    const body = declaration.slice(0, declaration.indexOf('\n]'));
    const paths = [...body.matchAll(/path:\s*'([^']+)'/g)].map((p) => p[1]);
    const literals = paths.length ? paths : [...body.matchAll(/'(\/[^']*)'/g)].map((p) => p[1]);
    for (const path of literals) routes.push({ path, page, module: mod });
  }

  assert.ok(
    routes.length >= 15,
    `Aus shell/router/routes.ts kamen nur ${routes.length} Routen - der Guard misst dann nichts. `
    + 'Hat sich die Schreibweise der ROUTES-Eintraege geaendert?',
  );
  for (const mod of ['health', 'settings', 'shopping']) {
    assert.ok(
      routes.some((r) => r.module === mod),
      `Modul "${mod}" fehlt in der abgeleiteten Routentabelle - der Guard ist genau dort blind, `
      + 'wo die Routen programmatisch entstehen.',
    );
  }

  // 2. Sektionen mit eigener Shell: aus shell/router/routes.ts abgeleitet (siehe oben).
  const sectionModules = new Set(
    [...router.matchAll(/\w*LEAVES\.map\([\s\S]{0,300}?module:\s*'([^']+)'/g)].map((m) => m[1]),
  );

  const moduleOf = (path) => {
    const exact = routes.find((r) => r.path === path);
    if (exact) return exact.module;
    let best = null;
    for (const r of routes) {
      if (r.path.length <= 1) continue;
      if (path === r.path || path.startsWith(`${r.path}/`)) {
        if (!best || r.path.length > best.path.length) best = r;
      }
    }
    return best?.module ?? null;
  };

  // 3. Quellen je Modul: die Seitendatei aus der Route plus ihre eigenen
  //    Importe aus /utils/ und /settings/. Dort liegen die geteilten
  //    Leisten-Bauteile (Sub-Tabs, Tablist, Sektions-Shell); /components/
  //    bleibt aussen vor, weil dort keine Modul-Navigation entsteht.
  const pageOf = new Map();
  for (const r of routes) if (r.module && !pageOf.has(r.module)) pageOf.set(r.module, r.page);

  const sourcesOf = (pagePath) => {
    // A folder page (`/pages/x/index.ts`) is read as a whole, not just its entry file.
    const folder = /^\/pages\/([\w-]+)\/index\.ts$/.exec(pagePath);
    const pageSrc = folder ? pageSource(folder[1]) : read(`../public${pagePath}`);
    const out = [pageSrc];
    for (const m of pageSrc.matchAll(/from\s+'(\/(?:utils|settings)\/[\w./-]+\.(?:js|ts))'/g)) {
      // The settings shell is a folder (R1, 1b): its entry is read with all its parts.
      out.push(m[1] === '/settings/shell/index.ts' ? settingsShellSource() : read(`../public${m[1]}`));
    }
    return out;
  };

  const TABLIST = /role="tablist"|setAttribute\(\s*'role'\s*,\s*'tablist'\s*\)|\bwireTablist\(|\brenderSubTabs\(/;

  // KOMMENTARE SIND KEIN MARKUP. `TABLIST` sucht nach einer gebauten Leiste,
  // trifft aber genauso den blossen Erwaehnungstext in einem Kommentar - und
  // `utils/popover-menu.ts` erwaehnt in seiner Begruendung woertlich
  // `role="tablist"` (der Personen-Umschalter der Gesundheit, der bis
  // 2026-08-31 einer war). Jede Seite, die dieses geteilte Ueberlaufmenue
  // importiert, galt dadurch als Seite MIT Leiste und wurde gegen eine Regel
  // geprueft, die fuer sie gar nicht gilt: die Entsorgung hat keine Tab-Leiste
  // und fiel trotzdem durch, sobald sie das Menue benutzte. Der Guard misst
  // jetzt den Code, nicht die Prosa darueber.
  const stripComments = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

  const classAttrs = (src, needle) =>
    [...src.matchAll(/(?:class="|className\s*=\s*')([^"']*)/g)]
      .map((m) => m[1])
      .filter((value) => new RegExp(`\\b${needle}\\b`).test(value));

  const offenders = [];
  for (const [mod, page] of pageOf) {
    const sources = sourcesOf(page);
    if (!sources.length) continue;

    // Die Regel spricht ueber Module MIT Leiste. Eine Sektion mit eigener Shell
    // hat immer eine (ihre Blatt-Navigation), auch ohne role="tablist".
    const isSection = sectionModules.has(mod);
    if (!isSection && !sources.some((src) => TABLIST.test(stripComments(src)))) continue;

    // Ein sichtbarer Seitentitel ist ein `page-toolbar__title` OHNE `sr-only`
    // in einem KANONISCHEN Kopf. Die Gruppen-Variante zaehlt nicht: ihr Titel
    // ist kein Seitentitel, sondern der Name der gerade offenen Liste
    // (Einkauf), und ueber ihr steht bereits die Leiste des Moduls.
    const hasCanonicalHead = sources.some((src) =>
      classAttrs(src, 'page-toolbar').some((value) => !/\bpage-toolbar--in-group\b/.test(value)));
    const hasTitle = sources.some((src) =>
      classAttrs(src, 'page-toolbar__title').some((value) => !/\bsr-only\b/.test(value)));
    const visibleTitle = hasCanonicalHead && hasTitle;

    if (isSection) {
      // Ohne Kommentare: ein Satz ueber das <h1> ist kein Titel.
      const ownTitle = sources.map(stripComments).some((src) =>
        /<h1\b(?![^>]*\bsr-only\b)/.test(src) || /createElement\(\s*'h1'\s*\)/.test(src));
      if (!ownTitle) {
        offenders.push(`${mod}: Sektion mit eigener Shell, fuehrt aber keinen eigenen sichtbaren Titel`);
      }
      const secondHead = sources.some((src) => /\bpage__header\b/.test(stripComments(src)));
      if (hasTitle && (!hasCanonicalHead || secondHead)) {
        offenders.push(`${mod}: Sektion mit eigener Shell traegt zusaetzlich einen page-toolbar__title - zwei Koepfe fuer einen Titel`);
      }
      continue;
    }

    const targeted = new Set(
      [...new Set(sources.flatMap((src) => [...src.matchAll(/\broute:\s*'([^']+)'/g)].map((m) => m[1])))]
        .map(moduleOf)
        .filter(Boolean),
    );

    if (targeted.size > 1 && visibleTitle) {
      offenders.push(
        `${mod}: die Leiste wechselt den module:-Wert (${[...targeted].sort().join(', ')}) und ist damit `
        + 'selbst die Kopf-Navigation - ueber ihr steht kein Seitentitel',
      );
    }
    if (targeted.size <= 1 && !visibleTitle) {
      offenders.push(
        `${mod}: die Leiste wechselt keinen module:-Wert - der Modulname gehoert als sichtbarer `
        + '.page-toolbar__title in den kanonischen Kopf darueber',
      );
    }
  }
  assert.deepEqual(offenders, []);
});

// --------------------------------------------------------------------------
// KOLLABIERENDE LARGE-TITLE-LEISTE (Redesign Runde 4, C-1)
//
// Der Modulkopf traegt in der kompakten Groessenklasse zwei Titel-Schnitte:
// den Large Title am Scroll-Anfang und den Inline-Titel, sobald die Leiste
// angedockt ist. Welcher gilt, entscheidet die SHELL - eine zweite font-size
// aus einem Modul-CSS haette genau die Uneindeutigkeit zurueckgeholt, die die
// Canonical-Page-Head-Rolle einmal aufgeloest hat (18/22/28px gestreut).
//
// Wie beim Buttonform-Guard prueft dieser Test deshalb nicht den Wert, sondern
// dass ausser der Shell NIEMAND ihn setzt - eine Regel, keine Dateiliste.
// --------------------------------------------------------------------------
test('one page-head title scale, owned by the shell', () => {
  const SHELL = new Set(['layout.css', 'typography.css']);
  const files = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((name) => name.endsWith('.css'));

  const typography = read('../public/styles/typography.css');
  assert.match(
    typography,
    /\.page-toolbar:not\(\.page-toolbar--in-group\)\s*>\s*\.page-toolbar__title\s*\{[^}]*font-size:\s*var\(--type-page-title-mobile\)/,
    'Die Large-Title-Zone traegt --type-page-title-mobile - die Rolle steht in typography.css.',
  );
  assert.match(
    typography,
    /\.page-toolbar--capped\.is-collapsed\s*>\s*\.page-toolbar__title\s*\{[^}]*font-size:\s*var\(--type-toolbar-title\)/,
    'Der eingeklappte Kopf faellt auf den Inline-Schnitt zurueck.',
  );
  // Der UMBRUCH gehoert dagegen in layout.css: die Zone ist eine Layout-
  // Bedingung, ihre Stufe eine Typo-Rolle. Beides an einem Ort haette eine
  // der beiden Dateien zur Ausnahme gemacht.
  // Die Zeile ist die volle Breite MINUS dem, was das Absender-Siegel davor
  // belegt (--seal-head-lead, ohne Siegel 0px) - sonst schoebe der Titel sich
  // unter sein eigenes Siegel und die Lead-Zone waeche um eine Zeile.
  assert.match(
    read('../public/styles/layout.css'),
    /\.page-toolbar:not\(\.page-toolbar--in-group\)\s*>\s*\.page-toolbar__title\s*\{[^}]*flex-basis:\s*calc\(100% - var\(--seal-head-lead\)\)/,
    'Die eigene Zeile des Large Title steht in layout.css.',
  );

  const offenders = [];
  for (const name of files) {
    if (SHELL.has(name)) continue;
    for (const { selector, body } of eachRule(read(`../public/styles/${name}`))) {
      if (!selector.includes('.page-toolbar__title')) continue;
      if (!/font-size:/.test(body)) continue;
      offenders.push(`${name}: ${selector} setzt eine eigene Titelgroesse`);
    }
  }
  assert.deepEqual(offenders, []);
});

// --------------------------------------------------------------------------
// Das Andocken ist Shell-Mechanik, kein Modul-Opt-in: `--page-toolbar-lead`
// wird von genau einem Helfer gemessen und von genau einer Regel gelesen.
// Setzte ein Modul den Wert selbst, klebte sein Kopf an einer anderen Stelle
// als der aller anderen - und der Kopf ist die eine Komponente, die alle
// siebzehn teilen.
// --------------------------------------------------------------------------
test('the collapsing header is wired once, by the shell', () => {
  const pageFiles = pageSourceFiles();
  const offenders = [];
  for (const name of pageFiles) {
    const js = read(`../public/pages/${name}`);
    if (/wireCollapsingHeader|--page-toolbar-lead/.test(js)) {
      offenders.push(`${name}: verdrahtet den Modulkopf selbst`);
    }
  }
  assert.deepEqual(offenders, [], 'Nur der Router verdrahtet die Modulkoepfe.');

  assert.match(
    routerSource(),
    /wireCollapsingHeader/,
    'Der Router verdrahtet die Koepfe der frisch gerenderten Seite.',
  );

  const styles = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((name) => name.endsWith('.css') && name !== 'layout.css');
  for (const name of styles) {
    assert.doesNotMatch(
      read(`../public/styles/${name}`),
      /--page-toolbar-lead/,
      `${name} liest den Andock-Versatz - der gehoert in layout.css.`,
    );
  }
});

// --------------------------------------------------------------------------
// GUARD-ABDECKUNG (2026-08-08): fuenf Regeln, die bis hierher NUR an ihrer
// Einzelfundstelle abgesichert waren oder gar nicht. Jede von ihnen stand als
// gemessener Positivbefund im Implementierungs-Audit - und ein Positivbefund
// ohne Guard ist eine Momentaufnahme, keine Zusage.
// --------------------------------------------------------------------------

/**
 * DIE FALLBACK-REGEL HAT AUF DIESER EBENE KEINEN GUARD, SONDERN EINEN PUNKT -
 * und der ist der Guard direkt darunter. Zwei Fassungen gebaut, beide gemessen,
 * beide verworfen:
 *
 * (a) „Der Blur steht in einem `@supports`-Block." Klingt nach dem Wortlaut der
 *     Regel und ist die falsche Frage. Fuenf Flaechen setzen ihn ausserhalb
 *     (`.onboarding-overlay`, `.document-viewer__pdf-indicator`,
 *     `.more-backdrop`, `.search-overlay`, `.modal-overlay`) und KEINE davon
 *     ist ein Verstoss: der
 *     Zugaenglichkeits-Fallback dieser App haengt nicht am Block, sondern am
 *     TOKEN. `--blur-2xs..lg` kippen unter `prefers-reduced-transparency` und
 *     `prefers-contrast: more` selbst auf `blur(0px)` - beide Bloecke stehen in
 *     tokens.css unter „Accessibility: prefers-…". Der Kommentar an
 *     `.modal-overlay` in layout.css sagt das seit Runde 1 ausdruecklich.
 *     (KEINE ZEILENNUMMERN mehr: die hier standen, waren still veraltet, und
 *     eine Angabe, die niemand nachprueft, ist schlechter als eine Suche.)
 * (b) „Nicht-Blur-Stile stehen ausserhalb des Blocks." Neun Treffer, davon
 *     sieben genau das Muster, das die Regel MEINT - opaker Grund draussen,
 *     getoenter Glas-Grund drinnen - und zwei legitime Sonderformen
 *     (`.page-fab::before` ist ein Specular, das es ohne Glas gar nicht gibt;
 *     `.fab-backdrop--visible` ist ein Modifier, dessen Basisregel den Grund
 *     traegt).
 *
 * WAS BLEIBT, IST DER TOKEN - und den prueft der naechste Guard. Er ist damit
 * nicht die Kosmetik-Haelfte der Regel, sondern ihre Zugaenglichkeits-Haelfte:
 * ein roher `blur(8px)` staende unter reduzierter Transparenz weiter da.
 * Ob eine Glasflaeche OHNE Blur noch traegt, sieht erst das Dokument in genau
 * diesem Medienzustand - und dass der nie im laufenden Dokument gemessen wurde,
 * fuehrt der Handoff selbst als bekannte Prueflücke (§8, „Kandidat fuer die
 * zweite Ausbaustufe der Dokument-Suite").
 */

/**
 * Die Blur-Skala ist kanonisch (2/6/10/20/32px als `--blur-2xs..lg`) - und sie
 * ist zugleich der Schalter, mit dem `prefers-reduced-transparency` und
 * `prefers-contrast: more` alles Glas der App abraeumen. Ein Blur, der nicht
 * aus ihr kommt, ist deshalb nicht nur eine siebte Stufe neben sechsen (die
 * Bauart des zweiten Buttonradius), sondern eine Flaeche, die sich der
 * Zugaenglichkeitsschaltung entzieht.
 */
test('jeder Blur kommt aus der --blur-Skala', () => {
  const offenders = [];
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      for (const declared of rule.body.matchAll(/(?:-webkit-)?backdrop-filter\s*:\s*([^;]+)/g)) {
        for (const blur of declared[1].matchAll(/blur\(\s*([^)]+?)\s*\)/g)) {
          if (blur[1].startsWith('var(--blur-') || blur[1] === '0') continue;
          offenders.push(`${file}: ${rule.selector} -> blur(${blur[1]})`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], `Blur ausserhalb der Skala:\n${offenders.join('\n')}`);
});

/**
 * DIE ZWEIZWEIG-REGEL - sie steht seit Runde 1 im Kopf von glass.css (Zeile
 * 11-14) und war bis 2026-08-09 eine Disziplin statt einer Zusicherung:
 *
 *   „Blur-Filter sind INNERHALB von @supports mit webkit-Fallback.
 *    @supports-Check: (backdrop-filter) OR (-webkit-backdrop-filter) -
 *    deckt Safari < 18 (nur webkit-Prefix) und moderne Browser ab."
 *
 * Alle acht eigenen Bloecke in glass.css halten sie. Geprueft wurde sie nie, und
 * beim ersten Lauf fielen prompt ZWEI Flaechen durch, die keiner der bisherigen
 * Guards sehen konnte - `.ydp-popover` (`@supports` ohne den webkit-Zweig, also
 * blurlos in Safari < 18) und `.document-viewer__pdf-indicator` (ganz ohne
 * `@supports` UND ohne den webkit-Zwilling).
 *
 * DAS IST EINE REGEL UND KEINE LISTE, und zwar in beiden Richtungen: jede Regel,
 * die `backdrop-filter` schreibt, schreibt beide Schreibweisen; jede
 * `@supports`-Praeambel, die danach fragt, fragt nach beiden. Yuvomi ist eine
 * PWA fuer den Homescreen - iOS ist ihr Hauptgeraet, und ein Glas, das dort
 * einzweigig ausfaellt, faellt auf der wichtigsten Plattform aus.
 */
test('backdrop-filter steht immer zweizweigig - Standard und -webkit-', () => {
  const files = readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'));
  const offenders = [];
  let seenRules = 0;
  let seenSupports = 0;

  for (const file of files) {
    const css = read(`../public/styles/${file}`);
    for (const rule of eachRule(css)) {
      // `(?<!-webkit-)` trennt die beiden Schreibweisen: ohne den Blick nach
      // links faende `backdrop-filter\s*:` auch das Praefix-Wort mit und
      // erklaerte jede webkit-only-Regel fuer vollstaendig.
      const std = /(?<!-webkit-)backdrop-filter\s*:/.test(rule.body);
      const webkit = /-webkit-backdrop-filter\s*:/.test(rule.body);
      if (!std && !webkit) continue;
      seenRules += 1;
      if (std !== webkit) {
        offenders.push(`${file}: ${rule.selector} schreibt nur `
          + `${std ? 'backdrop-filter' : '-webkit-backdrop-filter'}`);
      }
    }
    // Die Praeambeln kommen NICHT aus eachRule: der Scanner liefert die
    // At-Kette, aber die Fragestellung ist hier der Text der Bedingung selbst.
    // Kommentare sind vorher weg, sonst zaehlte der Kopf von glass.css mit -
    // er zitiert die Regel woertlich.
    for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@supports([^{]*)\{/g)) {
      if (!/backdrop-filter/.test(m[1])) continue;
      seenSupports += 1;
      if (!/-webkit-backdrop-filter/.test(m[1]) || !/(?<!-webkit-)backdrop-filter/.test(m[1])) {
        offenders.push(`${file}: @supports${m[1].trim()} fragt nur nach einer Schreibweise`);
      }
    }
  }

  // Ein Guard, der nichts gelesen hat, darf nicht urteilen.
  assert.ok(seenRules >= 10 && seenSupports >= 5,
    `Nur ${seenRules} Blur-Regeln und ${seenSupports} @supports-Bloecke gefunden - der `
    + 'Guard hat nichts gemessen, statt nichts zu finden.');

  assert.deepEqual(offenders, [],
    'Die Zweizweig-Regel aus dem Kopf von glass.css: jede Regel schreibt beide '
    + 'Schreibweisen, jede @supports-Praeambel fragt nach beiden. Safari < 18 kennt '
    + `nur das Praefix - und iOS ist das Hauptgeraet dieser PWA.\n${offenders.join('\n')}`);
});

/**
 * DER MASKENSTOPP IST KEIN FARBWERT.
 *
 * 18 Zeilen in vier Dateien schrieben `#000` als vollen Stopp einer
 * `mask-image`-Rampe, `tasks.css` dieselbe Maske als `black` - derselbe Wert,
 * nur am Farbdetektor vorbei. Beide sind keine Farbe: eine Maske liest allein
 * den Alpha-Kanal, `#000` heisst dort „voll deckend" und nie „schwarz".
 *
 * Der Ausweg war ausdruecklich NICHT ein Ignore-Eintrag: der haette 18 Zeilen
 * stummgeschaltet und dabei jedes kuenftige ECHTE `#000` in diesen vier Dateien
 * mitverschluckt. `--mask-opaque` loest beides und bringt `tasks.css` in die
 * Reihe - eine Schreibweise, ein Token, ein Guard.
 */
test('ein Maskenstopp kommt aus --mask-opaque, nie als roher Farbwert', () => {
  const files = readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'));
  const offenders = [];
  let seen = 0;

  for (const file of files) {
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      for (const decl of rule.body.matchAll(/(?:-webkit-)?mask-image\s*:\s*([^;]+)/g)) {
        seen += 1;
        // Nur der volle Stopp ist gemeint. Eine Maske, die mit `transparent`
        // arbeitet, sagt dasselbe von der anderen Seite und braucht kein Token.
        for (const raw of decl[1].matchAll(/(?:^|[\s,(])(#000{1,3}(?:[0-9a-f]{2})?|black)(?=[\s,)])/gi)) {
          offenders.push(`${file}: ${rule.selector} -> ${raw[1]}`);
        }
      }
    }
  }

  assert.ok(seen >= 10,
    `Nur ${seen} Masken-Deklarationen gefunden - der Guard hat nichts gemessen.`);

  assert.deepEqual(offenders, [],
    'Ein Maskenstopp ist kein Farbwert - er nimmt `var(--mask-opaque)`. Ein rohes '
    + '`#000` oder `black` an dieser Stelle sieht wie eine Farbentscheidung aus, ist '
    + `aber „voll deckend" und hat mit der Farbwelt nichts zu tun.\n${offenders.join('\n')}`);
});

/**
 * EIN SPECULAR HAENGT AM A11Y-SCHALTER, IMMER.
 *
 * glass.css sagt seit Runde 1 zu, dass Opazitaet und Specular unter
 * prefers-reduced-transparency und prefers-contrast ueber die Tokens auf 0
 * fallen. Dafuer gab es bis R18 ZWEI Schreibweisen: `--lg-specular`, die
 * Staerke eines freien Highlights (entfallen mit der schwebenden Seitenleiste,
 * 2026-10-07), und `--glass-inset-strength`, der Faktor der abgestuften
 * Inset-Tokens. Verboten ist die Schreibweise, die am Schalter vorbeilaeuft:
 * ein rohes rgba in einem `inset`-Segment.
 *
 * Session 27 hat 17 Leser von `--glass-inset-*` in die Reihe gebracht; drei
 * Stellen standen NICHT darunter, weil sie den Token nie lasen und deshalb in
 * keiner Suche auftauchten - `.page-fab` (layout.css, der opake Fallback der
 * Signature Component) sowie `.nav-bottom__items` und `.nav-sidebar`, die
 * ihren OBEREN Specular korrekt ueber das damalige `--lg-specular` fuehrten und den unteren
 * eine Zeile darunter roh schrieben. Der letzte Fall brauchte einen Token, den
 * es noch nicht gab (`--glass-inset-bottom-lift`): die bestehenden
 * Bottom-Tokens sind schwarze Unterrand-SCHATTEN, gebraucht wurde ein helles
 * Gegenlicht fuer die schwebenden Flaechen.
 *
 * WARUM ueber die Signatur und nicht ueber eine Dateiliste: die drei lagen in
 * zwei Dateien, und `.page-fab` ausgerechnet in layout.css - wer glass.css
 * durchsucht, findet ihn nie. Die Signatur ist das `inset`-Segment selbst.
 *
 * NICHT gemeint sind Schatten ohne `inset` (`0 8px 24px rgba(0,0,0,.14)` steht
 * legitim direkt daneben) und die Token-DEFINITIONEN in tokens.css: dort IST
 * der rohe Wert die Aussage. Der Guard liest deshalb nur `box-shadow`, also die
 * Verwendung, nie eine `--name:`-Deklaration.
 */
test('ein Inset-Specular kommt aus dem Token, nie als rohes rgba', () => {
  const files = readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'));
  const offenders = [];
  let seenShadows = 0;
  let seenInsets = 0;

  for (const file of files) {
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      for (const decl of rule.body.matchAll(/box-shadow\s*:\s*([^;]+)/g)) {
        seenShadows += 1;
        // Die Segmente eines box-shadow trennt das Komma auf oberster Ebene.
        // `color-mix(in srgb, ...)` traegt selbst Kommas, deshalb wird die
        // Klammertiefe mitgezaehlt statt naiv gesplittet.
        const segments = [];
        let depth = 0;
        let current = '';
        for (const ch of decl[1]) {
          if (ch === '(') depth += 1;
          if (ch === ')') depth -= 1;
          if (ch === ',' && depth === 0) { segments.push(current); current = ''; continue; }
          current += ch;
        }
        segments.push(current);

        for (const seg of segments) {
          if (!/\binset\b/.test(seg)) continue;
          seenInsets += 1;
          const rawRgba = seg.match(/rgba?\([^)]*\)/);
          if (rawRgba) offenders.push(`${file}: ${rule.selector} -> ${rawRgba[0]}`);
        }
      }
    }
  }

  assert.ok(seenShadows >= 100 && seenInsets >= 20,
    `Nur ${seenShadows} box-shadow-Deklarationen und ${seenInsets} inset-Segmente gelesen - `
    + 'der Guard hat nichts gemessen, statt nichts zu finden.');

  assert.deepEqual(offenders, [],
    'Ein Inset-Specular nimmt ein `--glass-inset-*`-Token. '
    + 'Ein rohes rgba traegt den a11y-Schalter nicht: unter '
    + 'prefers-reduced-transparency und prefers-contrast muss die Lichtkante '
    + `verschwinden, und ein fester Wert tut das nie.\n${offenders.join('\n')}`);
});

/**
 * GEDRUCKT WIRD HELL - und die Regel steht an der QUELLE, nicht im Druckblock.
 *
 * Papier leuchtet nicht. Eine Farbwelt fuer dunkle Displays wird auf ihm
 * unlesbar, und zwar in zwei Schichten nacheinander:
 *
 *   1. Bis 2026-08-09 faerbte `@media print` nur den `body` (`background:#fff;
 *      color:#000`). Die Textfarbe griff app-weit, der Grund aber nur auf dem
 *      `body` selbst - jede Flaeche darunter behielt ihren Dark-Token. Gemessen
 *      im gerenderten Dokument mit emulierter Druckausgabe: 1.06:1 am Modultitel
 *      (#000 auf --color-bg #0A0A0C) und 1.23:1 auf Karteninhalten (#000 auf
 *      --color-surface #1C1C1E), auf 11 von 16 Modulen.
 *   2. Nach dem Neutralisieren der FLAECHEN kam die zweite Schicht zum Vorschein:
 *      die vividen Dark-Varianten der Akzente und der Semantik standen nun auf
 *      weissem Papier - 78 Paarungen unter AA auf 37 Routenzustaenden, von
 *      #30D158-Gruen bei 2.02:1 bis #FCD34D-Gelb bei 1.44:1.
 *
 * DESHALB DIE BEDINGUNG STATT DER WERTE. Der Druckblock koennte die Light-Werte
 * wiederholen, aber das waeren ueber fuenfzig - Neutrale, Semantik, 17
 * Modul-Tints, sieben Chart-Serien, die Prioritaeten - und der Token von morgen
 * liefe still daneben. `@media screen` um die Theme-Bloecke sagt dasselbe
 * einmal: was das Display umfaerbt, gilt fuers Display.
 *
 * Der Guard prueft die Regel, nicht die Liste: JEDE Regel, die private
 * Theme-Tokens setzt und dabei ein bestimmtes Theme meint - erkennbar an
 * `prefers-color-scheme` in ihrer At-Kette oder an `[data-theme=` in ihrem
 * Selektor -, steht unter `@media screen`. Ein dritter Theme-Block waere damit
 * von selbst mitgemeint. Die a11y-Bloecke (`prefers-reduced-transparency`,
 * `prefers-contrast`) sind ausdruecklich NICHT gemeint: sie schalten keine
 * Farbwelt um, sie haerten - und beides soll auf Papier gelten.
 */
test('was das Display umfaerbt, gilt nur fuers Display', () => {
  const css = read('../public/styles/tokens.css');
  const offenders = [];
  let themeRules = 0;
  let themedTokens = 0;

  for (const rule of eachRule(css)) {
    const declared = [...rule.body.matchAll(/(--_[a-z0-9-]+)\s*:/gi)];
    if (!declared.length) continue;

    const chain = rule.at.join(' ');
    const meansOneTheme = /prefers-color-scheme/.test(chain) || /\[data-theme=/.test(rule.selector);
    if (!meansOneTheme) continue;

    // Der Zaehler geht an derselben Stelle hoch, an der auch ein Finding
    // entstehen koennte - nicht davor.
    themeRules += 1;
    themedTokens += declared.length;

    if (!/\bscreen\b/.test(chain)) {
      offenders.push(`${rule.selector} (At-Kette: ${chain || 'keine'}) setzt `
        + `${declared.length} Theme-Tokens ohne @media screen`);
    }
  }

  assert.ok(themeRules >= 2 && themedTokens >= 100,
    `Nur ${themeRules} Theme-Regeln mit ${themedTokens} Tokens gelesen - der Guard hat `
    + 'nichts gemessen, statt nichts zu finden. tokens.css fuehrt zwei Dark-Bloecke '
    + '(System-Praeferenz und expliziter Nutzer-Override) mit je ueber siebzig Tokens.');

  assert.deepEqual(offenders, [],
    'Ein Block, der die Farbwelt umschaltet, gehoert unter `@media screen`. Ohne ihn '
    + 'druckt die App ihre Bildschirmfarben auf Papier: erst schwarze Tinte auf '
    + 'schwarzem Grund, nach dem Neutralisieren der Flaechen vivide Dark-Akzente auf '
    + `Weiss.\n${offenders.join('\n')}`);
});

/**
 * Die Kasten-in-Kasten-Regel, die im Stylesheet scharfe Haelfte: ein Well ist
 * die Antwort fuer eine KACHEL in einer Karte, und seine Definition lautet
 * „Flaeche, KEINE Kante, Radius bleibt". Ein Well mit eigener Kante waere
 * genau der umrandete Kasten in der kantenlosen Karte, den die Regel abschafft.
 *
 * Warum der Guard ueber `--color-fill-well` geht und nicht ueber Klassennamen:
 * der Token IST die Signatur. Wer eine Kachel eintieft, nimmt ihn - und wer
 * ihn nimmt, hat sich fuer die Well-Antwort entschieden. Ein Guard ueber
 * `.*-well`-Namen waere blind fuer jede Kachel, die sich nach ihrer Funktion
 * nennt (dieselbe Lehre wie bei `.birthdays-toolbar__import`).
 *
 * `border: none` zaehlt nicht als Kante - neun der elf Well-Regeln schreiben
 * genau das, weil sie eine geerbte Kante abraeumen.
 */
/**
 * DIE ZWEITE HAELFTE DER TRAEGER-REGEL BLEIBT UNGEPRUEFT, UND ZWAR GEMESSEN.
 *
 * Sie lautet: der Well gilt nur INNERHALB einer Karte, steht also im
 * Kontextselektor oder in einem Modifier, den der Erzeuger nur im
 * Kartenkontext setzt (`.metric-card--inset`), und nie in der Basisregel. Das
 * ist eine Aussage ueber den gerenderten BAUM - im Stylesheet ist „hat einen
 * Kartenkontext" nur als Heuristik ablesbar.
 *
 * Auf Ebene 4 waere sie stellbar, und die Sonde ist gebaut worden
 * (`.impeccable/redesign-tools/tree-probe.mjs`). Sie ist NICHT in die Suite
 * gewandert, weil die Messung ihre Reichweite zeigt: von den zehn Regeln, die
 * `--color-fill-well` setzen, sind ueber acht Routen genau ZWEI mit einem
 * sichtbaren Element vertreten (`.weather-widget__refresh` und
 * `.health-metric-card`, heute `.metric-card--inset`), und beide stehen
 * korrekt in einer Karte. Die anderen
 * acht liegen hinter Zustaenden, die kein Routenbesuch zeigt - Formulare,
 * Bestaetigungsbereiche, `[hidden]`-Bloecke.
 *
 * EIN GUARD, DER 20 % SEINER REGEL MISST UND DAFUER EINEN VOLLEN BAUMLAUF
 * KOSTET, IST KEINE ABSICHERUNG, SONDERN EINE BERUHIGUNG. Die Kantenhaelfte
 * unten deckt dagegen alle zehn Regeln, statisch und vollstaendig.
 *
 * (Beim Bau der Sonde steckten DREI Werkzeugfehler hintereinander, und der
 * dritte gehoert hierher, weil ihn der naechste genauso baut: `rule.cssRules`
 * ist seit CSS Nesting KEIN Verzweigungskriterium mehr - jede `CSSStyleRule`
 * traegt eine leere `CSSRuleList`, und die ist truthy. Wer die CSSOM
 * durchlaeuft, fragt `rule.cssRules?.length`.)
 */
test('ein Well traegt keine eigene Kante', () => {
  const offenders = [];
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    if (file === 'tokens.css') continue; // die Definition des Tokens selbst
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      if (!/background(?:-color)?\s*:[^;]*var\(--color-fill-well\)/.test(rule.body)) continue;
      for (const declared of rule.body.matchAll(/(?:^|[;{}\s])(border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?)\s*:\s*([^;]+)/g)) {
        const value = declared[2].trim();
        if (/^(none|0|unset|initial)\b/.test(value)) continue;
        offenders.push(`${file}: ${rule.selector} -> ${declared[1]}: ${value}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Ein Well ist eine Vertiefung, kein umrandeter Kasten:\n${offenders.join('\n')}`,
  );
});

/**
 * Die Label-Farben-Regel: Large Titles tragen `--color-text-primary`, und es
 * gibt keinen Gradient-Text. Beides gehoerte zur abgeloesten Welt.
 *
 * Gradient-Text hat im CSS eine eindeutige Signatur - `background-clip: text`
 * zusammen mit einem transparenten Fuellwert. Sie steht heute nirgends
 * (gemessen 2026-08-08: 0 Fundstellen); das war der Positivbefund, den bisher
 * nichts gehalten hat.
 */
test('kein Titel wird zu Gradient-Text, und der Large Title bleibt in der Textfarbe', () => {
  const gradientText = [];
  const tintedTitle = [];
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      if (/(?:-webkit-)?background-clip\s*:\s*text/.test(rule.body)
        || /-webkit-text-fill-color\s*:\s*transparent/.test(rule.body)) {
        gradientText.push(`${file}: ${rule.selector}`);
      }
      // Die kanonische Seitentitel-Rolle - wer sie faerbt, faerbt den Large Title.
      if (!/(^|[\s,>])\.page-toolbar__title\b/.test(rule.selector)) continue;
      const colour = rule.body.match(/(?:^|[;{}\s])color\s*:\s*([^;]+)/);
      if (colour && !/var\(--color-text-primary\)|inherit/.test(colour[1])) {
        tintedTitle.push(`${file}: ${rule.selector} -> color: ${colour[1].trim()}`);
      }
    }
  }
  assert.deepEqual(gradientText, [], `Gradient-Text gehoert der abgeloesten Welt:\n${gradientText.join('\n')}`);
  assert.deepEqual(tintedTitle, [], `Der Large Title traegt --color-text-primary:\n${tintedTitle.join('\n')}`);
});

/**
 * Design-Werte kommen aus tokens.css - auch in einem JS-Template-String.
 *
 * Der Typo-Guard (`test:typography`) scannt Stylesheets; ein `style="…"` in
 * einem Template-Literal sieht er nicht. Session 20 fand dort genau eine
 * Fundstelle (drei Werte am Notiz-Formularlabel, aufgeloest zu
 * `.form-label__hint`) und sicherte GENAU DIESE STELLE ab - die Klasse blieb
 * offen. Das ist der Unterschied zwischen einem Guard ueber eine Regel und
 * einem ueber N Dateien, nur in der kleinstmoeglichen Form: N = 1.
 *
 * Geprueft wird das LITERAL. Ein `var(--token)` ist die richtige Antwort, und
 * ein berechneter Wert (`${…}`) ist eine andere Frage - dort steht eine
 * Nutzerfarbe oder eine Geometrie, und ob die stimmt, entscheiden die
 * Kontrast-Guards und Sonde 4, nicht dieser hier. GEMESSEN 2026-08-08: 185
 * Inline-Deklarationen in public/, davon 0 als Design-Literal.
 */
test('kein Inline-Style in public/ schreibt einen Design-Wert als Literal', () => {
  const DESIGN_PROPS = /^(font-size|font-weight|letter-spacing|line-height|border-radius|box-shadow|color|background|background-color|border-color)$/;
  const offenders = [];
  for (const path of walkJsFiles('../public/')) {
    if (path.includes('/vendor/')) continue;
    for (const attr of read(path).matchAll(/style\s*=\s*(["'])([^"']*?)\1/g)) {
      for (const declared of attr[2].matchAll(/(?:^|[;\s])([a-z-]+)\s*:\s*([^;"'`]+)/g)) {
        const [, prop, raw] = declared;
        if (!DESIGN_PROPS.test(prop)) continue;
        const value = raw.trim();
        if (/var\(--|\$\{/.test(value)) continue;
        offenders.push(`${path}: ${prop}: ${value}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Design-Wert inline statt aus tokens.css - eine Klasse dafuer anlegen:\n${offenders.join('\n')}`,
  );
});

/**
 * Die Toenungsskala: jede Toenung nimmt eine Stufe, keine schreibt eine Zahl.
 *
 * WARUM ES DIESEN GUARD BRAUCHT: die App toente vor dieser Runde an 214
 * Stellen in 37 Prozentstufen, und die Regel davor („16 %, EIN Rezept,
 * app-weit") beschrieb 23 davon. Der Grund stand in tokens.css: der Satz
 * „BEWUSST KEIN Token" galt fuer die FORMEL des Ink-Mix und wurde zwoelf
 * Sessions lang fuer die ZAHL gelesen. Ohne einen Guard ueber die Skala
 * entsteht die Streuung exakt so wieder - jede neue Flaeche haette wieder
 * keinen Wert zu greifen und schriebe ihren eigenen hin.
 *
 * DREI DINGE SIND KEINE TOENUNG, und alle drei haengen an einer SIGNATUR
 * statt an einer Selektorliste - eine Allowlist ueber 197 Fundstellen waere
 * genau die Bauart, die dieses Repo bei der Kueche und beim Budget schon
 * zweimal eingeholt hat:
 *
 *   1. DECKWERTE ab 45 %. Die Farbe IST dort die Flaeche und wird verdunkelt
 *      (`.btn--primary` 88 %, `.page-fab:hover` 85 %, `.month-day__holiday`
 *      90 %). Die Grenze ist gemessen und nicht gewaehlt: zwischen der
 *      hoechsten Stufe (24 %) und dem niedrigsten Deckwert (72 %) liegt im
 *      Bestand nichts.
 *   2. NUTZERFARBEN ALS TEXT. Die Ink-Stufe gilt fuer kuratierte Modultoene;
 *      auf einer frei gewaehlten Layer-Farbe bricht die Formel an den Enden
 *      der Helligkeitsachse (weiss auf light 1.92:1). Signatur: die Quelle ist
 *      eine `--*-color`-Nutzerfarbe UND die Eigenschaft ist `color`.
 *   3. ANIMATIONSSTUFEN. Ein Puls-Ring laeuft von 45 % auf 0 %; eine Stufe hat
 *      dort keine Bedeutung. Sie stehen nicht als Ausnahme hier, sondern
 *      fallen aus der REICHWEITE: `eachRule()` steigt nicht in `@keyframes`.
 *
 * Die Gegenrichtung steht darunter: eine Stufe ohne Nutzer waere eine
 * Einladung, sie beim naechsten Mal falsch zu belegen.
 */
const TINT_SOURCE = /--(module-[\w-]+|meal-[\w-]+|weather-[\w-]+|cycle-[\w-]+|layer-color|note-color|holi-color|ev-color|c-accent|active-module-accent|item-module-accent|color-accent|color-warning|color-danger|color-success|today-card-accent|widget-accent|subscription-color|rw-[\w-]+)/;
/* `countdown-accent` (#647) steht hier, weil die Kachel als EINZIGE Variable
 * beides fuehrt: bei einer Aufgabenzeile den kuratierten Modulton, bei einer
 * Terminzeile die vom Nutzer gewaehlte Farbe des Termins. Wer beide Faelle in
 * einer Deklaration bedient, faellt unter die strengere Regel. */
const TINT_USER_COLOUR = /--(layer-color|note-color|holi-color|ev-color|subscription-color|c-accent|countdown-accent)/;
/** Ab hier ist die Farbe die Flaeche und wird verdunkelt, statt beigemischt. */
const TINT_OPAQUE_FLOOR = 45;

test('jede Toenung nimmt eine Stufe der Toenungsskala', () => {
  const offenders = [];
  let seen = 0;
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    if (file === 'tokens.css') continue; // dort stehen die Stufen selbst
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      for (const mix of rule.body.matchAll(/([a-z-]+)\s*:[^;]*?color-mix\(\s*in srgb\s*,\s*([^;{}]+?)\s+(?:(\d+)%|var\(--tint-[a-z]+\)|calc\([^)]*--tint-[a-z]+[^)]*\))\s*,/g)) {
        const [, prop, source, pct] = mix;
        if (!TINT_SOURCE.test(source)) continue;
        seen += 1;
        if (pct === undefined) continue;                       // eine Stufe, direkt oder in calc()
        if (Number(pct) >= TINT_OPAQUE_FLOOR) continue;
        if (prop === 'color' && TINT_USER_COLOUR.test(source)) continue;
        offenders.push(`${file}: ${rule.selector} -> ${prop}: ${pct}% (${source.trim()})`);
      }
    }
  }
  // Ein Guard, der nichts gesehen hat, darf nicht urteilen - dieselbe
  // Zusicherung wie bei den Dokument-Sonden. Ein Tippfehler in TINT_SOURCE
  // machte ihn sonst gruen und blind zugleich. Keine feste Zahl: eine neue
  // Toenung soll die Suite nicht rot faerben, nur weil sie dazukommt.
  assert.ok(seen >= 150, `Nur ${seen} Toenungen gesehen - die Signatur greift nicht mehr.`);
  assert.deepEqual(
    offenders,
    [],
    'Toenung mit einer eigenen Zahl statt einer Stufe aus tokens.css (6b).\n'
    + 'Waehle die Stufe nach der ROLLE: wash (untergreift fremden Inhalt), state\n'
    + '(Zustand), surface (die Toenung IST das Element), raised (Zustand darauf),\n'
    + `hint (Andeutung), ink (Text), shadow.\n${offenders.join('\n')}`,
  );
});

/**
 * REGEL: eine NUTZERFARBE als Textfarbe traegt ein gemessenes Rezept, nie eine
 * Stufe der Toenungsskala.
 *
 * DIE LUECKE, DIE DIESE SONDE SCHLIESST, IST DIE HAELFTE DES GUARDS DARUEBER,
 * DIE NIE URTEILT. Er springt bei `pct === undefined` heraus - eine benannte
 * Stufe ist per Definition erlaubt, das ist ja seine ganze Aussage. Damit war
 * ausgerechnet der Fall unsichtbar, den DESIGN.md ausdruecklich verbietet: die
 * Ink-Stufe auf einer frei gewaehlten Farbe. Der Kommentar ueber TINT_SOURCE
 * nennt „Nutzerfarben als Text" als eines von drei Dingen, die keine Toenung
 * sind - er verweist damit auf eine Regel, die kein Test hielt.
 *
 * Aufgefallen ist es an `.countdown-item__days` (#647), das `--tint-ink` auf
 * die Farbe des Termins legte, abgeschaut bei den Geburtstagen, die einen
 * KURATIERTEN Modulton fuehren. Der Guard darueber war dabei gruen - und zwar
 * doppelt: die Stufe war benannt (also ausgenommen) und `--countdown-accent`
 * stand in keiner Signatur. Erst die Korrektur auf das gemessene 35-%-Rezept
 * hat ihn rot gefaerbt, weil eine ROHE Zahl ihn ueberhaupt erst urteilen laesst.
 * Ein Guard, den nur die richtige Antwort weckt, ist keiner.
 *
 * Warum nicht in die Schleife darueber: die beantwortet „welche Stufe", diese
 * „ueberhaupt eine Stufe". Zwei Fragen an dieselbe Deklaration, und die zweite
 * verlangt genau die Zeilen, die die erste durchwinkt.
 */
test('eine Nutzerfarbe als Textfarbe nimmt ein gemessenes Rezept, keine Toenungsstufe', () => {
  const offenders = [];
  let seen = 0;
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    if (file === 'tokens.css') continue;
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      // Beide Schreibweisen einsammeln - die rohe Zahl zaehlt fuer die
      // Reichweite, die Stufe ist der Befund.
      for (const mix of rule.body.matchAll(/([a-z-]+)\s*:[^;]*?color-mix\(\s*in srgb\s*,\s*([^;{}]+?)\s+(?:(\d+)%|var\((--tint-[a-z]+)\))\s*,/g)) {
        const [, prop, source, pct, step] = mix;
        if (prop !== 'color' || !TINT_USER_COLOUR.test(source)) continue;
        seen += 1;
        if (pct !== undefined) continue;                       // gemessenes Rezept - erlaubt
        offenders.push(`${file}: ${rule.selector} -> color: ${step} auf ${source.trim()}`);
      }
    }
  }
  // Reichweiten-Nachweis NACH der Messung: ohne ihn haelt die Zusicherung auch
  // dann, wenn TINT_USER_COLOUR ins Leere greift. Der Bestand fuehrt fuenf
  // solche Deklarationen (vier im Kalender, eine auf dem Dashboard).
  assert.ok(seen >= 4, `Nur ${seen} Nutzerfarben-Textfarben gesehen - die Signatur greift nicht mehr.`);
  assert.deepEqual(
    offenders,
    [],
    'Eine Toenungsstufe als Textfarbe auf einer frei waehlbaren Nutzerfarbe (DESIGN.md,\n'
    + 'Grenze der Akzent-auf-Toenung-Regel). Die Stufen sind an KURATIERTEN Modultoenen\n'
    + 'gemessen und brechen an den Enden der Helligkeitsachse - weiss auf light 1.92:1.\n'
    + 'Nimm das gemessene Rezept (35 % wie im Kalender) oder ein Token\n'
    + `(--color-text-primary).\n${offenders.join('\n')}`,
  );
});

test('jede Stufe der Toenungsskala hat mindestens einen Nutzer', () => {
  const tokens = read('../public/styles/tokens.css');
  const declared = [...tokens.matchAll(/^\s*(--tint-[a-z]+):/gm)].map((m) => m[1]);
  assert.ok(declared.length >= 7, `Nur ${declared.length} Stufen gefunden - die Skala ist weg.`);

  const used = new Set();
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    if (file === 'tokens.css') continue;
    for (const hit of read(`../public/styles/${file}`).matchAll(/var\((--tint-[a-z]+)\)/g)) used.add(hit[1]);
  }
  assert.deepEqual(
    declared.filter((t) => !used.has(t)),
    [],
    'Eine Stufe ohne Nutzer ist eine Einladung, sie beim naechsten Mal falsch zu belegen.',
  );
});

/**
 * DIE VOLLTON-REGEL: was eine IDENTITAET NENNT, traegt seine Farbe im Vollton.
 *
 * WARUM ES DIESEN GUARD BRAUCHT, und die Antwort ist eine Wiederholung. Die
 * Messung von 2026-08-17 (dark-chroma.mjs) hat zwei Dinge gezeigt: im Dark
 * HELLT eine 16-%-Beimischung nur auf, statt zu faerben (Buntheit 4-8 von
 * 24-73 des Volltons), und im Light kollabieren benachbarte Familientoene auf
 * denselben Wert - Notizen, Dokumente und Inventar teilen die Familie
 * „records" und hatten bei 16 % BITWEISE denselben Scheibengrund. Daraus
 * folgte die Streichung von `module-seal--vivid` und `--seal-base`, und ein
 * Guard darueber. DER GUARD NANNTE DIE KLASSE, NICHT DIE REGEL. Also hat er
 * genau eine Bauart geschuetzt, waehrend elf Geschwister derselben Bauart
 * unter anderen Namen weiterlebten: die Kategoriescheibe der Kontakte, das
 * Absenderzeichen der Dokumentenkarte, das Modulzeichen der
 * Einstellungs-Modulliste, die Marke der geteilten Ausgaben, das
 * Schwangerschaftszeichen. Dieselbe Lehre wie bei der Kueche und beim Budget:
 * ein Guard ueber eine Namensliste deckt keine Regel ab, sondern N Dateien.
 *
 * DIE SIGNATUR IST DIE BAUART, NICHT DER NAME. Gesucht wird ein BEHAELTER
 * (`width` UND `height` gesetzt - eine Marke ist bemessen, ein Chip waechst mit
 * seinem Text), dessen Hintergrund eine Identitaetsfarbe als WASCHUNG fuehrt
 * (`--tint-wash`/`--tint-surface`) und der DIESELBE Farbe noch einmal im
 * Vordergrund nennt. Zweimal blass ueber dieselbe Aussage - das ist die
 * zurueckgenommene Fassung, und sie ist an ihrer Doppelung erkennbar.
 *
 * ZWEI WEGE FUEHREN HERAUS, und beide sind eine Antwort, kein Schlupfloch:
 *
 *   1. VOLLTON. Ein KURATIERTER Ton (Modul-/Familienton) traegt die Flaeche,
 *      der Glyph nimmt `--color-ink-on-vivid`. Gemessen fuer jede Marke dieser
 *      Runde in beiden Themes, mit und ohne Sheen: schlechtester Fall light
 *      3.65:1, dark 6.17:1 (`.impeccable/redesign-tools/vollton-marken.mjs`) -
 *      dasselbe Feld, das schon am `.module-seal` steht.
 *   2. KANTE, RING ODER PUNKT. Eine FREI GEWAEHLTE Nutzerfarbe kann keine
 *      Flaeche tragen, weil ihre Helligkeit unbestimmt ist (ein schwarzer
 *      Termin lag bei 1.22:1). Sie steht deshalb NEBEN dem Inhalt statt
 *      darunter: `border-inline-start: 3px solid` am Kalenderblock und an der
 *      Agendazeile, der Inset-Ring an der Countdown-Scheibe.
 *      Dort braucht sie keine Tinte, also auch keine Zusicherung ueber sie.
 *
 * WER NICHTS NENNT, FAELLT NICHT UNTER DIE REGEL. Ein Platzhalter - die
 * Dropzone, das Vorschaufeld ohne Bild, der Avatar eines Kontakts ohne
 * Haushalts-Verknuepfung - sagt mit einer Modultoenung „Dokumente" auf einer
 * Seite, die das schon beantwortet hat. Solche Flaechen sind in dieser Runde
 * NEUTRAL geworden statt bunt; sie fuehren danach gar keine Identitaetsfarbe
 * mehr und liegen damit ausserhalb der Signatur, ohne eine Ausnahme zu
 * brauchen.
 */
/* `--color-accent` GEHOERT DAZU - aber nur ueber die Doppelnennung.
 *
 * Die Stimme fehlte in dieser Liste, und `.changelog-release__badge` kam
 * dadurch durch: 16-%-Flaeche plus dieselbe Farbe als Schrift darauf, also
 * genau die Bauart, die die Regel abgeschafft hat. Sie pauschal zu verbieten
 * waere falsch - gemessen tragen 19 Stellen eine Stimm-Waschung, und 15 davon
 * sind die Shell an genau dem Ort, an dem sie hingehoert (`.page-fab`,
 * `.btn--primary`, die Nav-Indikatoren, die Overlays). Der Unterschied ist
 * nicht die Farbe, sondern ob sie ZWEIMAL steht: die Shell fuellt voll und
 * setzt `--color-ink-on-vivid` darauf, ein Etikett nennt sie blass und noch
 * einmal blass. Die Guards unten pruefen genau das. */
const MARK_SOURCE = /--(module-[\w-]+|meal-[\w-]+|weather-[\w-]+|cycle-[\w-]+|layer-color|note-color|holi-color|ev-color|c-accent|cat|active-module-accent|item-module-accent|today-card-accent|widget-accent|subscription-color|countdown-accent|module-row-accent|seal-accent|rw-[\w-]+|color-accent)\b/;
const MARK_WASH = /var\(--tint-(wash|surface)\)/;
/** Traeger eines Volltons: die Farbe ohne `color-mix()` drumherum. */
const MARK_VIVID_PROP = /^(background(-color|-image)?|border(-[\w-]+)?|box-shadow|outline|fill)$/;

/** Deklarationen eines Regelrumpfs, an Semikolons AUSSERHALB von Klammern. */
function declarations(body) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (ch === ';' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out
    .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()])
    .filter(([prop]) => prop);
}

/** Derselbe Wert ohne seine `color-mix()`-Aufrufe - was bleibt, ist Vollton. */
function withoutColorMix(value) {
  let out = '';
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (depth === 0 && value.startsWith('color-mix(', i)) { depth = 1; i += 9; continue; }
    if (depth > 0) {
      if (value[i] === '(') depth += 1;
      else if (value[i] === ')') depth -= 1;
      continue;
    }
    out += value[i];
  }
  return out;
}

test('eine Marke nennt ihre Identitaet im Vollton, nicht zweimal als Waschung', () => {
  const offenders = [];
  let seen = 0;
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    if (file === 'tokens.css') continue;
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      const decls = declarations(rule.body);
      // Ein BEHAELTER: bemessen statt vom Text getragen.
      if (!decls.some(([p]) => p === 'width') || !decls.some(([p]) => p === 'height')) continue;
      if (!MARK_SOURCE.test(rule.body)) continue;
      seen += 1;

      const washed = decls.find(([p, v]) => /^background(-color)?$/.test(p) && MARK_WASH.test(v) && MARK_SOURCE.test(v));
      if (!washed) continue;
      const source = washed[1].match(MARK_SOURCE)[0];
      // Nennt der Vordergrund DIESELBE Farbe noch einmal? Dann ist die Aussage
      // doppelt und beide Male blass - die zurueckgenommene Fassung.
      if (!decls.some(([p, v]) => p === 'color' && v.includes(`var(${source}`))) continue;
      // Traegt irgendeine Eigenschaft desselben Rumpfs die Farbe im Vollton?
      const vivid = decls.some(([p, v]) => MARK_VIVID_PROP.test(p) && withoutColorMix(v).includes(`var(${source}`));
      if (vivid) continue;
      offenders.push(`${file}: ${rule.selector} -> ${source}`);
    }
  }
  // Reichweiten-Nachweis: ohne ihn haelt die Zusicherung auch dann, wenn
  // MARK_SOURCE ins Leere greift - dieselbe Vorsichtsmassnahme wie bei der
  // Toenungsskala darueber. Der Bestand fuehrt 52 bemessene Behaelter mit einer
  // Identitaetsfarbe; keine feste Zahl, damit eine neue Marke die Suite nicht
  // rot faerbt, nur weil sie dazukommt.
  assert.ok(seen >= 35, `Nur ${seen} bemessene Marken gesehen - die Signatur greift nicht mehr.`);
  assert.deepEqual(
    offenders,
    [],
    'Eine Marke nennt ihre Identitaet zweimal als Waschung (DESIGN.md, Colors: die\n'
    + 'Vollton-Regel). Eine 16-%-Toenung hellt im Dark nur auf und laesst im Light\n'
    + 'benachbarte Familientoene auf denselben Wert fallen - sie kann die Aussage\n'
    + 'nicht tragen. Zwei Antworten:\n'
    + '  kuratierter Ton  -> Vollton-Flaeche, Glyph in var(--color-ink-on-vivid)\n'
    + '                      (Klasse `vivid-mark`, layout.css)\n'
    + '  freie Nutzerfarbe -> Vollton als Kante, Ring oder Punkt NEBEN dem Inhalt\n'
    + `                      (3px border-inline-start, inset box-shadow)\n${offenders.join('\n')}`,
  );
});

/**
 * SIGNATUR: was KEINE Marke ist, nennt seinen Ton auch nicht zweimal blass.
 *
 * Der Guard darueber sucht dieselbe Bauart an einer MARKE - einem bemessenen
 * Behaelter mit `width` UND `height`. Genau diese Bedingung liess die zweite
 * Haelfte des Bestands stehen: ein Etikett ist NICHT bemessen, es waechst mit
 * seinem Text. Uebrig blieben acht Stellen, und sie sagten alle den Modulton in
 * einem Raum, der ihn schon beantwortet hat - das Haushalt-Badge im Budget, das
 * Bedarfs-Badge und die Schwangerschaftsmarke in der Gesundheit, die Zaehlmarke
 * im Mehr-Blatt, der Widget-Zaehler, das Alters-Badge neben einem Avatar in der
 * MITGLIEDSfarbe, die Uhrzeit im Gesundheits-Widget, der offene Betrag im
 * Haushaltshilfe-Widget. Dieselbe Lehre wie am Siegel, zum vierten Mal: **wer
 * eine Regel setzt, sucht ihre Geschwister ueber die BAUART, nicht ueber den
 * Namen.** Deshalb steht hier auch kein Namensmuster: dieser Guard ist die
 * KOMPLEMENTMENGE des Marken-Guards, alles was uebrig bleibt.
 *
 * Die drei Antworten stehen in DESIGN.md (Colors, Skalen-Regel):
 *   Meldung   -> Ton in der SCHRIFT, keine Flaeche (Vorrat, Inventar-Status)
 *   Rangmarke -> Vollton-PUNKT, Schrift neutral (Aufgaben-Prioritaet)
 *   Zuordnung -> Vollton-FLAECHE mit --color-ink-on-vivid, und nur dort, wo die
 *                genannte Identitaet nicht die des Raums ist (Herkunfts-Regel)
 *
 * DREI AUSNAHMEN, jede mit einem Grund, der KEINE Namensliste ist:
 *  - Traegt der Rumpf die Farbe irgendwo VOLL (Kante, Ring, Punkt), ist die
 *    Aussage gesetzt und die Flaeche darunter ist ihr Beiwerk - so gebaut sind
 *    die vier Kalender-Ereignisansichten seit v2.22.0.
 *  - Steht die Schrift im VOLLEN Ton, ist das ein Callout und keine
 *    zurueckgenommene Marke (.changelog-status--error).
 *  - `cursor: pointer` heisst BEDIENELEMENT. Fuer die gilt die Eine-Stimme-Regel
 *    und ihr eigener Guard („kein geteiltes Bedienelement wird unter seinem
 *    eigenen Namen umgefaerbt"); ein aktiver Filter-Chip beantwortet „wo bin
 *    ich", und dafuer ist der Modulton zustaendig.
 */
const LABEL_STATE = /(:hover|:focus|:active|:checked|\.is-|--active|--selected|--current|--dragging|--loading|--open|\[aria-|\[data-)/;

test('was keine Marke ist, nennt seinen Ton auch nicht zweimal blass', () => {
  const offenders = [];
  let seen = 0;
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    if (file === 'tokens.css') continue;
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      const decls = declarations(rule.body);
      // Eine MARKE ist bemessen - die gehoert dem Guard darueber.
      if (decls.some(([p]) => p === 'width') && decls.some(([p]) => p === 'height')) continue;
      // Ein BEDIENELEMENT gehoert der Eine-Stimme-Regel und ihrem Guard.
      if (decls.some(([p, v]) => p === 'cursor' && v.trim() === 'pointer')) continue;

      const washed = decls.find(([p, v]) => /^background(-color)?$/.test(p) && v.includes('color-mix') && MARK_SOURCE.test(v));
      if (!washed) continue;
      seen += 1;
      const source = washed[1].match(MARK_SOURCE)[0];
      // ROHE Tinte zaehlt mit. Der Guard verlangte, dass die Schrift SELBST ein
      // `color-mix` ist - `color: var(--color-accent)` auf einer 16-%-Flaeche
      // derselben Farbe galt damit als Callout und kam durch. Die Regel fragt,
      // wie oft die Farbe genannt wird, nicht in welcher Schreibweise.
      const pale = decls.find(([p, v]) => p === 'color' && v.includes(`var(${source}`));
      if (!pale) continue;
      // Traegt der Rumpf die Farbe irgendwo VOLL? Dann ist die Aussage gesetzt.
      if (decls.some(([p, v]) => MARK_VIVID_PROP.test(p) && withoutColorMix(v).includes(`var(${source}`))) continue;

      const selectors = rule.selector.split(',').map((sel) => sel.trim()).filter((sel) => !LABEL_STATE.test(sel));
      if (!selectors.length) continue;
      offenders.push(`${file}: ${selectors.join(', ')} -> ${source}`);
    }
  }
  // Reichweiten-Nachweis wie beim Marken-Guard: `seen` zaehlt die
  // NICHT-Marken, die eine Identitaetsfarbe als Waschung fuehren - der Bestand
  // hat davon rund 30 (die vier Kalender-Ansichten, Dropzones, Zustandsfelder).
  // Ohne die Zahl haelt die Zusicherung auch dann, wenn MARK_SOURCE ins Leere
  // greift.
  assert.ok(seen >= 15, `Nur ${seen} nicht-bemessene Waschungen gesehen - die Signatur greift nicht mehr.`);
  assert.deepEqual(
    offenders,
    [],
    'Etwas, das keine Marke ist, nennt seinen Ton zweimal blass (DESIGN.md,\n'
    + 'Colors: die Skalen-Regel). Getoente Flaeche UND gemischte Schrift derselben\n'
    + 'Farbe ist die zurueckgenommene Fassung - eine Beimischung hellt im Dark\n'
    + 'fast nur auf. Drei Antworten, je nachdem was das Element SAGT:\n'
    + '  Meldung   -> Ton in der Schrift, keine Flaeche\n'
    + '  Rangmarke -> Vollton-Punkt daneben, Schrift neutral\n'
    + '  Zuordnung -> Vollton-Flaeche mit var(--color-ink-on-vivid); nennt sie den\n'
    + '               Raum, in dem sie steht, bleibt sie neutral (--color-fill-well)\n'
    + `${offenders.join('\n')}`,
  );
});

/**
 * REGEL: eine Farbe zaehlt auch dann zweimal, wenn sie in ZWEI Regeln steht.
 *
 * Die beiden Guards darueber lesen EINEN Regelkoerper. Genau daran sind sie
 * vorbeigelaufen, und zwar an der haeufigsten Bauart ueberhaupt: der Behaelter
 * traegt die getoente Flaeche, sein Kind den Glyph in derselben Farbe.
 *
 *     .rw-reward-card__icon   { background: color-mix(... --module-accent ...) }
 *     .rw-reward-card__icon i { color: var(--module-accent) }
 *
 * Gemessen war das keine Theorie: sechs Praemienkacheln, sieben Kartenkoepfe der
 * Gesundheit und der Beleg-Chip standen so im Baum, waehrend beide Guards gruen
 * meldeten. Der Marken-Guard sah eine bemessene Flaeche ohne Tinte, der
 * Etiketten-Guard eine Tinte ohne Flaeche - jeder fuer sich korrekt.
 *
 * WAS DIESER GUARD NICHT MELDET, ist ebenso wichtig wie was er meldet:
 *   - Wo die Farbe irgendwo VOLL steht, ist die Aussage gesetzt (Vollton-Regel).
 *     Die Terminbloecke des Kalenders tragen ihre `--ev-color` als 3px-Kante und
 *     duerfen sie im Icon wiederholen.
 *   - Zustaende (`:hover`, `--dragging`, `.is-`) gehoeren der Eine-Stimme-Regel.
 *   - Bedienelemente ebenso, erkannt an `cursor: pointer` an einem der beiden.
 *
 * Der Nachfahre wird ueber die SELEKTOR-FORM gesucht, nicht ueber Namen: ein
 * Guard, der `__icon` listet, findet beim naechsten Bauteil nichts (dieselbe
 * Lehre wie beim Siegel-Guard, dessen Namensliste `.birthday-widget-item__age`
 * uebersah).
 */
test('eine Waschung und ihre Tinte zaehlen zusammen, auch ueber zwei Regeln', () => {
  const offenders = [];
  let seen = 0;
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    if (file === 'tokens.css') continue;
    const rules = [...eachRule(read(`../public/styles/${file}`))];

    for (const rule of rules) {
      const decls = declarations(rule.body);
      const bedienEltern = decls.some(([p, v]) => p === 'cursor' && v.trim() === 'pointer');
      const wash = decls.find(([p, v]) => /^background(-color)?$/.test(p) && v.includes('color-mix') && MARK_SOURCE.test(v));
      if (!wash) continue;
      const source = wash[1].match(MARK_SOURCE)[0];
      // Traegt die Regel die Farbe irgendwo VOLL? Dann ist die Aussage gesetzt.
      if (decls.some(([p, v]) => MARK_VIVID_PROP.test(p) && withoutColorMix(v).includes(`var(${source}`))) continue;

      const eltern = rule.selector.split(',').map((x) => x.trim()).filter((x) => !LABEL_STATE.test(x));
      if (!eltern.length) continue;
      seen += 1;

      for (const kind of rules) {
        if (kind === rule) continue;
        const kdecls = declarations(kind.body);
        if (kdecls.some(([p, v]) => p === 'cursor' && v.trim() === 'pointer')) continue;
        // Traegt das KIND die Farbe voll? Dann ist auch dort die Aussage gesetzt.
        if (kdecls.some(([p, v]) => MARK_VIVID_PROP.test(p) && withoutColorMix(v).includes(`var(${source}`))) continue;
        const tinte = kdecls.find(([p, v]) => p === 'color' && v.includes(`var(${source}`));
        if (!tinte) continue;

        for (const ksel of kind.selector.split(',').map((x) => x.trim())) {
          if (LABEL_STATE.test(ksel)) continue;
          const vorfahr = eltern.find((esel) => ksel.startsWith(`${esel} `) || ksel.startsWith(`${esel}>`));
          if (!vorfahr) continue;
          if (bedienEltern) continue;
          offenders.push(`${file}: ${vorfahr} traegt die Waschung, ${ksel} die Tinte -> ${source}`);
        }
      }
    }
  }
  // Reichweiten-Nachweis: ohne ihn haelt die Zusicherung auch dann, wenn
  // MARK_SOURCE oder der Waschungs-Filter ins Leere greifen.
  assert.ok(seen >= 15, `Nur ${seen} Waschungen gesehen - die Signatur greift nicht mehr.`);
  assert.deepEqual(
    offenders,
    [],
    'Eine Identitaetsfarbe steht als Flaeche im Behaelter UND als Tinte im Kind -\n'
    + 'zusammen ist das die Doppelnennung, die die Vollton-Regel abgeschafft hat,\n'
    + 'sie steht nur in zwei Regeln statt in einer. Entweder die Farbe steht\n'
    + 'irgendwo VOLL (Kante, Punkt, gefuellte Scheibe), oder beide bleiben neutral.\n'
    + `${offenders.join('\n')}`,
  );
});

/**
 * REGEL: zwei Stufen einer Reihe sehen nie unabsichtlich gleich aus.
 *
 * `countdownChip()` in birthdays.js kennt drei Stufen und sagt das im Kommentar
 * ("`mod` steuert die visuelle Stufe"). Die Regeln fuer `--default` und
 * `--soon` waren BITWEISE identisch - eine Skala mit einer Stufe, die es nicht
 * gab, und niemandem aufgefallen, weil beide getoent waren und eine Toenung
 * ohnehin kaum etwas sagt. Ein Geburtstag morgen und einer in vierzig Tagen
 * sahen gleich aus.
 *
 * Gesucht werden Geschwister-Modifier EINER Basisklasse, die in GETRENNTEN
 * Regeln stehen und dieselbe gerenderte Farbe setzen. Die Trennung ist der
 * Kern: `.inventory-status-badge--disposed, .inventory-status-badge--lost`
 * teilen ihre Regel ausdruecklich - der Autor hat gesagt, dass beide "nicht
 * mehr da" heissen und das Wort den Rest erledigt. Zwei Regeln, die zufaellig
 * dasselbe tun, hat niemand gesagt.
 *
 * Nur gerenderte Farbe zaehlt, keine Custom-Property-Zuweisung: dass das
 * Familien-Widget und das Kontakte-Widget beide `--widget-accent:
 * var(--module-contacts)` setzen, ist eine ZUORDNUNG (dasselbe Modul), keine
 * Stufe. Und keine Reset-Werte (`none`, `transparent`, `inherit`), sonst zaehlt
 * `background: none` dreier Navigations-Knoepfe als Farbaussage.
 */
const SCALE_PAINT = /^(color|background|background-color|border-color|fill|stroke)$/;
const SCALE_RESET = /^(none|transparent|inherit|initial|unset|currentcolor)$/i;
/** Nicht-Farb-Eigenschaften zaehlen mit: sie unterscheiden zwei Stufen genauso. */
const SCALE_IGNORE = /^(content|transition|animation|will-change|cursor|font-family|--)/;

test('zwei Stufen einer Reihe sehen nie unabsichtlich gleich aus', () => {
  const families = new Map();
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((n) => n.endsWith('.css'))) {
    if (file === 'tokens.css') continue;
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      const mods = rule.selector.split(',').map((sel) => sel.trim())
        .map((sel) => sel.match(/^\.([a-z0-9-]+?)--([a-z0-9-]+)$/i))
        .filter(Boolean);
      if (!mods.length) continue;
      const decls = declarations(rule.body);
      // Die Reihe muss ueberhaupt FARBE fuehren - sonst zaehlen die zwoelf
      // Rastergroessen des Dashboards als Skala.
      if (!decls.some(([p, v]) => SCALE_PAINT.test(p) && !SCALE_RESET.test(v.trim()))) continue;
      // Verglichen wird der ganze sichtbare Rumpf, nicht nur die Farbe: eine
      // Kante (`border: 1.5px solid ...`) oder eine Polsterung unterscheidet
      // zwei Stufen genauso, und `border` ist eine Kurzform, die kein
      // Farb-Filter sieht (gemessen an .btn--danger-outline gegen -ghost).
      const paint = decls
        .filter(([p]) => !SCALE_IGNORE.test(p))
        .map(([p, v]) => `${p}:${v.replace(/\s+/g, ' ').trim()}`)
        .sort()
        .join(';');
      if (!paint) continue;
      // Modifier, die sich EINE Regel teilen, sind erklaert gleich.
      const declared = mods.map((m) => m[2]).join('+');
      for (const m of mods) {
        const key = `${file}|${m[1]}|${rule.at.join('>')}`;
        if (!families.has(key)) families.set(key, []);
        families.get(key).push({ mod: m[2], paint, declared });
      }
    }
  }

  const offenders = [];
  let compared = 0;
  for (const [key, entries] of families) {
    if (entries.length < 2) continue;
    compared += 1;
    const byPaint = new Map();
    for (const entry of entries) {
      if (!byPaint.has(entry.paint)) byPaint.set(entry.paint, []);
      byPaint.get(entry.paint).push(entry);
    }
    for (const [, group] of byPaint) {
      const declarations_ = new Set(group.map((g) => g.declared));
      // Alle aus derselben Regel? Dann ist die Gleichheit ausgesprochen.
      if (declarations_.size < 2 && group.length === group[0].declared.split('+').length) continue;
      const mods = [...new Set(group.map((g) => g.mod))];
      if (mods.length < 2) continue;
      if (declarations_.size === 1) continue;
      offenders.push(`${key} -> ${mods.join(' == ')}`);
    }
  }
  assert.ok(compared >= 20, `Nur ${compared} Modifier-Reihen verglichen - der Scanner greift nicht mehr.`);
  assert.deepEqual(
    offenders,
    [],
    'Zwei Modifier derselben Basisklasse malen dasselbe, ohne sich eine Regel zu\n'
    + 'teilen (DESIGN.md, Colors: die Skalen-Regel). Entweder ist eine Stufe zu\n'
    + 'viel benannt, oder sie ist gemeint und gehoert in DIESELBE Regel wie ihre\n'
    + `Schwester - dort steht sie als Absicht statt als Zufall.\n${offenders.join('\n')}`,
  );
});

/**
 * REGEL: `var(--x)` ohne Fallback verlangt, dass --x auch irgendwo entsteht.
 *
 * Ein Verweis auf ein Token, das es nicht gibt, ist zur Laufzeit KEIN Fehler:
 * die Deklaration wird ungueltig und die Eigenschaft faellt auf ihren geerbten
 * Wert zurueck. Genau deshalb ueberlebt so etwas Jahre - es sieht meistens
 * richtig aus. `color: var(--color-text)` stand an vier Stellen (auth.css,
 * dashboard.css, subscriptions.css x2); das Vokabular der App kennt nur
 * --color-text-primary. Drei der vier fielen auf eine Vererbung zurueck, die
 * zufaellig dasselbe lieferte, und der vierte war ein Hover, der nichts tat.
 *
 * Der Guard muss die Laufzeit mitzaehlen, sonst meldet er 29 Fehlalarme: die
 * App setzt Tokens per style.setProperty() und ueber inline-style-Attribute in
 * Templates (--point-x, --module-accent, --cal-color ...). Beide Quellen
 * werden aus dem JS gelesen, nicht aus einer gepflegten Liste - eine Liste
 * waere beim naechsten neuen Token still veraltet.
 */
test('kein var() auf ein Token, das nirgends entsteht', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);
  const defined = new Set();
  const used = new Map();

  for (const name of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    const css = read(`../public/styles/${name}`).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1]);
    // Nur ohne Fallback: `var(--x, ...)` ist ein gueltiges Muster fuer Tokens,
    // die erst zur Laufzeit gesetzt werden.
    for (const m of css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
      if (!used.has(m[1])) used.set(m[1], new Set());
      used.get(m[1]).add(name);
    }
  }

  const runtime = new Set();
  const collectJs = (dir) => {
    for (const file of walkJsFiles(dir)) {
      const src = read(file);
      for (const m of src.matchAll(/setProperty\(\s*['"`](--[\w-]+)/g)) runtime.add(m[1]);
      // Ein style-Attribut kann MEHRERE Properties tragen
      // (`style="--point-x:..;--point-slots:.."`): erst das Attribut greifen,
      // dann alle Namen darin. Ein Muster, das direkt auf das erste --x zielt,
      // uebersieht jedes weitere - und meldet es als Waise.
      for (const attr of src.matchAll(/style\s*=\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g)) {
        for (const m of (attr[1] ?? attr[2] ?? attr[3] ?? '').matchAll(/(--[\w-]+)\s*:/g)) runtime.add(m[1]);
      }
      // Eine lit-Direktive setzt das style-Attribut aus einem Objekt
      // (`{ style: color ? `--entry-color:${color}` : null }`, budget/views/entry-rows.ts).
      for (const attr of src.matchAll(/\bstyle:\s*[^`\n]*`([^`]*)`/g)) {
        for (const m of attr[1].matchAll(/(--[\w-]+)\s*:/g)) runtime.add(m[1]);
      }
    }
  };
  collectJs('../public/');

  assert.ok(defined.size >= 400, `Nur ${defined.size} Token-Definitionen gefunden - der Scanner misst nichts.`);
  assert.ok(used.size >= 100, `Nur ${used.size} fallback-freie var()-Verwendungen gefunden - dito.`);

  const orphans = [...used.keys()]
    .filter((token) => !defined.has(token) && !runtime.has(token))
    .map((token) => `${token} (in ${[...used.get(token)].join(', ')})`);

  assert.deepEqual(
    orphans,
    [],
    'var() auf ein Token, das weder in einem Stylesheet noch zur Laufzeit entsteht.\n'
    + 'Die Deklaration ist ungueltig und die Eigenschaft erbt still weiter - das faellt\n'
    + `im Betrieb nicht auf, aber sie tut nicht, was dasteht.\n${orphans.join('\n')}`,
  );
});

/**
 * REGEL: --color-text-disabled ist die Farbe DEAKTIVIERTER Bedienelemente und
 * sonst nichts. Sie traegt auf keiner Flaeche der App 3:1 (1,36 bis 2,17), und
 * das ist richtig so: WCAG 1.4.3 nimmt Deaktiviertes ausdruecklich aus. Genau
 * deshalb ist sie an einem ERREICHBAREN Element immer ein Fehler - dort gilt
 * die Ausnahme nicht, und die Ruhefarbe faellt unter jede Schwelle.
 *
 * Der Guard steht hier, weil die Regel dreimal als Fundstelle behandelt wurde
 * statt als Regel:
 *   Runde: vier Icon-Knoepfe (ccd61d33), danach faende sich der fuenfte
 *   (.ingredient-row__remove), der sechste und siebte (.meal-slot__* im
 *   Dashboard, waehrend der Kuechen-Zwilling laengst gefixt war) und ein
 *   Zustand, der kein Knopf ist (.shopping-item--checked .item-meta).
 * Acht Fundstellen, eine Regel. Eine Allowlist haette hier N Dateien gedeckt
 * und keine Zusage; deshalb entscheidet der SELEKTOR, nicht eine Liste.
 *
 * Absichtlich nur die direkte Zuweisung `color: var(--color-text-disabled)`:
 * ein `color-mix()` mit dem Token ist eine abgeleitete Farbe mit eigenem
 * Kontrast (.empty-state__icon mischt es mit dem Modul-Akzent), keine
 * uebernommene Zusage. Hintergruende sind ebenfalls draussen - ein Punkt ist
 * Grafik und wird an 3:1 fuer nicht-textuelle Inhalte gemessen, nicht an 4,5.
 */
test('die Deaktiviert-Farbe steht an keinem erreichbaren Bedienelement', () => {
  // Beide Anfuehrungszeichen: `[aria-disabled='true']` ist derselbe Zustand
  // (layout.css schreibt `.btn` und `.row-action` so) - der Guard prueft die
  // Regel, nicht die Schreibweise.
  const DISABLED_SELECTOR = /:disabled\b|\[disabled\]|\[aria-disabled(?:=(["'])true\1)?\]|(?:^|[\s.>+~])[\w-]*(?:--disabled|\.is-disabled)\b/;
  const DIRECT_COLOR = /(?:^|[;{\s])color:\s*var\(--color-text-disabled\s*\)/;

  const styleDir = new URL('../public/styles/', import.meta.url);
  let rulesSeen = 0;
  let usesSeen = 0;
  const offenders = [];

  for (const name of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    if (name === 'tokens.css') continue;
    for (const { selector, body } of eachRule(read(`../public/styles/${name}`))) {
      rulesSeen += 1;
      if (!DIRECT_COLOR.test(body)) continue;
      usesSeen += 1;
      if (!DISABLED_SELECTOR.test(selector)) offenders.push(`${name}: ${selector}`);
    }
  }

  // Eine Sonde, die nichts gemessen hat, darf nicht urteilen: ohne diese zwei
  // Zeilen waere ein umbenanntes Token oder ein kaputter Scanner als gruenes
  // "keine Verstoesse" durchgegangen.
  assert.ok(rulesSeen >= 2000, `Nur ${rulesSeen} Regeln gelesen - der Scanner hat nichts gesehen.`);
  assert.ok(usesSeen > 0, 'Keine einzige Verwendung von --color-text-disabled gefunden. '
    + 'Wurde das Token umbenannt? Dann prueft dieser Guard seit dem Umbenennen nichts mehr.');

  assert.deepEqual(
    offenders,
    [],
    '--color-text-disabled als Ruhefarbe eines erreichbaren Elements. Die Farbe traegt\n'
    + 'nirgends 3:1 - erlaubt ist sie nur, wo der Selektor den deaktivierten Zustand\n'
    + 'auch benennt (:disabled, [disabled], [aria-disabled]). Ein Element, das nur\n'
    + `zuruecktreten soll, nimmt --color-text-tertiary (4,86 bis 6,90).\n${offenders.join('\n')}`,
  );
});

/**
 * Beide Dokumente sagen dem Browser vor dem ersten Stylesheet, dass sie hell
 * UND dunkel koennen (Modern-Web-Guidance-Audit, Befund 17). Ohne das Meta
 * malt er Leinwand, Scrollleisten und Formularelemente bis zum CSS hell - im
 * Dark ein weisser Blitz. offline.html traegt die Angabe zusaetzlich im CSS,
 * weil sie ohne tokens.css steht.
 */
test('index.html and offline.html declare color-scheme before any stylesheet', () => {
  for (const file of ['../public/index.html', '../public/offline.html']) {
    const html = read(file);
    const meta = html.match(/<meta\b[^>]*\bname=["']color-scheme["'][^>]*>/)?.[0];
    assert.ok(meta, `${file}: <meta name="color-scheme"> fehlt`);
    assert.equal(meta.match(/\bcontent=["']([^"']+)["']/)?.[1], 'light dark', `${file}: content`);
    assert.ok(html.indexOf(meta) < html.search(/<link\b[^>]*rel=["']stylesheet|<style\b/), `${file}: das Meta steht vor dem ersten Stylesheet`);
  }
  const offline = read('../public/offline.html');
  const css = offline.slice(offline.indexOf('<style>'), offline.indexOf('</style>'));
  const schemes = [];
  for (const { selector, body } of eachRule(css.replace(/^<style>/, ''))) {
    const value = body.match(/(?:^|;)\s*color-scheme:\s*([^;]+)/)?.[1]?.trim();
    if (value) schemes.push([selector.replace(/\s+/g, ' ').trim(), value]);
  }
  assert.deepEqual(schemes, [
    [':root', 'light'],
    [':root:not([data-theme="light"])', 'dark'],
    [':root[data-theme="dark"]', 'dark'],
  ], 'offline.html: color-scheme hell an :root, dunkel in beiden Dark-Bloecken');
});

/**
 * Eine AUSDRUECKLICHE Wahl schlaegt das System auch vor dem CSS: theme-init.js
 * legt das color-scheme-Meta auf sie fest. Sonst malte ein dunkles System die
 * Leinwand dunkel, obwohl hell gewaehlt ist (und umgekehrt), bis tokens.css da
 * ist. Ohne Wahl bleibt "light dark", dort ist das System die richtige Quelle;
 * die Wand in der Nacht ist dunkel.
 */
test('theme-init.js pins the color-scheme meta to an explicit theme', () => {
  const source = read('../public/theme-init.js');
  // Die Nacht fragt theme-init.js bei /night-hours.js (#2234), das im Kopf
  // davor laeuft - hier wie dort zuerst geladen.
  new Function(read('../public/night-hours.js'))();
  const run = (entries, hours = 12) => {
    const map = new Map(Object.entries(entries));
    const storage = {
      get length() { return map.size; },
      key: (i) => [...map.keys()][i] ?? null,
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: (k) => { map.delete(k); },
    };
    const attrs = new Map();
    const root = {
      setAttribute: (k, v) => { attrs.set(k, String(v)); },
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => { attrs.delete(k); },
      hasAttribute: (k) => attrs.has(k),
    };
    const meta = { content: 'light dark', getAttribute: () => meta.content, setAttribute: (k, v) => { if (k === 'content') meta.content = v; } };
    const document = {
      documentElement: root,
      querySelectorAll: () => [],
      querySelector: (sel) => (sel === 'meta[name="color-scheme"]' ? meta : null),
    };
    const DeviceDate = class extends Date { getHours() { return hours; } };
    new Function('localStorage', 'sessionStorage', 'document', 'location', 'Date', 'window', source)(
      storage, storage, document, { pathname: '/' }, DeviceDate, {},
    );
    return meta.content;
  };
  assert.equal(run({}), 'light dark', 'ohne Wahl folgt die Leinwand dem System');
  assert.equal(run({ 'yuvomi-theme': 'light' }), 'light');
  assert.equal(run({ 'yuvomi-theme': 'dark' }), 'dark');
  assert.equal(run({ 'yuvomi-theme': 'light', 'yuvomi-wall-mode': '1' }, 23), 'dark', 'die Wand ist nachts dunkel');
});

/**
 * Die Statusleiste der installierten PWA IST der Seitengrund.
 *
 * `<meta name="theme-color">` nimmt an keiner Kaskade teil - der Wert muss als
 * Literal danebenstehen, und zwar dreimal: in `index.html`, in `offline.html`
 * und in `shell/router/page-style.ts`, das ihn zur Laufzeit fuer den modullosen Fall neu setzt.
 * Drei Kopien ohne Guard sind drei Gelegenheiten zum Auseinanderlaufen, und
 * genau das war passiert: alle drei trugen dunkel `#0C0C0E`, waehrend
 * `--color-bg` bei `#0A0A0C` stand. Sichtbar nur im Dark Mode der installierten
 * PWA - also im einzigen Theme, in dem man die Naht auch sieht - und der
 * Kommentar in `router.js` behauptete dabei, es seien "dieselben Werte".
 *
 * Geprueft wird gegen das TOKEN, nicht gegen einen vierten hartkodierten Wert:
 * die Erwartung wird aus `tokens.css` aufgeloest, indem die `var()`-Kette von
 * `--color-bg` verfolgt wird - hell aus `:root`, dunkel aus `[data-theme=dark]`.
 */
test('the status bar colour is the page background, in both themes', () => {
  const tokens = read('../public/styles/tokens.css');

  /**
   * Custom Properties eines Selektors der Grundebene.
   *
   * „Grundebene" heisst: keine At-Kette, oder eine, die nur aus `@media screen`
   * besteht. Der Dark-Block liegt seit dem 2026-08-09 darin (Papier druckt keine
   * Bildschirmfarben), und `screen` schraenkt die Farbwelt nicht bedingt ein -
   * es nennt nur das Medium, fuer das sie ohnehin gilt. Ein
   * `prefers-contrast`-Block bliebe weiter draussen, und das ist der Sinn der
   * Einschraenkung.
   */
  const propsOf = (wanted) => {
    const map = new Map();
    for (const { selector, body, at } of eachRule(tokens)) {
      const conditional = at.some((a) => !/^@media\s+screen$/.test(a.trim()));
      if (conditional || selector !== wanted) continue;
      for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
        map.set(name, value.trim());
      }
    }
    return map;
  };

  const light = propsOf(':root');
  const dark = new Map([...light, ...propsOf('[data-theme="dark"]')]);

  /** Folgt `var(--a)` -> `var(--b)` -> `#hex`, hoechstens zehn Stufen tief. */
  const resolve = (scope, name) => {
    let value = scope.get(name);
    for (let step = 0; step < 10 && value; step += 1) {
      const ref = value.match(/^var\(\s*(--[\w-]+)\s*\)$/);
      if (!ref) break;
      value = scope.get(ref[1]);
    }
    return value?.toUpperCase();
  };

  const expected = {
    light: resolve(light, '--color-bg'),
    dark: resolve(dark, '--color-bg'),
  };

  // Reichweiten-Nachweis: loest die Kette ins Leere, prueft der Guard nichts.
  assert.match(expected.light ?? '', /^#[0-9A-F]{6}$/, '--color-bg (hell) liess sich nicht bis auf einen Hexwert aufloesen');
  assert.match(expected.dark ?? '', /^#[0-9A-F]{6}$/, '--color-bg (dunkel) liess sich nicht bis auf einen Hexwert aufloesen');
  assert.notEqual(expected.light, expected.dark, 'Hell und Dunkel loesen auf denselben Wert auf - die Dark-Quelle wurde nicht gelesen');

  const offenders = [];

  for (const file of ['../public/index.html', '../public/offline.html']) {
    const html = read(file);
    const metas = [...html.matchAll(/<meta\b[^>]*\bname=["']theme-color["'][^>]*>/g)].map((m) => m[0]);
    assert.equal(metas.length, 2, `${file}: erwartet je ein theme-color-Meta fuer hell und dunkel, gefunden ${metas.length}`);
    for (const meta of metas) {
      const value = meta.match(/\bcontent=["']([^"']+)["']/)?.[1]?.toUpperCase();
      const scheme = /prefers-color-scheme:\s*dark/.test(meta) ? 'dark' : 'light';
      if (value !== expected[scheme]) offenders.push(`${file} (${scheme}): ${value} statt ${expected[scheme]}`);
    }
  }

  const call = routerSource().match(/setThemeColor\(\s*'(#[0-9A-Fa-f]{6})'\s*,\s*'(#[0-9A-Fa-f]{6})'\s*\)/);
  assert.ok(call, 'expected shell/router/page-style.ts to set the route-independent status bar colour from two literals');
  if (call[1].toUpperCase() !== expected.light) offenders.push(`shell/router/page-style.ts (light): ${call[1]} statt ${expected.light}`);
  if (call[2].toUpperCase() !== expected.dark) offenders.push(`shell/router/page-style.ts (dark): ${call[2]} statt ${expected.dark}`);

  assert.deepEqual(
    offenders,
    [],
    'theme-color weicht von --color-bg ab. Die Statusleiste der installierten PWA sitzt\n'
    + `dann neben der Seite, die sie rahmt:\n${offenders.join('\n')}`,
  );
});

/**
 * Die Offline-Seite spricht nur Farben, die DESIGN.md kennt.
 *
 * `offline.html` laedt kein tokens.css (der Service Worker liefert sie ohne
 * Netz aus) und spiegelt deshalb ihre Token als Literale. Der Detektor liest die
 * Palette aus dem `colors:`-Kopf von DESIGN.md; fehlte dort ein Dark-Wert, meldete
 * er ihn bei jedem Lauf als Drift (R22: #47423B, #B4AEA5). Geprueft werden die
 * Deklarationen, nicht die Kommentare - dort stehen bewusst die alten Werte.
 */
test('offline.html declares only colours named in the DESIGN.md palette', () => {
  const design = read('../DESIGN.md');
  const head = design.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
  const palette = new Set([...head.matchAll(/^\s+[\w-]+:\s*"(#[0-9A-Fa-f]{6})"/gm)].map((m) => m[1].toUpperCase()));
  assert.ok(palette.size > 20, `der colors:-Kopf von DESIGN.md liess sich nicht lesen (${palette.size} Werte)`);
  const offline = withoutBlockComments(read('../public/offline.html'));
  const declared = [...offline.matchAll(/--[\w-]+\s*:\s*(#[0-9A-Fa-f]{6})\s*;/g)].map((m) => m[1].toUpperCase());
  assert.ok(declared.length >= 10, `offline.html: erwartet die gespiegelten Token, gefunden ${declared.length}`);
  const missing = [...new Set(declared.filter((hex) => !palette.has(hex)))];
  assert.deepEqual(missing, [], `offline.html deklariert Farben ausserhalb des DESIGN.md-Kopfs: ${missing.join(', ')}`);
});

/**
 * Ein Zeilenkoerper, der den ganzen Zeileninhalt umschliesst, traegt kein
 * aria-label.
 *
 * `role=button` ist per ARIA "children presentational": ein aria-label ERSETZT
 * den Inhalt, es ergaenzt ihn nicht. An `.list-row__main--interactive` haengt
 * aber genau der Inhalt, den sehende Nutzer auf einen Blick bekommen - Name,
 * Status, Faelligkeit, Betrag. Mit Label hoert ein Screenreader davon nichts
 * mehr, sondern nur "Bearbeiten, Schaltflaeche" (Critique P1, WCAG 1.3.1/4.1.2).
 * Was der Knopf TUT, kommt als sr-only Zusatz ans Ende - so machen es
 * `pantry.js` und `contacts.js`.
 *
 * Der Beschluss war einmal gefasst und `subscriptions.js` hatte ihn nicht
 * mitbekommen. Ein Guard ueber die KLASSE beendet das; eine Notiz im Kommentar
 * der einen reparierten Datei haette es nicht getan. Geprueft werden beide
 * Schreibweisen, die es im Bestand gibt: das Template-Markup und der DOM-Weg.
 *
 * Dieselbe Regel deckt die zweite Haelfte desselben Befunds ab: der Inhalt eines
 * `<button>` ist Phrasing Content, also keine `<h1>`-`<h6>`, kein `<p>`, kein
 * `<div>`. Im Abo-Modul waren im selben Umbau alle `div` zu `span` geworden -
 * `<h3>` und `<p>` blieben stehen.
 */
test('a row body that wraps the whole row carries no aria-label and no block elements', () => {
  const ROW_BODY = 'list-row__main--interactive';
  const BLOCK_IN_BUTTON = /<(h[1-6]|p|div)[\s>]/;
  /** Liest EINE Quelle: ihre Verstoesse und wie viele Zeilenkoerper je Schreibweise. */
  const scan = (/** @type {string} */ file, /** @type {string} */ src) => {
    /** @type {string[]} */
    const offenders = [];
    let markupSeen = 0;
    let domSeen = 0;

    // (a) Template-Markup: `<button ... class="... ROW_BODY ...">` bis zum
    // passenden `</button>`. Die Zaehlung der offenen `<button` haelt
    // verschachtelte Knoepfe auseinander - im Abo-Modul steht die Aktionszeile
    // direkt hinter dem Zeilenkoerper.
    for (const open of src.matchAll(/<button\b[^>]*>/g)) {
      if (!open[0].includes(ROW_BODY)) continue;
      markupSeen += 1;
      if (/\baria-label\s*=/.test(open[0])) offenders.push(`${file}: aria-label am Zeilenkoerper (Markup)`);

      let depth = 1;
      let cursor = open.index + open[0].length;
      const tags = /<button\b[^>]*>|<\/button>/g;
      tags.lastIndex = cursor;
      let tag;
      while (depth > 0 && (tag = tags.exec(src))) {
        depth += tag[0] === '</button>' ? -1 : 1;
        if (depth === 0) cursor = tag.index;
      }
      const inner = src.slice(open.index + open[0].length, cursor);
      const block = inner.match(BLOCK_IN_BUTTON);
      if (block) offenders.push(`${file}: <${block[1]}> im Zeilenkoerper (Markup) - Content-Model ist Phrasing Content`);
    }

    // (b) DOM-Weg: `x.className = '... ROW_BODY ...'`, danach dieselbe Variable
    // mit einem aria-label. Das Fenster endet an der naechsten Leerzeile mit
    // schliessender Klammer - weiter reicht keine Zeilenfabrik.
    for (const assign of src.matchAll(/(\w+)\.className\s*=\s*(['"`])([^'"`]*)\2/g)) {
      if (!assign[3].includes(ROW_BODY)) continue;
      domSeen += 1;
      const rest = src.slice(assign.index, assign.index + 3000);
      const label = new RegExp(`\\b${assign[1]}\\.(?:setAttribute\\(\\s*['"]aria-label|ariaLabel\\s*=)`);
      if (label.test(rest)) offenders.push(`${file}: aria-label am Zeilenkoerper (DOM)`);
    }
    return { offenders, markupSeen, domSeen };
  };

  /** @type {string[]} */
  const offenders = [];
  let markupSeen = 0;
  for (const file of pageSourceFiles()) {
    const found = scan(file, read(`../public/pages/${file}`).replace(/^\s*\/\/.*$/gm, ''));
    offenders.push(...found.offenders);
    markupSeen += found.markupSeen;
  }

  // Reichweiten-Nachweis: findet der Scanner keinen Zeilenkoerper, prueft er
  // nichts. Den DOM-Weg nimmt kaum noch eine Seite (sie zeichnen mit lit-html),
  // deshalb belegt ihn eine Probe und nicht der Bestand; die Probe der anderen
  // Schreibweise steht daneben, sonst deckt die eine die Blindheit der anderen zu.
  assert.ok(markupSeen >= 3, `Nur ${markupSeen} Zeilenkoerper im Template-Markup gefunden (${ROW_BODY}) - der Scanner greift nicht mehr.`);
  const dom = scan('probe', `main.className = 'list-row__main ${ROW_BODY}';\nmain.setAttribute('aria-label', name);`);
  assert.deepEqual([dom.domSeen, dom.offenders.length], [1, 1], 'der DOM-Weg erkennt ein aria-label nicht mehr');
  const markup = scan('probe', `<button class="${ROW_BODY}" aria-label="x"><p>y</p></button>`);
  assert.deepEqual([markup.markupSeen, markup.offenders.length], [1, 2], 'der Markup-Weg erkennt aria-label und Block nicht mehr');

  assert.deepEqual(
    offenders,
    [],
    'Ein Zeilenkoerper umschliesst den ganzen Zeileninhalt. Ein aria-label ersetzt ihn\n'
    + 'fuer Hilfsmittel vollstaendig, und Blockelemente stehen ausserhalb des\n'
    + `Content-Models eines <button>:\n${offenders.join('\n')}`,
  );
});

// --------------------------------------------------------------------------
// Kennzahlkarte (Block 2): EINE Bauart fuer den beschrifteten Zahlenblock.
//
// Der Befund, den dieser Guard fernhaelt: vier Familien fuer dieselbe Signatur
// (.metric-card, .health-metric-card, .housekeeping-metric, .dashboard-metric)
// hiessen viermal neu lernen, wo die Zahl steht. Wie beim Buttonform-Guard
// prueft er nicht Klassennamen, sondern die SIGNATUR im Stylesheet - eine
// Allowlist der vier Namen waere ab dem fuenften Nachbau blind gewesen
// (dieselbe Lehre wie bei Kueche und Budget: ein Guard ueber eine Namensliste
// deckt keine Regel ab, sondern N Dateien).
//
// Die Signatur eines Kennzahlkarten-Nachbaus, alle drei Merkmale im selben
// BEM-Block:
//   WERT   eine Regel mit font-size xl/2xl/3xl UND Gewicht semibold/bold
//          (oder einem <strong> im Selektor - die housekeeping-Bauart),
//   LABEL  eine Regel mit color: --color-text-secondary,
//   KARTE  die Block-Wurzel traegt eine eigene Kartenflaeche
//          (--color-surface oder --color-fill-well).
//
// Das dritte Merkmal zieht die Grenze zu den legitimen ANDEREN Formen des
// Zahl+Label-Paars: Dashboard-Widgets (die Flaeche gehoert dem geteilten
// .widget, nicht dem Block), Stat-Zeilen IN einer Karte
// (.health-overview__stat) und Rasterzellen (Kalender-Datum). Beim Bau dieses
// Guards fand die Signatur sofort zwei uebersehene Nachbauten
// (.health-adherence, .health-activity-stat) - beide sind migriert.
// --------------------------------------------------------------------------
test('wer einen beschrifteten Zahlenblock als Karte baut, nimmt .metric-card', () => {
  const files = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((name) => name.endsWith('.css'));

  // Ausnahmen mit KATEGORIE (Umkehrung einer Allowlist: geprueft werden ALLE
  // Blocks, benannt sind nur die begruendeten Ausnahmen, Neues faellt durch).
  const EXEMPT = new Map([
    ['cycle-preg', 'Ereigniskarte: die grosse Zeile ist eine Aussage ueber ein '
      + 'Ereignis („SSW 24"), kein Kennzahlensatz - Label und Wert stehen '
      + 'nicht als Paar, die Karte traegt Icon-Well und Terminzeilen'],
  ]);

  const decl = (body, prop) =>
    body.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`))?.[1]?.trim();
  const blockOf = (sel) => {
    const last = sel.split(/[\s>+~]+/).filter(Boolean).pop() || '';
    const cls = last.match(/\.([a-z][\w-]*)/)?.[1];
    return cls ? cls.split('__')[0].split('--')[0] : null;
  };

  const value = new Map(); // block -> fundstelle
  const label = new Set();
  const cardRoot = new Map();

  for (const name of files) {
    for (const { selector, body } of eachRule(read(`../public/styles/${name}`))) {
      for (const sel of selector.split(',').map((s) => s.trim())) {
        const block = blockOf(sel);
        if (!block || block === 'metric-card') continue;

        const fs = decl(body, 'font-size');
        const fw = decl(body, 'font-weight');
        const big = fs && /--text-(xl|2xl|3xl)/.test(fs);
        const heavy = (fw && /--font-weight-(semibold|bold)|\b[67]00\b/.test(fw))
          || /\bstrong\b/.test(sel);
        if (big && heavy && !value.has(block)) value.set(block, `${name}: ${sel}`);

        const col = decl(body, 'color');
        if (col && /--color-text-secondary/.test(col)) label.add(block);

        // Kartenflaeche an der Block-WURZEL: der Selektor endet auf die
        // Block-Klasse selbst (ggf. mit Modifier), nicht auf ein __Element.
        const rootLike = new RegExp(`\\.${block}(--[\\w-]+)?$`).test(sel);
        const bg = decl(body, 'background') ?? decl(body, 'background-color');
        if (rootLike && bg && /--color-(surface|fill-well)\b/.test(bg)) {
          if (!cardRoot.has(block)) cardRoot.set(block, `${name}: ${sel}`);
        }
      }
    }
  }

  const offenders = [];
  for (const [block, where] of value) {
    if (!label.has(block) || !cardRoot.has(block)) continue;
    if (EXEMPT.has(block)) continue;
    offenders.push(
      `.${block} (${where}; Flaeche: ${cardRoot.get(block)}) baut die Kennzahlkarte nach `
      + '- Zahl + Sekundaer-Label auf eigener Kartenflaeche ist .metric-card (panel.css)');
  }
  assert.deepEqual(offenders, []);

  // Der Scanner muss die Signatur der EINEN Karte selbst noch sehen, sonst ist
  // ein leerer Befund von einem blinden Scanner nicht zu unterscheiden.
  const panel = read('../public/styles/panel.css');
  assert.match(panel, /\.metric-card__value\s*\{[^}]*--text-xl/,
    'Die Wert-Signatur von .metric-card ist verschwunden - der Guard misst ins Leere.');
});

// --------------------------------------------------------------------------
// Leerzustand (Block 2): EIN Flaechen-Leerzustand, die geteilte .empty-state.
//
// Achtzehn modul-eigene Leerzustandsklassen neben der geteilten Grammatik
// waren achtzehn Gelegenheiten, ihn anders zu bauen (Karte mit Schatten,
// getoente Flaeche, horizontale Achse). Auch hier prueft der Guard die
// SIGNATUR, nicht die Namen.
//
// Die Signatur eines Flaechen-Leerzustands im Stylesheet:
//   text-align: center + Sekundaer-/Tertiaertext + spuerbarer Eigenraum
//   (padding-block ab --space-6).
//
// Ausschluesse ueber die BAUART, nicht ueber Namen:
//   - gestrichelte Kante: ein Drop-Ziel LAEDT EIN, es meldet kein Fehlen,
//   - position: absolute: ein schwebender Hinweis (Now-Linie) zentriert
//     nicht ueber einer Flaeche,
//   - Transienz-Rollenwort im Selektor (loading/status/skeleton): ein
//     Ladezustand wird gleich von Inhalt ersetzt; sein Muster ist der
//     Skeleton, nicht der Leerzustand (Rollenwort-Ansatz wie beim
//     Glass-Guard in test-budget-ui.js).
// --------------------------------------------------------------------------
test('ein Flaechen-Leerzustand ist die geteilte .empty-state', () => {
  const files = readdirSync(new URL('../public/styles/', import.meta.url))
    .filter((name) => name.endsWith('.css'));

  const EXEMPT = new Map([
    ['.document-viewer__pdf-page-error', 'Viewer-Zustand: beschreibt EINE Seite '
      + 'des angezeigten Mediums im Overlay, nicht die Flaeche der App'],
    ['.document-viewer__unsupported', 'Viewer-Zustand: das Medienformat hat '
      + 'keine Vorschau - Aussage ueber das Medium, nicht ueber fehlende Daten'],
  ]);
  const TRANSIENT = /loading|status|skeleton/;

  const decl = (body, prop) =>
    body.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`))?.[1]?.trim();
  // Erster Wert eines padding-Shorthands ist der Block-Anteil.
  const paddingBlock = (body) => {
    const raw = decl(body, 'padding-block') ?? decl(body, 'padding-top')
      ?? decl(body, 'padding');
    const step = raw?.match(/--space-(\d+)/)?.[1];
    return step ? Number(step) : 0;
  };

  const offenders = [];
  let seen = 0;
  for (const name of files) {
    for (const { selector, body } of eachRule(read(`../public/styles/${name}`))) {
      if (!/text-align:\s*center/.test(body)) continue;
      const col = decl(body, 'color');
      if (!col || !/--color-text-(secondary|tertiary)/.test(col)) continue;
      if (paddingBlock(body) < 6) continue;
      seen += 1;
      if (/\.empty-state/.test(selector)) continue;
      if (/border[^;]*dashed/.test(body)) continue;
      if (/position:\s*absolute/.test(decl(body, 'position') ?? '')) continue;
      if (TRANSIENT.test(selector)) continue;
      const key = selector.split(',')[0].trim();
      if (EXEMPT.has(key)) continue;
      offenders.push(
        `${name}: ${selector} baut den Flaechen-Leerzustand nach `
        + '- zentrierter Sekundaertext mit Eigenraum ist .empty-state (layout.css)');
    }
  }
  assert.deepEqual(offenders, []);

  // Reichweiten-Nachweis NACH der Messung: die Signatur muss die geteilte
  // Grammatik selbst und mindestens einen kategorisierten Nachbarn gesehen
  // haben, sonst misst der Scanner nichts mehr.
  assert.ok(seen >= 2,
    `Nur ${seen} Treffer der Leerzustands-Signatur im ganzen Stylesheet - der Scanner greift nicht mehr.`);
});

// --------------------------------------------------------------------------
// EIN TOAST-CONTAINER HAT GENAU EINEN NAMENSGEBER
//
// ANLASS, und er ist gemessen: `reminders.js` suchte `#toast-container`. Den gab
// es bis v0.52.15; dann teilte die Shell ihn in eine hoefliche und eine
// bestimmte Live-Region und benannte beide um. Der Sucher blieb stehen, fand
// nichts und brach still ab - fast drei Monate lang erschien keine einzige
// In-App-Erinnerung, waehrend im Quelltext alles richtig dastand.
//
// Die Antwort ist nicht „die richtige ID eintragen", sondern EIN Ort fuer den
// Namen: wer den Container anlegt und wer ihn sucht, lesen dieselbe Konstante
// (public/utils/toast-surface.ts). Dieser Guard haelt genau das - ein zweiter
// Schreiber des Namens ist der Rueckweg in denselben Bruch.
//
// Die KLASSE `.toast-container` bleibt frei: sie ist Styling und Zaehlung
// ("hoechstens drei Toasts"), kein Nachschlagen einer bestimmten Region.
// --------------------------------------------------------------------------
test('ein Toast-Container hat genau einen Namensgeber', () => {
  const OWNER = '../public/utils/toast-surface.ts';
  // Zwei Muster, weil der Bruch zwei Gestalten hat:
  //   (1) der zweite NAME - eine Region-ID, ausgeschrieben ausserhalb des
  //       Besitzers. Sie kann von seiner umbenannt weglaufen.
  //   (2) das eigene NACHSCHLAGEN - genau die Form des Bruchs von damals
  //       (`getElementById('toast-container')`). Sein Name war mit der Klasse
  //       identisch, ueber die Zeichenkette allein ist er nicht zu erkennen;
  //       erkennbar ist er an der Suche.
  const idLiteral = /['"`]toast-container-[a-z]+['"`]/;
  const ownLookup = /(?:getElementById|querySelector(?:All)?)\(\s*['"`]#?toast-container/;

  const offenders = [];
  let ownerHits = 0;
  for (const rel of walkJsFiles('../public/')) {
    const src = read(rel);
    if (rel === OWNER) { ownerHits = (src.match(new RegExp(idLiteral, 'g')) ?? []).length; continue; }
    src.split('\n').forEach((line, i) => {
      if (idLiteral.test(line)) offenders.push(`${rel}:${i + 1} schreibt den Namen einer Toast-Region selbst - er steht in ${OWNER}`);
      else if (ownLookup.test(line)) offenders.push(`${rel}:${i + 1} sucht seine Toast-Region selbst - dafuer gibt es toastSurface() in ${OWNER}`);
    });
  }

  assert.deepEqual(offenders, []);
  // Reichweiten-Nachweis: der Besitzer muss die Namen wirklich fuehren, sonst
  // prueft der Guard die Abwesenheit eines Musters, das es nirgends mehr gibt.
  assert.ok(ownerHits >= 2,
    `Nur ${ownerHits} Toast-Region-Namen in ${OWNER} - beide Dringlichkeiten gehoeren dorthin.`);
});

test('das Überlappungszeichen kommt aus einer Hand', () => {
  // DIE REGEL (Block-2-Brief, DESIGN.md „Das Überlappungszeichen"): es erscheint
  // nur, wo ohnehin ein Siegel steht, das Objekt eine Person trägt UND es mehr
  // als einen möglichen Beteiligten gibt — im Solo-Haushalt entfällt es still.
  //
  // Alle drei Bedingungen stehen in `utils/seal-pair.ts`. Wer das Markup
  // anderswo von Hand baut, hat sie nicht: er hat einen Avatar neben einem
  // Siegel, und das ist die Siegel-Inflation, die der Brief als Anti-Ziel
  // führt. Dieselbe Bauart wie die Signatur-Guards aus Block 2 — die Regel
  // hängt am Bauteil, nicht an einer Liste von Aufrufern.
  const offenders = [];
  for (const rel of walkFrontendFiles('../public/')) {
    if (rel.endsWith('utils/seal-pair.ts')) continue;
    const src = read(rel);
    for (const match of src.matchAll(/seal-pair__who/g)) {
      const line = src.slice(0, match.index).split('\n').length;
      offenders.push(`${rel.replace(/^\.\.\//, '')}:${line}`);
    }
  }

  assert.deepEqual(offenders, [],
    'Überlappungszeichen von Hand gebaut — `whoMark()`/`withWho()` aus utils/seal-pair.ts '
    + 'nehmen, sonst fehlen die Bedingungen (Person vorhanden, Haushalt > 1)');

  // Und die Gegenrichtung: der Baustein muss die Solo-Bedingung tatsächlich
  // führen. Ohne sie wäre der Guard oben eine Zusicherung über einen Ort, an
  // dem nichts geprüft wird.
  const pair = read('../public/utils/seal-pair.ts');
  assert.match(pair, /isSoloHousehold\(\)/,
    'seal-pair.js prüft den Solo-Haushalt nicht mehr — das Zeichen erschiene dort, wo es '
    + 'laut Brief still entfallen soll');
});

// ---------------------------------------------------------------------------
// DIE EINE-STIMME-REGEL (DESIGN.md, 2026-08-10)
//
// Die App hat genau eine Akzentfarbe. Die SHELL traegt sie immer; der Modulton
// traegt, was sagt, wo man ist - Siegel, modul-eigene Leisten und Segmente,
// Chips, Zeilen-Hover, Widgets.
//
// DER GUARD LEITET DAS CHROME AUS SELEKTOR-FORMEN AB, NICHT AUS EINER
// DATEILISTE. Eine Liste von Dateien deckt keine Regel ab, sondern N Dateien
// (die Lehre aus Runde 6), und sie waere beim achtzehnten Modul wieder
// unvollstaendig. Gesucht sind stattdessen zwei Bauarten, die beide
// unabhaengig vom Modul gelten:
//
//   1. SHELL-WURZELN - Elemente, die es genau einmal gibt und die auf jeder
//      Route dieselben sind (Leisten, FAB, Sheets, Overlays, Backdrop).
//   2. GETEILTE BEDIENELEMENTE - Bauteile, die in jedem Modul dasselbe tun
//      (Buttonvarianten, Umschalter, Checkbox, Fokusring).
//
// Die Ausnahme ist eine KATEGORIE, keine Selektorliste: ein Element, das die
// Herkunft eines fremden Objekts benennt, traegt dessen Ton auch in der Shell -
// das Markensiegel (--seal-accent) und das Modul-Zeichen der Sidebar-Legende
// (--item-module-accent). Beide sind namentlich Herkunftszeichen, keine
// Zustaende.
// ---------------------------------------------------------------------------
const SHELL_ROOTS = [
  '.nav-bottom', '.nav-sidebar', '.nav-item', '.page-fab', '.fab-layer',
  '.more-sheet', '.more-item', '.more-action', '.more-backdrop',
  '.search-overlay', '.modal-overlay', '.app-shell', '.app-loading', '.auth-page',
  '.changelog-release',
];
const SHARED_CONTROLS = ['.btn--', '.toggle', '.form-check', '.page-search', '.input:focus', '.form-input:focus'];
// Ein Modulton kann auch unter seinem EIGENEN Token stehen (`--module-budget`)
// statt unter dem generischen `--module-accent` - dieselbe Farbe, anderer Name.
const MODULE_TONE = /var\(\s*--(?:active-)?module-(?!accent\b)[a-z-]+|var\(\s*--(?:active-)?module-accent|var\(\s*--_?family-/;
// Herkunftszeichen: sie benennen ein fremdes Modul und duerfen dessen Ton
// tragen, auch wenn sie in der Shell haengen.
const ORIGIN_MARKS = ['--seal-accent', '--item-module-accent'];

test('die Shell traegt die Stimme, nicht den Modulton', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);
  const offenders = [];

  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    for (const { selector, body, at } of eachRule(read(`../public/styles/${file}`))) {
      if (!MODULE_TONE.test(body)) continue;
      if (ORIGIN_MARKS.some((mark) => body.includes(mark))) continue;
      // `:root`/`html` sind die TOKEN-Ebene, keine Elemente: dort werden die
      // Modultoene definiert, und eine Definition ist keine Verwendung.
      if (/^(?::root|html)\b/.test(selector.trim())) continue;

      const isShell = SHELL_ROOTS.some((root) => selector.includes(root));
      const isSharedControl = SHARED_CONTROLS.some((ctrl) => selector.includes(ctrl))
        || /--focus-ring-color/.test(body);
      if (!isShell && !isSharedControl) continue;

      // AN DER SHELL IST DER VERSTOSS DAS MITWANDERN, nicht die Farbe. Ein
      // FESTER Modulton dort ist eine Palettenwahl - er sieht in jedem Modul
      // gleich aus, was die Regel gerade verlangt (so trugen es bis R18 die
      // Backdrop-Blobs 2-4). Verboten sind die routen- bzw.
      // seitenabhaengigen Namen: --active-module-accent (Router, je Route) und
      // --module-accent (Modul-Root, je Seite). An einem GETEILTEN
      // BEDIENELEMENT ist dagegen jeder Modulton falsch, auch ein fester:
      // derselbe Knopf traegt sonst in jedem Modul eine andere Farbe.
      const followsRoute = /var\(\s*--(?:active-)?module-accent\b/.test(body);
      if (isShell && !isSharedControl && !followsRoute) continue;

      const why = isShell ? 'Shell-Wurzel' : 'geteiltes Bedienelement';
      offenders.push(`${file}${at.length ? ` [${at.join(' ')}]` : ''}: ${selector} (${why})`);
    }
  }

  assert.deepEqual(offenders, [],
    'Die Shell und geteilte Bedienelemente tragen --color-accent, nicht den Modulton '
    + '(Eine-Stimme-Regel, DESIGN.md). Der Modulton gehoert in den INHALT: Siegel, '
    + 'modul-eigene Leisten und Segmente, Chips, Zeilen-Hover, Widgets. Wer eine Herkunft '
    + 'benennt statt einen Zustand, nimmt --seal-accent bzw. --item-module-accent.\n'
    + offenders.join('\n'));
});

// ---------------------------------------------------------------------------
// DIE TAGESMARKE (Etappe E, 2026-08-19)
//
// „Heute" ist keine Modul-Aussage. Wo eine TAGESZELLE den aktuellen Tag
// markiert, traegt sie die Stimme - genau wie der Kalender es seit jeher tut
// (`.month-day--today .month-day__number`, `.week-view__day-num--today`) und
// der Datepicker (`.ydp-cal__day.is-today`).
//
// DER GUARD LIEST DIE BAUART, NICHT DEN MODULNAMEN. Gesucht ist eine Regel, die
// (a) den heutigen Tag markiert (`--today` bzw. `.is-today`) und (b) an einem
// Element haengt, dessen Klasse eine TAGESZELLE benennt - also einen exakten
// Namensabschnitt `day` fuehrt. Der Abschnittsvergleich ist der Kern: ein
// `includes('day')` faengt `birthday` mit, und die Geburtstagszeile ist der
// dokumentierte Gegenfall.
//
// ZWEI KATEGORIEN BLEIBEN AUSSEN VOR, und beide ohne Ausnahmeliste:
//
//   1. FRISTMELDUNGEN („heute faellig") - `.due-date--today`,
//      `.housekeeping-task--today`. Sie sagen nicht „das ist der heutige Tag",
//      sondern „das ist jetzt dran", und tragen deshalb die Warnfarbe. Kein
//      Namensabschnitt `day`, also nie im Trefferraum.
//   2. DIE GEBURTSTAGSZEILE - `.birthday-item--today`, `.birthday-chip--today`.
//      Dort ist der Modulton ausdruecklich richtig und im Quelltext begruendet
//      („die Zeile beantwortet wann, und der eine Tag, an dem die Antwort HEUTE
//      lautet, ist der Anlass des ganzen Moduls"), samt gemessenem Kontrast.
//      Sie sind Zeile und Chip, keine Tageszelle - die Bauart schliesst sie
//      aus, nicht eine Liste, die beim naechsten Modul wieder unvollstaendig
//      waere.
//
// Gegenprobe gefahren: mit `--module-accent` in `.cycle-cal__day.is-today`
// (dem Stand vor dieser Etappe) wird der Guard rot und benennt die Fundstelle.
// ---------------------------------------------------------------------------
const TODAY_MARKER = /(?:--today\b|\.is-today\b)/;

/** Fuehrt der Selektor irgendwo einen EXAKTEN Namensabschnitt `day`? */
function namesADayCell(selector) {
  return selector
    .split(/[\s>+~,()]+/)
    .filter((token) => token.startsWith('.'))
    .some((token) => token
      .replace(/^\./, '')
      .split(/__|--|-|\./)
      .includes('day'));
}

test('eine Tagesmarke traegt die Stimme, nicht den Modulton', () => {
  const styleDir = new URL('../public/styles/', import.meta.url);
  const offenders = [];

  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    for (const { selector, body, at } of eachRule(read(`../public/styles/${file}`))) {
      if (!TODAY_MARKER.test(selector)) continue;
      if (!namesADayCell(selector)) continue;
      if (!MODULE_TONE.test(body)) continue;
      offenders.push(`${file}${at.length ? ` [${at.join(' ')}]` : ''}: ${selector}`);
    }
  }

  assert.deepEqual(offenders, [],
    'Die Marke des heutigen Tages traegt --color-accent, nicht den Modulton. '
    + '„Heute" ist dieselbe Aussage in jedem Modul, und der Kalender beantwortet sie '
    + 'seit jeher mit der Stimme (.month-day--today, .week-view__day-num--today, '
    + '.ydp-cal__day.is-today). Wer eine Fristmeldung meint („heute faellig"), baut '
    + 'keine Tageszelle - und wer den Modulton wirklich braucht, begruendet ihn im '
    + 'Quelltext wie die Geburtstagszeile.\n'
    + offenders.join('\n'));
});

/**
 * Traegt der Selektor die Klasse `cls` als GANZES Token? `.x-reversed` ist
 * nicht `.x-reverse`, `.x__icon` ist ein anderes Element als `.x`. Ein
 * Teilstring-Vergleich hielt beide fuer dieselbe Klasse und meldete eine
 * Umfaerbung, die es nicht gibt - und ein Guard, der Fehlalarme liefert, wird
 * irgendwann weggefiltert.
 */
function selectorHasClass(selector, cls) {
  const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\.${escaped}(?![\\w-])`).test(selector);
}

test('Klassen-Leser: ganze Klassen-Tokens, keine Teilstrings (erfundene Faelle)', () => {
  const cls = 'split-activity-reverse';
  assert.equal(selectorHasClass('.split-activity-reversed', cls), false,
    'eine laengere Klasse ist eine andere Klasse');
  assert.equal(selectorHasClass('.split-activity-reverse__icon', cls), false,
    'ein BEM-Element ist ein anderes Element');
  assert.equal(selectorHasClass('.split-activity-reverse--wide', cls), false);
  assert.equal(selectorHasClass('.x-split-activity-reverse', cls), false);
  assert.equal(selectorHasClass('.split-activity-reverse', cls), true);
  assert.equal(selectorHasClass('.btn.split-activity-reverse:hover', cls), true);
  assert.equal(selectorHasClass('.list > .split-activity-reverse[data-x] .icon', cls), true);
  assert.equal(selectorHasClass('.split-activity-reverse::before', cls), true);
  assert.equal(selectorHasClass('.a, .split-activity-reverse', cls), true);
});

test('kein geteiltes Bedienelement wird unter seinem eigenen Namen umgefaerbt', () => {
  // DIE LUECKE, DIE DIE REGEL DARUEBER OFFEN LAESST, und sie ist dieselbe, an
  // der die Eine-Buttonform-Regel schon einmal blind war: ein Guard, der eine
  // KLASSE im Selektor sucht, findet nur, wer sie schon traegt. Der Knopf
  // „Aktuell" im Budget trug `.btn.btn--secondary` UND `.budget-nav__today`,
  // und die zweite Klasse faerbte ihn teal - eine geteilte Variante, umgefaerbt
  // unter einem Namen, den der Selektor-Guard nie ansieht.
  //
  // Die Antwort ist dieselbe wie dort: ueber die SIGNATUR gehen. Welche Klassen
  // ein geteiltes Bedienelement begleiten, steht im MARKUP - also wird es dort
  // gelesen und dann gegen die Stylesheets gehalten.
  const SHARED = /\b(btn--primary|btn--secondary|btn--ghost|btn--danger|btn--icon|toggle__track|form-check)\b/;
  const companions = new Map();   // Begleitklasse -> Fundstelle im Markup
  for (const rel of walkFrontendFiles('../public/')) {
    if (!/\.(?:js|ts|html)$/.test(rel)) continue;
    const src = read(rel);
    for (const m of src.matchAll(/class="([^"${}]+)"/g)) {
      const classes = m[1].trim().split(/\s+/);
      if (!classes.some((c) => SHARED.test(c))) continue;
      for (const c of classes) {
        if (SHARED.test(c) || c === 'btn' || c.startsWith('u-')) continue;
        if (!companions.has(c)) companions.set(c, rel.replace(/^\.\.\//, ''));
      }
    }
  }
  assert.ok(companions.size > 5,
    'keine Begleitklassen gefunden - der Guard liest das Markup nicht mehr richtig');

  const styleDir = new URL('../public/styles/', import.meta.url);
  const offenders = [];
  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    for (const { selector, body } of eachRule(read(`../public/styles/${file}`))) {
      if (!MODULE_TONE.test(body)) continue;
      if (ORIGIN_MARKS.some((mark) => body.includes(mark))) continue;
      // Nur die FARBE des Elements selbst zaehlt, nicht was es an Kindern oder
      // an lokalen Variablen setzt: ein Bauteil darf einem Kind-Siegel weiter
      // seinen Ton durchreichen.
      if (!/(^|[;{\s])(?:color|background|background-color|border-color)\s*:/.test(body)) continue;
      // EIN AUSGEWAEHLTES SEGMENT IST KEINE UMFAERBUNG, sondern die eine
      // Segment-Sprache der Shell (DESIGN.md „Segmented Controls"): der aktive
      // Zustand einer modul-eigenen Leiste traegt den Modulton, und zwar in
      // Aufgaben, Dokumenten, Budget und Kalender gleich. Der Verstoss ist die
      // BASIS-Farbe eines geteilten Knopfes, nicht sein Auswahl-Zustand.
      if (/--active\b|--selected\b|\[aria-pressed="true"\]|\.is-active\b/.test(selector)) continue;
      for (const [cls, where] of companions) {
        if (!selectorHasClass(selector, cls)) continue;
        offenders.push(`${file}: ${selector} faerbt ein geteiltes Bedienelement (Markup: ${where})`);
      }
    }
  }

  assert.deepEqual(offenders, [],
    'Ein Element, das eine geteilte Bedienvariante traegt, darf sie nicht unter seinem '
    + 'eigenen Klassennamen umfaerben - es traegt die Stimme (Eine-Stimme-Regel, DESIGN.md). '
    + 'Wer eine andere Farbe braucht, braucht eine andere VARIANTE, keine zweite Regel.\n'
    + offenders.join('\n'));
});

/**
 * Ein Hover gehoert zu SEINER Flaeche, nicht zur Grundflaeche.
 *
 * `--color-surface-hover` ist der Schritt von `--color-surface` aus. Ein
 * Element, das im Ruhezustand schon `--color-surface-elevated` (oder -3 /
 * -raised) traegt, landet damit im Dark auf seiner EIGENEN Farbe: beide loesen
 * dort auf `#322F2B` auf, der Hover ist unsichtbar. Gemessen an
 * `.more-sheet__search`: 1:1.
 *
 * DASS ES VORHER GING, WAR ZUFALL, und das ist der Grund fuer diesen Guard.
 * Der alte Dark-Hover sprang zwei Rampenstufen (`#403C37`) und traf so gerade
 * noch ueber die erhoehte Flaeche - waehrend er auf der Grundflaeche mit
 * 1.414:1 gegen 1.201:1 im Light deutlich zu laut war. Die Korrektur der einen
 * Zahl legte die drei Stellen frei, die vom Ueberschuss gelebt hatten. Ohne
 * diesen Guard ist die naechste solche Stelle wieder eine, die niemand sieht,
 * weil ein unsichtbarer Hover nichts kaputt macht - er tut nur nichts.
 *
 * Geprueft wird ueber `eachRule()` (nie ueber `includes()` auf zusammengehaengtem
 * CSS - ein Kommentar zaehlt sonst als Regel) und mit einem Reichweiten-Nachweis:
 * ohne ihn meldet ein Scanner, dessen Muster nicht mehr greift, fehlerfrei
 * „keine Verstoesse" ueber null gelesene Regeln. Genau das ist beim Bau dieser
 * Pruefung zweimal passiert - einmal las das CSSOM `background: var(…)` als
 * leere Kurzform, einmal lieferte `document.styleSheets` gar nichts.
 */
test('ein Hover auf erhoehter Flaeche nimmt die Stufe ueber DIESER Flaeche', () => {
  const ELEVATED_REST = /--color-surface-(?:3|elevated|raised)\b/;
  const restBg = new Map();
  const hoverOnSurface = new Map();
  let rulesRead = 0;

  const dirs = [
    new URL('../public/styles/', import.meta.url),
    new URL('../public/settings/styles/', import.meta.url),
  ];
  for (const dir of dirs) {
    let files = [];
    try { files = readdirSync(dir).filter((f) => f.endsWith('.css')); } catch { continue; }
    for (const file of files) {
      for (const { selector, body } of eachRule(readFileSync(new URL(file, dir), 'utf8'))) {
        rulesRead++;
        const bg = body.match(/background(?:-color)?\s*:([^;]*)/);
        if (!bg) continue;
        for (const raw of selector.split(',')) {
          const s = raw.trim();
          if (/:hover/.test(s)) {
            if (/--color-surface-hover\b/.test(bg[1])) {
              hoverOnSurface.set(`${file}::${s.replace(/:hover\b/g, '').trim()}`, s);
            }
          } else {
            restBg.set(`${file}::${s}`, bg[1].trim());
          }
        }
      }
    }
  }

  assert.ok(rulesRead >= 2000,
    `Reichweiten-Nachweis: nur ${rulesRead} Regeln gelesen - greift eachRule() hier noch?`);
  assert.ok(hoverOnSurface.size >= 20,
    `Reichweiten-Nachweis: nur ${hoverOnSurface.size} Hover-Regeln mit --color-surface-hover gefunden`);

  const offenders = [];
  for (const [key, selector] of hoverOnSurface) {
    const rest = restBg.get(key);
    if (rest === undefined || !ELEVATED_REST.test(rest)) continue;
    offenders.push(`${key.split('::')[0]}: "${selector}" liegt im Ruhezustand auf ${rest}, `
      + 'nimmt im Hover aber --color-surface-hover');
  }

  assert.deepEqual(offenders, [],
    'Ein Element, dessen Ruheflaeche schon erhoeht ist, braucht '
    + '--color-surface-elevated-hover. --color-surface-hover ist der Schritt von '
    + '--color-surface aus und faellt im Dark mit der erhoehten Flaeche zusammen:\n'
    + offenders.join('\n'));
});

/**
 * JEDES OVERLAY MELDET SICH AN DER ZURUECK-GESTE AN (#871).
 *
 * Der gemeldete Fehler war, dass die Zurueck-Geste ueber einem offenen Dialog
 * die SEITE wechselte und den Dialog stehen liess - im Hintergrund landete man
 * auf der Uebersicht, davor hing weiter der Termin. Auf dem Telefon ist die
 * Wischgeste von links der Zurueck-Knopf, also war das die einzige Geste, die
 * den Zustand kaputt statt kleiner machte.
 *
 * DIESE APP HAT NICHT EINEN DIALOG. Neben dem geteilten Modal-System stehen
 * neun eigene Overlays (Mehr-Blatt, Suche, Hilfe, Icon-Picker, Belegpicker,
 * Belegvorschau, Buchungspicker, Logopicker, Onboarding, Budget-Inline). Ein
 * Fix nur im Modal-System haette den gemeldeten Fall geschlossen und die
 * anderen offen gelassen - und die zehnte Stelle waere wieder eine neue.
 *
 * DIE REGEL IST DIE VOLLSTAENDIGKEIT, NICHT DIE LISTE: wer ein Overlay
 * aufmacht (`aria-modal="true"`), meldet es an. Geprueft wird je Datei, dass
 * mindestens so viele Anmeldungen wie modale Overlays darin stehen.
 *
 * WAS ER NICHT SIEHT, ausgesprochen: er zaehlt je DATEI. Ein zweites Overlay
 * in einer Datei, die schon eine Anmeldung hat, faellt ihm auf; ein Overlay,
 * das seinen `aria-modal`-Wert aus einer Variablen setzt, nicht.
 *
 * Guard-Ebene: Vollstaendigkeit (aus dem Quelltext gezaehlt).
 */
test('jedes modale Overlay meldet sich an der Zurueck-Geste an (#871)', () => {
  /* Ein Overlay AUFMACHEN heisst hier zweierlei, und die zweite Form hat der
   * Guard zuerst uebersehen:
   *   1. `aria-modal="true"` an einem selbstgebauten Kasten,
   *   2. `showModal()` an einem nativen `<dialog>`. Es traegt kein Attribut -
   *      das setzt der Browser implizit -, ist aber genauso modal und liegt in
   *      der Top-Layer sogar DARUEBER. Der Bildzuschnitt (utils/avatar-crop.ts)
   *      ist so gebaut und oeffnet ueber geteilten Modals; ohne Anmeldung nahm
   *      die Zurueck-Geste den Eintrag des Modals darunter. */
  const OPENS_OVERLAY = /aria-modal["']?\s*[,:=]\s*["']?true|\.showModal\s*\(/g;
  const REGISTERS = /\b(attachOverlay|pushOverlay)\s*\(/g;

  const offenders = [];
  let seenOverlays = 0;

  // The shared dialog is one overlay cut into parts: top-layer.ts shows it, dialog.ts registers it.
  const files = walkJsFiles('../public/');
  const dialogParts = files.filter((file) => file.includes('/components/modal/'));
  assert.ok(dialogParts.length >= 15, 'the parts of the shared dialog must be found');
  const scanned = [...routerAsOne(files.filter((file) => !dialogParts.includes(file)), read),
    ['../public/components/modal/', dialogParts.map(read).join('\n')]];
  for (const [file, text] of scanned) {
    if (file.includes('/vendor/')) continue;
    const src = withoutBlockComments(text);
    const opens = (src.match(OPENS_OVERLAY) ?? []).length;
    if (!opens) continue;
    seenOverlays += opens;
    const registers = (src.match(REGISTERS) ?? []).length;
    if (registers < opens) {
      offenders.push(`${file}: ${opens} modale Overlays, nur ${registers} Anmeldungen`);
    }
  }

  // Ohne diese Zusicherung waere der Guard gruen, sobald die Muster nicht mehr
  // greifen - eine leere Liste ist keine Zusicherung.
  assert.ok(seenOverlays >= 11,
    `Nur ${seenOverlays} modale Overlays gefunden - das Muster greift nicht mehr, `
    + 'statt nichts zu beanstanden.');

  assert.deepEqual(offenders.sort(), [],
    'Dieses Overlay faengt die Zurueck-Geste nicht ab. Sie wechselt dann die Seite '
    + 'darunter und laesst das Overlay stehen (#871) - auf dem Telefon ist das die '
    + 'Wischgeste von links, also der haeufigste Weg hinaus. Melde es mit '
    + '`attachOverlay(el, close)` aus /utils/overlay-history.ts an; `pushOverlay` '
    + `nur, wenn das Overlay einen eigenen Lebenszyklus fuehrt.\n${offenders.join('\n')}`);
});

/**
 * DIE ZAHL AM NAV-ZIEL WIRD AN EINER STELLE GEZEICHNET (#868).
 *
 * Gemeldet war, dass das Badge mit den ueberfaelligen Aufgaben nach dem
 * Anmelden fehlt. Der Grund war die Bauart: drei Module (Aufgaben,
 * Geburtstage, Inventar) bauten dasselbe Badge-DOM je einzeln nach - zwanzig
 * Zeilen, die den Icon-Wrapper nachruesten und die Zahl anhaengen - und sie
 * taten es aus IHREM Zustand heraus. Ein Modul, das nie gerendert wurde, hat
 * keinen Zustand; also gab es kein Badge. Dieselbe Bauart liess das Badge
 * auch bei jedem `rebuildNavigation()` verschwinden.
 *
 * DER GUARD SCHUETZT DIE EINE STELLE, nicht die drei Aufrufer: wer eine
 * `.nav-badge` ausserhalb von `utils/nav-badges.ts` baut, baut die Bauart
 * wieder auf, aus der der Fehler kam - und erbt weder den Icon-Wrapper noch
 * die Deckelung noch den Zugaenglichkeitsnamen.
 *
 * Guard-Ebene: Struktur (aus dem Quelltext gelesen).
 */
test('nur EINE Stelle baut die Zahl am Nav-Ziel (#868)', () => {
  const OWNER = '../public/utils/nav-badges.ts';
  const offenders = [];

  for (const file of walkJsFiles('../public/')) {
    if (file === OWNER || file.includes('/vendor/')) continue;
    const src = withoutBlockComments(read(file));
    // Ein Badge BAUEN heisst: die Klasse einem erzeugten Knoten geben.
    if (/className\s*=\s*['"]nav-badge['"]|classList\.add\(\s*['"]nav-badge['"]/.test(src)) {
      offenders.push(file);
    }
  }

  assert.deepEqual(offenders.sort(), [],
    'Diese Datei baut ihr Nav-Badge selbst. Genau daraus entstand #868: das '
    + 'Badge haengt dann am Zustand eines Moduls, das beim Anmelden noch gar '
    + 'nicht gerendert wurde, und faellt bei jedem Neuaufbau der Navigation '
    + `weg. Benutze setNavBadge() aus /utils/nav-badges.ts.\n${offenders.join('\n')}`);
});

/* ============================================================
 * PAGE COMPOSITION SYSTEM - was am Text haengt (PAGE-005, -008); der Vertrag
 * am Gezeichneten (PAGE-001 bis PAGE-015) steht in test:page-frame
 * (docs/PAGE-COMPOSITION.md)
 * ============================================================ */

const COMPOSITION_MODES = ['reading', 'data', 'dashboard', 'form', 'split', 'full'];

/**
 * WER GEPRUEFT WIRD, STEHT IN KEINER LISTE.
 *
 * Die erste Fassung dieses Blocks fuehrte eine Allowlist migrierter Seiten: nur
 * wer darin stand, wurde geprueft. Eine neue Seite waere still durchgefallen -
 * sie stand in keiner der beiden Listen, und jede Schleife begann mit
 * `if (!MIGRATED.has(name)) continue;`. Genau dieselbe Bauart hat die Codebasis
 * schon zweimal bezahlt (Kuechen-Zusammenfuehrung, Budget-Guards): eine
 * Allowlist deckt die Dateien ab, an die jemand gedacht hat, eine Regel deckt
 * das Problem ab.
 *
 * Der Geltungsbereich kommt deshalb aus `shell/router/routes.ts`. Eine Route mit
 * `requiresAuth: false` zeichnet ohne App-Shell (Login, Setup, Einladung,
 * Passwort-Reset) und kann den Vertrag nicht erfuellen; alles andere steht
 * dahinter und muss ihn erfuellen. Eine morgen angelegte Seite ist an dem Tag
 * erfasst, an dem sie eine Route bekommt.
 */
function routerPageRows() {
  const router = routerSource();
  const rows = [...router.matchAll(
    /page:\s*'\/pages\/([\w-]+)(?:\.js|\/index\.ts)'[^}]*?requiresAuth:\s*(true|false)/g)]
    .map((r) => ({ name: `${r[1]}.js`, auth: r[2] === 'true' }));
  // DER AUSDRUCK MUSS SELBST ETWAS GELESEN HABEN, bevor das Dateisystem dazu
  // kommt. Sonst kippt der Geltungsbereich beim Tod des Ausdrucks nicht auf
  // null, sondern auf ALLES: `standalone` ist leer, die Schleife unten nimmt
  // jede Datei, Login und Setup eingeschlossen, und jede `>=`-Untergrenze in
  // PAGE-000 bleibt gruen - der Nachweis haette den Fall, fuer den er
  // geschrieben wurde, nie gesehen (claude-review, zweite Runde an #995).
  if (!rows.some((r) => !r.auth)) {
    throw new Error('Der Router-Ausdruck liest keine Route mit requiresAuth: false mehr - '
      + 'hat sich die Routentabelle in public/router.ts umformatiert?');
  }
  return rows;
}

function pagesBehindAppShell() {
  const rows = routerPageRows();
  const shell = new Set(rows.filter((r) => r.auth).map((r) => r.name));
  const standalone = new Set(rows.filter((r) => !r.auth).map((r) => r.name));
  // Unterseiten ohne eigene Route (budget-stats, split-expenses ...) werden von
  // einer App-Route nachgeladen und gehoeren damit ebenfalls hinter die Shell.
  for (const entry of pageEntries()) {
    const name = `${entry.split('/')[0].replace(/\.js$/, '')}.js`;
    if (!standalone.has(name)) shell.add(name);
  }
  return [...shell].sort();
}

/** Noch nicht migriert (test/composition-pending.js); test:page-frame wird rot, wenn die Liste waechst oder eine Zeile tot ist. */
const COMPOSITION_PENDING = new Set(PENDING_PAGES.map((name) => `${name}.js`));

function compositionScope() {
  return pagesBehindAppShell().filter((name) => !COMPOSITION_PENDING.has(name));
}

/** Seiten-CSS im Geltungsbereich; Unterseiten ohne eigene Datei fallen raus. */
function compositionScopeCss() {
  return compositionScope()
    .map((name) => name.replace(/\.js$/, '.css'))
    .filter((css) => existsSync(new URL(`../public/styles/${css}`, import.meta.url)));
}

// Die geteilte Breakpoint-Skala, wie sie im Repo tatsaechlich steht: jede
// Stufe als max-width (639) und als min-width (640) - gemessen ueber alle
// public/styles/*.css, 121 Media-Queries, keine einzige daneben. Die erste
// Fassung dieses Guards fuehrte 640/768/900/1024/1440 als Skala und liess
// zusaetzlich alles unter 600 durch; damit war `@media (max-width: 637px)`,
// das eigene Beispiel der Spec, gerade NICHT gefangen.
const COMPOSITION_BREAKPOINT_SCALE = new Set([639, 640, 767, 768, 1023, 1024, 1439, 1440]);

test('PAGE-005: pages in scope avoid local page-geometry breakpoints', () => {
  let seen = 0;
  for (const file of compositionScopeCss()) {
    const css = withoutBlockComments(read(`../public/styles/${file}`));
    const widths = [...css.matchAll(/@media[^{]*?\(\s*(?:min|max)-width\s*:\s*([0-9.]+)(px|rem|em)\s*\)/g)];
    seen += widths.length;
    const odd = widths
      .filter(([, value, unit]) => unit !== 'px' || !COMPOSITION_BREAKPOINT_SCALE.has(Number(value)))
      .map(([, value, unit]) => `${value}${unit}`);
    assert.deepEqual(odd, [],
      `PAGE-005 ${file}: breakpoints off the shared scale: ${odd.join(', ')} - a page does not own its own breakpoints`);
  }
  assert.ok(seen >= 40, `PAGE-005: only ${seen} media queries seen in scope - the scan is blind`);
});

test('PAGE-008: DESIGN.md points at the composition system', () => {
  const design = read('../DESIGN.md');
  assert.match(design, /docs\/PAGE-COMPOSITION\.md/,
    'PAGE-008: DESIGN.md must link docs/PAGE-COMPOSITION.md');
  assert.ok(existsSync(new URL('../docs/PAGE-COMPOSITION.md', import.meta.url)),
    'PAGE-008: docs/PAGE-COMPOSITION.md must exist');
  assert.ok(!existsSync(new URL('../PAGE-COMPOSITION.md', import.meta.url)),
    'PAGE-008: the spec lives under docs/, not in the repository root');

  // Die Datei ist aus der Wurzel nach docs/ gezogen; jeder Link auf eine
  // Repo-Datei braucht seitdem ein `../`. Beim Umzug blieben sechs davon
  // stehen und zeigten auf docs/DESIGN.md, docs/public/... - Ziele, die es
  // nicht gibt. Aufgeloest wird von docs/ aus, so wie GitHub es tut.
  const spec = read('../docs/PAGE-COMPOSITION.md');
  const links = [...spec.matchAll(/\]\(([^)#]+?)(?:#[^)]*)?\)/g)]
    .map((m) => m[1])
    .filter((target) => !/^[a-z]+:/.test(target));
  assert.ok(links.length >= 6, `PAGE-008: only ${links.length} relative links found - the scan is blind`);
  const dead = links.filter((target) => !existsSync(new URL(`../docs/${target}`, import.meta.url)));
  assert.deepEqual(dead, [],
    `PAGE-008: links in docs/PAGE-COMPOSITION.md that do not resolve from docs/: ${dead.join(', ')}`);
});

/**
 * PAGE-016: wer das Mass konsumiert, steht in den Stylesheets - jede Regel mit
 * `max-width: ... --page-measure` nennt ihre Klassen selbst. Klasse -> Regel.
 */
function page016Consumers() {
  const styleDir = new URL('../public/styles/', import.meta.url);
  const consumers = new Map();
  for (const file of readdirSync(styleDir).filter((f) => f.endsWith('.css'))) {
    for (const { selector, body } of eachRule(read(`../public/styles/${file}`))) {
      if (!/max-width\s*:[^;]*--page-measure/.test(body)) continue;
      for (const fragment of selector.split(',')) {
        // Nur das letzte Compound zaehlt: `.app-page :is(.a, .b)` kappt .a und
        // .b, nicht jede Seite. Das :is() zerfaellt am Komma in seine Glieder.
        const subject = fragment.trim().split(/\s*[>+~]\s*|\s+/).pop();
        for (const cls of subject.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
          consumers.set(cls[1], `${file}: ${selector.replace(/\s+/g, ' ').trim().slice(0, 80)}`);
        }
      }
    }
  }
  return consumers;
}

/**
 * PAGE-016: die benannten Ausnahmen - je Eintrag EIN Kopf, die Seiten, die ihn
 * tragen, und die Konsumenten, die er freistellt. Kein Muster: eine Seite, die
 * hier nicht steht, oder ein anderer Konsument bleibt rot.
 *
 * DER KUECHENKOPF ENDET BEWUSST AN DER KUECHEN-LEISTE (Re-Critique 2026-09-27,
 * D3): `page-toolbar--in-group` gehoert der Leiste darueber, und die
 * angedockte Primaeraktion springt beim Tabwechsel nicht. Rezepte und Vorrat
 * tragen darunter ihre Zeilen (`.row-carrier`) im Lesemass. Der Leser sah das
 * erst, als die Seiten die Klasse als Markup schrieben (je PR 2c, vorher
 * `className`). Eine weitere Seite kommt erst hinzu, wenn der Leser sie rot
 * misst - nicht vorab.
 */
const PAGE016_EXCEPTIONS = [
  {
    header: 'page-toolbar--in-group',
    pages: ['recipes.js', 'pantry.js'],
    consumers: ['row-carrier'],
    why: 'D3: der Kuechenkopf endet an der Kuechen-Leiste',
  },
  // Die Gruppe um dieselben Zeilen (Gruppenkopf + `.row-carrier`) traegt dasselbe Lesemass; Rezepte haben keine.
  {
    header: 'page-toolbar--in-group',
    pages: ['pantry.js'],
    consumers: ['list-group'],
    why: 'D3: wie oben, die Produktgruppe des Vorrats',
  },
];

/**
 * PAGE-016 fuer EINE Seite: `measured` sagt, ob ihr Kopf voll durchlaeuft,
 * `hits` nennt jeden Konsumenten, den sie trotzdem ins Mass setzt.
 * @param {string} name Seitendatei, wie compositionScope() sie nennt
 * @param {string} rawSrc ihr Quelltext
 * @param {Map<string, string>} consumers page016Consumers()
 * @param {typeof PAGE016_EXCEPTIONS} exceptions
 */
function page016Findings(name, rawSrc, consumers, exceptions = PAGE016_EXCEPTIONS) {
  const src = withoutBlockComments(withoutHtmlComments(rawSrc));
  const mode = COMPOSITION_MODES.find((m) =>
    new RegExp(`app-page--${m}|data-composition="${m}"|mode:\\s*'${m}'`).test(src));
  if (!mode || mode === 'full' || mode === 'split') return { measured: false, hits: [] };
  // pageHeaderFrame(): the lit twin of renderPageHeader (utils/page-frame.ts), same default.
  const ownHeader = /page-toolbar/.test(src) || /renderPageHeader\(|pageHeaderFrame\(/.test(src);
  // Ohne eigenen Kopf ist die Datei ein Panel; PAGE-015 bindet es an den Kopf
  // seiner Seite.
  if (!ownHeader) return { measured: false, hits: [] };
  const narrow = /page-toolbar--narrow/.test(src)
    || (/renderPageHeader\(|pageHeaderFrame\(/.test(src) && !/narrow:\s*false/.test(src));
  if (narrow) return { measured: false, hits: [] };
  const freed = new Set(exceptions
    .filter((e) => e.pages.includes(name) && src.includes(e.header))
    .flatMap((e) => e.consumers));
  const hits = [];
  for (const [cls, rule] of consumers) {
    if (freed.has(cls)) continue;
    if (new RegExp(`class="[^"]*(?<![\\w-])${cls}(?![\\w-])`).test(src)) {
      hits.push(`PAGE-016 ${name}: mode ${mode} caps .${cls} (${rule}) at the measure while the header runs `
        + 'full width - either narrow the header (page-toolbar--narrow) so the measure is visible '
        + 'from the top, or declare full/split so nothing on this page is capped');
    }
  }
  return { measured: true, hits };
}

test('PAGE-016: a page whose header runs full width puts nothing on the measure', () => {
  // Codex, siebte Runde an #995: schedule stand auf `data` (960px), sein Kopf
  // laeuft aber ohne --narrow voll durch, und vom Inhalt nahm nur das
  // Kennzahlenband der Statistik das Mass - es endete bei 960, Filterkarte und
  // Ergebniskarten daneben bei voller Breite (auf main war nichts gekappt).
  // Ein Mass, das der Kopf nicht zeigt, sieht man an genau den Elementen, die
  // es zufaellig konsumieren. Notes (Runde eins) und Subscriptions (Runde
  // zwei) waren derselbe Fall; beim dritten Mal wird es eine Regel: entweder
  // der Kopf traegt das Mass (--narrow, oder der Helfer mit seinem Default),
  // oder die Seite ist full/split - dann ist das Mass 100% und nichts kappt.
  //
  // WER DAS MASS KONSUMIERT, STEHT IN DEN STYLESHEETS, nicht hier: jede Regel
  // mit `max-width: ... --page-measure` nennt ihre Klassen selbst. Der Guard
  // liest sie, damit ein neuer Konsument automatisch mitzaehlt.
  const consumers = page016Consumers();
  for (const known of ['page-measure', 'list-rows', 'metric-grid', 'row-carrier']) {
    assert.ok(consumers.has(known), `PAGE-016: ${known} is not read as a consumer - the stylesheet scan is blind`);
  }
  assert.ok(consumers.size >= 10, `PAGE-016: only ${consumers.size} consumers found - the stylesheet scan is blind`);

  let measuredWithFullHeader = 0;
  for (const name of compositionScope()) {
    const { measured, hits } = page016Findings(name, read(`../public/pages/${name}`), consumers);
    if (measured) measuredWithFullHeader += 1;
    assert.deepEqual(hits, [], hits[0]);
  }
  // Der Zweig existiert nur, solange es Seiten mit Mass und durchlaufendem Kopf
  // gibt (health, dashboard); verschwinden sie, ist der Guard leer und sagt es.
  assert.ok(measuredWithFullHeader >= 1,
    'PAGE-016: no measured page with a full-width header left - drop this guard or its scope changed');
});

test('PAGE-016: die Ausnahme des Kuechenkopfs stellt am Vorrat nur Gruppe und Zeilen frei (Gegenprobe)', () => {
  const consumers = page016Consumers();
  const pantry = read('../public/pages/pantry.js');
  const caps = (/** @type {string[]} */ hits) => hits.map((h) => h.match(/caps \.([\w-]+) /)?.[1]).sort();
  // Ohne die Ausnahmen rot, genau an Gruppe und Zeilen; mit ihnen gruen.
  assert.deepEqual(caps(page016Findings('pantry.js', pantry, consumers, []).hits), ['list-group', 'row-carrier']);
  assert.deepEqual(page016Findings('pantry.js', pantry, consumers).hits, []);
  // Sie haengen an der Seite, am Konsumenten und am Kuechenkopf, nicht am Muster.
  assert.deepEqual(caps(page016Findings('notes.js', pantry, consumers).hits), ['list-group', 'row-carrier']);
  assert.deepEqual(caps(page016Findings('recipes.js', pantry, consumers).hits), ['list-group'], 'Rezepte tragen keine Gruppe');
  assert.deepEqual(caps(page016Findings('pantry.js', `${pantry}\nconst x = '<div class="list-rows"></div>';`, consumers).hits), ['list-rows']);
  assert.deepEqual(caps(page016Findings('pantry.js', pantry.replaceAll('page-toolbar--in-group', 'page-toolbar--x'), consumers).hits), ['list-group', 'row-carrier']);
});

test('PAGE-016: die Ausnahme des Kuechenkopfs gilt nur fuer ihre Seiten und ihren Konsumenten (Gegenprobe)', () => {
  const consumers = page016Consumers();
  const recipes = read('../public/pages/recipes.js');
  const carrier = (/** @type {string[]} */ hits) => hits.some((h) => h.includes('caps .row-carrier '));
  // Ohne die Ausnahme ist die Rezeptseite rot - genau an ihren Zeilen.
  const ohne = page016Findings('recipes.js', recipes, consumers, []);
  assert.equal(ohne.measured, true, 'die Rezeptseite misst mit durchlaufendem Kopf');
  assert.ok(carrier(ohne.hits), 'ohne Ausnahme faengt PAGE-016 .row-carrier der Rezepte');
  // Mit ihr gruen.
  assert.deepEqual(page016Findings('recipes.js', recipes, consumers).hits, [], 'mit der Ausnahme gruen');
  // Dieselbe Quelle als andere Seite: die Ausnahme haengt an der Seite, nicht am Muster.
  assert.ok(carrier(page016Findings('notes.js', recipes, consumers).hits),
    '.row-carrier an notes.js bleibt rot, auch mit Kuechenkopf');
  // Ein anderer Konsument auf der Rezeptseite: die Ausnahme stellt nur .row-carrier frei.
  const mehr = page016Findings('recipes.js', `${recipes}\nconst x = '<div class="list-rows"></div>';`, consumers);
  assert.ok(mehr.hits.some((h) => h.includes('caps .list-rows ')), 'ein anderer Konsument bleibt rot');
  // Ohne den Kuechenkopf gilt die Ausnahme nicht.
  const ohneKopf = page016Findings('recipes.js', recipes.replaceAll('page-toolbar--in-group', 'page-toolbar--x'), consumers);
  assert.ok(carrier(ohneKopf.hits), 'ohne page-toolbar--in-group keine Ausnahme');
});

/* ============================================================
 * DIE BREITENREGEL - PAGE-017 ... PAGE-019 (DESIGN.md, "Die Breitenregel")
 *
 * Drei Regime, jede Seite in genau einem: Lesemass, Liste + Detail, Flaeche.
 * Die Messmatrix vom 2026-09-26 fand drei Breiten ohne Regel (720, 960,
 * 1124-1156px); die Tabelle in DESIGN.md ist seitdem die Zuordnung, und diese
 * Guards halten Tabelle und Code beieinander.
 * ============================================================ */

const WIDTH_REGIMES = ['Lesemass', 'Liste + Detail', 'Flaeche'];

/** Die Zuordnungstabelle aus DESIGN.md: Datei -> Regime. */
function widthRegimeTable() {
  const design = read('../DESIGN.md');
  const start = design.indexOf('### Die Breitenregel');
  assert.ok(start >= 0, 'DESIGN.md: Abschnitt "### Die Breitenregel" fehlt');
  const end = design.indexOf('\n## ', start);
  const section = design.slice(start, end < 0 ? undefined : end);
  const rows = [...section.matchAll(/^\|\s*`([\w-]+\.js)`[^|]*\|\s*([^|]+?)\s*\|/gm)]
    .map((m) => ({ file: m[1], regime: m[2] }));
  return { section, rows };
}

/** Deklarierte Kompositionsmodi einer Seitenquelle (Bauart PAGE-001). */
function declaredCompositionModes(src) {
  const found = COMPOSITION_MODES.filter((mode) =>
    new RegExp(`app-page--${mode}(?![\\w-])|data-composition="${mode}"|mode:\\s*'${mode}'`).test(src));
  if (/page-measure--narrow/.test(src) && !found.includes('reading')) found.push('reading');
  return found;
}

const usesListDetail = (src) => /app-page--list-detail/.test(src)
  && /from\s+'\/utils\/master-detail\.(?:js|ts)'/.test(src);

/**
 * Liste + Detail mit eigener Shell statt Baustein. Die Einstellungen (R10, S3)
 * sind Router-Routen je Blatt mit Dirty-Guard und Soft-Update; der Baustein
 * schreibt pushState am Router vorbei. Sie stehen deshalb im Regime, aber mit
 * eigenem Container - der muss an derselben Schwelle umschalten (PAGE-019).
 * Die Liste schrumpft nur: haengt eine Seite den Baustein ein, faellt sie raus.
 */
const OWN_LIST_DETAIL_SHELL = new Map([
  ['settings.js', { css: 'settings-shell.css', container: 'settings-surface' }],
]);

test('PAGE-017: jede Seite steht in genau einem der drei Breitenregime', () => {
  const { section, rows } = widthRegimeTable();
  // Die drei Namen sind die Regel - ein viertes Regime in der Tabelle waere
  // genau die Drift, gegen die sie steht.
  for (const regime of WIDTH_REGIMES) {
    assert.ok(section.includes(`**${regime}**`), `DESIGN.md: Regime "${regime}" ist nicht definiert`);
  }
  assert.ok(rows.length >= 20, `DESIGN.md: nur ${rows.length} Zeilen gelesen - der Tabellenausdruck ist blind`);
  for (const { file, regime } of rows) {
    assert.ok(WIDTH_REGIMES.includes(regime),
      `PAGE-017 ${file}: "${regime}" ist keines der drei Regime (${WIDTH_REGIMES.join(', ')})`);
  }
  // Vollstaendig in BEIDE Richtungen: jede Seite hinter der Shell hat eine
  // Zeile (eine neue Seite faellt am Tag ihrer Route auf), und keine Zeile
  // zeigt auf eine Datei, die es nicht gibt.
  const scope = pagesBehindAppShell();
  const byFile = new Map();
  for (const row of rows) {
    assert.ok(!byFile.has(row.file), `PAGE-017 ${row.file}: steht zweimal in der Tabelle`);
    byFile.set(row.file, row.regime);
  }
  for (const name of scope) {
    assert.ok(byFile.has(name), `PAGE-017 ${name}: fehlt in der Breitenregel-Tabelle (DESIGN.md) - welches Regime?`);
  }
  for (const file of byFile.keys()) {
    assert.ok(scope.includes(file), `PAGE-017 ${file}: steht in der Tabelle, ist aber keine Seite hinter der Shell`);
  }

  for (const name of OWN_LIST_DETAIL_SHELL.keys()) {
    assert.equal(byFile.get(name), 'Liste + Detail',
      `PAGE-017 ${name}: steht als eigene Liste-+-Detail-Shell in der Ausnahmeliste, aber nicht im Regime`);
  }
  for (const name of scope) {
    const regime = byFile.get(name);
    const src = withoutBlockComments(withoutHtmlComments(read(`../public/pages/${name}`)));
    const modes = declaredCompositionModes(src);
    const pendingComposition = COMPOSITION_PENDING.has(name);
    if (regime === 'Lesemass') {
      assert.ok(!/app-page--list-detail/.test(src),
        `PAGE-017 ${name}: steht als Lesemass in der Tabelle, traegt aber den Liste-+-Detail-Baustein`);
      if (!pendingComposition) {
        assert.ok(modes.some((m) => m === 'reading' || m === 'form'),
          `PAGE-017 ${name}: Lesemass verlangt reading/form, deklariert ist ${modes.join(',') || 'nichts'}`);
      }
    } else if (regime === 'Liste + Detail' && OWN_LIST_DETAIL_SHELL.has(name)) {
      const { css, container } = OWN_LIST_DETAIL_SHELL.get(name);
      assert.ok(!usesListDetail(src),
        `PAGE-017 ${name}: haengt den Baustein ein - aus OWN_LIST_DETAIL_SHELL streichen`);
      assert.match(read(`../public/styles/${css}`), new RegExp(`@container\\s+${container}\\s*\\(min-width:`),
        `PAGE-017 ${name}: eigene Liste-+-Detail-Shell ohne @container ${container} in ${css}`);
    } else if (regime === 'Liste + Detail') {
      assert.ok(usesListDetail(src) || modes.includes('split'),
        `PAGE-017 ${name}: Liste + Detail verlangt .app-page--list-detail plus utils/master-detail.ts (oder split)`);
    } else {
      assert.ok(!/app-page--list-detail/.test(src),
        `PAGE-017 ${name}: steht als Flaeche in der Tabelle, traegt aber den Liste-+-Detail-Baustein`);
    }
  }
});

test('PAGE-018: keine Kernseite fuehrt das abgeschaffte 960er-Mass (data)', () => {
  // `data` (--layout-content) war das vierte Regime: Haushaltshilfe und
  // Inventar liessen damit bei 1440px 228px leer, ohne dass die Flaeche etwas
  // trug. Fuer Erweiterungs-Manifeste bleibt die Klasse (PAGE-012), fuer
  // Kernseiten nicht.
  let seen = 0;
  for (const name of pagesBehindAppShell()) {
    const src = withoutBlockComments(withoutHtmlComments(read(`../public/pages/${name}`)));
    seen += 1;
    assert.ok(!declaredCompositionModes(src).includes('data'),
      `PAGE-018 ${name}: deklariert data (960px) - Lesemass, Liste + Detail oder Flaeche (DESIGN.md, Breitenregel)`);
  }
  assert.ok(seen >= 20, `PAGE-018: nur ${seen} Seiten gelesen - der Geltungsbereich ist blind`);
});

test('PAGE-019: der Liste-+-Detail-Baustein misst die Modulflaeche an der Schwelle aus tokens.css', () => {
  const tokens = read('../public/styles/tokens.css');
  const layout = read('../public/styles/layout.css');
  const rem = (name) => {
    const m = tokens.match(new RegExp(`${name}:\\s*([0-9.]+)rem`));
    assert.ok(m, `tokens.css: ${name} fehlt oder steht nicht in rem`);
    return Number(m[1]);
  };
  const threshold = rem('--layout-split-threshold');
  const listMin = rem('--layout-list-min') * 16;
  const listMax = rem('--layout-list-max') * 16;
  // Die Listenbahn liegt im Lesemass-Band der Entscheidung (420-520px): breit
  // genug fuer zweizeilige Zeilen, schmal genug, dass das Detail liest.
  assert.ok(listMin >= 420 && listMax <= 520 && listMin < listMax,
    `PAGE-019: Listenbahn ${listMin}-${listMax}px liegt nicht in 420-520px`);

  // Die zweite Stufe (Re-Critique 2026-10-17): sobald der Baustein auf seinem
  // Deckel steht (Content-Spalte + 2 Desktop-Gutter), nimmt die Liste
  // --layout-list-wide. Die Zahl der Abfrage ist genau dieser Deckel.
  const capPx = Number(tokens.match(/--content-max-width:\s*([0-9]+)px/)[1])
    + 2 * Number(tokens.match(/--space-8:\s*([0-9]+)px/)[1]);
  assert.match(tokens, /:root[\s\S]*@media[^{]*\{[^}]*--page-gutter:\s*var\(--space-8\)/, 'der Desktop-Gutter ist --space-8');
  const capRem = capPx / 16;
  const listWide = rem('--layout-list-wide') * 16;
  assert.ok(listWide > listMax && listWide <= 720, `PAGE-019: --layout-list-wide ${listWide}px muss zwischen Listenbahn und Lesemass liegen`);
  let wideGrid = null;
  let containerRule = null;
  let hiddenOutside = false;
  let shownInside = false;
  let gridInside = null;
  for (const { selector, body, at } of eachRule(layout)) {
    const sel = selector.trim();
    const chain = at.join(' ');
    if (sel === '.app-page--list-detail' && !chain) containerRule = body;
    if (sel === '.split-view__detail' && !chain && /display\s*:\s*none/.test(body)) hiddenOutside = true;
    if (!/@container\s+module-surface/.test(chain)) continue;
    const width = chain.match(/min-width:\s*([0-9.]+)rem/);
    assert.ok(width, `PAGE-019: @container module-surface ohne min-width in rem (${chain})`);
    if (Number(width[1]) === capRem) {
      assert.equal(sel, '.split-view', `PAGE-019: die Deckel-Stufe ${capRem}rem traegt nur die Listenbahn`);
      wideGrid = body;
      continue;
    }
    assert.equal(Number(width[1]), threshold,
      `PAGE-019: Schwelle in layout.css ${width[1]}rem, tokens.css --layout-split-threshold ${threshold}rem - `
      + '@container kann keine Variable lesen, beide Stellen muessen gleich stehen');
    if (sel === '.split-view__detail' && /display\s*:\s*flex/.test(body)) shownInside = true;
    if (sel === '.split-view') gridInside = body;
  }
  // Jede weitere Split-Abfrage (Modul-CSS nur im Split, eigene Shells aus
  // OWN_LIST_DETAIL_SHELL) steht an derselben Zahl: eine Stelle, die bei einem
  // Schwellenwechsel stehen bliebe, schaltete ihr Modul an einer anderen
  // Breite um als den Baustein - Liste und Detail kaemen auseinander.
  const splitContainers = ['module-surface', ...[...OWN_LIST_DETAIL_SHELL.values()].map((entry) => entry.container)];
  const splitQuery = new RegExp(`@container\\s+(${splitContainers.join('|')})\\s*\\(min-width:\\s*([0-9.]+)(\\w+)\\)`, 'g');
  let splitQueries = 0;
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((name) => name.endsWith('.css'))) {
    for (const m of read(`../public/styles/${file}`).matchAll(splitQuery)) {
      if (file === 'layout.css' && m[1] === 'module-surface' && `${m[2]}${m[3]}` === `${capRem}rem`) continue;
      splitQueries += 1;
      assert.equal(`${m[2]}${m[3]}`, `${threshold}rem`,
        `PAGE-019: ${file} schaltet @container ${m[1]} bei ${m[2]}${m[3]}, tokens.css --layout-split-threshold steht bei ${threshold}rem`);
    }
  }
  assert.ok(splitQueries >= 3, `PAGE-019: nur ${splitQueries} Split-Abfragen gefunden - der Scan ist blind`);
  // Die Navigationslisten im Split (Einstellungen, Gesundheit) teilen EINE
  // Breite aus tokens.css - zwei Schreibweisen derselben 320px liefen sonst
  // beim ersten Nachjustieren auseinander.
  assert.match(tokens, /--layout-nav-list:\s*[0-9.]+rem/, 'tokens.css: --layout-nav-list fehlt');
  assert.match(settingsStyles(), /--settings-list-width:\s*var\(--layout-nav-list\)/,
    'PAGE-019: die Einstellungs-Liste nimmt --layout-nav-list');
  assert.match(read('../public/styles/health.css'), /\.health-split\s*\{\s*grid-template-columns:\s*var\(--layout-nav-list\)/,
    'PAGE-019: die Gesundheits-Liste nimmt --layout-nav-list');
  assert.ok(containerRule && /container\s*:\s*module-surface\s*\/\s*inline-size/.test(containerRule),
    'PAGE-019: .app-page--list-detail muss der benannte Container module-surface sein - die Abfrage misst die Seitenwurzel');
  assert.ok(hiddenOutside, 'PAGE-019: unter der Schwelle muss die Detailspalte fehlen (display: none)');
  assert.ok(shownInside, 'PAGE-019: ab der Schwelle muss die Detailspalte stehen');
  assert.ok(gridInside && /--layout-list-min/.test(gridInside) && /--layout-list-max/.test(gridInside),
    'PAGE-019: die Listenbahn muss aus --layout-list-min/-max kommen, nicht aus einer Zahl');
  // Die Spalten fluchten mit dem Kopf: der zieht seinen Inhalt per
  // --page-inline-pad auf die Content-Spalte, also endet der Baustein an
  // derselben Spalte plus den Guttern, die Liste und Detail selbst polstern.
  // Ohne Deckel lief er bei 1920 voll (Liste 178px links vom Siegel).
  assert.match(gridInside,
    /max-inline-size:\s*calc\(\s*var\(--content-max-width\)\s*\+\s*2\s*\*\s*var\(--page-gutter\)\s*\)/,
    'PAGE-019: .split-view muss ab der Schwelle auf --content-max-width + 2 Gutter gedeckelt sein (Fluchtlinie Kopf)');
  assert.match(gridInside, /margin-inline:\s*auto/,
    'PAGE-019: der gedeckelte Baustein steht mittig wie die Content-Spalte des Kopfs');
  assert.ok(wideGrid && /grid-template-columns:\s*var\(--layout-list-wide\)\s+minmax\(0,\s*1fr\)/.test(wideGrid),
    `PAGE-019: ab ${capRem}rem (Deckel) nimmt die Liste --layout-list-wide - sonst kuerzt sie bei 1920, waehrend daneben Platz steht`);
  // Tablet unter der Schwelle: die Liste steht auf der Breite ihres Kopfs.
  const tablet = [...eachRule(layout)].find(({ selector, at }) => selector.trim() === '.app-page--list-detail > *'
    && at.join(' ').includes('(min-width: 640px) and (max-width: 1023px)'));
  assert.ok(tablet && /--page-measure:\s*100%/.test(tablet.body), 'PAGE-019: am Tablet laeuft die Liste so breit wie ihr Kopf');
});

// Re-Critique 2026-10-17 (A2): in einer Gruppe mit nur einer Zeile blendete
// list-row.css den Sortiergriff per `display: none` aus, tasks.css nahm dort
// seine Spalte weg - Menge, Avatare und Mehr-Knopf standen in der Einzelzeile
// um die Griffbreite weiter rechts (Einkauf 390: x 314 statt 276, Aufgaben
// 324 statt 282). Der Griff bleibt unsichtbar stehen, die Spalte bleibt.
test('Zeilen: der Griff der Einzelzeile haelt seinen Platz, die Bedienzone springt nicht', () => {
  const listRow = [...eachRule(read('../public/styles/list-row.css'))]
    .find(({ selector, at }) => !at.length && selector.includes('.row-carrier > .swipe-row:only-child .list-row__drag'));
  assert.ok(listRow, 'die Einzelzeilen-Regel des Griffs fehlt');
  assert.match(listRow.body, /visibility:\s*hidden/, 'unsichtbar, nicht entfernt');
  assert.doesNotMatch(listRow.body, /display:\s*none/, 'display: none nimmt der Bedienzone die Breite');
  const tasks = read('../public/styles/tasks.css');
  assert.doesNotMatch(tasks, /\.swipe-row:not\(:only-child\) \.task-card__main:has\(> \.list-row__drag\)/,
    'die Griffspalte der Aufgabenzeile gilt auch in der Einzelzeile');
  assert.match(tasks, /\.task-card__main:has\(> \.list-row__drag\) \{\s*grid-template-columns: auto minmax\(0, 1fr\) auto auto;/);
});

test('PAGE-020: eine Aussenkante je Modul - kein Reiter schaltet das Mass oder den Kopf um', () => {
  // Critique R16 (2026-10-05): Haushaltshilfe gab NUR der Uebersicht das breite
  // Mass (`[data-tab="dashboard"] { --page-measure }`), Belohnungen gab NUR im
  // Katalog dem Kopf die volle Kante (`.rewards-toolbar--wide`). Kopf und
  // angedockter Primaerknopf sprangen beim Reiterwechsel um bis zu 431px. Das
  // Mass steht an der Seite und gilt fuer alle ihre Reiter (DESIGN.md,
  // Breitenregel); die Liste haelt ihr Lesemass im Spaltenraster.
  let declarations = 0;
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url)).filter((name) => name.endsWith('.css'))) {
    for (const { selector, body } of eachRule(read(`../public/styles/${file}`))) {
      if (!/--page-measure\s*:/.test(body)) continue;
      declarations += 1;
      assert.ok(!/\[data-tab\b/.test(selector),
        `PAGE-020 ${file}: "${selector.trim()}" setzt --page-measure je Reiter - die Kante des Moduls springt`);
      assert.ok(!/toolbar--[\w-]+/.test(selector),
        `PAGE-020 ${file}: "${selector.trim()}" setzt --page-measure an einem Kopf-Modifier - der Kopf folgt der Seite, nicht dem Reiter`);
    }
  }
  assert.ok(declarations >= 8, `PAGE-020: nur ${declarations} --page-measure-Deklarationen gelesen - der Scan ist blind`);

  // Wer das Spaltenraster benutzt, macht die Seitenwurzel zum Container und
  // fuehrt ein Mass, an dem der Kopf enden kann.
  const layout = read('../public/styles/layout.css');
  let root = null;
  let twoTracks = null;
  for (const { selector, body, at } of eachRule(layout)) {
    const sel = selector.trim();
    if (sel === '.app-page--columns' && !at.length) root = body;
    if (sel === '.page-columns' && at.some((a) => /@container\s+module-surface/.test(a))) twoTracks = body;
  }
  assert.ok(root && /container\s*:\s*module-surface\s*\/\s*inline-size/.test(root),
    'PAGE-020: .app-page--columns muss der Container module-surface sein - die Spalten messen die Modulflaeche');
  assert.ok(twoTracks && /var\(--layout-reading\)/.test(twoTracks) && /var\(--layout-rail-min\)/.test(twoTracks),
    'PAGE-020: ab der Schwelle fuehrt .page-columns die Liste auf --layout-reading und die Seitenspalte ab --layout-rail-min');
  let users = 0;
  for (const name of pagesBehindAppShell()) {
    const src = withoutBlockComments(withoutHtmlComments(read(`../public/pages/${name}`)));
    // pageColumnsFrame(): der geteilte lit-html-Zwilling (utils/page-columns-frame.ts).
    if (!/renderPageColumns\(|pageColumnsFrame\(/.test(src)) continue;
    users += 1;
    assert.match(src, /app-page--columns/,
      `PAGE-020 ${name}: nutzt renderPageColumns() ohne app-page--columns an der Wurzel - die Spalten haben keinen Container`);
    assert.ok(declaredCompositionModes(src).includes('dashboard'),
      `PAGE-020 ${name}: das Spaltenraster verlangt das breite Mass (dashboard) - im Lesemass endete der Kopf an der Liste`);
    assert.doesNotMatch(src, /classList\.toggle\('[\w-]*toolbar--[\w-]+'/,
      `PAGE-020 ${name}: schaltet einen Kopf-Modifier um - der Kopf steht in jedem Reiter an derselben Kante`);
  }
  assert.ok(users >= 3, `PAGE-020: nur ${users} Seiten mit Spaltenraster gefunden - Belohnungen, Entsorgung und Haushaltshilfe sollten es sein`);
});

test('Gesundheit: die letzten Vitalwerte ueberspannen die Spalten der Uebersicht', () => {
  // Critique R16 (2026-10-05): als eine Karte der Multicolumn-Masonry stand sie
  // in EINER Spalte - 300px innen, das Kachelraster braucht fuer zwei Spalten
  // 308 (2 x 150 + Abstand). Neun Kacheln untereinander, 930px hoch, daneben
  // 640px leer. Als Band ueber alle Spalten traegt sie vier bis fuenf Kacheln
  // je Zeile.
  const health = healthSource();
  // Seit R16 ist ihr Titel zugleich der Weg zu allen Werten (fuenfter Parameter).
  // R24 (G5 P2-7): am Telefon heisst sie „Zuletzt gemessen" - Teilname und Weg bleiben.
  assert.match(health, /overviewCard\('activity', phone \? 'health\.overview\.vitals\.recentTitle' : 'health\.overview\.vitals\.title',\s*overviewVitalsMarkup\(\), 'vitals', \{ action: 'ov-go-vitals' \}\)/,
    'die Vitalwerte-Karte traegt ihren Teilnamen - an ihm haengt die Spannweite');
  const css = read('../public/styles/health.css');
  const span = [...eachRule(css)].find(({ selector, at }) => selector.trim() === '.health-overview__card--vitals' && !at.length);
  assert.match(span?.body ?? '', /column-span:\s*all/, 'die Karte ueberspannt alle Spalten der Masonry');
  const masonry = [...eachRule(css)].find(({ selector, at }) => selector.trim() === '.health-overview__grid' && !at.length);
  assert.match(masonry?.body ?? '', /column-width:/, 'die Uebersicht ist weiter eine Multicolumn-Masonry - nur dort wirkt column-span');
});

test('PAGE-010: full-bleed is an explicit --bleed declaration', () => {
  const layout = read('../public/styles/layout.css');
  assert.match(layout, /\.page-section--bleed\s*\{[\s\S]*?padding-inline:\s*var\(--page-inline-pad\)/,
    'PAGE-010: bleed primitive must use --page-inline-pad');
  const helpers = read('../public/utils/page-layout.ts');
  assert.match(helpers, /page-section--bleed/,
    'PAGE-010: helpers must emit bleed class');
});

/**
 * KEINE SEITE IST DIE REFERENZ.
 *
 * Die erste Fassung markierte `/birthdays` im Produktionsmarkup als
 * `data-composition-reference="true"` und pruefte genau diese eine Seite streng.
 * Das war ein Testhaken, der im ausgelieferten HTML stand: er kostete jeden
 * Besucher ein Attribut und sagte ueber die anderen dreissig Seiten nichts. Die
 * Strenge steckt jetzt in PAGE-001 bis PAGE-006 ueber den ganzen
 * Geltungsbereich; dieser Test haelt nur den Weg zurueck zu.
 */
test('PAGE-012: the router applies what an extension manifest declares', () => {
  // `page.composition` und `page.width` werden serverseitig geprueft
  // (test-modules.js) und in MODULES.md als Vertrag versprochen. Ein Vertrag,
  // den der Router nicht anwendet, ist ein Feld ohne Wirkung: `data` saehe aus
  // wie `reading`, `wide` wie gar nichts. Codex fand genau das an #995 - die
  // Erklaerung kam bis zur Admin-Liste und nicht bis zur Seite.
  const router = withoutBlockComments(routerSource());
  const mount = router.slice(router.indexOf('function mountExtensionPage('));
  assert.ok(mount.length > 0, 'PAGE-012: shell/router/render-page.ts must mount an extension page root');
  const body = mount.slice(0, mount.indexOf('\n}\n'));
  assert.match(body, /page\.composition/, 'PAGE-012: the mount reads page.composition');
  assert.match(body, /COMPOSITION_MODES\.includes\(/, 'PAGE-012: an unknown mode falls back instead of leaking into a class');
  assert.match(body, /app-page app-page--\$\{mode\}/, 'PAGE-012: the root carries the mode class');
  assert.match(body, /dataset\.composition = mode/, 'PAGE-012: the root carries data-composition');
  assert.match(body, /dataset\.pageWidth/, 'PAGE-012: page.width lands on the root');
  // ... und der Renderpfad benutzt die Wurzel, nicht den nackten Wrapper.
  assert.match(router, /mountExtensionPage\(pageWrapper, route\.thirdPartyModule\)/,
    'PAGE-012: the extension render path must mount through the composition root');
  assert.match(router, /page: \{ \.\.\.route\.thirdPartyModule\.page \}/,
    'PAGE-012: the module learns its declared page via context.page');

  // `page.width` hat ein Gegenstueck im CSS, sonst ist die Breite die naechste
  // Erklaerung ohne Wirkung; und sie greift NUR in gemessenen Modi.
  const layout = read('../public/styles/layout.css');
  for (const [width, token] of [['reading', 'reading'], ['content', 'content'], ['wide', 'wide']]) {
    const rule = new RegExp(`\\[data-page-width="${width}"\\]\\s*\\{[^}]*--page-measure:\\s*var\\(--layout-${token}\\)`);
    assert.match(layout, rule, `PAGE-012: layout.css maps page.width=${width} to --layout-${token}`);
  }
  const widthRules = [...layout.matchAll(/^[^{]*\[data-page-width=[^{]*\{/gm)].map((m) => m[0]);
  assert.ok(widthRules.length >= 3, 'PAGE-012: three width rules expected');
  for (const sel of widthRules) {
    assert.doesNotMatch(sel, /app-page--(?:full|split)/,
      `PAGE-012: a width must not cap a page that owns its width: ${sel.trim()}`);
    assert.match(sel, /app-page--reading/, `PAGE-012: width rules are scoped to measured modes: ${sel.trim()}`);
  }
});

test('PAGE composition: no page marks itself as the reference implementation', () => {
  const offenders = walkJsFiles('../public/')
    .filter((file) => /data-composition-reference/.test(read(file)));
  assert.deepEqual(offenders, [],
    'Ein Kompositions-Marker ist zurueck im Produktionsmarkup. Die Zusicherung '
    + 'gehoert in den Guard, nicht ins ausgelieferte HTML.');
});

test('PAGE composition: birthdays stays free of page geometry in module CSS', () => {
  const src = read('../public/pages/birthdays.js');
  const css = withoutBlockComments(read('../public/styles/birthdays.css'));
  // Seit Buendel B (#3260) zeichnet die Schale mit den lit-Zwillingen der
  // Helfer (utils/page-frame.ts, Paritaet: test:page-frame).
  assert.match(src, /from ['"]\/utils\/page-(?:layout\.js|frame\.ts)['"]/,
    'birthdays.js must import the page-layout helpers or their lit twins');
  for (const [name, twin] of [
    ['renderAppPage', 'appPageFrame'],
    ['renderPageHeader', 'pageHeaderFrame'],
    ['renderPageTitle', 'pageTitleFrame'],
    ['renderPageActions', 'pageActionsFrame'],
    ['renderPageBody', 'pageBodyFrame'],
    // `renderPageSection` trug nur den Dauerhinweis ueber der Liste; der ist
    // mit R16 entfallen (er steht im Dialog). Die Liste ist die eine Sektion.
    ['renderListSection', 'listSectionFrame'],
  ]) {
    assert.match(src, new RegExp(`${name}|${twin}`), `birthdays.js must call ${name} or ${twin}`);
  }
  assert.match(src, /mode:\s*'reading'/, 'birthdays.js must declare reading mode');
  assert.match(src, /legacyAlias:\s*false/,
    'birthdays.js must omit the .page-measure--narrow compat alias');
  assert.doesNotMatch(src, /measured:|page-toolbar__rail/,
    'birthdays.js header has no rail element and no measured option (sixth round of #995)');
  assert.doesNotMatch(src, /page-measure--narrow/,
    'birthdays.js must not reintroduce page-measure--narrow');
  // Module CSS owns accent/list chrome only - no page geometry.
  for (const rule of eachRule(css)) {
    if (!/\.birthdays-page\b/.test(rule.selector)) continue;
    assert.doesNotMatch(rule.body, /max-width\s*:/,
      `birthdays.css must not set page max-width on ${rule.selector}`);
    assert.doesNotMatch(rule.body, /margin-inline\s*:\s*var\(--page-inline-pad\)/,
      `birthdays.css must not own page gutters on ${rule.selector}`);
  }
  assert.doesNotMatch(css, /\.birthdays-hint\s*\{[^}]*margin-inline\s*:\s*var\(--page-inline-pad\)/,
    'hint gutter must come from .app-page__body, not birthdays.css');
  assert.doesNotMatch(css, /\.birthdays-list\s*\{[^}]*margin-inline\s*:\s*var\(--page-inline-pad\)/,
    'list gutter must come from composition body, not birthdays.css');
});

test('PAGE composition: there is no toolbar rail element anywhere under public/', () => {
  // Bis zur sechsten Runde an #995 stand hier das Gegenteil: "measured toolbar
  // rail exists in layout.css". Der Helper baute fuer `measured` ohne `narrow`
  // einen `.page-toolbar__rail` um die Slots, layout.css hatte die Regeln dazu,
  // die Doku nannte die Kombination - und jeder, der sie nahm, verlor Siegel
  // und Dock-Titel (PAGE-007b). Rail und Modifier sind weg. Taucht einer der
  // beiden Namen wieder auf, ist das der Wrapper auf dem Rueckweg, und dann
  // muessen ZUERST head-seal.ts, collapsing-header.ts und typography.css den Titel auch als Enkel finden.
  const styleDir = new URL('../public/styles/', import.meta.url);
  const files = [
    ...readdirSync(styleDir).filter((f) => f.endsWith('.css')).map((f) => `../public/styles/${f}`),
    ...walkFrontendFiles('../public/').filter((f) => !f.includes('/vendor/')),
  ];
  let seen = 0;
  for (const file of files) {
    seen++;
    const src = read(file);
    const hit = src.match(/page-toolbar__rail|page-toolbar--measured/);
    const line = hit ? src.slice(0, hit.index).split('\n').length : 0;
    assert.ok(!hit,
      `${file}:${line}: "${hit?.[0]}" - the toolbar rail element is gone; the header slots are direct children (sixth round of #995)`);
  }
  assert.ok(seen > 100, `PAGE composition: only ${seen} files scanned for the rail - the walk is broken`);
  const layout = read('../public/styles/layout.css');
  assert.match(layout, /\.app-page--reading\s*>\s*\.app-page__body/,
    'reading body must own page-inline-pad gutters');
});

// --------------------------------------------------------------------------
// SYMBOLAUSWAHL: die Scroll-Klasse der CSS trifft den Wrapper des Dialogs
//
// Gefunden auf einem echten Mobilgeraet (Schichtplan v3, Symbol-Feld): die CSS
// setzte `display:flex; flex-direction:column; max-height:inherit;
// min-height:0` auf `.icon-picker__form`, das erzeugte Markup in
// buildDialog() (public/components/icon-picker.ts) baut aber einen Wrapper
// mit der Klasse `.icon-picker__body`. Ohne Treffer griff die Flex/Scroll-
// Kette nie: das Ergebnis-Raster wuchs auf seine natuerliche Hoehe statt zu
// scrollen, und die Fusszeile (Loeschen/Abbrechen) landete unterhalb des
// `max-height`+`overflow:hidden` des Dialogs - auf kurzen Viewports komplett
// abgeschnitten und unerreichbar. Betraf alle drei Verwendungsstellen
// (Schnellzugriffe, Kalender, Schichtplan) gleichermassen, seit #873 - auf
// dem Desktop blieb genug Raum, dass es nie auffiel.
// --------------------------------------------------------------------------
test('die Scroll-Klasse der Symbolauswahl-CSS trifft einen wirklich erzeugten Wrapper', () => {
  const js = read('../public/components/icon-picker.ts');
  const css = read('../public/styles/icon-picker.css');

  const wrapperMatch = /<div class="(icon-picker__\w+)">/.exec(js);
  assert.ok(wrapperMatch, 'buildDialog() baut keinen icon-picker__*-Wrapper mehr - Guard veraltet');
  const wrapperClass = wrapperMatch[1];

  assert.ok(css.includes(`.${wrapperClass} {`),
    `Die CSS setzt keine Regel fuer ".${wrapperClass}" - genau der Wrapper, den `
    + 'buildDialog() tatsaechlich erzeugt. Ohne eine Regel hier bekommt der Dialog keinen '
    + 'Flex-Kontext, das Ergebnis-Raster scrollt nicht und die Fusszeile (Loeschen/'
    + 'Abbrechen) kann vom `overflow: hidden` des <dialog> abgeschnitten werden - auf '
    + 'kurzen Viewports unerreichbar.');

  const rule = new RegExp(`\\.${wrapperClass}\\s*\\{[^}]*\\}`).exec(css)[0];
  for (const prop of ['display: flex', 'flex-direction: column', 'min-height: 0']) {
    assert.ok(rule.includes(prop),
      `.${wrapperClass} traegt kein "${prop}" - ohne das gibt der Wrapper seine Hoehe `
      + 'nicht an .icon-picker__results weiter, das Raster scrollt dann nicht.');
  }
});

/**
 * Das Seitenmenue am Desktop hat einen greifbaren Scrollbalken (#970).
 *
 * Die Regel ist nicht "irgendwo steht scrollbar-width": sie haengt an der
 * BREITE. Bis v2.64.1 stand `scrollbar-width: none` samt verstecktem
 * `::-webkit-scrollbar` ausgerechnet in `@media (min-width: 1024px)` - also
 * genau dort, wo mit der Maus gezogen wird und keine Wischgeste einspringt.
 * Der Fade darunter beantwortet eine andere Frage ("ist da noch mehr?") und
 * ersetzt keinen Griff.
 *
 * Geprueft wird deshalb der Zustand IN der Desktop-Query, nicht das Vorkommen
 * einer Zeichenfolge in der Datei - `scrollbar-width: none` am Telefon bliebe
 * richtig und darf diesen Guard nicht ausloesen.
 */
test('Seitenmenue: der Scrollbalken ist am Desktop sichtbar (#970)', () => {
  const layout = read('../public/styles/layout.css');
  const desktop = (rule) => rule.at.some((a) => /min-width:\s*1024px/.test(a));

  let itemsRule = null;
  const versteckt = [];
  for (const rule of eachRule(layout)) {
    if (!desktop(rule)) continue;
    const sel = rule.selector.trim();
    if (sel === '.nav-sidebar__items') itemsRule = rule;
    if (!/\.nav-sidebar__items/.test(sel)) continue;
    if (/scrollbar-width:\s*none/.test(rule.body)) versteckt.push(`${sel} { scrollbar-width: none }`);
    if (/::-webkit-scrollbar\b/.test(sel) && /display:\s*none/.test(rule.body)) {
      versteckt.push(`${sel} { display: none }`);
    }
  }

  assert.ok(itemsRule,
    '.nav-sidebar__items nicht in @media (min-width: 1024px) gefunden - Guard misst nichts');
  assert.deepEqual(versteckt, [],
    `Der Balken ist am Desktop wieder versteckt: ${versteckt.join(', ')} - `
    + 'mit Maus ist er das Bedienelement, der Fade ist nur eine Andeutung (#970)');
  assert.match(itemsRule.body, /scrollbar-width:\s*thin/,
    '.nav-sidebar__items braucht am Desktop einen schmalen, sichtbaren Balken');
  assert.match(itemsRule.body, /scrollbar-color:/,
    'ohne scrollbar-color nimmt der Balken die Systemfarbe statt der Token-Farbe');
  assert.doesNotMatch(itemsRule.body, /#[0-9a-fA-F]{3,8}\b|\brgba?\(/,
    'Farbwerte kommen aus tokens.css, nicht als Literal');
});

/* DIE SEITENLEISTE ZEIGT JEDES MODUL OHNE SCROLLEN (Critique 2026-09-26, P1-2).
 *
 * Gemessen vorher: auf 1440x900 brauchte die Modulliste 750px und sah 580 -
 * Geburtstage, Gesundheit und Budget lagen unter der Falz, auf 1280x800 rund
 * 270px. Die Ursache war der Rahmen, nicht die Liste: eine eigene Zeile fuer
 * den Einklapp-Knopf (40), eine fuer die Suche (40), ein Fuss mit Hilfe,
 * Aenderungen und Abmelden (104), 40px-Zeilen und 27px-Sektionslabels.
 *
 * Der Guard rechnet die Hoehe aus DENSELBEN Werten, aus denen der Browser sie
 * rechnet (tokens.css und die Regeln in layout.css), fuer die 15 Module des
 * Standardhaushalts - vier Sektionen, die Uebersicht ohne Label. Ein Fenster
 * ist 800px hoch; die Rechnung ist gegen den Browser nachgemessen (771px bei
 * 1280x800 im Pane, 2026-09-26). Aendert jemand eine Zeile, ein Label oder den
 * Rahmen, stimmt die Summe nicht mehr, und der Guard sagt, um wie viel.
 */
test('SHELL: die Seitenleiste fasst 15 Module ohne Scrollen auf 800px Fensterhoehe', () => {
  const tokens = read('../public/styles/tokens.css');
  const layout = read('../public/styles/layout.css');
  const tok = (name) => {
    const m = tokens.match(new RegExp(`^\\s*${name}:\\s*([^;]+);`, 'm'));
    assert.ok(m, `tokens.css: ${name} fehlt`);
    const v = m[1].trim();
    if (/^var\(/.test(v)) return tok(v.match(/var\((--[\w-]+)\)/)[1]);
    if (/rem$/.test(v)) return parseFloat(v) * 16;
    if (/px$/.test(v)) return parseFloat(v);
    return parseFloat(v);
  };
  const val = (expr) => {
    const e = String(expr).trim();
    if (e === '0') return 0;
    const v = e.match(/^var\((--[\w-]+)\)$/);
    if (v) return tok(v[1]);
    if (/^[0-9.]+px$/.test(e)) return parseFloat(e);
    assert.fail(`Seitenleisten-Rechnung: "${e}" ist weder Token noch px - der Guard kennt nur var(--x) und Npx`);
  };
  const rule = (selector, inMedia = true) => {
    for (const r of eachRule(layout)) {
      if (r.selector.trim() === selector && (!inMedia || r.at.some((a) => /min-width:\s*1024px/.test(a)))) return r.body;
    }
    assert.fail(`layout.css: Regel ${selector} nicht gefunden`);
  };
  const prop = (body, name) => {
    const m = body.match(new RegExp(`(?:^|[;{\\s])${name}\\s*:\\s*([^;]+);`));
    assert.ok(m, `Seitenleisten-Rechnung: ${name} fehlt`);
    return m[1].trim();
  };
  const box = (shorthand) => {
    const parts = shorthand.split(/\s+(?![^(]*\))/).map(val);
    const [top, right = top, bottom = top] = parts;
    return { top, right, bottom };
  };

  const row = val(prop(rule('.nav-sidebar .nav-item'), 'min-height'));
  const labelPad = box(prop(rule('.nav-section-label', false), 'padding'));
  const label = tok('--text-xs') * tok('--line-height-tight') + labelPad.top + labelPad.bottom;
  const gap = val(prop(rule('.nav-sidebar__items'), 'gap'));
  const groupGap = val(prop(rule('.nav-sidebar__group', false), 'gap'));
  const itemsPad = box(prop(rule('.nav-sidebar__items'), 'padding'));
  const sidebarPad = box(prop(rule('.nav-sidebar'), 'padding'));
  const logo = rule('.nav-sidebar__logo');
  const pinned = rule('.nav-sidebar > .nav-item--pinned-end');
  const account = rule('.nav-sidebar__account');
  const accountRow = val(prop(rule('.nav-sidebar .nav-item.nav-sidebar__account-trigger'), 'min-height'));

  // 15 Ziele: Uebersicht allein, dann vier Gruppen (Label + 14 Zeilen).
  // Gruppenluecken: je Zeile eine hinter dem Label; zwischen den fuenf
  // Kindern des Containers vier.
  const list = 15 * row + 4 * label + 14 * groupGap + 4 * gap + itemsPad.bottom;
  // Seit R18 schwebt die Leiste: oben und unten steht ihr Abstand zur
  // Fensterkante, dazu ihre Kante rundum (2 x 1px) - das geht von den 800px ab.
  const sidebar = rule('.nav-sidebar');
  const floatGap = val(prop(sidebar, 'top')) + val(prop(sidebar, 'bottom'));
  assert.match(prop(sidebar, 'border'), /^var\(--space-px\) solid /, 'die Kante der Tafel ist 1px rundum');
  const frame = floatGap + 2 * tok('--space-px')
    + sidebarPad.top + sidebarPad.bottom
    + val(prop(logo, 'height')) + val(prop(logo, 'margin-bottom'))
    + row + val(prop(pinned, 'margin-top'))
    + val(prop(account, 'padding-top')) + val(prop(account, 'margin-top')) + 1 + accountRow;
  const total = list + frame;
  assert.ok(total <= 800,
    `Seitenleiste: ${Math.round(list)}px Module + ${Math.round(frame)}px Rahmen = ${Math.round(total)}px - `
    + `auf 1280x800 fehlen ${Math.round(total - 800)}px, Budget und Gesundheit rutschen unter die Falz`);
  assert.ok(row >= 24, `Seitenleiste: ${row}px Zeilen unterschreiten WCAG 2.5.8 (24px)`);

  // KURZE FENSTER (Nav-Polish 2026-10-15): auf 1024x768 brauchte die Liste
  // 614px und sah 584 - Budget lag hinter dem Fade. Eine Container-Abfrage an
  // der Tafel verdichtet Labels und Polster; dieselbe Rechnung mit ihren
  // Werten muss auf 768px aufgehen, und ihre Schwelle muss einem 800px hohen
  // Fenster entsprechen (die Abfrage liest die Inhaltshoehe der Tafel).
  const shortAt = layout.match(/@container nav-sidebar \(max-height:\s*(\d+)px\)/);
  assert.ok(shortAt, 'layout.css: @container nav-sidebar (max-height: ...) fehlt - auf 1024x768 scrollt die Modulliste');
  assert.match(prop(sidebar, 'container'), /^nav-sidebar \/ size$/, '.nav-sidebar ist kein Groessen-Container');
  const contentAt800 = 800 - floatGap - 2 * tok('--space-px') - sidebarPad.top - sidebarPad.bottom;
  assert.equal(Number(shortAt[1]), contentAt800,
    `Kurzfenster-Schwelle ${shortAt[1]}px entspricht nicht 800px Fensterhoehe (${contentAt800}px Inhalt)`);
  const shortRule = (selector) => {
    for (const r of eachRule(layout)) {
      if (r.selector.trim() === selector && r.at.some((a) => /@container nav-sidebar/.test(a))) return r.body;
    }
    assert.fail(`layout.css: Regel ${selector} fehlt in @container nav-sidebar - auf 1024x768 scrollt die Modulliste`);
  };
  const pair = (shorthand) => {
    const [a, b = a] = shorthand.split(/\s+(?![^(]*\))/).map(val);
    return { top: a, bottom: b };
  };
  const shortLabelPad = pair(prop(shortRule('.nav-section-label'), 'padding-block'));
  const shortLabel = tok('--text-xs') * tok('--line-height-tight') + shortLabelPad.top + shortLabelPad.bottom;
  const shortList = 15 * row + 4 * shortLabel + 14 * groupGap + 4 * gap
    + val(prop(shortRule('.nav-sidebar__items'), 'padding-bottom'));
  const shortFrame = frame
    - val(prop(logo, 'margin-bottom')) + val(prop(shortRule('.nav-sidebar__logo'), 'margin-bottom'));
  const shortTotal = shortList + shortFrame;
  assert.ok(shortTotal <= 768,
    `Seitenleiste kurz: ${Math.round(shortList)}px Module + ${Math.round(shortFrame)}px Rahmen = `
    + `${Math.round(shortTotal)}px - auf 1024x768 fehlen ${Math.round(shortTotal - 768)}px`);
  // Die Abfrage wirkt nur, wenn sie in der Kaskade NACH den Basisregeln steht
  // (gleiche Spezifitaet; `.nav-section-label` steht ausserhalb jeder Media-Query).
  assert.ok(shortAt.index > layout.indexOf('\n.nav-section-label {'),
    'die Kurzfenster-Abfrage steht vor .nav-section-label und wird ueberschrieben');

  // Der Rahmen hat keine Zeilen mehr fuer Werkzeuge und Fuss-Aktionen: Suche
  // und Einklappen stehen IN der Logo-Zeile, Hilfe/Aenderungen/Abmelden im
  // Konto-Menue. Ein Rueckbau in eigene Zeilen waere die alte Rechnung.
  const router = routerSource();
  const shell = router.slice(router.indexOf('function sidebarLogoEl('), router.indexOf('const main = document.createElement(\'main\')'));
  assert.ok(shell.length > 1000, 'sidebarLogoEl nicht gefunden - der Guard ist blind');
  assert.doesNotMatch(shell, /nav-sidebar__footer-actions/, 'die Fussleiste mit Hilfe/Aenderungen/Abmelden ist zurueck');
  assert.match(shell, /sidebarLogoActions\.appendChild\(sidebarToggle\)/, 'Einklappen steht nicht in der Logo-Zeile');
  assert.match(shell, /sidebarLogoActions\.appendChild\(sidebarSearch\)/, 'die Suche steht nicht in der Logo-Zeile');
  assert.match(shell, /installPopoverMenus\(sidebar\)/, 'das Konto-Menue braucht die geteilte Menue-Bedienung');
  const accountEl = router.slice(router.indexOf('function sidebarAccountEl('), router.indexOf('function syncSidebarAccount('));
  for (const action of ['help', 'changelog', 'logout']) {
    assert.match(accountEl, new RegExp(`item\\('${action}'`), `Konto-Menue ohne Eintrag ${action}`);
  }
  assert.match(accountEl, /setAttribute\('role', 'menu'\)/);
  assert.match(accountEl, /setAttribute\('popovertarget', 'nav-account-menu'\)/);
});

/* DIE ZEILEN STEHEN EINGEKLAPPT DORT, WO SIE AUSGEKLAPPT STEHEN (Nav-Polish
 * 2026-10-15). Eingeklappt stapelte die Logo-Zeile (102 statt 44px) und die
 * Sektionslabels fielen auf null Hoehe; beim Hover-Ausklappen sprangen die
 * Zeilen (Uebersicht y=127 -> 69), und der Zeiger lag auf einer anderen Zeile.
 * Keine Regel unter `html.sidebar-collapsed` darf deshalb die Hoehe der
 * Logo-Zeile oder eines Sektionslabels anfassen - weder direkt noch ueber
 * Polster, Anzeige oder Stapelrichtung. */
test('SHELL: eingeklappt behalten Logo-Zeile und Sektionslabels ihre Hoehe', () => {
  const layout = read('../public/styles/layout.css');
  const HEIGHT = /(?:^|[;{\s])(height|min-height|max-height|padding|padding-block|padding-top|padding-bottom|display|flex-direction|line-height|font-size)\s*:/;
  const findings = [];
  let seen = 0;
  for (const r of eachRule(layout)) {
    for (const sel of r.selector.split(',').map((s) => s.trim())) {
      if (!/sidebar-collapsed/.test(sel)) continue;
      if (!/\.(nav-sidebar__logo|nav-section-label)$/.test(sel)) continue;
      seen += 1;
      const hit = r.body.match(HEIGHT);
      if (hit) findings.push(`${sel} { ${hit[1]} }`);
    }
  }
  assert.ok(seen > 0, 'keine Eingeklappt-Regel fuer Logo-Zeile oder Sektionslabel gefunden - Guard misst nichts');
  assert.deepEqual(findings, [], `eingeklappt aendert sich die Hoehe, die Zeilen springen beim Ausklappen:\n${findings.join('\n')}`);

  // Das Badge steht in der ausgeklappten Leiste am Zeilenende, eingeklappt an der Mulde.
  const badge = [...eachRule(layout)].find((r) => r.selector.trim()
    === 'html:not(.sidebar-collapsed) .nav-sidebar .nav-item__icon-wrap > .nav-badge');
  assert.ok(badge, 'kein Zeilenende-Badge fuer die ausgeklappte Leiste');
  assert.match(badge.body, /position:\s*static/);
  assert.match(badge.body, /margin-inline-start:\s*auto/);
});

// ---------------------------------------------------------------------------
// Seiten-Lebenszyklus (#976, #977): der Router vergibt je Seitenaufbau ein
// Signal und bricht es beim Routenwechsel ab; das Dashboard haengt ALLES an
// das Signal des eigenen Aufbaus. Browser-gekoppelt, deshalb Textguards -
// die Bruecke selbst ist in test-page-lifecycle.js nach Verhalten geprueft.
// ---------------------------------------------------------------------------

test('router: ein AbortController je Seitenaufbau, abgebrochen vor dem naechsten render(), Signal im Kontext (#976)', () => {
  const router = withoutBlockComments(routerSource());
  const renderPage = router.slice(router.indexOf('async function renderPage('));
  assert.ok(renderPage.length > 100, 'renderPage() nicht gefunden');
  // R20: mit festem Grund (PAGE_LEFT, shell/router/scroll-ports.ts) - derselbe Abbruch an derselben Stelle.
  const abortAt = renderPage.indexOf('_pageController?.abort(PAGE_LEFT);');
  const createAt = renderPage.indexOf('_pageController = new AbortController();');
  const renderAt = renderPage.indexOf('module.render(target, context)');
  assert.ok(abortAt > 0 && createAt > abortAt && renderAt > createAt,
    'renderPage() muss den vorigen Controller abbrechen und einen neuen anlegen, BEVOR es render() ruft');
  // Beide Kontext-Fassungen tragen das Signal - Kernseiten und Erweiterungen.
  assert.match(renderPage, /\{ user: routerState\.currentUser, signal: _pageController\.signal \}/,
    'Kern-Kontext ohne Router-Signal');
  assert.match(renderPage, /\{ user: routerState\.currentUser, page: \{ \.\.\.route\.thirdPartyModule\.page \}, signal: _pageController\.signal \}/,
    'Erweiterungs-Kontext ohne Router-Signal');
});

test('dashboard: Timer und Listener haengen am Signal des eigenen Aufbaus, nicht am Modul-Feld (#976/#977)', () => {
  const dashboard = withoutBlockComments(overviewBuildSource());
  assert.match(dashboard, /import \{ createPageController \} from '\/utils\/page-lifecycle\.(?:js|ts)'/);
  const render = dashboard.slice(dashboard.indexOf('export async function render('));
  assert.match(render, /signal: routeSignal = null/, 'render() nimmt das Router-Signal aus dem Kontext');
  assert.match(render, /(?:const )?controller = createPageController\(routeSignal\);/);
  assert.match(render, /(?:const |\()\{ signal \} = controller\)?;/);
  // Kein Listener und kein Timer-Abbau darf auf das Modul-Feld zeigen: ein
  // ueberholter Aufbau registrierte sich sonst am Controller des neueren.
  assert.doesNotMatch(render, /_fabController\.signal/,
    'render() verdrahtet ueber `signal` (lokal), nicht ueber `_fabController.signal`');
  // Der Neuaufbau ist seit #1588 ein Block: nach dem synchronen Teil holt er
  // den FAB in die Shell-Ebene (window.yuvomi.replacePageFab, gemessen in
  // test:dashboard-surface-browser). Das Signal reicht er unveraendert weiter.
  assert.match(render, /(?:const )?rerender = \(\) => \{\s*const done = render\(container, \{ user, signal: routeSignal \}\);/,
    'ein Neuaufbau reicht das Router-Signal weiter, sonst ueberlebt er das Verlassen der Seite');
  // Der Engpass fuer verspaetete Antworten (#977) und die Pruefungen hinter den
  // awaits, die selbst zeichnen.
  const rebuild = render.slice(render.indexOf('function rebuildDashboard(cfg) {'), render.indexOf('function rebuildDashboard(cfg) {') + 400);
  // Zwischen Kopf und Pruefung duerfen nur Zeilenkommentare stehen.
  assert.match(rebuild, /function rebuildDashboard\(cfg\) \{\n(?:\s*\/\/[^\n]*\n)*\s*if \(signal\.aborted\) return;/,
    'rebuildDashboard() prueft als Erstes, ob dieser Aufbau noch gilt');
  for (const fn of ['async function refreshDashboardData(', 'doAutoRefresh = async () =>', 'doWeatherRefresh = async () =>']) {
    const at = render.indexOf(fn);
    assert.ok(at > 0, `${fn} nicht gefunden`);
    const body = render.slice(at, at + 1200);
    assert.match(body, /await [\s\S]*?if \(signal\.aborted\) return;/, `${fn}: nach dem await fehlt die Pruefung`);
  }
  // Sieben Stellen: nach der ersten Antwortrunde, nach der gefilterten
  // Nachfrage, nach den Slice-Nachladungen, im Engpass rebuildDashboard() und
  // in den drei Pfaden, die von sich aus neu zeichnen (stiller Refresh,
  // Wetter-Auto-Refresh, Wetter-Knopf).
  assert.ok((render.match(/if \(signal\.aborted\) return;/g) ?? []).length >= 7,
    'die Pruefung steht hinter jedem await des Hauptflusses und in jedem Pfad, der selbst zeichnet');
});

/**
 * Wie diese Datei das Schliessen des Dialogs NENNT.
 *
 * Vier Seiten importieren `closeModal as closeSharedModal` - ein Guard, der auf
 * den Originalnamen prueft, sieht ihren gesamten Schliess-und-Rendern-Weg nicht
 * (Review zu #1070). Der Alias steht im Import und ist von dort ablesbar.
 */
/**
 * Fassaden, die den Dialog schliessen, ohne aus `modal.js` zu kommen.
 *
 * `closeDetailView()` in `components/detail-view/index.ts` delegiert an `closeModal()`
 * (dort am Ende von `closeDetailView`), und `task-detail` importiert es -
 * fuer den Guard sah dieser Weg nach gar keinem Schliessen aus (Review zu
 * #1070).
 *
 * NAMENTLICH und nicht per Heuristik: "jede exportierte Funktion, die
 * `closeModal(` ruft" liefert gemessen 11 Namen, davon 9 falsche - darunter
 * `openModal` und `openDetailView`, weil ein Oeffner das vorige Modal schliesst.
 * Ein Guard, der Oeffnen fuer Schliessen haelt, urteilt ueber die falsche
 * Stelle. Die Liste haelt der Ratchet weiter unten vollstaendig.
 */
const SCHLIESS_FASSADEN = ['closeDetailView'];

/**
 * Dialoge, die ihr Ergebnis erst NACH dem Schliessen liefern (#1083).
 *
 * `promptModal`, `confirmModal` und `selectModal` rufen in `finish()` zuerst
 * `closeModal({ force: true })` und loesen dann auf; `confirmOverModal` schliesst
 * das geparkte Formular, bevor es `true` zurueckgibt. Wer danach etwas abwartet
 * und neu baut, reisst den Fokus weg wie nach jedem anderen Schliessen - fuer den
 * Guard sah das bis hierher nach gar keinem Schliessen aus: der Unterteil-Umbenennen-
 * Weg in tasks.js und das Ablehnen einer Einloesung in rewards.js (Review zu
 * #1070).
 */
const ERGEBNIS_DIALOGE = ['promptModal', 'confirmModal', 'selectModal', 'confirmOverModal'];

/**
 * Die Namen, unter denen ein Stueck TypeScript den Griff eines Dialogs fuehrt,
 * an ihrem Typ erkannt: `dialog?: DialogHandle`, `let handle: DialogHandle | null`.
 * @param {string} ts der Quelltext MIT seinen Typen
 * @returns {string[]}
 */
const griffNamen = (ts) => [...ts.matchAll(/\b([A-Za-z_]\w*)\??\s*:\s*DialogHandle\b/g)].map((m) => m[1]);

/**
 * Dieselben Namen fuer eine Seite. `read()` liefert einen Seitenordner ohne
 * Typen, ein Griff, der als Parameter ankommt (`submitTake(..., dialog)` im
 * Vorrat), ist dort nicht mehr zu erkennen - also aus den Dateien selbst.
 * @type {Map<string, string[]>}
 */
const griffeJeSeite = new Map();
/** @param {string} datei @returns {string[]} */
function seitenGriffe(datei) {
  const ordner = datei.replace(/\.js$/, '');
  if (!griffeJeSeite.has(ordner)) {
    const teile = walkJsFiles('../public/pages/').filter((f) => f.startsWith(`../public/pages/${ordner}/`));
    griffeJeSeite.set(ordner, teile.flatMap((f) => griffNamen(readFileSync(new URL(f, import.meta.url), 'utf8'))));
  }
  return griffeJeSeite.get(ordner) ?? [];
}

/** @param {string[]} lines @param {string[]} [griffe] Namen, die schon als Griff bekannt sind (seitenGriffe) */
function schliessNamen(lines, griffe = []) {
  const namen = new Set(['closeModal', ...SCHLIESS_FASSADEN, ...ERGEBNIS_DIALOGE]);
  const quelle = lines.join('\n');
  // Every import of the dialog: a folder page read as one text (pageSource) imports it once per part.
  for (const block of quelle.matchAll(/import\s*\{([\s\S]*?)\}\s*from\s*'\/components\/modal\/index\.ts'/g)) {
    for (const m of block[1].matchAll(/closeModal\s+as\s+([A-Za-z_]\w*)/g)) namen.add(m[1]);
  }
  // DAS `close` EINER DETAILANSICHT-AKTION (#1083). detail-view.ts reicht jeder
  // Aktion `closeDetailView` als `close` herein: `onClick: async ({ close }) => {
  // await close({ force: true }); await removeItem(item); }`. Unter diesem Namen
  // war es fuer den Guard kein Schliessen. Gezaehlt wird nur, was aus einem
  // Parameterobjekt kommt - ein beliebiges `close` gehoert nicht dazu.
  for (const m of quelle.matchAll(/\(\s*\{([^}]*)\}\s*\)\s*=>/g)) {
    for (const p of m[1].matchAll(/\bclose\b(?:\s*:\s*([A-Za-z_]\w*))?/g)) namen.add(p[1] ?? 'close');
  }
  // DER GRIFF EINES DIALOGS (Phase 4, B3): `openModal()` gibt ihn zurueck, und
  // `dialog.close({ force: true })` schliesst genau diesen. Gezaehlt wird nur ein
  // Name, der diese Rueckgabe bekommt oder den die Seite als DialogHandle typt
  // (`griffe`) - `source.close()` gehoert nicht dazu.
  for (const name of griffe) namen.add(`${name}\\??\\.close`);
  const oeffner = ['openModal', ...[...quelle.matchAll(/\bopenModal\s+as\s+([A-Za-z_]\w*)/g)].map((m) => m[1])];
  for (const m of quelle.matchAll(new RegExp(`\\b([A-Za-z_]\\w*)\\s*=\\s*(?:${oeffner.join('|')})\\s*\\(`, 'g'))) {
    namen.add(`${m[1]}\\??\\.close`);
  }
  return namen;
}

/**
 * Schliesst diese Zeile den Dialog - unter welchem Namen auch immer?
 *
 * Kein Methodenaufruf: seit `close` dazugehoert, waere `source.close()` sonst ein
 * Schliessen dieser Schicht. Die eine Ausnahme ist der Griff eines Dialogs, den
 * schliessNamen() an Herkunft oder Typ erkennt und samt `.close` nennt.
 */
function istSchliessen(zeile, namen) {
  for (const n of namen) if (new RegExp(`(?<![.\\w$])${n}\\s*\\(`).test(zeile)) return true;
  return false;
}

/**
 * Die modul-lokalen Funktionen, die die Seite neu aufbauen.
 *
 * Ein Guard, der nur `render…()` und `update…List()` als Neuaufbau zaehlt,
 * uebersieht den WRAPPER: `saveSubscription()` schliesst den Dialog und
 * `await reload()`, und `reload()` laedt und ruft dann `renderFilters()` und
 * `renderContent()`. Der Name verraet nichts davon (Review zu #1070).
 *
 * Gesammelt wird eine Ebene tief: Funktionen, die selbst eine render-Funktion
 * aufrufen. Ein reiner HTML-Baustein faellt heraus - er gibt ein Template
 * zurueck (`return \``) und schreibt nirgends ins Dokument. Kein transitiver
 * Abschluss: der zog im Versuch 539 Namen ein, darunter jeden String-Bauer,
 * und ein Guard, der alles fuer einen Renderer haelt, sagt nichts mehr aus.
 */
function rendererIn(lines) {
  const defs = [];
  lines.forEach((l, i) => {
    const m = l.match(/^(?:export )?(?:async )?function ([A-Za-z_]\w*)/);
    if (m) defs.push({ i, name: m[1] });
  });
  const koerper = defs.map((d, k) => ({
    name: d.name,
    text: lines.slice(d.i, k + 1 < defs.length ? defs[k + 1].i : lines.length).join('\n'),
  }));
  const namen = new Set();
  // Bis zum Fixpunkt: `reloadMedViews()` ruft `reloadMeds()`, und ERST das
  // ruft `renderMedsShell()`. Eine Ebene sah nur die mittlere Schicht.
  for (let runde = 0; runde < 5; runde++) {
    let gewachsen = false;
    for (const { name, text } of koerper) {
      if (namen.has(name)) continue;
      // Ein reiner HTML-Baustein gibt ein Template zurueck und schreibt
      // nirgends ins Dokument - ohne diesen Ausschluss zieht der Abschluss
      // jeden String-Bauer mit (gemessen 539 statt 402 Namen), und ein Guard,
      // der alles fuer einen Renderer haelt, sagt nichts mehr aus.
      if (/\breturn\s+`/.test(text)) continue;
      if (RENDER_DIREKT.test(text)
        || [...namen].some((r) => new RegExp(`\\b${r}!?\\s*\\(`).test(text))) {
        namen.add(name);
        gewachsen = true;
      }
    }
    if (!gewachsen) break;
  }
  for (const p of abgewarteteParameter(lines)) namen.add(p);
  return namen;
}

/**
 * Rueckrufe, die als PARAMETER hereinkommen und abgewartet werden (#1083).
 *
 * `renderProviderAccount(container, account, refresh)` in modules-kitchen.ts (bis
 * Phase 4) bekam `loadProviderAccounts` unter dem Namen `refresh`, und der Link-Dialog
 * schliesst und wartet dann `await refresh()` ab - das leert die Kontenliste und
 * baut sie neu. `AWAIT_RUECKRUF` kennt nur `on…`-Namen und `opts.…`, ein
 * gewoehnlicher Name fiel durch (Review zu #1070).
 *
 * Dieselbe Begruendung wie dort: wer einen hereingereichten Rueckruf abwartet,
 * weiss nicht, was er umbaut. Gesammelt werden die Namen aus den Parameterlisten
 * von Deklarationen und Pfeilfunktionen, die irgendwo in der Datei abgewartet
 * aufgerufen werden.
 */
function abgewarteteParameter(lines) {
  const quelle = lines.join('\n');
  const params = new Set();
  for (const m of quelle.matchAll(/function\s*\w*\s*\(([^)]*)\)|\(([^()]*)\)\s*=>/g)) {
    for (const id of (m[1] ?? m[2] ?? '').matchAll(/[A-Za-z_]\w*/g)) params.add(id[0]);
  }
  return [...params].filter((p) => new RegExp(`\\bawait\\s+${p}\\s*\\(`).test(quelle));
}

/**
 * Ein abgewarteter Rueckruf baut per Definition Unbekanntes um.
 *
 * `await onChanged()` in tasks.js hat als Vorgabe `loadTasks(container)` und
 * ersetzt damit die ganze Liste; `await onDone()` im Quick-Links-Manager ist
 * dasselbe Muster. Wer nur nach Namen sucht, die er kennt, sieht davon nichts
 * (Review zu #1070).
 */
const AWAIT_RUECKRUF = /\bawait\s+(\w+\.)*(on[A-Z]\w*|opts\.\w+)\s*\??\.?\(/;

/** Rendert diese Zeile - direkt, ueber einen Wrapper oder ueber einen Rueckruf? */
function istNeuaufbau(zeile, wrapper) {
  if (RENDER_DIREKT.test(zeile)) return true;
  if (AWAIT_RUECKRUF.test(zeile)) return true;
  for (const w of wrapper) if (new RegExp(`\\b${w}!?\\s*\\(`).test(zeile)) return true;
  return false;
}

// `!?`: a typed page calls a hook it installs later as `calHooks.renderView!()`.
const RENDER_DIREKT = /\b(render[A-Z]\w*|update[A-Z]\w*List)!?\s*\(/;

/**
 * Die Zeilen vom Anker bis zum Ende seines Blocks.
 *
 * Ein festes Fenster von n Zeilen reicht nicht: der Gast-Anlegen-Pfad in
 * `split-expenses.js` schliesst den Dialog, holt dann zwei Abfragen per
 * `Promise.all`, setzt State und rendert erst neun Zeilen spaeter. Mit einem
 * Sechs-Zeilen-Fenster sah der Guard das Rendern nie und hielt den Handler
 * fuer irrelevant - ein geloeschter `refocusAfterRender()` waere gruen
 * durchgelaufen (Review zu #1070).
 *
 * Gelesen wird bis zur ersten Zeile, die WENIGER eingerueckt ist als der Anker:
 * das ist das Ende des Blocks, in dem er steht. `} catch (err) {` bricht damit
 * ab, und das ist richtig - der Fehlerzweig rendert nichts.
 */
function blockAb(lines, i, grenze = 40) {
  const tiefe = lines[i].match(/^\s*/)[0].length;
  const out = [];
  for (let j = i + 1; j < lines.length && out.length < grenze; j++) {
    if (lines[j].trim() === '') { out.push(lines[j]); continue; }
    if (lines[j].match(/^\s*/)[0].length < tiefe) break;
    out.push(lines[j]);
  }
  return out;
}

/**
 * Oeffnet diese Zeile den Rumpf einer Funktion - Pfeil oder `function`?
 *
 * Die Parameterliste darf selbst Klammern tragen: `export async function
 * render(container, { user } = {}) {` und `function addSubtask(parentId, {
 * onChanged = () => {} } = {}) {` sind im Projekt verbreitet. `[^{]*` hielt am
 * ersten `{` der Signatur an und erkannte beide nicht; die Suche lief dann ueber
 * die Funktion hinaus in die davor (Review zu #1123). `\([^)]*\)` scheitert am
 * `()` eines Vorgabewerts. Deshalb bis zur LETZTEN schliessenden Klammer vor
 * dem `{` am Zeilenende. `typeof x === 'function') {` trifft das nicht: nach
 * `function` muss eine Klammer auf folgen.
 */
const OEFFNET_FUNKTION = /=>\s*\{\s*$|\bfunction\s*\w*\s*\(.*\)\s*\{\s*$/;

/**
 * Die Zeilen, die nach dem Anker auf DEMSELBEN Weg folgen (#1083).
 *
 * `blockAb` endet am Ende des Blocks - und das ist zu frueh, sobald das Schliessen
 * selbst in einem `if` steht: `if (action === 'reject') { const ok = await
 * confirmModal(…); if (!ok) return; }` und DANACH `await refreshActiveTab()` in
 * rewards.js. Bis zum Ende der Funktion zu lesen ist dagegen zu weit: in
 * shopping.js folgt auf den Umbenennen-Zweig `if (action === 'rename-list') {…}`
 * der Loeschen-Zweig, und dessen Neuaufbau gehoert nicht zum Umbenennen.
 *
 * Deshalb waechst das Fenster von innen nach aussen: erst der eigene Block. Endet
 * er, OHNE dass darin neu gebaut wurde, geht es im umgebenden Block weiter - bis
 * zur Funktion um den Anker (eine Deklaration oder ein Rueckruf `=> {`). Hat es
 * einen Neuaufbau gesehen, ist an der naechsten schliessenden Klammer auf der
 * Ebene des Fensters Schluss; das faengt auch `} catch (err) {` und `} else {`,
 * deren Zweige ein anderer Weg sind.
 *
 * Was in einem verschachtelten Rueckruf steht, sortiert der Aufrufer ueber
 * `inVerschachtelterFunktion` aus - und `baut` entscheidet, was ein Neuaufbau ist.
 * Mit Zeilennummer, weil genau diese Pruefung sie braucht.
 *
 * Die Grenze ist ein Notanker, kein Fenster (Review zu #1123). Bei 120 Zeilen
 * brach der Klick-Handler in schedule.js ab, bevor er sein gemeinsames
 * `renderPage()` erreichte: die ersten beiden Loeschrueckfragen darin waren
 * ungeprueft, ihr `refocusAfterRender()` liess sich streichen, ohne dass etwas
 * rot wurde. Wo das Fenster endet, entscheidet die Funktion um den Anker.
 */
function rumpfAb(lines, i, baut, grenze = 2000) {
  // EIN RUECKRUF IN EINER ZEILE ENDET IN DIESER ZEILE (Review zu #1123).
  // `onClick: async ({ close }) => { await close({ force: true }); await
  // requestDeleteEvent(ev); },` in calendar.js: was darunter steht, gehoert nicht
  // mehr zu diesem Weg - das Fenster las dort `view.update(renderEventDetail(…))`
  // mit und verlangte einen Aufruf fuer einen Neuaufbau, den der Knopf nie ausloest.
  const einzeiler = lines[i].match(/=>\s*\{(.*)\}[\s,;)]*$/);
  if (einzeiler) return [{ x: einzeiler[1], j: i }];
  const einzug = (j) => lines[j].match(/^\s*/)[0].length;
  let tiefe = einzug(i);
  let oeffner = -1;
  for (let j = i - 1; j >= 0; j--) {
    if (lines[j].trim() === '' || einzug(j) >= tiefe) continue;
    if (OEFFNET_FUNKTION.test(lines[j])) { oeffner = j; break; }
  }
  const ende = oeffner === -1 ? -1 : einzug(oeffner);
  const out = [];
  // Einrueckung des ersten Neuaufbaus; -1 heisst: noch keiner gesehen.
  let gebautBei = -1;
  for (let j = i + 1; j < lines.length && out.length < grenze; j++) {
    const l = lines[j];
    if (l.trim() === '') { out.push({ x: l, j }); continue; }
    const t = einzug(j);
    if (t <= ende) break;
    if (/^\s*\}/.test(l)) {
      if (t < tiefe) {
        // Der Block, in dem das Fenster gerade liest, endet hier.
        if (gebautBei !== -1) break;
        // Endet er mit `return` oder `throw`, geht es danach auf diesem Weg
        // nicht weiter: in documents.js kehrt der DMS-Zweig nach seiner Auswahl
        // zurueck, und das `deleteDocuments()` darunter ist ein anderer Weg ohne
        // jeden Dialog - ein Aufruf dort griffe ins Leere.
        const davor = out.map(({ x }) => x).filter((x) => x.trim() !== '').pop() ?? lines[i];
        if (/^\s*(?:return|throw)\b/.test(davor)) break;
        tiefe = t;
      } else if (/^\s*\}\s*(?:else|catch|finally)\b/.test(l) && gebautBei > t) {
        // Im Zweig darueber wurde neu gebaut; was jetzt kommt, ist ein anderer
        // Weg durch dasselbe `if`/`try`. Ein `} else {` einer Verzweigung, die
        // erst NACH dem Anker aufging und in der noch nichts gebaut wurde, ist
        // dagegen keine Grenze - so steht es in `openBudgetModal()` in budget.js.
        break;
      }
    }
    out.push({ x: l, j });
    if (gebautBei === -1 && baut(l) && !inVerschachtelterFunktion(lines, i, j)) gebautBei = t;
  }
  return out;
}

/* WER NACH DEM SCHLIESSEN RENDERT, MUSS DEN FOKUS NACHZIEHEN.
 *
 * `closeModal()` gibt den Fokus an den Ausloeser zurueck. Rendert der Handler
 * danach den Bereich neu, in dem der Ausloeser liegt, ist dieser Fokus sofort
 * wieder weg - gemessen faellt er auf `document.body`, und Tastatur- wie
 * Screenreader-Bedienung landen am Seitenanfang.
 *
 * Die geteilte Schicht faengt das selbst, solange die Seite SYNCHRON rendert:
 * `_refocusIfDropped` fasst einen Frame spaeter nach. Liegt dazwischen ein
 * `await`, ist dieser Frame vorbei, und nur die Seite weiss, wann sie fertig
 * ist - sie muss `refocusAfterRender()` rufen.
 *
 * DAS IST EIN RATCHET: der Scanner findet das Muster, nicht eine Liste von
 * Dateien. Eine neue Stelle, die kuenftig nach einem `await` rendert, faellt
 * hier auf, ohne dass jemand diesen Test anfasst. Der Aufruf ist immer sicher -
 * `_tryRefocus` prueft selbst, ob ueberhaupt etwas kaputtging -, es gibt also
 * keinen Grund, ihn wegzulassen.
 *
 * ZWEI GEGENPROBEN, und die erste hat den Guard selbst repariert: einen der elf
 * Aufrufe AUSKOMMENTIERT - der Guard blieb gruen, weil sein Regex den toten
 * Aufruf im Kommentartext weiterfand. Seitdem laeuft die Quelle erst durch
 * `withoutCommentsKeepingLines`. Danach faellt er in beiden Faellen: bei einem
 * auskommentierten und bei einem geloeschten Aufruf, gemessen je 1 von 364.
 */
test('jede Seite, die nach einem await neu rendert, zieht den Fokus nach', () => {
  const dirs = SCREEN_DIRS;
  /** @type {string[]} */
  const fehlend = [];
  for (const dir of dirs) {
    for (const datei of flatJsWithFolderPages(dir)) {
      // Neutralisieren, sonst zaehlt ein auskommentierter Aufruf als vorhanden.
      const lines = withoutCommentsKeepingLines(read(`${dir}/${datei}`)).split('\n');
      fehlend.push(...fokusLuecken(datei, lines));
    }
  }
  // AUSGENOMMEN MIT GRUND, BENANNTE DATEI (R4 PR 1, 21.12.2026): der Guard las bis
  // hier nur .js (flatJsWithFolderPages) und sucht eine Code-Gestalt, den Aufruf
  // refocusAfterRender() nach dem Rendern. quick-links-manager.ts gibt den Fokus
  // seit #3042 auf einem anderen Weg zurueck: afterForm oeffnet den Manager neu mit
  // open(focusFor(items, index)), initialFocus auf der Zeile, von der die Aenderung
  // kam (Dialogmuster der WAI-ARIA APG); ist kein Wunsch da, bleibt er bewusst zu.
  // Das Verhalten haelt ein Browser-Test, nicht diese Gestalt.
  /** @type {Map<string, { test: string, haelt: string[] }>} */
  const AUSGENOMMEN = new Map([
    ['quick-links-manager.ts', {
      test: 'test-quick-links-browser.js',
      haelt: ["'the focus is on the row that was added'", "'the focus is back on the row that was edited'"],
    }],
    // Der Knopf des entfernten Passkeys ist nach dem Neuzeichnen nicht wiederzufinden,
    // refocusAfterRender() landete auf der Seitenwurzel. Die Karte nennt ihr Ziel selbst.
    ['passkeys.ts', {
      test: 'test-passkey-card-browser.js',
      haelt: ["'removing a passkey moves the focus to the row that takes its place'",
        "'removing the only passkey moves the focus to the title of the card, not into a text field'"],
    }],
  ]);
  for (const [datei, { test: suite, haelt }] of AUSGENOMMEN) {
    // Beide Enden: die Datei hat die Gestalt noch (sonst ist die Ausnahme ueberfluessig),
    // und der Verhaltenstest prueft den Fokus noch.
    assert.ok(fehlend.some((f) => f.startsWith(`${datei}:`)), `${datei}: keine Fokusluecke mehr - Ausnahme streichen`);
    const quelle = readFileSync(new URL(suite, import.meta.url), 'utf8');
    for (const satz of haelt) assert.ok(quelle.includes(satz), `${suite} prueft ${satz} nicht mehr - dann haelt nichts den Fokus von ${datei}`);
  }
  const unbekannt = fehlend.filter((f) => !AUSGENOMMEN.has(f.split(':')[0]));
  assert.deepEqual(unbekannt, [],
    'Diese Stellen rendern nach einem await erneut, ohne den Fokus nachzuziehen - '
    + 'der Focus-Restore aus closeModal() wird dort weggerendert und landet auf document.body. '
    + `Nach dem Rendern refocusAfterRender() rufen:\n  ${unbekannt.join('\n  ')}`);
});

/**
 * Funktionen, die nach ihrem Neuaufbau selbst `refocusAfterRender()` rufen (#1083).
 *
 * `removeItem()` in inventory.js fragt per `confirmModal()`, loescht, baut die
 * Liste neu und zieht den Fokus nach. Die Detailansicht ruft sie nach ihrem
 * eigenen Schliessen: `await close({ force: true }); await removeItem(item);`.
 * Ein zweiter Aufruf dahinter taete nichts, was der erste nicht getan hat - beide
 * greifen auf den Merker des Dialogs, der zuletzt schloss. Gezaehlt wird nur ein
 * Aufruf auf der Ebene der Funktion; einer in einem Undo-Rueckruf deckt ihren
 * Hauptweg nicht, dieselbe Regel wie im Guard selbst.
 */
function selbstNachziehend(lines) {
  const namen = [];
  let start = -1;
  let name = null;
  lines.forEach((l, j) => {
    const m = l.match(/^(?:export )?(?:async )?function ([A-Za-z_]\w*)/);
    if (m) { start = j; name = m[1]; return; }
    if (name && !namen.includes(name) && /refocusAfterRender\s*\(/.test(l)
      && !inVerschachtelterFunktion(lines, start, j)) namen.push(name);
  });
  return namen;
}

/**
 * Die Stellen einer Datei, die nach dem Schliessen und einem `await` neu bauen,
 * ohne den Fokus nachzuziehen. Eine eigene Funktion, damit die Sonden weiter
 * unten dieselbe Pruefung an kuenstlichen Quellen fahren wie der Guard am Repo.
 */
const DEKLARATIONS_KOPF = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*[A-Za-z_$][\w$]*\s*\(/;

function fokusLuecken(datei, lines) {
  const fehlend = [];
  const wrapper = rendererIn(lines);
  const schliesst = schliessNamen(lines, seitenGriffe(datei));
  // Ein Schliessen ist kein Neuaufbau. `abgewarteteParameter` sammelt das
  // `close` einer Detailansicht-Aktion als abgewarteten Rueckruf ein - im
  // Einzeiler `async ({ close }) => { await close(…); … }` hielte der Guard das
  // Schliessen selbst sonst fuer den Neuaufbau danach.
  for (const n of schliesst) wrapper.delete(n);
  const nachziehend = selbstNachziehend(lines);
  lines.forEach((zeile, i) => {
    // EINE DEKLARATION SCHLIESST NICHTS. `export function confirmModal(` in
    // modal.js traf den Namen aus ERGEBNIS_DIALOGE und wurde zum Anker - in
    // Spalte 0, also ohne umschliessende Funktion, und das Fenster las damit
    // bis weit in die Datei. Beim Merge von #1055 fand es dort das abgewartete
    // `close` einer Hilfsfunktion und verlangte `refocusAfterRender()`, das die
    // Wache darunter als tot gemeldet haette.
    // Weg faellt nur der KOPF, nicht die Zeile: `async function save() {
    // closeModal();` in einer Zeile bleibt ein Anker (Codex-Review zu #1131).
    if (!istSchliessen(zeile.replace(DEKLARATIONS_KOPF, ''), schliesst)) return;
    // EIN VERZOEGERTES SCHLIESSEN IST HIER KEINES. `setTimeout(() =>
    // closeModal(...), 700)` in tasks.js laeuft erst, wenn der Block
    // laengst durch ist - der Merker, auf den `refocusAfterRender()`
    // zurueckgreift, entsteht aber erst IN `_doClose`. Ein Aufruf im Block
    // koennte dort also nichts bewirken, und ihn zu verlangen hiesse, toten
    // Code zu fordern (Review zu #1070).
    if (/\bsetTimeout\s*\(/.test(zeile)) return;
    // NICHTS AUS EINEM VERSCHACHTELTEN RUECKRUF. Der steht auf diesem Weg gar
    // nicht an - der Undo-Zweig eines Toasts etwa. Wer ihn mitzaehlt, haelt
    // `deletePlan()` in budget-plans.js fuer gedeckt, weil im Undo-Callback ein
    // Aufruf steht, waehrend der Hauptpfad ohne blieb (Review zu #1070).
    //
    // VERSCHACHTELUNG, NICHT EINRUECKUNG (#1083). Die fruehere Fassung las nur
    // Zeilen auf der Ebene des Ankers und hielt damit jeden `try`- und
    // `if`-Rumpf fuer einen Rueckruf: `const title = await promptModal(…);
    // try { await api.put(…); await loadTasks(container); }` in tasks.js war
    // unsichtbar. Dieselbe Unterscheidung wie im Guard darunter (#1087).
    const fenster = rumpfAb(lines, i, (x) => istNeuaufbau(x, wrapper))
      .filter(({ j }) => !inVerschachtelterFunktion(lines, i, j))
      .map(({ x }) => x);
    let letzte = -1;
    fenster.forEach((x, k) => { if (istNeuaufbau(x, wrapper)) letzte = k; });
    if (letzte === -1) return;
    // Folgt dem Neuaufbau noch ein Schliessen, setzt DESSEN Restore den Fokus
    // auf den frisch gebauten Knopf - so rendert `saveCreatedSchedule()` in
    // schedule.js vor seinem `closeModal()`. Ein Aufruf davor waere tot, und
    // der Guard darunter meldet ihn als solchen.
    //
    // NUR EIN DIALOG, DER SCHON VOR DEM NEUAUFBAU OFFEN WAR (Review zu #1123).
    // Sein Merker entstand vor dem Neuaufbau und findet den neuen Knopf wieder.
    // Ein `confirmModal()` danach OEFFNET erst nach dem Neuaufbau - der Fokus
    // liegt dann schon auf `body`, `rememberFocus()` merkt sich nichts, und sein
    // Schliessen landet auf der Seitenwurzel. Als Anker bleiben die
    // Ergebnis-Dialoge gezaehlt, als Entlastung hier nicht.
    const schliesstOffenen = [...schliesst].filter((n) => !ERGEBNIS_DIALOGE.includes(n));
    if (fenster.slice(letzte + 1).some((x) => istSchliessen(x, schliesstOffenen))) return;
    // Ohne `await` davor rendert die Seite synchron - das deckt der Frame ab.
    if (!fenster.slice(0, letzte + 1).some((x) => /\bawait\b/.test(x))) return;
    // Der Aufruf muss auf der EBENE des Neuaufbaus liegen. Ein
    // `refocusAfterRender()` tief in einem Undo-Callback deckt den Weg
    // darueber nicht ab - genau so sah `deletePlan()` in budget-plans.js
    // gedeckt aus, waehrend der Hauptpfad ohne Aufruf blieb (Review zu #1070).
    if (fenster.some((x) => /refocusAfterRender\s*\(/.test(x))) return;
    // EIN WRAPPER, DER SELBST NACHZIEHT, deckt seinen Neuaufbau: `await
    // removeItem(item)` in inventory.js, siehe selbstNachziehend() (#1083).
    if (nachziehend.some((n) => new RegExp(`(?<![.\\w$])${n}\\s*\\(`).test(fenster[letzte]))) return;
    fehlend.push(`${datei}:${i + 1} (${fenster[letzte].trim().slice(0, 48)})`);
  });
  return fehlend;
}

/**
 * Steht `zeile` in einem Funktionsausdruck INNERHALB der Funktion ab `start`?
 *
 * Gesucht wird rueckwaerts nach einer Zeile, die einen Rueckruf oeffnet
 * (`=> {`, `async () => {`, ein `function` mitten im Rumpf) und flacher liegt
 * als die fragliche Zeile - dann liegt diese in seinem Koerper. Ein `try {` auf
 * Funktionsebene zaehlt dabei nicht als Rueckruf, sonst waere jeder
 * `try`-Block eine Verschachtelung.
 */
function inVerschachtelterFunktion(lines, start, zeile) {
  const tiefe = lines[zeile].match(/^\s*/)[0].length;
  for (let j = zeile - 1; j > start; j--) {
    const l = lines[j];
    if (l.trim() === '') continue;
    const t = l.match(/^\s*/)[0].length;
    if (t >= tiefe) continue;
    // Eine flachere Zeile: oeffnet sie einen Rueckruf?
    if (OEFFNET_FUNKTION.test(l)) return true;
    // Eine flachere Zeile, die keinen Rueckruf oeffnet (`try {`, `if (…) {`):
    // weitersuchen, aber ab jetzt auf ihrer Ebene.
  }
  return false;
}

/* DIE ZWEITE BAUART: ASYNCHRON RENDERN, WAEHREND DER DIALOG NOCH OFFEN IST.
 *
 * Der Guard darueber deckt den Handler ab, der nach `closeModal()` rendert.
 * Dieser hier deckt den Fall, den der Codex-Review zu #1069 gefunden hat und den
 * beide Guards davor durchliessen, weil in diesem Handler gar kein
 * `closeModal()` vorkommt:
 *
 *   const onChanged = async () => { await loadBudgetMeta(); renderBody(); };
 *
 * Schliesst der Nutzer den Dialog, waehrend die Abfrage noch laeuft, ist der
 * Ausloeser beim Schliessen NOCH VERBUNDEN. Der Restore trifft ihn also
 * korrekt - und das `renderBody()` danach haengt ihn ab. Im Browser gemessen
 * (Chrome 152) landet der Fokus dann auf BODY. Das automatische Nachfassen
 * kommt einen Frame nach dem Schliessen und ist zu diesem Zeitpunkt laengst
 * vorbei; nur die Seite weiss, wann ihre Abfrage zurueck ist.
 *
 * Steht zwischen dem `await` und dem Rendern ein `closeModal()`, ist das der
 * synchrone Fall aus dem Guard darueber - der Frame deckt ihn, und ein Aufruf
 * hier waere toter Code. Deshalb sind genau diese Stellen ausgenommen.
 *
 * GEGENPROBE: den Aufruf in `openCategoryManager` in `budget.js` entfernen -
 * genau die Stelle, die der Review nannte. Der Guard faellt dann mit ihr in der
 * Liste.
 */
test('ein Handler, der bei offenem Dialog asynchron rendert, zieht den Fokus nach', () => {
  const fehlend = [];
  for (const dir of SCREEN_DIRS) {
    for (const datei of flatJsWithFolderPages(dir)) {
      const lines = withoutCommentsKeepingLines(read(`${dir}/${datei}`)).split('\n');
      const wrapper = rendererIn(lines);
      const starts = [];
      lines.forEach((l, i) => { if (/^(?:export )?(?:async )?function [A-Za-z_]/.test(l)) starts.push(i); });
      starts.forEach((s, k) => {
        const e = k + 1 < starts.length ? starts[k + 1] : lines.length;
        // Nur Funktionen, die selbst einen Dialog oeffnen.
        if (!lines.slice(s, e).some((l) => /open(Shared)?Modal\s*\(\s*\{/.test(l))) return;
        for (let j = s; j < e; j++) {
          if (!/\bawait\s+(load|refresh)[A-Z]\w*\s*\(/.test(lines[j])) continue;
          // VERSCHACHTELUNG ENTSCHEIDET, NICHT DIE REIHENFOLGE.
          //
          // Eine fruehere Fassung verlangte, dass das `openModal({` TEXTLICH vor
          // dem `await` steht. Das stellte zwar den Fehlalarm an
          // `openEditMemberModal` in admin-family.ts ab - dort bereitet das
          // `await` den Dialog wirklich nur vor -, schloss aber die haeufigste
          // Bauart mit aus: den Rueckruf zuerst deklarieren, dann uebergeben.
          //
          //   const onChanged = async () => { await loadX(); renderY(); };
          //   openSharedModal({ … onChanged … });
          //
          // Fuenf Stellen haben diese Form (budget, inventory 2x, pantry,
          // shopping), und der Guard sah keine davon: das Loeschen ihres
          // `refocusAfterRender()` liess beide Suiten gruen. Ein Guard, der
          // Schutz behauptet und keinen gibt, ist schlimmer als keiner.
          //
          // Der Unterschied liegt in der Verschachtelung: ein `await` INNERHALB
          // eines verschachtelten Funktionsausdrucks ist eine Auffrischung, eines
          // auf der Ebene der oeffnenden Funktion ist Vorbereitung.
          if (!inVerschachtelterFunktion(lines, s, j)) continue;
          const fenster = blockAb(lines, j);
          if (!fenster.some((x) => istNeuaufbau(x, wrapper))) continue;
          // closeModal dazwischen: der synchrone Fall, den der Frame abdeckt.
          if (fenster.some((x) => istSchliessen(x, schliessNamen(lines, seitenGriffe(datei))))) continue;
          if (fenster.some((x) => /refocusAfterRender\s*\(/.test(x))) continue;
          fehlend.push(`${datei}:${j + 1} (${lines[j].trim().slice(0, 44)})`);
        }
      });
    }
  }
  assert.deepEqual(fehlend, [],
    'Diese Handler rendern asynchron, waehrend ihr Dialog noch offen sein kann. Schliesst der '
    + 'Nutzer waehrenddessen, trifft der Focus-Restore den noch verbundenen Ausloeser und das '
    + 'Rendern danach haengt ihn ab - der Fokus faellt auf document.body. '
    + `Nach dem Rendern refocusAfterRender() rufen:\n  ${fehlend.join('\n  ')}`);
});

/* DER AUFRUF MUSS DER LETZTE NEUAUFBAU SEIN, NICHT IRGENDEINER.
 *
 * `refocusAfterRender()` setzt den Fokus sofort. Folgt danach im selben Block
 * noch ein `await`, das die Seite erneut umbaut - ein `await opts.onSaved?.()`,
 * dessen Callback den Bereich ersetzt -, ist der Fokus gleich wieder weg. Genau
 * so stand er zweimal in `health.js` (Review zu #1070): hinter
 * `reloadAfterSave()`, aber VOR dem Callback, der `overview.root` austauscht.
 *
 * Die Regel ist nicht "hoechstens ein await danach", sondern "kein await, das
 * neu aufbaut" - ein `await api.post(...)` danach ist harmlos.
 *
 * GEGENPROBE: den Aufruf in `saveVitals` wieder vor `await opts.onSaved?.()`
 * schieben, dann faellt diese Sonde mit dieser Zeile.
 */
test('refocusAfterRender steht nach dem LETZTEN Neuaufbau im Block', () => {
  const zuFrueh = [];
  for (const dir of SCREEN_DIRS) {
    for (const datei of flatJsWithFolderPages(dir)) {
      const lines = withoutCommentsKeepingLines(read(`${dir}/${datei}`)).split('\n');
      const wrapper = rendererIn(lines);
      lines.forEach((zeile, i) => {
        if (!/^\s*refocusAfterRender\(\);\s*$/.test(zeile)) return;
        // Was im selben Block noch folgt: ein await, das neu aufbaut?
        const tiefe = zeile.match(/^\s*/)[0].length;
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j].trim() === '') continue;
          if (lines[j].match(/^\s*/)[0].length < tiefe) break;
          // Tiefer eingerueckt heisst: in einem Callback, der hier nicht laeuft.
          // Ein `await load()` im Undo-Zweig eines Toasts ist kein Neuaufbau
          // dieses Weges (Fehlalarm an budget-plans.js gemessen).
          if (lines[j].match(/^\s*/)[0].length > tiefe) continue;
          if (!/\bawait\b/.test(lines[j])) continue;
          // Ein Callback baut per Definition Unbekanntes um; sonst zaehlt nur
          // ein erkannter Neuaufbau.
          if (/\bawait\s+\w*(opts|options)\.\w+\?\.\(/.test(lines[j]) || istNeuaufbau(lines[j], wrapper)) {
            zuFrueh.push(`${datei}:${i + 1} (danach: ${lines[j].trim().slice(0, 40)})`);
            break;
          }
        }
      });
    }
  }
  assert.deepEqual(zuFrueh, [],
    'Diese Aufrufe stehen VOR einem await, das die Seite noch einmal umbaut - der Fokus, den sie '
    + 'setzen, ist danach wieder weg. Den Aufruf ans Ende des Blocks ziehen:\n  '
    + zuFrueh.join('\n  '));
});

/* DIE FASSADEN-LISTE MUSS VOLLSTAENDIG BLEIBEN.
 *
 * `SCHLIESS_FASSADEN` steht namentlich da, weil die Heuristik zu breit war -
 * und eine handgefuehrte Liste altert. Dieser Ratchet faengt den Zuwachs: jede
 * EXPORTIERTE Funktion, deren Name mit `close` beginnt und die `closeModal(`
 * ruft, ist eine solche Fassade und gehoert in die Liste.
 *
 * `closeModal` selbst ist die Quelle, nicht die Fassade.
 */
test('jede exportierte close-Fassade steht in SCHLIESS_FASSADEN', () => {
  const fehlend = [];
  for (const dir of ['../public/components', '../public/utils']) {
    for (const datei of flatJsWithFolderPages(dir)) {
      const lines = withoutCommentsKeepingLines(read(`${dir}/${datei}`)).split('\n');
      const grenzen = [];
      lines.forEach((l, i) => { if (/^(?:export )?(?:async )?function [A-Za-z_]/.test(l)) grenzen.push(i); });
      lines.forEach((l, i) => {
        const m = l.match(/^export (?:async )?function (close[A-Za-z_]\w*)/);
        if (!m || m[1] === 'closeModal') return;
        const ende = grenzen.find((x) => x > i) ?? lines.length;
        if (!/\bcloseModal\s*\(/.test(lines.slice(i, ende).join('\n'))) return;
        if (SCHLIESS_FASSADEN.includes(m[1])) return;
        fehlend.push(`${datei}: ${m[1]}`);
      });
    }
  }
  assert.deepEqual(fehlend, [],
    'Diese exportierten Funktionen schliessen den Dialog, stehen aber nicht in SCHLIESS_FASSADEN - '
    + 'die Focus-Guards sehen ihren Schliess-und-Rendern-Weg deshalb nicht:\n  ' + fehlend.join('\n  '));
});

/**
 * Pfeilfunktionen INNERHALB einer Funktion, die einen Knoten neu fuellen
 * (`const fill = (items) => { ... list.replaceChildren(); ... }` in
 * settings/signed-in-devices.ts). rendererIn() kennt nur Funktionen der obersten
 * Ebene. Nur fuer die Frage, ob vor einem refocusAfterRender() etwas gebaut wurde:
 * dort macht ein Name mehr den Guard nicht blind, sondern nimmt ihm einen Fehlalarm.
 * @param {string[]} lines
 * @returns {string[]}
 */
function lokaleErbauer(lines) {
  return lines.flatMap((zeile, i) => {
    const m = /^(\s+)const (\w+) = (?:async )?\([^=]*\)[^=]*=> \{\s*$/.exec(zeile);
    if (!m) return [];
    const ende = lines.findIndex((l, j) => j > i && l.startsWith(`${m[1]}}`));
    return /\.replaceChildren\(|\.insertAdjacentHTML\(/.test(lines.slice(i, ende).join('\n')) ? [m[2]] : [];
  });
}

/* KEIN AUFRUF INS LEERE.
 *
 * `refocusAfterRender()` wirkt nur, wenn vorher ein Dialog GESCHLOSSEN wurde:
 * es greift auf den Merker zurueck, den `_doClose()` setzt, und bricht ab,
 * solange noch ein Overlay offen ist. Zwei Formen von totem Aufruf sind daran
 * schon entstanden, beide durch automatisches Einfuegen (Review zu #1070):
 *
 *   1. VOR dem Schliessen: `refocusAfterRender(); closeModal(...)` ist ein
 *      garantierter No-op - der Merker ist noch leer, das Overlay noch offen.
 *   2. In einer Funktion, die mit Dialogen gar nichts zu tun hat: ein
 *      fehlerhafter Grenz-Regex hatte den Seiten-`render()` von housekeeping.js
 *      in den Block eines Modal-Oeffners gefaltet, und der Aufruf landete dort.
 *
 * Ein Handler, der WAEHREND des offenen Dialogs rendert, faellt hier bewusst
 * nicht auf: er steht in einer Funktion, die einen Dialog oeffnet, und greift
 * genau dann, wenn der Nutzer waehrenddessen schliesst.
 */
test('kein refocusAfterRender ohne ein Schliessen, auf das es sich beziehen kann', () => {
  const tot = [];
  for (const dir of SCREEN_DIRS) {
    for (const datei of flatJsWithFolderPages(dir)) {
      const lines = withoutCommentsKeepingLines(read(`${dir}/${datei}`)).split('\n');
      const schliesst = schliessNamen(lines, seitenGriffe(datei));
      const grenzen = [];
      lines.forEach((l, i) => { if (/^(?:export )?(?:async )?function [A-Za-z_]/.test(l)) grenzen.push(i); });
      lines.forEach((zeile, i) => {
        if (!/^\s*refocusAfterRender\(\);\s*$/.test(zeile)) return;
        const start = [...grenzen].reverse().find((g) => g <= i) ?? 0;
        const ende = grenzen.find((g) => g > i) ?? lines.length;
        const funktion = lines.slice(start, ende);

        // (1) Steht im selben Block NACH dem Aufruf ein Schliessen?
        const tiefe = zeile.match(/^\s*/)[0].length;
        for (let j = i + 1; j < ende; j++) {
          if (lines[j].trim() === '') continue;
          if (lines[j].match(/^\s*/)[0].length < tiefe) break;
          if (lines[j].match(/^\s*/)[0].length > tiefe) continue;
          if (istSchliessen(lines[j], schliesst)) {
            tot.push(`${datei}:${i + 1} - steht VOR dem Schliessen in Zeile ${j + 1}`);
            return;
          }
        }
        // (1b) Liegt zwischen dem Schliessen davor und dem Aufruf ueberhaupt
        // ein Neuaufbau? Ohne einen ist nichts nachzuziehen: `_doClose` hat den
        // Fokus gerade selbst gesetzt, und zwar auf den frisch gerenderten
        // Knopf, wenn die Seite VOR dem Schliessen gerendert hat. Genau so
        // standen zwei Aufrufe in birthdays.js (Review zu #1070).
        let schliessZeile = -1;
        for (let j = i - 1; j >= start; j--) {
          if (!istSchliessen(lines[j], schliesst)) continue;
          // Ein VERZOEGERTES Schliessen traegt keinen Aufruf: `setTimeout(() =>
          // closeModal(...), 700)` laeuft erst, wenn der Block durch ist, und
          // der Merker entsteht erst in `_doClose`. So stand ein toter Aufruf
          // in tasks.js (Review zu #1070).
          if (/\bsetTimeout\s*\(/.test(lines[j])) {
            tot.push(`${datei}:${i + 1} - das Schliessen in Zeile ${j + 1} ist verzoegert, der Merker existiert hier noch nicht`);
            return;
          }
          schliessZeile = j;
          break;
        }
        if (schliessZeile !== -1) {
          const dazwischen = lines.slice(schliessZeile + 1, i);
          const baut = new Set([...rendererIn(lines), ...lokaleErbauer(lines)]);
          if (!dazwischen.some((x) => istNeuaufbau(x, baut) || istSchliessen(x, baut))) {
            tot.push(`${datei}:${i + 1} - zwischen dem Schliessen und dem Aufruf wird nichts neu gebaut`);
            return;
          }
        }
        // (2) Hat die Funktion ueberhaupt mit Dialogen zu tun?
        const beteiligt = funktion.some((x) => istSchliessen(x, schliesst) || /open(Shared)?Modal\s*\(/.test(x));
        if (!beteiligt) tot.push(`${datei}:${i + 1} - die Funktion oeffnet und schliesst keinen Dialog`);
      });
    }
  }
  assert.deepEqual(tot, [],
    'Diese Aufrufe koennen nichts bewirken - refocusAfterRender() braucht ein vorangegangenes '
    + `Schliessen, sonst ist der Merker leer und das Overlay noch offen:\n  ${tot.join('\n  ')}`);
});

/* FUNKTIONSGRENZEN MUESSEN `export` MITLESEN.
 *
 * 36 Dateien unter `public/pages` und `public/components` haben top-level
 * `export function`/`export async function`. Ein Grenz-Regex ohne dieses
 * Praefix sieht sie nicht - und faltet damit alles bis zur naechsten
 * nicht-exportierten Deklaration in den vorigen Block. Genau so geriet der
 * Seiten-`render()` von housekeeping.js in den Block eines Modal-Oeffners, und
 * ein Werkzeug setzte dort einen Aufruf ins Leere (Review zu #1070).
 *
 * Geprueft wird an einer kuenstlichen Quelle, nicht am Repo: so faellt die
 * Sonde auch dann, wenn gerade keine echte Datei den Fehler zeigt.
 */
test('rendererIn erkennt exportierte Funktionen als Grenze', () => {
  // Die erste Funktion rendert NICHT; die exportierte danach schon. Wird das
  // `export` als Grenze uebersehen, faellt deren Rumpf in den Block davor - und
  // die harmlose Funktion gilt faelschlich als Renderer.
  const quelle = [
    'function harmlos() {',
    '  const x = 1;',
    '}',
    'export async function render(container) {',
    '  renderListe();',
    '}',
  ];
  const namen = rendererIn(quelle);
  assert.ok(namen.has('render'), '`export async function render` muss als eigene Funktion erkannt werden');
  assert.ok(!namen.has('harmlos'),
    'ohne das export-Praefix in der Grenze faellt der Rumpf von `render` in den Block davor, '
    + 'und `harmlos` gilt als Renderer, obwohl sie nichts rendert');
});

/* DER KOMMENTAR-SCHNITT DARF KEIN REGEX-LITERAL ZERSCHNEIDEN.
 *
 * `/^https?:\/\//i` enthaelt ein `//` - der escapte Schraegstrich und der
 * schliessende bilden eines -, und ein Schnitt dort verschluckt den Rest der
 * Zeile. Steht darauf ein `refocusAfterRender()` oder ein Rendern, wird es fuer
 * jeden Scanner unsichtbar. Im Repo kommt das Muster mehrfach vor
 * (documents.js, shopping.js, personal-feeds.ts).
 */
test('withoutCommentsKeepingLines laesst Regex-Literale und URLs heil', () => {
  const mitRegex = String.raw`if (/^https?:\/\//i.test(u)) refocusAfterRender();`;
  assert.equal(withoutCommentsKeepingLines(mitRegex), mitRegex,
    'ein Regex-Literal mit Schraegstrichen darf die Zeile nicht abschneiden - sonst wird alles '
    + 'dahinter fuer die Ratchets unsichtbar');

  const mitUrl = "const u = 'http://x'; renderAll();";
  assert.equal(withoutCommentsKeepingLines(mitUrl), mitUrl, 'eine URL ist kein Kommentar');

  assert.equal(withoutCommentsKeepingLines('renderAll(); // weg').trim(), 'renderAll();',
    'ein echter Zeilenkommentar muss weiter fallen');
});

/* EIN ZEILENKOMMENTAR OEFFNET KEINEN BLOCK (Review zu #1232).
 *
 * Der Schnitt nahm erst Blockkommentare heraus, dann Zeilenkommentare, und
 * kannte keine Strings. `// Accept: *` gefolgt von `/*` las er als Blockanfang
 * und blendete alles bis zum naechsten Blockende irgendwo spaeter in der Datei
 * aus, echten Code eingeschlossen (gemessen an server/utils/http.js und
 * server/index.js). Der Admin-Praedikat-Guard war in solchen Spannen blind.
 */
test('withoutCommentsKeepingLines liest Kommentare und Strings in einem Durchgang', () => {
  const zeilen = (src) => withoutCommentsKeepingLines(src).split('\n');

  const verschluckt = zeilen([
    '// Accept: */*',
    "const a = req.authRole === 'admin';",
    '/* echter Kommentar */',
    'renderAll();',
  ].join('\n'));
  assert.equal(verschluckt.length, 4, 'die Zeilenzahl muss gleich bleiben');
  assert.equal(verschluckt[0].trim(), '', 'der Zeilenkommentar faellt');
  assert.equal(verschluckt[1], "const a = req.authRole === 'admin';",
    'ein Blockanfang in einem Zeilenkommentar darf den Code darunter nicht verschlucken');
  assert.equal(verschluckt[2].trim(), '', 'der echte Blockkommentar faellt');
  assert.equal(verschluckt[3], 'renderAll();');

  const inStrings = "const s = '/* kein Kommentar */'; const d = \"// auch keiner\";";
  assert.equal(withoutCommentsKeepingLines(inStrings), inStrings,
    'Kommentarzeichen in einem String-Literal sind kein Kommentar');

  const inTemplate = 'const t = `\n<a href="x">// kein</a> /* auch nicht */\n${x /* weg */}`;';
  assert.equal(withoutCommentsKeepingLines(inTemplate),
    'const t = `\n<a href="x">// kein</a> /* auch nicht */\n${x          }`;',
    'im Template-Literal bleibt der Text stehen, in der Ersetzung faellt der Kommentar');

  const mehrzeilig = zeilen('a();\n/* eins\n zwei */\nb(); // weg');
  assert.equal(mehrzeilig.length, 4, 'ein mehrzeiliger Blockkommentar behaelt seine Zeilen');
  assert.deepEqual(mehrzeilig.slice(0, 3).map((z) => z.trim()), ['a();', '', '']);
  assert.equal(mehrzeilig[3].trimEnd(), 'b();', 'nach Code faellt nur der Kommentar');

  const regex = zeilen(String.raw`const r = /[/*]/g; const q = /'/;` + '\nnext();\n/* c */\nconst h = a / b; // weg');
  assert.equal(regex[0], String.raw`const r = /[/*]/g; const q = /'/;`,
    'Kommentar- und Anfuehrungszeichen in einem Regex-Literal oeffnen nichts');
  assert.equal(regex[1], 'next();');
  assert.equal(regex[3].trimEnd(), 'const h = a / b;', 'eine Division ist kein Regex-Literal');
});

/* EIN `${` BEGINNT EINEN AUSDRUCK (Review zu #1232, Runde 2).
 *
 * Der Scanner merkte sich das Template-Literal als fertigen Wert, auch wenn er
 * nur bis zum `${` gelesen hatte. Ein `/` direkt dahinter galt deshalb als
 * Division, das `/*` in `/[/*]/` als Blockanfang, und alles bis zum naechsten
 * Blockende weiter unten fiel weg - der Code dazwischen eingeschlossen.
 * Dieselbe Klasse an den Nachbarstellen: `}${` springt direkt in die naechste
 * Ersetzung, ein Template in einer Ersetzung oeffnet selbst eine. Nach dem
 * schliessenden Backtick bleibt es dagegen ein Wert, der `/` dort teilt.
 */
test('withoutCommentsKeepingLines liest nach `${` einen Ausdruck', () => {
  const zeilen = (src) => withoutCommentsKeepingLines(src).split('\n');
  const gate = "const a = req.authRole === 'admin';";

  for (const [name, template] of [
    ['direkt nach dem Backtick', 'const t = `${/[/*]/.test(value)}`;'],
    ['nach einer vorigen Ersetzung', 'const t = `x${a}${/[/*]/.test(value)}`;'],
    ['im Template einer Ersetzung', 'const t = `${`${/[/*]/.source}`}`;'],
  ]) {
    const z = zeilen([template, gate, '/* spaeter */', 'renderAll();'].join('\n'));
    assert.equal(z[0], template, `${name}: das Regex-Literal bleibt heil`);
    assert.equal(z[1], gate, `${name}: der Code darunter darf nicht verschwinden`);
    assert.equal(z[2].trim(), '', `${name}: der echte Blockkommentar faellt`);
    assert.equal(z[3], 'renderAll();');
  }

  assert.equal(withoutCommentsKeepingLines('const n = `${a}` / 2 + "/" + b; // weg').trimEnd(),
    'const n = `${a}` / 2 + "/" + b;', 'nach dem schliessenden Backtick teilt der `/`');
});

/* EIN OFFENER HTML-KOMMENTAR REICHT BIS ZUM ENDE.
 *
 * Die fruehere Fassung von `withoutHtmlComments()` ersetzte geschlossene
 * Kommentare bis zum Fixpunkt und liess einen offenen `<!--` samt allem
 * dahinter stehen. Ein Guard sah dort Markup, das im Browser nie entsteht -
 * und hielt ein auskommentiertes `<script>` fuer geladen.
 */
test('withoutHtmlComments liest Kommentare wie der Browser', () => {
  assert.equal(withoutHtmlComments('<p>a</p><!-- offen <script src="/tot.js"></script>'), '<p>a</p>',
    'ein Kommentar ohne `-->` gilt bis zum Ende der Quelle');
  assert.equal(withoutHtmlComments('a<!-- x -->b<!-- y -->c'), 'abc');
  assert.equal(withoutHtmlComments('a<!-- <!-- innen --> b'), 'a b',
    'ein Kommentar endet am ERSTEN `-->`');
  assert.equal(withoutHtmlComments('a<!-- x -->b<!-- offen'), 'ab',
    'nach einem geschlossenen Kommentar beendet auch ein spaeterer offener die Quelle');
  assert.equal(withoutHtmlComments('<!<!-- x -->--'), '<!--',
    'was nach dem Schnitt wie ein Kommentaranfang aussieht, war im Browser Text');
});

/* EIN IMPORT OHNE AUFRUF IST TOTER CODE.
 *
 * Beim Entfernen der toten Aufrufe blieb in birthdays.js der Import stehen
 * (Review zu #1070). Er schadet nicht, aber er behauptet eine Beteiligung, die
 * es nicht gibt - und beim naechsten Lesen sucht jemand den Aufruf.
 */
/**
 * WER DAS HANDELNDE KONTO WECHSELT, LEERT DEN OFFLINE-CACHE.
 *
 * Der Service Worker haelt Antworten von `/dashboard`, `/tasks` und `/calendar`
 * nach Request-URL vor und liefert sie aus, wenn das Netz fehlt. Am selben
 * Geraet ist das ein Datenleck ueber den Nutzerwechsel hinweg: die naechste
 * Person bekaeme offline die Daten der vorigen.
 *
 * Abmelden und Sitzungsende taten es laengst richtig. Die Kopplung eines
 * Wandtabletts war der dritte Wechsel und tat es zuerst NICHT (#1208, Review) -
 * ein Tablett, auf dem vorher jemand angemeldet war, haette die privaten
 * Nutzlasten dieser Person weiter ausgeliefert, und zwar an ein Konto, das sie
 * ausdruecklich nicht sehen darf.
 *
 * Die Liste ist eine Allowlist der Wechsel, nicht ein Suchmuster: ein vierter
 * Wechsel faellt hier auf, weil ihn jemand eintragen muss.
 */
test('jeder Wechsel des handelnden Kontos leert den API-Cache', () => {
  const WECHSEL = [
    { datei: '../public/api.ts', was: 'Abmelden und Sitzungsende' },
    { datei: '../public/router.ts', was: 'der Rueckweg auf die Anmeldeseite' },
    { datei: '../public/pages/pair-display/index.ts', was: 'die Kopplung eines Wandtabletts' },
  ];
  const fehlend = [];
  for (const { datei, was } of WECHSEL) {
    const src = withoutCommentsKeepingLines(datei === '../public/router.ts' ? routerSource() : read(datei));
    const importiert = /import\s*\{[^}]*\bclearApiCache\b[^}]*\}\s*from\s*'\/sw-register\.ts'/.test(src);
    const ruft = /clearApiCache\s*\(/.test(src);
    if (!importiert || !ruft) fehlend.push(`${datei} (${was})`);
  }
  assert.deepEqual(fehlend, [],
    `Diese Kontowechsel leeren den Offline-Cache nicht:\n  ${fehlend.join('\n  ')}`);

  // DAS ABSCHICKEN ALLEIN REICHT NICHT. `clearApiCache()` schickt eine
  // Nachricht an den Service Worker; das Loeschen laeuft dort in einem
  // `waitUntil`. Wer unmittelbar danach neu laedt, kann noch aus dem alten
  // Cache bedient werden - bei der Kopplung waeren das die privaten Antworten
  // der Person, die das Tablett vorher benutzt hat. Deshalb quittiert der
  // Worker, und die Kopplungsseite WARTET darauf, bevor sie neu laedt.
  const worker = withoutCommentsKeepingLines(read('../public/sw.js'));
  assert.match(worker, /event\.ports/, 'der Worker nimmt einen Antwortport entgegen');
  assert.match(worker, /port\.postMessage/, 'und quittiert darueber');
  const register = withoutCommentsKeepingLines(read('../public/sw-register.ts'));
  assert.match(register, /new MessageChannel\(\)/, 'clearApiCache oeffnet den Kanal');
  const kopplung = withoutCommentsKeepingLines(read('../public/pages/pair-display/index.ts'));
  assert.match(kopplung, /await clearApiCache\(/, 'die Kopplung wartet auf die Quittung');
});

test('wer refocusAfterRender importiert, ruft es auch', () => {
  const tot = [];
  let importeure = 0;
  for (const dir of SCREEN_DIRS) {
    for (const datei of flatJsWithFolderPages(dir)) {
      const src = withoutCommentsKeepingLines(read(`${dir}/${datei}`));
      const importiert = /import\s*\{[^}]*\brefocusAfterRender\b[^}]*\}\s*from\s*'\/components\/dialog-focus\.ts'/.test(src);
      if (!importiert) continue;
      importeure += 1;
      if (/refocusAfterRender\s*\(/.test(src)) continue;
      tot.push(datei);
    }
  }
  // Zieht der Name noch einmal um, faende die Sonde keinen Importeur und bliebe gruen.
  assert.ok(importeure >= 35, `nur ${importeure} Importeure gefunden`);
  assert.deepEqual(tot, [],
    `Diese Dateien importieren refocusAfterRender, ohne es zu rufen:\n  ${tot.join('\n  ')}`);
});

/* DAS FENSTER NACH DEM SCHLIESSEN FOLGT DEM WEG, NICHT DER EINRUECKUNG (#1083).
 *
 * An kuenstlichen Quellen, eine je Form, die im Repo vorkommt. So faellt die
 * Sonde auch dann, wenn die echte Stelle umgebaut wird.
 */
test('rumpfAb liest bis zum Neuaufbau auf demselben Weg (#1083)', () => {
  const baut = (x) => /\brender[A-Z]\w*\s*\(|\bawait\s+load[A-Z]\w*\s*\(/.test(x);
  const zeilen = (quelle, anker) => {
    const i = quelle.findIndex((l) => l.includes(anker));
    assert.ok(i !== -1, `Anker ${anker} fehlt in der Probe`);
    return rumpfAb(quelle, i, baut)
      .filter(({ j }) => !inVerschachtelterFunktion(quelle, i, j))
      .map(({ x }) => x.trim());
  };

  // tasks.js: der Neuaufbau steht im try-Rumpf, der catch-Zweig ist ein anderer Weg.
  const imTry = zeilen([
    'async function umbenennen(id) {',
    '  const titel = await promptModal(label);',
    '  if (!titel) return;',
    '  try {',
    '    await api.put(url, { titel });',
    '    await loadTasks(container);',
    '  } catch (err) {',
    '    renderFehler(err);',
    '  }',
    '}',
  ], 'promptModal');
  assert.ok(imTry.includes('await loadTasks(container);'), 'ein try-Rumpf ist kein Rueckruf');
  assert.ok(!imTry.includes('renderFehler(err);'), 'der catch-Zweig gehoert nicht zum Weg nach dem Speichern');

  // rewards.js: das Schliessen steht in einem if, der Neuaufbau danach.
  const nachDemIf = zeilen([
    'async function entscheiden(action) {',
    '  if (action === "reject") {',
    '    const ok = await confirmModal(frage);',
    '    if (!ok) return;',
    '  }',
    '  try {',
    '    await api.patch(url, { action });',
    '    renderTab();',
    '  } catch (err) {',
    '    zeige(err);',
    '  }',
    '}',
  ], 'confirmModal');
  assert.ok(nachDemIf.includes('renderTab();'), 'nach dem if geht derselbe Weg weiter');

  // shopping.js: der naechste if-Zweig ist ein anderer Weg.
  const geschwister = zeilen([
    'function verdrahten() {',
    '  root.addEventListener("click", async () => {',
    '    if (action === "rename") {',
    '      const name = await promptModal(label);',
    '      if (!name) return;',
    '      renderTabs(container);',
    '    }',
    '    if (action === "delete") {',
    '      renderLeer(container);',
    '    }',
    '  });',
    '}',
  ], 'promptModal');
  assert.ok(geschwister.includes('renderTabs(container);'));
  assert.ok(!geschwister.includes('renderLeer(container);'), 'der Loeschen-Zweig gehoert nicht zum Umbenennen');

  // documents.js: ein Zweig, der mit return endet, fuehrt nicht weiter.
  const mitReturn = zeilen([
    'async function aktion(action) {',
    '  if (action === "push") {',
    '    const konto = await selectModal(label, optionen);',
    '    if (!konto) return;',
    '    await api.post(url, { konto });',
    '    return;',
    '  }',
    '  if (action === "delete") renderListe();',
    '}',
  ], 'selectModal');
  assert.ok(!mitReturn.includes('if (action === "delete") renderListe();'), 'nach return endet der Weg');

  // budget.js: ein if/else, das erst nach dem Anker aufgeht, beendet das Fenster nicht.
  const elseDanach = zeilen([
    'async function speichern() {',
    '  if (serie) {',
    '    closeModal({ force: true });',
    '    const scope = await frageScope();',
    '    if (scope === "series") {',
    '      await api.put(serienUrl, body);',
    '    } else {',
    '      await api.put(url, body);',
    '    }',
    '    await loadMonth(monat);',
    '    renderBody();',
    '    refocusAfterRender();',
    '  } else {',
    '    renderAnders();',
    '  }',
    '}',
  ], 'closeModal');
  assert.ok(elseDanach.includes('refocusAfterRender();'), 'das else der Scope-Frage ist keine Grenze');
  assert.ok(!elseDanach.includes('renderAnders();'), 'das else des aeusseren if schon');

  // Ein verschachtelter Rueckruf nach dem Schliessen steht auf diesem Weg nicht an.
  const rueckruf = zeilen([
    'async function loeschen() {',
    '  if (!await confirmModal(frage)) return;',
    '  zeigeToast({',
    '    undo: async () => {',
    '      renderUndo();',
    '    },',
    '  });',
    '}',
  ], 'confirmModal');
  assert.ok(!rueckruf.includes('renderUndo();'), 'der Undo-Rueckruf ist ein anderer Weg');
});

test('Ergebnis-Dialoge zaehlen als Schliessen, abgewartete Parameter als Neuaufbau (#1083)', () => {
  const namen = schliessNamen(['import { promptModal } from \'/components/modal/index.ts\';']);
  for (const n of ['promptModal', 'confirmModal', 'selectModal', 'confirmOverModal']) {
    assert.ok(namen.has(n), `${n} schliesst den Dialog, bevor es aufloest`);
  }
  assert.ok(istSchliessen('  if (!await confirmModal(frage)) return;', namen));

  // Der Griff eines Dialogs schliesst, ein beliebiges `.close()` nicht.
  const griff = schliessNamen([
    "import { openModal as openSharedModal } from '/components/modal/index.ts';",
    'const dialog = openSharedModal({ title });', 'const source = openStream(url);',
  ]);
  assert.ok(istSchliessen('    dialog.close({ force: true });', griff));
  assert.ok(istSchliessen('    dialog?.close({ force: true });', griff));
  assert.ok(!istSchliessen('    source.close();', griff));
  assert.ok(!istSchliessen('    this.dialog.close();', griff));

  // Als Parameter kommt er nur mit seinem Typ an, und den kennt die Seite.
  const getypt = griffNamen('export async function f(a: A | null, dialog: DialogHandle | null = null, b?: B) {}\nlet handle: DialogHandle;');
  assert.deepEqual(getypt, ['dialog', 'handle']);
  assert.ok(istSchliessen('    dialog?.close({ force: true });', schliessNamen([], getypt)));
  // Der Vorrat schliesst in submitTake() ueber einen solchen Parameter.
  assert.ok(istSchliessen('    dialog?.close({ force: true });', schliessNamen([], seitenGriffe('pantry.js'))));

  const quelle = [
    'function renderKonto(container, konto, refresh) {',
    '  knopf.addEventListener("click", async () => {',
    '    closeModal({ force: true });',
    '    await refresh();',
    '  });',
    '}',
    'function speichern(save) {',
    '  return save;',
    '}',
  ];
  const param = abgewarteteParameter(quelle);
  assert.ok(param.includes('refresh'), 'ein abgewarteter Parameter baut Unbekanntes um');
  assert.ok(!param.includes('save'), 'ein Parameter, der nie abgewartet aufgerufen wird, zaehlt nicht');
  assert.ok(istNeuaufbau('    await refresh();', rendererIn(quelle)));
});

/* DIE REGELN AUS DER REVIEW ZU #1123, AN KUENSTLICHEN QUELLEN.
 *
 * Am Repo hat keine davon gerade einen eigenen Treffer: die einzeilige Aktion in
 * calendar.js ist inzwischen mehrzeilig, eine Signatur mit `{` fiel nur auf, wenn
 * davor ein Rueckruf offen stand, und kein Ergebnis-Dialog folgt heute einem
 * Neuaufbau. Ohne diese Sonden blieben die Regeln gruen, auch wenn jemand sie
 * zuruecknaehme.
 */
test('Fokus-Guard: close-Parameter, Einzeiler, Signaturen, Dialog nach dem Neuaufbau, Wrapper (Review zu #1123)', () => {
  const stellen = (datei, quelle) => fokusLuecken(datei, quelle).map((s) => s.split(' ')[0]);

  // Das close einer Detailansicht-Aktion schliesst; ein Methodenaufruf close() nicht.
  const detail = [
    'function oeffne(item) {',
    '  openDetailView({',
    '    actions: [{',
    '      onClick: async ({ close }) => {',
    '        await close({ force: true });',
    '        await api.delete(url);',
    '        renderListe();',
    '      },',
    '    }],',
    '  });',
    '}',
  ];
  assert.deepEqual(stellen('detail.js', detail), ['detail.js:5'], 'das close einer Aktion ist ein Schliessen');
  const methode = detail.map((l) => l.replace('await close({ force: true });', 'dialog.close();'));
  assert.deepEqual(stellen('detail.js', methode), [], 'dialog.close() ist keines');

  // Ein Rueckruf in einer Zeile endet in dieser Zeile.
  const einzeiler = [
    'function oeffne(ev) {',
    '  const actions = [{',
    '    onClick: async ({ close }) => { await close({ force: true }); await weg(ev); },',
    '  }];',
    '  if (spaeter) await nachladen();',
    '  renderDetail();',
    '}',
  ];
  assert.deepEqual(stellen('einzeiler.js', einzeiler), [],
    'renderDetail() unter der Aktion loest der Knopf nie aus');

  // Eine Signatur mit Klammern ist die Grenze - sonst endet das Fenster am if.
  const signatur = [
    'function vorher() {',
    '  knopf.addEventListener("click", async () => {',
    '    tu();',
    '  });',
    '}',
    'export async function render(container, { user } = {}) {',
    '  if (user) {',
    '    closeModal();',
    '    await api.put(url);',
    '  }',
    '  await laden();',
    '  renderSeite();',
    '}',
  ];
  assert.deepEqual(stellen('signatur.js', signatur), ['signatur.js:8'],
    'das Fenster liest bis zum Neuaufbau nach dem if, nicht bis zum Rueckruf der Funktion davor');
  for (const zeile of [
    'export async function render(container, { user } = {}) {',
    'async function addSubtask(parentId, { onChanged = () => {} } = {}) {',
    '  el.addEventListener("click", async function (event) {',
    '  const x = async () => {',
  ]) assert.ok(OEFFNET_FUNKTION.test(zeile), `oeffnet eine Funktion: ${zeile}`);
  assert.ok(!OEFFNET_FUNKTION.test("  if (typeof cb === 'function') {"), 'ein typeof-Vergleich oeffnet keine');

  // Ein Ergebnis-Dialog NACH dem Neuaufbau oeffnet erst danach und entlastet nicht.
  const danach = [
    'async function loeschen() {',
    '  closeModal({ force: true });',
    '  await api.delete(url);',
    '  renderListe();',
    '  if (await confirmModal(frage)) tuNochWas();',
    '}',
  ];
  assert.deepEqual(stellen('danach.js', danach), ['danach.js:2'], 'confirmModal danach findet den Knopf nicht wieder');
  const offen = danach.map((l) => l.replace('if (await confirmModal(frage)) tuNochWas();', 'closeModal();'));
  assert.deepEqual(stellen('danach.js', offen), [], 'ein Dialog, der schon offen war, setzt den Fokus beim Schliessen selbst');

  // Eine Deklaration ist kein Schliessen (Merge von #1055): `confirmModal(` in
  // der eigenen Signatur liess das Fenster ohne umschliessende Funktion bis in
  // die naechste lesen, und dort galt das abgewartete `close` als Neuaufbau.
  const deklaration = [
    'export function confirmModal(frage) {',
    '  return new Promise((resolve) => {',
    '    resolve(true);',
    '  });',
    '}',
    'async function beenden(',
    '  bestaetigt,',
    '  { close = closeModal } = {},',
    ') {',
    '  if (bestaetigt) await close({ force: true });',
    '  return bestaetigt;',
    '}',
  ];
  assert.deepEqual(stellen('deklaration.js', deklaration), [],
    'die Signatur von confirmModal ist kein Anker');
  const standard = deklaration.map((l, k) => (k === 0 ? 'export default function confirmModal(frage) {' : l));
  assert.deepEqual(stellen('standard.js', standard), [],
    'auch nicht als Default-Export (Codex-Review zu #1131)');
  const gleichzeile = [
    'async function speichern() { closeModal({ force: true });',
    '  await api.put(url);',
    '  renderListe();',
    '}',
  ];
  assert.deepEqual(stellen('gleichzeile.js', gleichzeile), ['gleichzeile.js:1'],
    'ein Schliessen hinter dem Kopf in derselben Zeile bleibt ein Anker');

  // Ein Wrapper, der auf seiner eigenen Ebene nachzieht, deckt seinen Neuaufbau.
  const wrapper = [
    'async function entfernen(item) {',
    '  if (!await confirmModal(frage)) return;',
    '  await api.delete(url);',
    '  renderListe();',
    '  refocusAfterRender();',
    '}',
    'function oeffne(item) {',
    '  openDetailView({ actions: [{',
    '    onClick: async ({ close }) => {',
    '      await close({ force: true });',
    '      await entfernen(item);',
    '    },',
    '  }] });',
    '}',
  ];
  assert.deepEqual(stellen('wrapper.js', wrapper), [], 'entfernen() zieht selbst nach');
  const imUndo = [
    ...wrapper.slice(0, 4),
    '  zeigeToast({',
    '    undo: () => {',
    '      refocusAfterRender();',
    '    },',
    '  });',
    ...wrapper.slice(5),
  ];
  assert.deepEqual(stellen('wrapper.js', imUndo), ['wrapper.js:2', 'wrapper.js:14'],
    'ein Aufruf im Undo-Rueckruf deckt weder den Wrapper noch seinen Aufrufer');
});

/* VERSCHACHTELUNG, NICHT REIHENFOLGE - direkt geprueft.
 *
 * Die Unterscheidung traegt den Ratchet fuer die haeufigste Bauart, und sie ist
 * an echten Dateien nur zu sehen, solange dort jemand die Form benutzt. Deshalb
 * hier an einer kuenstlichen Quelle: ein `await` im Rueckruf zaehlt, eines auf
 * der Ebene der oeffnenden Funktion nicht.
 */
test('inVerschachtelterFunktion trennt Rueckruf von Dialogvorbereitung', () => {
  const imRueckruf = [
    'function openManager() {',
    '  const onChanged = async () => {',
    '    await loadMeta();',
    '  };',
    '  openSharedModal({ onChanged });',
    '}',
  ];
  assert.equal(inVerschachtelterFunktion(imRueckruf, 0, 2), true,
    'ein `await` im Rueckruf ist eine Auffrischung - genau die Bauart, die der Ratchet halten muss');

  const vorbereitung = [
    'async function openEditor(member) {',
    '  const ids = await loadIds(member.id);',
    '  openModal({ content: ids });',
    '}',
  ];
  assert.equal(inVerschachtelterFunktion(vorbereitung, 0, 1), false,
    'ein `await` auf der Ebene der oeffnenden Funktion bestueckt den Dialog und baut nichts neu auf');

  // Ein `try {` ist kein Rueckruf - sonst waere jeder try-Block eine Verschachtelung.
  const imTry = [
    'async function speichern() {',
    '  try {',
    '    await loadMeta();',
    '  } catch (err) {}',
    '  openModal({});',
    '}',
  ];
  assert.equal(inVerschachtelterFunktion(imTry, 0, 2), false,
    'ein try-Block oeffnet keinen Rueckruf');
});

// PR #1200 Review Runde 3, Nice-to-have 2: keine Suite pinnte den
// eigentlichen CSS-MECHANISMUS des reservierten Reset-Slots fest. Der
// Reviewer hat gegengeprueft: `.btn.is-current { visibility: hidden; }` durch
// `{ display: none; }` ersetzt, und test:calendar, test:meals, test:budget-ui,
// test:frontend-audit und test:mobile-scroll-layout blieben ALLE gruen - das
// waere die Rueckkehr der Runde-1-Regression ("›" ruckt um die Knopfbreite),
// von keiner Suite bemerkt. `display: none` naehme die Box aus dem Fluss,
// `visibility: hidden` blendet nur die Malerei aus und haelt den Slot
// reserviert - genau das ist der Unterschied, den layout.css direkt darueber
// selbst dokumentiert (siehe Kommentar ueber der Regel).
test('.btn.is-current blendet per visibility aus, nicht per display (PR #1200 Review Runde 3)', () => {
  const layout = read('../public/styles/layout.css');
  const rule = [...eachRule(layout)].find(({ selector }) => selector.trim() === '.btn.is-current');
  assert.ok(rule, '.btn.is-current-Regel nicht gefunden');
  assert.match(rule.body, /visibility:\s*hidden/,
    '.btn.is-current muss visibility:hidden setzen - der reservierte Slot haengt daran, dass die Box im Fluss bleibt');
  assert.doesNotMatch(rule.body, /display:\s*none/,
    '.btn.is-current darf nicht display:none setzen - das nimmt die Box aus dem Fluss und laesst "›" wieder wandern (Runde-1-Regression)');
});

// PR #1200 Review Runde 4, Nice-to-have 3a: keine Suite pinnte den
// CSS-MECHANISMUS fest, der verhindert, dass ueberlaufender Wochen-Text unter
// "›" hinweg gemalt wird. Der Reviewer hat gegengeprueft: `overflow: hidden;`
// und `text-overflow: ellipsis;` aus `.week-nav__label` entfernt, und
// test:meals, test:frontend-audit und test:mobile-scroll-layout blieben ALLE
// gruen - das waere die Rueckkehr der Runde-3-Regression (34px Text unter dem
// Pfeil in fr, 20px in uk, beides gemessen), von keiner Suite bemerkt. Dieser
// Test pinnt jetzt GENAU DIESEN Mechanismus fest, nach demselben Muster wie
// `.btn.is-current` direkt darueber: die Regel per `eachRule()` lesen, nicht
// den Dateitext durchsuchen (eine zufaellige Erwaehnung anderswo waere sonst
// ein falscher gruener Treffer).
test('.week-nav__label schneidet ueberlaufenden Text per overflow/text-overflow, statt ihn unter den Pfeil zu malen (PR #1200 Review Runde 4)', () => {
  const meals = read('../public/styles/meals.css');
  const rule = [...eachRule(meals)].find(({ selector }) => selector.trim() === '.week-nav__label');
  assert.ok(rule, '.week-nav__label-Regel nicht gefunden');
  assert.match(rule.body, /overflow:\s*hidden/,
    '.week-nav__label muss overflow:hidden setzen - sonst malt ueberlaufender Text unter "›" (Runde-3-Regression)');
  assert.match(rule.body, /text-overflow:\s*ellipsis/,
    '.week-nav__label muss text-overflow:ellipsis setzen - sonst wird ueberlaufender Text kommentarlos abgeschnitten statt sichtbar gekuerzt');
});

// PR #1200 Review Runde 5, Should-fix: keine Suite pinnte den CSS-Teil des
// Mechanismus fest, der `#week-today` unter 640px schmal wie einen Pfeil
// haelt. Dieser Test deckt NUR die CSS-Form ab (--target-base, kein
// flex-basis:100%) - die JS-Haelfte (Icon statt Text) haelt ein eigener
// Verhaltenstest in test-meals.js fest ("syncTodayButton() schaltet unter
// 640px wirklich auf ein textloses Icon um und zurueck", PR #1200 Review
// Runde 6), NICHT irgendein Stub in diesem Modul hier - die fruehere Fassung
// dieses Kommentars behauptete das faelschlich, ohne dass je ein
// `matchMedia`-Stub in test-meals.js den schmalen Zweig tatsaechlich betreten
// haette (Runde 6, Blocking 1). Der Reviewer hat gegengeprueft: den
// `@media (max-width: 639px)`-Block fuer
// `.week-nav__today` entfernt (womit der Knopf wieder mit seinem vollen,
// uebersetzten Text rechnet), und test:meals, test:frontend-audit und
// test:mobile-scroll-layout blieben ALLE gruen - das waere die Rueckkehr der
// Runde-3/4-Regression (der reservierte Slot skaliert wieder mit der
// Uebersetzung, das Enddatum wird in fr/uk bei 320px wieder abgeschnitten),
// von keiner Suite bemerkt. Dieser Test pinnt jetzt fest, dass der Knopf
// unter 640px auf Pfeilbreite (--target-base) begrenzt bleibt, statt auf
// `flex-basis: 100%` (Runde 4) zurueckzufallen.
test('.week-nav__today bleibt unter 640px pfeilbreit (icon-only), statt eine eigene Zeile zu erzwingen (PR #1200 Review Runde 5)', () => {
  const meals = read('../public/styles/meals.css');
  const narrowRule = [...eachRule(meals)].find(({ selector, at }) =>
    selector.trim() === '.week-nav__today' && at.some((query) => /max-width:\s*639px/.test(query)));
  assert.ok(narrowRule, '.week-nav__today-Regel unter "@media (max-width: 639px)" nicht gefunden');
  assert.match(narrowRule.body, /min-width:\s*var\(--target-base\)/,
    '.week-nav__today muss unter 640px auf --target-base begrenzt sein - ein Icon-Knopf, kein textbreiter Knopf');
  assert.doesNotMatch(narrowRule.body, /flex-basis:\s*100%/,
    '.week-nav__today darf unter 640px nicht mehr flex-basis:100% setzen - das war die eigene Zeile aus Runde 4, die Runde 5 ausdruecklich zurueckbaut');

  // PR #1200 Review Runde 6, Nice-to-have 3: die obige Zusicherung pinnt nur
  // die eine Haelfte von Runde 4s alter Form fest (die Abwesenheit von
  // `flex-basis: 100%` am KIND). Die eigene Zeile brauchte aber ZWEI Regeln -
  // zusaetzlich `.week-nav { flex-wrap: wrap; row-gap: ...; }` am ELTERN-
  // Flex-Container, ohne die `flex-basis: 100%` allein gar keinen Umbruch
  // erzwingen kann. Ohne diese zweite Zusicherung waere eine Rueckkehr NUR
  // von `.week-nav { flex-wrap: wrap }` (ohne das Kind anzufassen) hier
  // unsichtbar geblieben.
  const weekNavRule = [...eachRule(meals)].find(({ selector, at }) =>
    selector.trim() === '.week-nav' && at.some((query) => /max-width:\s*639px/.test(query)));
  if (weekNavRule) {
    assert.doesNotMatch(weekNavRule.body, /flex-wrap:\s*wrap/,
      '.week-nav darf unter 640px kein flex-wrap:wrap zurueckbekommen - das war die zweite Haelfte der eigenen Zeile aus Runde 4, die Runde 5 ausdruecklich zurueckbaut');
  }
  const weekNavBaseRule = [...eachRule(meals)].find(({ selector, at }) =>
    selector.trim() === '.week-nav' && at.length === 0);
  assert.ok(weekNavBaseRule, '.week-nav-Basisregel (ausserhalb jeder @media) nicht gefunden');
  assert.doesNotMatch(weekNavBaseRule.body, /flex-wrap:\s*wrap/,
    '.week-nav darf auch in seiner Basisregel kein flex-wrap:wrap tragen - das waere derselbe Umbruch, nur ungeschuetzt durch die Breitenschwelle');
});

/* Projektregel "-" statt Em-/En-Dash gilt fuer UI-Texte (CLAUDE.md) - in den
 * Locales haelt sie die i18n-Kette, in den Seiten stand sie nirgends: Zeitraeume
 * ("21.09. – 27.09."), Referenzbereiche und Leerwerte kamen als Literal aus dem
 * Code (Critique 2026-09-26). Geprueft wird jedes String- und Template-Literal
 * einer Seite, Kommentare nicht.
 *
 * AUSNAHME MIT VERFALL: meals.js gehoert in dieser Runde dem Kuechen-Umbau
 * (Runde 1), der seinen Wochenbereich selbst umstellt. Der Eintrag muss fallen,
 * sobald die Datei sauber ist - der Test meldet einen verwaisten Eintrag rot. */
const DASH_PENDING = new Map([]);
test('Seiten geben keinen Em- oder En-Dash als UI-Text aus', () => {
  const funde = [];
  const verwaist = [];
  for (const file of walkJsFiles('../public/pages/')) {
    const code = withoutCommentsKeepingLines(read(file));
    const lines = code.split('\n').map((line, i) => [i + 1, line]).filter(([, line]) => /[–—]/.test(line));
    if (DASH_PENDING.has(file)) {
      if (!lines.length) verwaist.push(file);
      continue;
    }
    for (const [n, line] of lines) funde.push(`${file}:${n} ${line.trim().slice(0, 80)}`);
  }
  assert.deepStrictEqual(funde, [], `"-" statt Em-/En-Dash (CLAUDE.md):\n  ${funde.join('\n  ')}`);
  assert.deepStrictEqual(verwaist, [], 'diese Ausnahmen sind erledigt - Eintrag aus DASH_PENDING streichen');
});

/* R16 Schritt 2b (Critique 2026-10-05, Persona Sam: "Pflichtstern mal Element,
 * mal Label-Text"): 13 Schluessel trugen " *" im Locale-Text, in jeder der 26
 * Sprachen. Gegen den Stand davor rot gelaufen. */
test('R16: der Pflichtstern ist ein Element (`REQUIRED_MARK`), nie Teil eines Locale-Texts', () => {
  const dir = new URL('../public/locales/', import.meta.url);
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    const sterne = [];
    const walk = (node, path) => {
      for (const [key, value] of Object.entries(node)) {
        if (value && typeof value === 'object') walk(value, `${path}${key}.`);
        else if (typeof value === 'string' && /[*＊][\s‎‏]*$/.test(value)) sterne.push(`${path}${key}`);
      }
    };
    walk(JSON.parse(read(`../public/locales/${file}`)), '');
    assert.deepStrictEqual(sterne, [], `${file}: der Text nennt das Feld, der Stern ist Markup`);
  }
  assert.match(read('../public/utils/html.ts'),
    /export const REQUIRED_MARK = '<span class="required-marker" aria-hidden="true"> \*<\/span>';/);
  // Keine Seite baut den Stern von Hand nach (eine Ausnahme: der schaltbare
  // Stern der Unterkategorie im Budget traegt zusaetzlich `hidden`).
  for (const file of pageSourceFiles()) {
    const hand = (read(`../public/pages/${file}`).match(/<span class="required-marker" aria-hidden="true">/g) ?? []).length;
    assert.equal(hand, 0, `${file}: \${REQUIRED_MARK} statt eines eigenen Spans`);
  }
  // Die 13 Felder, deren Text den Stern verloren hat, tragen ihn als Element.
  const mit = (file, re) => assert.match(read(`../public/pages/${file}`), re, `${file}: ${re}`);
  mit('inventory.js', /t\('common\.nameLabel'\)\}\$\{foreign\(REQUIRED_MARK\)\}/);
  // Mahlzeiten zeichnen mit lit-html (PR 2): der Stern geht als fremdes Markup hinein.
  mit('meals.js', /t\('common\.nameLabel'\)\}\$\{foreign\(REQUIRED_MARK\)\}/);
  mit('pantry.js', /t\('common\.nameLabel'\)\}\$\{foreign\(REQUIRED_MARK\)\}/);
  mit('recipes.js', /t\('common\.nameLabel'\)\}\$\{foreign\(REQUIRED_MARK\)\}/);
  mit('contacts.js', /t\('contacts\.nameGroupLabel'\)\}\$\{foreign\(REQUIRED_MARK\)\}/);
  for (const key of ['loanPrincipalLabel', 'loanAmountLabel', 'loanInstallmentsLabel', 'loanStartMonthLabel']) {
    mit('budget.js', new RegExp(`t\\('budget\\.${key}'\\)\\}\\$\\{foreign\\(REQUIRED_MARK\\)\\}`));
  }
  // Buchung und Umbuchung zeichnen seit Budget PR 2c mit lit-html: der Stern geht als fremdes Markup hinein.
  assert.equal((read('../public/pages/budget.js').match(/t\('budget\.dateLabel'\)\}\$\{foreign\(REQUIRED_MARK\)\}/g) ?? []).length, 2);
  mit('budget.js', /<span id="lm-borrower-label">[\s\S]{0,120}<\/span>\$\{foreign\(REQUIRED_MARK\)\}<\/label>/);
  // Die Abos zeichnen mit lit-html (PR 2): der Stern geht als fremdes Markup hinein.
  for (const key of ['nameLabel', 'amountLabel', 'nextPaymentLabel']) {
    mit('subscriptions.js', new RegExp(`t\\('subscriptions\\.${key}'\\)\\}\\$\\{foreign\\(REQUIRED_MARK\\)\\}`));
  }
  // Seit R24 ist die Waehrung die Wahl im Suffix des Betrags (amountFieldHtml)
  // - eine Wahl ohne leere Option, also ohne eigenen Stern.
  mit('subscriptions.js', /amountFieldHtml\(\{ id: 'subscription-amount', currency: formCurrency, value: subscription\?\.amount \?\? '', currencies: CURRENCY_CODES/);
});

/* R16 Schritt 2b (Critique 2026-10-05: "Ueberschriften im Einstellungsblatt
 * 22/16/20/17px", "'Termine' zweimal als H2"). Gegen den Stand davor rot
 * gelaufen. */
// ── R17, E6: EINE Dialog-Grammatik ──────────────────────────────────────────
// Critique 2026-10-07 (A3 P1, A5 P2): drei Fuss-Grammatiken (Belohnungen ohne
// Abbrechen, Haushaltshilfe mit dem Speichern-Knopf linksbuendig im scrollenden
// Koerper - mobil bei y=1362 in einem 664px-Fenster) und vier Verben fuer
// dieselbe Handlung ("Erstellen", "Hinzufuegen", "Aufgabe erstellen",
// "Speichern"). Die Regel: Fuss = Abbrechen + Primaer am Ende; Anlegen heisst
// "Hinzufuegen", Bearbeiten "Speichern". Gelesen wird das Markup der Funktion,
// die den Dialog oeffnet (test/dialog-grammar.js), die Beschriftung ueber ihren
// deutschen Locale-Wert.
const DIALOG_SOURCES = ['../public/pages/', '../public/components/', '../public/settings/']
  .flatMap((dir) => walkJsFiles(dir));
const dialogSource = (path) => withoutCommentsKeepingLines(read(path));
const deValueOf = (() => {
  const de = JSON.parse(read('../public/locales/de.json'));
  return (key) => {
    const value = key.split('.').reduce((node, part) => node?.[part], de);
    return typeof value === 'string' ? value : undefined;
  };
})();
// Kein Anlegen/Bearbeiten, sondern eine benannte Handlung mit eigenem Verb.
const NAMED_DIALOG_ACTIONS = ['documents.uploadAction'];
// "Erstellen und hinzufuegen": legt einen Gast an UND nimmt ihn in die Gruppe -
// zwei Schritte, die das Verb beide nennen muss.
const COMPOUND_CREATE = ['splitExpenses.createAndAddGuest'];

test('R17 E6: die Scanner der Dialog-Grammatik sehen ihre Gegenfaelle', () => {
  const body = `
function openThing(item) {
  const isEdit = Boolean(item);
  openModal({
    title: isEdit ? t('waste.editType') : t('waste.newType'),
    content: \`<form id="f">
      <input class="form-input" name="n">
      <button class="btn btn--primary" type="submit">\${t('common.save')}</button>
    </form>\`,
  });
}`;
  assert.deepEqual(submitOutsideFooter(body), [4], 'Absenden im Koerper wird gefunden');
  assert.deepEqual(fixedSaveOnTwoCaseDialog(body, deValueOf), [4], 'starres Speichern bei zwei Faellen wird gefunden');
  const footer = `
function openThing(item) {
  openSharedModal({
    title: t('rewards.addReward'),
    content: \`<form id="f">
      <div class="modal-panel__footer">
        <button type="submit" class="btn btn--primary">\${isEdit ? esc(t('common.save')) : esc(t('tasks.emptyAction'))}</button>
      </div>
    </form>\`,
  });
}`;
  assert.deepEqual(submitOutsideFooter(footer), [], 'der Knopf im Fuss ist kein Fund');
  assert.deepEqual(footerWithoutCancel(footer), [3], 'ein Fuss ohne Abbrechen wird gefunden');
  assert.deepEqual(saveBranchPartners(footer), ['tasks.emptyAction']);
  assert.deepEqual(foreignCreateVerbs(footer, deValueOf), ['tasks.emptyAction=Aufgabe erstellen']);
  // Ein Kommentar macht nichts gruen: der Aufrufer schneidet ihn vorher.
  const commented = withoutCommentsKeepingLines(footer.replace('<form id="f">', '<form id="f">\n      <!-- <button data-action="close-modal"> -->'));
  assert.deepEqual(footerWithoutCancel(commented), [3]);
  const good = footer
    .replace('<button type="submit"', '<button type="button" class="btn btn--secondary" data-action="close-modal">${t(\'common.cancel\')}</button>\n        <button type="submit"')
    .replace("t('tasks.emptyAction')", "t('common.add')");
  assert.deepEqual(footerWithoutCancel(good), []);
  assert.deepEqual(saveBranchPartners(good), []);
  assert.deepEqual(foreignCreateVerbs(good, deValueOf), []);
});

test('R17 E6: kein Dialog sendet aus dem scrollenden Koerper, und neben dem Primaerknopf steht Abbrechen', () => {
  const outside = [];
  const lonely = [];
  let dialogs = 0;
  for (const path of DIALOG_SOURCES) {
    const src = dialogSource(path);
    dialogs += dialogSegments(src).length;
    for (const line of submitOutsideFooter(src)) outside.push(`${path}:${line}`);
    for (const line of footerWithoutCancel(src)) lonely.push(`${path}:${line}`);
  }
  assert.ok(dialogs > 100, `der Scanner findet die Dialoge der App (${dialogs})`);
  assert.deepEqual(outside, [], 'der absendende Knopf gehoert in `.modal-panel__footer` (mountFooter hebt ihn an den Blattrand)');
  assert.deepEqual(lonely, [], 'ein Fuss mit absendendem Primaerknopf traegt auch Abbrechen');
});

test('R17 E6: Anlegen heisst "Hinzufuegen", Bearbeiten "Speichern" - in jedem Dialog', () => {
  assert.equal(deValueOf('common.add'), 'Hinzufügen');
  assert.equal(deValueOf('common.save'), 'Speichern');
  const partners = [];
  const fixed = [];
  const verbs = [];
  for (const path of DIALOG_SOURCES) {
    const src = dialogSource(path);
    for (const key of saveBranchPartners(src, NAMED_DIALOG_ACTIONS)) partners.push(`${path}: ${key}`);
    for (const line of fixedSaveOnTwoCaseDialog(src, deValueOf)) fixed.push(`${path}:${line}`);
    for (const hit of foreignCreateVerbs(src, deValueOf, COMPOUND_CREATE)) verbs.push(`${path}: ${hit}`);
  }
  assert.deepEqual(partners, [], 'neben "Speichern" steht als Anlegen-Fall nur `common.add`');
  assert.deepEqual(fixed, [], 'ein Dialog fuer Anlegen UND Bearbeiten nennt beide Faelle am Knopf');
  assert.deepEqual(verbs, [], 'kein Primaerknopf im Dialogfuss nennt das Anlegen "Erstellen" oder "Anlegen"');
});

// ── R17, E12: ein Wort je Sache ─────────────────────────────────────────────
// Critique 2026-10-07 (A7 P2): die Navigation sagt "Übersicht", acht Texte
// sagten "Dashboard"; das Blatt "Integrationen" trug nur Immich und Wetter
// (CalDAV, Mealie, ntfy liegen woanders); "Familie und Rollen" stand neben
// "Rollen und Rechte"; "Recipe-Provider" war nie uebersetzt; und der Rundgang
// beschrieb eine Leiste, die es nicht gibt ("Dashboard und Kalender", "···").
test('R17 E12: die deutsche Oberflaeche nennt die Startseite ueberall "Uebersicht"', () => {
  const de = JSON.parse(read('../public/locales/de.json'));
  const hits = [];
  const walk = (node, path) => {
    for (const [key, value] of Object.entries(node)) {
      const here = path ? `${path}.${key}` : key;
      if (typeof value === 'string') {
        if (/Dashboard|Recipe-Provider/.test(value)) hits.push(`${here}: ${value}`);
      } else if (value && typeof value === 'object') walk(value, here);
    }
  };
  walk(de, '');
  assert.deepEqual(hits, [], 'die Navigation heisst "Übersicht" - kein zweites Wort fuer dieselbe Seite, kein unuebersetzter Fachbegriff');
  assert.equal(de.nav.dashboard, 'Übersicht');
  assert.equal(de.settings.pageIntegrations, 'Fotos und Wetter', 'das Blatt nennt, was es traegt');
  assert.equal(de.settings.pageFamilyRoles, 'Mitglieder', 'nicht "Familie und Rollen" neben "Rollen und Rechte"');
});

test('R17 E12: der Rundgang beschreibt die untere Leiste, die es gibt - in jeder Sprache', () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const offenders = [];
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    const locale = JSON.parse(read(`../public/locales/${file}`));
    const body = locale.onboarding.step2Body;
    // Die Leiste traegt den Knopf "Mehr" (nav.more), keinen "···"-Knopf, und
    // ihre Plaetze sind einstellbar - der Text zaehlt deshalb keine Module auf.
    if (body.includes('···') || !body.includes(locale.nav.more)) offenders.push(`${file}: ${body}`);
    // Der Verweis im Kalender-Leerzustand fuehrt zum Blatt, das die
    // Synchronisation traegt, nicht zu "Fotos und Wetter".
    if (!locale.emptyHint.calendar.includes(locale.settings.pageCalendarModule)) offenders.push(`${file}: ${locale.emptyHint.calendar}`);
  }
  assert.deepEqual(offenders, []);
});

// ── R17, E6: EIN Feldsatz in Dialogen ───────────────────────────────────────
// Critique 2026-10-07 (A5 P2, A2 P2): die Dialoge der Aufteilung schrieben
// `<label>Text<input class="input">` (Label 16px primaer, Betrag 42px/16/500,
// kein Pflicht-Stern trotz `required`) neben dem Budget-Eintrag mit
// `.form-label` 14px sekundaer, `.budget-amount-input` 48px/20/600 und Stern.
// `.input`/`.label` sind Aliasse derselben Regel (layout.css); kanonisch ist
// `.form-input`/`.form-label`. Umgestellt sind Aufteilung und Schichtplan -
// die uebrigen Dateien stehen als Arbeitsvorrat in ALIAS_PENDING, und die
// Liste darf nur schrumpfen.
const ALIAS_PENDING = new Set([
  '../public/pages/tasks/dialogs/reminder.ts', '../public/pages/tasks/dialogs/rotation.ts',
  '../public/pages/tasks/dialogs/sync-target.ts', '../public/pages/tasks/dialogs/tags.ts',
  '../public/pages/tasks/dialogs/task-form.ts', '../public/pages/documents/dialogs/document-fields.ts',
  '../public/pages/documents/dialogs/document.ts', '../public/pages/documents/dialogs/folder-upload.ts',
  '../public/pages/documents/dialogs/folder.ts',
  '../public/pages/rewards/dialogs/bonus.ts', '../public/pages/rewards/dialogs/redeem.ts',
  '../public/pages/rewards/dialogs/reward.ts', '../public/pages/rewards/money/account.ts',
  '../public/pages/rewards/money/book.ts', '../public/pages/rewards/money/format.ts',
  '../public/pages/rewards/money/plan.ts', '../public/pages/rewards/money/request.ts',
  '../public/pages/calendar/event-form.ts', '../public/pages/setup/index.ts',
  '../public/pages/join/index.ts', '../public/pages/login/index.ts', '../public/pages/reset-password/index.ts',
  '../public/pages/forgot-password/index.ts', '../public/components/user-multi-select.ts',
  '../public/components/tag-manager.ts',
  // The two fields of a comment: always .input, unseen while the component set className.
  '../public/components/comments/thread.ts',
]);

test('R17 E6: Dialog-Markup traegt `.form-label`/`.form-input`, nicht die Alias-Klassen', () => {
  assert.deepEqual(aliasFieldClasses('<label class="label" for="x">a</label><input class="input wide">'), ['label', 'input wide'],
    'Gegenfall: der Scanner sieht die Alias-Klassen');
  assert.deepEqual(aliasFieldClasses('<span class="form-label">a</span><input class="form-input input-group__field">'), [],
    'und nur sie - kein Treffer auf Namen, die das Wort nur enthalten');
  const offenders = [];
  const cleared = [];
  for (const path of DIALOG_SOURCES) {
    const count = aliasFieldClasses(dialogSource(path)).length;
    if (count && !ALIAS_PENDING.has(path)) offenders.push(`${path}: ${count}`);
    if (!count && ALIAS_PENDING.has(path)) cleared.push(path);
  }
  assert.deepEqual(offenders, [], 'neuer Code schreibt `.form-input`/`.form-label`');
  assert.deepEqual(cleared, [], 'umgestellt - dann raus aus ALIAS_PENDING, sonst wird die Liste eine Allowlist');
});

/* DER SATZ DES SERVERS ERREICHT DIE OBERFLAECHE NICHT (#1909).
 *
 * Der Server benennt den Fall (`reason`), die App besitzt den Satz: eine Seite
 * macht aus einem gefangenen Fehler ueber `errorSentence()`
 * (utils/friendly-error.ts) den Satz des Falls oder den allgemeinen. Wer
 * stattdessen `err.data.error` liest, zeigt den Text des Servers - englisch
 * oder deutsch, in keiner Sprache des Nutzers ("Unbekannte Liste." in einer
 * englischen Sitzung).
 *
 * GEPRUEFT WIRD DAS LESEN, NICHT EINE SCHREIBWEISE: jedes `error` an einem
 * `data` (`err.data.error`, `e.data?.error`, `error?.data?.error`,
 * `data['error']`, eine Destrukturierung aus `data`), in Code - Kommentare und
 * Zeichenketten sind vorher herausgeschnitten, ein auskommentierter Verstoss
 * zaehlt also nicht und ein Kommentar macht nichts gruen.
 *
 * RATCHET: die noch offenen Dateien stehen mit ihrer Zahl hier. Die Zahl darf
 * sinken (dann hier nachziehen), nie steigen; eine Datei, die nicht in der
 * Liste steht, steht auf 0. Der Einkauf (pages/shopping/,
 * utils/kitchen-transfer.ts) ist die erste Seite auf 0.
 *
 * GRENZE: `err.message` traegt bei einem ApiError denselben Text; das misst die
 * zweite Regel darunter.
 */
const SERVER_TEXT_READS = [
  /\bdata\s*(?:\?\.|\.)\s*error\b(?!\s*[:(])/g,
  /\bdata\s*(?:\?\.)?\[\s*(['"`])error\1\s*\]/g,
  /\{[^{}=;]*\berror\b[^{}=;]*\}\s*=\s*[^;\n]*\bdata\b/g,
  /\bdata\s*:\s*\{[^{}]*\berror\b[^{}]*\}\s*\}\s*=/g,
];

// Zeichenketten bleiben stehen, damit `data['error']` lesbar bleibt; ein Treffer
// IN einer Zeichenkette faellt ueber die geleerte Fassung heraus.
function countServerTextReads(source) {
  const code = withoutCommentsKeepingLines(source);
  const blank = withoutCommentsKeepingLines(source, { blankLiterals: true });
  let count = 0;
  for (const pattern of SERVER_TEXT_READS) {
    for (const hit of code.matchAll(pattern)) {
      // Der Anfang des Treffers (`data`, `{`) muss Code sein, kein Literal.
      if (blank[hit.index] === code[hit.index]) count += 1;
    }
  }
  return count;
}

// Wer den Satz BAUT, liest den Text des Servers zu Recht.
const SERVER_TEXT_OWNERS = new Set([
  'api.ts',                    // setzt `message` und `data.error` des ApiError
  'utils/friendly-error.ts',   // isServiceWorkerOffline erkennt am `data.error` das Offline-Signal von sw.js
]);

// Datei -> Zahl der Stellen, die den Text des Servers noch lesen. Nur senken.
//
// EINE ANHEBUNG, einmalig: #1243 (mehrere lokale Kalender) entstand vor #1909
// und brachte drei Stellen mit - zwei Toasts im Kalender-Manager (Anlegen,
// Loeschen) und die Fehlerzeile von wireConfirmation in components/modal/confirm-answer.ts.
// Der allgemeine Satz naehme dort z. B. der Namenspruefung (400) die Ursache,
// deshalb stieg hier die Zahl (pages/calendar.js 5 -> 7, components/modal/
// 0 -> 1) statt dass die Stellen blind umgestellt wurden. Die Kalender-Scheibe
// von #1909 raeumt sie mit eigenen Gruenden und Saetzen ab. Die beiden Toasts
// des Kalender-Managers sind abgeraeumt (calendar 7 -> 5), danach Speichern,
// ICS-Zuruecksetzen und die drei Loeschwege eines Termins (calendar 5 -> 0).
//
// `settings/module-install-errors.ts` liest den Text nur noch an EINER Stelle,
// und bewusst: `bad_manifest` setzt die Angabe des Modul-Laders (welches Feld
// in module.json fehlt) in einen uebersetzten Satz - eine Angabe zum Modul fuer
// den, der es installiert, kein Satz an seiner Stelle (#1909).
const SERVER_TEXT_OPEN = new Map([
  ['settings/module-install-errors.ts', 1],
]);

test('der Leser fuer den Servertext sieht jede Schreibweise und keinen Kommentar (#1909)', () => {
  for (const [source, expected] of [
    ["showToast(err.data?.error ?? t('common.errorGeneric'), 'danger');", 1],
    ['showToast(e.data.error);', 1],
    ['el.textContent = error?.data?.error || fallback;', 1],
    ["const text = err.data['error'];", 1],
    ['const text = err.data?.["error"];', 1],
    ['const { error } = err.data;', 1],
    ['const { error: text, code } = err?.data ?? {};', 1],
    ['const { data: { error } } = err;', 1],
    ['const data = err.data;\nshowToast(data.error);', 1],
    ['toast(`${err.data.error}`);', 1],
    ['a(err.data?.error); b(err.data?.error);', 2],
    // Kein Lesen des Servertexts:
    ['// showToast(err.data?.error)', 0],
    ['/* err.data.error */ showToast(errorSentence(err));', 0],
    ["const hint = 'err.data.error';", 0],
    ['showToast(errorSentence(err)); // nie err.data.error', 0],
    ['const reason = err.data?.reason;', 0],
    ['const { errors } = res.data;', 0],
    ['const errorCount = res.data.errorCount;', 0],
  ]) {
    assert.equal(countServerTextReads(source), expected, source);
  }
});

test('keine Seite zeigt den Text des Servers ohne Zuordnung, die offenen stehen als Zahl (#1909)', () => {
  const counts = new Map();
  let files = 0;
  for (const path of walkJsFiles('../public/')) {
    const name = path.slice('../public/'.length);
    if (name.startsWith('vendor/') || SERVER_TEXT_OWNERS.has(name)) continue;
    files += 1;
    const count = countServerTextReads(read(path));
    if (count) counts.set(name, count);
  }
  assert.ok(files > 150, `nur ${files} Dateien gelesen - der Scan greift nicht mehr`);

  const grown = [];
  const shrunk = [];
  for (const [name, count] of counts) {
    const allowed = SERVER_TEXT_OPEN.get(name) ?? 0;
    if (count > allowed) grown.push(`${name}: ${count} (erlaubt ${allowed})`);
  }
  for (const [name, allowed] of SERVER_TEXT_OPEN) {
    const count = counts.get(name) ?? 0;
    if (count < allowed) shrunk.push(`${name}: ${count} (Liste sagt ${allowed})`);
  }
  assert.deepEqual(grown, [],
    'Eine Stelle liest `err.data.error` und zeigt damit den Satz des Servers statt den der App. '
    + 'errorSentence(err, fallbackKey) aus utils/friendly-error.ts nehmen; ein Fall, den ein Nutzer erreicht, '
    + 'bekommt am Server einen `reason` und in CASE_MESSAGES einen Schluessel.');
  assert.deepEqual(shrunk, [],
    'Eine Datei liest den Servertext seltener als die Liste sagt - SERVER_TEXT_OPEN auf die neue Zahl senken '
    + '(bei 0 den Eintrag streichen), sonst darf die Zahl unbemerkt wieder steigen.');
  // Der Einkauf steht als Ordner: der Zaehler schluesselt echte Dateipfade, `pages/shopping.js` gibt es nicht mehr.
  const shoppingParts = pageSourceFiles().filter((file) => file.startsWith('shopping/')).map((file) => `pages/${file}`);
  assert.ok(shoppingParts.length > 1, 'Reichweite: die Teile des Einkaufs stehen');
  for (const name of [...shoppingParts, 'pages/waste.js', 'pages/health.js', 'settings/pages/modules-health.ts', 'utils/kitchen-transfer.ts', 'components/category-manager/index.ts',
    'pages/documents.js', 'utils/document-folder-delete.ts', 'pages/subscriptions.js',
    'pages/inventory.js', 'pages/notes.js', 'pages/contacts.js', 'pages/birthdays.js', 'pages/tasks.js',
    ...['comments', 'note', 'status', 'subtasks', 'writes'].map((part) => `components/task-detail/${part}.ts`), 'components/modal/confirm-answer.ts', 'pages/schedule.js',
    'components/quick-links-manager.ts', 'settings/pages/modules-kitchen.ts', 'pages/calendar.js',
    'settings/pages/admin-immich.ts', 'pages/dashboard.js', 'pages/meals.js', 'pages/pantry.js']) {
    assert.equal(SERVER_TEXT_OPEN.has(name), false, `${name} steht auf 0 und gehoert nicht in die Liste`);
  }
});

/* DIE ZWEITE TUER: `err.message` (#1909).
 *
 * api.js setzt `message` des ApiError auf denselben Text wie `data.error`, und
 * ein Netz- oder Ladefehler traegt dort den Satz des Browsers - beides
 * unuebersetzt. Der Leser darueber sieht nur `data.error`.
 *
 * EINE REGEL UEBER ALLE DATEIEN unter public/, keine Liste der fertigen Module:
 * - Ein Toast zeigt nie den Text eines Fehlers: nicht direkt, nicht ueber eine
 *   Hilfsfunktion derselben Datei. Dafuer gibt es keine Ausnahme und keine Zahl.
 * - Jedes andere Lesen (Fehlerzeile im Formular, Ladefehler) ist ein Ratchet:
 *   die offenen Dateien stehen mit ihrer Zahl in ERROR_MESSAGE_OPEN, eine Datei,
 *   die nicht in der Liste steht, steht auf 0.
 * - Wo der Text des Servers fuer den Admin bewusst sichtbar bleibt, geht er
 *   durch errorSentenceWithDetail, und jede Datei steht mit Grund in
 *   TECHNICAL_DETAIL_SITES.
 */
function countErrorMessageReads(source) {
  const code = withoutCommentsKeepingLines(source, { blankLiterals: true });
  // Ein Vergleich mit einem eigenen Wurf zeigt nichts an.
  return [...code.matchAll(/\b(?:[\w$]*[eE]rr(?:or)?|e|ex|reason)\s*(?:\?\.|\.)\s*message\b(?!\s*[!=]==)/g)].length;
}

// Ende der Klammer, die bei `open` aufgeht. Der Text kommt mit geleerten Literalen.
function closingIndex(code, open) {
  const pairs = { '(': ')', '{': '}' };
  const close = pairs[code[open]];
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === code[open]) depth += 1;
    else if (code[i] === close && --depth === 0) return i;
  }
  return code.length;
}

// Funktionen derselben Datei, die den Text eines Fehlers zurueckgeben koennten.
function errorTextHelpers(code) {
  const names = new Set();
  const declarations = /\bfunction\s+([\w$]+)\s*\(|\b(?:const|let)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^()]*\)|[\w$]+)\s*=>\s*/g;
  for (const hit of code.matchAll(declarations)) {
    const after = hit.index + hit[0].length;
    let body;
    if (hit[1]) {
      const params = closingIndex(code, after - 1);
      const open = code.indexOf('{', params);
      body = code.slice(open, closingIndex(code, open) + 1);
    } else if (code[after] === '{') {
      body = code.slice(after, closingIndex(code, after) + 1);
    } else {
      body = code.slice(after, code.indexOf('\n', after));
    }
    if (countErrorMessageReads(body) > 0 || countServerTextReads(body) > 0) names.add(hit[1] ?? hit[2]);
  }
  return names;
}

// Felder, in denen der Server den Text eines Fehlers als Wert mitschickt statt
// als Fehler (#2566): `res.syncError` beim Anlegen eines Kalender-Abos zeigte
// den englischen Satz im Toast, und der Leser oben sah nur `.message`.
const ERROR_TEXT_FIELD = /(?:\?\.|\.)\s*(?:syncError|lastError|last_error)\b/;

function rawToasts(source) {
  const code = withoutCommentsKeepingLines(source, { blankLiterals: true });
  const helpers = errorTextHelpers(code);
  const raw = [];
  for (const hit of code.matchAll(/\b(?:showToast|toast)\s*(?:\?\.\s*)?\(/g)) {
    const open = hit.index + hit[0].length - 1;
    const args = code.slice(open, closingIndex(code, open) + 1);
    const viaHelper = [...helpers].some((name) => new RegExp(`(?<![\\w$.])${name.replaceAll('$', '\\$')}\\s*\\(`).test(args));
    if (/(?:\?\.|\.)\s*message\b/.test(args) || ERROR_TEXT_FIELD.test(args) || countServerTextReads(args) > 0 || viaHelper) {
      raw.push(args.replace(/\s+/g, ' ').trim());
    }
  }
  return raw;
}

// Wer den Fehlertext als Diagnose liest, nicht als Satz fuer den Nutzer.
const ERROR_MESSAGE_OWNERS = new Set([
  'utils/friendly-error.ts',      // erkennt am Text des Browsers den Netzfehler
  'shell/router/error-card.ts', 'shell/router/global-events.ts', // aufklappbare Details und Konsole
  'utils/empty-state.ts',         // aufklappbare Details des Fehlerzustands
  'utils/session-unreachable.ts', // Diagnosezeile der Anmeldeseite
]);

// Datei -> Zahl der Stellen, die den Fehlertext noch ausserhalb eines Toasts
// lesen. Nur senken. Seit der letzten Scheibe von #1909 leer: jede Datei steht
// auf 0, und eine neue Stelle ist rot. Eine Fehlerzeile, an der die Pruefung
// des Servers die Ursache nennt, braucht dort einen `reason`; ein blindes
// errorSentence nimmt dem Nutzer die Ursache.
const ERROR_MESSAGE_OPEN = new Map([]);

// Datei -> Stellen, an denen der Admin den Text des Servers im Rahmen eines
// uebersetzten Satzes sieht, und warum. Alle sprechen mit einem FREMDEN Dienst,
// den nur der Admin einrichtet und reparieren kann: der Allgemeinsatz nimmt ihm
// genau die Angabe, mit der er den Fehler findet ("401 Unauthorized", "507",
// "Insufficient permissions"). Solche Texte kommen vom fremden Dienst oder
// nennen die Einstellung und haben keine endliche Liste von Faellen.
const TECHNICAL_DETAIL_SITES = new Map([
  ['settings/pages/admin-backup/webdav.ts', [2, 'Verbindungstest und Handlauf des WebDAV-Backups: Antwort des fremden Servers']],
  ['settings/pages/documents-storage.ts', [5, 'WebDAV/Google Drive: Verbindungstest, Speichern und Trennen pruefen gegen den fremden Speicher und bestehende Dokumente']],
  ['settings/pages/sync-calendar/apple.ts', [1, 'Abgleich mit Apple: Antwort des fremden Servers']],
  ['settings/pages/sync-calendar/caldav.ts', [1, 'Kalender von CalDAV neu lesen: Antwort des fremden Servers']],
  ['settings/pages/sync-calendar/common.ts', [1, 'Verbinden eines CalDAV- oder Apple-Kontos (connectErrorSentence, ausser den Faellen aus CASE_MESSAGES): Antwort des fremden Servers']],
  ['settings/pages/sync-calendar/outlook.ts', [2, 'Aktualisieren und Abgleich von Outlook: Antwort des fremden Servers']],
  ['settings/pages/sync-contacts.ts', [1, 'CardDAV-Abgleich und Aktualisieren: connection_failed traegt die Antwort des fremden Servers']],
  ['settings/pages/sync-reminders.ts', [2, 'Aktualisieren der Erinnerungslisten und ihr erster Abruf je Konto (fragt den CalDAV-Server selbst, getReminderLists): Antwort des fremden Servers']],
]);

function countTechnicalDetailCalls(source) {
  const code = withoutCommentsKeepingLines(source, { blankLiterals: true });
  return [...code.matchAll(/\berrorSentenceWithDetail\s*\(/g)].length;
}

test('der Leser fuer err.message sieht jede Schreibweise und keinen Kommentar (#1909)', () => {
  for (const [source, expected] of [
    ["el.textContent = error?.message || '';", 1],
    ['showToast(err.message);', 1],
    ['showToast(e?.message ?? fallback); log(ex.message);', 2],
    ['showToast(reloadErr.message);', 1],
    ["if (error?.message === 'FASTING_OFFLINE') return t('x');", 0],
    ['// showToast(err.message)', 0],
    ["const hint = 'err.message';", 0],
    ['const { message } = t;', 0],
    ['showToast(errorSentence(err));', 0],
  ]) {
    assert.equal(countErrorMessageReads(source), expected, source);
  }
});

test('der Toast-Leser sieht den Fehlertext in jeder Form und keinen Satz der App (#1909)', () => {
  for (const [source, expected] of [
    ["showToast(err.message || t('common.errorGeneric'), 'danger');", 1],
    ["window.yuvomi?.showToast(err.message, 'danger');", 1],
    ["window.yuvomi?.showToast?.(err.message ?? t('common.errorGeneric'), 'danger');", 1],
    ["toast(active ? t('x') : err.message, 'danger');", 1],
    ['showToast(`Fehler: ${err.message}`, "danger");', 1],
    ["showToast(\n  err?.message,\n  'danger',\n);", 1],
    ["const fail = (error) => showToast(error?.message || t('x'), 'danger');", 1],
    ["showToast(result.message);", 1],
    ["showToast(err.data?.error ?? t('x'));", 1],
    // Fehlertext als Feld einer Antwort (#2566).
    ["showToast(`${t('x')}: ${res.syncError}`, 'danger');", 1],
    ["showToast(account?.lastError, 'danger');", 1],
    ["showToast(drive.last_error);", 1],
    // Ueber eine Hilfsfunktion derselben Datei.
    ["function text(err) { return err?.message || t('x'); }\nshowToast(text(err), 'danger');", 1],
    ["const text = (err) => err.message;\nshowToast(text(err));", 1],
    ["const text = (err) => {\n  return err.data.error;\n};\nshowToast(text(err));", 1],
    // Kein roher Text:
    ["showToast(errorSentence(err), 'danger');", 0],
    ["showToast(errorSentence(err, 'settings.x'), 'danger');", 0],
    ["showToast(errorSentenceWithDetail(err, 'settings.x'), 'danger');", 0],
    ["showToast(t('settings.saved'), 'success');", 0],
    ["showToast('err.message');", 0],
    ["// showToast(err.message)", 0],
    ["function text(err) { return errorSentence(err); }\nshowToast(text(err));", 0],
    ["function text(err) { return err.message; }\nshowToast(myText(err));", 0],
    ["function showToast(message, tone) { window.yuvomi?.showToast(message, tone); }", 0],
    ["showToast(message, 'danger');", 0],
    ["showToast(`${t('x')}: ${sentence}`, 'danger');", 0],
    ["showToast(t('settings.syncError'), 'danger');", 0],
  ]) {
    assert.equal(rawToasts(source).length, expected, source);
  }
});

test('kein Toast zeigt den Text eines Fehlers, in keiner Datei (#1909)', () => {
  const raw = [];
  let toasts = 0;
  for (const path of walkJsFiles('../public/')) {
    const name = path.slice('../public/'.length);
    if (name.startsWith('vendor/')) continue;
    const source = read(path);
    toasts += source.match(/\bshowToast\b/g)?.length ?? 0;
    for (const args of rawToasts(source)) raw.push(`${name}: ${args}`);
  }
  assert.ok(toasts > 400, `nur ${toasts} Toasts gesehen - der Scan greift nicht mehr`);
  assert.deepEqual(raw, [],
    'Ein Toast zeigt den Text eines Fehlers: englisch vom Server oder vom Browser, in keiner Sprache des Nutzers. '
    + 'errorSentence(err, fallbackKey) aus utils/friendly-error.ts nehmen; ein Fall, den ein Nutzer erreicht, '
    + 'bekommt am Server einen `reason` und in CASE_MESSAGES einen Schluessel.');
});

test('err.message wird nur noch dort gelesen, wo die Liste es sagt (#1909)', () => {
  const counts = new Map();
  for (const path of walkJsFiles('../public/')) {
    const name = path.slice('../public/'.length);
    if (name.startsWith('vendor/') || ERROR_MESSAGE_OWNERS.has(name)) continue;
    const count = countErrorMessageReads(read(path));
    if (count) counts.set(name, count);
  }
  const grown = [...counts]
    .filter(([name, count]) => count > (ERROR_MESSAGE_OPEN.get(name) ?? 0))
    .map(([name, count]) => `${name}: ${count} (erlaubt ${ERROR_MESSAGE_OPEN.get(name) ?? 0})`);
  const shrunk = [...ERROR_MESSAGE_OPEN]
    .filter(([name, allowed]) => (counts.get(name) ?? 0) < allowed)
    .map(([name, allowed]) => `${name}: ${counts.get(name) ?? 0} (Liste sagt ${allowed})`);
  assert.deepEqual(grown, [],
    'Eine Stelle liest `.message` eines Fehlers - errorSentence(err, fallbackKey) nehmen.');
  assert.deepEqual(shrunk, [],
    'Eine Datei liest `.message` seltener als die Liste sagt - ERROR_MESSAGE_OPEN senken '
    + '(bei 0 den Eintrag streichen), sonst darf die Zahl unbemerkt wieder steigen.');
});

test('der Text des Servers bleibt nur dort technisch, wo ein Grund steht (#1909)', () => {
  const counts = new Map();
  for (const path of walkJsFiles('../public/')) {
    const name = path.slice('../public/'.length);
    if (name.startsWith('vendor/') || name === 'utils/friendly-error.ts') continue;
    const count = countTechnicalDetailCalls(read(path));
    if (count) counts.set(name, count);
  }
  assert.deepEqual(Object.fromEntries(counts),
    Object.fromEntries([...TECHNICAL_DETAIL_SITES].map(([name, [count]]) => [name, count])),
    'errorSentenceWithDetail zeigt Text des Servers: nur fuer die Antwort eines fremden Dienstes an den Admin, '
    + 'mit Grund in TECHNICAL_DETAIL_SITES. Alles andere nimmt errorSentence.');
});

/* DER GESPEICHERTE FEHLERTEXT EINER ABFUHR-QUELLE (#1909, dritte Abfuhr-Scheibe).
 *
 * `source.last_error` ist der englische Text des Servers ("No calendar entries
 * in the response") - er traegt denselben Satz wie `err.data.error`, nur auf
 * einem Datensatz statt an einem Fehler, und der Leser darueber sieht ihn
 * nicht. Die Seite darf ihn als Wahrheitswert lesen (gibt es einen
 * Fehlschlag?), aber nie ausgeben: den Satz baut sie aus
 * `last_error_reason`/`last_error_params`.
 */
function countLastErrorOutputs(source) {
  const code = withoutCommentsKeepingLines(source);
  const blank = withoutCommentsKeepingLines(source, { blankLiterals: true });
  let count = 0;
  for (const hit of code.matchAll(/(?:\besc\s*\(|\$\{|textContent\s*=|showToast\s*\()\s*[\w$.?\s]*\b(last_error)\s*(?:[)};,]|\|\||\?\?)/g)) {
    // `last_error` selbst muss Code sein, kein Text in einem Literal.
    const at = hit.index + hit[0].lastIndexOf('last_error');
    if (blank[at] === code[at]) count += 1;
  }
  return count;
}

test('der Zaehler fuer last_error sieht die Ausgabe, nicht die Frage (#1909)', () => {
  for (const [source, expected] of [
    ['`<p>${esc(source.last_error)}</p>`', 1],
    ['el.textContent = source?.last_error;', 1],
    ['`${source.last_error}`', 1],
    ['showToast(source.last_error || fallback);', 1],
    ["`${source.last_error ? `<p>${esc(lastFailureSentence(source))}</p>` : ''}`", 0],
    ["if (source.last_error) return { code: 'error' };", 0],
    ['// esc(source.last_error)', 0],
    ["const hint = 'esc(source.last_error)';", 0],
    ['const { last_error_reason } = source;', 0],
  ]) {
    assert.equal(countLastErrorOutputs(source), expected, source);
  }
});

test('die Abfuhr-Seite gibt den gespeicherten Fehlertext einer Quelle nie aus (#1909)', () => {
  assert.equal(countLastErrorOutputs(read('../public/pages/waste.js')), 0,
    'pages/waste.js gibt `last_error` aus - den Satz aus last_error_reason/last_error_params bauen (lastFailureSentence)');
});

/* DER GESPEICHERTE FEHLERTEXT EINES REZEPTDIENST-KONTOS (#1909, Migration 255).
 *
 * `account.lastError` (GET /recipe-providers/status) ist der rohe Text des
 * Adapters oder des Netzes ("Mealie request failed (401)", "getaddrinfo
 * ENOTFOUND mealie"). Die Kuechen-Einstellungen duerfen ihn als Wahrheitswert
 * lesen (gibt es einen Fehlschlag?), aber nie als WERT weitergeben - nicht an
 * t() als Platzhalter, nicht in die Details der Karte, nicht in einen Text.
 * Den Satz bauen sie aus `lastErrorReason`/`lastErrorParams` (lastErrorSentence).
 */
function countLastErrorValueUses(source) {
  const code = withoutCommentsKeepingLines(source);
  const blank = withoutCommentsKeepingLines(source, { blankLiterals: true });
  let count = 0;
  for (const hit of code.matchAll(/(?:[:(,]|\bpush\s*\(|textContent\s*=|\$\{)\s*[\w$.?]*\blastError\s*(?:[)},;]|\|\||\?\?)/g)) {
    const at = hit.index + hit[0].lastIndexOf('lastError');
    if (blank[at] !== code[at]) continue; // Text in einem Literal
    // Die Bedingung eines `if (...)` ist eine Frage, keine Ausgabe.
    if (hit[0].startsWith('(') && /\b(?:if|while)\s*$/.test(code.slice(0, hit.index))) continue;
    count += 1;
  }
  return count;
}

test('der Zaehler fuer lastError sieht die Weitergabe als Wert, nicht die Frage (#1909)', () => {
  for (const [source, expected] of [
    ["if (account.lastError) details.push(t('settings.recipeProviderLastError', { message: account.lastError }));", 1],
    ['details.push(account.lastError);', 1],
    ['el.textContent = account?.lastError;', 1],
    ['`${account.lastError}`', 1],
    ['showToast(account.lastError || fallback);', 1],
    ["if (account.lastError) details.push(t('settings.recipeProviderLastError', { message: lastErrorSentence(account) }));", 0],
    ["status: account.lastError\n      ? t('settings.notConnected')\n      : t('settings.connected'),", 0],
    ["tone: account.lastError ? 'danger' : 'neutral',", 0],
    ['// { message: account.lastError }', 0],
    ["const hint = '{ message: account.lastError }';", 0],
    ['const { lastErrorReason, lastErrorParams } = account;', 0],
  ]) {
    assert.equal(countLastErrorValueUses(source), expected, source);
  }
});

test('die Kuechen-Einstellungen geben den gespeicherten Fehlertext eines Rezeptdienstes nie aus (#1909)', () => {
  assert.equal(countLastErrorValueUses(read('../public/settings/pages/modules-kitchen.ts')), 0,
    'settings/pages/modules-kitchen.ts gibt `lastError` als Wert weiter - den Satz aus lastErrorReason/lastErrorParams bauen (lastErrorSentence)');
});

/* DER HINWEIS EINES IMPORTS (#1909). Eine Zeile unter der Vorschau traegt
 * neben `code` den englischen Satz des Servers (`message`, z. B. "3 calendar
 * entries were skipped ..."). Die Seite sagt fuer jeden Code ihren eigenen
 * Satz, und fuer einen Code, den sie (noch) nicht kennt, den allgemeinen -
 * `diag.message` liest sie nie. Und jeder Code, den der Import vergibt, hat
 * auf der Seite seinen Satz, sonst stuende dort fuer einen bekannten Fall der
 * allgemeine. */
test('die Abfuhr-Seite sagt zu jedem Import-Hinweis ihren Satz, nie den des Servers (#1909)', () => {
  const page = read('../public/pages/waste.js');
  const code = withoutCommentsKeepingLines(page, { blankLiterals: true });
  assert.equal([...code.matchAll(/\bdiag\s*(?:\?\.|\.)\s*message\b/g)].length, 0,
    'pages/waste.js liest `diag.message` - den Satz aus IMPORT_DIAGNOSTIC_LABEL_KEYS nehmen, sonst waste.importDiagnosticOther');
  const mapped = new Set([...page.match(/const IMPORT_DIAGNOSTIC_LABEL_KEYS = \{([^}]*)\}/)[1].matchAll(/^\s*([a-z_]+):/gm)].map((m) => m[1]));
  const server = read('../server/services/waste-import.js');
  const codes = new Set([...server.matchAll(/\bcode:\s*'([a-z_]+)'/g)].map((m) => m[1]));
  assert.ok(codes.size >= 6, `nur ${codes.size} Codes im Import gefunden - der Leser greift nicht mehr`);
  for (const name of codes) assert.ok(mapped.has(name), `Import-Hinweis ${name} hat auf der Seite keinen Satz`);
});

/* ────────────────────────────────────────────────────────────────────────────
 * Die offene Auswahlliste bleibt im Theme (#2022)
 *
 * Die randlose Auswahl der Formularzeile (layout.css, `.form-row__control >
 * select`) ist in Ruhe durchsichtig. Chrome unter Windows malt die offene
 * Liste mit der Flaeche des `select`, und wo die durchsichtig ist, mit der
 * Vorgabe seines Farbschemas - weiss, solange niemand `color-scheme` setzt.
 * Der Text der Optionen erbt dagegen die helle Dark-Schrift: hell auf weiss,
 * unlesbar, sobald die Maus die Zeile verlaesst (dann faellt die
 * Hover-Flaeche weg). Zwei Zusagen halten das: das Farbschema folgt beiden
 * Dark-Wegen (System und ausdrueckliche Wahl), und die Option traegt selbst
 * eine deckende Flaeche samt Schrift aus den Tokens.
 * ──────────────────────────────────────────────────────────────────────────── */
test('die offene Auswahlliste traegt Flaeche und Farbschema des Themes (#2022)', () => {
  const tokensCss = readFileSync(new URL('../public/styles/tokens.css', import.meta.url), 'utf8');
  const decl = (body, prop) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+)`))?.[1].trim();

  const baseRoot = rootBody(tokensCss);
  assert.ok(baseRoot, 'die Basisregel `:root` in tokens.css wurde nicht gefunden');
  assert.equal(decl(baseRoot, 'color-scheme'), 'light',
    'die Basis von tokens.css nennt ihr Farbschema nicht (`color-scheme: light`)');

  for (const [name, block] of [['System-Dark', darkSchemeBlock(tokensCss)], ['data-theme="dark"', darkAttrBlock(tokensCss)]]) {
    assert.ok(block, `der Dark-Block (${name}) in tokens.css wurde nicht gefunden`);
    assert.equal(decl(block[1], 'color-scheme'), 'dark',
      `der Dark-Block (${name}) setzt kein \`color-scheme: dark\` - die offene Auswahlliste und andere native Teile bleiben hell`);
  }

  const layoutCss = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');
  const parts = (rule) => rule.selector.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
  const optionRules = [...eachRule(layoutCss)].filter((rule) => rule.at.length === 0
    && parts(rule).includes('select.form-input option') && parts(rule).includes('select.input option'));
  assert.equal(optionRules.length, 1, 'layout.css hat keine (oder mehr als eine) Regel `select.form-input option, select.input option`');
  const [option] = optionRules;
  assert.match(decl(option.body, 'background-color') ?? '', /^var\(--color-[\w-]+\)$/,
    'die Option braucht eine deckende Flaeche aus einem Token - durchsichtig malt Chrome sie weiss');
  assert.equal(decl(option.body, 'color'), 'var(--color-text-primary)',
    'die Option traegt ihre Schrift selbst, sonst erbt sie die Sekundaerfarbe der randlosen Auswahl');
});

/* ────────────────────────────────────────────────────────────────────────────
 * ZEILEN NACH R18 (D6) UND LISTENTYPOGRAFIE (D8), Critique 2026-10-16
 *
 * Jede Zusage hier war vor der Umsetzung rot (Gegenprobe per Dateikopie):
 * Geburtstage klappten den Mehr-Knopf auf Touch per clip-path weg, die gepinnte
 * Einstellungen-Zeile trug Streifen und Toenung, eine Zeile mit Mehr-Knopf
 * zeigte zusaetzlich den Wisch-Chevron, angepinnte Notizen trugen eine zweite
 * Kartenhaut, Kontakte ein Icon im Gruppenkopf, Notizen einen 20px-Kopf, die
 * Haushaltshilfe Icons in vier Reitern.
 *
 * Guard-Ebene: Struktur (Stylesheet und Quelltext); der Browserlauf liegt im
 * Handoff (impl-G3).
 * ──────────────────────────────────────────────────────────────────────────── */
test('D6: der Mehr-Knopf der Geburtstagszeile steht auch auf Touch - kein Wegklappen per Geste', () => {
  const css = read('../public/styles/birthdays.css');
  const hides = [...eachRule(css)].filter(({ selector, body }) => /\.birthday-item__actions(?![\w-])/.test(selector)
    && /clip-path\s*:\s*inset|display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0\b/.test(body))
    .map(({ selector, at }) => `${at.join(' ')} ${selector}`.trim());
  assert.deepEqual(hides, [], 'birthdays.css versteckt den Mehr-Knopf - auf Touch bliebe nur Wischen (R18/D6)');
  assert.match(read('../public/pages/birthdays.js'), /rowMenuHtml\(\{\s*id: `birthday-menu-\$\{birthday\.id\}`/,
    'die Zeile traegt den geteilten Mehr-Knopf');
});

test('D6: eine Zeile mit sichtbarem Mehr-Knopf zeigt keinen Wisch-Chevron', () => {
  const layout = read('../public/styles/layout.css');
  const off = [...eachRule(layout)].find(({ selector, at }) => at.length === 0
    && selector.split(',').map((s) => s.trim()).includes('.swipe-row:has(.row-action--more)::after'));
  assert.match(off?.body ?? '', /content\s*:\s*none/,
    'der Wisch-Chevron ("tippe fuer Detail") faellt weg, wo der Mehr-Knopf am Zeilenende steht');
});

test('Sidebar: der gepinnte Eintrag (Einstellungen) traegt dieselbe Pille, keinen Streifen und keine Toenung', () => {
  const layout = read('../public/styles/layout.css');
  const glass = read('../public/styles/glass.css');
  const active = (src) => [...eachRule(src)].filter(({ selector }) => selector.split(',').map((s) => s.trim())
    .some((s) => /^\.nav-sidebar \.nav-item\[aria-current="page"\](?:::before)?$/.test(s)));
  for (const { selector, body } of [...active(layout), ...active(glass)]) {
    assert.doesNotMatch(body, /\bbackground(?:-color)?\s*:/, `${selector}: statische Toenung am aktiven Eintrag`);
    assert.doesNotMatch(selector, /::before/, `${selector}: der alte 3px-Akzentstreifen`);
  }
  const router = routerSource();
  assert.match(router, /pill\.className = 'nav-sidebar__indicator nav-sidebar__indicator--pinned';/,
    'der gepinnte Eintrag bringt eine Pille aus derselben Klasse mit (Material aus glass.css)');
  const place = functionBody(router, 'positionSidebarIndicator');
  assert.match(place, /glidePillFrom\(pinnedPill,/, 'die Pille gleitet von der Stelle der Listenpille her');
  const pinned = [...eachRule(layout)].find(({ selector }) => selector.trim() === '.nav-sidebar__indicator--pinned');
  assert.match(pinned?.body ?? '', /z-index\s*:\s*-1/, 'hinter Zeichen und Wort');
});

test('Notizen: eine Kartenhaut fuer angepinnt und nicht angepinnt; Loeschen im Mehr-Knopf', () => {
  const css = read('../public/styles/notes.css');
  const skin = [...eachRule(css)].filter(({ selector, body }) => /\.note-card--pinned(?![\w-])/.test(selector)
    && /box-shadow|border|outline|background/.test(body))
    .map(({ selector }) => selector.trim());
  assert.deepEqual(skin, [], 'angepinnt traegt keine eigene Flaeche, keinen Ring und keine Nadelscheibe');
  const page = read('../public/pages/notes.js');
  assert.doesNotMatch(page, /icon: 'trash-2', tone: 'danger', action: 'delete'/, 'kein offener Papierkorb auf der Karte');
  assert.match(page, /rowMenuHtml\(\{\s*id: `note-menu-\$\{note\.id\}`[\s\S]{0,300}action: 'delete'[^\n]*danger: true/);
  assert.doesNotMatch(page, /'pin-off'/, 'eine Nadel fuer beide Zustaende; gefuellt heisst angepinnt');
});

test('D8: ein Listen-Gruppenkopf - Versal-Mikro-Label ohne Icon in Kontakten und Notizen', () => {
  const contacts = pageSource('contacts');
  assert.match(contacts, /<h2 class="list-group__title contact-group__header">\$\{catLabel\(cat\)\}<\/h2>/,
    'Kontakte: der geteilte Gruppenkopf, ohne Kategorie-Zeichen davor');
  const notes = read('../public/pages/notes.js');
  assert.match(notes, /<h2 class="notes-group__title list-group__title">/, 'Notizen: „Angepinnt" ist ein Gruppenkopf, kein Abschnittstitel');
  assert.doesNotMatch(notes, /notes-group__title u-section-title/);
  // Der Tageskopf der Agenda ist die begruendete eigene Stufe (Zeitachse,
  // calendar.css) - aber sein Kasten traegt die Groesse seiner Schrift, nicht
  // die 24px der h2-Rolle. Seit R21 S9b ist das Subheadline 15 (D4).
  const agenda = [...eachRule(read('../public/styles/calendar.css'))]
    .find(({ selector, at }) => selector.trim() === '.agenda-day__header' && at.length === 0);
  assert.match(agenda?.body ?? '', /font-size\s*:\s*var\(--type-secondary\)/);
});

test('D3: die Reiter der Haushaltshilfe sind Text-Reiter ohne Icon', () => {
  const page = read('../public/pages/housekeeping.js');
  const tab = functionBody(page, 'renderTabButton');
  assert.ok(tab, 'renderTabButton fehlt');
  assert.doesNotMatch(tab, /sub-tab__icon|data-lucide/, 'kein Zeichen vor dem Reiter-Wort');
});

// D3 (Critique 2026-10-16): bis zu sieben Bereiche sind Text-Reiter OHNE Icon.
// Die Belohnungen und die Haushaltshilfe trugen als einzige Module eine Glyphe
// vor jedem Reiter - dieselbe Leiste wie im Budget und im Schichtplan in einer
// zweiten Form. (Der Lese-/Bearbeiten-Umschalter im Notizdialog ist keine
// Unternavigation und bleibt aussen vor.)
test('D3: die Unternavigation der Module ist Text, keine Icon-Reiter', () => {
  for (const page of ['budget', 'rewards', 'housekeeping', 'schedule']) {
    const src = read(`../public/pages/${page}.js`);
    assert.match(src, /class="[^"]*\bsub-tab\b/, `Vorbedingung: ${page} rendert Reiter`);
    assert.doesNotMatch(src, /sub-tab__icon/, `${page}: Reiter tragen nur ihr Wort`);
  }
  // R22 S9 (Critique 2026-10-22, a2 P3): die Kueche trug am Desktop als
  // einzige Leiste eine Glyphe vor jedem Reiter-Wort.
  const kitchen = read('../public/utils/kitchen-tabs.ts');
  const tabs = kitchen.slice(kitchen.indexOf('const TABS = () => ['), kitchen.indexOf('].filter', kitchen.indexOf('const TABS = () => [')));
  assert.match(tabs, /labelKey: 'nav\.pantry'/, 'Vorbedingung: die Kuechen-Reiter');
  assert.doesNotMatch(tabs, /icon:/, 'kitchen: Reiter tragen nur ihr Wort');
});

// DIE !important-SPERRKLINKE (R20, Entscheidung Ulas 2026-10-18). `@layer`
// traegt die Untergrenze seit Phase 1a E; ob ein Blatt es nutzt, entscheidet
// docs/DECISIONS.md 14. Bis dahin darf die Zahl der echten `!important` nur
// sinken. Zaehlregel: jede Deklaration mit `!important` in einer Regel, die
// `eachRule()` in public/styles/*.css liefert - Kommentare zaehlen nicht,
// `@media`/`@supports`/`@container` zaehlen mit, `@keyframes` nicht (dort
// ignoriert der Browser `!important` ohnehin). vendor/ liegt nicht unter
// public/styles. Stand 2026-10-18: 34. Wer eins entfernt, senkt die Zahl.
// Stand 2026-10-21 (D13, Critique R21): 28 - die globale `[hidden]`-Regel in
// reset.css kam dazu, sieben Rettungsregeln mit `!important` gingen.
// Stand 2026-10-22 (#2150): 15 - die 13 Spezifitaets-Umgehungen sind weg
// (Rueckmelde-Zustaende der Knoepfe ueber `button.` + eigenes `:hover`, die
// Liquid-Leiste, der Nur-lesen-FAB und das Rechte-Zeilen-Icon gewannen schon
// ohne). Uebrig sind nur gewollte: reduzierte Bewegung, Druck, die globale
// `[hidden]`-Regel und Glas aus.
const IMPORTANT_CEILING = 15;
test('!important-Sperrklinke: echte !important-Deklarationen in public/styles werden nicht mehr', () => {
  const dir = new URL('../public/styles/', import.meta.url);
  const found = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.css'))) {
    for (const rule of eachRule(readFileSync(new URL(file, dir), 'utf8'))) {
      for (const decl of rule.body.split(';')) {
        if (/!\s*important/i.test(decl)) found.push(`${file}: ${rule.selector.slice(0, 50)} { ${decl.trim()} }`);
      }
    }
  }
  assert.ok(found.length > 10, `Reichweite: nur ${found.length} Treffer - zaehlt der Scanner noch?`);
  assert.ok(found.length <= IMPORTANT_CEILING,
    `${found.length} echte !important statt hoechstens ${IMPORTANT_CEILING}. Neue Vorrangregel ueber Spezifitaet oder Quellreihenfolge loesen, nicht ueber !important:\n${found.join('\n')}`);
});

/* Zugangsdaten FREMDER Dienste (CalDAV, Apple, WebDAV, DMS, SMTP, Immich,
 * Gotify, ntfy, Webhook, Rezept-Anbieter, Backup-Schluessel) duerfen nie das
 * Yuvomi-Passwort angeboten bekommen. `current-password` meint das Passwort
 * DIESER Seite: der Passwortmanager fuellte es ein, und beim Speichern ging es
 * an den fremden Server. `autocomplete="off"` hilft dort nicht - viele Browser
 * ignorieren es an Passwortfeldern (MDN, "Turning off form autocompletion",
 * Codex-Review zu #2055). Der Hinweis, der das Einfuellen eines gespeicherten
 * Passworts verhindert, ist `new-password`; ein Benutzername-Feld eines fremden
 * Kontos traegt `off`, nie `username`. Die Anmeldewerte gehoeren nur dorthin,
 * wo es um ein Yuvomi-Konto geht: Anmeldung, eigenes Konto, neues
 * Familienmitglied, Gastkonto.
 */
test('Zugangsdaten fremder Dienste bekommen kein Anmelde-Autofill', () => {
  // Nach Pfad ohne Endung (login.js wird login.ts) und Ordnerseiten als Ordner
  // (split-expenses/): der Guard las bis 21.12.2026 flach und nur .js und sah
  // weder eine Ordnerseite noch eine .ts-Datei - gruen, ohne zu pruefen (R4).
  const ownAccountForms = [
    // Die Konto-Seiten sind seit Phase 4 R4 Ordner (pages/login/index.ts).
    'pages/login/', 'pages/setup/', 'pages/join/', 'pages/reset-password/',
    'pages/forgot-password/', 'pages/split-expenses/',
    'settings/pages/personal-account/', 'settings/pages/admin-family/',
    'settings/passkeys.', // Current Yuvomi password for inline reauthentication.
  ];
  const files = appSources({ dirs: ['pages', 'settings', 'components'] });
  // Reichweite: eine Ordnerseite und eine .ts-Datei unter settings muessen dabei
  // sein, sonst ist der Guard wieder blind.
  assert.ok(files.includes('pages/split-expenses/dialogs/member.ts'), 'der Guard liest die Ordnerseiten');
  assert.ok(files.includes('settings/backup-key.ts'), 'der Guard liest die .ts-Dateien der Einstellungen');
  /** @type {string[]} */
  const offenders = [];
  for (const rel of files) {
    if (ownAccountForms.some((own) => rel.startsWith(own))) continue;
    const src = read(`../public/${rel}`);
    /** @param {number} index */
    const lineOf = (index) => src.slice(0, index).split('\n').length;
    src.split('\n').forEach((line, i) => {
      if (/autocomplete="(?:current-password|username)"/.test(line)) offenders.push(`${rel}:${i + 1} (Anmeldewert)`);
    });
    for (const input of src.matchAll(/<input[^>]*type="password"[^>]*>/g)) {
      if (!/autocomplete="new-password"/.test(input[0])) offenders.push(`${rel}:${lineOf(input.index ?? 0)} (Passwortfeld ohne new-password)`);
    }
  }
  assert.deepEqual(offenders, [], 'Feld eines fremden Dienstes mit Anmelde-Autofill');
});

/**
 * EINE EIGENE MODALE EBENE SPERRT IHREN HINTERGRUND (Modern-Web-Guidance-
 * Audit, Befund 10). `aria-modal="true"` ist nur eine Bitte an den
 * Screenreader; ohne `inert` lief der virtuelle Cursor in die Seite dahinter,
 * und Klick und Tab erreichten sie. Wer eine solche Ebene baut statt
 * `openModal()` (natives <dialog>), ruft `inertOutside()` aus
 * utils/background-inert.ts - je Ebene einmal - und gibt frei.
 */
test('every custom aria-modal layer makes its background inert and releases it', () => {
  const offenders = [];
  const files = walkJsFiles('../public/').filter((f) => !f.includes('/vendor/') && !f.endsWith('.min.js'));
  for (const [file, text] of routerAsOne(files, read)) {
    if (file.endsWith('/background-inert.ts')) continue;
    const src = withoutCommentsKeepingLines(text);
    const layers = (src.match(/aria-modal(?:="true"|['"],\s*['"]true['"])/g) ?? []).length;
    if (!layers) continue;
    const calls = (src.match(/\binertOutside\(/g) ?? []).length;
    const released = /\brelease\w*(?:\?\.)?\(\)|_releaseBackground\(\)/.test(src);
    if (calls < layers || !released) offenders.push(`${file}: ${layers} Ebene(n), ${calls} inertOutside(), Freigabe ${released ? 'ja' : 'nein'}`);
    // ERST DEN AUSLOESER MERKEN, DANN SPERREN (Codex-Review zu #2058): wird der
    // Vorfahr des fokussierten Knopfs inert, gibt der Browser den Fokus ab, und
    // ein danach gelesenes `document.activeElement` waere body.
    for (const m of src.matchAll(/\binertOutside\(/g)) {
      const fnStart = Math.max(src.lastIndexOf('\nfunction ', m.index), src.lastIndexOf('\n  function ', m.index));
      const fnEnd = src.indexOf('\n}\n', m.index);
      const capture = src.slice(fnStart, fnEnd).search(/=\s*document\.activeElement\b/);
      if (capture >= 0 && fnStart + capture > m.index) offenders.push(`${file}: liest document.activeElement erst nach inertOutside()`);
    }
  }
  assert.deepEqual(offenders, [], `Ebene ohne gesperrten Hintergrund:\n${offenders.join('\n')}`);
});

/**
 * STERN UND PFLICHT SAGEN DASSELBE (Modern-Web-Guidance-Audit, Befund 16;
 * DESIGN.md, Zeile "Pflichtfeld"). Der Stern ist `aria-hidden` - ein Feld mit
 * Stern, aber ohne `required`, war fuer den Screenreader ein Kannfeld. Und
 * ein `required`-Feld ohne Stern verschwieg es den Sehenden, wo das Formular
 * Pflicht- und Kannfelder mischt. AUSNAHME nach der Regel: ein Formular aus
 * EINEM Feld (dort ist die Pflicht offensichtlich, ein Stern nur Rauschen) und
 * die Anmeldeseiten, deren Felder alle Pflicht sind.
 */
test('a starred label marks a required field, and a required field in a mixed form carries the star', () => {
  // Die Konto-Seiten sind seit Phase 4 R4 Ordner (pages/login/index.ts).
  const AUTH = /\/pages\/(login|setup|join|reset-password|forgot-password)\/index\.ts$/;
  const SINGLE_FIELD = new Set([
    'public/settings/pages/personal-account/two-factor.ts #two-factor-code', // nur der Code
    'public/settings/pages/personal-account/two-factor.ts #two-factor-confirm-code', // nur der Code
    'public/settings/pages/admin-displays.ts #display-name', // das Koppelformular hat nur den Namen
    'public/pages/pair-display/index.ts #pair-code', // /pair fragt nur den Code (R24: der Stern dort war der einzige auf einer Zugangsseite)
    'public/pages/waste/occurrence-actions.ts #wmm-date', // Abholung verschieben: nur das neue Datum
  ]);
  const files = walkJsFiles('../public/').filter((f) => !f.includes('/vendor/') && !AUTH.test(f));
  // Das Objekt-Literal um eine Stelle: `{ label, labelFor, labelExtra, control }`
  // der Zeilen-Bausteine (formRowHtml und Verwandte, Codex-Review zu #2059).
  const enclosingObject = (src, at) => {
    let depth = 0;
    let start = at;
    for (; start > 0; start -= 1) {
      if (src[start] === '}') depth += 1;
      else if (src[start] === '{') { if (depth === 0) break; depth -= 1; }
    }
    let end = at;
    for (depth = 0; end < src.length; end += 1) {
      if (src[end] === '{') depth += 1;
      else if (src[end] === '}') { if (depth === 0) break; depth -= 1; }
    }
    return src.slice(start, end + 1);
  };
  const starNoReq = [];
  const reqNoStar = [];
  // Welche Zeilen-Bausteine `labelExtra` annehmen: die Funktionen, deren
  // Parameterobjekt es nennt.
  const takesLabelExtra = new Set();
  for (const file of files) {
    for (const m of read(file).matchAll(/function (\w+)\(\{([^)]*?)\}(?:\s*:\s*\w+)?\s*=?\s*\{?\}?\)/g)) {
      if (/\blabelExtra\b/.test(m[2])) takesLabelExtra.add(m[1]);
    }
  }
  assert.ok(takesLabelExtra.has('formRowHtml') && takesLabelExtra.has('settingRowTemplate'), `Bausteine mit labelExtra: ${[...takesLabelExtra]}`);
  let seen = 0;
  for (const file of files) {
    const src = read(file);
    const rel = file.slice('../'.length);
    const labels = [...src.matchAll(/<label\b[^>]*\bfor="([\w-]+)"[^>]*>([\s\S]*?)<\/label>/g)].map((m) => [m[1], m[2]]);
    for (const m of src.matchAll(/\blabelFor:\s*['"]([\w-]+)['"]/g)) {
      const obj = enclosingObject(src, m.index);
      const extra = obj.match(/\blabelExtra:\s*([^,\n]+)/)?.[1] ?? '';
      // Der Baustein muss `labelExtra` auch NEHMEN - die Einstellungszeile verschluckte
      // ihn bis hierher still, der Stern stand nur im Quelltext.
      const builder = src.slice(0, src.indexOf(obj)).match(/(\w+)\(\s*$/)?.[1];
      if (extra && builder && !takesLabelExtra.has(builder)) starNoReq.push(`${rel} #${m[1]}: ${builder}() nimmt kein labelExtra`);
      labels.push([m[1], extra]);
    }
    // Seit R23 (D8, Q1) auch die Datumsauswahl: `<yuvomi-datepicker required>`
    // ohne Stern war die haeufigste Luecke (Entsorgung, Geburtstag).
    const controls = new Map([...src.matchAll(/<(?:input|select|textarea|yuvomi-datepicker)\b([^>]*)>/g)]
      .map((m) => [m[1].match(/\bid="([\w-]+)"/)?.[1], m[1]]).filter(([id]) => id));
    for (const [id, text] of labels) {
      const attrs = controls.get(id);
      if (!attrs) continue;
      seen += 1;
      const starred = /REQUIRED_MARK|required-marker/.test(text);
      // Auch bedingt (`${isEdit ? '' : 'required'}`, in lit `?required=${isEdit}`) - dann haengt der Stern an derselben Bedingung.
      const litRequired = /\s\?required=\$\{/.test(attrs);
      const required = /\srequired\b|'required'/.test(attrs) || litRequired;
      if (starred && !required) starNoReq.push(`${rel} #${id}`);
      // Nur bedingt Pflicht (`${isEdit ? 'required' : ''}`), aber der Stern steht
      // immer: das Kannfeld beim Anlegen sah aus wie Pflicht (Codex-Review zu #2059).
      const conditionalReq = (/[?:]\s*'required'/.test(attrs) || litRequired) && !/\srequired\b/.test(attrs.replace(/'required'/g, ''));
      // In lit traegt der schaltbare Stern seine Bedingung als `?hidden=${...}` (Budget-Unterkategorie, PR 2c).
      const conditionalStar = /[?:]\s*(?:foreign\()?REQUIRED_MARK\b/.test(text)
        || /<span class="required-marker"[^>]*\s\?hidden=\$\{/.test(text);
      if (starred && conditionalReq && !conditionalStar) starNoReq.push(`${rel} #${id}: Stern immer, Pflicht nur bedingt`);
      if (!starred && required && !/type="(?:checkbox|radio|hidden)"/.test(attrs) && !SINGLE_FIELD.has(`${rel} #${id}`)) reqNoStar.push(`${rel} #${id}`);
    }
  }
  assert.ok(seen > 250, `nur ${seen} Label-Feld-Paare gefunden - der Guard liest die Formulare nicht mehr`);
  assert.deepEqual(starNoReq, [], `Stern ohne required - der Screenreader hoert ein Kannfeld:\n${starNoReq.join('\n')}`);
  assert.deepEqual(reqNoStar, [], `required ohne Stern in einem gemischten Formular:\n${reqNoStar.join('\n')}`);
});

/** @param {string} source */
function routerBareImports(source) {
  const code = withoutCommentsKeepingLines(source);
  const bare = withoutCommentsKeepingLines(source, { blankLiterals: true });
  const imports = [];
  for (const m of code.matchAll(/(?:^|(?<=;))[ \t]*(import\s*)(['"])([^'"\n]+)\2[ \t]*(?:;|$)/gm)) {
    const start = m.index + m[0].indexOf('import');
    const quote = start + m[1].length;
    if (bare.slice(start, quote) === code.slice(start, quote)) imports.push(m[3]);
  }
  return imports;
}

test('router: ROUTER_COMPONENTS matches the bare side-effect imports of the router', () => {
  assert.deepEqual(routerBareImports([
    "import { api } from '/api.js';",
    "import * as nav from '/shell/navigation.ts';",
    "import def from '/utils/def.js';",
    "import('/components/dynamic.js');",
    "// import '/components/line-comment.js';",
    "/* import '/components/block-comment.js'; */",
    'const sample = `',
    "import '/components/in-template.js';",
    '`;',
    "import '/components/single.js';",
    'import "/components/double.js";',
    "import '/components/no-semi.js'",
    "import '/components/trailing.js'; // side effect",
    "import'/components/tight.js';",
    "import '/components/first.js'; import '/components/second.js';",
    'import',
    "  '/components/multiline.js';",
  ].join('\n')), [
    '/components/single.js',
    '/components/double.js',
    '/components/no-semi.js',
    '/components/trailing.js',
    '/components/tight.js',
    '/components/first.js',
    '/components/second.js',
    '/components/multiline.js',
  ]);

  // Bare imports of the router that register listeners, no element: a golden page wants none.
  const listeners = ['/shell/router/global-events.js'];
  const actual = [...new Set(routerFiles()
    .flatMap((file) => routerBareImports(read(`../public/${file}`)))
    .map((path) => path.replace(/\.ts$/, '.js')))].sort();
  const declared = [...ROUTER_COMPONENTS, ...listeners].sort();
  assert.deepEqual(
    declared,
    actual,
    'ROUTER_COMPONENTS in test/router-components.js must match the bare side-effect imports of the router',
  );
});

/**
 * R21 S8: KEIN `:has()` VOR EINEM UNIVERSALSELEKTOR ODER `::placeholder`.
 * Chrome fuehrt die Reste aller Regeln, in denen `:has()` nicht im Subjekt
 * steht, in EINER Invalidierungsmenge. Steht in einem dieser Reste `*` oder ein
 * `::placeholder`, wird daraus "der ganze Teilbaum": jedes Einfuegen unter
 * <html>, das ein `:has()`-Argument beruehren koennte (ein Dialog, ein Feld, ein
 * Toast), rechnete den Stil des GANZEN Dokuments neu. Gemessen /tasks 1x, ein
 * Overlay mit Feld einfuegen + Stil: 2,7 -> 1,3 ms; beim Anlegen-Blatt (4x)
 * zweimal je Oeffnen. Ein Rest mit Klassen bleibt gezielt.
 */
function hasTailViolations(file) {
  const out = [];
  for (const rule of eachRule(read(file))) {
    for (const sel of rule.selector.split(/,(?![^(]*\))/)) {
      const s = sel.trim();
      const at = s.lastIndexOf(':has(');
      if (at < 0) continue;
      // Ende des Compounds mit dem letzten :has(): erste Stelle auf Klammertiefe 0
      // mit Kombinator oder Leerraum.
      let depth = 0;
      for (let i = 0; i < at; i += 1) { if (s[i] === '(') depth += 1; else if (s[i] === ')') depth -= 1; }
      let end = s.length;
      for (let i = at; i < s.length; i += 1) {
        if (s[i] === '(') depth += 1;
        else if (s[i] === ')') depth -= 1;
        else if (depth === 0 && /[\s>+~]/.test(s[i])) { end = i; break; }
      }
      const tail = s.slice(end).trim();
      if (!tail) continue; // :has() im Subjekt - invalidiert nur sich selbst
      if (/(^|[\s>+~])\*\s*$/.test(tail) || /::placeholder/.test(tail)) out.push(`${file.split('/').pop()}: ${s}`);
    }
  }
  return out;
}

test('R21 S8: kein :has() vor einem Universalselektor oder ::placeholder (ganzer Teilbaum je Einfuegen)', () => {
  const files = readdirSync(new URL('../public/styles/', import.meta.url)).filter((f) => f.endsWith('.css'));
  const bad = files.flatMap((f) => hasTailViolations(`../public/styles/${f}`));
  assert.deepEqual(bad, [], `Ganzer-Teilbaum-Rest hinter :has():\n${bad.join('\n')}`);
});

/*
 * Sammel-Ticket R22-F, F4.2: KEIN `:has()` IN EINER GEMISCHTEN SELEKTORLISTE.
 * `:has()` ist unvergebend: ein Browser ohne `:has()` (Chrome < 105, Firefox
 * < 121, Firefox ESR 115) verwirft die GANZE Liste `.a, .b:has(.c)`, also auch
 * `.a`, das er kennt. Im Bestand standen neun solche Listen (Budget-Kopf,
 * Dokument-Betrachter, Haushaltshilfe, Inventar, Werkzeugzeile, Suche,
 * Budget-Blick, Schichtplan-Formular, Aufteilung). Eine eigene Regel je
 * `:has()`-Selektor - oder das `:has()` in `:is()`/`:where()`, deren Liste
 * vergebend ist.
 */
function bareHas(selector) {
  let out = '';
  for (let i = 0; i < selector.length; i += 1) {
    if (selector.startsWith(':is(', i) || selector.startsWith(':where(', i)) {
      let depth = 0;
      let j = selector.indexOf('(', i);
      for (; j < selector.length; j += 1) {
        if (selector[j] === '(') depth += 1;
        if (selector[j] === ')') { depth -= 1; if (depth === 0) break; }
      }
      i = j;
      continue;
    }
    out += selector[i];
  }
  return out.includes(':has(');
}

function walkCssFiles(dir) {
  const entries = readdirSync(new URL(dir, import.meta.url), { withFileTypes: true });
  return entries.flatMap((entry) => {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'vendor' ? [] : walkCssFiles(`${path}/`);
    return entry.isFile() && entry.name.endsWith('.css') ? [path] : [];
  });
}

test('F4.2: kein :has() in einer gemischten Selektorliste (ohne :has() faellt sonst die ganze Regel)', () => {
  assert.equal(bareHas('.a:has(.b)'), true);
  assert.equal(bareHas(':is(.a:has(.b))'), false, ':is() ist vergebend');
  assert.equal(bareHas('.a:not(:has(.b))'), true, ':not() ist es nicht');
  const mixed = [];
  const files = walkCssFiles('../public/');
  assert.ok(files.length > 30, `nur ${files.length} Stylesheets gefunden`);
  for (const file of files) {
    for (const rule of eachRule(read(file))) {
      const parts = splitSelectorList(rule.selector);
      const withHas = parts.filter(bareHas);
      if (withHas.length && withHas.length < parts.length) {
        mixed.push(`${file.replace('../public/', '')}: ${rule.selector.replace(/\s+/g, ' ').trim()}`);
      }
    }
  }
  assert.deepEqual(mixed, [], 'eigene Regel je :has()-Selektor oder :is()/:where() drumherum');
});

// ── FELD UND TRAEGER (R24, Critique G6 P2-1) ─────────────────────────────────
// Im Dunkeln war das Suchfeld der Einstellungsspalte unsichtbar: die Spalte
// trug `--color-surface-raised`, das Feld `--color-fill-field`, und beide sind
// dunkel #37332E - gemessen rgb(55,51,46) auf rgb(55,51,46), keine Kante. Die
// Regel ist "das gefuellte Feld hebt sich vom Traeger ab, in BEIDEN Themes";
// geprueft an den Traegern, in denen das Suchfeld der Shell steht.
function themeTokens() {
  const css = read('../public/styles/tokens.css');
  const light = new Map();
  const dark = new Map();
  const decls = (body) => [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]);
  for (const r of eachRule(css)) {
    const isDarkMedia = r.at.some((a) => /prefers-color-scheme:\s*dark/.test(a));
    const sel = r.selector.trim();
    if (!isDarkMedia && sel === ':root') for (const [k, v] of decls(r.body)) light.set(k, v);
    if (isDarkMedia && /^:root\b/.test(sel)) for (const [k, v] of decls(r.body)) dark.set(k, v);
  }
  const resolve = (map, value, depth = 0) => {
    const m = /^var\((--[\w-]+)(?:,\s*([^)]+))?\)$/.exec(value);
    if (!m || depth > 20) return value;
    const next = map.get(m[1]) ?? light.get(m[1]) ?? m[2];
    return next == null ? value : resolve(map, next.trim(), depth + 1);
  };
  return { light: (v) => resolve(light, v), dark: (v) => resolve(dark, v) };
}

function luminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('R24 G6 P2-1: das Suchfeld hebt sich in beiden Themes von seinem Traeger ab', () => {
  const tokens = themeTokens();
  const field = [...eachRule(read('../public/styles/page-search.css'))]
    .find((r) => !r.at.length && r.selector.split(',').map((s) => s.trim()).includes('.page-search__input') && /background(-color)?\s*:/.test(r.body));
  assert.ok(field, 'die Flaeche des Suchfelds (page-search.css) nicht gefunden');
  const fieldBg = /background(?:-color)?\s*:\s*([^;]+)/.exec(field.body)[1].trim();
  // Die Spalte selbst und der klebende Streifen, in dem das Feld am Desktop
  // steht (er malt "im Grund der Leiste" und deckt beim Scrollen die Liste).
  const carriers = [
    ['.settings-shell__navigation', '../public/styles/settings-shell.css'],
    ['.settings-shell__navigation-search', '../public/styles/settings-shell.css'],
  ];
  const offenders = [];
  const pairs = [];
  for (const [selector, file] of carriers) {
    const rules = [...eachRule(read(file))].filter((r) => r.selector.trim() === selector && /background(-color)?\s*:/.test(r.body));
    assert.ok(rules.length, `${selector}: keine Flaeche gefunden`);
    for (const rule of rules) pairs.push([selector, /background(?:-color)?\s*:\s*([^;]+)/.exec(rule.body)[1].trim()]);
  }
  for (const [selector, carrierBg] of pairs) {
    for (const theme of ['light', 'dark']) {
      const a = tokens[theme](fieldBg);
      const b = tokens[theme](carrierBg);
      const la = luminance(a);
      const lb = luminance(b);
      assert.ok(la != null && lb != null, `${selector} ${theme}: ${fieldBg} -> ${a}, ${carrierBg} -> ${b} sind keine Hex-Farben`);
      const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      if (ratio < 1.1) offenders.push(`${selector} ${theme}: Feld ${a} auf Traeger ${b} (${ratio.toFixed(2)}:1)`);
    }
  }
  assert.deepEqual(offenders, [], `Suchfeld ohne Abstand zum Traeger:\n  ${offenders.join('\n  ')}`);
});
