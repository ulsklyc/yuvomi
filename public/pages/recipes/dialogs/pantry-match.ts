/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { beginModalOpen, openModal as openSharedModal, closeModal as closeSharedModal, captureModalContext, isOwnModalOpen, refocusAfterRender } from '/components/modal.js';
import { errorSentence } from '/utils/friendly-error.js';
import { mayMatchIngredient } from '../access.ts';
import { pantryChoices, pantrySelectOptions, applyHouseholdMatch, offerCurrentPantryItems } from '../pantry-choices.ts';
import { reportError, stillShown, isSelectedPantryItemGone } from '../errors.ts';
import { showToast } from '/utils/toast-show.js';
import { renderIngredientSections } from '../views/detail.ts';
import { openMatchIngredients } from '../views/pantry-match.ts';
import { recipesMod } from '../state.ts';
import type { PantryChoice, Recipe, RecipeIngredient } from '../types.ts';

export async function openPantryMatchModal(recipe: Recipe, ingredientName: string) {
  // Zweite Linie hinter dem Markup, VOR dem Laden des Vorrats.
  if (!mayMatchIngredient(recipe.id)) return;
  const ing = (recipe.ingredients ?? []).find((i) => i.name === ingredientName);
  if (!ing) return;

  let items: PantryChoice[] = [];
  const owner = recipesMod._container;
  // Kommt der Vorrat erst, nachdem der Nutzer einen anderen Dialog geoeffnet,
  // ein anderes Rezept gewaehlt (renderRecipePane) oder die Seite verlassen
  // hat, geht die Zuordnung nicht mehr auf (#1997).
  const wish = beginModalOpen();
  try {
    items = pantryChoices(await api.get('/pantry'));
  } catch (err) {
    reportError(err, { owner, fallbackKey: 'recipes.ingredientMatchLoadError' });
    return;
  }
  if (wish.aborted) return;

  openSharedModal({
    title: t('recipes.ingredientMatchTitle', { name: ingredientName }),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, html`
      <p class="form-hint">${t('recipes.ingredientMatchHint')}</p>
      ${items.length ? html`
        <div class="form-group">
          <label class="form-label" for="pantry-match-select">${t('recipes.ingredientMatchLabel')}</label>
          <select id="pantry-match-select" class="form-input">
            ${pantrySelectOptions(items, ing.pantry_product_id ?? null)}
          </select>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" id="pantry-match-cancel" type="button">${t('common.cancel')}</button>
          <button class="btn btn--primary" id="pantry-match-save" type="button">${t('common.save')}</button>
        </div>
      ` : html`
        <p class="form-hint">${t('recipes.ingredientMatchEmpty')}</p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" id="pantry-match-cancel" type="button">${t('common.close')}</button>
        </div>
      `}
    `),
    onSave(panel) {
      panel.querySelector('#pantry-match-cancel')?.addEventListener('click', () => closeSharedModal());
      panel.querySelector('#pantry-match-save')?.addEventListener('click', async () => {
        const raw = panel.querySelector('#pantry-match-select')?.value ?? '';
        const pantryProductId = raw === '' ? null : Number(raw);
        // Die Rechte koennen sich aendern, waehrend der Dialog offen steht.
        if (!mayMatchIngredient(recipe.id)) return;
        const dialog = captureModalContext();
        const owner = recipesMod._container;
        try {
          const res = await api.put(`/recipes/${recipe.id}/ingredient-match`, {
            name: ingredientName,
            pantryProductId,
          });
          // Den geladenen Stand nachziehen statt neu zu holen: die Antwort
          // traegt die Felder, die sich geaendert haben - an jeder Zutat mit
          // derselben Schreibweise, in jedem geladenen Rezept.
          const touched = applyHouseholdMatch(res.data, ing);
          // force: der Schreibvorgang ist durch, eine Verwerfen-Frage waere
          // eine Frage nach etwas, das schon gespeichert ist. `context`: nur
          // DIESEN Dialog - einen inzwischen geoeffneten anderen laesst die
          // spaete Antwort stehen, samt allem, was darin getippt ist (#1997).
          const ownDialog = isOwnModalOpen(dialog);
          closeSharedModal({ force: true, context: dialog });
          showToast(
            pantryProductId === null ? t('recipes.ingredientMatchCleared') : t('recipes.ingredientMatchSaved'),
            'success',
          );
          // Seite verlassen (oder neu betreten): nichts zeichnen, keinen Fokus
          // ziehen - wie reportError.
          if (!stillShown(owner)) return;
          // NUR DEN ZUTATEN-ABSCHNITT NEU BAUEN, kein renderRecipeList(): das
          // Zutaten-Detail ist gerade aufgeklappt, und ein Neuaufbau der Liste
          // klappte es zu - der Nutzer stuende nach dem Speichern vor der
          // geschlossenen Zeile, aus der er kam.
          //
          // Die Zutat steht an ZWEI Stellen - im Aufklapper der Zeile und in
          // der Detailspalte. Beide ziehen nach, sonst zeigte der Aufklapper
          // nach dem naechsten Schmalerziehen den alten Stand. Als ganzer
          // Abschnitt, weil der Sammelknopf darunter seine Zahl mitaendert.
          // Und jedes andere Rezept mit derselben Schreibweise, das gerade
          // aufgeklappt steht.
          renderIngredientSections(recipe);
          for (const other of touched) if (other !== recipe) renderIngredientSections(other);
          // Der Ausloeser ist mit dem Abschnitt ersetzt: den Fokus auf seinen
          // Nachfolger tragen (gleiches data-action/data-id) - nur, wenn es
          // dieser Dialog war, der eben zuging. Sonst gehoert der Fokus dem,
          // was der Nutzer inzwischen tut.
          if (ownDialog) refocusAfterRender();
        } catch (err) {
          if (isSelectedPantryItemGone(err)) {
            showToast(errorSentence(err), 'danger');
            // Wie reportError: nur, solange Seite und Dialog noch dieselben sind.
            if (!stillShown(owner) || !isOwnModalOpen(dialog)) return;
            await offerCurrentPantryItems([panel.querySelector('#pantry-match-select')].filter(Boolean));
            return;
          }
          reportError(err, { owner, dialog, recipeId: recipe.id, recipeRef: recipe, ingredientName });
        }
      });
    },
  });
}

/**
 * Alle offenen Zuordnungen eines Rezepts in EINEM Dialog: je Zutat ein
 * Auswahlfeld, beschriftet mit der Zutat. Gespeichert wird nur, was sich
 * geaendert hat, Zutat fuer Zutat ueber denselben Endpunkt wie der
 * Einzeldialog - er kennt keine Sammelform, und eine eigene waere eine zweite
 * Fassung derselben Regel (Yuvomi raet nichts, es gilt nur Bestaetigtes).
 */
export async function openPantryBulkMatchModal(recipe: Recipe) {
  if (!mayMatchIngredient(recipe.id)) return;
  const open = openMatchIngredients(recipe);
  if (!open.length) return;

  let items: PantryChoice[] = [];
  const owner = recipesMod._container;
  // Kommt der Vorrat erst, nachdem der Nutzer einen anderen Dialog geoeffnet,
  // ein anderes Rezept gewaehlt (renderRecipePane) oder die Seite verlassen
  // hat, geht die Zuordnung nicht mehr auf (#1997).
  const wish = beginModalOpen();
  try {
    items = pantryChoices(await api.get('/pantry'));
  } catch (err) {
    reportError(err, { owner, fallbackKey: 'recipes.ingredientMatchLoadError' });
    return;
  }
  if (wish.aborted) return;
  const fields = open.map((ing: RecipeIngredient, i: number) => html`
        <div class="form-group">
          <label class="form-label" for="pantry-bulk-match-${i}">${ing.quantity ? `${ing.quantity} · ${ing.name}` : ing.name}</label>
          <select id="pantry-bulk-match-${i}" class="form-input" data-ingredient-index="${i}">
            ${pantrySelectOptions(items)}
          </select>
        </div>`);

  openSharedModal({
    title: t('recipes.ingredientMatchBulkTitle'),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, html`
      <p class="form-hint">${t('recipes.ingredientMatchBulkHint')}</p>
      ${items.length ? html`${fields}
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" id="pantry-bulk-match-cancel" type="button">${t('common.cancel')}</button>
          <button class="btn btn--primary" id="pantry-bulk-match-save" type="button">${t('common.save')}</button>
        </div>
      ` : html`
        <p class="form-hint">${t('recipes.ingredientMatchEmpty')}</p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" id="pantry-bulk-match-cancel" type="button">${t('common.close')}</button>
        </div>
      `}
    `),
    onSave(panel) {
      panel.querySelector('#pantry-bulk-match-cancel')?.addEventListener('click', () => closeSharedModal());
      const save = panel.querySelector('#pantry-bulk-match-save');
      save?.addEventListener('click', async () => {
        const chosen = [...panel.querySelectorAll('select[data-ingredient-index]')]
          .filter((sel) => sel.value !== '')
          .map((sel) => ({ ing: open[Number(sel.dataset.ingredientIndex)], pantryProductId: Number(sel.value) }));
        if (!chosen.length) { closeSharedModal({ force: true }); return; }
        if (!mayMatchIngredient(recipe.id)) return;
        save.disabled = true;
        let saved = 0;
        // Die Zutat, an der ein Fehler haengt: "gibt es nicht mehr" nimmt sie
        // aus dem Stand (reportError).
        let current: RecipeIngredient | null = null;
        // Andere Rezepte mit derselben Schreibweise ziehen mit (#1448, Teil 4).
        const touched = new Set<Recipe>();
        const dialog = captureModalContext();
        const owner = recipesMod._container;
        try {
          for (const { ing, pantryProductId } of chosen) {
            current = ing;
            const res = await api.put(`/recipes/${recipe.id}/ingredient-match`, { name: ing.name, pantryProductId });
            for (const other of applyHouseholdMatch(res.data, ing)) touched.add(other);
            saved += 1;
          }
          // Wie im Einzeldialog: nur diesen Dialog schliessen, nur auf dieser
          // Seite zeichnen und den Fokus nur zurueckgeben, wenn er es war (#1997).
          const ownDialog = isOwnModalOpen(dialog);
          closeSharedModal({ force: true, context: dialog });
          showToast(t('recipes.ingredientMatchSaved'), 'success');
          if (!stillShown(owner)) return;
          renderIngredientSections(recipe);
          for (const other of touched) if (other !== recipe) renderIngredientSections(other);
          if (ownDialog) refocusAfterRender();
        } catch (err) {
          // Was bis zum Fehler gespeichert ist, bleibt gespeichert und steht
          // gleich in der Liste; der Dialog bleibt fuer den Rest offen.
          if (saved && stillShown(owner)) {
            renderIngredientSections(recipe);
            for (const other of touched) if (other !== recipe) renderIngredientSections(other);
          }
          save.disabled = false;
          if (isSelectedPantryItemGone(err)) {
            showToast(errorSentence(err), 'danger');
            // Wie reportError: nur, solange Seite und Dialog noch dieselben sind.
            if (!stillShown(owner) || !isOwnModalOpen(dialog)) return;
            await offerCurrentPantryItems([...panel.querySelectorAll('select[data-ingredient-index]')]);
            return;
          }
          reportError(err, { owner, dialog, recipeId: recipe.id, recipeRef: recipe, ingredientName: current?.name ?? null });
        }
      });
    },
  });
}
