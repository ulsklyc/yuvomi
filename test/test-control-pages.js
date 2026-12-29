/**
 * Tests: Komponenten-Kanon an der gezeichneten, bedienten Seite (R8, Phase 4).
 * Modul: Aufgaben, Essensplan, Dokumente, Kontakte, Notizen, Gesundheit, Uebersicht
 *
 * WARUM: Diese Zusagen (Critique R22 bis R24) standen als Regex auf Seitenquelltext in test-control-dialect.js:
 * ob eine Funktion so heisst und eine Zeile vor der anderen steht. Hier zeichnet die echte Seite, ein Tipp
 * loest aus, und gemessen wird, was danach dasteht. Was am CSS haengt, misst test-control-cascade.js, was fuer
 * jede Datei gilt, der Ratchet in test-control-dialect.js.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-control-pages.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactRow, withContacts } from './contacts-harness.js';
import { withDocuments } from './documents-harness.js';
import { FakeElement, parseHtml } from './fake-dom.js';
import { withHealth } from './health-harness.js';
import { markupOf } from './lit-markup.js';
import { mealRow, withMeals } from './meals-harness.js';
import { noteRow, withNotes } from './notes-harness.js';
import { installGlobals, settle } from './overview-harness/stage.js';
import { taskRow, withTasks } from './tasks-harness.js';

/** @typedef {import('./fake-dom.js').FakeElement} El */

/** Das erste Element, das `selector` in `root` trifft (Pflicht). @param {any} root @param {string} selector @returns {any} */
function one(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `Reichweite: ${selector} ist gezeichnet`);
  return el;
}

/** Ein Versprechen und sein Schalter. @template T */
function deferred() {
  /** @type {(value: any) => void} */
  let resolve = () => {};
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

// ------------------------------------------------------------------
// Aufgaben: Ansichten, Verlauf, Sortiermodus (R23 D13)
// ------------------------------------------------------------------

for (const { to, held, answer, body } of [
  { to: 'kanban', held: '/tasks', answer: { data: [taskRow()] }, body: '.kanban-col' },
  { to: 'history', held: '/tasks/completions', answer: { data: [{ id: 1, task_id: 7, title: 'Muell rausbringen', completed_at: '2026-10-07T10:00:00', user_id: 1 }], has_more: false }, body: '[data-stats-count], .task-history, .history-entry, .list-row' },
]) {
  test(`R23 D13: Wechsel nach "${to}" ohne Zwischenbild - die alte Ansicht bleibt, Kopf und Koerper tauschen zusammen`, async () => {
    let waiting = /** @type {ReturnType<typeof deferred> | null} */ (null);
    let hold = false;
    await withTasks({
      answers: { [held]: () => { if (!hold) return structuredClone(answer); waiting = deferred(); return waiting.promise; } },
    }, async (page) => {
      const root = one(page.container, '.tasks-page');
      const list = one(page.container, '#task-list');
      const before = list.innerHTML;
      assert.ok(before.includes('Muell rausbringen'), 'Vorbedingung: die Liste steht');
      /** Der Kopf zeigt schon die neue Ansicht. */
      const chrome = () => (to === 'kanban' ? !root.classList.contains('is-reading-measure') : one(page.container, '.tasks-toolbar__search').hidden);
      hold = true;
      one(page.container, `.popover-menu__item[data-action="view-${to}"]`).click();
      await settle(20);
      assert.equal(page.state.viewMode, to, 'Vorbedingung: der Wechsel laeuft');
      assert.ok(waiting, 'Vorbedingung: die neue Ansicht laedt noch');
      assert.equal(one(page.container, `#view-toggle [data-view="list"]`).getAttribute('aria-pressed'), 'false', 'das Segment antwortet sofort');
      assert.equal(list.innerHTML, before, 'die alte Ansicht bleibt stehen');
      assert.ok(!list.style.opacity && !root.style.opacity, 'und wird nicht blass');
      assert.equal(chrome(), false, 'der Kopf wartet auf den Koerper');

      waiting.resolve(structuredClone(answer));
      let swapped = false;
      for (let i = 0; i < 400 && !swapped; i += 1) {
        await Promise.resolve();
        if (i % 20 === 19) await settle(1);
        const [head, moved] = [chrome(), list.innerHTML !== before];
        assert.equal(head, moved, 'Kopf und Koerper wechseln im selben Task');
        swapped = moved;
      }
      assert.ok(swapped, 'die neue Ansicht steht');
      assert.ok(list.querySelector(body), `Reichweite: ${body} (${list.innerHTML.slice(0, 300)})`);
      hold = false;
    });
  });
}

test('R23 D13 / R24: der Filter der Aufgaben haelt im Verlauf nur seinen Platz - nicht weg, nicht ausgegraut', async () => {
  await withTasks({ answers: { '/tasks/completions': { data: [], has_more: false } } }, async (page) => {
    const filter = one(page.container, '#tasks-filter-btn');
    const read = () => [filter.hidden, Boolean(filter.disabled), filter.classList.contains('is-vacant')];
    assert.deepEqual(read(), [false, false, false]);
    assert.ok(filter.classList.contains('btn--icon') && !filter.querySelector('.page-filter-btn__label'), 'ein Zeichen mit Zaehler, keine Text-Pille');
    one(page.container, '.popover-menu__item[data-action="view-history"]').click();
    await settle(40);
    assert.deepEqual(read(), [false, false, true], 'verschwaende er, schoebe er Segment und Menue');
    one(page.container, '.popover-menu__item[data-action="view-list"]').click();
    await settle(40);
    assert.deepEqual(read(), [false, false, false], 'zurueck in der Liste ist er wieder da');
  });
});

test('R23 D13: "Reihenfolge aendern" im Werkzeugmenue der Aufgaben schaltet den Sortiermodus an und wieder aus', async () => {
  await withTasks({ width: 390 }, async (page) => {
    const root = one(page.container, '.tasks-page');
    const item = () => one(page.container, '.popover-menu__item[data-action="sort-mode"]');
    page.state.groupMode = 'category';
    for (const on of [true, false]) {
      item().click();
      assert.equal(root.classList.contains('is-sorting'), on);
      assert.equal(item().getAttribute('aria-checked'), String(on), 'der Haken im Menue geht mit');
    }
  });
});

// ------------------------------------------------------------------
// Auswahlkreis (R8 H14)
// ------------------------------------------------------------------

test('Auswahlkreis: Aufgaben, Kontakte und Dokumente waehlen per <button class="select-circle">, nicht per System-Checkbox', async () => {
  /** @param {any} container @param {string} page */
  const circles = async (container, page) => {
    const all = /** @type {El[]} */ ([...container.querySelectorAll('.select-circle')]);
    assert.ok(all.length > 0, `${page}: ein Kreis je Zeile`);
    for (const el of all) assert.deepEqual([el.tagName, el.getAttribute('type')], ['BUTTON', 'button'], page);
    all[0].click();
    await settle(20);
    assert.equal(container.querySelectorAll('.select-circle--on').length, 1, `${page}: ein Tipp waehlt die Zeile`);
  };
  await withTasks({}, async (page) => {
    one(page.container, '.popover-menu__item[data-action="bulk-select"]').click();
    await settle(20);
    await circles(page.container, 'Aufgaben');
  });
  await withContacts({}, async (page) => {
    await page.tap('#contacts-tools-menu [data-action="select-mode"]');
    await circles(page.container, 'Kontakte');
  });
  await withDocuments({}, async (page) => {
    const { __test } = await import('../public/pages/documents/index.ts');
    /** @type {any} */ (__test).enterSelectMode();
    await settle(20);
    await circles(page.container, 'Dokumente');
  });
});

// ------------------------------------------------------------------
// Dialoge und Leseblaetter
// ------------------------------------------------------------------

test('R24: Loeschen im Notizdialog traegt in Lesen und Bearbeiten dasselbe Gewicht (`btn--danger-outline`)', async () => {
  await withNotes({}, async ({ tap, openDialog }) => {
    await tap('.note-card[data-id="5"] .note-card__content');
    const { panel } = await openDialog();
    const weight = () => [...one(panel, '#note-modal-delete').classList].filter((c) => /^btn(?:--(?:danger|ghost|primary|secondary)[\w-]*)?$/.test(c)).sort();
    assert.equal(one(panel, '.note-modal').dataset.view, 'read');
    assert.deepEqual(weight(), ['btn', 'btn--danger-outline']);
    one(panel, '#note-modal-edit').click();
    await settle(20);
    assert.equal(one(panel, '.note-modal').dataset.view, 'edit');
    assert.deepEqual(weight(), ['btn', 'btn--danger-outline']);
  });
});

test('R24 G5-Kontakte-P3-2: der Export eines Kontakts steht im Mehr-Menue des Leseblatts, mit Wort', async () => {
  // Das Falten selbst misst test:detail-view-browser.
  await withContacts({ split: false, contacts: [contactRow({ id: 4, name: 'Anna' })] }, async (page) => {
    await page.tap('.contact-item__open');
    const action = page.sheets.at(-1)?.actions?.find((/** @type {any} */ a) => a.id === 'contact-detail-export');
    assert.ok(action, 'Reichweite: das Leseblatt bietet den Export an');
    assert.equal(action.more, true);
    assert.equal(action.label, 'contacts.exportLabel');
  });
});

// ------------------------------------------------------------------
// Essensplan (R23 D13, R24 S9)
// ------------------------------------------------------------------

const MONDAY = '2026-10-05';
const STEW = { id: 7, title: 'Eintopf', source: 'native', servings: 2, meal_types: ['dinner'], has_own_image: 1, ingredients: [{ name: 'Linsen', quantity: '200 g' }, { name: 'Lauch', quantity: '1' }] };
const PLAIN = { id: 8, title: 'Brot', source: 'native', meal_types: ['dinner'], ingredients: [] };
const FROM_RECIPE = mealRow({ id: 3, date: MONDAY, meal_type: 'dinner', title: 'Eintopf', recipe_id: 7, ingredients: [] });

test('R23 D13: Mahlzeit aus einem Rezept zeigt dessen Zutaten zum Lesen, "Anpassen" macht eigene Zeilen daraus', async () => {
  await withMeals({ meals: [FROM_RECIPE], recipes: [STEW] }, async (page) => {
    const { mealsHooks } = await import('../public/pages/meals/state.ts');
    mealsHooks.openMealModal?.({ mode: 'edit', meal: /** @type {any} */ (page.state.meals[0]), date: MONDAY, mealType: 'dinner' });
    const { panel } = page.openDialog();
    const shown = one(panel, '#meal-recipe-ingredients');
    const own = one(panel, '#meal-own-ingredients');
    const listed = [...one(shown, '.meal-recipe-ingredients__list').querySelectorAll('li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim());
    assert.deepEqual(listed, ['200 gLinsen', '1Lauch']);
    assert.ok(own.hidden, 'die eigenen Zeilen stehen bereit, verborgen');
    one(panel, '#meal-recipe-ingredients-edit').click();
    await settle(20);
    assert.ok(!own.hidden, '"Anpassen" zeigt eigene Zeilen');
    assert.deepEqual([...own.querySelectorAll('.ingredient-row__name')].map((el) => el.value || el.getAttribute('value')), ['Linsen', 'Lauch']);
    assert.ok(!shown.querySelector('.meal-recipe-ingredients__list'), 'die Leseliste ist weg');
  });
});

test('R23 D13: eigene Zutaten gehen vor (die Regel des Servers): die Liste nennt sie statt der des Rezepts; ohne eigene nennt die Leseansicht die des Rezepts', async () => {
  const own = mealRow({ ...FROM_RECIPE, ingredients: [{ id: 1, name: 'Reis', quantity: '1', category: 'Sonstiges', on_shopping_list: 0 }] });
  await withMeals({ meals: [own], recipes: [STEW] }, async (page) => {
    const { mealsHooks } = await import('../public/pages/meals/state.ts');
    mealsHooks.openMealModal?.({ mode: 'edit', meal: /** @type {any} */ (page.state.meals[0]), date: MONDAY, mealType: 'dinner' });
    const { panel } = page.openDialog();
    assert.deepEqual([...panel.querySelectorAll('.meal-recipe-ingredients__list li')].map((li) => li.textContent.trim()), ['1Reis']);
    assert.deepEqual([...panel.querySelectorAll('.ingredient-row__name')].map((el) => el.value || el.getAttribute('value')), ['Reis']);
  });
  /** @type {any[]} */
  const sheets = [];
  const restore = installGlobals({ __openDetailView: (/** @type {any} */ opts) => { sheets.push(opts); } });
  try {
    await withMeals({ meals: [FROM_RECIPE], recipes: [STEW] }, async (page) => {
      await page.tap('.meal-card__open');
      assert.equal(sheets.length, 1, 'Reichweite: ein Tipp auf die Karte oeffnet das Leseblatt');
      const rows = sheets[0].sections[0].node.textContent;
      assert.match(rows, /200 g · Linsen/);
      assert.match(rows, /1 · Lauch/);
    });
  } finally { restore(); }
});

test('R24 S9: die Rezeptkachel nennt ihre Zutaten und zeigt ein Bild, wo es eins gibt; der Leistentitel ist ein Abschnittstitel', async () => {
  await withMeals({ recipes: [STEW, PLAIN] }, async (page) => {
    assert.ok(one(page.container, '.recipe-sidebar__title').classList.contains('u-section-title'));
    /** @param {number} id */
    const card = (id) => one(page.container, `.recipe-sidebar__card[data-recipe-id="${id}"]`);
    assert.equal(one(card(7), '.recipe-sidebar__card-meta').textContent, 'meals.ingredientCount{"count":2}');
    assert.ok(card(7).querySelector('.recipe-sidebar__thumb'), 'mit Bild');
    assert.ok(!card(8).querySelector('.recipe-sidebar__card-meta'), 'ohne Zutaten keine Null');
    assert.ok(!card(8).querySelector('.recipe-sidebar__thumb'), 'ohne Bild kein Platzhalter');
  });
});

test('R24 S9 / R23 D13: die Rezeptleiste startet unter 800px Hoehe eingeklappt, sonst offen - auch wenn die Woche breiter ist als ihr Platz', async () => {
  // Bis R23 klappte sie ein, sobald die Woche ueberlief; seitdem nimmt sie ihr keine Breite mehr.
  const overflow = Object.getOwnPropertyDescriptor(FakeElement.prototype, 'scrollWidth');
  Object.defineProperty(FakeElement.prototype, 'scrollWidth', { configurable: true, get() { return 5000; }, set() {} });
  try {
    for (const { height, hidden } of [{ height: 799, hidden: true }, { height: 800, hidden: false }]) {
      await withMeals({ width: 1024, height, recipes: [STEW] }, (page) => {
        assert.equal(one(page.container, '.meals-layout').classList.contains('meals-layout--rail-hidden'), hidden, `${height}px`);
      });
    }
  } finally {
    if (overflow) Object.defineProperty(FakeElement.prototype, 'scrollWidth', overflow);
    else delete (/** @type {any} */ (FakeElement.prototype)).scrollWidth;
  }
});

// ------------------------------------------------------------------
// Leerzustand und Etikett
// ------------------------------------------------------------------

test('R23 D14: die Leerzustaende der Dokumente haben keinen Primaerknopf neben dem FAB; ein leerer Ordner ist ein Ort, kein Filter ohne Treffer', async () => {
  const folders = [{ id: 12, name: 'Versicherung', parent_id: null }];
  await withDocuments({ documents: [], folders }, async (page) => {
    /** @param {string} what @param {string[]} ids */
    const secondary = (what, ids) => {
      const empty = one(page.container, '.empty-state');
      assert.deepEqual([...empty.querySelectorAll('button')].map((b) => b.id), ids, what);
      assert.ok(!empty.querySelector('.btn--primary'), `${what}: der FAB ist der Primaerweg`);
      return empty;
    };
    const { renderDocuments } = await import('../public/pages/documents/views/list.ts');
    const redraw = async () => { renderDocuments(); await settle(20); };
    secondary('ganz leer', ['documents-empty-upload', 'documents-empty-folder']);
    page.state.folderId = 12;
    await redraw();
    const empty = secondary('leerer Ordner', ['documents-empty-upload']);
    assert.match(empty.textContent, /documents\.emptyFolderTitle/);
    assert.match(empty.textContent, /Versicherung/);
    page.state.category = 'insurance';
    await redraw();
    secondary('Filter ohne Treffer', ['documents-empty-reset', 'documents-empty-upload']);
    Object.assign(page.state, { category: '', folderId: '', status: 'archived' });
    await redraw();
    secondary('leeres Archiv', ['documents-empty-active']);
  });
});

test('R24 G0-Shell-P3-3: Tag der Aufgabe, Kategorie der Notiz (Karte, Uebersicht) und Medikamenten-Abzeichen sind das eine Etikett', async () => {
  /** @param {any} root @param {string} text @param {string} what */
  const isTag = (root, text, what) => {
    const hit = /** @type {El[]} */ ([...root.querySelectorAll('.tag')]).find((el) => el.textContent.includes(text));
    assert.ok(hit, `${what}: "${text}" steht in einem .tag`);
  };
  await withTasks({ tasks: [taskRow({ tags: ['Garten'] })] }, (page) => isTag(page.container, 'Garten', 'Aufgaben'));
  const category = { id: 1, name: 'Haus', scope: 'household' };
  await withNotes({ notes: [noteRow({ categories: [category] })] }, async ({ tap, openDialog }) => {
    await tap('.note-card .note-card__content');
    isTag((await openDialog()).panel, 'Haus', 'Notizen, Leseansicht');
  });
  const { renderPinnedNotes } = await import('../public/pages/dashboard/tiles/notes.ts');
  isTag(parseHtml(markupOf(renderPinnedNotes(/** @type {any} */ ([noteRow({ categories: [category] })]), '2x1'))), 'Haus', 'Uebersicht');
  await withHealth({ route: '/health/meds', answers: { '/health/medications': { data: [{ id: 3, user_id: 1, name: 'Ibuprofen', active: 1, prn: 1, schedules: [], logs: [] }] } } },
    (page) => isTag(page.container, 'health.meds.badge.prn', 'Gesundheit'));
});
