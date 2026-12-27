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
 * Der Farbwaehler der Route, aus ihrem Quelltext ausgewertet (siehe unten:
 * server/index.js startet beim Import den Server).
 * @param {{ headers?: Record<string, string> }} req
 */
function manifestColorsForRequest(req) {
  const routeStart = serverSource.indexOf("app.get('/manifest.webmanifest'");
  assert.notEqual(routeStart, -1, 'Route /manifest.webmanifest nicht gefunden');
  const start = serverSource.lastIndexOf('const MANIFEST_COLORS', routeStart);
  assert.notEqual(start, -1, 'Farbtabelle MANIFEST_COLORS nicht gefunden');
  const code = serverSource.slice(start, routeStart);
  const resolve = new Function(`${code}; return manifestColorsForRequest;`)();
  return resolve(req);
}

/**
 * Das Manifest der Route als echtes Objekt.
 *
 * Ausgewertet statt zeilenweise gelesen: ein Regex ueber `key: wert,` sieht nur
 * einzeilige Eintraege, und genau daran waere der Guard vorbeigelaufen - ein
 * ueber drei Zeilen verteiltes Ternaer haette `orientation` klaglos wieder
 * eingefuehrt. Der Wert wird ausgerechnet, nicht erraten; `appName` ist die
 * einzige Laufzeit-Groesse und bekommt einen festen Platzhalter.
 * @param {{ headers?: Record<string, string> }} [req]
 */
function serverManifest(req = { headers: {} }) {
  const src = serverManifestSource();
  const objStart = src.indexOf('res.json({');
  assert.notEqual(objStart, -1, 'res.json({...}) nicht gefunden');
  const literal = src.slice(objStart + 'res.json('.length).trimEnd().replace(/\);?$/, '');
  // eslint-disable-next-line no-new-func
  return new Function('appName', 'colors', `return ${literal};`)(
    'TEST_APP_NAME', manifestColorsForRequest(req),
  );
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

// Refs #3573: Android-WebAPKs malen den Bereich ueber der Tastatur und hinter
// der Gestenleiste mit `background_color` aus dem Manifest. Chromium liest
// `color_scheme_dark` dafuer nicht; die Route liefert deshalb das zum
// Geraete- bzw. App-Theme passende Farbpaar direkt.
test('die Manifest-Route liefert das Farbpaar fuer System- und App-Theme (#3573)', () => {
  const tokens = readFileSync(path.join(HERE, '..', 'public', 'styles', 'tokens.css'), 'utf8');
  const light = tokens.match(/--_neutral-100:\s*(#[0-9a-fA-F]{3,8})\s*;/);
  assert.ok(light, '--_neutral-100 nicht in tokens.css gefunden');
  const dark = tokens.match(/@media screen and \(prefers-color-scheme: dark\)[\s\S]*?--_neutral-100:\s*(#[0-9a-fA-F]{3,8})\s*;/);
  assert.ok(dark, '--_neutral-100 nicht im Dark-Media-Block gefunden');
  const lightValue = light[1].trim().toUpperCase();
  const darkValue = dark[1].trim().toUpperCase();

  /** @param {Record<string, string>} headers */
  const colorsFor = (headers) => {
    const manifest = serverManifest({ headers });
    return [manifest.theme_color.toUpperCase(), manifest.background_color.toUpperCase()];
  };

  assert.deepEqual(colorsFor({}), [lightValue, lightValue], 'ohne Hinweis bleibt es beim hellen Paar');
  assert.deepEqual(colorsFor({ 'sec-ch-prefers-color-scheme': 'light' }), [lightValue, lightValue]);
  assert.deepEqual(colorsFor({ 'sec-ch-prefers-color-scheme': 'dark' }), [darkValue, darkValue]);
  assert.deepEqual(colorsFor({ cookie: 'other=1; yuvomi-theme=dark' }), [darkValue, darkValue],
    'ausdrueckliche Dunkel-Wahl schlaegt helles System');
  assert.deepEqual(colorsFor({ 'sec-ch-prefers-color-scheme': 'dark', cookie: 'yuvomi-theme=light' }), [lightValue, lightValue],
    'ausdrueckliche Hell-Wahl schlaegt dunkles System');
  assert.deepEqual(colorsFor({ 'sec-ch-prefers-color-scheme': 'dark', cookie: 'yuvomi-theme=system' }), [darkValue, darkValue],
    'Automatisch folgt wieder dem System-Hinweis');
});

test('Manifest-Route und HTML tragen die Farbschema-Aushandlung (#3573)', () => {
  const route = serverManifestSource();
  assert.match(route, /res\.setHeader\('Vary', 'Sec-CH-Prefers-Color-Scheme, Cookie'\)/,
    'die Manifest-Antwort variiert je Hinweis und App-Wahl');
  assert.match(serverSource, /res\.setHeader\('Accept-CH', 'Sec-CH-Prefers-Color-Scheme'\)/,
    'HTML-Antworten muessen den Hinweis an die Manifest-Route anfordern');
});

test('theme-init.js legt die Theme-Wahl als Cookie fuer die Manifest-Route ab (#3573)', () => {
  const source = readFileSync(path.join(HERE, '..', 'public', 'theme-init.js'), 'utf8');
  const nightHours = readFileSync(path.join(HERE, '..', 'public', 'night-hours.js'), 'utf8');
  new Function(nightHours)();

  /**
   * @param {Record<string, string>} entries
   * @param {string} [protocol]
   */
  const cookieFor = (entries, protocol = 'http:') => {
    /** @type {Map<string, string>} */
    const map = new Map(Object.entries(entries));
    const storage = {
      get length() { return map.size; },
      /** @param {number} i */
      key: (i) => [...map.keys()][i] ?? null,
      /** @param {string} k */
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      /** @param {string} k @param {string} v */
      setItem: (k, v) => { map.set(k, String(v)); },
      /** @param {string} k */
      removeItem: (k) => { map.delete(k); },
    };
    /** @type {Map<string, string>} */
    const attrs = new Map();
    const root = {
      /** @param {string} k @param {string} v */
      setAttribute: (k, v) => { attrs.set(k, String(v)); },
      /** @param {string} k */
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      /** @param {string} k */
      removeAttribute: (k) => { attrs.delete(k); },
      /** @param {string} k */
      hasAttribute: (k) => attrs.has(k),
    };
    let cookie = '';
    const document = {
      documentElement: root,
      querySelectorAll: () => [],
      querySelector: () => null,
    };
    Object.defineProperty(document, 'cookie', {
      get: () => cookie,
      /** @param {string} value */
      set: (value) => { cookie = value; },
    });
    const DeviceDate = class extends Date { getHours() { return 12; } };
    new Function('localStorage', 'sessionStorage', 'document', 'location', 'Date', 'window', source)(
      storage, storage, document, { pathname: '/', protocol }, DeviceDate, {},
    );
    return cookie;
  };

  assert.match(cookieFor({}), /^yuvomi-theme=; Path=\/; Max-Age=0; SameSite=Lax$/,
    'Automatisch loescht eine fruehere Wahl');
  assert.equal(cookieFor({ 'yuvomi-theme': 'dark' }), 'yuvomi-theme=dark; Path=/; Max-Age=31536000; SameSite=Lax');
  assert.match(cookieFor({ 'yuvomi-theme': 'light' }), /^yuvomi-theme=light;/);
  assert.match(cookieFor({ 'yuvomi-theme': 'dark' }, 'https:'), /; Secure$/,
    'HTTPS setzt das Cookie Secure');
});

// Gegenprobe zur Ableitung selbst: liest der Guard die Route ueberhaupt, oder
// verglichen die Tests oben ein leeres Objekt mit sich selbst?
test('die Route wird wirklich ausgelesen', () => {
  const server = serverManifest();
  assert.equal(server.display, 'standalone');
  assert.ok(Object.keys(server).length >= 10, 'die Route liefert auffaellig wenige Schluessel');
  assert.ok(server.icons.length >= 4, 'die Route fuehrt keine Icons');
});
