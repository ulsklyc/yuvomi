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
