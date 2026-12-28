/**
 * Tests: die Vorratsseite als Verhalten (Vorrat PR 3, Phase 4).
 * Modul: public/pages/pantry/ (die echte render() ueber test/pantry-harness.js)
 *
 * WARUM: Hier standen Text-Leser auf den Vorratsquelltext (pageSource('pantry')
 * in test-pantry-ux.js und Nachbarn). Sie fragten, WIE eine Stelle geschrieben
 * ist; diese Faelle fragen die gezeichnete Seite, was sie zeigt und was ein
 * Tipp tut.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-pantry-page.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setPermissions } from '../public/permissions.ts';
import { withPantry, batchRow, productRow } from './pantry-harness.js';
import { settle, until } from './overview-harness/stage.js';
import { sheet, elementOf, hasState, token, at, PHONE, DESKTOP } from './css-cascade.js';

/** Zwei Chargen Milch an zwei Orten (3 l, Minimum 6) und Dosen Bohnen mit einer Charge. */
const ITEMS = [
  batchRow({ id: 1, quantity: 2, min_quantity: 6 }),
  batchRow({ id: 2, quantity: 1, min_quantity: 6, location_id: 2, expires_on: '2026-10-09' }),
  batchRow({ id: 3, name: 'Bohnen', quantity: 6, unit: 'can', category: 'Sonstiges', location_id: 2, product_id: 2, expires_on: '2027-06-01' }),
];
const PRODUCTS = [
  productRow({ id: 1, min_quantity: 6, batch_count: 2, total_quantity: 3 }),
  productRow({ id: 2, name: 'Bohnen', unit: 'can', category: 'Sonstiges', total_quantity: 6 }),
];
const FULL = { items: ITEMS, products: PRODUCTS };
/** Dazu Salz: EINE knappe Charge mit MHD, die Zeile traegt Status und Warenkorb. */
const WITH_SALT = {
  items: [...ITEMS, batchRow({ id: 4, name: 'Salz', product_id: 4, quantity: 1, min_quantity: 3, expires_on: '2026-10-09' })],
  products: [...PRODUCTS, productRow({ id: 4, name: 'Salz', min_quantity: 3, total_quantity: 1 })],
};
/** Schmal heisst: der Traeger der Zeilen misst hoechstens 26rem; 358 ist der eines 390er-Telefons. */
const NARROW = [340, 358, 416];
const WIDE = [417, 720];
/** @type {Record<string, 'write' | 'read' | 'none'>} */
const READ = { pantry: 'read', shopping: 'write', meals: 'write' };
/** @type {Record<string, 'write' | 'read' | 'none'>} */
const NO_SHOPPING = { pantry: 'write', shopping: 'read', meals: 'write' };

const MILK = '.pantry-product[data-product-key="p1"]';
/** Was die Produktzeile der Milch sagt. @param {any} page @param {string} part */
const milk = (page, part) => page.at(`${MILK} > .pantry-product__row .pantry-product__${part}`).textContent;

test('R24 E2: der Koerper traegt nur die Liste, der Anlegen-Knopf folgt ihm - keine Seitenspalte', async () => {
  await withPantry(FULL, (page) => {
    const body = page.at('.pantry-body');
    assert.deepEqual(body.children.map((/** @type {any} */ el) => el.id), ['pantry-list']);
    assert.equal(body.nextElementSibling?.id, 'fab-new-pantry-item');
  });
});

test('R20: die Vorratssuche ist ein Feld in der Zeile, ihr Schalter steht in der Kuechen-Leiste', async () => {
  await withPantry(FULL, (page) => {
    const field = page.at('.page-toolbar .pantry-search');
    for (const cls of ['page-toolbar__center', 'page-search--field']) assert.ok(field.classList.contains(cls), cls);
    assert.equal(page.container.querySelectorAll('.kitchen-tabs-bar__trailing .pantry-search-toggle').length, 1);
  });
});

test('Regel 7: die Lagerort-Verwaltung steht nur mit Schreibrecht im Kopf und oeffnet den Verwalter', async () => {
  const button = '.page-toolbar [data-action="manage-locations"]';
  await withPantry(FULL, async (page) => {
    await page.tap(button);
    assert.equal(page.opened.length, 1);
  });
  await withPantry({ ...FULL, modules: READ }, (page) => {
    assert.ok(!page.container.querySelector(button));
    assert.ok(page.container.querySelector('.pantry-search'), 'die Suche bleibt');
  });
});

test('Die Menge flektiert mit der Zahl, in der Zeile und auf dem Einkaufszettel', async () => {
  await withPantry(FULL, async (page) => {
    assert.match(page.at('.pantry-row[data-id="3"] .pantry-row__quantity').textContent, /^6 pantry\.units\.can\{"count":6\}$/);
    await page.tap('[data-filter="low"]');
    await page.tap('#bulk-pill-layer .list-bulkbar__action');
    const [, path, body] = page.bodies.at(-1) ?? [];
    assert.equal(path, '/shopping/7/import-pantry');
    assert.deepEqual(body.items, [{ pantry_product_id: 1, quantity: '3 pantry.units.l{"count":3}' }]);
  });
});

test('Die Sammel-Pille steht nur im Filter "Fast leer" und nur mit Schreibrecht im Einkauf', async () => {
  const pill = (/** @type {any} */ page) => page.doc.querySelector('#bulk-pill-layer').children.length;
  await withPantry(FULL, async (page) => {
    assert.equal(pill(page), 0, 'ohne Filter keine');
    await page.tap('[data-filter="low"]');
    assert.equal(pill(page), 1);
    await page.tap('[data-filter="all"]');
    assert.equal(pill(page), 0, 'sie geht mit dem Filter');
  });
  await withPantry({ ...FULL, modules: NO_SHOPPING }, async (page) => {
    page.doc.querySelector('#bulk-pill-layer')?.insertAdjacentHTML('beforeend', '<div>alt</div>');
    await page.tap('[data-filter="low"]');
    assert.equal(pill(page), 0, 'ohne Einkaufsrecht keine, auch eine stehende geht');
    assert.ok(page.container.querySelector(MILK), 'die Liste filtert trotzdem');
  });
});

test('#1448: im Rueckgaengig-Fenster zaehlt die Produktzeile die Charge nicht, Rueckgaengig holt sie, das Ende loescht sie', async () => {
  await withPantry(FULL, async (page) => {
    await page.tap(`${MILK} [data-action="toggle-product"]`);
    await page.swipe('.swipe-row[data-swipe-id="2"]', -120);
    assert.equal(page.undos.length, 1, 'der Wisch zum Zeilenende loescht');
    assert.deepEqual(page.collapsed.map((el) => [el.classList.contains('swipe-row'), el.dataset.swipeId]), [[true, '2']],
      'ausgeblendet wird die Buehne, nicht nur die Zeile darin');
    assert.match(milk(page, 'total'), /"quantity":"2 /);
    assert.match(milk(page, 'where'), /productBatches\{"count":1\}/);
    assert.deepEqual(page.asked.filter((a) => a.startsWith('DELETE')), [], 'der Server hoert noch nichts');

    const [{ commit, restore }] = page.undos;
    restore();
    assert.match(milk(page, 'total'), /"quantity":"3 /);
    assert.equal(page.collapsed[0].style.display, '');

    await page.swipe('.swipe-row[data-swipe-id="2"]', -120);
    await commit({ keepalive: false });
    assert.deepEqual(page.asked.filter((a) => a.startsWith('DELETE')), ['DELETE /pantry/2']);
    assert.ok(!page.container.querySelector('.pantry-row[data-id="2"]'));
    assert.match(page.at('.pantry-row[data-id="1"] .pantry-row__quantity').textContent, /^2 /, 'mit einer Charge ist die Milch wieder eine Zeile');
    assert.equal(page.door.pendingDeletes.size, 0, 'nichts bleibt vorgemerkt');
  });
});

test('#3853: redrawn in the undo window, a deleted batch stays out of the list, its counts and its places; undo brings it back', async () => {
  const items = [
    batchRow({ id: 1, product_id: 1, name: 'Rice' }), batchRow({ id: 2, product_id: 1, name: 'Rice' }),
    batchRow({ id: 3, product_id: null, name: 'Flour', location_id: 2, location_name: 'Freezer' }),
  ];
  await withPantry({ items, products: [productRow({ id: 1, name: 'Rice' })] }, async (page) => {
    const rows = () => page.container.querySelectorAll('.pantry-row').map((/** @type {any} */ row) => row.dataset.id).sort();
    assert.deepEqual(rows(), ['1', '2', '3'], 'Reichweite: three batches');
    const place = page.container.querySelectorAll('[data-filter]').map((/** @type {any} */ el) => el.dataset.filter).find((/** @type {string} */ id) => id === 'place:2');
    assert.equal(place, 'place:2', 'Reichweite: the freezer has a chip');
    await page.swipe('.swipe-row[data-swipe-id="3"]', -120);
    page.door.state.query = 'r';
    page.door.renderFilters();
    page.door.renderList();
    assert.deepEqual(rows(), ['1', '2']);
    assert.match(page.at('#pantry-live').textContent, /"count":1\}/, 'one product is found');
    assert.equal(page.container.querySelector('[data-filter="place:2"]'), null, 'nothing is left in the freezer');
    page.undos[0].restore();
    assert.deepEqual(rows(), ['1', '2', '3']);

    // One of two batches: the product row turns into the row of the batch that is left.
    await page.swipe('.swipe-row[data-swipe-id="2"]', -120);
    page.door.renderList();
    assert.deepEqual(rows(), ['1', '3']);
    page.undos[1].restore();
    assert.deepEqual(rows(), ['1', '2', '3']);
  });
});

test('#3853: the only batch of the pantry, deleted and redrawn, leaves the empty page and not "nothing found"', async () => {
  await withPantry({ items: [batchRow({ id: 3, product_id: null, name: 'Flour' })], products: [] }, async (page) => {
    await page.swipe('.swipe-row[data-swipe-id="3"]', -120);
    page.door.renderList();
    assert.equal(page.container.querySelectorAll('.pantry-row').length, 0);
    assert.ok(page.container.textContent.includes('pantry.emptyTitle'), page.container.textContent);
  });
});

test('Rueckgaengig waehrend des Ausklappens: die Zeile bleibt stehen, auch wenn das Ausklappen danach endet', async () => {
  let done = () => {};
  const collapse = /** @type {Promise<void>} */ (new Promise((resolve) => { done = resolve; }));
  await withPantry({ ...FULL, collapse }, async (page) => {
    const stage = page.at('.swipe-row[data-swipe-id="3"]');
    await page.swipe('.swipe-row[data-swipe-id="3"]', -120);
    assert.deepEqual(page.collapsed.map((el) => el === stage), [true], 'sie klappt noch aus');
    page.undos[0].restore();
    done();
    await settle();
    assert.equal(stage.style.display, '');
  });
  await withPantry(FULL, async (page) => {
    await page.swipe('.swipe-row[data-swipe-id="3"]', -120);
    assert.equal(page.at('.swipe-row[data-swipe-id="3"]').style.display, 'none', 'Gegenfall: ohne Rueckgaengig ist sie danach weg');
  });
});

test('Loeschen und Rueckgaengig sagen die Summe nicht an, ein Schritt schon', async () => {
  // Drei Chargen: auch nach dem Loeschen bleibt ein Produkt mit mehreren, dessen Summe ein Schritt ansagt.
  const third = batchRow({ id: 5, quantity: 4, min_quantity: 6 });
  await withPantry({ items: [...ITEMS, third], products: [productRow({ min_quantity: 6, batch_count: 3, total_quantity: 7 }), PRODUCTS[1]] }, async (page) => {
    const live = page.at('#pantry-live');
    await page.tap(`${MILK} [data-action="toggle-product"]`);
    live.textContent = 'vorher';
    await page.swipe('.swipe-row[data-swipe-id="2"]', -120);
    assert.match(milk(page, 'total'), /"quantity":"6 /, 'die Summe ist nachgezogen');
    assert.equal(live.textContent, 'vorher', 'Loeschen: den Satz sagt der Toast');
    page.undos[0].restore();
    assert.match(milk(page, 'total'), /"quantity":"7 /);
    assert.equal(live.textContent, 'vorher', 'Rueckgaengig');
    await page.tap('.pantry-row[data-id="1"] [data-action="increase"]');
    assert.match(live.textContent, /"quantity":"7,5 /, 'Gegenfall: der Schritt sagt die neue Summe an');
  });
});

test('Ein Tipp auf Plus laesst die Metazeile unter dem Ort-Chip stehen: ein Trenner vor der Summe, nicht zwei', async () => {
  await withPantry(FULL, async (page) => {
    await page.tap('[data-filter="place:1"]');
    const where = () => page.at('.pantry-row[data-id="1"] .pantry-row__where').textContent;
    const before = where();
    assert.match(before, /^ · pantry\.productTotal\{"quantity":"3 /);
    await page.tap('.pantry-row[data-id="1"] [data-action="increase"]');
    assert.match(where(), /^ · pantry\.productTotal\{"quantity":"3,5 /);
    assert.equal(where().split(' · ').length, before.split(' · ').length);
  });
});

test('R16: der Wisch gilt nach jedem Neuzeichnen, am Stepper nicht und bei Nur-lesen nie', async () => {
  const row = '.swipe-row[data-swipe-id="3"]';
  await withPantry(FULL, async (page) => {
    await page.swipe(row, 120);
    await page.swipe(row, -120, { from: '.pantry-row[data-id="3"] .pantry-stepper' });
    assert.equal(page.undos.length, 0, 'nicht zum Zeilenanfang, nicht vom Stepper aus');
    await page.tap('[data-filter="place:2"]');
    await page.swipe(row, -120);
    assert.equal(page.undos.length, 1, 'auch die neu gezeichnete Liste');
  });
  await withPantry({ ...FULL, modules: READ }, async (page) => {
    await page.swipe('.swipe-row--static', -120, { lift: false });
    assert.equal(page.at('.swipe-row--static .pantry-row').style.transform || '', '', 'die Karte folgt dem Finger nicht');
    assert.equal(page.undos.length, 0);
  });
  await withPantry(FULL, async (page) => {
    await page.swipe(row, -120, { lift: false });
    assert.match(page.at('.pantry-row[data-id="3"]').style.transform, /^translateX\(-/, 'Gegenfall: mit Schreibrecht folgt sie');
  });
});

test('R20: die Stepper-Zeichen haben Knopfmass, keine Inline-Marker', async () => {
  await withPantry(FULL, (page) => {
    const icons = [...page.container.querySelectorAll('.pantry-row[data-id="3"] .pantry-stepper [data-lucide]')];
    assert.deepEqual(icons.map((i) => [i.getAttribute('data-lucide'), i.classList.contains('icon-md'), i.classList.contains('icon-sm')]),
      [['minus', true, false], ['plus', true, false]]);
  });
});

test('Der Bearbeiten-Dialog: Menge und Einheit in einer Zeile, Loeschen als umrandeter Knopf mit Rueckweg', async () => {
  await withPantry(FULL, async (page) => {
    await page.tap('.pantry-row[data-id="3"] [data-action="edit"]');
    const { panel } = page.openDialog();
    const pair = panel.querySelector('#pantry-quantity')?.closest('.form-pair');
    assert.ok(pair, 'die Menge steht in der geteilten Zeile');
    assert.ok(pair.querySelector('#pantry-unit'), 'die Einheit daneben');
    const remove = panel.querySelector('#pantry-delete');
    assert.ok(remove, 'der Loeschen-Knopf steht im Dialog');
    assert.ok(panel.querySelector('#pantry-new-location') && panel.querySelector('#pantry-new-category'), '#3014: also while editing');
    assert.ok(remove.classList.contains('btn--danger-outline'));
    remove.click();
    assert.equal(page.undos.length, 1, 'es loescht mit Rueckgaengig');
    // Gegenprobe: zwei Spalten passen in das 364px-Sheet (Innenabstand 2x16, Luecke 12).
    const min = /minmax\((\d+(?:\.\d+)?)rem,\s*1fr\)/.exec(sheet('layout.css').value(/** @type {any} */ (pair), 'grid-template-columns', { env: PHONE }) ?? '');
    assert.ok(min, 'ein auto-fit-Raster mit rem-Untergrenze');
    assert.ok(2 * Number(min[1]) * 16 + 12 <= 332, `${min[1]}rem passt nicht zweispaltig`);
  });
  await withPantry(FULL, async (page) => {
    await page.tap('#fab-new-pantry-item');
    assert.ok(!page.openDialog().panel.querySelector('#pantry-delete'), 'beim Anlegen gibt es nichts zu loeschen');
  });
});

test('Schmale Zeile mit Status: MHD und Ort ruecken in eine eigene Zeile, nichts faellt weg', async () => {
  const state = hasState();
  const css = sheet('pantry.css');
  for (const modules of [undefined, READ]) {
    await withPantry({ ...WITH_SALT, ...(modules && { modules }) }, async (page) => {
      const dated = () => {
        const rows = [...page.container.querySelectorAll('.pantry-row')].filter((row) => row.querySelector('.pantry-row__expiry'));
        for (const width of [...NARROW, ...WIDE]) {
          for (const base of [PHONE, DESKTOP]) {
            for (const row of rows) {
              for (const el of [row.querySelector('.pantry-row__expiry'), row.querySelector('.pantry-row__where')]) {
                assert.notEqual(css.value(/** @type {any} */ (el), 'display', { env: { ...base, containers: { 'list-rows': width } }, state }), 'none', `Charge ${row.dataset.id}, ${width}px: das MHD bleibt`);
              }
            }
          }
        }
        return rows.map((row) => row.dataset.id).sort();
      };
      assert.deepEqual(dated(), ['3', '4'], 'Reichweite: mit und ohne Status');
      assert.equal(Boolean(page.at('.pantry-row[data-id="4"] .pantry-row__cart-slot').children.length), true, 'Reichweite: das Salz traegt den Warenkorb');
      await page.tap('[data-filter="place:2"]');
      assert.deepEqual(dated(), ['2', '3']);
      const get = (/** @type {string} */ sel, /** @type {string} */ prop, /** @type {any} */ env) => css.value(/** @type {any} */ (page.at(sel)), prop, { env, state });
      const withBadge = '.pantry-row[data-id="2"]';
      assert.ok(page.at(`${withBadge} .pantry-badge`), 'die Milch traegt einen Status');
      for (const width of NARROW) {
        const narrow = { ...PHONE, containers: { 'list-rows': width } };
        assert.equal(get(`${withBadge} .pantry-row__meta`, 'white-space', narrow), 'normal', `${width}px`);
        assert.equal(get(`${withBadge} .pantry-row__where`, 'display', narrow), 'block', `${width}px`);
        assert.equal(get(`${withBadge} .pantry-row__lead-sep`, 'display', narrow), 'none', `${width}px`);
        assert.notEqual(get('.pantry-row[data-id="3"] .pantry-row__lead-sep', 'display', narrow), 'none', `${width}px: ohne Status bleibt der Trenner`);
      }
      for (const width of WIDE) {
        const wide = { ...PHONE, containers: { 'list-rows': width } };
        assert.notEqual(get(`${withBadge} .pantry-row__meta`, 'white-space', wide), 'normal', `${width}px`);
        assert.notEqual(get(`${withBadge} .pantry-row__where`, 'display', wide), 'block', `${width}px: breit bleibt es eine Zeile`);
      }
    });
  }
});

test('Der Stepper ist ruhig wie die Zeilenaktion, am Finger mit dem Fingermass', async () => {
  await withPantry(FULL, (page) => {
    const btn = /** @type {any} */ (page.at('.pantry-row[data-id="3"] .pantry-stepper__btn'));
    const css = sheet('pantry.css');
    assert.equal(css.value(btn, 'background-color', { env: PHONE }), 'transparent');
    assert.equal(css.value(btn, 'border', { env: PHONE }), 'none');
    for (const side of ['width', 'height']) {
      assert.equal(css.value(btn, side, { env: PHONE }), token('--target-base'), `${side} am Finger`);
      assert.equal(css.value(btn, side, { env: at(DESKTOP, { pointer: 'coarse', hover: 'none' }) }), token('--target-base'), `${side} am Touch-Tablet`);
      assert.equal(css.value(btn, side, { env: DESKTOP }), token('--target-md'), `${side} am Zeiger`);
    }
  });
});

test('Die Aktionszone eines Produkts ohne Warenkorb nimmt keinen Platz, mit Mehr-Knopf bleibt sie', async () => {
  const empty = productRow({ id: 3, name: 'Mehl', batch_count: 0, total_quantity: 0 });
  const stocked = [batchRow({ id: 1 }), batchRow({ id: 2, location_id: 2 })];
  const setup = { items: stocked, products: [productRow({ batch_count: 2, total_quantity: 4 }), empty] };
  /** @param {any} page @param {string} key */
  const display = (page, key) => sheet('pantry.css').value(
    /** @type {any} */ (page.at(`[data-product-key="${key}"] .pantry-product__actions`)), 'display', { env: DESKTOP, state: hasState() });
  await withPantry(setup, (page) => {
    // #1448, step 5: genug Milch hat keinen Warenkorb, aber ihr Menue
    // (bearbeiten, zusammenfuehren, loeschen) haelt die Zone.
    assert.equal(page.container.querySelector('[data-product-key="p1"] .pantry-row__cart'), null);
    assert.ok(page.at('[data-product-key="p1"] .pantry-product__actions .row-action--more'));
    assert.notEqual(display(page, 'p1'), 'none');
    assert.ok(page.at('[data-product-key="p3"] .pantry-product__actions .row-action--more'));
    assert.notEqual(display(page, 'p3'), 'none');
  });
  await withPantry({ ...setup, modules: { pantry: 'read', shopping: 'write', meals: 'write' } }, (page) => {
    assert.equal(page.container.querySelector('[data-product-key="p1"] .row-action--more'), null, 'lesend: kein Menue');
    const zone = page.container.querySelector('[data-product-key="p1"] .pantry-product__actions');
    if (zone) assert.equal(display(page, 'p1'), 'none', 'lesend und genug Milch: die Zone ist leer');
  });
  await withPantry(FULL, (page) => {
    const zone = /** @type {any} */ (page.at(`${MILK} .pantry-product__actions`));
    assert.ok(zone.querySelector('.pantry-row__cart'), 'Gegenfall: die Milch ist knapp');
    assert.notEqual(sheet('pantry.css').value(zone, 'display', { env: DESKTOP, state: hasState() }), 'none');
  });
});

test('#1448: die schmale Produktzeile bricht mit Status um, ihre Summe nicht in sich', async () => {
  await withPantry(FULL, (page) => {
    const state = hasState();
    const space = (/** @type {string} */ sel, /** @type {number} */ width) => sheet('pantry.css').value(
      /** @type {any} */ (page.at(`${MILK} > .pantry-product__row ${sel}`)), 'white-space', { env: { ...PHONE, containers: { 'list-rows': width } }, state });
    assert.ok(page.at(`${MILK} > .pantry-product__row .pantry-badge`), 'die Milch traegt einen Status');
    for (const width of NARROW) {
      assert.equal(space('.pantry-row__meta', width), 'normal', `${width}px`);
      assert.equal(space('.pantry-product__total', width), 'nowrap', `${width}px`);
    }
    for (const width of WIDE) assert.notEqual(space('.pantry-row__meta', width), 'normal', `${width}px: breit bleibt es eine Zeile`);
  });
});

// pantry.css liegt in `@layer pages` und schlaegt `.row-action:hover` (layout.css, `components`)
// unabhaengig von der Spezifitaet: der Akzent des Warenkorbs braucht seinen Hover selbst.
test('Der Warenkorb nimmt unter dem Zeiger die Farbe jeder Zeilenaktion an', async () => {
  await withPantry(FULL, (page) => {
    const cart = /** @type {any} */ (page.at(`${MILK} .pantry-row__cart`));
    const color = (/** @type {string} */ file, /** @type {string[]} */ ...on) => sheet(file).value(cart, 'color', { env: DESKTOP, state: new Map([[cart, new Set(on)]]) });
    assert.ok(color('layout.css', 'hover'), 'layout.css faerbt die Zeilenaktion unter dem Zeiger');
    assert.equal(color('pantry.css', 'hover'), color('layout.css', 'hover'));
    assert.notEqual(color('pantry.css'), color('pantry.css', 'hover'), 'in Ruhe traegt er den Akzent');
  });
});

// Die Bedienzone ist so breit wie ihre KNOEPFE, nie wie ihr Inhalt: mit einem
// Mengenfeld darin blieben dem Namen bei 320px 31px (Critique-Nachlauf 2026-07-30).
test('Die Bedienzone der Vorratszeile traegt keinen Text: die Menge steht vorn in der Metazeile', async () => {
  await withPantry(FULL, async (page) => {
    await page.tap('[data-filter="place:2"]');
    const stepper = /** @type {any} */ (page.at('.pantry-row[data-id="3"] .pantry-stepper'));
    assert.deepEqual(stepper.children.map((/** @type {any} */ el) => el.dataset.action), ['decrease', 'increase']);
    assert.equal(stepper.textContent.trim(), '');
    const meta = page.at('.pantry-row[data-id="2"] .pantry-row__meta');
    assert.deepEqual(meta.children.map((/** @type {any} */ el) => el.className), ['pantry-row__quantity', 'pantry-row__badges', 'pantry-row__where'], 'der Status folgt der Menge');
    const css = sheet('pantry.css');
    for (const base of [PHONE, DESKTOP]) {
      for (const width of [...NARROW, ...WIDE]) {
        assert.ok(!['wrap', 'wrap-reverse'].includes(css.value(stepper, 'flex-wrap', { env: { ...base, containers: { 'list-rows': width } } }) ?? 'nowrap'),
          `Fenster ${base.viewport}, Traeger ${width}: der Umbruch war der Hoehentreiber der Zeile`);
      }
    }
    // Der Container, an dem die schmale Zeile misst; `.list-rows` (Einkauf, Aufgaben) traegt denselben.
    for (const rows of [/** @type {any} */ (page.at('.pantry-rows')), elementOf('<ul class="list-rows"></ul>', 'ul')]) {
      assert.equal(sheet('list-row.css').value(rows, 'container-type', { env: PHONE }), 'inline-size', rows.className);
      assert.equal(sheet('list-row.css').value(rows, 'container-name', { env: PHONE }), 'list-rows', rows.className);
    }
  });
});

test('Der Platz des Warenkorbs traegt die Breite einer Zeilenaktion, ohne Warenkorb keine', async () => {
  const low = batchRow({ id: 4, name: 'Salz', product_id: 4, quantity: 1, min_quantity: 3 });
  await withPantry({ items: [ITEMS[2], low], products: [PRODUCTS[1], productRow({ id: 4, name: 'Salz', min_quantity: 3, total_quantity: 1 })] }, (page) => {
    const slot = (/** @type {number} */ id, /** @type {string} */ prop) => {
      const el = /** @type {any} */ (page.at(`.pantry-row[data-id="${id}"] .pantry-row__cart-slot`));
      return sheet('pantry.css').value(el, prop, { env: PHONE, state: new Map(el.children.length ? [] : [[el, new Set(['empty'])]]) });
    };
    assert.ok(page.at('.pantry-row[data-id="4"] .pantry-row__cart'), 'das Salz ist knapp');
    assert.equal(slot(4, 'width'), token('--target-lg'));
    assert.equal(slot(4, 'flex-shrink'), '0');
    assert.notEqual(slot(4, 'display'), 'none');
    assert.equal(slot(3, 'display'), 'none', 'ein leerer Platz kostete 52px Textspalte');
  });
});

test('Die Filterchips sind die geteilten kleinen Chips, ihre Glyphe hat keine eigene Groesse', async () => {
  await withPantry(FULL, (page) => {
    const chips = [...page.container.querySelectorAll('[data-filter]')];
    assert.ok(chips.length >= 4, 'Reichweite: feste Chips und Orte');
    for (const chip of chips) assert.ok(chip.classList.contains('filter-chip') && chip.classList.contains('filter-chip--sm'), chip.dataset.filter);
    const icons = chips.flatMap((chip) => [...chip.querySelectorAll('[data-lucide]')]);
    assert.ok(icons.length > 0, 'Reichweite: mindestens ein Chip traegt ein Zeichen');
    for (const icon of icons) assert.ok(!icon.classList.contains('icon-sm'), icon.getAttribute('data-lucide') ?? '');
    assert.deepEqual(chips.filter((c) => c.classList.contains('filter-chip--active')).map((c) => c.dataset.filter), ['all']);
  });
});

/**
 * #3014: the add form with everything typed, the prompt answering with
 * `answers` in turn (null = cancelled) and POST answered by `post`.
 * @param {{ answers: (string | null)[], post?: (path: string, body: any) => any, options?: any }} setup
 * @param {(ctx: any) => Promise<void>} fn
 */
async function withNewChoice({ answers, post, options = {} }, fn) {
  const g = /** @type {any} */ (globalThis);
  await withPantry({ ...FULL, ...options }, async (page) => {
    /** @type {string[][]} */
    const asked = [];
    g.__promptModal = async (/** @type {string} */ label, /** @type {string} */ draft) => {
      asked.push([label, draft]);
      return answers.shift() ?? null;
    };
    if (post) g.__apiStub.post = async (/** @type {string} */ path, /** @type {any} */ body) => { page.bodies.push(['POST', path, body]); return post(path, body); };
    try {
      await page.tap('#fab-new-pantry-item');
      const { panel } = page.openDialog();
      const field = (/** @type {string} */ id) => /** @type {any} */ (panel.querySelector(`#pantry-${id}`));
      Object.assign(field('name'), { value: 'Sparkling water' });
      field('quantity').value = '6';
      field('unit').value = 'l';
      field('expires').value = '2027-03-01';
      field('notes').value = 'for the party';
      const typed = () => ['name', 'quantity', 'unit', 'expires', 'notes'].map((id) => field(id).value);
      const before = typed();
      await fn({
        page, panel, field, asked,
        async create(/** @type {'location' | 'category'} */ kind) {
          field(`new-${kind}`).click();
          await settle(30);
          assert.deepEqual(typed(), before, 'the typed values stay');
        },
        focused: () => page.doc.focusLog.at(-1)?.el,
      });
    } finally {
      delete g.__promptModal;
    }
  });
}

const created = (/** @type {number} */ id) => (/** @type {string} */ _path, /** @type {any} */ body) => ({ data: { id, name: body.name, icon: 'tag', sort_order: 9 } });
const conflict = () => { throw Object.assign(new Error('exists'), { status: 409 }); };

test('#3014: a new storage location is created, selected and focused, the typed values stay', async () => {
  await withNewChoice({ answers: ['  Drinks cabinet '], post: created(9) }, async ({ page, field, create, focused }) => {
    await create('location');
    assert.deepEqual(page.bodies, [['POST', '/pantry/locations', { name: 'Drinks cabinet' }]]);
    assert.equal(field('location').value, '9');
    assert.equal(focused(), field('location'));
    assert.ok(page.state.locations.some((/** @type {any} */ l) => l.name === 'Drinks cabinet'));
  });
});

test('#3014: a new category goes to the shared list and the prompt says Shopping', async () => {
  await withNewChoice({ answers: ['Party supplies'], post: created(9) }, async ({ page, field, create, focused, asked }) => {
    await create('category');
    assert.deepEqual(page.bodies, [['POST', '/shopping/categories', { name: 'Party supplies' }]]);
    assert.equal(field('category').value, 'Party supplies');
    assert.equal(focused(), field('category'));
    assert.equal(asked[0][0], 'pantry.newCategoryPrompt');
  });
});

test('#3014: cancelling creates nothing and returns focus to the select', async () => {
  await withNewChoice({ answers: [null] }, async ({ page, field, create, focused }) => {
    await create('location');
    assert.deepEqual(page.bodies, []);
    assert.equal(field('location').value, '');
    assert.equal(focused(), field('location'));
  });
});

test('#3014: a failed request says so, asks again with the typed name and keeps the form', async () => {
  const fail = () => { throw Object.assign(new Error('boom'), { status: 500 }); };
  await withNewChoice({ answers: ['Drinks cabinet', null], post: fail }, async ({ page, field, create, asked }) => {
    await create('location');
    assert.equal(page.toasts.length, 1);
    assert.deepEqual(asked.map((/** @type {string[]} */ a) => a[1]), ['', 'Drinks cabinet']);
    assert.equal(field('location').value, '');
    assert.deepEqual(['save', 'new-location', 'new-category'].map((id) => field(id).disabled), [false, false, false]);
  });
});

test('#3014: an existing name, any case and padded, is selected without a second one', async () => {
  await withNewChoice({ answers: ['  keller ', ' milchPRODUKTE'] }, async ({ page, field, create }) => {
    await create('location');
    await create('category');
    assert.deepEqual(page.bodies, []);
    assert.equal(field('location').value, '2');
    assert.equal(field('category').value, 'Milchprodukte');
  });
});

test('#3014: a name another member just created (409) is read again and selected', async () => {
  await withNewChoice({ answers: ['Attic'], post: conflict }, async ({ page, field, create }) => {
    const g = /** @type {any} */ (globalThis);
    const read = g.__apiStub.get;
    g.__apiStub.get = async (/** @type {string} */ path) => {
      const res = await read(path);
      if (path === '/pantry') res.locations.push({ id: 12, name: 'attic', icon: 'tag', sort_order: 9 });
      return res;
    };
    await create('location');
    assert.equal(field('location').value, '12');
    assert.equal(page.toasts.length, 0);
  });
});

test('#3014: without write access to Shopping there is no action for a new category', async () => {
  await withNewChoice({ answers: [], options: { modules: NO_SHOPPING } }, async ({ panel }) => {
    assert.ok(panel.querySelector('#pantry-new-location'));
    assert.equal(panel.querySelector('#pantry-new-category'), null);
  });
});

/** @param {Record<string, 'write' | 'read' | 'none'>} modules */
const rights = (modules) => setPermissions({ admin: false, modules, widgets: {}, capabilities: {} });

test('#3923: write access taken away while the form is open asks no name', async () => {
  await withNewChoice({ answers: ['Attic'] }, async ({ page, create, asked }) => {
    rights(READ);
    await create('location');
    await create('category');
    assert.deepEqual(asked, []);
    assert.deepEqual(page.bodies, []);
  });
});

test('#3923: write access taken away while the name is asked creates nothing', async () => {
  /** @type {['location' | 'category', Record<string, 'write' | 'read' | 'none'>][]} */
  const cases = [['location', READ], ['category', READ], ['category', NO_SHOPPING]];
  for (const [kind, modules] of cases) {
    await withNewChoice({ answers: [] }, async ({ page, field, create }) => {
      const before = field(kind).value;
      /** @type {any} */ (globalThis).__promptModal = async () => { rights(modules); return 'Attic'; };
      await create(kind);
      assert.deepEqual(page.bodies, [], `${kind} ${JSON.stringify(modules)}`);
      assert.equal(field(kind).value, before);
    });
  }
});

const places = (/** @type {any} */ page, /** @type {string[]} */ ...names) => {
  names.forEach((name, i) => page.state.locations.push({ id: 20 + i, name, icon: 'tag', sort_order: 9 }));
};

test('#3923: names compare like the server, which folds only A-Z', async () => {
  await withNewChoice({ answers: ['\u00e4pfel', '\u00c4PFEL'], post: created(9) }, async ({ page, field, create }) => {
    places(page, '\u00c4pfel');
    await create('location');
    assert.deepEqual(page.bodies, [['POST', '/pantry/locations', { name: '\u00e4pfel' }]], 'two names for the server');
    await create('location');
    assert.equal(page.bodies.length, 1);
    assert.equal(field('location').value, '20');
  });
});

/** The locale a child run of this file has to be in; unset in the suite itself. */
const LOCALE = process.env.PANTRY_TEST_LOCALE;

test('#3923 device locale: ASCII I matches, also after a 409; a translated label keeps the locale', { skip: !LOCALE }, async () => {
  const device = Intl.Collator().resolvedOptions().locale;
  assert.equal(device, LOCALE?.slice(0, 5).replace('_', '-'), 'the process runs under the locale');
  // Node's V8 lower-cases a call without a locale as English whatever the process
  // locale is; the specification (and Firefox and Safari) takes the device's.
  const lower = String.prototype.toLocaleLowerCase;
  String.prototype.toLocaleLowerCase = function (locales) { return lower.call(this, locales ?? device); };
  assert.equal('I'.toLocaleLowerCase(), '\u0131');
  await withNewChoice({ answers: ['INCI', 'KILIM', 'i\u00e7ecekler'], post: conflict }, async ({ page, field, create }) => {
    places(page, 'inci');
    await create('location');
    assert.equal(field('location').value, '20');
    assert.deepEqual(page.bodies, []);

    const g = /** @type {any} */ (globalThis);
    const read = g.__apiStub.get;
    g.__apiStub.get = async (/** @type {string} */ path) => {
      const res = await read(path);
      if (path === '/pantry') res.locations.push({ id: 30, name: 'kilim', icon: 'tag', sort_order: 9 });
      return res;
    };
    await create('location');
    assert.equal(field('location').value, '30');

    // The label a Turkish app language shows for this default category.
    g.__categoryLabel = (/** @type {string} */ name) => (name === 'Getr\u00e4nke' ? '\u0130\u00e7ecekler' : name);
    try {
      page.state.categories.push({ id: 40, name: 'Getr\u00e4nke', icon: 'tag', sort_order: 9 });
      await create('category');
    } finally {
      delete g.__categoryLabel;
    }
    assert.equal(field('category').value, 'Getr\u00e4nke');
    assert.equal(page.toasts.length, 0);
  });
});

for (const locale of ['tr_TR.UTF-8', 'az_AZ.UTF-8']) {
  test(`#3923: names on a ${locale} device`, { skip: Boolean(LOCALE) }, () => {
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, LANG: locale, LC_ALL: locale, PANTRY_TEST_LOCALE: locale };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['--loader', './test/test-browser-loader.mjs', '--test', '--test-reporter=tap',
      '--test-name-pattern=#3923 device locale', 'test/test-pantry-page.js'], { env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^# pass 1$/m, run.stdout);
  });
}

test('#3339/9: der erste Abruf einer Seite klaert, was die vorige offen liess', async () => {
  await withPantry(FULL, async (page) => {
    const { pantryMod, unknownStock } = await import('../public/pages/pantry/state.ts');
    const { render } = await import('../public/pages/pantry/index.ts');
    unknownStock.set(3, pantryMod._pantryLoadSeq);
    await render(/** @type {any} */ (page.container), { user: { id: 1 } });
    assert.equal(unknownStock.has(3), false, 'der naechste Schritt braucht keinen eigenen Abruf');
  });
});

test('#3339/9: liest ein Schritt zuerst den Bestand, zeichnet die Liste neu und der Fokus bleibt auf dem Knopf', async () => {
  await withPantry(FULL, async (page) => {
    const { pantryMod, unknownStock } = await import('../public/pages/pantry/state.ts');
    const plus = () => page.at('.pantry-row[data-id="3"] [data-action="increase"]');
    const before = plus();
    unknownStock.set(3, pantryMod._pantryLoadSeq);
    page.door.setQuantityDebounceMsForTest(1);
    try {
      before.focus();
      await page.tap('.pantry-row[data-id="3"] [data-action="increase"]');
      await until(() => plus() !== before && !page.door.intents.has(3), 'die neu gezeichnete Liste und das Ende des Schritts');
      assert.equal(page.doc.activeElement, plus());
    } finally {
      page.door.setQuantityDebounceMsForTest(null);
    }
  });
});

/** Rows of the list from top to bottom, by batch. @param {any} page */
const rowIds = (page) => page.container.querySelectorAll('.pantry-row').map((/** @type {any} */ row) => row.dataset.id);

for (const { was, quantity } of [
  { was: 'ruecken (1 von 2)', quantity: 1 },
  { was: 'herausfallen (2 von 2)', quantity: 2 },
]) {
  test(`#3845: "Fast leer": die benutzte Zeile behaelt nach dem Lesen mitten im Schritt ihren Platz, sie wuerde sonst ${was}`, async () => {
    const items = [
      batchRow({ id: 1, product_id: 1, name: 'A', quantity, min_quantity: 2 }),
      batchRow({ id: 2, product_id: 2, name: 'B', quantity: 1, min_quantity: 2 }),
      batchRow({ id: 3, product_id: 3, name: 'C', quantity: 2, min_quantity: 2 }),
    ];
    const products = items.map((/** @type {any} */ item) => productRow({ id: item.product_id, name: item.name, min_quantity: 2, total_quantity: item.quantity }));
    await withPantry({ items, products, search: '?filter=low' }, async (page) => {
      const { pantryMod, unknownStock } = await import('../public/pages/pantry/state.ts');
      const plus = () => page.at('.pantry-row[data-id="1"] [data-action="increase"]');
      const before = rowIds(page);
      assert.equal(before.length, 3);
      const drawn = plus();
      unknownStock.set(1, pantryMod._pantryLoadSeq);
      page.door.setQuantityDebounceMsForTest(1);
      try {
        drawn.focus();
        await page.tap('.pantry-row[data-id="1"] [data-action="increase"]');
        await until(() => plus() !== drawn && !page.door.intents.has(1), 'die neu gezeichnete Liste und das Ende des Schritts');
        assert.deepEqual(rowIds(page), before, 'keine Zeile rutscht unter den Finger');
        assert.equal(page.doc.activeElement, plus());
        page.door.renderList();
        assert.notDeepEqual(rowIds(page), before, 'der naechste volle Aufbau ordnet neu');
      } finally {
        page.door.setQuantityDebounceMsForTest(null);
      }
    });
  });
}

test('#3842: aehnliche Namen: die Liste sagt es sichtbar und in der Ansage, ein genauer Treffer nicht', async () => {
  await withPantry(FULL, async (page) => {
    const search = (/** @type {string} */ query) => { page.door.state.query = query; page.door.renderList(); };
    const note = () => page.container.querySelector('#pantry-list .pantry-similar');
    const live = page.at('#pantry-live');
    search('mlch');
    assert.ok(page.container.querySelector(MILK), 'die Milch steht da');
    assert.equal(note()?.textContent, 'pantry.similarOnly');
    assert.equal(live.textContent, 'pantry.similarOnly pantry.resultCount{"count":1}');
    search('milch');
    assert.ok(page.container.querySelector(MILK));
    assert.equal(note(), null);
    assert.equal(live.textContent, 'pantry.resultCount{"count":1}');
    search('xyzq');
    assert.equal(note(), null, 'ohne Treffer sagt es der Leerzustand');
    search('');
    assert.equal(note(), null);
  });
});

test('#3842: Rueckgaengig zeigt die Charge wieder, auch wenn die Liste im Fenster neu gezeichnet wurde', async () => {
  const items = [batchRow({ id: 1, product_id: 1, name: 'Reis', notes: 'fuer Risotto' }), batchRow({ id: 2, product_id: 2, name: 'Mehl' })];
  const products = items.map((/** @type {any} */ item) => productRow({ id: item.product_id, name: item.name }));
  await withPantry({ items, products }, async (page) => {
    page.door.state.query = 'risotto';
    page.door.renderList();
    assert.deepEqual(rowIds(page), ['1'], 'ueber die Notiz gefunden');
    await page.swipe('.swipe-row[data-swipe-id="1"]', -120);
    page.door.renderList();
    assert.deepEqual(rowIds(page), [], 'im Fenster zaehlt sie nicht als Treffer');
    page.undos[0].restore();
    assert.deepEqual(rowIds(page), ['1'], 'ohne neuen Tastendruck');
  });
});

// --------------------------------------------------------
// Purchase date (#2883). The harness clock stands on 2026-10-08.
// --------------------------------------------------------
const bought = (/** @type {number} */ id, /** @type {string | null} */ purchased_on, /** @type {Record<string, unknown>} */ over = {}) =>
  batchRow({ id, name: `Item ${id}`, product_id: id, category: 'Sonstiges', purchased_on, ...over });
const AGES = {
  items: [bought(1, '2026-10-08'), bought(2, '2026-10-07'), bought(3, '2026-10-03'), bought(4, null), bought(5, '2026-10-10')],
  products: [1, 2, 3, 4, 5].map((id) => productRow({ id, name: `Item ${id}`, category: 'Sonstiges' })),
};

test('#2883: a row says when its batch was bought, an undated row says nothing', async () => {
  await withPantry(AGES, (page) => {
    const said = (/** @type {number} */ id) => page.container.querySelector(`.pantry-row[data-id="${id}"] .pantry-row__bought`)?.textContent.trim() ?? null;
    assert.equal(said(1), 'pantry.boughtToday');
    assert.equal(said(2), 'pantry.boughtYesterday');
    assert.equal(said(3), 'pantry.boughtDays{"count":5}');
    assert.equal(said(4), null);
    // A day ahead of the household (it moved west since) reads as today.
    assert.equal(said(5), 'pantry.boughtToday');
  });
});

test('#2883: an empty batch keeps its date in the data but does not show it', () => {
  const css = sheet('pantry.css');
  const row = elementOf('<div class="pantry-row pantry-row--out"><span class="pantry-row__bought">x</span></div>', '.pantry-row__bought');
  assert.equal(css.value(row, 'display', { env: PHONE }), 'none');
});

test('#2883: the form sends the purchase date and refuses a future one', async () => {
  await withPantry(AGES, async (page) => {
    await page.tap('.pantry-row[data-id="3"] [data-action="edit"]');
    const { panel } = page.openDialog();
    const field = /** @type {any} */ (panel.querySelector('#pantry-purchased'));
    assert.equal(field.getAttribute('value'), '2026-10-03');
    assert.equal(field.getAttribute('max'), '2026-10-08');
    field.value = '2026-10-09';
    const save = /** @type {any} */ (panel.querySelector('#pantry-save'));
    save.click();
    await settle(20);
    assert.equal(page.bodies.length, 0, 'a future date is not sent');
    // The real picker holds no value for typed text it refuses (past `max`, or
    // unreadable): that must not be saved as "no date".
    const text = page.doc.createElement('input');
    text.className = 'ydp__input';
    field.append(text);
    for (const typed of ['2026-10-09', 'gestern']) {
      field.value = '';
      text.value = typed;
      save.click();
      await settle(20);
      assert.equal(page.bodies.length, 0, `"${typed}" is not sent`);
    }
    text.value = '';
    field.value = '2026-10-02';
    save.click();
    await settle(20);
    assert.equal(page.bodies.at(-1)?.[2].purchased_on, '2026-10-02');
  });
});

test('#2883: an edit that leaves the date alone does not send it, an emptied field sends null', async () => {
  for (const { typed, sent } of [{ typed: '2026-10-03', sent: undefined }, { typed: '', sent: null }]) {
    await withPantry(AGES, async (page) => {
      await page.tap('.pantry-row[data-id="3"] [data-action="edit"]');
      const { panel } = page.openDialog();
      /** @type {any} */ (panel.querySelector('#pantry-purchased')).value = typed;
      /** @type {any} */ (panel.querySelector('#pantry-save')).click();
      await settle(20);
      assert.equal(page.bodies.at(-1)?.[2].purchased_on, sent);
    });
  }
});

test('#2883: a read-only member sees the purchase date and cannot edit it', async () => {
  await withPantry({ ...AGES, modules: READ }, async (page) => {
    await page.tap('.pantry-row[data-id="3"] [data-action="details"]');
    const config = page.opened.at(-1);
    const body = page.doc.createElement('div');
    config.mount(body);
    assert.match(body.textContent, /pantry\.purchasedLabel/);
    assert.match(body.textContent, /03\.10\.2026|10\/03\/2026|2026-10-03|3\.10\./);
    assert.ok(!body.querySelector('#pantry-purchased'));
  });
});
