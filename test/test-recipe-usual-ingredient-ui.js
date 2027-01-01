/**
 * Modul: "Meist zu Hause" im Rezeptdetail (#3792, der Rest des Issues)
 * Zweck: Die Markierung gehoert dem Haushalt (shopping_usual_ingredients) und
 *        war bis hierher nur ueber die Verwaltung des Einkaufs zu sehen und zu
 *        aendern (public/pages/shopping/dialogs/usual-ingredients.ts). Diese
 *        Suite misst den fehlenden Teil: die Zeile einer Zutat im Rezept zeigt
 *        die Markierung und laesst sie setzen oder loesen - ueber denselben
 *        Schreibweg wie der Einkauf (`POST`/`DELETE /shopping/usual-ingredients`),
 *        ohne den Dialog oder die Verwaltungsseite anzufassen.
 * Ausfuehren: npm run test:recipe-usual-ingredient-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withRecipes } from './recipes-harness.js';

/** @param {any} root @param {string} selector */
const at = (root, selector) => {
  const el = root.querySelector(selector);
  assert.ok(el, `${selector} steht`);
  return el;
};
/** @param {any} root @param {string} selector @returns {any[]} */
const all = (root, selector) => [...root.querySelectorAll(selector)];

/** Die Zutatenzeile mit diesem Namen im gezeichneten Detail. */
const rowFor = (/** @type {any} */ pane, /** @type {string} */ name) => all(pane, '.recipe-detail__ingredient')
  .find((row) => row.querySelector('.recipe-detail__ingredient-name')?.textContent?.startsWith(name));

test('#3792: ohne Markierung steht an jeder Zutat ein Knopf, still (kein Text, kein "gedrueckt")', async () => {
  await withRecipes({}, ({ pane }) => {
    // Das Curry (Standard-Auswahl) hat drei Zutaten, keine ist markiert.
    for (const name of ['Linsen', 'Kokosmilch', 'Limette']) {
      const btn = at(rowFor(pane(), name), '[data-action="toggle-usual-ingredient"]');
      assert.equal(btn.tagName.toLowerCase(), 'button');
      assert.equal(btn.getAttribute('aria-pressed'), 'false');
      assert.doesNotMatch(btn.textContent, /usuallyAtHome/, 'unmarkiert traegt die Zeile kein Wort dafuer');
      assert.equal(btn.dataset.ingredient, name);
      assert.ok(!btn.classList.contains('is-marked'));
    }
  });
});

/** Die Antwort auf GET /shopping/usual-ingredients, wie das Mitglied Linsen markiert hat. */
const USUAL_ANSWER = { '/shopping/usual-ingredients': { data: [{ id: 77, ingredient_key: 'linsen', name: 'Linsen' }] } };

test('#3792: eine markierte Zutat zeigt den Badge-Text als Knopf, gedrueckt', async () => {
  await withRecipes({ answers: USUAL_ANSWER }, ({ pane }) => {
    const btn = at(rowFor(pane(), 'Linsen'), '[data-action="toggle-usual-ingredient"]');
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
    assert.match(btn.textContent, /shopping\.usuallyAtHome/);
    assert.ok(btn.classList.contains('is-marked'));
    // Die anderen beiden Zutaten bleiben unmarkiert.
    for (const name of ['Kokosmilch', 'Limette']) {
      assert.equal(at(rowFor(pane(), name), '[data-action="toggle-usual-ingredient"]').getAttribute('aria-pressed'), 'false');
    }
  });
});

test('#3792: ein Tipp auf die markierte Zutat loest sie ueber DELETE, derselbe Weg wie im Einkauf', async () => {
  const answers = { ...USUAL_ANSWER, 'DELETE /shopping/usual-ingredients/77': {} };
  await withRecipes({ answers }, async ({ pane, tap, asked, state }) => {
    await tap('[data-action="toggle-usual-ingredient"][data-ingredient="Linsen"]', pane());
    assert.deepEqual(asked.filter((p) => p.startsWith('DELETE')), ['DELETE /shopping/usual-ingredients/77']);
    assert.equal(state.usualIngredients.has('linsen'), false, 'der geteilte Stand verliert die Markierung');
    const btn = at(rowFor(pane(), 'Linsen'), '[data-action="toggle-usual-ingredient"]');
    assert.equal(btn.getAttribute('aria-pressed'), 'false', 'der Abschnitt ist neu gezeichnet');
    assert.doesNotMatch(btn.textContent, /usuallyAtHome/);
  });
});

test('#3792: ein Tipp auf die unmarkierte Zutat setzt sie ueber denselben POST wie die Verwaltung im Einkauf', async () => {
  const answers = {
    'POST /shopping/usual-ingredients': (/** @type {string} */ _path, /** @type {any} */ body) => ({
      data: { id: 55, ingredient_key: 'kokosmilch', name: body.name },
    }),
  };
  await withRecipes({ answers }, async ({ pane, tap, bodies, asked, state }) => {
    await tap('[data-action="toggle-usual-ingredient"][data-ingredient="Kokosmilch"]', pane());
    assert.deepEqual(asked.filter((p) => p.startsWith('POST')), ['POST /shopping/usual-ingredients']);
    assert.deepEqual(bodies.at(-1), { name: 'Kokosmilch' });
    assert.deepEqual(state.usualIngredients.get('kokosmilch'), { id: 55, name: 'Kokosmilch' });
    const btn = at(rowFor(pane(), 'Kokosmilch'), '[data-action="toggle-usual-ingredient"]');
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
    assert.match(btn.textContent, /shopping\.usuallyAtHome/);
  });
});

test('#3792: ein schon geloestes Loeschen (404) zaehlt als Erfolg, wie bei der Verwaltung im Einkauf', async () => {
  const answers = {
    ...USUAL_ANSWER,
    'DELETE /shopping/usual-ingredients/77': () => {
      throw Object.assign(new Error('weg'), { status: 404, data: { reason: 'shopping_usual_ingredient_not_found' } });
    },
  };
  await withRecipes({ answers }, async ({ pane, tap, state, toasts }) => {
    await tap('[data-action="toggle-usual-ingredient"][data-ingredient="Linsen"]', pane());
    assert.equal(state.usualIngredients.has('linsen'), false);
    assert.equal(at(rowFor(pane(), 'Linsen'), '[data-action="toggle-usual-ingredient"]').getAttribute('aria-pressed'), 'false');
    assert.deepEqual(toasts, [], 'derselbe Zustand, den der Klick wollte - kein Fehler-Toast');
  });
});

test('#3792: ohne Schreibrecht auf den Einkauf bleibt eine Markierung stehender Text, eine unmarkierte Zutat sagt nichts', async () => {
  await withRecipes({ access: { shopping: 'read' }, answers: USUAL_ANSWER }, async ({ pane, recipes, state, asked }) => {
    const linsen = rowFor(pane(), 'Linsen');
    assert.equal(linsen.querySelector('[data-action="toggle-usual-ingredient"]'), null, 'kein Knopf ohne Schreibrecht');
    const badge = at(linsen, '.recipe-detail__ingredient-usual');
    assert.equal(badge.tagName.toLowerCase(), 'span');
    assert.match(badge.textContent, /shopping\.usuallyAtHome/);
    for (const name of ['Kokosmilch', 'Limette']) {
      assert.equal(rowFor(pane(), name).querySelector('.recipe-detail__ingredient-usual'), null,
        'unmarkiert und ohne Recht ist nichts zu tun, also steht auch nichts da');
    }
    // Zweite Linie (Regel 2): auch direkt gerufen schreibt der Handler nicht.
    const before = asked.length;
    await recipes.toggleUsualIngredient(state.recipes.find((/** @type {any} */ r) => r.id === 12), { dataset: { ingredient: 'Linsen' } });
    assert.equal(asked.length, before, 'ohne Schreibrecht geht kein Aufruf raus');
  });
});

test('#3792: die Markierung steht unabhaengig von der Vorrats-Zuordnung, beide zusammen im selben Feld', async () => {
  // "Linsen" ist sowohl vorrats-zugeordnet als auch markiert: beide Zeichen stehen nebeneinander.
  const usualIngredients = new Map([['linsen', { id: 77, name: 'Linsen' }]]);
  await withRecipes({ preset: { usualIngredients } }, ({ pane }) => {
    const linsen = rowFor(pane(), 'Linsen');
    assert.ok(at(linsen, '.recipe-detail__ingredient-match'), 'die Vorrats-Zuordnung bleibt stehen');
    assert.ok(at(linsen, '[data-action="toggle-usual-ingredient"]'), 'und die Markierung steht daneben');
  });
});
