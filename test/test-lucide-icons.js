/**
 * Modul: Guard - jeder benutzte Icon-Name steht auch im Bundle
 * Zweck: `lucide.createIcons()` ersetzt ein `<i data-lucide="foo">` durch ein
 *        SVG, wenn es `foo` kennt - und laesst es sonst stehen, mit einer
 *        Warnung in der Konsole und ohne Icon in der Oberflaeche. Nichts
 *        bricht, nichts wird rot, der Knopf ist nur leer.
 *
 *        Anlass (2026-08-25): `tag-off` in der Massenauswahl der Aufgaben und
 *        `image-search` im Abo-Formular waren beide nicht im gebuendelten
 *        Lucide v0.469.0. Zwei Knoepfe ohne Icon, unbemerkt, weil der einzige
 *        Hinweis eine Browser-Warnung ist, die niemand liest.
 *
 *        Der Guard ist ausserdem das Netz unter einem Bundle-Update: Lucide
 *        benennt Icons zwischen Versionen um und laesst die Altnamen irgendwann
 *        fallen (`alert-triangle` → `triangle-alert`; die App benutzt beide
 *        Schreibweisen). Ein Update ohne diesen Guard tauschte ein leeres Icon
 *        gegen mehrere aus.
 * Ausfuehren: node --test test/test-lucide-icons.js
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { appSources, readAppSource } from './app-sources.js';
import { FakeDocument } from './fake-dom.js';
import { createPageFab, setPageFabAction } from '../public/utils/fab.js';

const ROOT       = fileURLToPath(new URL('../', import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const BUNDLE     = path.join(PUBLIC_DIR, 'lucide.min.js');

/**
 * Die Icons, die das Bundle kennt.
 *
 * Es fuehrt sie minifiziert als `PascalName:kuerzel` - der Name bleibt lesbar,
 * weil `createIcons` ihn zur Laufzeit aus dem Attribut ableitet. Genau diese
 * Ableitung wird hier nachvollzogen, nicht eine gepflegte Liste: eine Liste
 * waere die zweite Wahrheit neben dem Bundle.
 */
function bundledIcons() {
  const src = readFileSync(BUNDLE, 'utf8');
  return new Set([...src.matchAll(/([A-Z][A-Za-z0-9]*):[a-zA-Z$_]/g)].map((m) => m[1]));
}

/** `tag-off` → `TagOff`, so wie lucide.createIcons() den Namen aufloest. */
const toPascal = (kebab) => kebab.split('-').map((s) => s[0].toUpperCase() + s.slice(1)).join('');

/**
 * Alle benutzten Icon-Namen samt Fundstelle.
 *
 * Drei Schreibweisen: das Attribut im Markup, die `icon:`-Eigenschaft der
 * datengetriebenen Listen (Modul-Registry, Gesundheits-Reiter, Formatierungs-
 * leiste), die spaeter genau dieses Attribut bauen - und die Vorschlagsreihe
 * der Symbolauswahl (#873).
 *
 * DIE DRITTE STEHT HIER, WEIL DER GUARD SIE SONST NICHT SAEHE. `SUGGESTIONS`
 * in components/icon-picker.js ist eine nackte Liste von Zeichenketten: kein
 * `data-lucide`, kein `icon:`, also fuer die beiden Muster darueber unsichtbar.
 * Ein Lucide-Update, das einen dieser Namen fallen laesst, haette eine leere
 * Kachel im Raster hinterlassen - und der Guard waere gruen geblieben, weil er
 * die Liste nie gelesen hat.
 */
function usedIcons() {
  const used = new Map();
  const add = (name, file) => {
    if (!used.has(name)) used.set(name, new Set());
    used.get(name).add(`public/${file}`);
  };
  for (const file of appSources({ html: true })) {
    const src = readAppSource(file);
    for (const m of src.matchAll(/data-lucide="([a-z0-9-]+)"/g)) add(m[1], file);
    for (const m of src.matchAll(/\bicon:\s*['"]([a-z0-9-]+)['"]/g)) add(m[1], file);
    for (const name of suggestionNames(src)) add(name, file);
  }
  return used;
}

/**
 * Die Namen aus einem `const SUGGESTIONS = [...]`-Block.
 *
 * Ueber den Block und nicht ueber jede Zeichenkette der Datei: `'film'` ist ein
 * Icon-Name, `'input'` ein Selektor, und ein Muster, das beide einsammelt,
 * meldete lauter Fehlalarme.
 */
function suggestionNames(src) {
  const block = src.match(/const SUGGESTIONS = \[([\s\S]*?)\];/);
  if (!block) return [];
  return [...block[1].matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
}

test('das Bundle wird ueberhaupt gelesen', () => {
  const icons = bundledIcons();
  // Ohne diese Probe koennte ein geaendertes Bundle-Format die Menge leeren -
  // und der Guard darunter waere gruen, weil er nichts mehr vergleicht.
  assert.ok(icons.size > 1000, `nur ${icons.size} Icons erkannt - liest der Parser das Bundle noch?`);
  for (const known of ['Tag', 'Pencil', 'Plus', 'Check', 'ListChecks']) {
    assert.ok(icons.has(known), `${known} muss im Bundle stehen`);
  }
});

test('es werden ueberhaupt Icon-Namen gefunden', () => {
  const used = usedIcons();
  assert.ok(used.size > 100, `nur ${used.size} benutzte Namen gefunden - greift die Suche noch?`);
});

test('jeder benutzte Icon-Name steht im gebuendelten Lucide', () => {
  const icons   = bundledIcons();
  const missing = [...usedIcons()]
    .filter(([name]) => !icons.has(toPascal(name)))
    .map(([name, files]) => `${name} (${[...files].join(', ')})`);

  assert.deepEqual(missing, [],
    'Diese Namen kennt das gebuendelte Lucide nicht. Der Knopf bleibt ohne Icon, ohne dass\n'
    + 'etwas bricht. Entweder einen vorhandenen Namen waehlen oder das Bundle erneuern -\n'
    + 'aber dann diesen Guard erneut laufen lassen, weil ein Update Altnamen fallen laesst.');
});

// ------------------------------------------------------------------
// Der Seiten-FAB bringt sein Zeichen fertig mit (#3415)
// ------------------------------------------------------------------

/**
 * The bundle and lucide-scope.js as index.html loads them, on a fresh document.
 * @param {() => void} run
 */
function withLucide(run) {
  const before = { window: globalThis.window, document: globalThis.document, lucide: globalThis.lucide };
  Object.assign(globalThis, { window: globalThis, document: new FakeDocument() });
  try {
    for (const file of ['lucide.min.js', 'lucide-scope.js']) {
      vm.runInThisContext(readFileSync(path.join(PUBLIC_DIR, file), 'utf8'), { filename: file });
    }
    run();
  } finally {
    Object.assign(globalThis, before);
  }
}

/**
 * A drawn glyph as data: tag, attributes, children.
 * @param {Element} el
 * @returns {{ tag: string, attrs: Record<string, string | null>, children: unknown[] }}
 */
function shape(el) {
  return {
    tag: el.tagName.toLowerCase(),
    attrs: Object.fromEntries(el.getAttributeNames().sort().map((name) => [name, el.getAttribute(name)])),
    children: [...el.children].map(shape),
  };
}

/**
 * What `createIcons` draws from the placeholder the FAB used to carry.
 * @param {string} name
 */
function drawnByCreateIcons(name) {
  const holder = document.createElement('button');
  const i = document.createElement('i');
  i.dataset.lucide = name;
  i.setAttribute('aria-hidden', 'true');
  holder.appendChild(i);
  // lucide-scope.js reads `node.attributes`, which the fake DOM does not carry.
  Object.defineProperty(i, 'attributes', { get: () => i.getAttributeNames().map((n) => ({ name: n, value: i.getAttribute(n) })) });
  window.lucide.createIcons({ el: holder });
  return shape(holder.children[0]);
}

test('createPageFab liefert den Knopf mit gezeichnetem Zeichen, wie createIcons es zeichnet', () => {
  withLucide(() => {
    assert.deepEqual([...createPageFab().children].map(shape), [drawnByCreateIcons('plus')]);
    assert.deepEqual([...createPageFab({ icon: 'calendar-plus' }).children].map(shape), [drawnByCreateIcons('calendar-plus')]);
  });
});

test('ein spaeterer Zeichenwechsel am FAB zeichnet das neue Zeichen', () => {
  withLucide(() => {
    const fab = createPageFab({ id: 'x-fab' });
    const word = document.createElement('span');
    word.className = 'toolbar-new-btn__label';
    fab.appendChild(word);

    setPageFabAction(fab, { icon: 'gift', label: 'Bonus' });
    assert.deepEqual([...fab.children].map(shape), [drawnByCreateIcons('gift'), shape(word)]);

    setPageFabAction(fab, { label: 'Bonus' });
    assert.deepEqual(shape(fab.children[0]), drawnByCreateIcons('gift'), 'ohne icon bleibt das Zeichen');
  });
});

test('ohne Lucide traegt der FAB den Platzhalter, den updateNav() nachzeichnet', () => {
  const before = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window: {}, document: new FakeDocument() });
  try {
    const nav = document.createElement('div');
    nav.appendChild(createPageFab({ icon: 'calendar-plus' }));
    // The router's selector: it draws only the `<i>` placeholders.
    assert.deepEqual([...nav.querySelectorAll('i[data-lucide]')].map((i) => i.getAttribute('data-lucide')), ['calendar-plus']);
  } finally {
    Object.assign(globalThis, before);
  }
});
