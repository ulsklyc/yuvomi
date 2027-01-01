/**
 * Test: PWA-Manifest (zwei Quellen, eine Wahrheit)
 * Zweck: Das Manifest liegt doppelt vor - `public/manifest.json` als statische
 *        Datei (vom Service Worker precached) und `/manifest.webmanifest` aus
 *        server/index.js, das den in den Einstellungen gesetzten App-Namen
 *        einsetzt. Beide zusammenzuhalten war bisher ein Kommentar; ein
 *        Kommentar merkt nicht, wenn eine der beiden Stellen geaendert wird.
 *
 *        Dazu die Orientierung: `orientation` ist eine Sperre, keine
 *        Bevorzugung. `portrait-primary` zwang die installierte App auf einem
 *        Tablet in den schmalen Hochkant-Streifen (#890) - der Schluessel
 *        gehoert in keine der beiden Quellen, auch nicht als 'any'.
 * Ausführen: node --test test/test-pwa-manifest.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from './read-source.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATIC_PATH = path.join(HERE, '..', 'public', 'manifest.json');
const SERVER_PATH = path.join(HERE, '..', 'server', 'index.js');

const staticManifest = JSON.parse(readFileSync(STATIC_PATH, 'utf8'));
const serverSource = readFileSync(SERVER_PATH, 'utf8');

/**
 * Das Objektliteral der `/manifest.webmanifest`-Route als Text.
 *
 * Bewusst statisch statt per Import: server/index.js startet beim Laden den
 * Server samt DB.
 */
function serverManifestSource() {
  const start = serverSource.indexOf("app.get('/manifest.webmanifest'");
  assert.notEqual(start, -1, 'Route /manifest.webmanifest nicht gefunden');
  const end = serverSource.indexOf('\n});', start);
  assert.notEqual(end, -1, 'Routenende nicht gefunden');
  return serverSource.slice(start, end);
}

/**
 * Das Manifest der Route als echtes Objekt.
 *
 * Ausgewertet statt zeilenweise gelesen: ein Regex ueber `key: wert,` sieht nur
 * einzeilige Eintraege, und genau daran waere der Guard vorbeigelaufen - ein
 * ueber drei Zeilen verteiltes Ternaer haette `orientation` klaglos wieder
 * eingefuehrt. Der Wert wird ausgerechnet, nicht erraten; `appName` ist die
 * einzige Laufzeit-Groesse und bekommt einen festen Platzhalter.
 */
function serverManifest() {
  const src = serverManifestSource();
  const objStart = src.indexOf('res.json({');
  assert.notEqual(objStart, -1, 'res.json({...}) nicht gefunden');
  const literal = src.slice(objStart + 'res.json('.length).trimEnd().replace(/\);?$/, '');
  // eslint-disable-next-line no-new-func
  return new Function('appName', `return ${literal};`)('TEST_APP_NAME');
}

// --------------------------------------------------------
// Orientierung (#890)
// --------------------------------------------------------

test('kein orientation-Schluessel im statischen Manifest (#890)', () => {
  assert.ok(!('orientation' in staticManifest),
    'orientation sperrt die installierte App auf eine Lage; ohne den Schluessel folgt sie dem Geraet');
});

test('kein orientation-Schluessel in der Server-Route (#890)', () => {
  assert.ok(!('orientation' in serverManifest()),
    'orientation sperrt die installierte App auf eine Lage; ohne den Schluessel folgt sie dem Geraet');
});

// Zweite Klinke am selben Schluessel: die Auswertung oben liefert nur das
// Ergebnis. Wer `orientation` in einen Zweig legt, den der Testlauf nicht
// nimmt, faellt hier auf - im Quelltext hat der Schluessel nichts zu suchen.
test('orientation kommt im Routen-Quelltext gar nicht erst vor (#890)', () => {
  const code = serverManifestSource().split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(!/\borientation\s*:/.test(code),
    'orientation steht wieder in der Route - auch bedingt gesetzt ist es eine Sperre');
});

// --------------------------------------------------------
// Die zwei Quellen bleiben zusammen
// --------------------------------------------------------

// name/short_name stehen bewusst ausserhalb: die Server-Route setzt dort den in
// den Einstellungen gewaehlten App-Namen ein, die statische Datei den Standard.
const DYNAMIC_KEYS = ['name', 'short_name'];

/** Alles ausser den beiden namensabhaengigen Feldern. */
function comparable(manifest) {
  return Object.fromEntries(Object.entries(manifest).filter(([k]) => !DYNAMIC_KEYS.includes(k)));
}

// Als Regel und nicht als Liste bekannter Felder: eine Allowlist sagt zu jedem
// neuen Schluessel ja, und genau der waere dann der, der auseinanderlaeuft.
test('beide Manifest-Quellen sind Feld fuer Feld gleich (ausser name/short_name)', () => {
  assert.deepEqual(comparable(serverManifest()), comparable(staticManifest),
    'die zwei Manifest-Quellen sind auseinandergelaufen - eine wurde ohne die andere geaendert');
});

test('die namensabhaengigen Felder gibt es in beiden Quellen', () => {
  const server = serverManifest();
  for (const key of DYNAMIC_KEYS) {
    assert.ok(key in server, `${key} fehlt in der Server-Route`);
    assert.ok(key in staticManifest, `${key} fehlt in der statischen Datei`);
  }
  assert.ok(server.name.includes('TEST_APP_NAME'), 'die Route setzt den App-Namen nicht mehr ein');
  assert.equal(server.short_name, 'TEST_APP_NAME');
});

// D15 (Critique R21): die Beschreibungstexte sagten "Familienplaner" - wer
// allein oder zu zweit wohnt, war darin nicht gemeint (wie Anmeldung und
// Rundgang, test:i18n). Der App-NAME (`name`) bleibt: Bestandsinstallationen
// tragen ihn als Titel des installierten Symbols.
test('die Beschreibungen sprechen vom Zuhause, nicht vom Familienplaner (D15)', () => {
  assert.doesNotMatch(staticManifest.description, /familienplaner|family planner/i, 'manifest.json description');
  assert.doesNotMatch(serverManifest().description, /familienplaner|family planner/i, 'Route /manifest.webmanifest description');
  const html = readFileSync(path.join(HERE, '..', 'public', 'index.html'), 'utf8');
  const meta = html.match(/<meta name="description" content="([^"]*)"/);
  assert.ok(meta, 'index.html traegt eine meta description');
  assert.doesNotMatch(meta[1], /familienplaner|family planner/i, 'index.html meta description');
});

test('theme_color folgt dem Rohwert von --_neutral-100 aus tokens.css', () => {
  const tokens = readFileSync(path.join(HERE, '..', 'public', 'styles', 'tokens.css'), 'utf8');
  const m = tokens.match(/--_neutral-100:\s*(#[0-9a-fA-F]{3,8})\s*;/);
  assert.notEqual(m, null, '--_neutral-100 nicht in tokens.css gefunden');
  assert.equal(staticManifest.theme_color.toUpperCase(), m[1].trim().toUpperCase(),
    'der App-Grund im Manifest ist nicht mehr der Token-Wert');
});

// Refs #3291: der W3C-Entwurf definiert color_scheme_dark auf oberster Ebene
// des Manifests (nicht unter user_preferences, einem frueheren, nicht
// geltenden Entwurf). Das deckt den Streifen aus #3291 selbst noch nicht ab -
// Android folgt diesem Schluessel heute, so weit bekannt, noch nicht fuer eine
// installierte App - es ist fuer Browser, die ihn lesen.
test('color_scheme_dark folgt dem Rohwert von --_neutral-100 im Dark-Block', () => {
  const tokens = readFileSync(path.join(HERE, '..', 'public', 'styles', 'tokens.css'), 'utf8');
  const darkBlock = tokens.match(/@media screen and \(prefers-color-scheme: dark\)[\s\S]*?--_neutral-100:\s*(#[0-9a-fA-F]{3,8})\s*;/);
  assert.ok(darkBlock, '--_neutral-100 nicht im Dark-Media-Block gefunden');
  const darkValue = darkBlock[1].trim().toUpperCase();

  /** @type {Array<[string, any]>} */
  const manifests = [['statische Datei', staticManifest], ['Server-Route', serverManifest()]];
  for (const [label, manifest] of manifests) {
    assert.ok(manifest.color_scheme_dark, `color_scheme_dark fehlt (${label})`);
    assert.equal(manifest.color_scheme_dark.theme_color.toUpperCase(), darkValue,
      `color_scheme_dark.theme_color ist nicht der dunkle Token-Wert (${label})`);
    assert.equal(manifest.color_scheme_dark.background_color.toUpperCase(), darkValue,
      `color_scheme_dark.background_color ist nicht der dunkle Token-Wert (${label})`);
  }

  const html = readFileSync(path.join(HERE, '..', 'public', 'index.html'), 'utf8');
  const meta = html.match(/<meta name="theme-color" content="([^"]*)" media="\(prefers-color-scheme: dark\)"/);
  assert.ok(meta, 'index.html traegt keine dunkle theme-color-Meta');
  assert.equal(meta[1].toUpperCase(), darkValue, 'die dunkle theme-color-Meta ist nicht der dunkle Token-Wert');
});

// Gegenprobe zur Ableitung selbst: liest der Guard die Route ueberhaupt, oder
// verglichen die Tests oben ein leeres Objekt mit sich selbst?
test('die Route wird wirklich ausgelesen', () => {
  const server = serverManifest();
  assert.equal(server.display, 'standalone');
  assert.ok(Object.keys(server).length >= 10, 'die Route liefert auffaellig wenige Schluessel');
  assert.ok(server.icons.length >= 4, 'die Route fuehrt keine Icons');
});

// --------------------------------------------------------
// App-Shortcuts (#3009): langes Druecken auf das installierte Symbol
// --------------------------------------------------------

const EXPECTED_SHORTCUTS = [
  { name: 'Neuer Termin', short_name: 'Termin', url: '/calendar?new' },
  { name: 'Einkaufsliste', short_name: 'Einkauf', url: '/shopping' },
  { name: 'Neue Aufgabe', short_name: 'Aufgabe', url: '/tasks?new' },
  { name: 'Kalender heute', short_name: 'Heute', url: '/calendar?date=today' },
];

test('beide Manifest-Quellen tragen genau die vier Shortcuts (#3009)', () => {
  assert.deepEqual(staticManifest.shortcuts, EXPECTED_SHORTCUTS, 'public/manifest.json');
  assert.deepEqual(serverManifest().shortcuts, EXPECTED_SHORTCUTS, 'Route /manifest.webmanifest');
});

// Gelesen statt importiert (wie serverManifestSource oben): routes.ts liegt unter
// einem Browser-absoluten Pfad (`/settings/registry.ts` u.a.) und laesst sich
// ausserhalb des Browser-Loaders der anderen Router-Tests nicht importieren.
test('jede Shortcut-Adresse bleibt im Scope und fuehrt zu einer bekannten Route (#3009)', () => {
  const routesSource = readFileSync(path.join(HERE, '..', 'public', 'shell', 'router', 'routes.ts'), 'utf8');
  const knownPaths = new Set([...routesSource.matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1]));
  for (const { url } of EXPECTED_SHORTCUTS) {
    const shortcutPath = url.split('?')[0];
    assert.ok(shortcutPath.startsWith('/'), `${url}: ausserhalb des Scope "/"`);
    assert.ok(knownPaths.has(shortcutPath), `${url}: "${shortcutPath}" ist keine bekannte Route`);
  }
});

// Die beiden Erstellen-Shortcuts tragen `?new` - denselben Parameter, den
// consumeNewShortcut() (utils/fab.ts) nach der Navigation ausliest, um die
// Primaeraktion der Seite auszuloesen (Details und Verhalten: test-fab.js).
test('die beiden Erstellen-Shortcuts tragen ?new, "heute" traegt ?date=today (#3009)', () => {
  const byName = Object.fromEntries(EXPECTED_SHORTCUTS.map((s) => [s.name, s.url]));
  assert.equal(new URLSearchParams(byName['Neuer Termin'].split('?')[1]).has('new'), true);
  assert.equal(new URLSearchParams(byName['Neue Aufgabe'].split('?')[1]).has('new'), true);
  assert.equal(new URLSearchParams(byName['Kalender heute'].split('?')[1]).get('date'), 'today');
});
