/**
 * Test: Leseansicht vor dem Formular - was keine Seite zeichnet
 *
 * WARUM: die Ansicht selbst (Blatt, Popover, Spalte, Wechsel ins Formular) misst test:detail-view-browser; welche
 * Seite sie womit oeffnet, messen die Suiten der Seiten am gerufenen openDetailView() (test-calendar-page.js,
 * test-tasks-page.js, test-contacts-page.js, test-dashboard.js), die Werte ihrer Regeln test:control-cascade und die
 * Wiederholung im Klartext test-rrule-ui.js. Hier bleibt der Rest:
 *  - fmtLocation, withPrimaryEdit und externalHref als Funktionen, ohne Loader
 *  - die Regeln am Text: detail-view.css nur aus Tokens und logischen Seiten, kein Farbstreifen im blossen Modulton
 *  - Ansicht und Stil im Precache und der Stil an der gebauten Huelle, ihre Schluessel in jeder Locale
 *
 * Ausfuehren: npm run test:detail-view
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { isPrecachedSource, readDist } from './dist-build.js';
import { pageSourceFiles } from './page-files.js';
import { readFile, readFileSync } from './read-source.js';

// Die Schluessel der Leseansicht, gruppiert nach ihrem Namensraum in den Locale-Dateien.
const NEW_KEYS = {
  calendar:  ['detailWhen', 'detailCalendar', 'openInMap'],
  reminders: ['sectionTitlePlural'],
  rrule:     ['summaryUntil', 'summaryCount', 'summaryCount_one'],
  tasks:     ['statusLabel', 'detailStart', 'detailFinish', 'detailReopen', 'subtasksLabel', 'swipeView'],
};

// Keys, die mit dem alten Popup bzw. der alten Wisch-Beschriftung entfallen sind.
const REMOVED_KEYS = { calendar: ['popupEdit'], tasks: ['swipeEdit'] };

// --------------------------------------------------------
// Funktionen
// --------------------------------------------------------

test('die Kartensuche räumt den Ortstext über das ECHTE fmtLocation auf (#1110)', async () => {
  // test:calendar läuft mit dem Browser-Loader, und der ersetzt `/utils/html.js`
  // durch einen Stub mit `fmtLocation = Identität`. Was das Aufräumen braucht,
  // lässt sich dort nicht messen - hier ohne Loader, gegen die echte Funktion.
  const { fmtLocation } = await import('../public/utils/html.ts');
  assert.equal(fmtLocation('Rathaus\\nMarktplatz 1\\, 12345 Musterstadt'), 'Rathaus, Marktplatz 1, 12345 Musterstadt',
    'eine ICS-escapte, mehrzeilige Adresse wird EINE Suchzeile');
  assert.equal(fmtLocation('Hof #2 & 3\r\nМосква'), 'Hof #2 & 3, Москва',
    'echte Zeilenumbrueche (Kontaktadresse) ebenso; #, & und fremde Schrift bleiben');
  assert.equal(fmtLocation('\\n'), '', 'nur ein escapter Umbruch: nichts zu suchen, also keine Aktion');
  assert.equal(fmtLocation(' , ; '), '', 'nur Trenner: ebenso');

  // Dass die Karten-Adresse der Leseansicht hierdurch laeuft: test-calendar-page.js und test-maps-address.js.
});

// R19 (Critique 2026-10-16, "Bearbeiten: mal gefuellt primaer, mal umrandet
// sekundaer"): Bearbeiten ist in Blatt, Popover und Detailspalte EIN
// gefuellter Knopf am Ende des Fusses; ein anderer Primaerknopf (Aufgabe:
// Erledigen) tritt dort zurueck.
test('R19: Bearbeiten ist ueberall der eine Primaerknopf am Ende des Fusses', async () => {
  const { register } = await import('node:module');
  register('./test-browser-loader.mjs', import.meta.url);
  const { withPrimaryEdit } = await import('../public/components/detail-view/footer.ts');
  const out = withPrimaryEdit([
    { id: 'finish', variant: 'primary' }, { id: 'archive', variant: 'ghost' }, null,
  ], { id: 'edit', label: 'Bearbeiten', onClick() {} });
  assert.deepEqual(out.map((a) => [a.id, a.variant]), [['finish', 'secondary'], ['archive', 'ghost'], ['edit', 'primary']]);
  assert.equal(out.at(-1)?.icon, 'pencil');
  assert.deepEqual(withPrimaryEdit([{ id: 'finish', variant: 'primary' }], null).map((a) => a.variant), ['primary'],
    'ohne Bearbeiten bleibt der Primaerknopf des Aufrufers');
  // DIE AUSNAHME DER AUFGABE (Ulas 2026-10-16): `keepPrimary` laesst den
  // eigenen Primaerknopf stehen, Bearbeiten tritt sekundaer DAVOR - und auch
  // dann gibt es genau einen gefuellten Knopf.
  const kept = withPrimaryEdit([
    { id: 'archive', variant: 'ghost' }, { id: 'finish', variant: 'primary' }, { id: 'other', variant: 'primary' },
  ], { id: 'edit', onClick() {} }, { keepPrimary: true });
  assert.deepEqual(kept.map((a) => [a.id, a.variant]),
    [['archive', 'ghost'], ['edit', 'secondary'], ['finish', 'primary'], ['other', 'secondary']]);
  assert.deepEqual(withPrimaryEdit([{ id: 'archive', variant: 'ghost' }], { id: 'edit' }, { keepPrimary: true }).map((a) => [a.id, a.variant]),
    [['archive', 'ghost'], ['edit', 'primary']], 'ohne eigenen Primaerknopf wird Bearbeiten primaer');
  // Den Fuss von Blatt, Popover und Spalte misst test:detail-view-browser, den Stift am Telefon test:control-cascade.
});

/* Fremde Adressen als Link: nur http(s) wird zum href. Die Website eines
 * Kontakts kommt ungeprueft aus dem vCard-Feld URL (CardDAV), die Rezept-URL
 * aus Formular, API und Rezept-Anbietern. Stand dort `javascript:...`, wurde es
 * ein klickbarer Link - heute bremst das nur die CSP (script-src ohne
 * unsafe-inline), eine zweite Schicht gab es nicht.
 */
test('externalHref laesst nur http(s) als Linkziel durch', async () => {
  const { externalHref } = await import('../public/utils/html.ts');
  assert.equal(typeof externalHref, 'function', 'utils/html.js exportiert externalHref');
  assert.equal(externalHref('https://example.org/a?b=1'), 'https://example.org/a?b=1');
  assert.equal(externalHref('  HTTP://example.org  '), 'HTTP://example.org');
  assert.equal(externalHref('javascript:alert(1)'), '');
  assert.equal(externalHref(' JavaScript:alert(1)'), '');
  assert.equal(externalHref('data:text/html,<b>x</b>'), '');
  assert.equal(externalHref('www.example.org'), '', 'ohne Schema kein relativer Link in die App');
  assert.equal(externalHref(null), '');
});

// --------------------------------------------------------
// Regeln am Text
// --------------------------------------------------------

test('detail-view.css nutzt ausschließlich Tokens und logische Seiten', async () => {
  const css = await readFile(new URL('../public/styles/detail-view.css', import.meta.url), 'utf8');
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '') // Kommentare erklären Werte, sie setzen keine
    // Eine Bruchstelle kann kein Token sein (var() gilt in @media nicht); seit
    // R14 traegt die Datei die mobile Fussregel der Aufgaben-Detailansicht.
    // Geprueft werden die Deklarationen, nicht die Praeambel.
    .replace(/@media[^{]*\{/g, '@media {');
  assert.doesNotMatch(body, /#[0-9a-fA-F]{3,8}\b/, 'kein rohes Hex');
  assert.doesNotMatch(body, /:\s*-?\d+(\.\d+)?(px|rem|em)\b/, 'keine rohen Längen');
  assert.doesNotMatch(body, /rgba?\(/, 'keine rohen Farben');
  // Loeschen steht am Anfang des Fusses (margin-inline-end: auto): physisch geschrieben kippte es in RTL ans Ende.
  // Die Kaskade (css-cascade.js) rechnet in LTR und sieht den Unterschied nicht.
  assert.doesNotMatch(body, /(?:margin|padding|border)-(?:left|right)\b|[;{\s](?:left|right)\s*:|text-align:\s*(?:left|right)/, 'nur logische Seiten');
});

// Re-Critique 2026-10-17 (A4 P3): im Inventar stand der 2px-Streifen im
// Modulton 16px unter der Haarlinie der Kopfzeile - eine Doppellinie, die
// nichts sagte (das Modul nennt der Kopf der Seite). Ein Streifen traegt eine
// Aussage (Marken-, Kalenderfarbe), nie nur den Modulton - wie seit R18 bei
// Geburtstagen und Terminen.
test('R20: keine Leseansicht zieht einen Farbstreifen im blossen Modulton', async () => {
  const dir = new URL('../public/pages/', import.meta.url);
  const hits = [];
  for (const file of pageSourceFiles()) {
    const src = readFileSync(new URL(file, dir), 'utf8');
    for (const m of src.matchAll(/accentColor:\s*'var\(--module-[a-z-]+\)'/g)) hits.push(`${file}: ${m[0]}`);
  }
  assert.deepEqual(hits, []);
});

// --------------------------------------------------------
// Build und Locales
// --------------------------------------------------------

test('der Stil haengt an der gebauten Huelle, er und die Komponente liegen im Precache', () => {
  // Seit dem Build: gelesen am Artefakt (dist/sw.js + Chunk-Karte), nicht an einer Hand-Liste.
  assert.ok(isPrecachedSource('/components/detail-view/index.ts'), 'sonst fehlt sie offline');
  assert.ok(isPrecachedSource('/styles/detail-view.css'));
  // Die Leseansicht oeffnet auf jeder Seite; ein Blatt am Precache allein laedt niemand.
  assert.match(readDist('index.html'), /<link rel="stylesheet" href="\/styles\/detail-view\.css/);
});

test('alle Locales tragen die neuen Schlüssel (nicht leer)', async () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 20, 'der volle Locale-Satz wird erwartet');

  for (const file of files) {
    const json = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
    for (const [group, keys] of Object.entries(NEW_KEYS)) {
      for (const key of keys) {
        const value = json[group]?.[key];
        assert.equal(typeof value, 'string', `${file}: ${group}.${key} muss ein String sein`);
        assert.ok(value.trim().length > 0, `${file}: ${group}.${key} darf nicht leer sein`);
      }
    }
  }
});

test('alle Locales tragen die neuen Kontakt-Schlüssel', async () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 23, `erwartet mindestens 23 Locales, gefunden ${files.length}`);

  for (const file of files) {
    const json = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
    for (const key of ['organizationLabel', 'websiteLabel', 'nicknameLabel']) {
      assert.ok(json.contacts?.[key], `${file}: contacts.${key} fehlt oder ist leer`);
      // Der erste Versuch setzte sie versehentlich in den shopping-Block: der
      // Anker `notesLabel` steht in beiden Namensräumen, und die Schlüssel-
      // parität blieb dabei grün, weil alle 23 Dateien denselben Fehler trugen.
      assert.ok(!json.shopping?.[key], `${file}: contacts.${key} liegt im falschen Block (shopping)`);
    }
  }
});

test('die Zähl-Variante trägt in jeder Locale ihren Platzhalter', async () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  for (const file of files) {
    const json = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
    assert.match(json.rrule.summaryCount, /\{\{count\}\}/, `${file}: {{count}} fehlt`);
    assert.match(json.rrule.summaryCount_one, /\{\{count\}\}/, `${file}: _one braucht denselben Platzhalter`);
    assert.match(json.rrule.summaryUntil, /\{\{date\}\}/, `${file}: {{date}} fehlt`);
  }
});

test('die abgelösten Schlüssel sind überall entfernt', async () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  for (const file of files) {
    const json = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
    for (const [group, keys] of Object.entries(REMOVED_KEYS)) {
      for (const key of keys) {
        assert.equal(json[group]?.[key], undefined, `${file}: ${group}.${key} ist abgelöst und muss weg`);
      }
    }
  }
});
