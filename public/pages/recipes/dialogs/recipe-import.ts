/**
 * Part of the recipes page: "Import from URL" in the new-recipe dialog (#1890).
 * The entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { t, getNumberFormat } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { confirmOverModal, whenModalClosed } from '/components/modal/index.ts';
import type { DialogHandle } from '/components/modal/index.ts';
import { DEFAULT_CATEGORY_NAME } from '/utils/shopping-categories.ts';
import { ingredientRowHTML, numberIngredientRows } from '/utils/ingredient-row.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { NUTRIENT_KEYS } from '/utils/health-nutrition.ts';
import { isImeComposing } from '/utils/tactile.ts';
import { readOnly } from '../access.ts';
import { mealCategories } from '../data.ts';
import { stillShown } from '../errors.ts';
import { recipesMod } from '../state.ts';
import type { RecipeIngredient } from '../types.ts';

/** What `POST /recipes/from-url` answers. */
export type RecipeDraft = {
  title: string,
  preparation: string | null,
  recipe_url: string,
  ingredients: RecipeIngredient[],
  servings?: number | null,
  nutrition?: Record<string, number | null> | null,
  image_data: string | null,
  truncated?: string[],
  duplicate?: { title: string } | null,
};

/** The fields an import fills, each as one string; '' is an empty field. */
export type ImportFields = Record<Field, string>;
type Field = 'title' | 'preparation' | 'url' | 'image' | 'ingredients' | 'servings' | `nutrition_${string}`;

/** The picture of the dialog: `null` removed, `undefined` not touched. */
type Picture = { get: () => string | null | undefined, set: (dataUrl: string | undefined) => void };

/** Each nutrient on its own: the page often names only some of the eight. */
const NUTRITION_FIELDS = NUTRIENT_KEYS.map((key) => `nutrition_${key}` as const);
const FIELDS: Field[] = ['title', 'preparation', 'url', 'image', 'ingredients', 'servings', ...NUTRITION_FIELDS];

/** A nutrient as the form shows it: with the separator of the region, or `parseAmountInput` refuses "0.125" under de. */
export const nutrientText = (value: number | null | undefined) => (
  value == null ? '' : getNumberFormat({ useGrouping: false, maximumFractionDigits: 20 }).format(value));
/** Reads each nutrient field through `read`. */
const nutrientFields = (read: (key: string) => string) => Object.fromEntries(NUTRIENT_KEYS.map((key) => [`nutrition_${key}`, read(key)]));

/**
 * The fields the person filled and the import would replace. Not one of them: an empty
 * field, one that still holds what the import before (`last`) wrote, and one the page
 * says nothing about (`offered` is '').
 */
export const typedFields = (now: Partial<ImportFields>, offered: Partial<ImportFields>, last: Partial<ImportFields> | null) => FIELDS
  .filter((field) => now[field] && now[field] !== last?.[field] && offered[field] && now[field] !== offered[field]);

export function recipeImportSection(isEdit: boolean) {
  if (isEdit) return nothing;
  return html`
    <div class="form-group recipe-import-group">
      <label class="form-label" for="recipe-import-url">${t('recipes.importUrlLabel')}</label>
      <div class="recipe-import-row">
        <input id="recipe-import-url" class="form-input" type="url" placeholder="${t('recipes.urlPlaceholder')}">
        <button type="button" class="btn btn--secondary" id="recipe-import-btn">${t('recipes.importButton')}</button>
      </div>
      <p class="form-hint" id="recipe-import-status" role="status" aria-live="polite" hidden></p>
      <p class="form-error" id="recipe-import-error" role="alert" hidden></p>
      <p class="form-hint form-hint--warning" id="recipe-import-truncated" role="status" hidden></p>
      <p class="form-hint form-hint--warning" id="recipe-import-duplicate" role="status" hidden></p>
    </div>`;
}

function normalizeClientImportUrl(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

export function appendIngredientRows(ingList: HTMLElement, ingredients: RecipeIngredient[]) {
  ingList.insertAdjacentHTML('beforeend', ingredients.map((i) => ingredientRowHTML({
    name: i.name,
    quantity: i.quantity ?? '',
    category: i.category ?? DEFAULT_CATEGORY_NAME,
    categories: mealCategories(),
  })).join(''));
}

/** The rows as one string, '' when none of them carries a word. */
function ingredientRows(ingList: HTMLElement): string {
  const rows = [...ingList.querySelectorAll<HTMLElement>('.ingredient-row')].map((row) => [
    row.querySelector<HTMLInputElement>('.ingredient-row__name')?.value.trim() ?? '',
    row.querySelector<HTMLInputElement>('.ingredient-row__qty')?.value.trim() ?? '',
    row.querySelector<HTMLSelectElement>('.ingredient-row__cat')?.value ?? '',
  ]).filter(([name, quantity]) => name || quantity);
  return rows.length ? JSON.stringify(rows) : '';
}

/**
 * One lock for saving and importing: while one runs, neither starts. A half-filled form would be
 * stored while the page loads, and an import that ends frees no save button that still waits.
 */
export function lockRecipeForm(panel: HTMLElement, busy: boolean) {
  for (const control of panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>('#recipe-save, #recipe-import-btn, #recipe-import-url')) {
    control.disabled = busy;
  }
}

export function wireRecipeImport(panel: HTMLElement, ingList: HTMLElement, getDialog: () => DialogHandle, picture: Picture) {
  const find = <T extends HTMLElement>(id: string) => panel.querySelector<T>(`#${id}`)!;
  const urlInput = find<HTMLInputElement>('recipe-import-url');
  const btn = find<HTMLButtonElement>('recipe-import-btn');
  const titleInput = find<HTMLInputElement>('recipe-title');
  const preparationInput = find<HTMLTextAreaElement>('recipe-preparation');
  const linkInput = find<HTMLInputElement>('recipe-url');
  const servingsInput = find<HTMLInputElement>('recipe-servings');
  const nutrientInput = (key: string) => find<HTMLInputElement>(`recipe-nutrition-${key}`);
  const status = find('recipe-import-status');
  const lines = [status, find('recipe-import-error'), find('recipe-import-truncated'), find('recipe-import-duplicate')];
  const [, error, truncated, duplicate] = lines;

  const say = (line: HTMLElement, text: string) => { line.textContent = text; line.hidden = !text; };
  const clearFeedback = () => { for (const line of lines) say(line, ''); status.classList.remove('form-hint--success'); };

  const current = (): ImportFields => ({
    title: titleInput.value.trim(),
    preparation: preparationInput.value.trim(),
    url: linkInput.value.trim(),
    image: picture.get() ?? '',
    ingredients: ingredientRows(ingList),
    servings: servingsInput.value.trim(),
    ...nutrientFields((key) => nutrientInput(key).value.trim()),
  });
  /** The form as the last import left it. */
  let last: ImportFields | null = null;

  function apply(draft: RecipeDraft, offered: ImportFields) {
    const now = current();
    // Without a value on the page, what an earlier import wrote goes and what the person typed stays.
    const replaces = (field: Field) => Boolean(offered[field]) || now[field] === (last?.[field] ?? '');
    if (replaces('title')) titleInput.value = offered.title;
    if (replaces('preparation')) preparationInput.value = offered.preparation;
    if (replaces('url')) linkInput.value = offered.url;
    if (replaces('servings')) servingsInput.value = offered.servings;
    for (const key of NUTRIENT_KEYS) {
      if (replaces(`nutrition_${key}`)) nutrientInput(key).value = offered[`nutrition_${key}`];
    }
    if (replaces('image')) picture.set(draft.image_data ?? undefined);
    if (replaces('ingredients')) {
      ingList.replaceChildren();
      appendIngredientRows(ingList, draft.ingredients);
      numberIngredientRows(ingList);
      if (window.lucide) window.lucide.createIcons({ el: ingList });
    }
    const written = current();
    last = Object.fromEntries(FIELDS.map((field) => [field, replaces(field) ? written[field] : ''])) as ImportFields;
    const details = linkInput.closest('details');
    if (details) details.open = true;
  }

  const runImport = async () => {
    if (readOnly() || btn.disabled) return;
    clearFeedback();
    const validUrl = normalizeClientImportUrl(urlInput.value);
    if (!validUrl) {
      say(error, t('recipes.importErrorInvalidUrl'));
      urlInput.focus();
      return;
    }
    const owner = recipesMod._container;
    const gone = () => getDialog().signal.aborted || !stillShown(owner);
    /** Under "Discard changes?" the form is parked: the answer waits until it is back, or gone. */
    const formIsBack = async () => {
      while (!gone() && !getDialog().isOpen()) {
        await whenModalClosed();
        // The question is gone a moment before the form is the open dialog again.
        await new Promise((resolve) => { setTimeout(resolve); });
      }
      return !gone();
    };
    lockRecipeForm(panel, true);
    say(status, t('recipes.importLoading'));
    let draft: RecipeDraft;
    try {
      draft = (await api.post('/recipes/from-url', { url: validUrl })).data;
    } catch (err) {
      if (!await formIsBack()) return;
      clearFeedback();
      say(error, errorSentence(err, 'recipes.importErrorUnreachable'));
      return;
    } finally {
      lockRecipeForm(panel, false);
    }
    if (!await formIsBack()) return;
    clearFeedback();
    const offered: ImportFields = {
      title: draft.title,
      preparation: draft.preparation ?? '',
      url: draft.recipe_url,
      image: draft.image_data ?? '',
      ingredients: draft.ingredients.length ? JSON.stringify(draft.ingredients) : '',
      servings: draft.servings ? String(draft.servings) : '',
      ...nutrientFields((key) => nutrientText(draft.nutrition?.[key])),
    };
    // Asked now and not before the fetch: only now is known what the page would replace, and
    // what was typed while it loaded counts as well.
    if (typedFields(current(), offered, last).length > 0) {
      const replace = await confirmOverModal(t('recipes.importReplaceTitle'), {
        detail: t('recipes.importReplaceDetail'),
        confirmLabel: t('recipes.importReplaceConfirm'),
        closeOnConfirm: false,
      });
      if (!replace || gone()) return;
    }
    apply(draft, offered);
    status.classList.add('form-hint--success');
    say(status, t('recipes.importSuccess'));
    if (draft.truncated?.length) say(truncated, t('recipes.importTruncated'));
    if (draft.duplicate?.title) say(duplicate, t('recipes.importDuplicateWarning', { title: draft.duplicate.title }));
  };
  btn.addEventListener('click', runImport);
  urlInput.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || isImeComposing(e)) return;
    // The dialog's own Enter handler would press "Add" as well.
    e.preventDefault();
    e.stopPropagation();
    runImport();
  });
}
