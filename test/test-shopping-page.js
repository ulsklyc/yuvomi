/**
 * Tests: die Einkaufsseite als Verhalten (Einkauf PR 3, Phase 4).
 * Modul: public/pages/shopping/ (die echte render() ueber test/shopping-harness.js)
 *
 * WARUM: Hier standen Text-Leser auf den Einkaufsquelltext (pageSource('shopping')
 * in test-shopping.js und Nachbarn). Sie fragten, WIE eine Stelle geschrieben
 * ist; diese Faelle fragen die gezeichnete Seite, was ein Tipp tut.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-shopping-page.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withShopping, itemRow, listRow } from './shopping-harness.js';
import { stylesheet, token, elementOf, PHONE, DESKTOP } from './css-cascade.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

const BROT = itemRow({ id: 5, name: 'Brot', category: 'Backwaren', quantity: '2' });
const MILCH = itemRow({ id: 6, name: 'Milch', category: 'Milchprodukte' });
const SALZ = itemRow({ id: 7, name: 'Salz', is_checked: 1 });

/** Ein Blatt unter public/styles/ als Text (fuer eine Kaskade in Ladereihenfolge). @param {string} name */
const blatt = (name) => readFileSync(new URL(`../public/styles/${name}`, import.meta.url), 'utf8');
// Die geteilte Zeile steht in list-row.css, die Einkaufs-Abweichungen in shopping.css:
// gemessen wird die Kaskade in Ladereihenfolge (list-row.css vor dem Seitenblatt).
const KASKADE = stylesheet('../public/styles/shopping.css', `${blatt('list-row.css')}\n${blatt('shopping.css')}`);
const NUR_ZEILE = stylesheet('../public/styles/list-row.css');

/** Ein Submit, wie der Browser es fuehrt. @param {any} form */
const submit = (form) => form.dispatchEvent({ type: 'submit' });

/** @param {Array<[string, string, unknown]>} bodies @param {string} method @param {string} path */
const sent = (bodies, method, path) => bodies.filter(([m, p]) => m === method && p === path).map(([, , b]) => b);

test('Zeile: der Tipp auf den Zeilenkoerper hakt ab, ein Knopf in der Zeile nicht; Bearbeiten steht als Stift im Mehr-Knopf', async () => {
  await withShopping({ items: [BROT, MILCH] }, async (page) => {
    const row = /** @type {FakeEl} */ (page.container.querySelector('.shopping-item[data-item-id="5"]'));
    assert.ok(!row.querySelector('.list-row__main--interactive'), 'der Zeilenkoerper ist kein Oeffnen-Knopf');
    await page.tap('.shopping-item[data-item-id="6"] .row-action--more');
    assert.deepEqual(sent(page.bodies, 'PATCH', '/shopping/items/6'), [], 'der Mehr-Knopf hakt nicht ab');
    const edit = page.menu('shopping-item-menu-5').querySelector('[data-action="item-details"]');
    assert.ok(edit, 'Bearbeiten steht im Mehr-Knopf der Zeile');
    assert.equal(edit.querySelector('[data-lucide]')?.getAttribute('data-lucide'), 'pencil');
    await page.tap('.shopping-item[data-item-id="5"] .list-row__name');
    assert.deepEqual(sent(page.bodies, 'PATCH', '/shopping/items/5').map((b) => /** @type {any} */ (b).is_checked), [1], 'der Tipp auf die Zeile hakt ab');
  });
});

/**
 * Ruestet den Verwalter im Dialog mit einem `configure` aus, das seine Angaben festhaelt
 * (die Buehne kennt kein Custom Element).
 * @param {Record<string, any>[]} into
 */
const managerProbe = (into) => (/** @type {FakeEl} */ panel) => {
  const el = /** @type {any} */ (panel.querySelector('yuvomi-category-manager'));
  assert.ok(el, 'der Dialog traegt den geteilten Verwalter <yuvomi-category-manager>');
  el.configure = (/** @type {Record<string, any>} */ cfg) => { into.push(cfg); };
};

test('Loeschen: Artikel, Abgehakte, Liste und Vorrats-Uebernahme laufen ueber das geteilte Rueckgaengig; die Liste fragt vorher mit der Artikelzahl', async () => {
  await withShopping({ items: [BROT, MILCH, SALZ], lists: [listRow({ id: 1, item_total: 3, item_checked: 1 }), listRow({ id: 2, name: 'Drogerie' })] }, async (page) => {
    const before = () => page.undos.length;
    let n = before();
    page.menu('shopping-item-menu-5');
    await page.tap('#shopping-item-menu-5 [data-action="delete-item"]');
    assert.equal(page.undos.length, n + 1, 'der einzelne Artikel');
    assert.deepEqual(sent(page.bodies, 'DELETE', '/shopping/items/5'), [], 'geloescht wird erst, wenn das Fenster verstreicht');
    n = page.undos.length;
    await page.tap('[data-action="clear-checked"]');
    assert.equal(page.undos.length, n + 1, '„Abgehakt loeschen"');
    n = page.undos.length;
    const asked = page.confirms.length;
    await page.tap('[data-action="delete-list"]');
    assert.equal(page.confirms.length, asked + 1, 'die Liste fragt zusaetzlich nach - eine Rueckfrage schuetzt vor dem Fehlgriff, ein Undo vor dem falschen Entschluss');
    assert.match(page.confirms.at(-1) ?? '', /^shopping\.deleteListConfirm\{.*"count":\d/, 'die Rueckfrage nennt die Artikelzahl');
    assert.equal(page.undos.length, n + 1, 'die ganze Liste');
  });
  // Die Uebernahme in den Vorrat ohne Abraeumen der Liste: eigenes Rueckgaengig (R23 D3).
  await withShopping({
    items: [BROT, SALZ], answers: { '/pantry': { data: [], locations: [] } },
    write: (method, path) => (path === '/pantry/import-shopping' ? { data: { added: 1, merged: 0, changes: [{ id: 1 }] } } : { data: {} }),
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="checked-to-pantry"]');
    const { panel } = await page.openDialog();
    const clear = /** @type {any} */ (panel.querySelector('#pantry-transfer-clear'));
    assert.ok(clear, 'der Schalter zum Abraeumen steht');
    clear.checked = false;
    /** @type {any} */ (panel.querySelector('#pantry-transfer-confirm')).click();
    await page.quiet();
    assert.equal(sent(page.bodies, 'POST', '/pantry/import-shopping').length, 1);
    assert.equal(page.undos.length, 1, 'die Uebernahme ohne Abraeumen traegt ihr Rueckgaengig');
  });
});

test('Kategorien verwalten: der geteilte Verwalter auf /shopping/categories, lokalisierte Namen, Auffrischen im Ereignis (auch nach dem Schliessen)', async () => {
  await withShopping({ items: [BROT] }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="manage-categories"]');
    /** @type {Record<string, any>[]} */
    const configs = [];
    const { panel, config } = await page.openDialog(managerProbe(configs));
    assert.equal(configs.length, 1);
    assert.equal(configs[0].basePath, '/shopping/categories');
    assert.equal(configs[0].errorFallbackKey, 'common.errorGeneric', 'nie der Satz des Servers (#1909)');
    assert.equal(configs[0].labelResolver({ name: 'Obst & Gemüse' }), configs[0].labelResolver({ name: 'Obst & Gemüse' }));
    assert.notEqual(configs[0].labelResolver({ name: 'Obst & Gemüse' }), undefined, 'Vorgabe-Kategorien werden lokalisiert');
    // Schliessen meldet nichts ab: das Ereignis des Loeschens kommt erst danach.
    config.onClose?.();
    const asked = page.asked.length;
    panel.querySelector('yuvomi-category-manager').dispatchEvent(new (/** @type {any} */ (globalThis).Event)('category-manager-changed'));
    await page.quiet();
    const after = page.asked.slice(asked);
    assert.ok(after.includes('/shopping/categories'), 'die Kategorien werden neu geladen');
    assert.ok(after.includes('/shopping/1/items'), 'und die Artikel - sie tragen die Kategorie als Namen');
  });
});

test('Laeden verwalten: derselbe Verwalter auf /shopping/stores, Fehler im eigenen Satz', async () => {
  await withShopping({ items: [BROT] }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="manage-stores"]');
    /** @type {Record<string, any>[]} */
    const configs = [];
    const { panel, config } = await page.openDialog(managerProbe(configs));
    assert.equal(configs[0].basePath, '/shopping/stores');
    assert.equal(configs[0].errorFallbackKey, 'common.errorGeneric');
    config.onClose?.();
    const asked = page.asked.length;
    panel.querySelector('yuvomi-category-manager').dispatchEvent(new (/** @type {any} */ (globalThis).Event)('category-manager-changed'));
    await page.quiet();
    assert.ok(page.asked.slice(asked).includes('/shopping/stores'), 'nach dem Schliessen noch gehoert');
  });
});

test('Deep-Link ?manage=categories oeffnet den Kategorie-Verwalter, das Schliessen nimmt die Query wieder weg', async () => {
  await withShopping({ search: '?manage=categories' }, async (page) => {
    for (let i = 0; i < 50 && !page.opened.length; i += 1) await new Promise((r) => { setTimeout(r, 10); });
    assert.equal(page.opened.length, 1);
    /** @type {Record<string, any>[]} */
    const configs = [];
    await page.openDialog(managerProbe(configs));
    assert.equal(configs[0].basePath, '/shopping/categories');
  });
});

test('Import aus dem Essensplan: ein Menueeintrag, Von heute bis heute+6, die Vorschau fragt dieselbe Route', async () => {
  await withShopping({ items: [BROT] }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="import-meals"]');
    const { panel } = await page.openDialog();
    assert.equal(panel.querySelector('#shopping-import-from')?.getAttribute('value'), '2026-10-08');
    assert.equal(panel.querySelector('#shopping-import-to')?.getAttribute('value'), '2026-10-14', 'sieben Tage, heute + 6');
    await page.quiet();
    assert.deepEqual(sent(page.bodies, 'POST', '/shopping/1/import-meal-plan'), [{ from: '2026-10-08', to: '2026-10-14', preview: true }]);
    assert.equal(panel.querySelector('#shopping-import-preview')?.textContent, 'shopping.importMealsEmpty', 'leerer Zeitraum: der eigene Satz');
  });
});

test('Abhaken zeichnet nur die eigene Zeile: die Nachbarzeile bleibt derselbe Knoten (#276)', async () => {
  await withShopping({ items: [BROT, MILCH], write: (m, path, body) => (m === 'PATCH' ? { data: { ...BROT, ...(/** @type {any} */ (body)) } } : { data: {} }) }, async (page) => {
    const list = /** @type {any} */ (page.container.querySelector('#items-list'));
    const neighbour = page.container.querySelector('.shopping-item[data-item-id="6"]');
    const lanes = page.container.querySelector('.items-lanes');
    await page.tap('.shopping-item[data-item-id="5"] [data-action="toggle-item"]');
    await page.quiet();
    assert.equal(sent(page.bodies, 'PATCH', '/shopping/items/5').length, 1, 'Vorbedingung: abgehakt');
    assert.equal(page.container.querySelector('.shopping-item[data-item-id="6"]'), neighbour, 'die Nachbarzeile wurde nicht neu gezeichnet');
    assert.equal(page.container.querySelector('.items-lanes'), lanes, 'der Listentraeger bleibt stehen');
    assert.ok(list.isConnected);
  });
});

test('Die Klick-Delegation haengt einmal am Inhalt, auch nach Listenwechsel hin und zurueck (#398); Umbenennen ist ein echter Knopf', async () => {
  await withShopping({ items: [BROT, itemRow({ id: 9, list_id: 2, name: 'Seife' })], lists: [listRow({ id: 1 }), listRow({ id: 2, name: 'Drogerie' })] }, async (page) => {
    await page.tap('[data-action="switch-list"][data-id="2"]');
    await page.quiet();
    await page.tap('[data-action="switch-list"][data-id="1"]');
    await page.quiet();
    await page.tap('.shopping-item[data-item-id="5"] .list-row__name');
    await page.quiet();
    assert.equal(sent(page.bodies, 'PATCH', '/shopping/items/5').length, 1, 'ein Tipp, ein Abhaken - ein doppelter Zuhoerer hoebe ihn wieder auf');
    const rename = page.menu('list-actions-menu').querySelector('[data-action="rename-list"]');
    assert.equal(rename?.tagName, 'BUTTON', 'Umbenennen ist ein <button>, Enter und Leertaste bringt der Browser mit');
    assert.equal(rename?.getAttribute('role'), 'menuitem');
  });
});

test('Artikel-Dialog: Bearbeiten oeffnet den Dialog, Nutzertext bleibt Text, der Link oeffnet sicher, Speichern schickt PATCH', async () => {
  const link = itemRow({ id: 6, name: '<b>Milch</b>', category: 'Milchprodukte', url: 'https://example.org/milch', quantity: '1 l' });
  await withShopping({
    items: [link, BROT],
    write: (m, path, body) => (m === 'PATCH' ? { data: { ...link, .../** @type {any} */ (body) } } : { data: {} }),
  }, async (page) => {
    page.menu('shopping-item-menu-6');
    const row = page.container.querySelector('.shopping-item[data-item-id="6"]');
    await page.tap('#shopping-item-menu-6 [data-action="item-details"]');
    const { panel } = await page.openDialog();
    const name = /** @type {any} */ (panel.querySelector('#item-details-name'));
    assert.equal(name.value, '<b>Milch</b>', 'der Name steht als Wert, nicht als Markup');
    assert.equal(panel.querySelector('b'), null, 'kein Nutzer-Markup im Dialog');
    const a = panel.querySelector('.item-details__link');
    assert.equal(a?.getAttribute('target'), '_blank');
    assert.equal(a?.getAttribute('rel'), 'noopener noreferrer');
    name.value = 'Hafermilch';
    /** @type {any} */ (panel.querySelector('#item-details-qty')).value = '';
    submit(panel.querySelector('#item-details-form'));
    await page.quiet();
    const [body] = sent(page.bodies, 'PATCH', '/shopping/items/6');
    assert.equal(/** @type {any} */ (body).name, 'Hafermilch');
    // Die Zeile zieht Name und Menge nach, ohne ersetzt zu werden: ihre Wisch-Zuhoerer bleiben.
    assert.equal(page.container.querySelector('.shopping-item[data-item-id="6"]'), row, 'dieselbe Zeile');
    assert.match(String(row?.querySelector('.list-row__name')?.textContent), /^Hafermilch/);
    assert.equal(row?.querySelector('.shopping-item__quantity'), null, 'die geloeschte Menge faellt aus der Metazeile');
  });
});

test('Artikel-Dialog: ein Kategoriewechsel gruppiert die Liste neu', async () => {
  await withShopping({
    items: [BROT, MILCH],
    write: (m, path, body) => (m === 'PATCH' ? { data: { ...MILCH, .../** @type {any} */ (body) } } : { data: {} }),
  }, async (page) => {
    page.menu('shopping-item-menu-6');
    await page.tap('#shopping-item-menu-6 [data-action="item-details"]');
    const { panel } = await page.openDialog();
    /** @type {any} */ (panel.querySelector('#item-details-cat')).value = 'Backwaren';
    submit(panel.querySelector('#item-details-form'));
    await page.quiet();
    const group = page.container.querySelector('.shopping-item[data-item-id="6"]')?.closest('.list-group');
    assert.equal(group?.getAttribute('data-category'), 'Backwaren', 'die Zeile steht unter ihrer neuen Kategorie');
  });
});

test('Gruppenkopf: h2 mit echtem Umschaltknopf, aria-expanded/-controls; Zuklappen faltet die Zeilen per hidden, ohne sie neu zu zeichnen', async () => {
  await withShopping({ items: [BROT, MILCH] }, async (page) => {
    const group = /** @type {FakeEl} */ (page.container.querySelector('.list-group[data-category="Backwaren"]'));
    const toggle = /** @type {FakeEl} */ (group.querySelector('h2.list-group__title > button.list-group__toggle'));
    assert.ok(toggle, 'h2 > button');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    const carrier = /** @type {any} */ (page.container.querySelector(`#${toggle.getAttribute('aria-controls')}`));
    assert.ok(carrier?.classList.contains('row-carrier'), 'aria-controls zeigt auf den Zeilentraeger');
    const row = carrier.querySelector('.shopping-item');
    toggle.click();
    await page.quiet();
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(carrier.hidden, true, 'gefaltet per [hidden]');
    assert.equal(carrier.querySelector('.shopping-item'), row, 'die Zeile bleibt im DOM');
  });
});

test('Kompakte Zeile und engerer Gruppen-Rhythmus gelten nur im Einkauf, die geteilte Zeile behaelt ihre Masse', async () => {
  await withShopping({ items: [BROT, MILCH] }, (page) => {
    const c = page.container;
    for (const env of [PHONE, DESKTOP]) {
      const item = /** @type {FakeEl} */ (c.querySelector('.shopping-item'));
      assert.equal(KASKADE.value(item, 'padding-top', { env }), '0', `${env.viewport}px: keine Blockpolsterung`);
      assert.equal(KASKADE.value(item, 'padding-bottom', { env }), '0');
      assert.equal(KASKADE.value(c.querySelector('.list-scroller'), 'gap', { env }), token('--space-3'), 'Gruppenabstand im Einkauf');
      assert.equal(KASKADE.value(c.querySelector('.list-group'), 'gap', { env }), token('--space-1'), 'Kopf zu Flaeche im Einkauf');
    }
    // Dieselbe Gruppe ausserhalb der Seite: die geteilte Regel bleibt, wie sie ist.
    const plain = elementOf('<div class="list-scroller"><div class="list-group"><div class="list-row"></div></div></div>', '.list-group');
    assert.notEqual(KASKADE.value(plain, 'gap', { env: PHONE }), token('--space-1'), 'die Verengung haengt an .shopping-page');
    assert.equal(KASKADE.value(plain, 'gap', { env: PHONE }), NUR_ZEILE.value(plain, 'gap', { env: PHONE }), 'shopping.css aendert die geteilte Gruppe nicht');
  });
});

test('Metazeile: Menge vor Preis in Lesereihenfolge, die Gruppe als letztes Glied, Trenner ohne Deckung (#1003)', async () => {
  await withShopping({
    items: [itemRow({ id: 5, name: 'Kaffee', quantity: '2', price_cents: 899, tags: ['bio'] })],
  }, (page) => {
    const c = page.container;
    for (const env of [PHONE, DESKTOP]) {
      const qty = c.querySelector('.shopping-item__quantity');
      const group = c.querySelector('.shopping-item__subtotal-group');
      assert.ok(qty && group, 'Reichweite: Menge und Preisgruppe stehen');
      assert.ok([null, '0'].includes(KASKADE.value(qty, 'order', { env })), 'die Menge rueckt nicht hinter den Preis');
      assert.equal(KASKADE.value(group, 'order', { env }), '1', 'die Gruppe bleibt letztes Glied, das Etikett steht davor');
      const dots = [...c.querySelectorAll('.shopping-item__dot')];
      assert.ok(dots.length, 'Reichweite: ein Trenner steht');
      for (const dot of dots) assert.equal(KASKADE.value(dot, 'opacity', { env }), null, 'Zuruecknahme ueber die Token-Rolle, nie ueber opacity');
    }
  });
});
