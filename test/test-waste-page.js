/**
 * Tests: die Entsorgung als Programm - Kopf, FAB, Zeilen, Nur-lesen, Dialoge
 *        und was waste.css an der gezeichneten Seite zusagt.
 * Module: public/pages/waste/ (render() und seine Teile),
 *         public/styles/waste.css (ueber die Kaskade am gezeichneten Baum)
 *
 * Die Faelle zeichnen die echte Seite (test/waste-harness.js) und messen, was
 * dort steht, was ein Tipp oeffnet und was er schickt; was ein Stylesheet
 * zusagt, rechnet test/css-cascade.js am gezeichneten Element aus. Bis Muell
 * PR 3 hielten test-waste-ui.js und test-waste-errors.js dieselben Zusagen als
 * Schreibweise des Quelltexts (wasteSource()) und der Regeln.
 *
 * Ausfuehren: npm run test:waste-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withWaste, typeRow, scheduleRow, sourceRow } from './waste-harness.js';
import { sheet, DESKTOP, PHONE } from './css-cascade.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

const css = sheet('waste.css');

// Die Uhr steht auf Mittwoch, 2026-10-07 (WEEKDAY: WE).
const REST = typeRow({ id: 1, name: 'Restmuell', sort_order: 1 });
const BIO = typeRow({ id: 2, name: 'Bio', icon: 'leaf', color: '#16A34A', sort_order: 2 });
const GLAS = typeRow({ id: 3, name: 'Glas', icon: 'wine', color: '#0D9488', sort_order: 3 });
const PAPIER = typeRow({ id: 4, name: 'Papier', icon: 'newspaper', color: '#3B82F6', sort_order: 4 });
/**
 * Die volle Seite: Restmuell mit aktiver Serie und naechster Abholung, Bio
 * ohne alles (steht in der Zeile "Ohne Termin"), Glas nur mit einer
 * Einzelabholung, Papier mit pausierter Serie; eine Datei- und eine URL-Quelle.
 */
const FULL = {
  types: [REST, BIO, GLAS, PAPIER],
  schedules: [scheduleRow({ id: 1, type_id: 1 }), scheduleRow({ id: 4, type_id: 4, weekdays: 'FR', active: 0 })],
  occurrences: [
    { key: '1:2026-10-13', type_id: 1, type_name: 'Restmuell', date_key: '2026-10-13', origins: [{ kind: 'schedule', schedule_id: 1, original_date: null, moved: false }] },
    { key: '3:2026-10-20', type_id: 3, type_name: 'Glas', date_key: '2026-10-20', origins: [{ kind: 'one_off', one_off_id: 7, original_date: null, moved: false }] },
  ],
  sources: [sourceRow({ id: 1 }), sourceRow({ id: 2, kind: 'url', name: 'Stadt' })],
};
/** Nur archivierte Abfallarten: kein Onboarding, aber auch keine aktive Art (#1775). */
const ARCHIVED = { types: [typeRow({ archived: 1 })] };

/**
 * Das erste Element, das `selector` in `root` trifft - Pflicht.
 * @param {FakeEl} root @param {string} selector @returns {FakeEl}
 */
function one(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `Reichweite: ${selector} ist gezeichnet`);
  return /** @type {FakeEl} */ (el);
}

/** @param {FakeEl} root @param {string} selector */
const all = (root, selector) => /** @type {FakeEl[]} */ ([...root.querySelectorAll(selector)]);

/**
 * Was eine Regel an `el` fuer `display` sagt (null: keine). Frisch gerechnet: ohne
 * `state` merkt sich die Kaskade das Ergebnis je Element und Fenster, und die Seite
 * wechselt ihre Zustandsklassen im Lauf eines Falls (Laden, Onboarding).
 * @param {FakeEl} el @param {object} [env]
 */
const display = (el, env = DESKTOP) => css.value(/** @type {any} */ (el), 'display', { env, state: new Map() });

/** Ein Ereignis an `el`, das aufsteigt. @param {FakeEl} el @param {string} type */
const fire = (el, type) => el.dispatchEvent(/** @type {any} */ ({ type, bubbles: true }));

/**
 * Oeffnet ueber `selector` einen Dialog der Seite und zeichnet ihn.
 * @param {Awaited<ReturnType<typeof import('./waste-harness.js').renderWaste>>} page
 * @param {string} selector
 */
async function dialogFrom(page, selector) {
  const before = page.opened.length;
  await page.tap(selector);
  assert.equal(page.opened.length, before + 1, `${selector} oeffnet einen Dialog`);
  return { ...page.openDialog(), title: page.opened.at(-1).title };
}

/** Die gedrueckten Tageschips eines Dialogs. @param {FakeEl} panel */
const pressedDays = (panel) => all(panel, '.waste-weekday-picker [data-weekday]')
  .filter((chip) => chip.getAttribute('aria-pressed') === 'true').map((chip) => chip.dataset.weekday);

// ---------------------------------------------------------------------------
// Kopf, Menue, FAB
// ---------------------------------------------------------------------------

// R23 D14 und R17 E2: ein Werkzeugmenue im Kopf, kein Kopfknopf daneben. Die
// erste Abfallart traegt der FAB, jede weitere steht im Menue - in jeder Breite.
test('Kopf: ein Menue mit fuenf Eintraegen, kein Kopfknopf, kein toolbar-new-btn, der FAB steht', async () => {
  await withWaste(FULL, (page) => {
    const items = all(one(page.container, '#waste-page-menu'), '.popover-menu__item');
    assert.deepEqual(items.map((item) => item.dataset.action),
      ['add-type', 'add-pickup', 'open-import', 'open-url-source', 'open-reminder-settings'], 'genau ein add-type, die uebrigen bleiben im Menue');
    const pickup = /** @type {FakeEl} */ (items.find((item) => item.dataset.action === 'add-pickup'));
    assert.equal(one(pickup, 'i').getAttribute('data-lucide'), 'calendar-plus');
    assert.equal(page.doc.querySelector('#waste-add-type-btn'), null, 'kein Kopfknopf mehr');
    // toolbar-new-btn blendet ab 1024px den FAB aus - und der legt hier eine Abholung bzw. einen Termin an.
    assert.equal(page.doc.querySelector('.toolbar-new-btn'), null);
    const fab = one(page.container, '#waste-fab-new-pickup');
    assert.ok(fab.classList.contains('page-fab'));
    for (const env of [PHONE, DESKTOP]) {
      for (const action of ['add-type', 'add-pickup', 'open-import']) {
        assert.notEqual(display(one(page.container, `#waste-page-menu [data-action="${action}"]`), env), 'none', `${action} steht bei ${env.viewport}px`);
      }
    }
  });
});

test('Onboarding: im Menue fehlen Abfallart und Import - der FAB und der Leerzustand tragen sie (D5)', async () => {
  await withWaste({}, (page) => {
    const pageEl = one(page.container, '.waste-page');
    assert.ok(pageEl.classList.contains('waste-page--onboarding'));
    for (const env of [PHONE, DESKTOP]) {
      for (const action of ['add-type', 'open-import']) {
        assert.equal(display(one(page.container, `#waste-page-menu [data-action="${action}"]`), env), 'none', `${action} bei ${env.viewport}px`);
      }
      assert.notEqual(display(one(page.container, '#waste-page-menu [data-action="open-url-source"]'), env), 'none', 'der Rest bleibt');
    }
    const link = one(page.container, '.waste-onboarding__import');
    assert.ok(link.classList.contains('btn--ghost'), 'der Import ist ein leiser Link');
    assert.equal(link.dataset.action, 'open-import');
  });
});

test('#1775: nur archivierte Arten - kein Onboarding, "Abholung hinzufuegen" faellt aus dem Menue, sein Klick legt eine Art an', async () => {
  await withWaste(ARCHIVED, async (page) => {
    const pageEl = one(page.container, '.waste-page');
    assert.ok(!pageEl.classList.contains('waste-page--onboarding'), 'die Karten muessen bleiben');
    assert.ok(pageEl.classList.contains('waste-page--no-active-type'));
    assert.equal(display(one(page.container, '#waste-page-menu [data-action="add-pickup"]')), 'none');
    const { title } = await dialogFrom(page, '#waste-page-menu [data-action="add-pickup"]');
    assert.equal(title, 'waste.newType');
  });
  await withWaste(FULL, async (page) => {
    const pageEl = one(page.container, '.waste-page');
    assert.ok(!pageEl.classList.contains('waste-page--no-active-type'), 'eine aktive genuegt');
    assert.notEqual(display(one(page.container, '#waste-page-menu [data-action="add-pickup"]')), 'none');
    const { title } = await dialogFrom(page, '#waste-page-menu [data-action="add-pickup"]');
    assert.equal(title, 'waste.newPickup', 'der Eintrag oeffnet den Dialog der Einzelabholung');
  });
});

test('FAB: ohne Abfallart legt er sie an und heisst so, ohne Umleitungs-Toast', async () => {
  /** @type {unknown[]} */
  const toasts = [];
  await withWaste({ yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => toasts.push(args) } }, async (page) => {
    const fab = one(page.container, '#waste-fab-new-pickup');
    assert.equal(fab.getAttribute('aria-label'), 'waste.addType');
    assert.equal(fab.dataset.dockLabel, 'newLabel.wasteType', 'der angedockte Knopf zieht sein Nomen mit');
    const { title } = await dialogFrom(page, '#waste-fab-new-pickup');
    assert.equal(title, 'waste.newType');
    assert.deepEqual(toasts, [], 'kein Toast legt sich ueber das Namensfeld');
  });
  await withWaste(ARCHIVED, async (page) => {
    assert.equal((await dialogFrom(page, '#waste-fab-new-pickup')).title, 'waste.newType', 'nur archivierte: keine Abholung moeglich');
  });
});

test('FAB: mit Abfallart legt er den Termin an und waehlt die Art im Dialog - zuerst die aktive ohne Termin (R17/E2)', async () => {
  await withWaste(FULL, async (page) => {
    const fab = one(page.container, '#waste-fab-new-pickup');
    assert.equal(fab.dataset.dockLabel, 'newLabel.wasteSchedule');
    const { panel, title } = await dialogFrom(page, '#waste-fab-new-pickup');
    assert.equal(title, 'waste.newSchedule');
    const select = one(panel, 'select#wsm-type');
    assert.equal(select.value, '2', 'Bio: die erste aktive Art ohne Termin');
    select.value = '4';
    await page.tap('#wsm-save');
    const [method, path, body] = /** @type {[string, string, any]} */ (page.sent.at(-1));
    assert.deepEqual([method, path], ['POST', '/waste/schedules']);
    assert.equal(body.type_id, 4, 'gespeichert wird die gewaehlte Art');
    assert.equal(body.active, true, 'ein neuer Termin ist aktiv');
  });
});

test('FAB bei `read`: kein Dialog, kein Abruf', async () => {
  await withWaste({ ...FULL, access: 'read' }, async (page) => {
    const asked = page.asked.length;
    await page.tap('#waste-fab-new-pickup');
    assert.deepEqual(page.opened, []);
    assert.equal(page.asked.length, asked);
    assert.deepEqual(page.sent, []);
  });
});

// ---------------------------------------------------------------------------
// Zeilen
// ---------------------------------------------------------------------------

test('Zeilen: jede traegt die Marke waste-row, jeder Koerper die Basisklasse neben --interactive', async () => {
  await withWaste(FULL, (page) => {
    for (const kind of ['occurrence', 'type', 'schedule', 'source']) {
      const rows = all(page.container, `.waste-${kind}-row`);
      assert.ok(rows.length, `Reichweite: ${kind}-Zeilen stehen`);
      for (const row of rows) assert.ok(row.classList.contains('list-row') && row.classList.contains('waste-row'), `${kind}: list-row waste-row`);
    }
    const interactive = all(page.container, '.list-row__main--interactive');
    assert.ok(interactive.length >= 3, 'die schreibbaren Zeilenkoerper stehen');
    for (const main of interactive) assert.ok(main.classList.contains('list-row__main'), `${main.className}: die Basisklasse traegt flex und min-width`);
  });
});

test('"..."-Knoepfe: Abholung, Abfallart und Quelle kuendigen ein Menue an, die Serie hat keinen (R24)', async () => {
  await withWaste(FULL, (page) => {
    const buttons = all(page.container, '.row-action');
    const kinds = new Set(buttons.map((btn) => /** @type {FakeEl} */ (btn.closest('.waste-row')).className.match(/waste-(occurrence|type|source|schedule)-row/)?.[1]));
    assert.deepEqual([...kinds].sort(), ['occurrence', 'source', 'type']);
    for (const btn of buttons) {
      assert.equal(btn.getAttribute('aria-haspopup'), 'menu');
      assert.equal(btn.getAttribute('aria-expanded'), 'false');
    }
  });
});

test('Serie: die Zeile oeffnet den Dialog, Loeschen steht nur in seinem Fuss; ein fremder Loeschknopf loest nichts aus', async () => {
  await withWaste(FULL, async (page) => {
    const edit = await dialogFrom(page, '[data-action="edit-schedule"][data-id="1"]');
    assert.equal(edit.title, 'waste.editSchedule');
    assert.ok(one(edit.panel, '.modal-panel__footer #wsm-delete'), 'Loeschen im Fuss des Bearbeitens');
    const created = await dialogFrom(page, '#waste-fab-new-pickup');
    assert.equal(created.panel.querySelector('#wsm-delete'), null, 'ein neuer Termin hat nichts zu loeschen');
    // Ein Knopf, den die Seite nie zeichnet: der Handler kennt ihn nicht.
    one(page.container, '.waste-type-card[data-type-id="1"]').insertAdjacentHTML('beforeend', '<button data-action="delete-schedule" data-id="1">x</button>');
    const opened = page.opened.length;
    const asked = page.asked.length;
    await page.tap('[data-action="delete-schedule"]');
    assert.equal(page.opened.length, opened);
    assert.equal(page.asked.length, asked);
    assert.deepEqual(page.sent, []);
  });
});

test('Typkarte: die aktive Serie mit Abholung wiederholt keinen Termin, pausiert oder ohne Art-Termin steht eine Zeile darunter', async () => {
  await withWaste(FULL, (page) => {
    const active = one(page.container, '.waste-schedule-row[data-id="1"]');
    assert.equal(active.querySelector('.list-row__meta'), null, 'der Termin steht schon in "Naechste Abholungen"');
    assert.doesNotMatch(active.textContent, /waste\.nextPickupLabel/);
    const paused = one(page.container, '.waste-schedule-row[data-id="4"]');
    assert.ok(one(paused, '.list-row__meta .waste-badge--paused'));
    // Glas hat keine Serie, aber eine anstehende Abholung: die Karte nennt sie (typeWithoutScheduleLine).
    const glas = one(page.container, '.waste-type-card[data-type-id="3"] .waste-schedule-list__empty');
    assert.match(glas.textContent, /^waste\.nextPickupLabel: /);
    assert.doesNotMatch(glas.textContent, /waste\.noSchedulesYet/);
  });
});

/* R24 S13: Hoch/Runter zaehlt und tauscht nur unter den Karten, die stehen -
 * die leere Art (Bio) steht in der Zeile "Ohne Termin" und hat keine Lage. */
test('R24 S13: Hoch/Runter zaehlt nur die stehenden Karten und tauscht nie mit einer Art ohne Termin', async () => {
  await withWaste(FULL, async (page) => {
    const cards = all(page.container, '.waste-type-card[data-type-id]').map((card) => Number(card.dataset.typeId));
    assert.deepEqual(cards, [1, 3, 4], 'Bio steht nicht als Karte');
    /** @param {number} id */
    const moves = (id) => all(page.container, `#waste-type-menu-${id} [data-action^="move-type-"]`).map((item) => item.dataset.action);
    assert.deepEqual(moves(1), ['move-type-down'], 'die erste Karte bietet kein "Nach oben"');
    assert.deepEqual(moves(3), ['move-type-up', 'move-type-down']);
    assert.deepEqual(moves(4), ['move-type-up'], 'die letzte kein "Nach unten"');
    await page.tap('#waste-type-menu-1 [data-action="move-type-down"]');
    assert.deepEqual(page.sent.map(([m, p, b]) => [m, p, /** @type {any} */ (b).sort_order]), [['PUT', '/waste/types/1', 3], ['PUT', '/waste/types/3', 1]],
      'Restmuell tauscht mit Glas, der Karte darunter - nicht mit Bio');
  });
  // Steht die leere Art vorne, ist die erste Karte nicht die erste Art: gezaehlt wird trotzdem ab ihr.
  await withWaste({ ...FULL, types: [{ ...BIO, sort_order: 0 }, REST, GLAS, PAPIER] }, (page) => {
    assert.deepEqual(all(page.container, '#waste-type-menu-1 [data-action^="move-type-"]').map((item) => item.dataset.action), ['move-type-down'],
      'Restmuell ist die erste Karte, auch hinter Bio');
  });
});

// ---------------------------------------------------------------------------
// Nur lesen
// ---------------------------------------------------------------------------

test('Nur lesen: kein Schreib-Weg im Markup - Kopf, Typkarte, Serie, Quelle', async () => {
  await withWaste({ ...FULL, access: 'read' }, (page) => {
    assert.equal(page.container.querySelector('.page-toolbar__actions'), null, 'der Kopf ohne Werkzeugleiste');
    assert.equal(page.container.querySelector('#waste-page-menu'), null);
    assert.equal(page.container.querySelector('.waste-type-row .row-actions'), null);
    assert.equal(page.container.querySelector('.waste-source-row .row-actions'), null);
    const schedule = one(page.container, '.waste-schedule-row[data-id="1"] .list-row__main');
    assert.ok(!schedule.classList.contains('list-row__main--interactive'));
    for (const attr of ['data-action', 'role', 'tabindex']) assert.equal(schedule.getAttribute(attr), null, `die Serie bei read ohne ${attr}`);
    assert.equal(page.container.querySelector('[data-action="edit-type"], [data-action="add-schedule"]'), null);
  });
});

test('Nur lesen: Schreib-Aktionen bleiben am Riegel, open-source geht durch (READ_SAFE_ACTIONS)', async () => {
  await withWaste({ ...FULL, access: 'read' }, async (page) => {
    // Eine veraltete oder wiederbelebte Schaltflaeche findet denselben Riegel.
    one(page.container, '#waste-types-list').insertAdjacentHTML('beforeend', '<button data-action="create-preset-type" data-preset="organic">x</button>');
    await page.tap('[data-action="create-preset-type"]');
    assert.deepEqual(page.sent, [], 'create-preset-type schreibt und steht deshalb nicht auf der Liste');
    await page.tap('[data-action="open-source"][data-id="1"]');
    assert.ok(page.asked.includes('/waste/sources/1'), 'die Quelle oeffnet auch bei read');
  });
  await withWaste({}, async (page) => {
    await page.tap('[data-action="create-preset-type"][data-preset="organic"]');
    assert.equal(page.sent[0]?.[0] + ' ' + page.sent[0]?.[1], 'POST /waste/types', 'mit Schreibrecht legt der Chip an');
  });
});

// ---------------------------------------------------------------------------
// Leerzustaende
// ---------------------------------------------------------------------------

test('Leerzustaende: die Quellen bieten den Import an, das Onboarding Vorlagen und Import - beide nur mit Schreibrecht', async () => {
  const noSources = { types: [REST], schedules: [scheduleRow({ id: 1, type_id: 1 })] };
  await withWaste(noSources, async (page) => {
    // R18: ein Nebenabschnitt spricht kompakt, sein Knopf steht hinter dem Primaerknopf der Seite zurueck.
    const empty = one(page.container, '#waste-sources-list .empty-state');
    assert.ok(empty.classList.contains('empty-state--compact'));
    assert.equal(empty.querySelector('.empty-state__title, .empty-state__icon'), null);
    assert.ok(one(page.container, '#waste-empty-add-source').classList.contains('btn--secondary'));
    const { title } = await dialogFrom(page, '#waste-empty-add-source');
    assert.equal(title, 'waste.importModalTitle');
  });
  await withWaste({ ...noSources, access: 'read' }, (page) => {
    assert.ok(one(page.container, '#waste-sources-list .empty-state'));
    assert.equal(page.container.querySelector('#waste-empty-add-source'), null);
  });
  await withWaste({}, (page) => {
    const block = one(page.container, '.waste-onboarding');
    assert.ok(all(block, '[data-action="create-preset-type"]').length > 0);
    assert.ok(one(block, '[data-action="open-import"]'));
    assert.equal(all(block, '.empty-state').length, 1, 'ein Leerzustand');
    assert.notEqual(one(block, '.empty-state').textContent.indexOf('waste.emptyTypesDescription'), -1, 'mit Satz ueber Vorlagen und Import');
  });
  await withWaste({ access: 'read' }, (page) => {
    const block = one(page.container, '.waste-onboarding');
    assert.equal(block.querySelector('[data-action="create-preset-type"], [data-action="open-import"]'), null);
    assert.equal(all(block, '.empty-state').length, 1);
    assert.equal(one(block, '.empty-state').textContent.indexOf('waste.emptyTypesDescription'), -1, 'read bekommt keinen Satz ueber Vorlagen');
  });
});

// R24 G2-Entsorgung-P3-1: eine Vorlage ist eine Anlegen-Handlung, kein Filter.
test('Onboarding: eine Vorlage ist ein kleiner Sekundaerknopf, ihre Farbe eine Variable, die das Symbol faerbt', async () => {
  await withWaste({}, async (page) => {
    const { __test } = await import('../public/pages/waste/index.ts');
    const chips = all(page.container, '.waste-onboarding__presets [data-action="create-preset-type"]');
    assert.equal(chips.length, __test.TYPE_PRESETS.length);
    for (const chip of chips) {
      const preset = __test.TYPE_PRESETS.find((/** @type {{ key: string }} */ p) => p.key === chip.dataset.preset);
      assert.ok(preset, `Reichweite: ${chip.dataset.preset} ist eine Vorlage`);
      for (const cls of ['btn', 'btn--secondary', 'btn--sm', 'waste-onboarding__preset']) assert.ok(chip.classList.contains(cls), `${chip.dataset.preset}: ${cls}`);
      assert.ok(!chip.classList.contains('filter-chip'), 'keine Filter-Optik fuer eine Anlegen-Handlung');
      assert.equal(one(chip, 'i').getAttribute('style'), null, 'keine Farbe als Inline-Stil am Zeichen');
      // Lucide ersetzt das <i> durch ein <svg>; die Kaskade rechnet die Farbe am Symbol aus.
      chip.insertAdjacentHTML('afterbegin', '<svg class="lucide"></svg>');
      assert.equal(css.value(/** @type {any} */ (one(chip, 'svg')), 'color', { env: DESKTOP, state: new Map() }), preset.color, `${chip.dataset.preset}: das Symbol traegt die Farbe der Vorlage`);
    }
  });
});

// ---------------------------------------------------------------------------
// waste.css an der gezeichneten Seite
// ---------------------------------------------------------------------------

test('Onboarding: Abholungen, Quellen und der Abschnittstitel treten zurueck, ab 65rem ueberspannt die Spalte das Raster (#1771)', async () => {
  await withWaste({}, (page) => {
    for (const selector of ['.waste-upcoming-section', '.waste-sources-section', '.waste-types-section .waste-section-title']) {
      assert.equal(display(one(page.container, selector)), 'none', selector);
    }
    const rail = one(page.container, '.page-columns__rail');
    const span = (/** @type {number} */ width) => css.value(/** @type {any} */ (rail), 'grid-column-start', { env: { ...DESKTOP, containers: { 'module-surface': width } } });
    assert.equal(span(1040), '1', 'ab 65rem: von der ersten Spur');
    assert.equal(css.value(/** @type {any} */ (rail), 'grid-column-end', { env: { ...DESKTOP, containers: { 'module-surface': 1040 } } }), '-1', 'bis zur letzten');
    assert.equal(span(1039), null, 'darunter keine eigene Lage');
  });
  await withWaste(FULL, (page) => {
    for (const selector of ['.waste-upcoming-section', '.waste-sources-section', '.waste-types-section .waste-section-title']) {
      assert.notEqual(display(one(page.container, selector)), 'none', `${selector} steht mit Daten`);
    }
  });
});

// R20: CLS mobil - die Seitenspalte steht waehrend des Ladens nicht da.
test('R20: waehrend des Ladens steht die Seitenspalte nicht da, danach und nach einem Ladefehler schon', async () => {
  /** @type {{ loading: boolean, rail: string | null } | null} */
  let first = null;
  await withWaste({
    ...FULL,
    onFirstRequest(container) {
      const pageEl = one(container, '.waste-page');
      first = { loading: pageEl.classList.contains('waste-page--loading'), rail: display(one(container, '.page-columns__rail'), PHONE) };
    },
  }, (page) => {
    assert.deepEqual(first, { loading: true, rail: 'none' }, 'ab dem ersten Bild');
    assert.ok(!one(page.container, '.waste-page').classList.contains('waste-page--loading'));
    assert.notEqual(display(one(page.container, '.page-columns__rail'), PHONE), 'none');
  });
  await withWaste({ fail: true }, (page) => {
    assert.ok(!one(page.container, '.waste-page').classList.contains('waste-page--loading'), 'ein Ladefehler gibt die Spalte frei');
    assert.ok(page.container.querySelector('#waste-upcoming-list *'), 'der Fehler steht in der Abholliste');
  });
});

// ---------------------------------------------------------------------------
// Dialoge
// ---------------------------------------------------------------------------

test('Abfallart-Dialog: der geteilte Farbwaehler statt <input type="color">, die Vorlage setzt seinen Swatch, Speichern liest ihn', async () => {
  await withWaste(FULL, async (page) => {
    const { panel, title } = await dialogFrom(page, '#waste-page-menu [data-action="add-type"]');
    assert.equal(title, 'waste.newType');
    const picker = one(panel, '[data-color-picker]');
    // "Eigene" des geteilten Waehlers ist ein natives Farbfeld; ein eigenes daneben hat der Dialog nicht.
    const free = all(panel, 'input[type="color"], .form-input--color').filter((el) => !el.closest('[data-color-picker]'));
    assert.equal(free.length, 0, 'kein freier Farbwaehler neben dem geteilten');
    assert.equal(one(picker, '[role="radiogroup"]').getAttribute('aria-labelledby'), 'wtm-color-label', 'die Swatches tragen den Namen der Zeile');
    assert.ok(one(picker, '#wtm-color'), 'das Wertfeld des Waehlers ist das, was Speichern liest');
    const { __test } = await import('../public/pages/waste/index.ts');
    const start = one(panel, '#wtm-color').value;
    // Eine Vorlage, deren Farbe nicht schon die Startfarbe ist: sonst saehe der Fall keinen Wechsel.
    const organic = __test.TYPE_PRESETS.find((/** @type {{ color: string }} */ p) => p.color.toUpperCase() !== String(start).toUpperCase());
    assert.ok(organic, 'Reichweite: eine Vorlage mit anderer Farbe');
    const preset = one(panel, '#wtm-preset');
    preset.value = organic.key;
    fire(preset, 'change');
    assert.equal(one(panel, '#wtm-color').value, organic.color, 'die Vorlage setzt den Wert des Waehlers');
    /** Was das letzte Speichern schickte. */
    const last = () => {
      const call = page.sent.at(-1);
      assert.ok(call, 'Speichern schickt etwas');
      return { route: call.slice(0, 2), body: /** @type {any} */ (call[2]) };
    };
    await page.tap('#wtm-save');
    assert.deepEqual(last().route, ['POST', '/waste/types']);
    assert.equal(last().body.color, organic.color);
    one(panel, '#wtm-color').value = '#3B82F6';
    await page.tap('#wtm-save');
    assert.equal(last().body.color, '#3B82F6', 'Speichern liest das Wertfeld, nicht die Oeffnungsfarbe');
  });
});

/* Review #2049: die Symbolauswahl kommt erst, wenn ihr Blatt geladen ist. Ist der
 * Knopf bis dahin aus dem Dokument (der Dialog wurde geschlossen), oeffnet
 * nichts - das weiss openIconPicker() nur ueber `owner`; ohne ihn faellt die
 * Pruefung auf die Seite zurueck, und die ist dieselbe geblieben. */
test('Abfallart-Dialog: die Symbolauswahl kommt nur, solange der Knopf im Dokument steht (owner)', async () => {
  const PICKER = '/components/icon-picker.ts';
  const picker = await import(PICKER);
  /** @type {unknown[]} */
  const shown = [];
  picker.__test.setPresenter((/** @type {unknown} */ current) => { shown.push(current); return null; });
  try {
    for (const closeFirst of [false, true]) {
      picker.__test.reset();
      await withWaste(FULL, async (page) => {
        /** @type {any} */ (page.stage.window).lucide = { icons: { Leaf: [], Trash2: [] } };
        const { panel } = await dialogFrom(page, '[data-action="edit-type"][data-id="1"]');
        const before = shown.length;
        await page.tap('[data-action="pick-type-icon"]');
        const link = /** @type {FakeEl} */ (page.doc.querySelector('link[href="/styles/icon-picker.css"]'));
        assert.ok(link, 'Reichweite: das Blatt der Auswahl wird geladen');
        if (closeFirst) /** @type {FakeEl} */ (panel.closest('.modal-overlay')).remove();
        link.dispatchEvent(/** @type {any} */ ({ type: 'load' }));
        await new Promise((resolve) => { setImmediate(resolve); });
        assert.equal(shown.length - before, closeFirst ? 0 : 1, closeFirst ? 'der Knopf ist weg: keine Auswahl' : 'der Knopf steht: die Auswahl kommt');
        link.remove();
      });
    }
  } finally {
    picker.__test.reset();
  }
});

test('Termin-Dialog neu: der Tag kommt aus der ersten Abholung und zieht mit, bis man selbst waehlt; "Aktiv" fehlt (R24 P2-1)', async () => {
  await withWaste(FULL, async (page) => {
    const { panel } = await dialogFrom(page, '[data-action="add-schedule"]:not([data-type-id])');
    assert.deepEqual(pressedDays(panel), ['WE'], 'heute ist Mittwoch: vorgewaehlt');
    assert.equal(panel.querySelector('#wsm-active'), null, 'ein neuer Termin fragt nicht nach "Aktiv"');
    const anchor = one(panel, '#wsm-anchor');
    anchor.value = '2026-10-09';
    fire(anchor, 'change');
    assert.deepEqual(pressedDays(panel), ['FR'], 'der Tag zieht mit der ersten Abholung mit');
    await page.tap('.waste-weekday-picker [data-weekday="MO"]');
    anchor.value = '2026-10-10';
    fire(anchor, 'change');
    assert.deepEqual(pressedDays(panel), ['MO', 'FR'], 'nach eigener Wahl bleibt sie stehen');
    await page.tap('#wsm-save');
    const body = /** @type {any} */ (page.sent.at(-1)?.[2]);
    assert.deepEqual(body.weekdays, ['MO', 'FR'], 'der Speicherweg liest die Chips');
    assert.equal(body.active, true);
    assert.equal(body.interval, 1);
  });
});

test('Termin-Dialog bearbeiten: "Aktiv" ist der Schalter, die Chips sind verdrahtet, Zahl und Tage stehen', async () => {
  await withWaste(FULL, async (page) => {
    const { panel } = await dialogFrom(page, '[data-action="edit-schedule"][data-id="1"]');
    const active = one(panel, '#wsm-active');
    assert.equal(active.getAttribute('role'), 'switch', '"Aktiv" ist der Schalter der Moduldialoge');
    assert.equal(active.checked, true);
    assert.deepEqual(pressedDays(panel), ['TU']);
    assert.equal(one(panel, '#wsm-interval').value, '2', 'der Stepper steht auf der Zahl der Serie');
    await page.tap('.waste-weekday-picker [data-weekday="MO"]');
    assert.equal(one(panel, '.waste-weekday-picker [data-weekday="MO"]').getAttribute('aria-pressed'), 'true');
    active.checked = false;
    await page.tap('#wsm-save');
    const [method, path, body] = /** @type {[string, string, any]} */ (page.sent.at(-1));
    assert.deepEqual([method, path], ['PUT', '/waste/schedules/1']);
    assert.deepEqual(body.weekdays, ['MO', 'TU']);
    assert.equal(body.active, false);
    assert.equal(body.interval, 2);
  });
});

// Der Satz waehlt seine Form nach der Zahl der Serie ("Jede Woche" / "Alle 2 Wochen"):
// echte Saetze per __tDict, der Schluessel-Stub von t() kennt keine Formen.
test('Termin-Dialog: der Intervall-Satz waehlt seine Form nach der Zahl der Serie (Critique R24)', async () => {
  const g = /** @type {any} */ (globalThis);
  g.__tDict = { 'common.everyNWeeks_one': 'Jede {{count}}. Woche', 'common.everyNWeeks_other': 'Alle {{count}} Wochen' };
  try {
    for (const [interval, before] of /** @type {Array<[number, string]>} */ ([[1, 'Jede'], [2, 'Alle']])) {
      await withWaste({ ...FULL, schedules: [scheduleRow({ id: 1, type_id: 1, interval })] }, async (page) => {
        const { panel } = await dialogFrom(page, '[data-action="edit-schedule"][data-id="1"]');
        assert.equal(one(panel, '.wsm-interval-sentence [data-interval-part="before"]').textContent, before, `Intervall ${interval}`);
      });
    }
  } finally {
    delete g.__tDict;
  }
});

test('Termin-Dialog: sieben Tageschips in sieben gleichen Spalten (R20)', async () => {
  await withWaste(FULL, async (page) => {
    const { panel } = await dialogFrom(page, '[data-action="edit-schedule"][data-id="1"]');
    const grid = one(panel, '.waste-weekday-picker');
    assert.equal(all(grid, '[data-weekday]').length, 7);
    for (const env of [PHONE, DESKTOP]) {
      assert.equal(css.value(/** @type {any} */ (grid), 'display', { env }), 'grid');
      assert.equal(css.value(/** @type {any} */ (grid), 'grid-template-columns', { env }), 'repeat(7, minmax(0, 1fr))');
    }
  });
});

test('Termin-Dialog: die Absage "Wochentag fehlt" vom Server geht an die Tagesgruppe, nicht in einen Toast', async () => {
  /** @type {unknown[][]} */
  const reported = [];
  /** @type {unknown[]} */
  const toasts = [];
  await withWaste({
    ...FULL,
    yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => toasts.push(args) },
    globals: { __reportFieldError: (/** @type {unknown[]} */ ...args) => reported.push(args) },
    answers: { 'PUT /waste/schedules/1': () => { throw Object.assign(new Error('x'), { status: 400, data: { error: 'x', reason: 'waste_schedule_weekdays_required' } }); } },
  }, async (page) => {
    const { panel } = await dialogFrom(page, '[data-action="edit-schedule"][data-id="1"]');
    const group = one(panel, '#wsm-weekly-fields');
    assert.ok(group.classList.contains('form-group') && group.classList.contains('form-field'), 'die Gruppe traegt den Feldfehler');
    await page.tap('#wsm-save');
    assert.equal(reported.length, 1);
    assert.equal(reported[0][0], one(panel, '.waste-weekday-picker'));
    assert.equal(reported[0][1], 'waste.errorScheduleWeekdaysRequired');
    assert.deepEqual(toasts, []);
  });
});

/** Was reportFieldErrors() und btnLoading() zu sehen bekommen, dazu die Toasts. */
function watched() {
  /** @type {unknown[][]} */
  const reported = [];
  /** @type {string[]} */
  const loading = [];
  /** @type {unknown[][]} */
  const toasts = [];
  return {
    reported, loading, toasts,
    yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => toasts.push(args) },
    globals: {
      __reportFieldError: (/** @type {unknown[]} */ ...args) => reported.push(args),
      __btnLoading: (/** @type {FakeEl} */ btn) => { loading.push(`+${btn.id}`); return () => loading.push(`-${btn.id}`); },
    },
  };
}

/** Der Weg in den Dialog, sein Pflichtfeld, sein Speichern und der Satz am leeren Feld. @type {Array<[string, string, string, string, string]>} */
const REQUIRED_FIELDS = [
  ['[data-action="add-type"]', 'wtm-name', 'wtm-save', 'common.nameRequired', 'POST /waste/types'],
  ['[data-action="add-pickup"]', 'wpm-date', 'wpm-save', 'waste.errorDateRequired', 'POST /waste/pickups'],
  ['[data-action="edit-schedule"][data-id="1"]', 'wsm-anchor', 'wsm-save', 'waste.errorScheduleAnchorRequired', 'PUT /waste/schedules/1'],
  ['[data-action="move-occurrence"]', 'wmm-date', 'wmm-save', 'waste.errorDateRequired', 'PUT /waste/schedules/1/overrides/2026-10-13'],
];

test('ein leeres Pflichtfeld meldet sich am Feld, bevor etwas rausgeht', async () => {
  for (const [way, field, save, sentence] of REQUIRED_FIELDS) {
    const w = watched();
    await withWaste({ ...FULL, yuvomi: w.yuvomi, globals: w.globals }, async (page) => {
      const { panel } = await dialogFrom(page, way);
      const input = one(panel, `#${field}`);
      input.value = '';
      await page.tap(`#${save}`);
      assert.deepEqual(w.reported.map(([, text]) => text), [sentence], way);
      assert.ok(w.reported[0][0] === input, `${way}: der Satz steht am Feld`);
      assert.deepEqual(page.sent, [], `${way}: nichts geschickt`);
      assert.deepEqual(w.loading, [], `${way}: der Knopf bleibt frei`);
    });
  }
});

test('Speichern sperrt seinen Knopf fuer die Dauer der Anfrage, ein Fehler gibt ihn frei', async () => {
  for (const [way, field, save, , path] of REQUIRED_FIELDS) {
    for (const fails of [false, true]) {
      const w = watched();
      const answers = { [path]: () => { if (fails) throw Object.assign(new Error('x'), { status: 500, data: {} }); return { data: {} }; } };
      await withWaste({ ...FULL, answers, yuvomi: w.yuvomi, globals: w.globals }, async (page) => {
        const { panel } = await dialogFrom(page, way);
        if (field === 'wtm-name') one(panel, '#wtm-name').value = 'Bio 2';
        await page.tap(`#${save}`);
        assert.deepEqual(page.sent.map(([method, url]) => `${method} ${url}`), [path], `${way}: Reichweite`);
        assert.deepEqual(w.loading, fails ? [`+${save}`, `-${save}`] : [`+${save}`], `${way}, Fehler: ${fails}`);
      });
    }
  }
});

test('Quelle mit Adresse: ohne Adresse nennt der Dialog die Adresse, keine Datei', async () => {
  await withWaste(FULL, async (page) => {
    const { panel } = await dialogFrom(page, '#waste-page-menu [data-action="open-url-source"]');
    await page.tap('#wurl-save');
    assert.equal(one(panel, '#wurl-error').textContent, 'waste.errorSourceUrlInvalid');
    assert.deepEqual(page.sent, []);
  });
});

test('#4110: ohne Abfallart traegt die Seite genau einen Leerzustand', async () => {
  await withWaste({}, (page) => {
    assert.equal(all(page.container, '.empty-state').filter((el) => !el.classList.contains('empty-state--compact')).length, 1, 'der Satz der Quellen ist klein');
    assert.ok(one(page.container, '.waste-onboarding').querySelector('.empty-state'), 'den der Abfallarten');
    // Der Abschnitt der Abholungen faellt samt Ueberschrift weg, auch fuer Vorleser (display: none).
    const section = one(page.container, '.waste-upcoming-section');
    assert.ok(one(section, 'h2').textContent.trim(), 'Reichweite: die Ueberschrift steht im Abschnitt');
    for (const env of [PHONE, DESKTOP]) assert.equal(display(section, env), 'none');
  });
  await withWaste({ types: [REST] }, (page) => {
    assert.notEqual(display(one(page.container, '.waste-upcoming-section')), 'none');
    assert.ok(one(page.container, '#waste-upcoming-list').querySelector('.empty-state'), 'mit einer Art sagt die Abholliste, dass nichts ansteht');
  });
});

test('ein gescheitertes Nachladen behauptet keinen leeren Stand und sagt es', async () => {
  const failed = () => { throw Object.assign(new Error('x'), { status: 500, data: {} }); };
  // Der erste Abruf scheitert, das erneute Versuchen auch: der Ladefehler bleibt.
  const first = watched();
  await withWaste({ fail: true, yuvomi: first.yuvomi }, async (page) => {
    const host = one(page.container, '#waste-upcoming-list');
    const before = host.textContent;
    assert.match(before, /waste\.loadErrorTitle/, 'Reichweite: der Ladefehler steht');
    await page.tap('#waste-upcoming-list button');
    assert.match(host.textContent, /waste\.loadErrorTitle/);
    assert.equal(all(page.container, '.waste-onboarding').length, 0);
    assert.deepEqual(first.toasts, [], 'nichts wurde gespeichert, also behauptet es auch kein Satz');
  });
  // Mit Daten: die Liste bleibt stehen, und die Seite warnt.
  const w = watched();
  let broken = false;
  const answers = { '/waste/occurrences': () => (broken ? failed() : { data: FULL.occurrences }), 'POST /waste/types': () => { broken = true; return { data: {} }; } };
  await withWaste({ ...FULL, answers, yuvomi: w.yuvomi }, async (page) => {
    const { panel } = await dialogFrom(page, '#waste-page-menu [data-action="add-type"]');
    one(panel, '#wtm-name').value = 'Bio 2';
    await page.tap('#wtm-save');
    assert.ok(broken, 'Reichweite: gespeichert, dann scheitert das Laden');
    assert.ok(w.toasts.some(([text, kind]) => text === 'common.savedReloadFailed' && kind === 'warning'), JSON.stringify(w.toasts));
    assert.equal(all(page.container, '.waste-occurrence-row').length, 2, 'die Liste bleibt');
  });
});

test('zwei Ladelaeufe zugleich: der gescheiterte nimmt dem gelungenen nicht das Bild', async () => {
  const { __test } = await import('../public/pages/waste/index.ts');
  /** @type {Array<() => void>} */
  const waiting = [];
  let runs = 0;
  let late = false;
  const w = watched();
  const answers = {
    '/waste/types': () => {
      if (!late) return { data: FULL.types };
      runs += 1;
      const fails = runs === 2;
      return new Promise((resolve, reject) => {
        waiting.push(() => (fails ? reject(Object.assign(new Error('x'), { status: 500, data: {} })) : resolve({ data: [...FULL.types, typeRow({ id: 9, name: 'Neu', sort_order: 9 })] })));
      });
    },
  };
  await withWaste({ ...FULL, answers, yuvomi: w.yuvomi }, async (page) => {
    late = true;
    const good = __test.reloadAndRender();
    const bad = __test.reloadAndRender();
    await new Promise((r) => setImmediate(r));
    assert.equal(waiting.length, 2, 'Reichweite: beide laufen');
    waiting[1]();
    await bad;
    waiting[0]();
    await good;
    assert.match(one(page.container, '.waste-types-section').textContent, /Neu/, 'der gelungene Lauf zeichnet');
    assert.equal(w.toasts.length, 1, 'gewarnt hat nur der gescheiterte');
  });
});
