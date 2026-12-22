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
import { withShopping, itemRow, listRow } from './shopping-harness.js';
import { settle } from './overview-harness/stage.js';
import { stylesheet, token, elementOf, hasState, px, at, PHONE, DESKTOP } from './css-cascade.js';
import { readFileSync } from './read-source.js';

/**
 * Wartet runde um runde, bis `ok()` gilt - unter Last braucht ein Neuaufbau mehr als eine feste Rundenzahl.
 * Die Frist misst `performance.now()`: `withShopping()` friert `Date` ein, eine Frist ueber `Date.now()` liefe nie ab.
 */
async function until(/** @type {() => unknown} */ ok, /** @type {string} */ what, limit = 2000) {
  const end = performance.now() + limit;
  while (!ok()) {
    if (performance.now() > end) throw new Error(`zeitueberschreitung: ${what}`);
    await settle(5);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

const BROT = itemRow({ id: 5, name: 'Brot', category: 'Backwaren', quantity: '2' });
const MILCH = itemRow({ id: 6, name: 'Milch', category: 'Milchprodukte' });
const SALZ = itemRow({ id: 7, name: 'Salz', is_checked: 1 });

/** Ein Blatt unter public/styles/ als Text (fuer eine Kaskade in Ladereihenfolge). @param {string} name */
const blatt = (name) => readFileSync(new URL(`../public/styles/${name}`, import.meta.url), 'utf8');
// Die geteilte Zeile steht in list-row.css, die Einkaufs-Abweichungen in shopping.css:
// gemessen wird die Kaskade in Ladereihenfolge (list-row.css vor dem Seitenblatt).
const KASKADE = stylesheet('../public/styles/shopping.css', `${blatt('list-row.css')}\n${blatt('shopping.css')}`);
/**
 * Wert aus der Kaskade fuer ein Element der Seite; eine fehlende Fundstelle soll als
 * Zusicherung scheitern, nicht als Typfehler.
 * @param {any} el
 * @param {string} prop
 * @param {Parameters<typeof KASKADE.value>[2]} [opts]
 */
const css = (el, prop, opts) => KASKADE.value(el, prop, opts);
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

test('Listenmenue: "Offene Artikel senden" steht nur mit eingerichteter Adresse, schickt POST send-webhook und meldet die Anzahl (#2502)', async () => {
  await withShopping({
    items: [BROT, MILCH],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: false } } },
  }, async (page) => {
    page.menu('list-actions-menu');
    assert.equal(page.container.querySelector('[data-action="send-webhook"]'), null,
      'ohne eingerichtete Adresse bietet das Menue den Eintrag gar nicht an');
  });

  await withShopping({
    items: [BROT, MILCH],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: true } } },
    write: (method, path) => (path === '/shopping/1/send-webhook' ? { data: { items: 2 } } : { data: {} }),
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="send-webhook"]');
    assert.deepEqual(sent(page.bodies, 'POST', '/shopping/1/send-webhook'), [{}], 'genau eine Anfrage, ohne Koerper');
    assert.deepEqual(page.toasts.at(-1), ['shopping.sendWebhookSent{"count":2}', 'default']);
  });
});

test('Listenmenue: "Offene Artikel senden" uebersetzt den Ablehnungsgrund, nicht einen generischen Fehler; ein zweiter Tipp waehrend des Versands bleibt stumm (#2502)', async () => {
  const fehler = (/** @type {string | undefined} */ reason) => Object.assign(new Error('Server sentence.'), { data: { error: 'x', code: 422, reason } });

  await withShopping({
    items: [BROT],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: true } } },
    write: (method, path) => { if (path === '/shopping/1/send-webhook') throw fehler('shopping_webhook_unconfigured'); return { data: {} }; },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="send-webhook"]');
    assert.deepEqual(page.toasts.at(-1), ['shopping.sendWebhookUnconfigured', 'warning']);
  });

  await withShopping({
    items: [BROT],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: true } } },
    write: (method, path) => { if (path === '/shopping/1/send-webhook') throw fehler('shopping_webhook_private_network'); return { data: {} }; },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="send-webhook"]');
    assert.deepEqual(page.toasts.at(-1), ['shopping.sendWebhookPrivateNetwork', 'warning']);
  });

  // Ein unbekannter oder fehlender Grund (z.B. ein 502 "nicht erreichbar") faellt auf den allgemeinen Satz zurueck.
  await withShopping({
    items: [BROT],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: true } } },
    write: (method, path) => { if (path === '/shopping/1/send-webhook') throw fehler(undefined); return { data: {} }; },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="send-webhook"]');
    assert.deepEqual(page.toasts.at(-1), ['shopping.sendWebhookError', 'warning']);
  });

  // Waehrend eine Anfrage noch unterwegs ist, bleibt ein zweiter Tipp stumm (sendingWebhookListIds, events.ts).
  /** @type {(value: unknown) => void} */
  let resolvePending = () => {};
  const pending = new Promise((r) => { resolvePending = r; });
  await withShopping({
    items: [BROT],
    answers: { '/preferences': { data: { currency: 'EUR', shopping_webhook_configured: true } } },
    write: (method, path) => (path === '/shopping/1/send-webhook' ? pending : { data: {} }),
  }, async (page) => {
    page.menu('list-actions-menu');
    const el = /** @type {any} */ (page.container.querySelector('[data-action="send-webhook"]'));
    assert.ok(el, 'der Menueeintrag steht');
    el.click();
    el.click();
    resolvePending({ data: { items: 1 } });
    await page.quiet();
    assert.equal(sent(page.bodies, 'POST', '/shopping/1/send-webhook').length, 1, 'der zweite Tipp waehrend des Versands loest keine zweite Anfrage aus');
  });
});

test('Kategorien verwalten: der geteilte Verwalter auf /shopping/categories, lokalisierte Namen, Auffrischen im Ereignis (auch nach dem Schliessen)', async () => {
  // Die Uebersetzung selbst gehoert `categoryLabel`; hier zaehlt, dass der Verwalter sie fragt.
  const label = (/** @type {unknown} */ name) => `label:${String(name)}`;
  await withShopping({ items: [BROT], globals: { __categoryLabel: label } }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="manage-categories"]');
    /** @type {Record<string, any>[]} */
    const configs = [];
    const { panel, config } = await page.openDialog(managerProbe(configs));
    assert.equal(configs.length, 1);
    assert.equal(configs[0].basePath, '/shopping/categories');
    assert.equal(configs[0].errorFallbackKey, 'common.errorGeneric', 'nie der Satz des Servers (#1909)');
    assert.equal(configs[0].labelResolver({ name: 'Obst & Gemüse' }), 'label:Obst & Gemüse', 'Vorgabe-Kategorien laufen durch categoryLabel');
    // Schliessen meldet nichts ab: das Ereignis des Loeschens kommt erst danach.
    config.onClose?.();
    const asked = page.asked.length;
    /** @type {any} */ (panel.querySelector('yuvomi-category-manager')).dispatchEvent(new (/** @type {any} */ (globalThis).Event)('category-manager-changed'));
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
    /** @type {any} */ (panel.querySelector('yuvomi-category-manager')).dispatchEvent(new (/** @type {any} */ (globalThis).Event)('category-manager-changed'));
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

test('#3792: Zutaten abwaehlen - der Import laesst sie weg, die Vorschau zaehlt mit, ein neuer Zeitraum vergisst es nicht', async () => {
  const items = [
    { name: 'Kartoffeln', quantity: '800 g', outcome: 'added' },
    { name: '<b>Salz</b>', quantity: null, outcome: 'updated' },
    { name: 'Brot', quantity: null, outcome: 'skipped' },
  ];
  /** @param {string} m @param {string} path @param {any} body */
  const write = (m, path, body) => {
    if (!path.endsWith('/import-meal-plan')) return { data: {} };
    const left = items.filter((item) => !(body.exclude ?? []).includes(item.name));
    const n = (/** @type {string} */ outcome) => left.filter((item) => item.outcome === outcome).length;
    const counts = { transferred: left.length, added: n('added'), updated: n('updated'), skipped: n('skipped'), meals: 1 };
    return { data: body.preview ? { ...counts, preview: true, items } : { ...counts, added_ids: [], updated_items: [], ingredient_ids: [] } };
  };
  await withShopping({ items: [BROT], write }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="import-meals"]');
    const { panel } = await page.openDialog();
    await page.quiet();
    const boxes = () => /** @type {any[]} */ ([...panel.querySelectorAll('#shopping-import-items input[type="checkbox"]')]);
    const text = () => String(panel.querySelector('#shopping-import-preview')?.textContent);
    const toggle = async (/** @type {any} */ box, /** @type {boolean} */ on) => {
      box.checked = on;
      box.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change', { bubbles: true }));
      await page.quiet();
    };
    assert.deepEqual(boxes().map((box) => box.checked), [true, true], 'was schon auf der Liste steht, ist keine Wahl');
    assert.match(String(panel.querySelector('#shopping-import-items')?.textContent), /Kartoffeln\s*800 g/);
    assert.equal(panel.querySelector('#shopping-import-items b'), null, 'ein Name ist Text');

    await toggle(boxes()[0], false);
    assert.match(text(), /importMealsPreviewUpdated/);
    assert.doesNotMatch(text(), /importMealsPreview\{/, 'die abgewaehlte Zutat zaehlt nicht mehr mit');

    const from = /** @type {any} */ (panel.querySelector('#shopping-import-from'));
    // Der andere Zeitraum nennt dieselbe Zutat in anderer Schreibweise.
    items[0].name = 'kartoffeln';
    from.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change'));
    await page.quiet();
    assert.deepEqual(boxes().map((box) => box.checked), [false, true]);
    items[0].name = 'Kartoffeln';

    await toggle(boxes()[1], false);
    const posts = () => sent(page.bodies, 'POST', '/shopping/1/import-meal-plan');
    const before = posts().length;
    const submit = async () => {
      panel.querySelector('#shopping-import-meals-form')?.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('submit', { cancelable: true }));
      await page.quiet();
    };
    await submit();
    assert.match(text(), /importMealsNoneChosen/);
    assert.equal(posts().length, before, 'nichts gewaehlt: es wird nichts geschickt');

    await toggle(boxes()[1], true);
    await submit();
    assert.deepEqual(posts().filter((/** @type {any} */ body) => !body.preview).map((/** @type {any} */ body) => body.exclude), [['Kartoffeln']]);
  });
});

test('Import aus dem Essensplan: die Meldung nennt die Liste, und Rueckgaengig nimmt genau das Angelegte zurueck', async () => {
  // R23 D2: hier stand ein Toast ohne Ruecknahme und mit leerem Listennamen.
  const counts = { transferred: 2, added: 2, updated: 0, skipped: 0, meals: 1 };
  const write = (/** @type {string} */ _m, /** @type {string} */ path, /** @type {any} */ body) => (path.endsWith('/import-meal-plan')
    ? { data: body.preview ? { ...counts, preview: true, items: [] } : { ...counts, added_ids: [31, 32], updated_items: [], ingredient_ids: [7] } } : { data: {} });
  await withShopping({ items: [BROT], write }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="import-meals"]');
    const { panel } = await page.openDialog();
    await page.quiet();
    panel.querySelector('#shopping-import-meals-form')?.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('submit', { cancelable: true }));
    await page.quiet();
    assert.equal(page.toasts.length, 1);
    const [message, , , undo] = /** @type {any[]} */ (page.toasts[0]);
    assert.match(message, /^meals\.transferSuccess\{.*"list":"[^"]+"/, 'die Meldung nennt die Liste');
    assert.equal(typeof undo, 'function', 'und bietet Rueckgaengig an');
    await undo();
    assert.deepEqual(sent(page.bodies, 'POST', '/shopping/items/undo-transfer'), [{ ids: [31, 32], ingredient_ids: [7] }]);
  });
});

test('#3792 part 2: usual ingredients appear unchecked with indicator, can be re-included once, and keep state across range changes', async () => {
  const items = [
    { name: 'Kartoffeln', quantity: '800 g', outcome: 'added' },
    { name: 'Salz', quantity: '1 TL', outcome: 'added', usual: true },
  ];
  /** @param {string} m @param {string} path @param {any} body */
  const write = (m, path, body) => {
    if (!path.endsWith('/import-meal-plan')) return { data: {} };
    const exclude = new Set((body.exclude ?? []).map((/** @type {string} */ s) => s.trim().toLowerCase()));
    const include = new Set((body.include ?? []).map((/** @type {string} */ s) => s.trim().toLowerCase()));
    const left = items.filter((item) => {
      const k = item.name.trim().toLowerCase();
      if (exclude.has(k)) return false;
      if (item.usual && !include.has(k)) return false;
      return true;
    });
    const counts = { transferred: left.length, added: left.length, updated: 0, skipped: 0, meals: 1 };
    return { data: body.preview ? { ...counts, preview: true, items } : { ...counts, added_ids: [], updated_items: [], ingredient_ids: [] } };
  };
  await withShopping({ items: [BROT], write }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="import-meals"]');
    const { panel } = await page.openDialog();
    await page.quiet();
    const boxes = () => /** @type {any[]} */ ([...panel.querySelectorAll('#shopping-import-items input[type="checkbox"]')]);
    const text = () => String(panel.querySelector('#shopping-import-preview')?.textContent);
    const toggle = async (/** @type {any} */ box, /** @type {boolean} */ on) => {
      box.checked = on;
      box.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change', { bubbles: true }));
      await page.quiet();
    };
    assert.deepEqual(boxes().map((box) => box.checked), [true, false], 'usual ingredient starts unchecked');
    assert.match(String(panel.querySelector('#shopping-import-items')?.textContent), /usuallyAtHome/);
    assert.match(text(), /importMealsPreview\{"count":1/);

    // Re-check Salz for this one time.
    await toggle(boxes()[1], true);
    assert.match(text(), /importMealsPreview\{"count":2/);

    // Changing the date range keeps Salz checked even with different casing.
    items[1].name = 'salz';
    const from = /** @type {any} */ (panel.querySelector('#shopping-import-from'));
    from.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change'));
    await page.quiet();
    assert.deepEqual(boxes().map((box) => box.checked), [true, true]);
    items[1].name = 'Salz';

    panel.querySelector('#shopping-import-meals-form')?.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('submit', { cancelable: true }));
    await page.quiet();
    const real = sent(page.bodies, 'POST', '/shopping/1/import-meal-plan').filter((/** @type {any} */ b) => !b.preview);
    assert.deepEqual(real.map((/** @type {any} */ b) => b.include), [['Salz']]);
  });
});

test('#3792: the import says what stays at home, also when nothing else is left', async () => {
  /** @type {any} */
  let answer = {};
  const none = { transferred: 0, added: 0, updated: 0, skipped: 0, meals: 0 };
  const write = (/** @type {string} */ _m, /** @type {string} */ path, /** @type {any} */ body) => (
    path.endsWith('/import-meal-plan') ? { data: body.preview ? { ...none, ...answer, preview: true, items: answer.items ?? [] } : { ...none, added_ids: [], updated_items: [], ingredient_ids: [], ...answer } } : { data: {} });
  const run = async (/** @type {any} */ given, /** @type {(page: any, panel: any, text: () => string) => Promise<void> | void} */ check) => {
    answer = given;
    await withShopping({ items: [BROT], write }, async (page) => {
      page.menu('list-actions-menu');
      await page.tap('[data-action="import-meals"]');
      const { panel } = await page.openDialog();
      await page.quiet();
      const submit = async () => {
        panel.querySelector('#shopping-import-meals-form')?.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('submit', { cancelable: true }));
        await page.quiet();
      };
      await check(page, Object.assign(panel, { submit }), () => String(panel.querySelector('#shopping-import-preview')?.textContent));
    });
  };
  // The marked name is on the list already: no choice to draw, and still not "nothing found".
  await run({ usual_skipped: 1, items: [{ name: 'Salz', quantity: null, outcome: 'skipped', usual: true }] }, async (_page, panel, text) => {
    assert.match(text(), /transferAllUsual/);
    await panel.submit();
    assert.match(text(), /transferAllUsual/);
  });
  await run({}, (_page, _panel, text) => assert.match(text(), /importMealsEmpty/));
});

test('#3792 part 2: manage usual ingredients dialog lists, adds, and removes marked names', async () => {
  /** @type {Array<{ id: number, ingredient_key: string, name: string }>} */
  let usual = [{ id: 10, ingredient_key: 'salz', name: 'Salz' }];
  let nextId = 11;
  /** @param {string} m @param {string} path @param {any} body */
  const write = (m, path, body) => {
    if (m === 'POST' && path === '/shopping/usual-ingredients') {
      const name = String(body.name ?? '').trim();
      const key = name.replace(/\s+/g, ' ').toLowerCase();
      const existing = usual.find((r) => r.ingredient_key === key);
      if (existing) return { data: existing };
      const row = { id: nextId++, ingredient_key: key, name };
      usual.push(row);
      return { data: row };
    }
    if (m === 'DELETE' && path.startsWith('/shopping/usual-ingredients/')) {
      const id = Number(path.split('/').pop());
      usual = usual.filter((r) => r.id !== id);
      return {};
    }
    return { data: {} };
  };
  await withShopping({
    items: [BROT],
    answers: { '/shopping/usual-ingredients': () => ({ data: [...usual] }) },
    write,
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="manage-usual-ingredients"]');
    const { panel } = await page.openDialog();
    await page.quiet();
    assert.match(String(panel.querySelector('#shopping-usual-list')?.textContent), /Salz/);

    const input = /** @type {any} */ (panel.querySelector('#shopping-usual-input'));
    input.value = 'Pfeffer';
    panel.querySelector('#shopping-usual-form')?.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('submit', { cancelable: true }));
    await page.quiet();
    assert.match(String(panel.querySelector('#shopping-usual-list')?.textContent), /Pfeffer/);
    assert.equal(input.value, '');

    const removeBtn = /** @type {any} */ (panel.querySelector('[data-remove-usual="10"]'));
    assert.ok(removeBtn);
    removeBtn.click();
    await page.quiet();
    assert.doesNotMatch(String(panel.querySelector('#shopping-usual-list')?.textContent), /Salz/);
    assert.match(String(panel.querySelector('#shopping-usual-list')?.textContent), /Pfeffer/);
  });
});

test('#3792 part 2: a list that did not load is not called empty, and adding a name loads it', async () => {
  let fails = true;
  const rows = [{ id: 10, ingredient_key: 'salz', name: 'Salz' }];
  await withShopping({
    items: [BROT],
    answers: { '/shopping/usual-ingredients': () => { if (fails) throw Object.assign(new Error('down'), { status: 500, data: {} }); return { data: [...rows] }; } },
    write: (/** @type {string} */ _m, /** @type {string} */ path) => {
      if (path !== '/shopping/usual-ingredients') return { data: {} };
      const row = { id: 11, ingredient_key: 'pfeffer', name: 'Pfeffer' };
      rows.push(row);
      return { data: row };
    },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="manage-usual-ingredients"]');
    const { panel } = await page.openDialog();
    await page.quiet();
    const text = () => String(panel.querySelector('#shopping-usual-list')?.textContent);
    assert.doesNotMatch(text(), /usualIngredientsEmpty/);
    fails = false;
    /** @type {any} */ (panel.querySelector('#shopping-usual-input')).value = 'Pfeffer';
    panel.querySelector('#shopping-usual-form')?.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('submit', { cancelable: true }));
    await page.quiet();
    assert.match(text(), /Pfeffer/);
    assert.match(text(), /Salz/, 'the names from before are there too');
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

test('Sammel-Pille: Loeschen nennt die Zahl und fragt, bevor es die abgehakten Artikel nimmt', async () => {
  await withShopping({ items: [BROT, MILCH], write: (m, path, body) => (m === 'PATCH' ? { data: { ...BROT, ...(/** @type {any} */ (body)) } } : { data: {} }) }, async (page) => {
    await page.tap('.shopping-item[data-item-id="5"] [data-action="toggle-item"]');
    await page.quiet();
    const layer = /** @type {any} */ (page.doc.querySelector('#bulk-pill-layer'));
    const remove = layer.querySelector('.list-bulkbar__action--danger');
    assert.ok(remove, 'Loeschen sieht nicht aus wie "In den Vorrat"');
    const count = remove.querySelector('.list-bulkbar__action-count');
    assert.deepEqual([count?.textContent, count?.getAttribute('aria-hidden')], ['1', 'true'], 'die Zahl ist fuers Auge, der Name nennt sie schon');
    remove.click();
    assert.ok(layer.querySelector('.list-bulkbar--confirming'), 'der erste Tipp fragt');
    assert.match(layer.querySelector('.list-bulkbar__subject').textContent, /shopping\.clearCheckedConfirm/);
    assert.ok(page.container.querySelector('.shopping-item[data-item-id="5"]'), 'und loescht noch nichts');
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

test('Artikel-Lesesicht (nur lesen): der Link oeffnet sicher wie im Bearbeiten-Dialog', async () => {
  const link = itemRow({ id: 6, name: 'Milch', category: 'Milchprodukte', url: 'https://example.org/milch' });
  await withShopping({ access: 'read', items: [link, BROT] }, async (page) => {
    // Bei `read` gibt es kein Mehr-Menue, nur den Knopf zur Leseansicht in der Zeile.
    await page.tap('.shopping-item[data-item-id="6"] .row-action[data-action="item-details"]');
    const { panel } = await page.openDialog();
    assert.equal(panel.querySelector('#item-details-form'), null, 'Reichweite: die Lesesicht, nicht das Formular');
    const a = panel.querySelector('.detail-row .item-details__link');
    assert.ok(a, 'die Link-Zeile steht');
    assert.equal(a?.getAttribute('target'), '_blank');
    assert.equal(a?.getAttribute('rel'), 'noopener noreferrer');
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
      assert.equal(css(item, 'padding-top', { env }), '0', `${env.viewport}px: keine Blockpolsterung`);
      assert.equal(css(item, 'padding-bottom', { env }), '0');
      assert.equal(css(c.querySelector('.list-scroller'), 'gap', { env }), token('--space-3'), 'Gruppenabstand im Einkauf');
      assert.equal(css(c.querySelector('.list-group'), 'gap', { env }), token('--space-1'), 'Kopf zu Flaeche im Einkauf');
    }
    // Dieselbe Gruppe ausserhalb der Seite: die geteilte Regel bleibt, wie sie ist.
    const plain = elementOf('<div class="list-scroller"><div class="list-group"><div class="list-row"></div></div></div>', '.list-group');
    assert.notEqual(css(plain, 'gap', { env: PHONE }), token('--space-1'), 'die Verengung haengt an .shopping-page');
    assert.equal(css(plain, 'gap', { env: PHONE }), NUR_ZEILE.value(plain, 'gap', { env: PHONE }), 'shopping.css aendert die geteilte Gruppe nicht');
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
      assert.ok([null, '0'].includes(css(qty, 'order', { env })), 'die Menge rueckt nicht hinter den Preis');
      assert.equal(css(group, 'order', { env }), '1', 'die Gruppe bleibt letztes Glied, das Etikett steht davor');
      const dots = [...c.querySelectorAll('.shopping-item__dot')];
      assert.ok(dots.length, 'Reichweite: ein Trenner steht');
      for (const dot of dots) assert.equal(css(dot, 'opacity', { env }), null, 'Zuruecknahme ueber die Token-Rolle, nie ueber opacity');
    }
  });
});

/** Wartet `ms` echte Millisekunden (Entprellung der Seite). @param {number} ms */
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

test('Schnellfeld: der Vorschlag zeigt den Namen des Vorschlags, nicht das Objekt, und fuellt beim Waehlen die Felder', async () => {
  await withShopping({
    items: [BROT],
    answers: { '/shopping/suggestions': { data: [{ name: 'Milch', category: 'Milchprodukte', quantity: '1 l' }] } },
  }, async (page) => {
    const input = /** @type {any} */ (page.container.querySelector('#item-name-input'));
    input.value = 'Mi';
    input.dispatchEvent({ type: 'input' });
    await wait(260);
    await page.quiet();
    assert.ok(page.asked.includes('/shopping/suggestions?q=Mi'));
    const entry = /** @type {any} */ (page.container.querySelector('#autocomplete-dropdown .autocomplete-item'));
    assert.equal(entry?.getAttribute('data-name'), 'Milch');
    assert.equal(entry?.textContent, 'Milch', 'kein [object Object]');
    entry.dispatchEvent({ type: 'mousedown' });
    assert.equal(input.value, 'Milch');
    assert.equal(/** @type {any} */ (page.container.querySelector('#item-cat-select')).value, 'Milchprodukte');
    assert.equal(/** @type {any} */ (page.container.querySelector('#item-qty-input')).value, '1 l');
  });
});

test('Schnellfeld: Freitext mit Menge und Einheit fuellt zuerst die Felder vor, statt direkt zu speichern (#1410)', async () => {
  await withShopping({
    items: [BROT],
    write: (m, path, body) => (m === 'POST' && path === '/shopping/1/items' ? { data: itemRow({ id: 31, .../** @type {any} */ (body) }) } : { data: {} }),
  }, async (page) => {
    const c = page.container;
    const input = /** @type {any} */ (c.querySelector('#item-name-input'));
    const qty = /** @type {any} */ (c.querySelector('#item-qty-input'));
    input.value = '2 kg Kartoffeln';
    submit(c.querySelector('#quick-add-form'));
    await page.quiet();
    assert.deepEqual(sent(page.bodies, 'POST', '/shopping/1/items'), [], 'erster Submit speichert noch nicht direkt');
    assert.equal(input.value, 'Kartoffeln');
    assert.equal(qty.value, '2 kg');

    submit(c.querySelector('#quick-add-form'));
    await page.quiet();
    assert.deepEqual(sent(page.bodies, 'POST', '/shopping/1/items'), [{ name: 'Kartoffeln', quantity: '2 kg', category: 'Sonstiges' }]);
  });
});

test('Schnellfeld: nach dem Anlegen fallen Name, Menge und Kategorie auf den Anfang zurueck (#548)', async () => {
  await withShopping({
    items: [BROT],
    write: (m, path, body) => (m === 'POST' && path === '/shopping/1/items' ? { data: itemRow({ id: 30, .../** @type {any} */ (body) }) } : { data: {} }),
  }, async (page) => {
    const c = page.container;
    const input = /** @type {any} */ (c.querySelector('#item-name-input'));
    const cat = /** @type {any} */ (c.querySelector('#item-cat-select'));
    input.value = 'Joghurt';
    /** @type {any} */ (c.querySelector('#item-qty-input')).value = '2';
    cat.value = 'Milchprodukte';
    cat.dispatchEvent({ type: 'change' });
    submit(c.querySelector('#quick-add-form'));
    await page.quiet();
    assert.deepEqual(sent(page.bodies, 'POST', '/shopping/1/items'), [{ name: 'Joghurt', quantity: '2', category: 'Milchprodukte' }]);
    assert.equal(input.value, '');
    assert.equal(/** @type {any} */ (c.querySelector('#item-qty-input')).value, '');
    assert.equal(cat.value, 'Sonstiges', 'die naechste Eingabe landet nicht in der Kategorie des Vorschlags');
  });
});

test('Listenleiste: der Neu-Knopf baut nie hoeher als die Kapseln daneben, am Finger auf Touch-Hoehe', async () => {
  await withShopping({ items: [BROT], lists: [listRow({ id: 1 }), listRow({ id: 2, name: 'Drogerie' })] }, (page) => {
    const tab = page.container.querySelector('.list-tab');
    const add = page.container.querySelector('.list-tab__new');
    assert.ok(tab && add, 'Reichweite: Kapsel und Neu-Knopf stehen');
    const touchLaptop = at(DESKTOP, { pointer: 'coarse', hover: 'none' });
    for (const env of [DESKTOP, touchLaptop, at(DESKTOP, { width: 1024 })]) {
      const h = css(add, 'min-height', { env });
      assert.ok(h, `${env.viewport}px ${env.media.pointer}: der Neu-Knopf nennt eine Hoehe`);
      assert.equal(px(h), px(css(tab, 'min-height', { env })), `${env.viewport}px ${env.media.pointer}: gleich hoch wie die Kapsel`);
    }
    assert.equal(css(add, 'min-height', { env: PHONE }), token('--target-lg'), 'mobil bleibt die Touch-Hoehe');
  });
});

test('Ab 60rem Einkaufsflaeche: zwei Spalten im Fluss, natives Masonry nur als Fortschritt, die Eingabezeile endet mit der ersten Spalte', async () => {
  await withShopping({ items: [BROT, MILCH] }, (page) => {
    const c = page.container;
    const pageEl = c.querySelector('.shopping-page');
    const lanes = c.querySelector('#items-list > .items-lanes');
    const group = c.querySelector('.items-lanes > .list-group');
    const quick = c.querySelector('.quick-add');
    assert.ok(lanes && group, 'die Huelle steht im Markup um die Gruppen, im Scroller');
    assert.equal(css(pageEl, 'container-name', { env: DESKTOP }), 'shopping-surface', 'die Abfrage misst die Seite, nicht den Viewport');
    const narrow = { ...DESKTOP, containers: { 'shopping-surface': 900 } };
    const wide = { ...DESKTOP, containers: { 'shopping-surface': 1000 }, supports: false };
    assert.equal(css(lanes, 'display', { env: narrow }), 'contents', 'schmal aendert die Huelle nichts');
    assert.notEqual(css(lanes, 'columns', { env: narrow }), '2');
    assert.equal(css(lanes, 'columns', { env: wide }), '2', 'zwei Spalten im Fluss');
    assert.equal(css(lanes, 'column-gap', { env: wide }), token('--space-5'));
    assert.equal(css(lanes, 'grid-template-columns', { env: wide }), null, 'kein Raster als Basis');
    assert.equal(css(group, 'break-inside', { env: wide }), 'avoid', 'eine Kategorie bricht nie ueber zwei Spalten');
    assert.equal(css(c.querySelector('.items-list'), '--page-measure', { env: wide }), '100%', 'die Kategorie kappt auf ihre Spalte');
    const masonry = { ...wide, supports: true };
    assert.equal(css(lanes, 'columns', { env: masonry }), 'auto', 'mit Masonry faellt Multicol weg');
    assert.match(String(css(lanes, 'grid-template-columns', { env: masonry })), /^repeat\(2, ?minmax\(0, ?1fr\)\)$/);
    assert.match(String(css(quick, 'max-width', { env: wide })), /^calc\(\(100% - .+\) \/ 2\)$/, 'die Eingabezeile endet mit der ersten Spalte');
    assert.doesNotMatch(String(css(quick, 'max-width', { env: narrow })), /\/ 2\)$/, 'schmal: die Eingabezeile behaelt ihr Mass');
  });
});

test('Einkaufszeile: kein Wisch-Chevron und keine Reserve dafuer (Re-Critique 2026-09-28 P7)', async () => {
  await withShopping({ items: [BROT] }, (page) => {
    const row = page.container.querySelector('.swipe-row');
    const item = page.container.querySelector('.shopping-item');
    for (const env of [PHONE, DESKTOP]) {
      assert.equal(css(row, 'content', { env, pseudo: 'after', state: hasState() }), 'none', `${env.viewport}px: der Chevron faellt weg`);
    }
    // Der Gegenpol: dieselbe geteilte Zeile ohne Einkaufsposten traegt ihn.
    const plain = elementOf('<div class="swipe-row"><div class="list-row"></div></div>', '.swipe-row');
    assert.notEqual(css(plain, 'content', { env: PHONE, pseudo: 'after', state: hasState() }), 'none', 'Gegenprobe: die geteilte Zeile traegt den Chevron');
    const reserve = px(token('--space-2')) * 2 + px(token('--space-3'));
    const end = css(item, 'padding-right', { env: PHONE });
    assert.notEqual(end == null ? null : px(end), reserve, 'die Reserve fuer den Pfeil ist mit ihm gegangen');
  });
});

test('Schnellfeld: EIN Plus - der Absender ist ein ruhiger Knopf mit Wort, Felder und Knopf stehen in EINER Hoehe', async () => {
  await withShopping({ items: [BROT] }, (page) => {
    const c = page.container;
    const btn = /** @type {FakeEl} */ (c.querySelector('#quick-add-form button[type="submit"]'));
    assert.ok(btn?.classList.contains('quick-add__btn'), 'der Absender bleibt ein echter Submit-Knopf');
    assert.ok(btn.classList.contains('btn--secondary'), 'sekundaer, keine zweite gefuellte Stimme');
    assert.ok(btn.classList.contains('btn--sm'));
    assert.equal(btn.textContent, 'common.add', 'mit dem Wort "Hinzufuegen"');
    assert.equal(btn.querySelector('[data-lucide]'), null, 'kein Plus und keine nackte Glyphe');
    const form = c.querySelector('#quick-add-form');
    const fields = ['#item-name-input', '#item-qty-input', '#item-cat-select'].map((sel) => c.querySelector(sel));
    /** @type {Array<[typeof PHONE, string]>} */
    const heights = [[PHONE, '--target-base'], [DESKTOP, '--target-md']];
    for (const [env, height] of heights) {
      assert.equal(css(form, '--quick-add-height', { env }), token(height), `${env.viewport}px: die Zeile nennt ihre Hoehe einmal`);
      for (const el of [...fields, btn]) {
        assert.equal(css(el, 'min-height', { env }), token(height), `${env.viewport}px ${el?.getAttribute('id') ?? 'Knopf'}: die Hoehe der Zeile`);
      }
      for (const el of fields) {
        assert.equal(px(css(el, 'padding-top', { env }) ?? '0'), 0, 'kein Polster obendrauf');
        assert.equal(css(el, 'height', { env }), null, 'keine zweite Hoehe');
      }
      for (const prop of ['background-color', 'border-top-left-radius', 'width']) {
        assert.equal(css(btn, prop, { env }), null, `${prop}: die Haut kommt vom Knopf-Baustein`);
      }
    }
  });
});

/**
 * Legt die Zeilen untereinander (50px je Zeile in Dokumentreihenfolge): genug Layout, damit
 * FLIP eine alte und eine neue Lage hat.
 * @param {any} page
 */
const stackRows = (page) => {
  page.doc.rectOf = (/** @type {FakeEl} */ el) => {
    if (!el.classList?.contains('swipe-row')) return null;
    const i = [...page.container.querySelectorAll('.swipe-row')].indexOf(el);
    return { left: 0, top: i * 50, width: 300, height: 48 };
  };
};

test('Neubau der Liste: eine verschobene Zeile gleitet von ihrer alten Lage (FLIP), die Zeichen kommen in Sicht-Reihenfolge', async () => {
  /** @type {unknown[][]} */
  const iconCalls = [];
  /** @type {unknown[]} */
  const wholeList = [];
  await withShopping({
    items: [BROT, MILCH],
    globals: {
      __iconStub: (/** @type {unknown} */ el, /** @type {unknown} */ opts) => { iconCalls.push([el, opts]); },
    },
    write: (m, path, body) => (m === 'PATCH' ? { data: { ...BROT, .../** @type {any} */ (body) } } : { data: {} }),
  }, async (page) => {
    stackRows(page);
    /** @type {any} */ (globalThis).window.lucide = { createIcons: (/** @type {any} */ o) => { if (o?.el?.id === 'items-list') wholeList.push(o.el); } };
    page.menu('shopping-item-menu-5');
    await page.tap('#shopping-item-menu-5 [data-action="item-details"]');
    const { panel } = await page.openDialog();
    /** @type {any} */ (panel.querySelector('#item-details-cat')).value = 'Getränke';
    page.doc.animations.length = 0;
    iconCalls.length = 0;
    submit(panel.querySelector('#item-details-form'));
    await page.quiet();
    const glides = page.doc.animations.filter((/** @type {any} */ a) => a.el.getAttribute('data-swipe-id') === '5');
    assert.equal(glides.length, 1, 'das Brot wechselt hinter die Milch und gleitet');
    assert.match(JSON.stringify(/** @type {any} */ (glides[0]).keyframes[0]), /translate\(0px, -50px\)/, 'von der alten Lage (erste Zeile) an die neue (zweite)');
    assert.equal(iconCalls.filter(([el]) => el === page.container.querySelector('#items-list')).length, 1, 'die Zeichen der Liste ueber den geteilten Baustein');
    assert.equal(wholeList.length, 0, 'nie alle Zeichen im Frame des Wechsels');
  });
});

/**
 * Legt die Gruppen in zwei Spalten: `rechts` nennt die Kategorien, die in der zweiten stehen.
 * @param {any} page
 * @param {string[]} rechts
 */
const laneLayout = (page, rechts) => {
  page.doc.rectOf = (/** @type {FakeEl} */ el) => {
    if (el.classList?.contains('items-lanes')) return { left: 0, top: 0, width: 1000, height: 600 };
    if (!el.classList?.contains('list-group')) return null;
    const left = rechts.includes(String(el.getAttribute('data-category'))) ? 520 : 0;
    return { left, top: 0, width: 480, height: 100 };
  };
};

/** Die Kategorie der Gruppe, die die zweite Spalte eroeffnet (oder null). @param {any} page */
const laneBreakAt = (page) => page.container.querySelector('.items-lanes.is-frozen > .list-group[data-lane-break]')?.getAttribute('data-category') ?? null;

test('Zwei Spalten: die Zuordnung friert nach dem ersten Bild ein, folgt beim Neubau nicht dem Ausgleich, eine geleerte Kategorie gibt den Umbruch weiter, ein Listenwechsel verteilt neu (R23 D13)', async () => {
  const OBST = itemRow({ id: 11, name: 'Apfel', category: 'Obst & Gemüse' });
  const MILCH2 = itemRow({ id: 12, name: 'Butter', category: 'Milchprodukte' });
  const WASSER = itemRow({ id: 13, name: 'Wasser', category: 'Getränke' });
  await withShopping({
    items: [OBST, BROT, MILCH2, WASSER, itemRow({ id: 9, list_id: 2, name: 'Seife', category: 'Drogerie' })],
    lists: [listRow({ id: 1 }), listRow({ id: 2, name: 'Drogerie' })],
    computed: (/** @type {any} */ el) => (el.classList?.contains('items-lanes') ? { columnCount: '2', direction: 'ltr' } : {}),
    write: (m, path, body) => {
      const id = Number(path.split('/').pop());
      const item = [OBST, BROT, MILCH2, WASSER].find((i) => i.id === id);
      return m === 'PATCH' && item ? { data: { ...item, .../** @type {any} */ (body) } } : { data: {} };
    },
  }, async (page) => {
    // Die CSS-Seite: nur in den Spalten, nur eingefroren, nur an der markierten Gruppe.
    const probe = elementOf('<div class="shopping-page"><div class="items-lanes is-frozen"><section class="list-group" data-lane-break></section></div></div>', '.list-group');
    assert.equal(css(probe, 'break-before', { env: { ...DESKTOP, containers: { 'shopping-surface': 1000 } } }), 'column', 'der eingefrorene Umbruch');
    assert.notEqual(css(probe, 'break-before', { env: { ...DESKTOP, containers: { 'shopping-surface': 900 } } }), 'column', 'nur in den Spalten');

    laneLayout(page, ['Milchprodukte', 'Getränke']);
    // Der erste Aufbau hat schon gemessen (ohne Lage: nichts eingefroren); ein Listenwechsel misst neu.
    await page.tap('[data-action="switch-list"][data-id="2"]');
    await page.quiet();
    await page.tap('[data-action="switch-list"][data-id="1"]');
    await page.quiet();
    assert.equal(laneBreakAt(page), 'Milchprodukte', 'die erste Gruppe rechts der Mitte eroeffnet die zweite Spalte');
    assert.ok(page.container.querySelector('.items-lanes')?.classList.contains('is-sized'));

    // Neubau (Kategoriewechsel) mit anderer Lage: der gemerkte Umbruch bleibt.
    laneLayout(page, ['Getränke']);
    page.menu('shopping-item-menu-11');
    await page.tap('#shopping-item-menu-11 [data-action="item-details"]');
    const { panel } = await page.openDialog();
    /** @type {any} */ (panel.querySelector('#item-details-cat')).value = 'Sonstiges';
    submit(panel.querySelector('#item-details-form'));
    await page.quiet();
    assert.equal(laneBreakAt(page), 'Milchprodukte', 'beim Neubau folgt die Zuordnung nicht dem Ausgleich');

    // Die Kategorie leert sich (abgehakt): der Umbruch geht an die naechste sichtbare.
    await page.tap('.shopping-item[data-item-id="12"] [data-action="toggle-item"]');
    await page.quiet();
    await new Promise((resolve) => { setTimeout(resolve, 2500); });
    await page.quiet();
    assert.equal(page.container.querySelector('.list-group[data-category="Milchprodukte"]')?.hidden, true, 'Vorbedingung: die Kategorie ist leer');
    assert.equal(laneBreakAt(page), 'Getränke', 'eine geleerte Kategorie gibt den Umbruch weiter');

    // Ein Listenwechsel verteilt neu: jetzt misst die Seite die neue Lage.
    // (Der Rueckweg laedt die Artikel neu vom Server, wie sie dort stehen.)
    laneLayout(page, ['Backwaren']);
    await page.tap('[data-action="switch-list"][data-id="2"]');
    await page.quiet();
    await page.tap('[data-action="switch-list"][data-id="1"]');
    await page.quiet();
    assert.equal(laneBreakAt(page), 'Backwaren', 'der Listenwechsel misst neu');
  });
});

test('Sortiermodus am Finger: ein Schalter im Listenmenue, er setzt .is-sorting auf die Seite und zeigt seinen Stand (R23 D13)', async () => {
  await withShopping({ items: [BROT] }, async (page) => {
    const entry = page.menu('list-actions-menu').querySelector('[data-action="sort-mode"]');
    assert.ok(entry, 'der Eintrag steht im Listenmenue');
    assert.equal(entry?.getAttribute('aria-checked'), 'false');
    const pageEl = page.container.querySelector('.shopping-page');
    assert.equal(pageEl?.classList.contains('is-sorting'), false);
    await page.tap('[data-action="sort-mode"]');
    assert.equal(pageEl?.classList.contains('is-sorting'), true, 'die Griffe kommen zurueck');
    assert.equal(page.menu('list-actions-menu').querySelector('[data-action="sort-mode"]')?.getAttribute('aria-checked'), 'true', 'das Menue zeigt den Stand');
    await page.tap('[data-action="sort-mode"]');
    assert.equal(pageEl?.classList.contains('is-sorting'), false, 'und wieder aus');
  });
});

test('Schnellfeld: ein Artikel ausserhalb des Bilds meldet sich per Toast, einer im Bild nicht; die Listenleiste traegt den Anriss, einmal verdrahtet (R23 D13)', async () => {
  /** @type {unknown[]} */
  const faded = [];
  let next = 40;
  await withShopping({
    items: [BROT],
    globals: { __scrollFadeStub: (/** @type {unknown} */ el) => { faded.push(el); } },
    write: (m, path, body) => (m === 'POST' && path === '/shopping/1/items' ? { data: itemRow({ id: next++, .../** @type {any} */ (body) }) } : { data: {} }),
  }, async (page) => {
    const c = page.container;
    const bar = c.querySelector('#list-tabs-bar');
    const name = (/** @type {any} */ el) => `${el?.tagName}#${el?.id ?? ''}.${el?.className ?? ''}`;
    // Elemente nie per deepEqual: ein Fehlschlag diffte den ganzen Baum und hielt die Suite an.
    // Die Kuechen-Leiste verdrahtet ihren eigenen Anriss; gezaehlt wird die Listenleiste.
    const listBar = () => faded.filter((el) => el === bar).length;
    assert.equal(listBar(), 1, `die Leiste traegt den Anriss (${faded.map(name).join(', ')})`);
    page.doc.rectOf = (/** @type {FakeEl} */ el) => {
      if (el.id === 'items-list') return { left: 0, top: 100, width: 600, height: 500 };
      if (el.getAttribute?.('data-swipe-id') === '41') return { left: 0, top: 1400, width: 600, height: 48 };
      if (el.classList?.contains('swipe-row')) return { left: 0, top: 120, width: 600, height: 48 };
      return null;
    };
    const add = async (/** @type {string} */ name) => {
      /** @type {any} */ (c.querySelector('#item-name-input')).value = name;
      submit(c.querySelector('#quick-add-form'));
      await page.quiet();
    };
    const toasts = () => page.toasts.filter(([msg]) => String(msg).startsWith('shopping.itemAddedToast'));
    await add('Kaese');
    assert.equal(toasts().length, 0, 'im Bild: die Zeile selbst ist die Rueckmeldung');
    await add('Senf');
    assert.equal(toasts().length, 1, 'ausser Sicht: ein Toast nennt Artikel und Kategorie');
    assert.match(String(toasts()[0][0]), /"name":"Senf"/);
    assert.equal(listBar(), 1, 'die Leiste wird bei jedem Neuzeichnen nicht noch einmal verdrahtet');
  });
});

test('Etiketten einer Einkaufszeile sind das geteilte `.tag`', async () => {
  await withShopping({ items: [itemRow({ id: 5, name: 'Kaffee', tags: ['bio'] })] }, (page) => {
    const tag = page.container.querySelector('.shopping-item[data-item-id="5"] .list-row__tag');
    assert.ok(tag?.classList.contains('tag'), 'das eine Etikett, keine eigene Pillenform');
    assert.equal(tag?.textContent, 'bio');
  });
});

test('Artikel-Dialog: holt keine Tastatur, faltet Preis/Laden/Link/Notiz mit Hinweis, offen sobald eines einen Wert traegt; die Kategorie steht in der breiten Zeile (R24 S9)', async () => {
  await withShopping({ items: [BROT, itemRow({ id: 6, name: 'Milch', category: 'Milchprodukte', notes: 'laktosefrei' })] }, async (page) => {
    for (const [id, open] of [[5, false], [6, true]]) {
      page.menu(`shopping-item-menu-${id}`);
      await page.tap(`#shopping-item-menu-${id} [data-action="item-details"]`);
      const { panel, config } = await page.openDialog();
      assert.equal(config.initialFocus, 'edit', 'Bearbeiten holt am Finger keine Tastatur');
      const fold = panel.querySelector('#item-details-form details.form-advanced');
      assert.ok(fold, '"Weitere Angaben" steht als Falte');
      assert.equal(fold?.hasAttribute('open'), open, `Artikel ${id}: ${open ? 'offen mit Wert' : 'zu ohne Wert'}`);
      assert.equal(fold?.querySelector('.form-advanced__hint')?.textContent, 'shopping.moreDetailsHint', 'die Falte nennt, was dahinter liegt');
      assert.ok(fold?.querySelector('#item-details-notes'), 'die Notiz liegt in der Falte');
      assert.ok(panel.querySelector('.form-pair.form-pair--wide #item-details-cat'), 'die Kategorie steht am Telefon nicht in der halben Zeile');
      panel.closest('.modal-overlay')?.remove();
    }
  });
});

test('Vorrats-Uebernahme: "Alle nach" steht auf einem Platzhalter, bis jemand waehlt (R24 G3-Einkauf-P3-4)', async () => {
  await withShopping({ items: [SALZ], answers: { '/pantry': { data: [], locations: [] } } }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="checked-to-pantry"]');
    /** @type {any} */
    let all;
    await page.openDialog((panel) => { all = panel.querySelector('#pantry-transfer-location'); });
    assert.equal(all?.value, '__pick', 'kein Ort vorgewaehlt');
    const first = all?.querySelector('option');
    assert.ok(first?.hasAttribute('disabled') && first?.hasAttribute('selected'), 'der Platzhalter ist gewaehlt und nicht waehlbar');
    assert.equal(first?.textContent, 'shopping.toPantryAllToPlaceholder');
  });
});

test('Artikel-Dialog: der Preis laeuft durch die gemeinsame Betrags-Umschrift der Region, keine eigene Komma-Ersetzung (#1003)', async () => {
  const g = /** @type {any} */ (globalThis);
  const vorher = g.__formatLocale;
  try {
    for (const [locale, roh, cents] of [['de', '2,49', 249], ['en-US', '12.50', 1250], ['de', '1.234,56', null], ['ar-EG', '٢٫٥٠', 250]]) {
      g.__formatLocale = locale;
      await withShopping({
        items: [BROT],
        write: (m, path, body) => (m === 'PATCH' ? { data: { ...BROT, .../** @type {any} */ (body) } } : { data: {} }),
      }, async (page) => {
        page.menu('shopping-item-menu-5');
        await page.tap('#shopping-item-menu-5 [data-action="item-details"]');
        const { panel } = await page.openDialog();
        /** @type {any} */ (panel.querySelector('#item-details-price')).value = roh;
        submit(panel.querySelector('#item-details-form'));
        await page.quiet();
        const [body] = sent(page.bodies, 'PATCH', '/shopping/items/5');
        // null: ein gruppierter Betrag kommt nicht als Preis an (eine Komma-Ersetzung machte 1,23 daraus);
        // oestliche Ziffern kommen an (eine Komma-Ersetzung liesse NaN stehen).
        assert.equal(/** @type {any} */ (body)?.price_cents ?? null, cents, `${locale} "${roh}"`);
      });
    }
  } finally {
    g.__formatLocale = vorher;
  }
});

test('Kuechen-Leiste: der Einkauf leert die Trailing-Zone (kein Suchschalter), die aktive Listen-Kapsel traegt die Reiterflaeche ohne Ring', async () => {
  await withShopping({ items: [BROT], lists: [listRow({ id: 1 }), listRow({ id: 2, name: 'Drogerie' })] }, (page) => {
    assert.deepEqual(page.trailing, [null], 'die Seite leert die Zone, die Rezepte oder Vorrat gefuellt haben koennen');
    assert.equal(page.container.querySelector('.kitchen-tabs-bar__trailing')?.children.length, 0);
    const active = page.container.querySelector('.list-tab--active');
    assert.ok(active, 'Reichweite: die aktive Kapsel steht');
    for (const env of [PHONE, DESKTOP]) {
      /** @type {string} */
      const accent = css(active, '--module-accent', { env }) ?? token('--color-accent');
      assert.equal(css(active, 'background-color', { env }), `color-mix(in srgb, ${accent} ${token('--tint-state')}, transparent)`,
        `${env.viewport}px: dieselbe Flaeche wie die Reiter der Kuechen-Leiste`);
      assert.equal(css(active, 'box-shadow', { env }), 'none', 'kein Ring');
    }
  });
});

test('Abhaken: der Zaehler der Gruppe wechselt im Frame, in dem die Zeile auszublenden beginnt, nicht nach dem Austritt (R21 D3)', async () => {
  const BROETCHEN = itemRow({ id: 8, name: 'Broetchen', category: 'Backwaren' });
  await withShopping({
    items: [BROT, BROETCHEN, MILCH, SALZ], // SALZ: die Abgehakt-Gruppe steht, die Zeile zieht um statt Neubau
    write: (m, path, body) => (m === 'PATCH' && path === '/shopping/items/5' ? { data: { ...BROT, .../** @type {any} */ (body) } } : { data: {} }),
  }, async (page) => {
    const count = () => page.container.querySelector('.list-group[data-category="Backwaren"] .list-group__count')?.textContent;
    assert.equal(count(), '2', 'Vorbedingung');
    /** @type {(string | undefined)[]} */
    const atExit = [];
    /** @type {any} */ (globalThis).__collapseOutStub = (/** @type {FakeEl} */ el) => {
      if (el.getAttribute?.('data-swipe-id') === '5' && el.closest('.list-group[data-category="Backwaren"]')) atExit.push(count());
    };
    await page.tap('.shopping-item[data-item-id="5"] [data-action="toggle-item"]');
    await page.quiet();
    await new Promise((resolve) => { setTimeout(resolve, 2500); });
    await page.quiet();
    assert.ok(atExit.length, 'Reichweite: die Zeile blendet aus ihrer Gruppe aus');
    assert.equal(atExit[0], '1', 'der neue Stand steht schon, wenn die Zeile zu gehen beginnt');
  }).finally(() => { delete /** @type {any} */ (globalThis).__collapseOutStub; });
});

test('Abhaken quittiert der Tipp selbst, am Haken der Zeile; die Zeilen-Auffrischung (Dialog, Live) quittiert nichts (R18)', async () => {
  /** @type {[FakeEl, unknown][]} */
  const acks = [];
  await withShopping({
    items: [BROT, MILCH],
    globals: { __acknowledgeCheckStub: (/** @type {FakeEl} */ el, /** @type {unknown} */ opts) => { acks.push([el, opts]); } },
    write: (m, path, body) => {
      const item = path.endsWith('/5') ? BROT : MILCH;
      return m === 'PATCH' ? { data: { ...item, .../** @type {any} */ (body) } } : { data: {} };
    },
  }, async (page) => {
    await page.tap('.shopping-item[data-item-id="5"] [data-action="toggle-item"]');
    await page.quiet();
    assert.equal(acks.length, 1, 'eine Quittung je Tipp');
    assert.ok(acks[0][0]?.closest('.shopping-item[data-item-id="5"]'), 'am Haken der angetippten Zeile');
    assert.deepEqual(acks[0][1], { checked: true });
    // Dieselbe Zeile frischt der Dialog auf (ohne Kategoriewechsel): niemand hat einen Haken beruehrt.
    page.menu('shopping-item-menu-6');
    await page.tap('#shopping-item-menu-6 [data-action="item-details"]');
    const { panel } = await page.openDialog();
    /** @type {any} */ (panel.querySelector('#item-details-name')).value = 'Hafermilch';
    submit(panel.querySelector('#item-details-form'));
    await page.quiet();
    assert.equal(sent(page.bodies, 'PATCH', '/shopping/items/6').length, 1, 'Vorbedingung: gespeichert');
    assert.equal(acks.length, 1, 'die Auffrischung quittiert nichts');
  });
});

test('Ladefehler der Liste: „Erneut versuchen" ist auf jedem Geraet zu sehen und laedt neu; die leere Liste bietet keinen Knopf', async () => {
  // Der Leerzustand kommt aus layout/states-and-grid.css, die Abweichungen aus shopping.css.
  const zustand = stylesheet('../public/styles/shopping.css', `${blatt('layout/states-and-grid.css')}\n${blatt('shopping.css')}`);
  let kaputt = true;
  const items = () => {
    if (kaputt) throw Object.assign(new Error('HTTP 500'), { status: 500 });
    return { data: [], list: listRow(), categories: [], version: 1 };
  };
  await withShopping({ answers: { '/shopping/1/items': items } }, async (page) => {
    const liste = () => /** @type {FakeEl} */ (page.container.querySelector('#items-list'));
    const fehler = liste().querySelector('.empty-state[role="alert"]');
    assert.ok(fehler, 'Vorbedingung: der Ladefehler steht in der Liste');
    const knoepfe = [...fehler.querySelectorAll('button')];
    assert.equal(knoepfe.length, 1, 'der Fehler bietet genau einen Weg');
    assert.ok(zustand.value(knoepfe[0], 'margin-top', { env: DESKTOP }), 'Vorbedingung: die Blaetter erreichen den Knopf');
    for (const [name, env] of /** @type {const} */ ([['Touch', PHONE], ['Zeiger', DESKTOP], ['Zeiger, schmal', at(DESKTOP, { width: 800 })]])) {
      for (const el of [knoepfe[0], fehler, liste()]) {
        assert.notEqual(zustand.value(el, 'display', { env }), 'none', `${name}: „Erneut versuchen" ist zu sehen (.${el.className})`);
      }
    }

    kaputt = false;
    knoepfe[0].click();
    await until(() => !liste().querySelector('[role="alert"]') && liste().querySelector('.empty-state'), 'die leere Liste steht nach dem Neuladen');
    assert.equal(liste().querySelector('button'), null, 'die Schnelleingabe und der FAB genuegen (R23 D14)');
  });
});

test('Schnellfeld: Name, Menge und Kategorie fallen nirgends unter 16px (sonst zoomt iOS beim Fokus)', async () => {
  await withShopping({ items: [BROT] }, (page) => {
    for (const sel of ['#item-name-input', '#item-qty-input', '#item-cat-select']) {
      const el = page.container.querySelector(sel);
      assert.ok(el, `Reichweite: ${sel}`);
      for (const env of [PHONE, DESKTOP]) {
        const size = css(el, 'font-size', { env });
        // null: das Blatt des Einkaufs setzt keine eigene Groesse, es gilt die 16px-Rolle des Formularfelds.
        if (size != null) assert.ok(px(size) >= 16, `${sel} bei ${env.viewport}px: ${size}`);
      }
    }
  });
});

test('Liste duplizieren, Liste senden, Vorrats-Uebernahme: Abbrechen laeuft ueber die geteilte API (data-action="close-modal", #738)', async () => {
  await withShopping({
    items: [BROT, SALZ],
    // Ohne Empfaenger geht der Senden-Dialog gar nicht auf (Toast statt Modal).
    answers: { '/pantry': { data: [], locations: [] }, '/shopping/send-recipients': { data: [{ id: 2, display_name: 'Ada' }] } },
  }, async (page) => {
    for (const [action, confirm] of [['duplicate-list', '#duplicate-list-confirm'], ['send-list', '#send-list-confirm'], ['checked-to-pantry', '#pantry-transfer-confirm']]) {
      page.menu('list-actions-menu');
      await page.tap(`[data-action="${action}"]`);
      /** @type {FakeEl | null} */
      let cancel = null;
      const { panel } = await page.openDialog((panel) => { cancel = panel.querySelector('button[data-action="close-modal"]'); });
      assert.ok(panel.querySelector(confirm), `${action}: Reichweite - genau dieser Dialog steht`);
      assert.ok(cancel, `${action}: Abbrechen ist der delegierte Knopf des Modals`);
      assert.equal(/** @type {any} */ (cancel).textContent, 'common.cancel');
      page.doc.querySelectorAll('.modal-overlay').forEach((/** @type {FakeEl} */ o) => o.remove());
    }
  });
});

test('Verlassen der Seite: jede Zieh-Instanz der Liste wird abgeraeumt (R20, Heap-Snapshot)', async () => {
  /** @type {{ el: FakeEl }[]} */
  const made = [];
  /** @type {FakeEl[]} */
  const destroyed = [];
  await withShopping({
    items: [BROT, MILCH],
    globals: { __sortableCalls: made, __sortableDestroyed: destroyed },
  }, async (page) => {
    await page.quiet();
    assert.ok(made.length > 0, 'Reichweite: die Liste haengt das Ziehen ein');
    assert.equal(destroyed.length, 0, 'solange die Seite steht, lebt es');
  });
  // withShopping bricht beim Aufraeumen das Seitensignal ab - wie der Router beim Verlassen.
  assert.equal(destroyed.length, made.length, 'die Zieh-Instanzen ueberleben das Verlassen der Seite nicht');
});

test('Nur lesen: der Haken ist ein Zeichen - kein Hover-Rahmen, neutraler Zeiger, kein Pop; die Zeile verspricht kein Antippen (#1265)', async () => {
  await withShopping({ access: 'read', items: [BROT, SALZ] }, (page) => {
    const check = /** @type {FakeEl} */ (page.container.querySelector('.shopping-item[data-item-id="5"] .item-check'));
    const ticked = /** @type {FakeEl} */ (page.container.querySelector('.shopping-item[data-item-id="7"] .item-check'));
    const row = page.container.querySelector('.shopping-item[data-item-id="5"]');
    assert.ok(check?.classList.contains('item-check--static') && ticked?.classList.contains('item-check--static'), 'Reichweite: die Zeichen stehen');
    const hover = (/** @type {FakeEl} */ el) => hasState(new Map([[el, new Set(['hover'])]]));
    // Gegenpol: derselbe Haken als Knopf traegt unter dem Zeiger den Rahmen im Modulton.
    const knopf = elementOf('<div class="shopping-page"><button class="item-check"></button></div>', '.item-check');
    const ring = css(knopf, 'border-top-color', { env: DESKTOP, pseudo: 'before', state: hover(knopf) });
    assert.notEqual(ring, css(knopf, 'border-top-color', { env: DESKTOP, pseudo: 'before' }), 'Gegenprobe: der Knopf lockt');
    assert.notEqual(css(check, 'border-top-color', { env: DESKTOP, pseudo: 'before', state: hover(check) }), ring, 'das Zeichen lockt nicht');
    assert.equal(css(check, 'cursor', { env: DESKTOP }), 'default');
    assert.equal(css(ticked, 'cursor', { env: DESKTOP }), 'default', 'auch abgehakt (schlaegt `.item-check--checked`)');
    assert.equal(css(row, 'cursor', { env: DESKTOP }), 'default', 'die Zeile verspraeche sonst ein Antippen');
    for (const el of [check, ticked]) {
      assert.ok([null, 'none'].includes(css(el, 'animation-name', { env: DESKTOP })), 'kein Haken animiert aus dem Stylesheet');
      assert.ok([null, 'none'].includes(css(el, 'animation-name', { env: DESKTOP, pseudo: 'before' })));
    }
  });
});

test('Handsortierung: Ziehen und Pfeiltaste sichern ueber EINEN Pfad, je Kategorie eine Anfrage, an die gezogene Liste gebunden, ein Fehler baut aus dem Stand neu', async () => {
  const ROLL = itemRow({ id: 14, name: 'Broetchen', category: 'Backwaren' });
  /** @type {{ el: FakeEl, opts: any }[]} */
  const made = [];
  /** @type {Array<() => void>} */
  const held = [];
  let fail = false;
  await withShopping({
    items: [BROT, ROLL, itemRow({ id: 9, list_id: 2, name: 'Seife', category: 'Drogerie' })],
    lists: [listRow({ id: 1 }), listRow({ id: 2, name: 'Drogerie' })],
    globals: { __sortableCalls: made },
    write: (m, path) => (path.endsWith('/items/reorder')
      ? new Promise((resolve, reject) => {
        held.push(() => (fail ? reject(Object.assign(new Error('nein'), { status: 500, data: {} })) : resolve({})));
      })
      : { data: {} }),
  }, async (page) => {
    const c = page.container;
    const carrier = () => /** @type {FakeEl} */ (c.querySelector('.list-group[data-category="Backwaren"] .row-carrier'));
    const order = () => [...carrier().querySelectorAll(':scope > .swipe-row')].map((/** @type {FakeEl} */ r) => Number(r.dataset.swipeId));
    const row = (/** @type {number} */ id) => /** @type {FakeEl} */ (c.querySelector(`.swipe-row[data-swipe-id="${id}"]`));
    const key = (/** @type {number} */ id, /** @type {string} */ k) => row(id).querySelector('.list-row__drag')?.dispatchEvent({ type: 'keydown', key: k });
    const reorders = () => sent(page.bodies, 'PATCH', '/shopping/1/items/reorder');
    const errors = () => page.toasts.filter(([, kind]) => kind === 'danger').length;

    // Ziehen: das Drag-Ende liest die Reihenfolge frisch aus dem DOM.
    const sortable = made.find((call) => call.el === carrier());
    assert.ok(sortable, 'Reichweite: die Kategorie traegt ihre Zieh-Instanz');
    carrier().insertBefore(row(14), row(5));
    sortable?.opts.onEnd({ item: row(14) });
    assert.deepEqual(reorders(), [{ category: 'Backwaren', order: [14, 5] }]);
    const announce = c.querySelector('#items-reorder-announce');
    assert.equal(announce?.getAttribute('role'), 'status');
    assert.equal(announce?.getAttribute('aria-live'), 'polite');
    assert.match(String(announce?.textContent), /^category\.reorderAnnounce/, 'die Ansage nutzt den geteilten Satz');

    // Waehrend der Lauf steht: Pfeiltaste und ein zweites Ziehen werden zu EINER Nachfolge.
    key(5, 'ArrowUp');
    assert.deepEqual(order(), [5, 14], 'die Pfeiltaste stellt die Zeile um');
    carrier().insertBefore(row(14), row(5));
    sortable?.opts.onEnd({ item: row(14) });
    carrier().insertBefore(row(5), row(14));
    assert.equal(reorders().length, 1, 'je Kategorie nur eine Anfrage gleichzeitig');
    held.shift()?.();
    await settle();
    assert.equal(reorders().length, 2, 'die vorgemerkte Nachfolge geht los');
    assert.deepEqual(reorders()[1], { category: 'Backwaren', order: [5, 14] }, 'mit dem Stand beim Senden');
    held.shift()?.();
    await settle();
    assert.equal(reorders().length, 2, 'und nur eine, so viele Zuege es auch waren');

    // An die Liste gebunden: der Fehler einer nicht mehr offenen Liste bleibt still.
    key(5, 'ArrowDown');
    assert.equal(reorders().length, 3);
    await page.tap('[data-action="switch-list"][data-id="2"]');
    await until(() => c.querySelector('.swipe-row[data-swipe-id="9"]'), 'Liste 2 steht');
    fail = true;
    const before = errors();
    held.shift()?.();
    await settle();
    assert.equal(errors(), before, 'kein Toast fuer eine Liste, die nicht mehr offen ist');
    assert.ok(c.querySelector('.swipe-row[data-swipe-id="9"]'), 'die sichtbare Liste bleibt die gewaehlte');
    assert.equal(sent(page.bodies, 'PATCH', '/shopping/2/items/reorder').length, 0, 'nichts geht an die neue Liste');

    // Rollback: ein Fehler der offenen Liste baut sie aus dem unveraenderten Stand neu.
    await page.tap('[data-action="switch-list"][data-id="1"]');
    await until(() => order().length === 2, 'Liste 1 steht wieder');
    assert.deepEqual(order(), [5, 14]);
    key(5, 'ArrowDown');
    assert.deepEqual(order(), [14, 5]);
    held.shift()?.();
    await until(() => errors() === before + 1, 'der Fehler kommt an');
    await until(() => order()[0] === 5, 'die Liste baut neu');
    assert.equal(errors(), before + 1, 'der Fehler wird gemeldet');
    assert.deepEqual(order(), [5, 14], 'und die Liste steht wieder wie der Stand');
  });
});

// --------------------------------------------------------------------------
// Geplanter Laden (#2825): Leiste, Dialog und Schnellfeld auf der gezeichneten Seite
// --------------------------------------------------------------------------

const LAEDEN = { '/shopping/stores': { data: [{ id: 10, name: 'Bäcker' }, { id: 20, name: 'Markt' }] } };
const BEIM_BAECKER = itemRow({ id: 5, name: 'Brot', category: 'Backwaren', planned_store_id: 10, price_cents: 200 });
const AM_MARKT = itemRow({ id: 6, name: 'Milch', category: 'Milchprodukte', planned_store_id: 20, price_cents: 300 });

/** Die Ids der gezeichneten Zeilen. @param {any} c */
const rowIds = (c) => [...c.querySelectorAll('.shopping-item[data-item-id]')].map((/** @type {any} */ el) => Number(el.getAttribute('data-item-id'))).sort();

test('Laden-Filter (#2825): zeigt nur dessen Zeilen und Summe, plant neue Artikel dafuer und oeffnet sich fuer einen Treffer', async () => {
  await withShopping({
    items: [BEIM_BAECKER, AM_MARKT, SALZ],
    answers: LAEDEN,
    write: (m, path, body) => (m === 'POST' ? { data: itemRow({ id: 30, .../** @type {any} */ (body) }) } : { data: { ...SALZ, .../** @type {any} */ (body) } }),
  }, async (page) => {
    const c = page.container;
    const total = () => String(c.querySelector('[data-summary="total"]')?.textContent);
    assert.match(total(), /5[.,]00/);
    await page.tap('[data-shop-filter="10"]');
    assert.deepEqual(rowIds(c), [5]);
    assert.match(total(), /2[.,]00/, 'die Summe folgt dem Filter');

    const input = /** @type {any} */ (c.querySelector('#item-name-input'));
    input.value = 'Brezel';
    submit(c.querySelector('#quick-add-form'));
    await page.quiet();
    assert.equal(/** @type {any} */ (sent(page.bodies, 'POST', '/shopping/1/items')[0]).planned_store_id, 10);

    input.value = 'Salz';
    submit(c.querySelector('#quick-add-form'));
    await page.quiet();
    assert.equal(/** @type {any} */ (sent(page.bodies, 'PATCH', '/shopping/items/7')[0]).planned_store_id, 10, 'ein zurueckgeholter Artikel ohne Plan bekommt den des Filters');

    page.shop.revealHighlightedItem(c, 6);
    assert.ok(rowIds(c).includes(6), 'der Treffer steht trotz Filter');
  });
});

test('Nach Laden (#2825): der Umschalter gruppiert, der Dialog haelt Plan und Kaufladen getrennt und sortiert neu', async () => {
  await withShopping({
    items: [BEIM_BAECKER, AM_MARKT],
    answers: LAEDEN,
    write: (m, path, body) => (m === 'PATCH' ? { data: { ...AM_MARKT, .../** @type {any} */ (body) } } : { data: {} }),
  }, async (page) => {
    const c = page.container;
    const groupOf = () => c.querySelector('.shopping-item[data-item-id="6"]')?.closest('.list-group')?.getAttribute('data-shop-group');
    /** @type {any[]} */
    const sortables = [];
    /** @type {any} */ (globalThis).__sortableCalls = sortables;
    await page.tap('[data-group-mode="shop"]');
    delete (/** @type {any} */ (globalThis).__sortableCalls);
    assert.equal(sortables.length, 0, 'keine Laden-Gruppe wird ziehbar');
    assert.equal(groupOf(), 'store:20');
    assert.ok(c.querySelector('.item-shop-group .list-row__drag')?.hasAttribute('disabled'), 'in der Laden-Ansicht wird nicht gezogen');
    await page.tap('[data-shop-toggle="store:20"]');
    assert.equal(c.querySelector('[data-shop-toggle="store:20"]')?.getAttribute('aria-expanded'), 'false');

    page.menu('shopping-item-menu-6');
    await page.tap('#shopping-item-menu-6 [data-action="item-details"]');
    const { panel } = await page.openDialog((p) => {
      /** @type {any} */ (p.querySelector('#item-details-planned-store')).value = 'bäcker';
      /** @type {any} */ (p.querySelector('#item-details-store')).value = 'Markt';
    });
    submit(panel.querySelector('#item-details-form'));
    await page.quiet();
    const body = /** @type {any} */ (sent(page.bodies, 'PATCH', '/shopping/items/6').at(-1));
    assert.equal(body.planned_store_id, 10);
    assert.equal(body.store_id, 20);
    assert.equal(groupOf(), 'store:10', 'die Zeile steht bei ihrem neuen Laden');
  });
});

test('Laeden (#2825): kennt das Geraet einen Laden nicht, laesst Speichern und Zurueckholen Plan und Kaufladen stehen', async () => {
  const FREMD = itemRow({ id: 6, name: 'Milch', category: 'Milchprodukte', planned_store_id: 77, store_id: 78 });
  const FREMD_AB = { ...SALZ, planned_store_id: 77 };
  await withShopping({
    items: [BEIM_BAECKER, FREMD, FREMD_AB],
    answers: LAEDEN,
    write: (m, path, body) => ({ data: { ...(path.endsWith('/7') ? FREMD_AB : FREMD), .../** @type {any} */ (body) } }),
  }, async (page) => {
    const c = page.container;
    page.menu('shopping-item-menu-6');
    await page.tap('#shopping-item-menu-6 [data-action="item-details"]');
    const { panel } = await page.openDialog((p) => { /** @type {any} */ (p.querySelector('#item-details-qty')).value = '2'; });
    submit(panel.querySelector('#item-details-form'));
    await page.quiet();
    const body = /** @type {any} */ (sent(page.bodies, 'PATCH', '/shopping/items/6').at(-1));
    assert.equal(body.quantity, '2');
    assert.ok(!('planned_store_id' in body), 'der unbekannte Plan wird nicht geleert');
    assert.ok(!('store_id' in body), 'der unbekannte Kaufladen auch nicht');

    await page.tap('[data-shop-filter="10"]');
    /** @type {any} */ (c.querySelector('#item-name-input')).value = 'Salz';
    submit(c.querySelector('#quick-add-form'));
    await page.quiet();
    const back = /** @type {any} */ (sent(page.bodies, 'PATCH', '/shopping/items/7')[0]);
    assert.ok(back, 'Reichweite: Salz kommt zurueck');
    assert.ok(!('planned_store_id' in back), 'der Filter ueberschreibt keinen Plan, den er nicht kennt');
  });
});

test('Laden-Filter (#2825): ein zurueckgeholter Artikel ohne Laden steht sofort in der gefilterten Liste', async () => {
  await withShopping({
    items: [BEIM_BAECKER, AM_MARKT, SALZ],
    answers: LAEDEN,
    write: (m, path, body) => ({ data: { ...SALZ, .../** @type {any} */ (body) } }),
  }, async (page) => {
    const c = page.container;
    await page.tap('[data-shop-filter="10"]');
    assert.deepEqual(rowIds(c), [5], 'Reichweite: der Filter blendet Salz aus');
    /** @type {any} */ (c.querySelector('#item-name-input')).value = 'Salz';
    submit(c.querySelector('#quick-add-form'));
    await page.quiet();
    assert.deepEqual(rowIds(c), [5, 7]);
  });
});

test('Laeden (#2825): ein Laden, den ein anderes Geraet auf einer anderen Liste vergab, ist nach dem Listenwechsel da', async () => {
  const stores = [{ id: 10, name: 'Bäcker' }];
  await withShopping({
    lists: [listRow(), listRow({ id: 2, name: 'Baumarkt' })],
    items: [BEIM_BAECKER, itemRow({ id: 8, list_id: 2, name: 'Schrauben', planned_store_id: 30 })],
    answers: { '/shopping/stores': () => ({ data: structuredClone(stores) }) },
  }, async (page) => {
    const c = page.container;
    const asked = () => page.asked.filter((/** @type {string} */ p) => p === '/shopping/stores').length;
    stores.push({ id: 30, name: 'Eisenwaren' });
    const before = asked();
    await page.shop.switchList(2, c);
    await page.quiet();
    assert.ok(c.querySelector('[data-shop-filter="30"]'), 'der Laden hat seinen Filter');
    assert.match(String(c.querySelector('.shopping-item[data-item-id="8"]')?.textContent), /Eisenwaren/, 'die Zeile nennt ihn');
    await page.tap('[data-group-mode="shop"]');
    assert.equal(c.querySelector('.shopping-item[data-item-id="8"]')?.closest('.list-group')?.getAttribute('data-shop-group'), 'store:30');
    assert.equal(asked(), before + 1, 'einmal nachgefragt');

    await page.shop.switchList(1, c);
    await page.quiet();
    assert.equal(asked(), before + 1, 'bekannte Laeden kosten keine Anfrage');
  });
});

test('Laeden (#2825): meldet der Feed einen Artikel mit neuem Laden, laedt die offene Liste die Laeden genau einmal nach', async () => {
  const stores = [{ id: 10, name: 'Bäcker' }];
  /** @type {any[]} */
  const items = [{ ...BEIM_BAECKER }];
  await withShopping({ items, answers: { '/shopping/stores': () => ({ data: structuredClone(stores) }) } }, async (page) => {
    const c = page.container;
    const asked = () => page.asked.filter((/** @type {string} */ p) => p === '/shopping/stores').length;
    stores.push({ id: 30, name: 'Eisenwaren' });
    items[0].planned_store_id = 30;
    const before = asked();
    await page.shop.refreshFromFeed(c, 1, new AbortController().signal);
    assert.ok(c.querySelector('[data-shop-filter="30"]'));
    assert.equal(asked(), before + 1);

    // Der Laden faellt anderswo weg: der Plan geht, und die Auswahl vergisst ihn.
    stores.pop();
    items[0].planned_store_id = null;
    await page.shop.refreshFromFeed(c, 1, new AbortController().signal);
    assert.deepEqual(page.state.stores.map((/** @type {any} */ st) => st.id), [10]);
  });
});

test('Listenwechsel (#2825): die Zeilen warten nicht auf die Laeden, und eine gescheiterte Ladenanfrage holt der Feed nach', async () => {
  const stores = [{ id: 10, name: 'Bäcker' }];
  /** @type {null | Promise<void>} */
  let hold = null;
  let fails = false;
  await withShopping({
    lists: [listRow(), listRow({ id: 2, name: 'Baumarkt' })],
    items: [BEIM_BAECKER, itemRow({ id: 8, list_id: 2, name: 'Schrauben', planned_store_id: 30 })],
    answers: { '/shopping/stores': async () => {
      await hold;
      if (fails) throw new Error('kein Netz');
      return { data: structuredClone(stores) };
    } },
  }, async (page) => {
    const c = page.container;
    stores.push({ id: 30, name: 'Eisenwaren' });
    /** @type {() => void} */
    let release = () => {};
    hold = new Promise((resolve) => { release = resolve; });
    fails = true;
    page.shop.switchList(2, c);
    await until(() => rowIds(c).includes(8), 'die Zeilen stehen, bevor die Laeden antworten');
    release();
    await page.quiet();
    assert.ok(!c.querySelector('[data-shop-filter="30"]'), 'Reichweite: die Ladenanfrage ist gescheitert');

    fails = false;
    await page.shop.refreshFromFeed(c, 2, new AbortController().signal);
    assert.ok(c.querySelector('[data-shop-filter="30"]'), 'der Laden steht, obwohl sich kein Artikel bewegt hat');
    assert.match(String(c.querySelector('.shopping-item[data-item-id="8"]')?.textContent), /Eisenwaren/);
  });
});

test('Liste loeschen (#2825): das Rueckgaengig wartet nicht auf die Laeden der Nachbarliste', async () => {
  /** @type {null | Promise<void>} */
  let hold = null;
  await withShopping({
    lists: [listRow(), listRow({ id: 2, name: 'Baumarkt' })],
    items: [BEIM_BAECKER, itemRow({ id: 8, list_id: 2, name: 'Schrauben', planned_store_id: 30 })],
    answers: { '/shopping/stores': async () => { await hold; return { data: [{ id: 10, name: 'Bäcker' }] }; } },
  }, async (page) => {
    /** @type {() => void} */
    let release = () => {};
    hold = new Promise((resolve) => { release = resolve; });
    try {
      await page.tap('[data-action="delete-list"]');
      await until(() => rowIds(page.container).includes(8), 'die Nachbarliste steht');
      await until(() => page.undos.length === 1, 'das Loeschen ist vorgemerkt, bevor die Laeden antworten');
    } finally {
      release();
    }
  });
});

test('Listenwechsel: ein ueberholter Wechsel nimmt dem juengeren die Fehlerkarte nicht weg', async () => {
  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((resolve) => { release = () => resolve(undefined); });
  let broken = false;
  await withShopping({
    lists: [listRow(), listRow({ id: 2, name: 'Baumarkt' })],
    answers: {
      '/shopping/1/items': () => { if (broken) throw new Error('kein Netz'); return { data: [{ ...BEIM_BAECKER }], list: listRow(), categories: [], version: 1 }; },
      '/shopping/2/items': async () => { await held; return { data: [], list: listRow({ id: 2 }), categories: [], version: 1 }; },
    },
  }, async (page) => {
    const c = page.container;
    const slow = page.shop.switchList(2, c);
    broken = true;
    await page.shop.switchList(1, c);
    assert.ok(page.state.itemsError, 'Reichweite: der juengere Wechsel ist gescheitert');
    release();
    await slow;
    assert.ok(page.state.itemsError, 'der Fehler steht noch');
  });
});

test('Laeden (#2825): ein geleertes Ladenfeld nimmt den Plan weg', async () => {
  await withShopping({
    items: [BEIM_BAECKER],
    answers: LAEDEN,
    write: (m, path, body) => ({ data: { ...BEIM_BAECKER, .../** @type {any} */ (body) } }),
  }, async (page) => {
    page.menu('shopping-item-menu-5');
    await page.tap('#shopping-item-menu-5 [data-action="item-details"]');
    const { panel } = await page.openDialog((p) => { /** @type {any} */ (p.querySelector('#item-details-planned-store')).value = ''; });
    submit(panel.querySelector('#item-details-form'));
    await page.quiet();
    const body = /** @type {any} */ (sent(page.bodies, 'PATCH', '/shopping/items/5').at(-1));
    assert.equal(body.planned_store_id, null);
  });
});

test('R22-F F2.1: ein Suchtreffer kommt an, auch wenn seine Zeile noch nicht gezeichnet ist', async () => {
  const { beginRowFill } = await import('../public/utils/row-fill.ts');
  await withShopping({}, async ({ doc, shop }) => {
    const page = doc.createElement('div');
    page.insertAdjacentHTML('beforeend', '<div id="items-list"></div>');
    doc.body.append(page);
    const list = /** @type {any} */ (page.querySelector('#items-list'));
    const fill = beginRowFill(list);
    list.insertAdjacentHTML('beforeend', fill.rows([40, 41], (id) => `<div class="shopping-item" data-item-id="${id}"></div>`));
    fill.start();
    assert.equal(list.querySelector('.shopping-item'), null, 'Vorbedingung: noch Platzhalter');
    shop.revealHighlightedItem(page, 41);
    assert.ok(list.querySelector('.shopping-item[data-item-id="41"]'), 'die Zeile steht, bevor nach ihr gesucht wird');
    page.remove();
  });
});
