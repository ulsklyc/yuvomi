/**
 * Tests: der Essensplan als Programm - Ladereihenfolge, Kopf, Woche, Dialog
 *        und was meals.css an der gezeichneten Woche zusagt.
 * Module: public/pages/meals/ (render() und seine Teile),
 *         public/styles/meals.css (ueber die Kaskade am gezeichneten Baum)
 *
 * Die Faelle zeichnen die echte Seite (test/meals-harness.js) und messen, was
 * dort steht, in welcher Reihenfolge sie fragt und was ein Tipp oeffnet; was
 * ein Stylesheet zusagt, rechnet test/css-cascade.js am gezeichneten Element
 * aus. Bis Mahlzeiten PR 3 hielt test-meals.js dieselben Zusagen als
 * Schreibweise des Quelltexts (mealsSource()) und der Regeln.
 *
 * Ausfuehren: npm run test:meals-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withMeals, mealRow, settle } from './meals-harness.js';
import { sheet, token, px, at, DESKTOP, PHONE } from './css-cascade.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

const css = sheet('meals.css');
// Dasselbe t() wie die Seite (Pfad des Loaders, den tsc nicht aufloest).
const I18N = '/i18n.js';
const { t: pageT } = await import(I18N);

// 2026-10-05 ist ein Montag; die Uhr steht auf Donnerstag, 2026-10-08.
const MONDAY = '2026-10-05';
/** Ein Montag mit leerem Fruehstueck, belegtem Mittag und belegtem Abend; der Abend hat Zutaten. */
const WEEK = [
  mealRow({ id: 1, date: MONDAY, meal_type: 'lunch', title: 'Linsensuppe' }),
  mealRow({ id: 2, date: MONDAY, meal_type: 'dinner', title: 'Suppe', ingredients: [{ id: 1, name: 'Lauch', quantity: '', category: 'Gemuese', on_shopping_list: 0 }] }),
];

/**
 * Das erste Element, das `selector` in `root` trifft - Pflicht.
 * @param {FakeEl} root @param {string} selector @returns {FakeEl}
 */
function one(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `Reichweite: ${selector} ist gezeichnet`);
  return /** @type {FakeEl} */ (el);
}

/** Der Tag `date` der gezeichneten Woche (Kopf und Slots). @param {FakeEl} root @param {string} date */
const daySlots = (root, date) => [...root.querySelectorAll(`.meal-slot[data-date="${date}"]`)];

// ---------------------------------------------------------------------------
// Ladereihenfolge
// ---------------------------------------------------------------------------

// PR #1200 Review, Befund 5 und R23 S11: weekNavHtml() zeichnet den Reset ohne
// .is-current/inert und das Label leer. Vor dem ersten Laden muss beides
// stehen, sonst blitzt „Heute" auf und „›" rutscht um die Breite des Labels.
test('vor dem ersten Laden stehen Wochenlabel und verborgenes „Heute" schon', async () => {
  /** @type {{ path: string, label: string, inert: boolean, current: boolean } | null} */
  let first = null;
  await withMeals({
    onFirstRequest(container, path) {
      const reset = one(container, '#week-today');
      first = { path, label: one(container, '#week-label').textContent, inert: Boolean(/** @type {any} */ (reset).inert), current: reset.classList.contains('is-current') };
    },
  }, (page) => {
    assert.ok(first, 'die Seite hat gefragt');
    const { path, label, inert, current } = /** @type {any} */ (first);
    assert.ok(!path.startsWith('/meals?'), `Vorbedingung: der erste Abruf ist nicht die Woche (${path})`);
    assert.equal(label, one(page.container, '#week-label').textContent, 'das Label steht vor dem ersten Laden so, wie es danach steht');
    assert.notEqual(label.trim(), '', 'und es ist nicht leer');
    assert.equal(inert, true, '„Heute" ist in der aktuellen Woche schon vor dem Laden inert');
    assert.equal(current, true, 'und per .is-current verborgen');
  });
});

// #2075: render() holt den Wochenanfang ueber startWeek() (laedt /preferences),
// BEVOR es die Woche laedt - sonst fragt es die Montagswoche eines Sonntag-Haushalts.
test('render() fragt die Woche erst nach den Praeferenzen, ab dem Wochenanfang des Haushalts (#2075)', async () => {
  await withMeals({ weekStart: 'sunday' }, (page) => {
    const prefs = page.asked.indexOf('/preferences');
    const weeks = page.asked.filter((p) => p.startsWith('/meals?week='));
    assert.ok(prefs >= 0, 'die Praeferenzen werden geladen');
    assert.deepEqual(weeks, ['/meals?week=2026-10-04'], 'genau eine Woche, ab Sonntag 2026-10-04');
    assert.ok(prefs < page.asked.indexOf(weeks[0]), 'die Praeferenzen vor der Woche');
    assert.equal(page.state.currentWeek, '2026-10-04');
  });
  await withMeals({ weekStart: 'monday' }, (page) => {
    assert.deepEqual(page.asked.filter((p) => p.startsWith('/meals?week=')), [`/meals?week=${MONDAY}`], 'Gegenfall: Montag-Haushalt');
  });
});

// ---------------------------------------------------------------------------
// Kopf und Woche
// ---------------------------------------------------------------------------

test('Kopf: genau ein Gruppenkopf an der Kante der Kuechen-Leiste, ohne lose Werkzeugknoepfe, FAB mit Dock-Nomen', async () => {
  await withMeals({ meals: WEEK }, (page) => {
    const c = page.container;
    const heads = [...c.querySelectorAll('.page-toolbar--in-group')];
    assert.equal(heads.length, 1, 'genau ein Gruppenkopf (D3 Kueche)');
    assert.equal(heads[0].classList.contains('page-toolbar--narrow'), false, 'der Kuechenkopf endet an der Leistenkante, nicht am Lesemass');
    assert.equal(c.querySelector('#week-randomize, #rail-toggle'), null, 'Zufallsplan und Spalten-Schalter kommen nicht als lose Kopfknoepfe zurueck');
    assert.ok(one(heads[0], '.popover-menu [data-action="randomize-plan"]'), 'Zufallsplan steht im Werkzeugmenue');
    assert.ok(one(heads[0], '.popover-menu [data-action="toggle-rail"]'), 'die Rezept-Spalte auch');
    assert.equal(one(c, '#fab-new-meal').getAttribute('data-dock-label'), pageT('newLabel.meals'), 'die Primaeraktion traegt ein Nomen zum Andocken');
  });
});

test('Woche: das Plus nur in leeren Zellen, der Tagesknopf im Tageskopf nennt seinen Tag', async () => {
  for (const width of [390, 1280]) {
    await withMeals({ width, meals: WEEK }, (page) => {
      const c = page.container;
      assert.ok(daySlots(c, MONDAY).some((s) => s.classList.contains('meal-slot--has-meal')), 'Vorbedingung: der Montag ist belegt');
      assert.equal(c.querySelector('.meal-slot__add-more-btn'), null, `${width}: kein Plus-Knopf fuer belegte Zellen`);
      for (const slot of daySlots(c, MONDAY).filter((s) => s.classList.contains('meal-slot--has-meal'))) {
        assert.equal(slot.querySelector('[data-action="add-meal"]'), null, `${width}: die belegte Zelle traegt kein Plus`);
      }
      const add = one(c, '.day-header > button.day-add');
      assert.equal(add.getAttribute('aria-label'), pageT('meals.addMealOnDay', { day: pageT('calendar.dayLongMonday') }), 'der Tagesknopf nennt seinen Tag');
      assert.ok(add.querySelector('.day-add__label'), 'das Wort des Tagesknopfs hat eine eigene Klasse');
    });
  }
});

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------

test('Dialog aus dem Slot: Tag und Mahlzeitart stehen, die Chips sind verdrahtet, "Zutat hinzufuegen" spricht den Knopf-Dialekt', async () => {
  await withMeals({ meals: WEEK }, async (page) => {
    await page.tap(`.meal-slot--empty[data-date="${MONDAY}"][data-type="breakfast"] [data-action="add-meal"]`);
    assert.equal(page.opened.length, 1, 'der Slot oeffnet genau einen Dialog');
    assert.deepEqual([page.state.modal?.mode, page.state.modal?.date, page.state.modal?.mealType, page.state.modal?.fromSlot],
      ['create', MONDAY, 'breakfast', true], 'der Slot-Knopf sagt Tag, Art und dass er aus dem Slot kommt');
    const { panel } = page.openDialog();
    const field = one(panel, '#modal-type');
    assert.equal(field.value, 'breakfast');
    one(panel, '#modal-type-chips [data-meal-type="dinner"]').click();
    assert.equal(field.value, 'dinner', 'die Chips werden beim Oeffnen verdrahtet');
    assert.equal(one(panel, '#modal-type-chips [data-meal-type="dinner"]').getAttribute('aria-checked'), 'true');

    const add = one(panel, '#add-ingredient-btn');
    const dialect = [...add.classList].filter((c) => c.startsWith('btn')).join(' ');
    assert.equal(dialect, 'btn btn--secondary', 'derselbe Knopf wie im Rezept-Editor (test-recipes-page.js prueft dort dieselbe Klasse)');
    assert.equal(add.firstElementChild?.getAttribute('data-lucide'), 'plus', 'das Plus ist das erste Kind');
    for (const env of [PHONE, DESKTOP]) {
      assert.equal(css.value(add, 'color', { env }), null, 'meals.css faerbt ihn nicht als Modulton-Textlink');
    }
    assert.equal(panel.querySelector('#modal-delete'), null, 'eine neue Mahlzeit hat nichts zu loeschen');
    const { mealsHooks } = await import('../public/pages/meals/state.ts');
    mealsHooks.openMealModal?.({ mode: 'edit', meal: /** @type {any} */ (WEEK[0]), date: MONDAY, mealType: 'lunch' });
    assert.ok(one(page.openDialog().panel, '#modal-delete').classList.contains('btn--danger-outline'));
  });
});

// Die eine Regel aus utils/period-stepper.ts, an der Seite: „Heute" gibt es nur neben der aktuellen Woche (#1164, #1200).
test('#1507: die Zutatenfelder einer Mahlzeit nennen ihre Zeile, ob aus dem Rezept, von Hand oder nach dem Entfernen', async () => {
  const recipes = [{ id: 7, title: 'Eintopf', source: 'native', servings: 2, meal_types: ['dinner'], ingredients: [{ name: 'Linsen', quantity: '200 g' }, { name: 'Lauch', quantity: '1' }] }];
  await withMeals({ meals: WEEK, recipes }, async (page) => {
    await page.tap(`.meal-slot--empty[data-date="${MONDAY}"][data-type="breakfast"] [data-action="add-meal"]`);
    const { panel } = page.openDialog();
    const labels = (/** @type {string} */ part) => [...panel.querySelectorAll(`.ingredient-row__${part}`)].map((el) => el.getAttribute('aria-label'));
    const places = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => `meals.ingredientNamePlaceholder ${i + 1}`);
    const select = one(panel, '#modal-recipe-id');
    select.value = '7';
    select.dispatchEvent(/** @type {any} */ ({ type: 'change', bubbles: true }));
    assert.deepEqual(labels('name'), places(2), 'aus dem Rezept');
    one(panel, '#add-ingredient-btn').click();
    assert.deepEqual(labels('name'), places(3), 'von Hand');
    one(panel, '[data-action="remove-ingredient"]').click();
    assert.deepEqual(labels('qty'), places(2).map((place) => `meals.ingredientQtyPlaceholder, ${place}`), 'die Nummern ruecken nach');
  });
  // Gespeicherte Zutaten: im Markup des Dialogs und hinter "Anpassen".
  await withMeals({ meals: WEEK }, async (page) => {
    const { mealsHooks } = await import('../public/pages/meals/state.ts');
    mealsHooks.openMealModal?.({ mode: 'edit', meal: /** @type {any} */ (WEEK[1]), date: MONDAY, mealType: 'dinner' });
    assert.equal(one(page.openDialog().panel, '.ingredient-row__name').getAttribute('aria-label'), 'meals.ingredientNamePlaceholder 1');
  });
});

test('„Heute" ruht in der aktuellen Woche und erscheint, sobald man weiterblaettert', async () => {
  await withMeals({}, async (page) => {
    const reset = () => { const el = one(page.container, '#week-today'); return [el.classList.contains('is-current'), Boolean(/** @type {any} */ (el).inert)]; };
    assert.deepEqual(reset(), [true, true]);
    await page.tap('#week-next');
    assert.deepEqual(reset(), [false, false], 'eine Woche weiter fuehrt „Heute" zurueck');
    await page.tap('#week-today');
    assert.deepEqual(reset(), [true, true]);
  });
});

// Critique R19: der Titel steht oben, wurde aber zuletzt geprueft - und wer zwei Felder falsch hatte, klickte zweimal.
test('eine Mahlzeit ohne Titel und ohne Datum nennt beide Fehler auf einmal, in Lesereihenfolge', async () => {
  /** @type {string[]} */
  const marks = [];
  await withMeals({ meals: WEEK, globals: { __reportFieldError: (/** @type {FakeEl} */ el) => marks.push(el.id) } }, async (page) => {
    await page.tap(`.meal-slot--empty[data-date="${MONDAY}"][data-type="breakfast"] [data-action="add-meal"]`);
    const { panel } = page.openDialog();
    one(panel, '#modal-title').value = '';
    one(panel, '#modal-date').value = '';
    const before = page.asked.length;
    one(panel, '#modal-save').click();
    await settle(20);
    assert.deepEqual(marks, ['modal-title', 'modal-date']);
    assert.equal(page.asked.length, before, 'gespeichert wird nichts');
  });
});

// ---------------------------------------------------------------------------
// The reminder on a planned meal (#1702)
// ---------------------------------------------------------------------------

test('a card carries the bell only when the caller has a reminder on that meal', async () => {
  await withMeals({ meals: [{ ...WEEK[0], has_reminder: true }, { ...WEEK[1], has_reminder: false }] }, (page) => {
    const bell = (/** @type {number} */ id) => /** @type {FakeEl} */ (one(page.container, `.meal-card__open[data-meal-id="${id}"]`).closest('.meal-card'))
      .querySelector('.meal-card__reminder');
    assert.ok(bell(1));
    assert.equal(bell(2), null);
  });
});

test('a reminder link loads the week of its meal, not the current one', async () => {
  const follow = () => {
    for (const loc of [window.location, location]) {
      Object.assign(loc, { search: '?open=9&date=2026-10-23', href: 'http://localhost/meals?open=9&date=2026-10-23' });
    }
  };
  await withMeals({ onFirstRequest: follow }, (page) => {
    assert.deepEqual(page.asked.filter((p) => p.startsWith('/meals?week=')), ['/meals?week=2026-10-19']);
    // Left in the address, a reload would jump back to that week.
    assert.equal(location.search.includes('date='), false);
  });
});

test('a new weekly meal says that its reminder is for this one day', async () => {
  await withMeals({ meals: WEEK }, async (page) => {
    await page.tap(`.meal-slot--empty[data-date="${MONDAY}"][data-type="breakfast"] [data-action="add-meal"]`);
    const { panel } = page.openDialog();
    const hint = one(panel, '#meal-reminder-series-hint');
    assert.equal(hint.hidden, true);
    one(panel, '#modal-repeat-weekly').checked = true;
    one(panel, '#modal-repeat-weekly').dispatchEvent(new Event('change', { bubbles: true }));
    assert.equal(hint.hidden, false);
  });
});

test('the dialog shows the stored reminder, and its date follows the meal date by the same days', async () => {
  const meal = { ...WEEK[0], has_reminder: true };
  // 07:00 UTC the day before the meal.
  const stored = { id: 1, remind_at: '2026-10-04T07:00:00', note: 'Thaw the beef' };
  await withMeals({ meals: [meal], answers: { '/reminders': { data: stored } } }, async (page) => {
    const { mealsHooks } = await import('../public/pages/meals/state.ts');
    mealsHooks.openMealModal?.({ mode: 'edit', meal: /** @type {any} */ (meal), date: MONDAY, mealType: 'lunch' });
    const { panel } = page.openDialog();
    await settle(20);
    assert.equal(one(panel, '#meal-reminder-note').value, 'Thaw the beef');
    const { formatDateInput, parseDateInput } = await import(I18N);
    const reminderDate = () => parseDateInput(one(panel, '#meal-reminder-date').value);
    assert.equal(reminderDate(), '2026-10-04');
    const mealDate = one(panel, '#modal-date');
    mealDate.value = formatDateInput('2026-10-08');
    mealDate.dispatchEvent(new Event('change', { bubbles: true }));
    assert.equal(reminderDate(), '2026-10-07');
  });
});

/**
 * Opens `meal` to edit, lets `fill` set the form, saves, and says what happened.
 * @param {{ openDialog: () => { panel: FakeEl } }} page
 * @param {unknown} meal
 * @param {(panel: FakeEl) => void} fill
 */
async function saveEdit(page, meal, fill) {
  const { mealsHooks } = await import('../public/pages/meals/state.ts');
  mealsHooks.openMealModal?.({ mode: 'edit', meal: /** @type {any} */ (meal), date: MONDAY, mealType: 'lunch' });
  const { panel } = page.openDialog();
  await settle(20);
  one(panel, '#meal-reminder-toggle').checked = true;
  one(panel, '#meal-reminder-toggle').dispatchEvent(new Event('change', { bubbles: true }));
  fill(panel);
  let closed = 0;
  /** @type {any} */ (globalThis).__closeModal = () => { closed += 1; };
  one(panel, '#modal-save').click();
  await settle(40);
  return { closed };
}

test('a reminder that cannot be saved closes the dialog of the already saved meal', async () => {
  // Left open, a second save would add the new ingredients a second time.
  await withMeals({ meals: [WEEK[0]] }, async (page) => {
    const stub = /** @type {any} */ (globalThis).__apiStub;
    const post = stub.post;
    stub.post = async (/** @type {string} */ path, /** @type {unknown} */ body) => {
      if (path === '/reminders') throw new Error('offline');
      return post(path, body);
    };
    const { closed } = await saveEdit(page, WEEK[0], () => {});
    assert.ok(page.asked.includes('PUT /meals/1'), 'precondition: the meal was saved');
    assert.equal(closed, 1);
  });
});

test('a stored reminder that answers late is neither overwritten nor deleted by the save', async () => {
  const meal = { ...WEEK[0], has_reminder: true };
  const stored = { id: 1, remind_at: '2026-10-04T07:00:00', note: 'Thaw the beef' };
  /** @type {(value: unknown) => void} */
  let arrive = () => {};
  const late = new Promise((resolve) => { arrive = resolve; });
  await withMeals({ meals: [meal], answers: { '/reminders': () => late } }, async (page) => {
    const { mealsHooks } = await import('../public/pages/meals/state.ts');
    /** @type {string[]} */
    const written = [];
    const stub = /** @type {any} */ (globalThis).__apiStub;
    stub.post = async (/** @type {string} */ path) => { written.push(`POST ${path}`); return { data: {} }; };
    stub.delete = async (/** @type {string} */ path) => { written.push(`DELETE ${path}`); return { data: {} }; };
    stub.put = async () => { arrive({ data: stored }); await settle(20); return { data: {} }; };
    mealsHooks.openMealModal?.({ mode: 'edit', meal: /** @type {any} */ (meal), date: MONDAY, mealType: 'lunch' });
    const { panel } = page.openDialog();
    await settle(20);
    assert.equal(one(panel, '#meal-reminder-toggle').disabled, true, 'locked while the stored one is unknown');
    one(panel, '#modal-save').click();
    await settle(80);
    assert.equal(one(panel, '#meal-reminder-note').value, 'Thaw the beef', 'precondition: it answered during the save');
    assert.deepEqual(written, []);
    assert.equal(one(panel, '#meal-reminder-toggle').disabled, false, 'free once it is there');
  });
});

test('switching a reminder off holds when the dialog closes while the meal is being saved', async () => {
  const meal = { ...WEEK[0], has_reminder: true };
  const stored = { id: 1, remind_at: '2026-10-04T07:00:00', note: null };
  await withMeals({ meals: [meal], answers: { '/reminders': { data: stored } } }, async (page) => {
    const { mealsHooks, state } = await import('../public/pages/meals/state.ts');
    /** @type {string[]} */
    const deleted = [];
    const stub = /** @type {any} */ (globalThis).__apiStub;
    stub.delete = async (/** @type {string} */ path) => { deleted.push(path); return { data: {} }; };
    stub.put = async () => { state.modal = null; return { data: {} }; };
    mealsHooks.openMealModal?.({ mode: 'edit', meal: /** @type {any} */ (meal), date: MONDAY, mealType: 'lunch' });
    const { panel } = page.openDialog();
    await settle(20);
    one(panel, '#meal-reminder-toggle').checked = false;
    one(panel, '#meal-reminder-toggle').dispatchEvent(new Event('change', { bubbles: true }));
    one(panel, '#modal-save').click();
    await settle(80);
    assert.deepEqual(deleted, ['/reminders?entity_type=meal&entity_id=1']);
  });
});

// A drag puts a dismissed reminder back into the future: it is active again.
test('after a drag the card and the dialog know the reminder the server brought back', async () => {
  const back = { id: 9, remind_at: '2026-10-07T07:00:00', note: 'Thaw the beef' };
  await withMeals({ meals: [{ ...WEEK[0], has_reminder: false }], answers: { '/reminders': { data: back } } }, async (page) => {
    const { moveMeal } = await import('../public/pages/meals/meal-actions.ts');
    const { mealsHooks, state } = await import('../public/pages/meals/state.ts');
    const bell = () => page.container.querySelector('.meal-card__reminder');
    const asked = () => page.asked.filter((path) => path.startsWith('/reminders')).length;
    await moveMeal(1, MONDAY, 'dinner');
    assert.equal(asked(), 0, 'another slot of the same day leaves the reminder alone');
    await moveMeal(1, '2026-10-08', 'dinner');
    assert.ok(bell(), 'the card shows the bell');
    mealsHooks.openMealModal?.({ mode: 'edit', meal: state.meals[0], date: '2026-10-08', mealType: 'dinner' });
    const { panel } = page.openDialog();
    await settle(20);
    assert.equal(one(panel, '#meal-reminder-toggle').checked, true);
    assert.equal(one(panel, '#meal-reminder-note').value, 'Thaw the beef');
  });
});

test('two quick drags leave the bell to the last answer, a failed second one to the first', async () => {
  /** @type {any} */
  let stored = { id: 9, remind_at: '2026-10-07T07:00:00', note: null };
  let puts = 0;
  await withMeals({ meals: [{ ...WEEK[0], has_reminder: false }], answers: { '/reminders': () => ({ data: stored }) } }, async (page) => {
    const { moveMeal } = await import('../public/pages/meals/meal-actions.ts');
    const { state } = await import('../public/pages/meals/state.ts');
    /** @type {any} */ (globalThis).__apiStub.put = async () => { puts += 1; if (puts === 2) throw new Error('boom'); return { data: {} }; };
    await Promise.all([moveMeal(1, '2026-10-08', 'lunch'), moveMeal(1, '2026-10-09', 'lunch')]);
    assert.deepEqual([state.meals[0].date, state.meals[0].has_reminder], ['2026-10-08', true]);
    stored = null;
    await Promise.all([moveMeal(1, '2026-10-06', 'lunch'), moveMeal(1, '2026-10-07', 'lunch')]);
    assert.deepEqual([state.meals[0].date, state.meals[0].has_reminder], ['2026-10-07', false]);
    assert.equal(page.container.querySelector('.meal-card__reminder'), null);
  });
});

test('a drag that is saved stays quiet when the bell cannot be read, and asks nobody without calendar', async () => {
  const answers = { '/reminders': () => { throw new Error('offline'); } };
  await withMeals({ meals: [{ ...WEEK[0], has_reminder: true }], answers }, async (page) => {
    const { moveMeal } = await import('../public/pages/meals/meal-actions.ts');
    await moveMeal(1, '2026-10-08', 'lunch');
    assert.equal(page.toasts.length, 0, 'the move itself is saved');
    assert.ok(page.container.querySelector('.meal-card__reminder'), 'the bell stays as it was');
    const { setPermissions } = await import('../public/permissions.ts');
    setPermissions({ admin: false, modules: { meals: 'write', calendar: 'none' }, widgets: {}, capabilities: {} });
    const before = page.asked.length;
    await moveMeal(1, '2026-10-09', 'lunch');
    assert.deepEqual(page.asked.slice(before).filter((path) => path.startsWith('/reminders')), []);
  });
});

// ---------------------------------------------------------------------------
// meals.css an der gezeichneten Woche
// ---------------------------------------------------------------------------

test('meals.css steht ganz in der Schicht `pages`', () => {
  const outside = css.rules.filter((r) => r.layer !== 'pages');
  assert.deepEqual(outside.map((r) => r.selector.trim()), [], 'jede Regel der Seite liegt in @layer pages');
  assert.ok(css.rules.length > 100, 'Vorbedingung: das Blatt ist gelesen');
});

// Mahlzeiten PR 2: die Kuerzung um die Kuechen-Leiste stand in kitchen-tabs.css
// (`legacy`); in `pages` gewaenne `.meals-page { height: 100% }` jede Spezifitaet.
test('unter der Kuechen-Leiste kuerzt die Seite um deren Hoehe, in jeder Breite, aus einer Quelle', async () => {
  for (const [width, env] of /** @type {const} */ ([[390, PHONE], [1280, DESKTOP]])) {
    await withMeals({ width }, (page) => {
      assert.ok(page.container.classList.contains('has-kitchen-tabs'), 'Vorbedingung: die echte Kuechen-Leiste hat den Container markiert');
      const pageEl = one(page.container, '.meals-page');
      assert.equal(css.value(pageEl, 'height', { env }), `calc(100% - ${token('--kitchen-tabs-height')})`, `${width}px`);
      assert.equal(sheet('kitchen-tabs.css').value(pageEl, 'height', { env }), null, 'kitchen-tabs.css nennt .meals-page nicht mehr');
    });
  }
});

test('#1317: touch-action: none nur am Griff der schmalen Zeile, der Griff nur schmal sichtbar', async () => {
  await withMeals({ width: 390, meals: WEEK }, (page) => {
    const handle = one(page.container, '.meal-card__drag');
    assert.equal(css.value(handle, 'touch-action', { env: PHONE }), 'none');
    assert.equal(css.value(handle, 'display', { env: PHONE }), 'flex', 'der Griff ist schmal sichtbar');
    assert.equal(css.value(handle, 'display', { env: DESKTOP }), 'none', 'breit greift das Board die ganze Karte');
    const offenders = [...page.container.descendants()].filter((el) => css.value(el, 'touch-action', { env: PHONE }) === 'none' && !el.classList.contains('meal-card__drag'));
    assert.deepEqual(offenders.map((el) => el.className), [], 'touch-action: none ausserhalb des Griffs zerlegt das Scrollen der Woche');
  });
});

test('R9 M6 schmal: ein Traeger je Tag, Haarlinie nur zwischen belegten Slots, Vorsatz im Titel, Griff klein am Ende', async () => {
  await withMeals({ width: 390, meals: WEEK }, (page) => {
    const c = page.container;
    const v = (/** @type {FakeEl} */ el, /** @type {string} */ prop, env = PHONE) => css.value(el, prop, { env });
    const carrier = /** @type {FakeEl} */ (one(c, `.meal-slot[data-date="${MONDAY}"]`).parentElement);
    assert.ok(carrier.classList.contains('day-slots'));
    assert.equal(v(carrier, 'background-color'), token('--color-surface'), '.day-slots ist mobil der Traeger des Tages');
    assert.equal(v(carrier, 'border-radius'), token('--radius-lg'));

    const slots = daySlots(c, MONDAY);
    const [empty, lunch, dinner] = ['breakfast', 'lunch', 'dinner'].map((type) => /** @type {FakeEl} */ (slots.find((s) => s.dataset.type === type)));
    assert.ok(empty.classList.contains('meal-slot--empty') && lunch.classList.contains('meal-slot--has-meal') && dinner.classList.contains('meal-slot--has-meal'), 'Vorbedingung: leer, belegt, belegt');
    assert.notEqual(v(lunch, 'border-top-style'), 'solid', 'keine Haarlinie ueber dem ersten belegten Slot nach einem leeren');
    assert.equal(v(dinner, 'border-top-style'), 'solid', 'Haarlinie zwischen belegten Slots');
    assert.equal(px(v(dinner, 'border-top-width')), 1);
    assert.equal(v(dinner, 'border-top-color'), token('--color-border-subtle'));
    assert.equal(v(one(lunch, '.meal-slot__type-label'), 'display'), 'none', 'die Overline-Zeile faellt mobil');

    const type = one(lunch, '.meal-card__type');
    assert.equal(v(type, 'display'), 'inline', 'der Vorsatz steht mobil im Fluss des Titels');
    assert.equal(v(type, 'display', DESKTOP), 'none', 'breit nennt das Slot-Label den Typ');
    assert.equal(v(one(lunch, '.meal-card__title'), 'line-clamp'), '2', 'Vorsatz und Name teilen eine Zwei-Zeilen-Klammer');
    const drag = one(lunch, '.meal-card__drag');
    assert.equal(v(drag, 'order'), '1', 'der Griff steht am Zeilenende');
    assert.equal(v(drag, 'min-width'), token('--space-8'), 'der Griff ist klein');
    const add = one(c, '.day-header > .day-add');
    assert.equal(v(add, 'min-width'), token('--target-base'), 'der Tagesknopf behaelt die volle Zielgroesse');
    assert.equal(v(add, 'min-height'), token('--target-base'));
  });
});

test('Kartenaktionen: schmal tragen die Zeichen --icon-lg, und sie sind dauerhaft sichtbar, auch mit Zeiger', async () => {
  for (const [width, env] of /** @type {const} */ ([[390, PHONE], [1280, DESKTOP]])) {
    await withMeals({ width, meals: WEEK }, (page) => {
      const dinner = one(page.container, `.meal-slot[data-date="${MONDAY}"][data-type="dinner"]`);
      const actions = one(dinner, '.meal-card__actions');
      const card = /** @type {FakeEl} */ (actions.closest('.meal-card'));
      for (const state of [undefined, new Map([[card, new Set(['hover'])]])]) {
        assert.notEqual(css.value(actions, 'opacity', { env, state }), '0', `${width}px: die Aktionen erscheinen nicht erst beim Ueberfahren`);
      }
      const btn = one(actions, '.meal-card__action-btn');
      assert.ok(btn.querySelector('[data-lucide="shopping-cart"]'), 'Vorbedingung: die Leiste traegt den Einkaufswagen');
      // Lucide ersetzt das <i data-lucide> im Browser durch ein <svg>.
      const svg = page.doc.createElement('svg');
      btn.appendChild(svg);
      if (width === 390) {
        assert.equal(css.value(svg, 'width', { env }), token('--icon-lg'), 'im 48px-Knopf traegt das Zeichen --icon-lg');
        assert.equal(css.value(svg, 'height', { env }), token('--icon-lg'));
      }
    });
  }
});

test('A4 P1: bei 1440px passen sieben Tage ohne Querscroll in die Hauptspalte (1156px)', async () => {
  await withMeals({ width: 1440, meals: WEEK }, (page) => {
    const env = { ...at(DESKTOP, { width: 1440 }), containers: { 'meals-board': 1156 } };
    const grid = one(page.container, '.week-grid');
    const columns = String(css.value(grid, 'grid-template-columns', { env }));
    const m = /^(\d+(?:\.\d+)?)px repeat\(7, minmax\((\d+(?:\.\d+)?)px, 1fr\)\)$/.exec(columns);
    assert.ok(m, `Gutter und sieben Spalten: ${columns}`);
    const gap = px(css.value(grid, 'column-gap', { env }));
    const need = Number(m[1]) + 7 * Number(m[2]) + 7 * gap;
    assert.ok(need <= 1156, `Bedarf ${need}px > 1156px - bei 1440 laeuft die Woche ueber`);
  });
});

test('Board am Desktop: Woche oben, Kopf beieinander, leere Slots ohne Kante bis sie gemeint sind, Ablage markiert', async () => {
  await withMeals({ width: 1280, meals: WEEK }, (page) => {
    const c = page.container;
    const env = DESKTOP;
    assert.equal(css.value(one(c, '.week-grid'), 'align-content', { env }), 'start', 'die Woche dehnt ihre Zeilen nicht auf die Hoehe');
    assert.equal(css.value(one(c, '.day-header'), 'justify-content', { env }), 'flex-start', 'Wochentag und Datum stehen beieinander');
    const empty = one(c, `.meal-slot--empty[data-date="${MONDAY}"]`);
    assert.equal(css.value(empty, 'border-top-color', { env }), 'transparent', 'der leere Slot traegt keine Kante');
    assert.equal(css.value(empty, 'background-color', { env }), 'transparent', 'und keine Kartenflaeche');
    for (const meant of ['hover', 'focus-within']) {
      assert.equal(css.value(empty, 'border-top-color', { env, state: new Map([[empty, new Set([meant])]]) }), token('--color-border'), `bei ${meant} kommt die Kante zurueck`);
    }
    const filled = one(c, `.meal-slot--has-meal[data-date="${MONDAY}"]`);
    filled.classList.add('meal-slot--drop-target');
    const style = css.value(filled, 'outline-style', { env });
    assert.ok(style && style !== 'none', `die Ablage-Markierung bleibt: ${style}`);
  });
});

test('#3792: a transfer from the week says what was left out as usually at home', async () => {
  const lists = { '/shopping': { data: [{ id: 4, name: 'Woche' }] } };
  for (const [answer, expected] of /** @type {[Record<string, unknown>, string][]} */ ([
    [{ transferred: 0, updated: 0, skipped: 0, usual_skipped: 2 }, pageT('kitchen.transferAllUsual')],
    [{ transferred: 0, updated: 0, skipped: 3 }, pageT('kitchen.transferAllPresent')],
    [{ transferred: 0, updated: 0, skipped: 3, usual_skipped: 2 },
      `${pageT('kitchen.transferSkipped', { count: 3 })} ${pageT('kitchen.transferUsualSkipped', { count: 2 })}`],
    [{ transferred: 1, updated: 0, skipped: 0, usual_skipped: 2 },
      `${pageT('meals.transferSuccess', { count: 1, list: 'Woche' })} ${pageT('kitchen.transferUsualSkipped', { count: 2 })}`],
  ])) {
    await withMeals({ meals: WEEK, answers: lists }, async (page) => {
      /** @type {string[]} */
      const toasts = [];
      const g = /** @type {any} */ (globalThis);
      g.window.yuvomi = { ...g.window.yuvomi, showToast: (/** @type {string} */ message) => { toasts.push(message); } };
      g.__apiStub.post = async () => ({ data: answer });
      await page.tap('[data-action="transfer-meal"]');
      assert.deepEqual(toasts, [expected]);
    });
  }
});

test('ein Rezept auf einen belegten Platz gezogen fragt erst nach: Abbrechen schreibt nichts, Bestaetigen ersetzt', async () => {
  const recipes = [{ id: 9, title: 'Curry', source: 'native', ingredients: [], meal_types: [], tags: [] }];
  await withMeals({ meals: WEEK, recipes }, async ({ container, asked, state }) => {
    /** @type {any} */
    const g = globalThis;
    /** @type {{ path: string, body: any }[]} */
    const writes = [];
    g.__apiStub.post = async (/** @type {string} */ path, /** @type {any} */ body) => {
      writes.push({ path, body });
      const curry = mealRow({ id: 50, title: 'Curry', recipe_id: 9, date: MONDAY });
      return { data: path.endsWith('/apply-plan') ? [curry] : { ...curry, id: 51, meal_type: 'breakfast' } };
    };
    /** @type {string[]} */
    const questions = [];
    let answer = false;
    g.__confirmModal = async (/** @type {string} */ question) => { questions.push(question); return answer; };
    /** Zieht das Rezept der Leiste auf den Montag. @param {string} type */
    const drop = async (type) => {
      const dataTransfer = { setData() {}, effectAllowed: '' };
      one(container, '[data-recipe-id="9"]').dispatchEvent({ type: 'dragstart', bubbles: true, dataTransfer });
      one(container, `.meal-slot[data-date="${MONDAY}"][data-type="${type}"]`).dispatchEvent({ type: 'drop', bubbles: true, dataTransfer });
      await settle(20);
    };
    const lunch = () => state.meals.filter((/** @type {any} */ m) => m.date === MONDAY && m.meal_type === 'lunch').map((/** @type {any} */ m) => m.title);
    try {
      await drop('lunch');
      assert.deepEqual(questions, [pageT('meals.replaceExistingConfirm')], 'belegt: die Rueckfrage erscheint');
      assert.deepEqual(writes.map(({ path }) => path), [], 'Abbrechen schreibt nichts');
      assert.deepEqual(asked.filter((path) => /^(?:PUT|DELETE|PATCH) /.test(path)), []);
      assert.deepEqual(lunch(), ['Linsensuppe']);

      answer = true;
      await drop('lunch');
      assert.equal(questions.length, 2);
      assert.deepEqual(writes.map(({ path, body }) => [path, body.replace_existing, ...(body.assignments ?? []).flatMap((/** @type {any} */ a) => [a.date, a.meal_type, a.recipe_id])]),
        [['/meals/apply-plan', true, MONDAY, 'lunch', 9]]);
      assert.deepEqual(lunch(), ['Curry'], 'Bestaetigen ersetzt');

      await drop('breakfast');
      assert.equal(questions.length, 2, 'ein leerer Platz fragt nicht');
      assert.equal(writes.at(-1)?.path, '/meals');
    } finally { delete g.__confirmModal; }
  });
});

// ---------------------------------------------------------------------------
// #1328: Log a planned meal as eaten from the meal read view
// ---------------------------------------------------------------------------

test('#1328: meal read view shows log-as-eaten only for recipe meals with nutrition and health write', async () => {
  const fedRecipe = { id: 9, title: 'Curry', source: 'native', servings: 4, nutrition_energy_kcal: 650, ingredients: [], meal_types: [] };
  const plainRecipe = { id: 10, title: 'Plain', source: 'native', servings: 4, ingredients: [], meal_types: [] };
  const fedMeal = mealRow({ id: 30, title: 'Curry Night', recipe_id: 9, date: MONDAY });
  const plainRecipeMeal = mealRow({ id: 31, title: 'Plain Meal', recipe_id: 10, date: MONDAY });
  const noRecipeMeal = mealRow({ id: 32, title: 'Takeout', recipe_id: null, date: MONDAY });

  const openReadActions = async (/** @type {any} */ meal, /** @type {any} */ opts = {}) => {
    /** @type {any[]} */
    const captured = [];
    const g = /** @type {any} */ (globalThis);
    const prev = g.__openDetailView;
    g.__openDetailView = (/** @type {any} */ spec) => {
    captured.push(spec);
    if (spec?.sections?.[0]?.node) g.document.body.appendChild(spec.sections[0].node);
  };
    try {
      await withMeals({
        meals: [meal],
        recipes: [fedRecipe, plainRecipe],
        answers: {
          '/health/nutrition/entries': { data: [] },
          '/family/members': { data: [{ id: 1, display_name: 'Ada' }] },
          ...opts.answers,
        },
        access: opts.access ?? 'write',
      }, async (page) => {
        if (opts.setRights) {
          const { setPermissions } = await import('../public/permissions.ts');
          setPermissions({ admin: false, modules: opts.setRights, widgets: {}, capabilities: {} });
        }
        await page.tap(`.meal-card__open[data-meal-id="${meal.id}"]`);
      });
    } finally {
      g.__openDetailView = prev;
    }
    return captured[0]?.actions ?? [];
  };

  const withFed = await openReadActions(fedMeal);
  assert.ok(withFed.some((/** @type {any} */ a) => a && a.id === 'meal-read-log-eaten'), 'recipe meal with nutrition offers log-as-eaten');

  const withPlain = await openReadActions(plainRecipeMeal);
  assert.ok(!withPlain.some((/** @type {any} */ a) => a && a.id === 'meal-read-log-eaten'), 'recipe without nutrition hides log-as-eaten');

  const withoutRecipe = await openReadActions(noRecipeMeal);
  assert.ok(!withoutRecipe.some((/** @type {any} */ a) => a && a.id === 'meal-read-log-eaten'), 'meal without recipe hides log-as-eaten');

  // meals: read + health: write must still offer log-as-eaten.
  const mealsReadHealthWrite = await openReadActions(fedMeal, {
    access: 'read',
    setRights: { meals: 'read', health: 'write' },
  });
  assert.ok(mealsReadHealthWrite.some((/** @type {any} */ a) => a && a.id === 'meal-read-log-eaten'), 'meals:read with health:write still offers log-as-eaten');

  // health: read must NOT offer log-as-eaten.
  const healthRead = await openReadActions(fedMeal, {
    setRights: { meals: 'write', health: 'read' },
  });
  assert.ok(!healthRead.some((/** @type {any} */ a) => a && a.id === 'meal-read-log-eaten'), 'health:read hides log-as-eaten');
});

test('#1328: meal read view displays who already logged the recipe on that day', async () => {
  const fedRecipe = { id: 9, title: 'Curry', source: 'native', servings: 4, nutrition_energy_kcal: 650, ingredients: [], meal_types: [] };
  const fedMeal = mealRow({ id: 30, title: 'Curry Night', recipe_id: 9, date: MONDAY });
  /** @type {any[]} */
  const captured = [];
  const g = /** @type {any} */ (globalThis);
  const prev = g.__openDetailView;
  g.__openDetailView = (/** @type {any} */ spec) => {
    captured.push(spec);
    if (spec?.sections?.[0]?.node) g.document.body.appendChild(spec.sections[0].node);
  };
  try {
    await withMeals({
      meals: [fedMeal],
      recipes: [fedRecipe],
      answers: {
        '/family/members': { data: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Bo' }] },
        '/health/nutrition/entries': {
          data: [
            { id: 101, user_id: 1, consumed_at: `${MONDAY}T12:00`, source_recipe_id: 9 },
            { id: 102, user_id: 2, consumed_at: `${MONDAY}T12:00`, source_recipe_id: 9 },
            { id: 103, user_id: 2, consumed_at: `${MONDAY}T19:00`, source_recipe_id: 9 },
          ],
        },
      },
    }, async (page) => {
      await page.tap('.meal-card__open[data-meal-id="30"]');
      await settle(20);
      const node = captured[0]?.sections?.[0]?.node;
      assert.ok(node, 'detail view node captured');
      assert.ok(node.textContent.includes('Ada'), 'shows Ada logged it');
      assert.ok(node.textContent.includes('Bo'), 'shows Bo logged it');
      assert.ok(page.asked.some((p) => p.includes(`/health/nutrition/entries?from=${MONDAY}&to=${MONDAY}&source_recipe_id=9`)));
    });
  } finally {
    g.__openDetailView = prev;
  }
});

test('#1328: log-as-eaten dialog shows already-logged badge and submits one from-meal request for two people', async () => {
  const fedRecipe = { id: 9, title: 'Curry', source: 'native', servings: 4, nutrition_energy_kcal: 650, ingredients: [], meal_types: [] };
  const fedMeal = mealRow({ id: 30, title: 'Curry Night', recipe_id: 9, date: MONDAY });
  const { __test } = await import('../public/pages/meals/index.ts');
  await withMeals({
    meals: [fedMeal],
    recipes: [fedRecipe],
    answers: {
      '/family/members': { data: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Bo' }, { id: 3, display_name: 'Cy' }] },
      '/health/caregivers/me': { data: [2] },
      '/health/nutrition/entries': { data: [{ id: 101, user_id: 2, consumed_at: `${MONDAY}T12:00`, source_recipe_id: 9 }] },
    },
  }, async ({ opened, openDialog, asked, toasts }) => {
    const g = /** @type {any} */ (globalThis);
    /** @type {{ path: string, body: any }[]} */
    const posts = [];
    g.__apiStub.post = async (/** @type {string} */ path, /** @type {any} */ body) => {
      posts.push({ path, body });
      return { data: [{ id: 1 }, { id: 2 }] };
    };
    assert.equal(typeof __test.openMealLogEatenModal, 'function', 'openMealLogEatenModal exported in __test');
    __test.openMealLogEatenModal(fedMeal, fedRecipe);
    await settle(20);
    assert.equal(opened.length, 1);
    const { panel } = await openDialog();
    // Only Ada (self) and Bo (cared for) are listed; Cy is NOT shown as a disabled checkbox.
    const boxes = panel.querySelectorAll('input[type="checkbox"][data-log-person-id]');
    assert.equal(boxes.length, 2);
    assert.equal(panel.querySelector('input[data-log-person-id="3"]'), null);
    assert.ok(panel.textContent.includes(pageT('meals.logAlreadyLoggedCount', { count: 1 })), 'shows Bo already logged');

    // Select Bo too, with 1.5 portions.
    const boBox = one(panel, 'input[data-log-person-id="2"]');
    boBox.checked = true;
    one(panel, 'input[data-log-portions="2"]').value = '1,5';

    const confirm = one(panel, '#meal-log-confirm');
    const click = () => confirm.dispatchEvent({ type: 'click', target: confirm, currentTarget: confirm, bubbles: true, preventDefault() {}, stopPropagation() {} });
    click();
    click();
    await settle(20);

    assert.equal(posts.length, 1, 'double click posts only once');
    assert.equal(posts[0].path, '/health/nutrition/entries/from-meal');
    assert.equal(posts[0].body.meal_id, 30);
    assert.equal(posts[0].body.entries.length, 2);
    assert.ok(posts[0].body.entries.some((/** @type {any} */ e) => e.user_id === 2 && e.portions === 1.5));
    assert.ok(toasts.length >= 1);
    void asked;
  });
});
