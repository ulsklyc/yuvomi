/**
 * Tests: das Inventar als Programm - Liste und Detail am geteilten Baustein,
 *        Chips und Adresse, Kurzzeile und Fristen-Filter, Loeschen, Formular.
 * Module: public/pages/inventory/ (render() und seine Teile)
 *
 * Die Faelle zeichnen die echte Seite (test/inventory-harness.js) mit dem
 * echten Baustein utils/master-detail.ts und messen, was dort steht, was ein
 * Tipp oeffnet, welche Adresse entsteht und wann die Liste neu steht. Bis
 * Inventar PR 3 hielten test-inventory-list-detail.js und
 * test-inventory-warranty-status.js dieselben Zusagen als Schreibweise des
 * Quelltexts (inventorySource()). Was der Golden Master
 * (test/page-golden/inventory.js) gezeichnet und mit seinen berechneten
 * Stilen festhaelt - die Felder der Dialoge, der Fristen-Chip mit seinem Stil
 * aus den global geladenen Blaettern -, steht hier nicht noch einmal.
 *
 * Was inventory.css zusagt, rechnet test/css-cascade.js am gezeichneten
 * Element aus; bis PR 3 las test-inventory-list-detail.js die Regeln als
 * Schreibweise.
 *
 * Ausfuehren: npm run test:inventory-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withInventory, itemRow, ITEMS, settle } from './inventory-harness.js';
import { inLitDocument, litDocument, markupOf } from './lit-markup.js';
import { parseHtml, select } from './fake-dom.js';
import { sheet, token, px, DESKTOP, PHONE } from './css-cascade.js';

const css = sheet('inventory.css');

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

/**
 * Das erste Element, das `selector` in `root` trifft - Pflicht.
 * @param {{ querySelector(sel: string): any }} root @param {string} selector
 */
function one(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `nichts gefunden: ${selector}`);
  return el;
}

/** Ein Versprechen, das der Fall selbst einloest. */
function deferred() {
  /** @type {(value: unknown) => void} */
  let resolve = () => {};
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

/** Die IDs der Zeilen, die in der Liste stehen. @param {FakeEl} container */
const rowIds = (container) => [...container.querySelectorAll('#inventory-list .list-row')].map((row) => row.getAttribute('data-id'));

/** Ein Gegenstand mit einer laengst ueberfaelligen Frist: zaehlt unabhaengig vom Kalender. */
const OVERDUE = itemRow({ id: 5, name: 'Heizung', category: 'vehicles', category_name: 'Fahrzeuge', tracked_dates: [{ id: 1, label: 'Wartung', date: '2020-01-01' }] });

// ---------------------------------------------------------------------------
// Der Baustein Liste + Detail (utils/master-detail.ts)
// ---------------------------------------------------------------------------

// Critique R22 (aus S1): die globale Suche fuehrt mit `/inventory?open=<id>`
// ins Inventar; unter der Schwelle blieb der Treffer zu.
test('`?open=` oeffnet am Telefon das Blatt des Gegenstands', async () => {
  await withInventory({ split: false, search: '?open=7' }, ({ sheets }) => {
    assert.deepEqual(sheets.map((s) => s.title), ['Auto'], 'das Blatt des verlinkten Gegenstands geht auf');
    assert.equal(sheets[0].pane, undefined, 'als Blatt, nicht in der Spalte');
    assert.equal(sheets[0].rowLayout, 'inline', 'R19: Label und Wert in einer Zeile (die Regel dazu: test:control-cascade)');
  });
});

// openItemDetail() laedt erst den Verlauf. Wurde das Fenster dazwischen breit,
// legte sich sonst das alte Blatt ueber die Spalte.
test('unter der Schwelle: das Blatt geht nach dem Laden nur auf, solange das Signal des Bausteins steht', async () => {
  for (const widen of [false, true]) {
    const history = deferred();
    await withInventory({ split: false, search: '?open=7', answers: { '/inventory/items/7/history': () => history.promise } }, async (page) => {
      assert.deepEqual(page.sheets, [], 'vor der Antwort steht noch kein Blatt');
      if (widen) await page.resize(true);
      history.resolve({ data: { timeline: [] } });
      await settle(20);
      const narrowSheets = /** @type {any[]} */ (page.sheets).filter((s) => s.pane === undefined);
      assert.equal(narrowSheets.length, widen ? 0 : 1, widen ? 'breiter gezogen: das ueberholte Blatt bleibt zu' : 'schmal geblieben: das Blatt geht auf');
    });
  }
});

// Unter der Schwelle merkt sich der Baustein die ID. Wird das Fenster breiter,
// malt er das Detail - links muss dann die Zeile stehen (eine Suche vom
// Telefon kann sie verbergen), sonst raeumt der naechste Neuaufbau Auswahl
// und Adresse ab.
test('breiter gezogen mit `?open=` aus dem Telefon: die Suche faellt, die Zeile steht in der Liste', async () => {
  await withInventory({ split: false, search: '?open=7', query: 'fern' }, async (page) => {
    assert.ok(!rowIds(page.container).includes('7'), 'die Suche verbirgt die Zeile (sonst maesse der Fall nichts)');
    await page.resize(true);
    assert.equal(page.state.query, '', 'die Suche faellt weg');
    assert.ok(rowIds(page.container).includes('7'), 'die Zeile des Gegenstands steht da');
  });
});

// R17 (E3): ein Chip ist ein Filter derselben Seite. Ohne `mdAddress` hielte
// der Baustein `?category=` fuer eine fremde Adresse, und der Router zeichnete
// bei jedem Zurueck die ganze Seite neu.
test('E3: der Baustein liest die Auswahl neben dem Chip - Zurueck/Vor bleibt eine Geste derselben Seite', async () => {
  const { handleMasterDetailPopstate } = await import('../public/utils/master-detail.ts');
  await withInventory({}, async (page) => {
    await page.tap('#inventory-filters [data-category="vehicles"]');
    assert.equal(location.search, '?category=vehicles&open=7', 'die Auswahl steht neben dem Chip');
    assert.equal(handleMasterDetailPopstate(), true, 'der Baustein verbraucht die Geste, statt die Seite neu zeichnen zu lassen');
  });
});

// ---------------------------------------------------------------------------
// Eine Liste, die Kategorie ist ein Filter (Critique R17, E3)
// ---------------------------------------------------------------------------

test('E3: keine Ebenen mehr - keine Kategoriezeile, kein Rueckweg, auch nicht unter einem Chip', async () => {
  await withInventory({}, async (page) => {
    for (const stand of ['Alle', 'Chip']) {
      if (stand === 'Chip') await page.tap('#inventory-filters [data-category="electronics"]');
      for (const selector of ['[data-action="open-category"]', '.inventory-toolbar__back', '[data-inventory-level]']) {
        assert.equal(page.container.querySelector(selector), null, `${stand}: ${selector} gibt es nicht mehr`);
      }
      assert.ok(rowIds(page.container).length > 0, `${stand}: Gegenstaende stehen auf der Wurzel`);
    }
  });
});

test('E3: die Chips - „Alle" zuerst mit seinem Zustand, dann nur Kategorien mit Bestand und ihrer Anzahl', async () => {
  await withInventory({}, async (page) => {
    const host = one(page.container, '#inventory-filters');
    const chips = () => [...host.querySelectorAll('button')].map((b) => ({
      key: b.getAttribute('data-category'), pressed: b.getAttribute('aria-pressed'), count: b.querySelector('.filter-chip__count')?.textContent,
      shared: b.classList.contains('filter-chip') && b.classList.contains('filter-chip--sm'), active: b.classList.contains('filter-chip--active'),
    }));
    assert.deepEqual(chips(), [
      { key: '', pressed: 'true', count: '3', shared: true, active: true },
      { key: 'electronics', pressed: 'false', count: '2', shared: true, active: false },
      { key: 'vehicles', pressed: 'false', count: '1', shared: true, active: false },
    ], 'der geteilte Chip (styles/filter-chip.css); die leere Kategorie „Sport" bekommt keinen');
    await page.tap('#inventory-filters [data-category="vehicles"]');
    assert.deepEqual(chips().map((c) => [c.key, c.pressed, c.active]), [['', 'false', false], ['electronics', 'false', false], ['vehicles', 'true', true]]);
    await page.tap('#inventory-filters [data-category=""]');
    assert.equal(page.state.activeCategory, null, '„Alle" nimmt den Chip zurueck');
  });
});

// R23 S11 (optimize): versteckt geladen erschien die Chipreihe mit den Daten
// und schob Liste und Detail um ihre Hoehe nach unten (1440x900, 4x CPU:
// Layout-Shift 0,035). Sie haelt ihren Platz, bis die Chips entschieden sind.
test('R23: die Kategorie-Reihe haelt ihren Platz, bis die Daten da sind', async () => {
  const space3 = px(token('--space-3'));
  await withInventory({ hold: true }, ({ container }) => {
    const host = one(container, '#inventory-filters');
    assert.ok(host.hasAttribute('data-pending'), 'vor den Daten: wartend');
    assert.equal(host.hidden, false, 'nicht versteckt starten');
    const env = { ...DESKTOP, viewportHeight: 900 };
    assert.equal(px(css.value(host, 'min-block-size', { env })), px(token('--target-md')) + 2 * space3, 'eine Chiphoehe plus Polster');
  });
  for (const [items, hidden] of /** @type {Array<[Record<string, unknown>[], boolean]>} */ ([[ITEMS, false], [[], true]])) {
    await withInventory({ items }, ({ container }) => {
      const host = one(container, '#inventory-filters');
      assert.equal(host.hasAttribute('data-pending'), false, `${items.length} Gegenstaende: entschieden`);
      assert.equal(host.hidden, hidden, hidden ? 'ohne Gegenstand keine Chips, keine Reihe' : 'mit Chips steht die Reihe');
      // Critique 2026-10-16 (D4): Abstand oben UND unten zur Kurzzeile.
      for (const side of ['start', 'end']) {
        assert.equal(px(css.value(host, `padding-block-${side}`, { env: PHONE })), space3, `padding-block-${side}`);
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Kurzzeile und Fristen-Filter (R22, R24 E2)
// ---------------------------------------------------------------------------

test('R24 E2: eine Kurzzeile in jeder Breite, keine Kacheln; ohne Frist kein Filterknopf', async () => {
  await withInventory({}, ({ container }) => {
    const list = one(container, '#inventory-list');
    one(list, ':scope > .budget-glance.budget-glance--everywhere');
    assert.equal(list.querySelector('.metric-grid, .metric-card'), null, 'keine Kacheln mehr');
    assert.equal(list.querySelector('[data-action="toggle-attention-filter"]'), null, 'null Fristen sind kein Knopf');
  });
});

test('R22: mit Frist ein Filterchip, der genau diese Gegenstaende zeigt - und stehen bleibt, solange er gilt', async () => {
  await withInventory({ items: [...ITEMS, OVERDUE] }, async (page) => {
    const chip = () => page.container.querySelector('[data-action="toggle-attention-filter"]');
    const off = one(page.container, '.inventory-attention [data-action="toggle-attention-filter"]');
    assert.ok(off.classList.contains('filter-chip') && off.classList.contains('filter-chip--sm'), 'der geteilte Chip');
    assert.equal(off.getAttribute('aria-pressed'), 'false');
    assert.equal(off.classList.contains('filter-chip--active'), false);
    assert.equal(one(off, '.filter-chip__count').textContent, '1');
    await page.tap('[data-action="toggle-attention-filter"]');
    assert.equal(chip()?.getAttribute('aria-pressed'), 'true');
    assert.equal(chip()?.classList.contains('filter-chip--active'), true);
    assert.deepEqual(rowIds(page.container), ['5'], 'genau der Gegenstand mit Frist');
    // Ohne Frist, aber mit stehendem Filter: der Knopf bleibt, sonst kaeme
    // niemand mehr aus dem leeren Filter heraus.
    await page.inventory.removeItem(page.state.items.find((/** @type {any} */ i) => i.id === 5));
    await settle(20);
    assert.ok(chip(), 'der gesetzte Filter behaelt seinen Knopf');
    assert.equal(one(/** @type {any} */ (chip()), '.filter-chip__count').textContent, '0');
  });
});

// R24 (E2, vorher A8 P1-2): Kurzzeile und Fristen-Chip stehen auf dem Lesemass der Gruppen.
test('R24 E2: Kurzzeile und Fristen-Chip auf dem Lesemass der Seite', async () => {
  await withInventory({ items: [...ITEMS, OVERDUE] }, ({ container }) => {
    const env = { ...DESKTOP, containers: { 'module-surface': 1100 } };
    for (const selector of ['.budget-glance', '.inventory-attention']) {
      const el = one(container, `#inventory-list > ${selector}`);
      const measure = css.value(el, '--page-measure', { env }) ?? token('--layout-reading');
      assert.equal(css.value(el, 'max-width', { env }), measure, `${selector}: das Lesemass`);
    }
  });
});

// ---------------------------------------------------------------------------
// Loeschen (R17, R23 D6)
// ---------------------------------------------------------------------------

// Die Rueckfrage gibt ihren Marker per `history.back()` zurueck, und das kommt
// erst nach ihrem Ausblenden an. Schrieb der Listenaufbau vorher, landete
// `?open=` ohne den geloeschten Gegenstand auf dem MARKER-Eintrag, und das
// `back()` trug die alte Adresse wieder herein.
test('R17: nach dem Loeschen steht die Liste erst neu, wenn die History den Marker zurueck hat', async () => {
  const overlays = await import('../public/utils/overlay-history.ts');
  await withInventory({}, async (page) => {
    const token = overlays.pushOverlay(() => true);
    await settle(10);
    const removing = page.inventory.removeItem(page.state.items.find((/** @type {any} */ i) => i.id === 8));
    await settle(20);
    assert.ok(rowIds(page.container).includes('8'), 'solange der Dialog seinen Marker haelt, bleibt die Liste stehen');
    overlays.dropOverlay(token);
    await settle(10);
    assert.ok(rowIds(page.container).includes('8'), 'auch waehrend sein `back()` unterwegs ist');
    await overlays.handleBackNavigation();
    await removing;
    await settle(10);
    assert.ok(!rowIds(page.container).includes('8'), 'erst danach steht die Liste ohne den Gegenstand');
  });
});

// ---------------------------------------------------------------------------
// Das Formular (Critique 2026-10-16 D4, R22)
// ---------------------------------------------------------------------------

// Der Inventar-Dialog zeigte bis zu 22 Felder. Vorn stehen Name, Kategorie, Ort
// und Status; Kauf, Garantie, Foto und Dokumente hinter „Weitere Angaben".
test('Inventar-Dialog: Kauf, Garantie, Foto, Dokumente hinter „Weitere Angaben", vorn nur das Noetige', async () => {
  await withInventory({}, ({ inventory }) => {
    const tree = parseHtml(markupOf(inventory.buildItemForm({ mode: 'create' }).view));
    const fold = select(tree, 'details.form-advanced');
    assert.equal(fold.length, 1, 'der Aufklapper steht');
    const inside = (/** @type {string} */ sel) => select(fold[0], sel).length === 1;
    for (const sel of ['#inv-purchase-date', '#inv-purchase-price', '#inv-warranty', '#inv-attachment-category', '#inv-photo', '[data-action="link-booking"]']) {
      assert.ok(inside(sel), `${sel} steht hinter dem Aufklapper`);
    }
    for (const sel of ['#inv-name', '#inv-category', '#inv-location', '#inv-status']) {
      assert.equal(select(tree, sel).length, 1, `${sel} steht im Formular`);
      assert.ok(!inside(sel), `${sel} steht vorn`);
    }
    const summary = select(fold[0], '.form-advanced__summary')[0];
    assert.equal(select(summary, '.form-advanced__label > span')[0]?.textContent, 'modal.moreDetails');
    assert.equal(select(summary, '.form-advanced__hint')[0]?.textContent, 'inventory.moreDetailsHint', 'der Aufklapper nennt, was hinter ihm liegt');
  });
});

// Critique R22 (a4 P3/Klein): angelegt wurde ein "Gegenstand", bearbeitet ein "Artikel".
test('R22: der Gegenstand heisst beim Bearbeiten so wie beim Anlegen - im Dialog und aus der Detailspalte', async () => {
  await withInventory({}, async (page) => {
    page.inventory.openItemModal('create');
    page.inventory.openItemModal('edit', page.state.items[0]);
    assert.deepEqual(page.opened.map((o) => o.title), ['inventory.addItem', 'inventory.editItem']);
    const pane = page.sheets.find((s) => s.pane);
    assert.ok(pane, 'die Spalte zeigt den ersten Gegenstand');
    assert.equal(pane.edit?.title, 'inventory.editItem', 'Bearbeiten aus der Detailspalte');
  });
});

// ---------------------------------------------------------------------------
// Die Zeile (Critique 2026-09-26)
// ---------------------------------------------------------------------------

test('die Inventarzeile zeigt die Frist als sichtbaren Chip statt eines stummen 12px-Icons', async () => {
  await withInventory({}, ({ inventory }) => {
    const row = parseHtml(markupOf(inventory.renderItemRow(OVERDUE)));
    const chip = select(row, '.list-row__main span.doc-badge');
    assert.equal(chip.length, 1, 'derselbe Chip wie in Dokumente');
    assert.ok(chip[0].classList.contains('doc-badge--unavailable'), 'eine ueberfaellige Frist im Gefahr-Ton');
    assert.equal(chip[0].textContent, 'inventory.deadlineChipOverdue{"label":"Wartung"}', 'der Chip nennt die Frist');
    assert.equal(select(row, '[data-lucide="shield-alert"]').length, 0, 'das stumme Icon ist weg');
    assert.equal(select(parseHtml(markupOf(inventory.renderItemRow(itemRow()))), '.doc-badge').length, 0, 'ohne Frist kein Chip');
  });
});

// ---------------------------------------------------------------------------
// inventory.css an der gezeichneten Seite (test/css-cascade.js)
// ---------------------------------------------------------------------------

// Runde 5 (2026-09-26) und R21 S7 (D9): die klebende Detailspalte endet ueber
// der Luft am Fensterrand, gerechnet ab ihrer gemessenen Oberkante; ohne
// Messwert (erster Frame) ab dem Klebestand. Keine feste Hoehe, kein Versatz.
test('die klebende Detailspalte endet ab ihrer gemessenen Oberkante ueber der Luft am Fensterrand', async () => {
  const H = 900;
  const env = { ...DESKTOP, viewportHeight: H, containers: { 'module-surface': 1100 } };
  const space4 = px(token('--space-4'));
  /** @param {string | null} expr */
  const len = (expr) => px(String(expr).replace(/([\d.]+)vh/g, (_, n) => `${(Number(n) * H) / 100}px`));
  await withInventory({}, ({ container }) => {
    const page = one(container, '.inventory-page');
    const detail = one(page, '.split-view__detail');
    assert.equal(css.value(detail, 'position', { env }), 'sticky');
    assert.equal(css.value(detail, 'height', { env }), null, 'keine feste Hoehe: die Spalte folgt ihrem Inhalt');
    assert.equal(px(css.value(detail, 'margin-block-start', { env }) ?? '0'), 0, 'die Spalte beginnt buendig mit der Liste');
    const top = len(css.value(detail, 'top', { env }));
    assert.equal(top + len(css.value(detail, 'max-height', { env })) + space4, H, 'erster Frame: ab dem Klebestand');
    page.setAttribute('style', '--inventory-detail-top: 133px');
    // Eine frische Rechnung je Messung: die Kaskade merkt sich den Wert am Element.
    const measured = len(css.value(detail, 'max-height', { env, state: new Map() }));
    assert.equal(133 + measured + space4, H, 'gemessen: ab der Oberkante unter Kopf und Filterzeile');
    page.setAttribute('style', '--inventory-detail-top: 133px; --shell-tail: 40px');
    assert.equal(133 + len(css.value(detail, 'max-height', { env, state: new Map() })) + space4 + 40, H, 'ueber dem Nachlauf der Shell');
  });
});

test('E3: am Desktop steht die Detailspalte immer - das Inventar verbirgt sie nie', async () => {
  await withInventory({}, ({ container }) => {
    const detail = one(container, '.split-view__detail');
    for (const width of [1024, 1280, 1920]) {
      const env = { ...DESKTOP, viewport: width, containers: { 'module-surface': width - 240 } };
      assert.notEqual(css.value(detail, 'display', { env }), 'none', `${width}px`);
    }
  });
});

test('E3: das Detail setzt kurze Angaben zweispaltig, wenn die SPALTE es traegt', async () => {
  let paneHtml = '';
  await withInventory({}, async ({ inventory }) => {
    const { bodyMarkup } = await import('../public/components/detail-view/rows.ts');
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
    Object.defineProperty(globalThis, 'HTMLElement', { value: litDocument.createElement('div').constructor, configurable: true, writable: true });
    try {
      const item = { ...itemRow(), notes: 'Ecke links' };
      const sections = inLitDocument(() => inventory.renderItemDetail(item, { timeline: [] }, () => {}, false));
      paneHtml = markupOf(bodyMarkup({ rowLayout: 'inline', sections }));
    } finally {
      if (saved) Object.defineProperty(globalThis, 'HTMLElement', saved); else delete /** @type {any} */ (globalThis).HTMLElement;
    }
  });
  const tree = parseHtml(`<div class="inventory-page">${paneHtml}</div>`);
  const rows = select(tree, '.detail-group__rows')[0];
  assert.ok(rows, 'die Leseansicht zeichnet Gruppen');
  const wide = { ...DESKTOP, containers: { 'detail-pane': 800 } };
  const narrow = { ...DESKTOP, containers: { 'detail-pane': 300 } };
  assert.equal(css.value(rows, 'grid-template-columns', { env: wide }), 'repeat(2, minmax(0, 1fr))', 'die breite Spalte traegt zwei');
  assert.notEqual(css.value(rows, 'grid-template-columns', { env: narrow, state: new Map() }), 'repeat(2, minmax(0, 1fr))', 'die schmale nicht (gefragt wird die Spalte, nicht das Fenster)');
  const multiline = select(tree, '.detail-group__rows > .detail-row--multiline')[0];
  assert.ok(multiline, 'eine mehrzeilige Angabe steht in einer Gruppe');
  assert.equal(css.value(multiline, 'grid-column-start', { env: wide }), '1', 'sie nimmt beide Spalten');
  assert.equal(css.value(multiline, 'grid-column-end', { env: wide }), '-1');
  // Die eigene Regel fuer einen Knoten statt eines kurzen Werts (F4.2) fragt
  // `:has(> .detail-row__text > .detail-row__value:not(span))` - mehrstufig,
  // das rechnet test/css-cascade.js nicht. Sie haelt der Stil-Master des
  // Golden Master (grid-column-start/-end je Element der Detailspalte).
});

// Betraege aus der Zeit der festen Schrittweite 0,01 passen nicht immer ins Raster ihrer Waehrung: eine
// unbedingte Pruefung sperrte an solchen Gegenstaenden auch Name und Notiz.
test('Kaufpreis: ein Bestand neben dem Raster bleibt unangetastet speicherbar, neu getippt oder gruppiert wird er am Feld abgewiesen', async () => {
  for (const [typed, ok] of /** @type {const} */ ([[null, true], ['7,891', false], ['1.200', false]])) {
    /** @type {string[]} */
    const fields = [];
    const globals = { __reportFieldError: (/** @type {any} */ el) => { fields.push(String(el?.id)); } };
    await withInventory({ items: [itemRow({ purchase_price: 12.345 })], globals }, async (page) => {
      page.inventory.openItemModal('edit', page.state.items[0]);
      const config = page.opened.at(-1);
      page.doc.body.insertAdjacentHTML('beforeend', '<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body"></div></div></div>');
      const panel = /** @type {any} */ (page.doc.querySelector('.modal-panel'));
      config.mount(panel.querySelector('.modal-panel__body'));
      config.onSave(panel);
      const price = panel.querySelector('#inv-purchase-price');
      assert.equal(price.value, '12,345', 'ungerundet im Feld');
      if (typed) price.value = typed;
      const before = page.asked.length;
      panel.querySelector('#inv-save').click();
      await settle(20);
      const put = page.asked.slice(before).filter((/** @type {string} */ a) => /^PUT /.test(a));
      assert.deepEqual([fields, put.length], ok ? [[], 1] : [['inv-purchase-price'], 0], String(typed ?? 'unangetastet'));
    });
  }
});

// Critique R21 S9b: der Kaufpreis stand regulaer und sekundaer - ein Betrag traegt ueberall dasselbe Gewicht.
test('Kaufpreis in der Zeile: semibold und in Textfarbe wie jeder Betrag', async () => {
  await withInventory({ items: [itemRow({ purchase_price: 12.5 })] }, (page) => {
    const price = page.container.querySelector('.inventory-row__value');
    assert.ok(price, 'die Zeile zeigt den Preis');
    for (const env of [PHONE, DESKTOP]) {
      assert.equal(css.value(price, 'font-weight', { env }), token('--font-weight-semibold'));
      assert.ok([null, token('--color-text-primary')].includes(css.value(price, 'color', { env })), 'keine leisere Farbe');
    }
  });
});

// ---------------------------------------------------------------------------
// #3785: a booking of an account in another currency in the booking picker
// ---------------------------------------------------------------------------

test('#3785: the booking picker writes each amount in its currency and takes only a household one as the price', async () => {
  const bookings = [
    { id: 1, title: 'Lens', amount: -100, date: '2026-10-03', account_id: 5 },
    { id: 2, title: 'Bag', amount: -40, date: '2026-10-02', account_id: null },
    { id: 3, title: 'Gone', amount: -7, date: '2026-10-01', account_id: 99 },
  ];
  const answers = {
    '/budget': { data: bookings },
    '/budget/accounts': { data: { accounts: [{ id: 5, currency: 'USD' }] } },
  };
  await withInventory({ answers }, async (page) => {
    page.inventory.openItemModal('create');
    const { mount, onSave } = page.opened[0];
    const panel = page.doc.createElement('div');
    page.doc.body.appendChild(panel);
    mount(panel);
    onSave(panel);
    const price = /** @type {any} */ (panel.querySelector('#inv-purchase-price'));
    const pick = async (/** @type {number} */ id) => {
      /** @type {any} */ (panel.querySelector('[data-action="link-booking"]')).click();
      await settle(20);
      const amounts = panel.querySelectorAll('.inventory-booking-picker__item')
        .map((/** @type {any} */ row) => row.querySelector('.inventory-booking-picker__item-amount')?.textContent ?? '');
      /** @type {any} */ (panel.querySelector(`[data-picker-item="${id}"]`)).click();
      await settle(20);
      return amounts;
    };

    const [usd, household, unknown] = await pick(1);
    assert.match(usd, /100/);
    assert.match(usd, /\$/, 'a dollar booking is not written as euros');
    assert.match(household, /40.*€|€.*40/);
    assert.equal(unknown, '', 'no amount where the currency cannot be told');
    assert.equal(price.value, '', 'a dollar amount is not a price in euros');
    await pick(3);
    assert.equal(price.value, '');
    await pick(2);
    assert.match(price.value, /^40/);
  });
});
