/**
 * Modul: Rezepte als Programm (Phase 4, Rezepte PR 3).
 * Zweck: Die echte `render()` aus public/pages/recipes/index.ts zeichnet in den
 *        Baum aus test/fake-dom.js (test/recipes-harness.js), mit dem ECHTEN
 *        Baustein utils/master-detail.ts. Gemessen wird, was die Seite tut: was
 *        ein abgeschaltetes Modul wegnimmt und nicht mehr abfragt, wann der
 *        Sammelknopf der Zuordnung steht, was unter der Schwelle NICHT
 *        ausgewaehlt wird, was Dialoge zeigen und an den Server schicken.
 *        #3385: fuenf Zustaende, die vorher keine Suite zeichnete.
 * Ausfuehren: npm run test:recipes-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeElement } from './fake-dom.js';
import { withRecipes, recipeRow, ingredient, settle, RECIPES, PANTRY } from './recipes-harness.js';

/**
 * Das erste Element unter `root`, das `selector` trifft - Pflicht.
 * @param {any} root @param {string} selector @returns {any}
 */
const at = (root, selector) => {
  const el = root.querySelector(selector);
  assert.ok(el, `${selector} steht`);
  return el;
};
/** @param {any} root @param {string} selector @returns {any[]} */
const all = (root, selector) => [...root.querySelectorAll(selector)];
/** Die Titel der Zeilen mit „Diese Woche geplant". @param {any} container */
const plannedRows = (container) => all(container, '.recipe-row-item')
  .filter((row) => row.querySelector('.recipe-row__planned')).map((row) => at(row, '.list-row__name').textContent);
const LISTS = [{ id: 3, name: 'Wochenmarkt' }];

// ── Abgeschaltete Module (#3385, Rechte) ────────────────────────────────────

test('#3385: ist der Vorrat abgeschaltet, zeigt das Rezept nichts von ihm - auch mit Schreibrecht am Vorrat', async () => {
  const PANTRY_PARTS = '.recipe-detail__ingredient-match, [data-action="match-ingredients"], [data-action="take-from-pantry"]';
  // Gegenprobe: dasselbe Konto, das Modul an - alle drei stehen.
  await withRecipes({}, ({ pane }) => {
    assert.deepEqual(all(pane(), PANTRY_PARTS).map((el) => el.dataset.action), ['match-ingredient', 'match-ingredients', 'take-from-pantry']);
  });
  await withRecipes({ disabled: ['pantry'] }, async ({ pane, asked, opened, recipes, state }) => {
    assert.equal(all(pane(), '.recipe-detail__ingredient').length, 3, 'Vorbedingung: das Curry mit seinen Zutaten steht');
    assert.deepEqual(all(pane(), PANTRY_PARTS).map((el) => el.textContent), []);
    // Die Handlung selbst, am Markup vorbei gerufen: weder Abruf noch Dialog.
    await recipes.openPantryMatchModal(state.recipes[0], 'Kokosmilch');
    await recipes.openPantryBulkMatchModal(state.recipes[0]);
    await recipes.takeRecipeFromPantry(state.recipes[0], null);
    assert.deepEqual(asked.filter((path) => path.includes('pantry')), []);
    assert.equal(opened.length, 0);
  });
});

test('#3385: ist der Essensplan abgeschaltet, fragt die Seite ihn nicht und nennt keine Zeile geplant', async () => {
  const meals = [{ id: 1, recipe_id: 5 }, { id: 2, recipe_id: null }];
  await withRecipes({ meals }, ({ container, asked }) => {
    assert.equal(asked.filter((path) => path === '/meals').length, 1);
    assert.deepEqual(plannedRows(container), ['Porridge'], 'Gegenprobe: an nennt sie das geplante Rezept');
  });
  // Ein frueherer Besuch hatte den Plan noch geladen: auch der Rest davon geht.
  await withRecipes({ meals, disabled: ['meals'], preset: { plannedRecipeIds: new Set([12]) } }, ({ container, asked, rows }) => {
    assert.equal(rows().length, 3, 'Vorbedingung: die Liste steht');
    assert.deepEqual(asked.filter((path) => path.startsWith('/meals')), []);
    assert.deepEqual(plannedRows(container), []);
  });
});

// ── Vorrats-Zuordnung ───────────────────────────────────────────────────────

test('#3385: der Sammelknopf steht nur, solange eine Zutat offen ist; die Zeile nennt nur bestehende Zuordnungen', async () => {
  await withRecipes({ search: '?open=5' }, ({ pane }) => {
    assert.equal(at(pane(), '.split-view__detail-title').textContent, 'Porridge', 'Vorbedingung: das ganz zugeordnete Rezept');
    assert.deepEqual(all(pane(), '.recipe-detail__ingredient-match').map((el) => el.textContent), ['Haferflocken']);
    assert.equal(pane().querySelector('[data-action="match-ingredients"]'), null);
  });
  await withRecipes({ search: '?open=12' }, ({ pane }) => {
    // Je Zeile: der Name des Produkts oder nichts - kein „nicht zugeordnet" an jeder offenen Zutat.
    assert.deepEqual(all(pane(), '.recipe-detail__ingredient').map((row) => row.querySelector('.recipe-detail__ingredient-match')?.textContent ?? null),
      ['Rote Linsen', null, null]);
    assert.doesNotMatch(pane().textContent, /ingredientMatchNone/);
    const bulk = all(pane(), '[data-action="match-ingredients"]');
    assert.deepEqual(bulk.map((el) => el.textContent), ['recipes.ingredientMatchOpen{"count":2}']);
    assert.ok(at(pane(), '.recipe-detail__ingredients-section').contains(bulk[0]), 'im Abschnitt der Zutaten');
  });
});

test('Gleich geschriebene offene Zutaten sind EINE Frage: der Knopf zaehlt sie einmal, der Dialog zeigt die erste (#1448)', async () => {
  const recipes = [recipeRow(12, 'Teig', { ingredients: [
    ingredient(1, 'Salz', { quantity: '1 TL' }), ingredient(2, 'Mehl', { quantity: '300 g' }), ingredient(3, '  salz ', { quantity: '1 Prise' }),
  ] })];
  await withRecipes({ recipes }, async ({ pane, tap, openDialog }) => {
    assert.equal(all(pane(), '.recipe-detail__ingredient').length, 3, 'Vorbedingung: alle drei Zutaten stehen');
    assert.equal(at(pane(), '[data-action="match-ingredients"]').textContent, 'recipes.ingredientMatchOpen{"count":2}');
    await tap('[data-action="match-ingredients"]', pane());
    const { panel } = await openDialog();
    assert.deepEqual(all(panel, '.form-label').map((el) => el.textContent), ['1 TL · Salz', '300 g · Mehl']);
  });
});

test('Das Detail: Zutaten und Notizen stehen je unter einer Ueberschrift, eine Stufe unter dem Rezepttitel', async () => {
  await withRecipes({}, ({ pane }) => {
    assert.deepEqual(all(pane(), 'h2, h3').map((el) => [el.tagName.toLowerCase(), el.textContent]).slice(-3),
      [['h2', 'Linsencurry'], ['h3', 'recipes.ingredientsLabel'], ['h3', 'recipes.notesLabel']]);
    const sections = all(pane(), '.recipe-detail__section');
    assert.ok(sections[0].querySelector('h3') && sections[0].querySelector('.recipe-detail__ingredients'));
    assert.ok(sections[1].querySelector('h3') && sections[1].querySelector('.recipe-detail__notes'));
  });
});

// ── Gruppen der Zutaten (#2822) ─────────────────────────────────────────────

test('#2822, #4004: die Gruppe steht als Ueberschrift ueber ihrer eigenen Liste statt in einem li; Markup bleibt Text; ohne Gruppen bleibt es eine ul', async () => {
  const lines = (/** @type {(string|null)[]} */ titles) => titles.map((title, i) => ingredient(i + 1, `z${i + 1}`, { quantity: '100 g', group_title: title }));
  const structure = (/** @type {any} */ root) => [...at(root, '.recipe-detail__ingredients').children].map((el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'h4') return [tag, el.textContent];
    if (tag === 'ul') return [tag, el.getAttribute('role'), el.getAttribute('aria-labelledby'), all(el, 'li').map((li) => at(li, '.recipe-detail__ingredient-name').textContent)];
    return [tag, at(el, '.recipe-detail__ingredient-name').textContent];
  });
  await withRecipes({ recipes: [recipeRow(12, 'Kuchen', { servings: 2, ingredients: lines(['Teig', null, '<b>Füllung</b>']) })] }, ({ pane }) => {
    const wrap = at(pane(), '.recipe-detail__ingredients');
    assert.equal(wrap.tagName.toLowerCase(), 'div');
    const [h1, , h2] = [...wrap.children];
    assert.ok(h1.id && h2.id && h1.id !== h2.id, 'jede Gruppierung bekommt eine eigene ID');
    assert.deepEqual(structure(pane()), [
      ['h4', 'Teig'], ['ul', 'list', h1.id, ['z1', 'z2']],
      ['h4', '<b>Füllung</b>'], ['ul', 'list', h2.id, ['z3']],
    ]);
    assert.equal(all(pane(), 'li').length, 3, 'nur Zutaten sind Listeneintraege, keine Ueberschrift');
    assert.equal(all(pane(), '.recipe-detail__ingredient').length, 3, 'eine Ueberschrift zaehlt nicht als Zutat');
    assert.equal(all(pane(), 'li h4').length, 0, 'keine Ueberschrift steckt in einem li');
  });
  await withRecipes({ recipes: [recipeRow(12, 'Sosse', { ingredients: lines([null, null, 'Sauce', null]) })] }, ({ pane }) => {
    const wrap = at(pane(), '.recipe-detail__ingredients');
    assert.equal(wrap.tagName.toLowerCase(), 'div');
    const [, h, ] = [...wrap.children];
    assert.deepEqual(structure(pane()), [
      ['ul', 'list', null, ['z1', 'z2']],
      ['h4', 'Sauce'], ['ul', 'list', h.id, ['z3', 'z4']],
    ]);
    assert.equal(all(pane(), 'li').length, 4);
    assert.equal(all(pane(), 'h4').length, 1);
  });
  await withRecipes({ recipes: [recipeRow(12, 'Kuchen', { ingredients: lines([null, '  ']) })] }, ({ pane }) => {
    const wrap = at(pane(), '.recipe-detail__ingredients');
    assert.equal(wrap.tagName.toLowerCase(), 'ul');
    assert.deepEqual(structure(pane()), [['li', 'z1'], ['li', 'z2']]);
    assert.equal(pane().querySelector('h4'), null);
  });
});

// ── Zubereitung (#1751) ─────────────────────────────────────────────────────

test('#1751: die Zubereitung steht als eigener Abschnitt direkt unter den Zutaten; leer gibt es keinen', async () => {
  const steps = 'Zwiebeln hacken.\n<b>Anbraten</b>';
  const recipes = [recipeRow(12, 'Curry', { ingredients: [ingredient(1, 'Salz')], preparation: steps, notes: 'Scharf' })];
  await withRecipes({ recipes }, ({ pane }) => {
    assert.deepEqual(all(pane(), '.recipe-detail__section h3').map((el) => el.textContent),
      ['recipes.ingredientsLabel', 'recipes.preparationLabel', 'recipes.notesLabel']);
    // Klartext: Zeilen bleiben Zeilen, Markup bleibt Text.
    assert.equal(at(pane(), '.recipe-detail__preparation').textContent, steps);
  });
  await withRecipes({}, ({ pane }) => {
    assert.equal(pane().querySelector('.recipe-detail__preparation'), null);
    assert.doesNotMatch(pane().textContent, /preparationLabel/);
  });
});

test('#1751: Suche und Duplizieren nehmen die Zubereitung mit', async () => {
  const recipes = [recipeRow(12, 'Curry', { preparation: 'Kurz ziehen lassen' }), recipeRow(13, 'Brot', {})];
  await withRecipes({ recipes, preset: { query: 'ziehen' } }, ({ rows }) => {
    assert.deepEqual(rows(), ['Curry']);
  });
  const answers = { 'POST /recipes': { data: recipeRow(40, 'Curry (Kopie)') } };
  await withRecipes({ recipes, answers }, async ({ recipes: page, state, bodies }) => {
    await page.duplicateRecipe(state.recipes.find((/** @type {any} */ r) => r.id === 12));
    assert.equal(/** @type {any} */ (bodies.at(-1)).preparation, 'Kurz ziehen lassen');
  });
});

test('#3385: beide Zuordnungsdialoge sind kleine Dialoge, nennen ihre Reichweite und fragen nach dem Produkt', async () => {
  await withRecipes({}, async ({ pane, tap, openDialog, opened }) => {
    await tap('[data-action="match-ingredient"]', pane());
    const single = await openDialog();
    assert.equal(single.config.size, 'sm');
    assert.equal(single.config.title, 'recipes.ingredientMatchTitle{"name":"Linsen"}');
    assert.deepEqual(all(single.panel, '.form-hint').map((el) => el.textContent), ['recipes.ingredientMatchHint']);
    assert.deepEqual(all(single.panel, 'option').map((el) => [el.getAttribute('value'), el.hasAttribute('selected')]),
      [['', false], ['34', false], ['31', true], ['33', false]], 'die Produkte in der Reihenfolge der Antwort, das zugeordnete gewaehlt');
    assert.equal(all(single.panel, 'option')[0].textContent, 'recipes.ingredientMatchNone');

    await tap('[data-action="match-ingredients"]', pane());
    const bulk = await openDialog();
    assert.equal(bulk.config.size, 'sm');
    assert.deepEqual(all(bulk.panel, '.form-hint').map((el) => el.textContent), ['recipes.ingredientMatchBulkHint']);
    assert.deepEqual(all(bulk.panel, '.form-label').map((el) => el.textContent), ['1 Dose · Kokosmilch', '2 · Limette']);
    assert.equal(opened.length, 2);
  });
});

test('Zuordnen: der Sammeldialog schickt das Produkt je gewaehlter Zutat, danach zaehlt der Knopf neu', async () => {
  const answers = {
    'PUT /recipes/12/ingredient-match': (/** @type {string} */ _path, /** @type {any} */ body) => ({
      data: { pantry_product_id: body.pantryProductId, pantry_product_name: 'Kokosmilch' },
    }),
  };
  await withRecipes({ answers }, async ({ pane, tap, openDialog, asked, bodies }) => {
    await tap('[data-action="match-ingredients"]', pane());
    const { panel } = await openDialog();
    // Das ERSTE Feld bleibt leer: wer nach der Stelle in der Auswahl statt nach dem Feld zaehlt, trifft die falsche Zutat.
    at(panel, '#pantry-bulk-match-0').value = '';
    at(panel, '#pantry-bulk-match-1').value = '34';
    await tap('#pantry-bulk-match-save', panel);
    assert.deepEqual(asked.filter((path) => path.startsWith('PUT')), ['PUT /recipes/12/ingredient-match'], 'die leere Auswahl schickt nichts');
    assert.deepEqual(bodies.at(-1), { name: 'Limette', pantryProductId: 34 });
    assert.deepEqual(all(pane(), '.recipe-detail__ingredient').map((row) => row.querySelector('.recipe-detail__ingredient-match')?.textContent ?? null),
      ['Rote Linsen', null, 'Kokosmilch']);
    assert.equal(at(pane(), '[data-action="match-ingredients"]').textContent, 'recipes.ingredientMatchOpen{"count":1}');
  });
});

// ── Liste + Detail ──────────────────────────────────────────────────────────

test('#3385: unter der Schwelle waehlt die Seite ihr eigenes neues Rezept nicht aus; daneben schon', async () => {
  const copy = recipeRow(40, 'Auflauf (Kopie)', { ingredients: [ingredient(401, 'Nudeln', { quantity: '500 g' })] });
  // Der Quellenfilter zeigt nur Mealie; die Kopie ist ein eigenes Rezept und faellt heraus.
  const options = { answers: { 'POST /recipes': { data: copy } }, preset: { sourceFilter: 'mealie' } };
  await withRecipes({ ...options, split: false }, async ({ recipes, state, rows, container, pane, sheets }) => {
    assert.deepEqual(rows(), ['Auflauf'], 'Vorbedingung: der Filter steht');
    await recipes.duplicateRecipe(state.recipes[2]);
    assert.equal(state.recipes.length, 4, 'Vorbedingung: die Kopie ist da');
    assert.equal(state.sourceFilter, 'mealie', 'ohne Spalte faellt der Filter nicht');
    assert.deepEqual(rows(), ['Auflauf']);
    assert.equal(globalThis.location.search, '');
    assert.equal(container.querySelector('.recipe-row-item [aria-current], .recipe-row-item[aria-current]'), null);
    assert.equal(pane().querySelector('.split-view__detail-title'), null, 'die Spalte ist nicht gezeichnet');
    assert.equal(sheets.length, 0);
  });
  await withRecipes({ ...options, split: true }, async ({ recipes, state, rows, pane }) => {
    await recipes.duplicateRecipe(state.recipes[2]);
    assert.equal(state.sourceFilter, 'all');
    assert.deepEqual(rows(), ['Linsencurry', 'Porridge', 'Auflauf', 'Auflauf (Kopie)']);
    assert.equal(globalThis.location.search, '?open=40');
    assert.equal(at(pane(), '.split-view__detail-title').textContent, 'Auflauf (Kopie)');
  });
});

test('Unter der Schwelle oeffnet die Zeile das Rezept als Leseblatt: derselbe Inhalt wie die Spalte, nichts klappt auf', async () => {
  let inPane = '';
  /** @param {any} root */
  const content = (root) => all(root, '.recipe-detail__ingredient, .recipe-detail__notes, .recipe-detail__actions > *').map((el) => el.textContent).join('|');
  await withRecipes({ lists: LISTS }, ({ pane }) => { inPane = content(pane()); });
  assert.match(inPane, /^200 gLinsen.*Mit Limette servieren\..*recipes\.openLink$/);
  await withRecipes({ lists: LISTS, split: false }, async ({ container, tap, sheets }) => {
    const toggle = at(container, '.recipe-row-item[data-id="12"] .recipe-row__toggle');
    assert.equal(toggle.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(toggle.getAttribute('aria-expanded'), null);
    const before = all(container, '.recipe-row-item *').length;
    await tap('.recipe-row-item[data-id="12"] .recipe-row__toggle');
    assert.deepEqual(sheets.map((s) => [s.title, s.key]), [['Linsencurry', 'recipe:12']]);
    assert.equal(content(sheets[0].sections[0].node), inPane);
    assert.equal(all(container, '.recipe-row-item *').length, before, 'in der Zeile kam nichts dazu');
  });
});

test('Der Fuss: Bearbeiten ist der eine Primaerknopf am Ende und legt sich in die Spalte, Duplizieren steht im Mehr-Menue', async () => {
  await withRecipes({}, async ({ pane, tap, docked, opened }) => {
    const buttons = all(at(pane(), '.detail-view__footer'), 'button');
    const primary = buttons.filter((el) => el.classList.contains('btn--primary'));
    assert.deepEqual(primary.map((el) => el.id), ['recipes-detail-edit']);
    assert.equal(buttons.at(-1), primary[0]);
    await tap('#recipes-detail-edit', pane());
    assert.equal(docked.length, 1);
    assert.equal(docked[0], pane(), 'das Formular legt sich in die Spalte');
    assert.equal(opened.at(-1).title, 'recipes.editRecipe');
  });
  await withRecipes({ split: false }, async ({ tap, sheets }) => {
    await tap('.recipe-row-item[data-id="12"] .recipe-row__toggle');
    assert.deepEqual(sheets[0].actions.filter((/** @type {any} */ a) => a.more).map((/** @type {any} */ a) => a.id), ['recipe-detail-duplicate']);
  });
});

test('Der Rezept-Link traegt nur eine Web-Adresse; eine andere bekommt keinen Link', async () => {
  const withUrl = (/** @type {string} */ recipe_url) => [recipeRow(12, 'Curry', { recipe_url })];
  await withRecipes({ recipes: withUrl('https://example.org/curry') }, ({ pane }) => {
    assert.equal(at(pane(), '.recipe-detail__actions a').getAttribute('href'), 'https://example.org/curry');
  });
  await withRecipes({ recipes: withUrl('javascript:alert(1)') }, ({ pane }) => {
    assert.equal(at(pane(), '.split-view__detail-title').textContent, 'Curry', 'Vorbedingung: das Rezept steht');
    assert.equal(pane().querySelector('a'), null);
  });
});

test('Ein Deep-Link schlaegt Suche und Quellenfilter eines frueheren Besuchs; ohne ihn bleiben beide stehen (#936)', async () => {
  const preset = { query: 'Nudeln', sourceFilter: 'mealie' };
  await withRecipes({ preset }, ({ rows }) => assert.deepEqual(rows(), ['Auflauf']));
  await withRecipes({ preset, search: '?open=5' }, ({ rows, pane, container }) => {
    assert.deepEqual(rows(), ['Linsencurry', 'Porridge', 'Auflauf']);
    assert.equal(at(pane(), '.split-view__detail-title').textContent, 'Porridge');
    assert.equal(at(container, '#recipes-search').value, '', 'das Suchfeld nennt den alten Begriff nicht mehr');
  });
});

test('R24 S9: „Diese Woche geplant" steht nur, wenn nicht alle Rezepte geplant sind', async () => {
  await withRecipes({ meals: [{ recipe_id: 8 }, { recipe_id: 12 }] }, ({ container }) => {
    assert.deepEqual(plannedRows(container), ['Linsencurry', 'Auflauf']);
  });
  await withRecipes({ meals: [{ recipe_id: 8 }, { recipe_id: 12 }, { recipe_id: 5 }] }, ({ container }) => {
    assert.deepEqual(plannedRows(container), []);
  });
  // Gemessen an der ganzen Sammlung, nicht an der Suche: ein Treffer verliert sein Wort nicht, weil er allein steht.
  await withRecipes({ meals: [{ recipe_id: 8 }], preset: { query: 'Nudeln' } }, ({ container, rows }) => {
    assert.deepEqual(rows(), ['Auflauf'], 'Vorbedingung: die Suche laesst eine Zeile');
    assert.deepEqual(plannedRows(container), ['Auflauf']);
  });
});

test('Die Zeile: Zutatenzahl im Slot unter dem Namen, jede Handlung im Mehr-Menue mit eigener ID', async () => {
  await withRecipes({}, ({ container }) => {
    assert.deepEqual(all(container, '.recipe-row__sub > .list-row__meta').map((el) => el.textContent),
      [3, 1, 1].map((count) => `meals.ingredientCount{"count":${count}}`));
    const menus = all(container, '.recipe-row__more').map((el) => [at(el, '[popover]').id, all(el, '[popover] [data-action]').map((b) => b.dataset.action)]);
    assert.deepEqual(menus, [
      ['recipe-menu-12', ['edit', 'duplicate', 'delete']],
      ['recipe-menu-5', ['edit', 'duplicate', 'delete']],
      ['recipe-menu-8', ['duplicate']],
    ]);
    assert.equal(at(container, '.recipes-page').dataset.popoverMenus, 'true', 'die Menues haengen an der stabilen Seitenwurzel');
    for (const row of all(container, '.recipe-row-item')) {
      for (const action of all(row, '[data-action]:not(.recipe-row__toggle)')) assert.ok(action.closest('.recipe-row__more'), 'keine Handlung neben dem Menue');
    }
  });
});

test('Die Suche ist ein Feld im Kopf, und die Trailing-Zone der Kuechen-Leiste traegt ihren Schalter', async () => {
  await withRecipes({}, ({ container }) => {
    const search = at(container, '.page-toolbar .page-search');
    for (const cls of ['page-toolbar__center', 'page-search--field']) assert.ok(search.classList.contains(cls), cls);
    assert.ok(at(container, '.kitchen-tabs-bar__trailing > .recipes-search-toggle'), 'der Schalter steht in der Leiste, nicht im Kopf');
  });
});

test('Ein Fall ueber 200 ms: die Zahlen der Kuechen-Leiste kommen, ohne zu den Abrufen der Seite zu zaehlen', async () => {
  await withRecipes({ summary: { shopping: { open: 4 } } }, async ({ container, asked, bodies, background }) => {
    const badge = at(container, '.kitchen-tabs-bar [data-tab-id="/shopping"] .sub-tab__badge');
    const [before, bodiesBefore] = [asked.length, bodies.length];
    // Die Leiste fragt 200 ms nach dem Zeichnen (refreshKitchenBadges).
    for (let i = 0; i < 100 && !badge.textContent; i += 1) await new Promise((r) => { setTimeout(r, 20); });
    assert.equal(badge.textContent, '4', 'der Einkauf traegt seine Zahl');
    assert.equal(background.length, 1);
    assert.match(background[0], /^\/kitchen\/summary\?today=/);
    assert.deepEqual([asked.length, bodies.length], [before, bodiesBefore], 'wer den letzten Abruf der Seite liest, liest nicht den der Leiste');
  });
});

// ── Portionen und Formular ──────────────────────────────────────────────────

test('Portionen: der Stepper im Kopf der Zutaten rechnet die Mengen um, Einkaufsliste und Essensplan bekommen die Wahl', async () => {
  const answers = {
    'POST /recipes/12/to-shopping-list': { data: { transferred: 0, skipped: 0 } },
    'POST /meals': { data: { id: 70 } },
  };
  await withRecipes({ lists: LISTS, answers }, async ({ pane, tap, openDialog, asked, bodies }) => {
    const quantities = () => all(pane(), '.recipe-detail__ingredient-quantity').map((el) => el.textContent);
    assert.deepEqual(quantities(), ['200 g', '1 Dose', '2']);
    for (let i = 0; i < 4; i += 1) await tap('.recipe-detail__section-head [data-servings-step="1"]', pane());
    assert.deepEqual(quantities(), ['400 g', '2 Dose', '4'], 'von 4 auf 8 Portionen: das Doppelte');
    await tap('[data-action="to-shopping"]', pane());
    assert.equal(asked.at(-1), 'POST /recipes/12/to-shopping-list');
    assert.deepEqual(bodies.at(-1), { listId: 3, quantities: ['400 g', '2 Dose', '4'], ingredientIds: [121, 122, 123] });

    await tap('[data-action="add-to-meals"]', pane());
    const { panel } = await openDialog();
    at(panel, '[data-action="close-modal"]');
    at(panel, '#plan-date').value = '2026-12-24';
    at(panel, '#plan-type').value = 'lunch';
    await tap('#plan-confirm', panel);
    assert.equal(asked.at(-1), 'POST /meals');
    const body = /** @type {any} */ (bodies.at(-1));
    assert.deepEqual([body.recipe_id, body.date, body.meal_type], [12, '2026-12-24', 'lunch']);
    assert.deepEqual(body.ingredients.map((/** @type {any} */ i) => [i.name, i.quantity]), [['Linsen', '400 g'], ['Kokosmilch', '2 Dose'], ['Limette', '4']]);
  });
});

test('Auf die Einkaufsliste: der Knopf ist gesperrt, solange die Uebernahme laeuft, und danach wieder frei', async () => {
  /** @type {(value: unknown) => void} */
  let finish = () => {};
  const answers = { 'POST /recipes/12/to-shopping-list': () => new Promise((resolve) => { finish = resolve; }) };
  await withRecipes({ lists: LISTS, answers }, async ({ pane, tap, asked }) => {
    const button = await tap('[data-action="to-shopping"]', pane());
    assert.equal(asked.at(-1), 'POST /recipes/12/to-shopping-list', 'Vorbedingung: die Uebernahme laeuft');
    assert.equal(button.disabled, true);
    finish({ data: { transferred: 0, skipped: 3 } });
    await settle();
    assert.equal(button.disabled, false);
  });
});

test('Formular: die Mahlzeiten sind eine benannte Gruppe aus Umschalt-Chips, gespeichert wird, was gedrueckt ist', async () => {
  const answers = { 'PUT /recipes/12': (/** @type {string} */ _path, /** @type {any} */ body) => ({ data: { ...RECIPES[0], ...body } }) };
  await withRecipes({ answers }, async ({ tap, pane, openDialog, bodies, asked, fieldErrors }) => {
    await tap('#recipes-detail-edit', pane());
    const { panel } = await openDialog();
    const group = at(panel, '#recipe-meal-types');
    assert.equal(group.getAttribute('role'), 'group');
    assert.equal(at(panel, `#${group.getAttribute('aria-labelledby')}`).textContent, 'meals.mealTypeLabel');
    const chips = all(group, 'button.filter-chip');
    const pressed = () => chips.filter((el) => el.getAttribute('aria-pressed') === 'true').map((el) => el.dataset.mealType);
    assert.deepEqual(chips.map((el) => el.dataset.mealType), ['breakfast', 'lunch', 'dinner', 'snack'], 'jeder Chip nennt seinen Ton');
    assert.deepEqual(pressed(), ['lunch', 'dinner']);
    assert.equal(group.querySelector('input[type="checkbox"], .meal-type-badge'), null);
    await tap('[data-meal-type="lunch"]', group);
    await tap('[data-meal-type="snack"]', group);

    // Portionen: 1 bis 99; etwas anderes sagt es am Feld und schickt nichts.
    const servings = at(panel, '#recipe-servings');
    assert.deepEqual([servings.getAttribute('min'), servings.getAttribute('max'), servings.value], ['1', '99', '4']);
    servings.value = '100';
    await tap('#recipe-save', panel);
    assert.deepEqual(fieldErrors.map(([el, message]) => [el.id, message]), [['recipe-servings', 'recipes.servingsInvalid']]);
    assert.equal(asked.filter((path) => path.startsWith('PUT')).length, 0);
    servings.value = '6';
    await tap('#recipe-save', panel);
    assert.equal(asked.at(-1), 'PUT /recipes/12');
    const body = /** @type {any} */ (bodies.at(-1));
    assert.deepEqual([body.meal_types, body.servings], [['dinner', 'snack'], 6]);
  });
});

test('#1751: das Formular fuehrt die Zubereitung auf der oberen Ebene und schickt sie mit', async () => {
  const recipes = [recipeRow(12, 'Curry', { preparation: 'Hacken.\nBraten.' })];
  const answers = { 'PUT /recipes/12': (/** @type {string} */ _path, /** @type {any} */ body) => ({ data: { ...recipes[0], ...body } }) };
  await withRecipes({ recipes, answers }, async ({ tap, pane, openDialog, bodies }) => {
    await tap('#recipes-detail-edit', pane());
    const { panel } = await openDialog();
    const field = at(panel, '#recipe-preparation');
    assert.equal(field.value, 'Hacken.\nBraten.');
    assert.equal(field.getAttribute('maxlength'), '20000');
    assert.ok(!at(panel, '.form-advanced').contains(field), 'nicht unter „Weitere Angaben"');
    field.value = '  Kochen.\nServieren.  ';
    await tap('#recipe-save', panel);
    assert.equal(/** @type {any} */ (bodies.at(-1)).preparation, 'Kochen.\nServieren.');
  });
});

test('Formular: „Zutat hinzufuegen" ist der sekundaere Knopf mit dem Plus zuerst und legt eine leere Zeile an', async () => {
  await withRecipes({}, async ({ tap, pane, openDialog }) => {
    await tap('#recipes-detail-edit', pane());
    const { panel } = await openDialog();
    const add = at(panel, '#recipe-add-ingredient');
    assert.deepEqual([...add.classList].filter((cls) => cls.startsWith('btn')), ['btn', 'btn--secondary']);
    // Der erste Knoten mit Inhalt, Text eingeschlossen; Kommentare sind die Marken von lit.
    const first = [...add.childNodes].find((node) => node.nodeType !== 8 && (node.nodeType !== 3 || node.textContent.trim()));
    assert.equal(first.dataset?.lucide, 'plus');
    assert.equal(all(panel, '.ingredient-row').length, 3);
    await tap('#recipe-add-ingredient', panel);
    assert.deepEqual(all(panel, '.ingredient-row__name').map((el) => el.value), ['Linsen', 'Kokosmilch', 'Limette', '']);
  });
});

test('#1507: jedes Feld einer Zutat nennt seine Zeile, auch nach Hinzufuegen und Entfernen', async () => {
  await withRecipes({}, async ({ tap, pane, openDialog }) => {
    await tap('#recipes-detail-edit', pane());
    const { panel } = await openDialog();
    const first = all(panel, '.ingredient-row')[0];
    assert.deepEqual(all(first, '.ingredient-row__label').map((el) => el.textContent), ['meals.ingredientNamePlaceholder', 'meals.ingredientQtyPlaceholder', 'meals.ingredientCategoryLabel'], 'written out, not only in the placeholder');
    assert.equal(all(first, '.ingredient-row__qty')[0].getAttribute('placeholder'), 'meals.ingredientQtyExample', 'the quantity shows how to write one');
    const names = (/** @type {string} */ part) => all(panel, `.ingredient-row__${part}`).map((el) => el.getAttribute('aria-label'));
    const places = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => `meals.ingredientNamePlaceholder ${i + 1}`);
    assert.deepEqual(names('name'), places(3));
    await tap('#recipe-add-ingredient', panel);
    assert.deepEqual(names('name'), places(4));
    await tap('[data-action="remove-ingredient"]', panel);
    assert.deepEqual(names('name'), places(3), 'die Nummern ruecken nach');
    assert.deepEqual(names('qty'), places(3).map((place) => `meals.ingredientQtyPlaceholder, ${place}`));
    assert.deepEqual(names('cat'), places(3).map((place) => `meals.ingredientCategoryLabel, ${place}`));
  });
});

test('#1507: "Bild entfernen" steht nur da, wenn es ein Bild gibt, und die Beschriftung gehoert zum Dateifeld', async () => {
  for (const hasImage of [false, true]) {
    await withRecipes({ recipes: [recipeRow(12, 'Curry', { has_own_image: hasImage })] }, async ({ tap, pane, openDialog }) => {
      await tap('#recipes-detail-edit', pane());
      const { panel } = await openDialog();
      const remove = at(panel, '#recipe-image-remove');
      assert.equal(remove.hidden, !hasImage, `Bild: ${hasImage}`);
      assert.equal(at(panel, '#recipe-image-group .form-label').getAttribute('for'), 'recipe-image');
      if (!hasImage) return;
      await tap('#recipe-image-remove', panel);
      assert.equal(remove.hidden, true, 'nach dem Entfernen gibt es nichts mehr zu entfernen');
    });
  }
});

// ── Schliessen ohne Anfrage ─────────────────────────────────────────────────

test('Abbrechen schliesst jeden Dialog OHNE force: die Frage nach ungespeicherten Aenderungen bleibt (#1997: nur den eigenen)', async () => {
  for (const [open, cancel] of [
    ['#recipes-detail-edit', '#recipe-cancel'],
    ['[data-action="match-ingredient"]', '#pantry-match-cancel'],
    ['[data-action="match-ingredients"]', '#pantry-bulk-match-cancel'],
  ]) {
    await withRecipes({}, async ({ pane, tap, openDialog, closed, asked }) => {
      await tap(open, pane());
      const { panel } = await openDialog();
      const before = asked.length;
      assert.deepEqual(closed, [], `${cancel}: Vorbedingung: noch offen`);
      await tap(cancel, panel);
      assert.deepEqual(closed, [{ context: 'test-modal-context' }], cancel);
      assert.equal(asked.length, before, `${cancel}: keine Anfrage`);
    });
  }
});

test('Loeschen im Formular und ein Sammeldialog ohne Auswahl schliessen MIT force, ohne Anfrage', async () => {
  await withRecipes({}, async ({ container, pane, tap, openDialog, closed, asked }) => {
    await tap('#recipes-detail-edit', pane());
    const { panel } = await openDialog();
    assert.ok(at(panel, '#recipe-delete').classList.contains('btn--danger-outline'));
    await tap('#recipe-delete', panel);
    assert.deepEqual(closed, [{ force: true, context: 'test-modal-context' }]);
    assert.deepEqual(all(container, '.recipe-row-item').filter((row) => row.style.display === 'none').map((row) => row.dataset.id), ['12'], 'seine Zeile ist sofort weg');
    assert.deepEqual(asked.filter((path) => path.startsWith('DELETE')), [], 'geloescht wird erst nach der Frist');
  });
  await withRecipes({}, async ({ pane, tap, openDialog, closed, asked }) => {
    await tap('[data-action="match-ingredients"]', pane());
    const { panel } = await openDialog();
    for (const field of ['#pantry-bulk-match-0', '#pantry-bulk-match-1']) at(panel, field).value = '';
    await tap('#pantry-bulk-match-save', panel);
    assert.deepEqual(closed, [{ force: true, context: 'test-modal-context' }]);
    assert.deepEqual(asked.filter((path) => path.startsWith('PUT')), []);
  });
});

// ── What can I cook? (#1688) ────────────────────────────────────────────────

/** @param {string} status @param {number} i @param {number} o @param {number} u */
const reading = (status, i, o, u) => ({ status, in_stock_count: i, out_of_stock_count: o, unknown_count: u });
/** @param {number} id @param {string} name @param {'in_stock' | 'out_of_stock' | 'unknown'} stock */
const stocked = (id, name, stock) => ingredient(id, name, stock === 'unknown'
  ? { pantry_stock_status: stock }
  : { pantry_product_id: id, pantry_product_name: name, pantry_stock_status: stock });

const cookRecipes = () => [
  recipeRow(1, 'Ready Dish', { ingredients: [stocked(11, 'Oats', 'in_stock')], cookability: reading('ready', 1, 0, 0) }),
  recipeRow(2, 'Open Dish', {
    ingredients: [stocked(21, 'Rice', 'in_stock'), stocked(22, 'Spice', 'unknown')], cookability: reading('unknown', 1, 0, 1),
  }),
  recipeRow(3, 'Missing Dish', {
    ingredients: [stocked(31, 'Milk', 'out_of_stock'), stocked(32, 'Sugar', 'unknown')], cookability: reading('missing', 0, 1, 1),
  }),
  recipeRow(4, 'Blank Dish', { ingredients: [stocked(41, 'Beans', 'unknown')], cookability: reading('unknown', 0, 0, 1) }),
];
/** @param {any} container @param {number} id */
const stockLine = (container, id) => container.querySelector(`.recipe-row-item[data-id="${id}"] .recipe-row__stock`)?.textContent ?? null;

test('#1688: "Can cook" keeps only the confirmed recipes; unknown is never worded as out of stock', async () => {
  await withRecipes({ recipes: cookRecipes(), search: '?open=2' }, async ({ container, pane, rows, tap }) => {
    assert.equal(stockLine(container, 1), 'recipes.cookableReady');
    assert.equal(stockLine(container, 2), 'recipes.stockUnknown{"count":1}');
    assert.equal(stockLine(container, 3), 'recipes.stockOutOfStock{"count":1}');
    assert.equal(stockLine(container, 4), null, 'nothing confirmed, nothing said');
    assert.equal(at(pane(), '.recipe-detail__cookability').textContent, 'recipes.stockInStock{"count":1} · recipes.stockUnknown{"count":1}');
    assert.deepEqual(all(pane(), '.recipe-detail__ingredient-stock').map((el) => el.textContent), ['recipes.stockBadgeInStock']);

    const bar = at(container, '#recipes-cookable-filters');
    assert.equal(at(bar, '.filter-chip__count').textContent, '1');
    await tap('[data-cookable-filter]', bar);
    assert.deepEqual(rows(), ['Ready Dish']);
    assert.equal(at(bar, '[data-cookable-filter]').getAttribute('aria-pressed'), 'true');
    await tap('[data-cookable-filter]', bar);
    assert.equal(rows().length, 4);
  });
});

test('#1688: no pantry access, or nothing confirmed, leaves no chip and no stock line', async () => {
  const PARTS = '.recipe-row__stock, .recipe-detail__cookability, .recipe-detail__ingredient-stock';
  // Even with stale readings in the loaded answer.
  await withRecipes({ recipes: cookRecipes(), access: { pantry: 'none' }, search: '?open=2' }, ({ container }) => {
    assert.equal(all(container, PARTS).length, 0);
  });
  await withRecipes({ recipes: cookRecipes(), access: { pantry: 'none' }, preset: { cookableOnly: true } }, ({ container, rows }) => {
    assert.equal(at(container, '#recipes-cookable-filters').hidden, true);
    assert.equal(rows().length, 4, 'a filter left from before hides nothing');
  });
  await withRecipes({ recipes: [cookRecipes()[3]] }, ({ container }) => {
    assert.equal(at(container, '#recipes-cookable-filters').hidden, true);
  });
});

test('#1688: clearing a match redraws the row, the chip and the pressed filter', async () => {
  const recipes = cookRecipes();
  const cleared = {
    data: { name: 'Oats', ingredient_key: 'oats', pantry_product_id: null, pantry_product_name: null, pantry_stock_status: 'unknown' },
  };
  await withRecipes({ recipes, preset: { cookableOnly: true }, answers: { 'PUT /recipes/1/ingredient-match': cleared } }, async ({ container, pane, rows, tap, openDialog }) => {
    assert.deepEqual(rows(), ['Ready Dish']);
    await tap('[data-action="match-ingredient"]', pane());
    const { panel } = await openDialog();
    at(panel, '#pantry-match-select').value = '';
    await tap('#pantry-match-save', panel);
    assert.deepEqual(rows(), [], 'no longer cookable, so the pressed filter drops it');
    assert.equal(at(container, '#recipes-cookable-filters').hidden, false, 'the switch stays with the empty list');
    assert.equal(at(container, '#recipes-cookable-filters .filter-chip__count').textContent, '0');
  });
});

test('#1688: an ingredient the server no longer has leaves the reading too', async () => {
  const gone = () => { throw Object.assign(new Error('gone'), { status: 404, data: { reason: 'recipes_ingredient_not_found' } }); };
  const answers = { 'PUT /recipes/3/ingredient-match': gone };
  await withRecipes({ recipes: cookRecipes(), search: '?open=3', answers }, async ({ container, pane, tap, openDialog }) => {
    assert.equal(stockLine(container, 3), 'recipes.stockOutOfStock{"count":1}');
    await tap('[data-action="match-ingredient"]', pane());
    const { panel } = await openDialog();
    await tap('#pantry-match-save', panel);
    assert.equal(stockLine(container, 3), null, 'Milk is gone, nothing confirmed is left');
  });
});

test('#1688: a new recipe that "Can cook" would hide drops the filter and is shown', async () => {
  const answers = { 'POST /recipes': { data: recipeRow(40, 'Copy', { cookability: reading('unknown', 0, 0, 0) }) } };
  await withRecipes({ recipes: cookRecipes(), answers, preset: { cookableOnly: true } }, async ({ recipes: page, state, rows }) => {
    await page.duplicateRecipe(state.recipes[0]);
    assert.equal(state.cookableOnly, false);
    assert.ok(rows().includes('Copy'));
  });
});

test('#1688: after a take the new readings are drawn; a failed read keeps the list', async () => {
  const take = { data: { taken: [], skipped: [], changes: [{ pantry_item_id: 1, quantity_taken: 1 }] } };
  const after = cookRecipes();
  after[0] = recipeRow(1, 'Ready Dish', { ingredients: [stocked(11, 'Oats', 'out_of_stock')], cookability: reading('missing', 0, 1, 0) });
  for (const fails of [false, true]) {
    let reads = 0;
    const answers = {
      'POST /recipes/1/take-from-pantry': take,
      '/recipes': () => {
        reads += 1;
        if (reads === 1) return { data: cookRecipes() };
        if (fails) throw Object.assign(new Error('offline'), { status: 0 });
        return { data: structuredClone(after) };
      },
    };
    await withRecipes({ answers }, async ({ container, pane, rows, tap }) => {
      await tap('[data-action="take-from-pantry"]', pane());
      await settle();
      assert.equal(reads, 2);
      assert.equal(rows().length, 4);
      assert.equal(stockLine(container, 1), fails ? 'recipes.cookableReady' : 'recipes.stockOutOfStock{"count":1}');
    });
  }
});

test('#1688: an open link and the empty search result both let go of "Can cook"', async () => {
  await withRecipes({ recipes: cookRecipes(), search: '?open=2', preset: { cookableOnly: true } }, ({ state, rows }) => {
    assert.equal(state.cookableOnly, false);
    assert.equal(rows().length, 4);
  });
  await withRecipes({ recipes: cookRecipes().slice(1), preset: { cookableOnly: true } }, async ({ container, state, rows, tap }) => {
    assert.deepEqual(rows(), []);
    await tap('button', at(container, '#recipes-list'));
    assert.equal(state.cookableOnly, false);
    assert.equal(rows().length, 3);
  });
});

test('#1688: undoing a take reads the stock again', async () => {
  const after = cookRecipes();
  after[0] = recipeRow(1, 'Ready Dish', { ingredients: [stocked(11, 'Oats', 'out_of_stock')], cookability: reading('missing', 0, 1, 0) });
  let out = false;
  /** @type {Array<() => unknown>} */
  const undos = [];
  const answers = {
    '/recipes': () => ({ data: structuredClone(out ? after : cookRecipes()) }),
    'POST /recipes/1/take-from-pantry': () => {
      out = true;
      return { data: { taken: [], skipped: [], changes: [{ pantry_item_id: 1, quantity_taken: 1 }] } };
    },
    'POST /pantry/take/undo': () => { out = false; return { data: {} }; },
  };
  const yuvomi = { showToast: (/** @type {string} */ _m, /** @type {string} */ _t, /** @type {number} */ _d, /** @type {any} */ undo) => { if (undo) undos.push(undo); return true; } };
  await withRecipes({ answers, yuvomi }, async ({ container, pane, tap }) => {
    await tap('[data-action="take-from-pantry"]', pane());
    await settle();
    assert.equal(stockLine(container, 1), 'recipes.stockOutOfStock{"count":1}');
    await undos[0]();
    await settle();
    assert.equal(stockLine(container, 1), 'recipes.cookableReady');
  });
});

test('#1688: a stock read that answers after the page was left changes nothing', async () => {
  const after = cookRecipes();
  after[0] = recipeRow(1, 'Ready Dish', { ingredients: [stocked(11, 'Oats', 'out_of_stock')], cookability: reading('missing', 0, 1, 0) });
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  let reads = 0;
  const answers = {
    'POST /recipes/1/take-from-pantry': { data: { taken: [], skipped: [], changes: [{ pantry_item_id: 1, quantity_taken: 1 }] } },
    '/recipes': async () => {
      reads += 1;
      if (reads === 1) return { data: cookRecipes() };
      await gate;
      return { data: structuredClone(after) };
    },
  };
  await withRecipes({ answers }, async ({ container, state, pane, tap }) => {
    await tap('[data-action="take-from-pantry"]', pane());
    container.remove();
    assert.equal(container.isConnected, false, 'precondition: the page is gone');
    release();
    await settle();
    assert.equal(state.recipes[0].cookability.status, 'ready');
  });
});

/** A take that empties the oats and an undo that brings them back; `read` may hold an answer of GET /recipes back. */
function takeAndUndo(/** @type {(answer: any, reads: number) => any} */ read = (answer) => answer) {
  const after = cookRecipes();
  after[0] = recipeRow(1, 'Ready Dish', { ingredients: [stocked(11, 'Oats', 'out_of_stock')], cookability: reading('missing', 0, 1, 0) });
  let [out, reads] = [false, 0];
  /** @type {Array<() => unknown>} */
  const undos = [];
  const answers = {
    '/recipes': () => read({ data: structuredClone(out ? after : cookRecipes()) }, reads += 1),
    'POST /recipes/1/take-from-pantry': () => {
      out = true;
      return { data: { taken: [], skipped: [], changes: [{ pantry_item_id: 1, quantity_taken: 1 }] } };
    },
    'POST /pantry/take/undo': () => { out = false; return { data: {} }; },
  };
  const yuvomi = { showToast: (/** @type {string} */ _m, /** @type {string} */ _t, /** @type {number} */ _d, /** @type {any} */ undo) => { if (undo) undos.push(undo); return true; } };
  return { answers, yuvomi, undos };
}

test('#3816: the open sheet on a phone shows the new stock after a take, and after its undo', async () => {
  const { answers, yuvomi, undos } = takeAndUndo();
  await withRecipes({ answers, yuvomi, split: false }, async ({ doc, tap, sheets }) => {
    await tap('.recipe-row-item[data-id="1"] .recipe-row__toggle');
    const sheet = sheets[0].sections[0].node;
    doc.body.append(sheet);
    const stock = () => at(sheet, '.recipe-detail__cookability').textContent;
    const before = stock();
    await tap('[data-action="take-from-pantry"]', sheet);
    await settle();
    assert.equal(stock(), 'recipes.stockOutOfStock{"count":1}');
    await undos[0]();
    await settle();
    assert.equal(stock(), before);
  });
});

test('#3816: a slow answer from before the undo does not overwrite the newer one', async () => {
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  const { answers, yuvomi, undos } = takeAndUndo((answer, reads) => (reads === 2 ? gate.then(() => answer) : answer));
  await withRecipes({ answers, yuvomi }, async ({ container, pane, tap }) => {
    await tap('[data-action="take-from-pantry"]', pane());
    await undos[0]();
    await settle();
    release();
    await settle();
    assert.equal(stockLine(container, 1), 'recipes.cookableReady');
  });
});

test('#3816: undo refreshes the recipes page that is shown when it is pressed', async () => {
  const { answers, yuvomi, undos } = takeAndUndo();
  const { render } = await import('../public/pages/recipes/index.ts');
  await withRecipes({ answers, yuvomi }, async ({ container, doc, pane, tap }) => {
    await tap('[data-action="take-from-pantry"]', pane());
    await settle();
    // Another kitchen tab and back: the page is mounted anew, the message still stands.
    container.remove();
    const again = /** @type {any} */ (doc.createElement('div'));
    at(doc, '#main-content').append(again);
    const controller = new AbortController();
    await render(again, { signal: controller.signal });
    await settle();
    assert.equal(stockLine(again, 1), 'recipes.stockOutOfStock{"count":1}', 'precondition: the new page read the stock after the take');
    await undos[0]();
    await settle();
    assert.equal(stockLine(again, 1), 'recipes.cookableReady');
    controller.abort();
  });
});

// ── Die Harness selbst ──────────────────────────────────────────────────────

test('Harness: ein Pfad ohne Antwort laesst den Fall scheitern, auch wenn die Seite den Fehler faengt', async () => {
  await assert.rejects(withRecipes({}, async ({ recipes, state }) => {
    await recipes.duplicateRecipe(state.recipes[0]);
  }), /Pfade ohne Antwort: POST \/recipes/);
  assert.equal(PANTRY.products.length, 3);
});

// ── Aufbau aller Seiten-Harnesses ───────────────────────────────────────────

/** Wer das Zeichnen abwartet, sieht dessen Fehler; die uebrigen reichen `rendering` heraus. */
const AWAITED = {
  budget: 'withBudget', documents: 'withDocuments', health: 'withHealth', meals: 'withMeals', notes: 'withNotes', pantry: 'withPantry',
  recipes: 'withRecipes', rewards: 'withRewards', schedule: 'withSchedule', shopping: 'withShopping', tasks: 'withTasks', waste: 'withWaste',
};
const NOT_AWAITED = { birthdays: 'withBirthdays', housekeeping: 'withHousekeeping', inventory: 'withInventory' };
const HOOKS = ['__apiStub', '__openModal', 'document', 'window'];
const hooksNow = () => HOOKS.map((name) => /** @type {any} */ (globalThis)[name]);

/**
 * Der Aufbau scheitert mit `broken`, danach steht kein Global mehr, und die Seite zeichnet wieder.
 * @param {string} name @param {string} fn @param {() => () => void} sabotage
 */
async function failsAndCleansUp(name, fn, sabotage) {
  const run = (await import(`./${name}-harness.js`))[fn];
  const before = hooksNow();
  const undo = sabotage();
  try {
    await assert.rejects(run({}, () => assert.fail(`${name}: der Fall laeuft trotz gescheitertem Aufbau`)), /broken/, name);
  } finally { undo(); }
  assert.deepEqual(hooksNow().map((v, i) => v === before[i]), HOOKS.map(() => true), `${name}: ${HOOKS.join(', ')} stehen wie vorher`);
  await run({}, (/** @type {any} */ page) => assert.ok(page.container.children.length > 0, `${name}: der naechste Fall zeichnet`));
}

test('scheitert schon das erste Zeichnen, raeumt jeder Seiten-Harness auf', async () => {
  for (const [name, fn] of Object.entries(AWAITED)) {
    await failsAndCleansUp(name, fn, () => {
      const { insertBefore } = FakeElement.prototype;
      FakeElement.prototype.insertBefore = /** @this {any} @param {any[]} args @returns {any} */ function broken(...args) {
        if (this.parentElement?.id === 'main-content') throw new Error('broken');
        return insertBefore.apply(this, /** @type {any} */ (args));
      };
      return () => { FakeElement.prototype.insertBefore = insertBefore; };
    });
  }
});

test('scheitert der Aufbau vor dem Zeichnen, raeumen auch die Harnesses auf, die es nicht abwarten', async () => {
  for (const [name, fn] of Object.entries(NOT_AWAITED)) {
    await failsAndCleansUp(name, fn, () => {
      const real = globalThis.structuredClone;
      globalThis.structuredClone = () => { globalThis.structuredClone = real; throw new Error('broken'); };
      return () => { globalThis.structuredClone = real; };
    });
  }
  const { withContacts } = await import('./contacts-harness.js');
  const before = hooksNow();
  await assert.rejects(withContacts({ preset: { get query() { throw new Error('broken'); } } }, () => assert.fail('laeuft')), /broken/);
  assert.deepEqual(hooksNow().map((v, i) => v === before[i]), HOOKS.map(() => true), 'contacts');
});

// ── Import von einer Webseite (#1890) ──────────────────────────────────────

test('#1890: importierter Text steht als Text im Formular, nie als Markup', async () => {
  const hostile = '"><img src=x onerror=alert(1)>';
  const answers = {
    'POST /recipes/from-url': () => ({ data: {
      title: hostile,
      preparation: hostile,
      notes: null,
      recipe_url: 'https://example.com/r',
      ingredients: [{ name: hostile, quantity: null, category: 'Sonstiges' }],
      image_data: null,
      duplicate: { id: 1, title: hostile },
    } }),
  };
  await withRecipes({ answers }, async ({ openDialog, tap }) => {
    const { openRecipeModal } = await import('../public/pages/recipes/dialogs/recipe-form.ts');
    openRecipeModal('create');
    const { panel } = await openDialog();
    at(panel, '#recipe-import-url').value = 'https://example.com/r';
    await tap('#recipe-import-btn', panel);
    assert.equal(at(panel, '#recipe-title').value, hostile);
    assert.equal(at(panel, '.ingredient-row__name').value, hostile);
    assert.ok(at(panel, '#recipe-import-duplicate').textContent.includes(hostile));
    assert.equal(all(panel, 'img[onerror]').length, 0);
  });
});

const PNG = 'data:image/png;base64,aGk=';
/** @param {Record<string, unknown>} [over] */
const draft = (over = {}) => ({
  title: 'Lasagne', preparation: '1. Schichten.', notes: null, recipe_url: 'https://example.com/r',
  ingredients: [{ name: '500 g Hack', quantity: null, category: 'Sonstiges' }], image_data: PNG, truncated: [], duplicate: null, ...over,
});

/**
 * The new-recipe dialog with an import that answers with `drafts`, one after the other.
 * @param {{ drafts?: any[], confirm?: boolean }} options
 * @param {(page: any) => Promise<void>} fn
 */
async function withImport({ drafts = [draft()], confirm = true }, fn) {
  const left = [...drafts];
  await withRecipes({ confirm, answers: { 'POST /recipes/from-url': () => ({ data: left.shift() }) } }, async (page) => {
    const { openRecipeModal } = await import('../public/pages/recipes/dialogs/recipe-form.ts');
    openRecipeModal('create');
    const { panel } = await page.openDialog();
    await fn({
      ...page, panel,
      run: async () => { at(panel, '#recipe-import-url').value = 'https://example.com/r'; await page.tap('#recipe-import-btn', panel); },
      form: () => ({
        title: at(panel, '#recipe-title').value, preparation: at(panel, '#recipe-preparation').value, url: at(panel, '#recipe-url').value,
        ingredients: all(panel, '.ingredient-row__name').map((/** @type {any} */ el) => el.value), image: /** @type {any} */ (panel)._bildStand(),
      }),
    });
  });
}
const IMPORTED = { title: 'Lasagne', preparation: '1. Schichten.', url: 'https://example.com/r', ingredients: ['500 g Hack'], image: PNG };

test('#1890: an empty form is filled without a question, and so is a second import over an untouched one', async () => {
  await withImport({ drafts: [draft(), draft({ title: 'Curry', preparation: null, image_data: null })] }, async ({ run, form, confirms }) => {
    await run();
    assert.deepEqual(form(), IMPORTED);
    await run();
    assert.deepEqual(form(), { ...IMPORTED, title: 'Curry', preparation: '', image: undefined }, 'nothing of the first page stays');
    assert.equal(confirms.length, 0);
  });
});

test('#1890: what the person typed is replaced only after a yes, whichever field it stands in', async () => {
  /** @type {Array<[string, (page: any) => unknown]>} */
  const cases = [
    ['name', ({ panel }) => { at(panel, '#recipe-title').value = 'Omas Lasagne'; }],
    ['preparation', ({ panel }) => { at(panel, '#recipe-preparation').value = 'Erst die Sosse.'; }],
    ['link', ({ panel }) => { at(panel, '#recipe-url').value = 'https://example.org/oma'; }],
    ['ingredient', async ({ panel, tap }) => { await tap('#recipe-add-ingredient', panel); at(panel, '.ingredient-row__name').value = 'Muskat'; }],
    ['quantity alone', async ({ panel, tap }) => { await tap('#recipe-add-ingredient', panel); at(panel, '.ingredient-row__qty').value = '2'; }],
  ];
  for (const [what, type] of cases) {
    await withImport({ confirm: false }, async (page) => {
      await type(page);
      const before = page.form();
      await page.run();
      assert.equal(page.confirms.length, 1, what);
      assert.equal(page.confirms[0].opts.closeOnConfirm, false, 'the form comes back after the answer');
      assert.deepEqual(page.form(), before, `${what}: a no changes nothing`);
      assert.equal(at(page.panel, '#recipe-import-status').hidden, true, `${what}: no success either`);
      assert.equal(at(page.panel, '#recipe-save').disabled, false);
    });
    await withImport({ confirm: true }, async (page) => {
      await type(page);
      await page.run();
      assert.equal(page.confirms.length, 1, what);
      assert.deepEqual(page.form(), IMPORTED, `${what}: a yes replaces`);
    });
  }
});

test('#1890: a field the page says nothing about keeps what the person typed, without a question', async () => {
  await withImport({ drafts: [draft({ preparation: null, ingredients: [] })] }, async ({ panel, tap, run, form, confirms }) => {
    at(panel, '#recipe-preparation').value = 'Erst die Sosse.';
    await tap('#recipe-add-ingredient', panel);
    at(panel, '.ingredient-row__name').value = 'Muskat';
    await run();
    assert.equal(confirms.length, 0);
    assert.deepEqual(form(), { ...IMPORTED, preparation: 'Erst die Sosse.', ingredients: ['Muskat'] });
  });
});

test('#1890: which fields the question is about, the picture included', async () => {
  const { typedFields } = await import('../public/pages/recipes/dialogs/recipe-import.ts');
  const none = { title: '', preparation: '', url: '', image: '', ingredients: '' };
  const page = { title: 'A', preparation: 'B', url: 'C', image: 'D', ingredients: 'E' };
  const own = { title: 'a', preparation: 'b', url: 'c', image: 'd', ingredients: 'e' };
  assert.deepEqual(typedFields(none, page, null), []);
  assert.deepEqual(typedFields(own, page, null), Object.keys(page));
  assert.deepEqual(typedFields(own, page, own), [], 'untouched since the import before');
  assert.deepEqual(typedFields({ ...own, image: 'x' }, page, own), ['image']);
  assert.deepEqual(typedFields(own, { ...page, image: '' }, null), ['title', 'preparation', 'url', 'ingredients']);
  assert.deepEqual(typedFields(page, page, null), [], 'the same words are no loss');
});

const NUTRITION = { energy_kcal: 640, fat_g: 22.5, saturated_fat_g: null, carbs_g: null, sugar_g: 0, protein_g: null, salt_g: null, fiber_g: null };
/** @param {any} panel @returns {Record<string, string>} */
const portionOf = (panel) => ({
  servings: at(panel, '#recipe-servings').value,
  ...Object.fromEntries(['energy_kcal', 'fat_g', 'protein_g', 'sugar_g'].map((key) => [key, at(panel, `[data-nutrition="${key}"]`).value])),
});

test('#4150: an import fills servings and nutrition, a second one leaves nothing of the first', async () => {
  await withImport({ drafts: [draft({ servings: 4, nutrition: NUTRITION }), draft({ servings: null, nutrition: null })] }, async ({ panel, run, confirms }) => {
    await run();
    const { parseAmountInput } = await import('../public/utils/money.ts');
    const { fat_g: fat, ...rest } = portionOf(panel);
    assert.deepEqual(rest, { servings: '4', energy_kcal: '640', protein_g: '', sugar_g: '0' }, 'a 0 is a value, no value is empty');
    assert.equal(parseAmountInput(fat), 22.5, 'the form reads back what the import wrote');
    await run();
    assert.deepEqual(portionOf(panel), { servings: '', energy_kcal: '', fat_g: '', protein_g: '', sugar_g: '' });
    assert.equal(confirms.length, 0);
  });
});

test('#4150: typed servings and nutrition are replaced only after a yes, and kept where the page says nothing', async () => {
  for (const [selector, field] of [['#recipe-servings', 'servings'], ['[data-nutrition="energy_kcal"]', 'energy_kcal']]) {
    for (const confirm of [false, true]) {
      await withImport({ drafts: [draft({ servings: 4, nutrition: NUTRITION })], confirm }, async ({ panel, run, confirms }) => {
        at(panel, selector).value = '2';
        await run();
        assert.equal(confirms.length, 1, field);
        assert.equal(portionOf(panel)[field], confirm ? (field === 'servings' ? '4' : '640') : '2', `${field} ${confirm}`);
      });
    }
    await withImport({ drafts: [draft({ servings: null, nutrition: null })] }, async ({ panel, run, confirms }) => {
      at(panel, selector).value = '2';
      await run();
      assert.equal(confirms.length, 0, field);
      assert.equal(portionOf(panel)[field], '2');
    });
  }
  await withImport({ drafts: [draft({ servings: 4, nutrition: NUTRITION })] }, async ({ panel, run, confirms }) => {
    at(panel, '[data-nutrition="protein_g"]').value = '30';
    await run();
    assert.equal(confirms.length, 0, 'the page names no protein');
    assert.deepEqual([portionOf(panel).protein_g, portionOf(panel).energy_kcal], ['30', '640']);
  });
});

test('#1890: an edit after an import counts as typed', async () => {
  await withImport({ drafts: [draft(), draft({ title: 'Curry' })], confirm: false }, async ({ panel, run, form, confirms }) => {
    await run();
    at(panel, '.ingredient-row__qty').value = '500 g';
    await run();
    assert.equal(confirms.length, 1);
    assert.equal(form().title, 'Lasagne');
  });
});

test('#1890: a page that held more than a recipe takes says so next to the form', async () => {
  for (const [truncated, shown] of /** @type {Array<[string[], boolean]>} */ ([[[], false], [['preparation'], true], [['ingredients'], true]])) {
    await withImport({ drafts: [draft({ truncated })] }, async ({ panel, run }) => {
      await run();
      const el = at(panel, '#recipe-import-truncated');
      assert.equal(!el.hidden && el.textContent.length > 0, shown, JSON.stringify(truncated));
    });
  }
});

test('#1890: no import starts while the recipe is saved, so nothing frees the save button for a second one', async () => {
  for (const fails of [false, true]) {
    /** @type {(value?: unknown) => void} */
    let answer = () => {};
    const saved = new Promise((resolve) => { answer = resolve; });
    await withRecipes({ answers: {
      'POST /recipes/from-url': { data: draft() },
      'POST /recipes': () => saved.then(() => {
        if (fails) throw new Error('offline');
        return { data: recipeRow(99, 'Suppe') };
      }),
    } }, async ({ openDialog, tap, asked }) => {
      const { openRecipeModal } = await import('../public/pages/recipes/dialogs/recipe-form.ts');
      openRecipeModal('create');
      const { panel } = await openDialog();
      at(panel, '#recipe-title').value = 'Suppe';
      at(panel, '#recipe-import-url').value = 'https://example.com/r';
      await tap('#recipe-save', panel);
      const locked = () => ['#recipe-save', '#recipe-import-btn', '#recipe-import-url'].map((id) => at(panel, id).disabled === true);
      assert.deepEqual(locked(), [true, true, true]);
      await tap('#recipe-import-btn', panel);
      assert.deepEqual(locked(), [true, true, true], 'still saving');
      assert.deepEqual(asked.filter((/** @type {string} */ a) => a.startsWith('POST ')), ['POST /recipes']);
      answer();
      await settle();
      if (fails) assert.deepEqual(locked(), [false, false, false], 'after an error the form can be used again');
    });
  }
});

/**
 * An import whose answer arrives while the form is parked under "Discard changes?".
 * @param {{ typed?: string, discard?: boolean, fails?: boolean }} options
 */
async function answerUnderQuestion({ typed = '', discard = false, fails = false }) {
  const globals = /** @type {any} */ (globalThis);
  /** @type {(value?: unknown) => void} */
  let answer = () => {};
  const page = new Promise((resolve) => { answer = resolve; });
  /** @type {any} */
  let seen;
  await withRecipes({ answers: { 'POST /recipes/from-url': () => page.then(() => {
    if (fails) throw new Error('offline');
    return { data: draft() };
  }) } }, async ({ openDialog, tap, confirms }) => {
    // The handle of the real dialog: parked it is not the open one, its signal stands until it closes.
    const life = new AbortController();
    let parked = false;
    /** @type {(value?: unknown) => void} */
    let questionGone = () => {};
    const { __openModal: open, __whenModalClosed: closed } = globals;
    globals.__openModal = (/** @type {unknown} */ opts) => {
      open(opts);
      return { signal: life.signal, close: async () => true, isOpen: () => !parked && !life.signal.aborted };
    };
    globals.__whenModalClosed = () => new Promise((resolve) => { questionGone = resolve; });
    try {
      const { openRecipeModal } = await import('../public/pages/recipes/dialogs/recipe-form.ts');
      openRecipeModal('create');
      const { panel } = await openDialog();
      at(panel, '#recipe-title').value = typed;
      at(panel, '#recipe-import-url').value = 'https://example.com/r';
      await tap('#recipe-import-btn', panel);
      parked = true;
      answer();
      await settle();
      const asked = confirms.length;
      if (discard) life.abort();
      parked = false;
      questionGone();
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      await settle();
      seen = {
        askedWhileParked: asked, asked: confirms.length, title: at(panel, '#recipe-title').value,
        status: at(panel, '#recipe-import-status').textContent, error: at(panel, '#recipe-import-error').hidden === false,
      };
    } finally {
      globals.__openModal = open;
      globals.__whenModalClosed = closed;
    }
  });
  return seen;
}

test('#1890: an answer that arrives under "Discard changes?" waits for the form', async () => {
  const done = { askedWhileParked: 0, asked: 0, title: 'Lasagne', status: 'recipes.importSuccess', error: false };
  assert.deepEqual(await answerUnderQuestion({}), done);
  assert.deepEqual(await answerUnderQuestion({ typed: 'Omas Lasagne' }), { ...done, asked: 1 }, 'its own question comes after the first one');
  assert.deepEqual(await answerUnderQuestion({ fails: true }), { ...done, title: '', status: '', error: true }, 'an error is said as well');
  const { title, asked } = await answerUnderQuestion({ typed: 'Omas Lasagne', discard: true });
  assert.deepEqual({ title, asked }, { title: 'Omas Lasagne', asked: 0 }, 'discarded: nothing is asked or written any more');
});

// ── Nährwerte je Portion und „Als gegessen erfassen" (#1327) ────────────────

const LOG = '[data-action="log-eaten"]';
const fed = (over = {}) => recipeRow(12, 'Curry', {
  servings: 4, ingredients: [ingredient(1, 'Salz')], nutrition_energy_kcal: 650, nutrition_sugar_g: 0, ...over,
});
/** Ich bin 1 und betreue 2; 3 gehört nicht dazu. */
const PEOPLE = {
  '/family/members': { data: [{ id: 2, display_name: 'Bo' }, { id: 3, display_name: 'Cy' }, { id: 1, display_name: 'Ada' }] },
  '/health/caregivers/me': { data: [] },
  'POST /health/nutrition/entries/from-recipe': { data: { id: 1 } },
};
/** @param {any} panel @param {string} key */
const nutritionField = (panel, key) => at(panel, `[data-nutrition="${key}"]`);

test('#1327: das Detail nennt nur die angegebenen Werte, die 0 gehört dazu', async () => {
  await withRecipes({ recipes: [fed()] }, ({ pane }) => {
    assert.deepEqual(all(pane(), '.recipe-detail__nutrient').map((el) => el.dataset.nutrient), ['energy_kcal', 'sugar_g']);
    assert.match(at(pane(), '[data-nutrient="sugar_g"] dd').textContent, /^0(?!\d)/);
    assert.ok(pane().querySelector(LOG));
  });
  await withRecipes({ recipes: [recipeRow(12, 'Curry', { servings: 4, ingredients: [ingredient(1, 'Salz')] })] }, ({ pane }) => {
    assert.equal(pane().querySelector('.recipe-detail__nutrition'), null);
    assert.equal(pane().querySelector(LOG), null);
  });
});

test('#1327: ohne Gesundheitsmodul oder Schreibrecht steht der Knopf nicht und nichts wird geschrieben', async () => {
  const cases = [{ disabled: ['health'] }, { access: { health: 'read' } }, { access: { health: 'none' } }];
  for (const options of cases) {
    await withRecipes({ recipes: [fed()], ...(/** @type {any} */ (options)) }, async ({ pane, recipes, state, opened, asked }) => {
      assert.equal(pane().querySelector(LOG), null, JSON.stringify(options));
      await recipes.SPLIT_ACTIONS['log-eaten'](state.recipes[0], /** @type {any} */ (null));
      assert.equal(opened.length, 0, JSON.stringify(options));
      assert.deepEqual(asked.filter((path) => path.includes('health')), []);
    });
  }
});

test('#1327: ohne Portionenzahl fragt die Seite danach, statt zu rechnen', async () => {
  await withRecipes({ recipes: [fed({ servings: null })] }, async ({ pane, tap, opened, toasts }) => {
    await tap(LOG, pane());
    assert.equal(opened.length, 0);
    assert.deepEqual(toasts, [['recipes.logNeedsServings', 'warning']]);
  });
});

test('#1329: ein gespiegeltes Rezept ohne Portionenzahl verweist an die Quelle, hier laesst es sich nicht bearbeiten', async () => {
  for (const [source, name] of [['mealie', 'recipes.sourceMealie'], ['tandoor', 'recipes.sourceTandoor']]) {
    await withRecipes({ recipes: [fed({ servings: null, source })] }, async ({ pane, tap, opened, toasts }) => {
      await tap(LOG, pane());
      assert.equal(opened.length, 0);
      assert.deepEqual(toasts, [[`recipes.logNeedsServingsSource{"provider":"${name}"}`, 'warning']]);
    });
  }
});

test('#1327: Portionen mit Dezimalkomma, Doppeltipp schreibt einmal, für mich ohne user_id', async () => {
  await withRecipes({ recipes: [fed()], answers: PEOPLE }, async ({ pane, tap, openDialog, asked, bodies }) => {
    await tap(LOG, pane());
    const { panel } = await openDialog();
    assert.equal(panel.querySelector('#log-person'), null, 'ohne Betreute keine Wahl');
    at(panel, '[data-action="close-modal"]');
    at(panel, '#log-portions').value = '1,5';
    at(panel, '#log-date').value = '2026-12-01';
    const confirm = at(panel, '#log-confirm');
    const click = () => confirm.dispatchEvent({ type: 'click', target: confirm, currentTarget: confirm, bubbles: true, preventDefault() {}, stopPropagation() {} });
    click();
    click();
    await settle();
    const posts = asked.filter((path) => path.startsWith('POST'));
    assert.deepEqual(posts, ['POST /health/nutrition/entries/from-recipe']);
    assert.deepEqual(bodies.at(-1), { recipe_id: 12, portions: 1.5, consumed_at: '2026-12-01T12:00', meal_type: 'dinner' });
  });
});

test('#1327: ohne gültiges Datum wird nichts erfasst, auch nicht still für heute', async () => {
  await withRecipes({ recipes: [fed()], answers: PEOPLE }, async ({ pane, tap, openDialog, asked, bodies }) => {
    await tap(LOG, pane());
    const { panel } = await openDialog();
    // Das Datumsfeld meldet ein geleertes und ein unlesbares Datum gleich: als ''.
    at(panel, '#log-date').value = '';
    await tap('#log-confirm', panel);
    assert.deepEqual(asked.filter((path) => path.startsWith('POST')), []);
    at(panel, '#log-date').value = '2026-12-01';
    await tap('#log-confirm', panel);
    assert.equal(/** @type {any} */ (bodies.at(-1)).consumed_at, '2026-12-01T12:00');
  });
});

test('#1329: verliert ein gespiegeltes Rezept seine Portionen, waehrend der Dialog offen ist, verweist die Absage an die Quelle', async () => {
  const refuse = () => { throw Object.assign(new Error('x'), { status: 400, data: { reason: 'health_nutrition_recipe_no_servings' } }); };
  const answers = { ...PEOPLE, 'POST /health/nutrition/entries/from-recipe': refuse };
  for (const [source, sentence] of [['mealie', 'recipes.logNeedsServingsSource{"provider":"recipes.sourceMealie"}'], ['native', 'recipes.logNeedsServings']]) {
    await withRecipes({ recipes: [fed({ source })], answers }, async ({ pane, tap, openDialog, toasts }) => {
      await tap(LOG, pane());
      const { panel } = await openDialog();
      at(panel, '#log-date').value = '2026-12-01';
      await tap('#log-confirm', panel);
      assert.deepEqual(toasts.map(([text]) => text), [sentence]);
    });
  }
});

test('#1327: zur Wahl stehen ich und wen ich betreue, sonst niemand', async () => {
  const answers = { ...PEOPLE, '/health/caregivers/me': { data: [2] } };
  await withRecipes({ recipes: [fed()], answers }, async ({ pane, tap, openDialog }) => {
    await tap(LOG, pane());
    const { panel } = await openDialog();
    assert.deepEqual(all(panel, '#log-person option').map((el) => el.textContent).sort(), ['Ada', 'Bo']);
  });
});

test('#3980: fehlt die eigene Person in /family/members, steht ich trotzdem zur Wahl und user_id geht mit', async () => {
  const answers = {
    '/family/members': { data: [{ id: 2, display_name: 'Bo' }, { id: 3, display_name: 'Cy' }] },
    '/health/caregivers/me': { data: [2] },
    'POST /health/nutrition/entries/from-recipe': { data: { id: 1 } },
  };
  await withRecipes({ recipes: [fed()], answers }, async ({ pane, tap, openDialog, bodies }) => {
    await tap(LOG, pane());
    const { panel } = await openDialog();
    assert.equal(panel.querySelector('#log-person-error'), null);
    const select = at(panel, '#log-person');
    const options = all(panel, '#log-person option');
    assert.deepEqual(options.map((el) => el.value), ['1', '2']);
    assert.equal(options[0].textContent, 'recipes.logPersonSelf');
    assert.equal(options[1].textContent, 'Bo');
    select.value = '2';
    at(panel, '#log-date').value = '2026-12-01';
    await tap('#log-confirm', panel);
    assert.equal(/** @type {any} */ (bodies.at(-1)).user_id, 2);
  });
});

test('#3980: ohne eigenen Eintrag nutzt die Wahl display_name aus dem Seitenkontext ohne Duplikat', async () => {
  const mod = await import('../public/pages/recipes/index.ts');
  const answers = {
    '/family/members': { data: [{ id: 2, display_name: 'Bo' }] },
    '/health/caregivers/me': { data: [2] },
  };
  await withRecipes({ recipes: [fed()], answers }, async ({ container, tap, openDialog }) => {
    const controller = new AbortController();
    try {
      await mod.render(/** @type {any} */ (container), { user: { id: 1, display_name: 'Ada' }, signal: controller.signal });
      await settle();
      const pane = at(container, '#recipes-detail');
      await tap(LOG, pane);
      const { panel } = await openDialog();
      assert.deepEqual(all(panel, '#log-person option').map((el) => [el.value, el.textContent]), [['1', 'Ada'], ['2', 'Bo']]);
    } finally {
      controller.abort();
    }
  });
});

test('#3980: scheitert /health/caregivers/me, warnt der Dialog statt die Wahl still zu verbergen', async () => {
  const answers = {
    '/family/members': { data: [{ id: 2, display_name: 'Bo' }, { id: 1, display_name: 'Ada' }] },
    '/health/caregivers/me': () => { throw new Error('caregivers down'); },
    'POST /health/nutrition/entries/from-recipe': { data: { id: 1 } },
  };
  await withRecipes({ recipes: [fed()], answers }, async ({ pane, tap, openDialog, bodies }) => {
    await tap(LOG, pane());
    const { panel } = await openDialog();
    const notice = at(panel, '#log-person-error');
    assert.equal(notice.getAttribute('role'), 'alert');
    assert.equal(notice.textContent, 'recipes.logPeopleLoadError');
    assert.equal(at(panel, '#log-confirm').getAttribute('aria-describedby'), 'log-person-error', 'der Knopf sagt es auch');
    assert.equal(panel.querySelector('#log-person'), null);
    at(panel, '#log-date').value = '2026-12-01';
    await tap('#log-confirm', panel);
    assert.deepEqual(bodies.at(-1), { recipe_id: 12, portions: 1, consumed_at: '2026-12-01T12:00', meal_type: 'dinner' });
  });
});

test('#3980: scheitert /family/members, warnt der Dialog und speichert ohne ungueltige user_id', async () => {
  const answers = {
    '/family/members': () => { throw new Error('members down'); },
    '/health/caregivers/me': { data: [2] },
    'POST /health/nutrition/entries/from-recipe': { data: { id: 1 } },
  };
  await withRecipes({ recipes: [fed()], answers }, async ({ pane, tap, openDialog, bodies }) => {
    await tap(LOG, pane());
    const { panel } = await openDialog();
    const notice = at(panel, '#log-person-error');
    assert.equal(notice.getAttribute('role'), 'alert');
    assert.equal(notice.textContent, 'recipes.logPeopleLoadError');
    assert.equal(panel.querySelector('#log-person'), null);
    at(panel, '#log-date').value = '2026-12-01';
    await tap('#log-confirm', panel);
    assert.deepEqual(bodies.at(-1), { recipe_id: 12, portions: 1, consumed_at: '2026-12-01T12:00', meal_type: 'dinner' });
  });
});

test('#3980: wer niemanden betreut, liest keine Warnung, wenn nur /family/members scheitert', async () => {
  const answers = {
    '/family/members': () => { throw new Error('members down'); },
    '/health/caregivers/me': { data: [] },
  };
  await withRecipes({ recipes: [fed()], answers }, async ({ pane, tap, openDialog }) => {
    await tap(LOG, pane());
    const { panel } = await openDialog();
    assert.equal(panel.querySelector('#log-person-error')?.textContent ?? null, null);
    assert.equal(all(panel, '#log-person').length, 0);
  });
});

test('#3980: scheitern beide Personen-Anfragen, warnt der Dialog und erfasst fuer mich', async () => {
  const answers = {
    '/family/members': () => { throw new Error('members down'); },
    '/health/caregivers/me': () => { throw new Error('caregivers down'); },
    'POST /health/nutrition/entries/from-recipe': { data: { id: 1 } },
  };
  await withRecipes({ recipes: [fed()], answers }, async ({ pane, tap, openDialog, bodies }) => {
    await tap(LOG, pane());
    const { panel } = await openDialog();
    const notice = at(panel, '#log-person-error');
    assert.equal(notice.getAttribute('role'), 'alert');
    assert.equal(notice.textContent, 'recipes.logPeopleLoadError');
    assert.equal(panel.querySelector('#log-person'), null);
    at(panel, '#log-date').value = '2026-12-01';
    await tap('#log-confirm', panel);
    assert.deepEqual(bodies.at(-1), { recipe_id: 12, portions: 1, consumed_at: '2026-12-01T12:00', meal_type: 'dinner' });
  });
});

test('#3980: wird die Seite verlassen bevor loadPeople antwortet, oeffnet kein Dialog', async () => {
  /** @type {(value: unknown) => void} */
  let resolveMembers = () => {};
  /** @type {(value: unknown) => void} */
  let resolveCare = () => {};
  const answers = {
    '/family/members': () => new Promise((resolve) => { resolveMembers = resolve; }),
    '/health/caregivers/me': () => new Promise((resolve) => { resolveCare = resolve; }),
  };
  await withRecipes({ recipes: [fed()], answers }, async ({ container, pane, tap, opened }) => {
    const pending = tap(LOG, pane());
    container.remove();
    resolveMembers({ data: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Bo' }] });
    resolveCare({ data: [2] });
    await pending;
    assert.equal(opened.length, 0);
  });
});

test('#1327: das Formular liest Dezimalkomma, leer bleibt null und 0 bleibt 0', async () => {
  const answers = { 'PUT /recipes/12': { data: fed() } };
  await withRecipes({ recipes: [fed({ nutrition_salt_g: 0.125 })], answers }, async ({ recipes, state, openDialog, bodies }) => {
    recipes.openRecipeModal('edit', state.recipes[0]);
    const { panel } = await openDialog();
    assert.equal(nutritionField(panel, 'energy_kcal').value, '650');
    assert.equal(nutritionField(panel, 'sugar_g').value, '0');
    assert.equal(nutritionField(panel, 'fat_g').value, '');
    // In der Schreibweise der Region (der Stub ist de), damit Speichern sie wieder liest.
    assert.equal(nutritionField(panel, 'salt_g').value, '0,125');
    nutritionField(panel, 'protein_g').value = '12,5';
    await recipes.saveRecipe(panel, 'edit', state.recipes[0], /** @type {any} */ ({ close() {}, isOpen: () => true }));
    const body = /** @type {any} */ (bodies.at(-1));
    assert.deepEqual(Object.fromEntries(Object.entries(body).filter(([key]) => key.startsWith('nutrition_'))), {
      nutrition_energy_kcal: 650, nutrition_fat_g: null, nutrition_saturated_fat_g: null, nutrition_carbs_g: null,
      nutrition_sugar_g: 0, nutrition_protein_g: 12.5, nutrition_salt_g: 0.125, nutrition_fiber_g: null,
    });
  });
});

test('#1327: Duplizieren nimmt die Werte mit, 0 und nicht angegeben unverändert', async () => {
  const answers = { 'POST /recipes': { data: fed({ id: 40 }) } };
  await withRecipes({ recipes: [fed()], answers }, async ({ recipes, state, bodies }) => {
    await recipes.duplicateRecipe(state.recipes[0]);
    const body = /** @type {any} */ (bodies.at(-1));
    assert.deepEqual([body.nutrition_energy_kcal, body.nutrition_sugar_g, body.nutrition_fat_g], [650, 0, null]);
  });
});
