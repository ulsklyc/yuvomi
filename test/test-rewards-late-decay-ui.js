/**
 * Modul: Spaetabzug - Oberflaeche (Toggle im Einstellungsblatt, Vermerk im Verlauf)
 * Zweck: Der Backend-Teil (test-rewards-late-decay.js) bucht den reduzierten
 *        Betrag und traegt `decay_days`/`base_points` ins Ledger. Diese Suite
 *        haelt die zwei Versprechen der Oberflaeche:
 *        (1) Das Einstellungsblatt der Belohnungen zeigt den Admin-Schalter und
 *            schreibt genau `tasks_late_decay_enabled` (opt-in, Standard aus).
 *        (2) Eine Ledger-Zeile mit `decay_days > 0` zeigt den vollen Wert
 *            durchgestrichen neben dem ausgezahlten und einen knappen Vermerk
 *            „N Tage zu spaet" in der Pluralform der Sprache - ohne decay_days
 *            bleibt die Zeile, wie sie war.
 *
 * WIE GEMESSEN WIRD. Der Schalter steht in test:settings-module-sheets-browser,
 * hier nur seine Auffindbarkeit; die Zeile wird GEZEICHNET: die Seitenspalte
 * der Praemien-Seite (`renderRecentLedger`, views/ledger.ts) baut sie aus
 * `state.recentLedger`, mit dem t() des Test-Loaders (`schluessel{werte}`);
 * jeden Satz darin setzt danach das echte t() aus den echten Locales ein -
 * Pluralform inklusive.
 *
 * Ausfuehren: npm run test:rewards-late-decay-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { register } from 'node:module';

register('./test-browser-loader.mjs', import.meta.url);

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const LOCALE_DIR = new URL('../public/locales/', import.meta.url);
const localeFile = (locale) => JSON.parse(readFileSync(new URL(`${locale}.json`, LOCALE_DIR), 'utf8'));

/* ------------------------------------------------------------------ Schalter */

// Der Schalter selbst (Standard aus, schreibt genau `tasks_late_decay_enabled`, faellt zurueck):
// test:settings-module-sheets-browser, "the rewards switch tasks-late-decay ...".
test('der Spaetabzug ist als Option seines Blatts auffindbar', () => {
  // Der Abschnitt fuehrt die Option als Sprungziel (tiefe Links, Suche).
  const registry = read('public/settings/registry.ts');
  assert.match(registry, /'settings\.rewardsLateDecayLabel'/,
    'registry.js fuehrt die Option des Blatts');
});

/* ------------------------------------------------------------------- Locales */

test('alle 27 Locales tragen Label, Hinweis und den Plural-Vermerk', () => {
  const files = readdirSync(LOCALE_DIR).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 27, 'erwartet 27 Locale-Dateien');
  for (const file of files) {
    const data = localeFile(file.replace(/\.json$/, ''));
    for (const key of ['rewardsLateDecayLabel', 'rewardsLateDecayHint']) {
      assert.ok((data.settings?.[key] ?? '').trim(), `${file}: settings.${key} fehlt`);
    }
    const base = data.rewards?.ledgerLateDecayNote ?? '';
    assert.ok(base.includes('{{count}}'), `${file}: rewards.ledgerLateDecayNote braucht {{count}}`);
    assert.ok((data.rewards?.ledgerLateDecayNote_one ?? '').trim(),
      `${file}: rewards.ledgerLateDecayNote_one fehlt (Stand der Referenz de)`);
  }
});

/* ------------------------------------------------- Die Gebaute Buchungszeile */

// i18n.js ist Browser-Code: Umgebung stellen, bevor das Modul geladen wird
// (dasselbe Muster wie test-i18n-plural.js).
const store = new Map();
global.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
global.document = { documentElement: { lang: '', dir: '' } };
global.window = { dispatchEvent: () => {}, matchMedia: () => ({ matches: false }) };
global.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init); } };
global.fetch = async (url) => {
  const locale = String(url).replace('/locales/', '').replace('.json', '');
  return { ok: true, json: async () => localeFile(locale) };
};
Object.defineProperty(global, 'navigator', {
  value: { languages: ['de-DE'], language: 'de-DE' },
  writable: true,
  configurable: true,
});

const { initI18n, setLocale, t } = await import('../public/i18n.js');
await initI18n();

// Die Seite laedt ueber den Test-Loader (lit-html, das t() mit `schluessel{werte}`);
// i18n.js oben ist das echte Modul mit den echten Locales.
const { markupOf } = await import('./lit-markup.js');
const { renderRecentLedger } = await import('../public/pages/rewards/views/ledger.ts');
const { state } = await import('../public/pages/rewards/state.ts');

/**
 * Die Buchungszeile, wie die Seitenspalte der Uebersicht sie zeichnet, mit den
 * Saetzen in der aktiven Sprache: jedes `rewards.<schluessel>{werte}` des
 * Test-Loaders setzt das echte t() ein.
 * @param {Record<string, unknown>} row
 * @returns {string}
 */
function ledgerRowHtml(row) {
  const saved = state.recentLedger;
  try {
    state.recentLedger = /** @type {any} */ ([row]);
    const html = markupOf(renderRecentLedger()).replace(/&quot;/g, '"');
    const li = html.match(/<li class="list-row rw-ledger-row">[\s\S]*?<\/li>/);
    assert.ok(li, 'die Seitenspalte zeichnet die Buchungszeile');
    return li[0].replace(/\b(rewards\.[\w.]+)(\{[^{}]*\})?/g, (_m, key, values) => t(key, values ? JSON.parse(values) : {}));
  } finally {
    state.recentLedger = saved;
  }
}

test('eine Gutschrift mit decay_days=3, base_points=5: voller Wert durchgestrichen, Auszahlung und Vermerk', async () => {
  await setLocale('de');
  const html = ledgerRowHtml({
    type: 'earn', reason: 'Zähne putzen', user_name: 'Max', created_at: '2026-10-30T09:00:00.000Z',
    delta: 2, base_points: 5, decay_days: 3,
  });
  assert.match(html, /<s class="rw-delta__base" aria-hidden="true">5<\/s>/,
    'der volle Wert steht durchgestrichen (line-through-Klasse) vor der Auszahlung, stumm fuer Screen-Reader');
  // Das Test-Dokument von lit-html (test/lit-markup.js) laesst Leerraum-Textknoten
  // weg; die Leerzeichen um die Ansage misst das Markup hier deshalb nicht.
  assert.match(html, /<span class="rw-delta rw-delta--pos">.*>5<\/s><span class="sr-only"> ?statt 5<\/span> ?\+2<\/span>/s,
    'die ausgezahlten +2 Punkte stehen direkt daneben, der Grundwert bekommt eine eigene Ansage');
  assert.match(html, /3 Tage zu spät/, 'der Vermerk nennt die Ueberfaelligkeit in der Pluralform');
});

test('ein Tag: Singular-Form, kein decay: Zeile unveraendert', async () => {
  await setLocale('de');
  const oneDay = ledgerRowHtml({
    type: 'earn', reason: 'Müll raus', user_name: 'Max', created_at: '2026-10-30T09:00:00.000Z',
    delta: 4, base_points: 5, decay_days: 1,
  });
  assert.match(oneDay, /1 Tag zu spät/, 'count=1 waehlt die _one-Form („Tag", nicht „Tage")');

  await setLocale('en');
  const plain = ledgerRowHtml({
    type: 'earn', reason: 'Tidy room', user_name: 'Max', created_at: '2026-10-30T09:00:00.000Z',
    delta: 5,
  });
  assert.doesNotMatch(plain, /<s\b|late-decay|days late/,
    'ohne decay_days (der Regelfall) traegt die Zeile keinen Vermerk und keinen Strich');
  const three = ledgerRowHtml({
    type: 'earn', reason: 'Tidy room', user_name: 'Max', created_at: '2026-10-30T09:00:00.000Z',
    delta: 2, base_points: 5, decay_days: 3,
  });
  assert.match(three, /3 days late/, 'englisch: Pluralform');
  const one = ledgerRowHtml({
    type: 'earn', reason: 'Tidy room', user_name: 'Max', created_at: '2026-10-30T09:00:00.000Z',
    delta: 4, base_points: 5, decay_days: 1,
  });
  assert.match(one, /1 day late/, 'englisch: Singularform');
});
