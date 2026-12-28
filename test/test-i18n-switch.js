/**
 * Modul: Sprachwechsel und Offline-Vorsorge (Critique R18)
 * Zweck: Der Service Worker cacht vorab nur noch die Rueckfallsprache; jede
 *        andere kommt beim ersten Abruf in den Cache. Zwei Zusagen von
 *        public/i18n.js haengen daran:
 *   1. EIN GESCHEITERTER WECHSEL AENDERT NICHTS. Offline auf eine Sprache, die
 *      dieses Geraet nie geladen hat: vorher standen Speicher und
 *      `currentLocale` schon auf der neuen Sprache, die Texte blieben in der
 *      alten, und der naechste Start fiel still auf Deutsch.
 *   2. DIE SPRACHE DES GERAETS WIRD DEM WORKER GENANNT (CACHE_LOCALE) - beim
 *      Start, beim Wechsel und wenn ein neuer Worker uebernimmt.
 * Ausfuehren: node --test test/test-i18n-switch.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { completeLocale, fillFrom } from '../scripts/build/locale-files.ts';

const LOCALE_DIR = new URL('../public/locales/', import.meta.url);
const locales = readdirSync(LOCALE_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
const localeFile = (locale) => JSON.parse(readFileSync(new URL(`${locale}.json`, LOCALE_DIR), 'utf8'));

// i18n.js ist Browser-Code: Umgebung stellen, bevor das Modul geladen wird.
const store = new Map([['yuvomi-locale', 'en']]);
global.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
global.document = { documentElement: { lang: '', dir: '' } };
const events = [];
global.window = { dispatchEvent: (e) => { events.push(e.type); }, matchMedia: () => ({ matches: false }) };
global.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init); } };

/** Welche Sprachdateien das "Netz" gerade liefert; alles andere scheitert. */
let reachable = new Set(['de', 'en', 'fr']);
/** Die Offline-Seite des Workers: Status 200, aber HTML statt JSON. */
const offlinePage = { ok: true, json: async () => { throw new SyntaxError("Unexpected token '<'"); } };
/** Every language file the module asked for. */
/** @type {string[]} */
const asked = [];
/** null: the source files (npm run dev); else what the build ships. */
/** @type {((locale: string) => any) | null} */
let shipped = null;
global.fetch = async (url) => {
  const locale = String(url).replace('/locales/', '').replace('.json', '');
  asked.push(locale);
  if (!reachable.has(locale)) return offlinePage;
  return { ok: true, json: async () => shipped?.(locale) ?? localeFile(locale) };
};

const messages = [];
const swListeners = {};
const serviceWorker = {
  controller: { postMessage: (msg) => messages.push(msg) },
  addEventListener: (type, fn) => { (swListeners[type] ||= []).push(fn); },
};
Object.defineProperty(global, 'navigator', {
  value: { languages: ['en-US'], language: 'en-US', serviceWorker },
  writable: true,
  configurable: true,
});

const { initI18n, setLocale, getLocale, t } = await import('../public/i18n.js');
await initI18n();

const localeMessages = () => messages.filter((m) => m.type === 'CACHE_LOCALE').map((m) => m.locale);

test('the start names the device language to the worker', () => {
  assert.equal(getLocale(), 'en');
  assert.deepEqual(localeMessages(), ['en']);
});

test('a switch that cannot load its file changes nothing and throws', async () => {
  messages.length = 0;
  events.length = 0;
  reachable = new Set(['de', 'en']);
  const before = t('common.reload');

  await assert.rejects(setLocale('it'));

  assert.equal(getLocale(), 'en', 'die Sprache gilt weiter');
  assert.equal(store.get('yuvomi-locale'), 'en', 'der naechste Start darf nicht still auf die Rueckfallsprache fallen');
  assert.equal(t('common.reload'), before, 'Texte unveraendert');
  assert.equal(global.document.documentElement.lang, 'en');
  assert.deepEqual(events, [], 'kein locale-changed fuer einen Wechsel, der nicht stattfand');
  assert.deepEqual(localeMessages(), []);
});

test('a switch that loads commits everything at once and names the language to the worker', async () => {
  messages.length = 0;
  events.length = 0;
  reachable = new Set(['de', 'en', 'fr']);

  await setLocale('fr');

  assert.equal(getLocale(), 'fr');
  assert.equal(store.get('yuvomi-locale'), 'fr');
  assert.equal(t('common.reload'), localeFile('fr').common.reload);
  assert.deepEqual(events, ['locale-changed']);
  assert.deepEqual(localeMessages(), ['fr']);
});

test('a switch that was overtaken sets nothing', async () => {
  reachable = new Set(['de', 'en', 'fr', 'es']);
  const slow = setLocale('es');
  const fast = setLocale('en');
  await Promise.all([slow, fast]);
  assert.equal(getLocale(), 'en');
  assert.equal(store.get('yuvomi-locale'), 'en');
});

test('a new worker taking over is told the language again', () => {
  messages.length = 0;
  assert.ok(swListeners.controllerchange?.length, 'i18n.js hoert nicht auf controllerchange');
  swListeners.controllerchange.forEach((fn) => fn());
  assert.deepEqual(localeMessages(), ['en']);
});

test('the fallback language needs no message: the worker precaches it', async () => {
  messages.length = 0;
  await setLocale('de');
  assert.deepEqual(localeMessages(), []);
});

// --------------------------------------------------------
// German is loaded only when a file needs it
// --------------------------------------------------------
const built = (/** @type {string} */ locale) => JSON.parse(completeLocale(localeFile(locale), localeFile('de')));
const start = async (/** @type {string} */ locale) => {
  store.set('yuvomi-locale', locale);
  asked.length = 0;
  await initI18n();
};

test('a complete file starts and switches without the German one', async () => {
  shipped = (locale) => (locale === 'de' ? null : built(locale));
  reachable = new Set(['de', 'en', 'fr']);
  await start('en');
  assert.deepEqual(asked, ['en']);
  await setLocale('fr');
  assert.deepEqual(asked, ['en', 'fr']);
  await setLocale('de');
  assert.deepEqual(asked, ['en', 'fr', 'de']);
  assert.equal(t('common.reload'), localeFile('de').common.reload);
  await setLocale('fr');
  await setLocale('de');
  assert.deepEqual(asked, ['en', 'fr', 'de', 'fr'], 'German is read once');
});

test('a file that is not marked complete brings German along', async () => {
  shipped = null;
  await start('en');
  assert.deepEqual(asked, ['en', 'de']);
});

test('a start whose own file fails shows German', async () => {
  shipped = (locale) => (locale === 'de' ? null : built(locale));
  reachable = new Set(['de']);
  await start('it');
  assert.deepEqual(asked, ['it', 'de']);
  assert.equal(getLocale(), 'de');
  assert.equal(t('common.reload'), localeFile('de').common.reload);
});

test('a shipped file answers every key as the source file with German behind it did', () => {
  /** @returns {string[]} */
  const leaves = (/** @type {any} */ tree, prefix = '', /** @type {string[]} */ out = []) => {
    for (const [key, value] of Object.entries(tree)) {
      if (value && typeof value === 'object') leaves(value, `${prefix}${key}.`, out);
      else out.push(prefix + key);
    }
    return out;
  };
  const resolve = (/** @type {any} */ tree, /** @type {string} */ key) => key.split('.').reduce((o, k) => (o != null ? o[k] : undefined), tree);
  const german = localeFile('de');
  for (const locale of locales) {
    const own = localeFile(locale);
    const full = built(locale);
    delete full._complete;
    const keys = new Set([...leaves(german), ...leaves(own), ...leaves(full)]);
    for (const key of keys) assert.equal(resolve(full, key), resolve(own, key) ?? resolve(german, key), `${locale} ${key}`);
  }
});

test('the build fills missing, null and nested keys and keeps empty texts', () => {
  const filled = fillFrom(
    { a: '', b: null, c: { own_other: 'x' } },
    { a: 'A', b: 'B', c: { own_one: 'y', own_other: 'z' }, d: { e: 'E' } },
  );
  assert.deepEqual(filled, { a: '', b: 'B', c: { own_one: 'y', own_other: 'x' }, d: { e: 'E' } });
});
