/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 *
 * Recipes from a CSV file (#2882): choose the file, match its columns, read what
 * happens to each row, then import. The server decides; the preview shows its
 * plan, and the import runs the same one.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { openModal as openSharedModal } from '/components/modal.js';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { randomIdempotencyKey, doseOutcomeUnknown as outcomeUnknown } from '/utils/health-meds.ts';
import { showToast } from '/utils/toast-show.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import {
  readRecipeFile, guessMapping, buildRecipes, FIELDS, MAX_IMPORT_BYTES,
  type Field, type FileProblem, type ImportRecipe, type Mapping, type RecipeTable,
} from '/utils/recipe-csv.ts';
import { readOnly } from '../access.ts';
import { loadRecipes, mealTypeOptions } from '../data.ts';
import { recipesMod } from '../state.ts';
import { renderRecipeList } from '../views/list.ts';
import { stillShown } from '../errors.ts';
import type { DialogHandle } from '/components/modal.js';

type Action = 'create' | 'rename' | 'overwrite' | 'skip' | 'error';
interface ReportRow { row: number; title: string; action: Action; problem?: string; new_title?: string; recipe_id?: number; warnings: string[] }
interface Report { counts: Record<Action, number>; rows: ReportRow[] }

/* A household that writes its sheet in another language than it reads the app in. */
const MEAL_WORDS: Record<string, string[]> = {
  breakfast: ['Frühstück'],
  lunch: ['Mittagessen', 'Mittag'],
  dinner: ['Abendessen', 'Abendbrot', 'supper'],
  snack: ['Imbiss'],
};

const FIELD_LABELS: Record<Field, string> = {
  title: 'common.nameLabel',
  category: 'recipes.csv.mealField',
  servings: 'recipes.servingsLabel',
  ingredients: 'recipes.ingredientsLabel',
  quantity: 'meals.ingredientQtyPlaceholder',
  unit: 'common.unit',
  preparation: 'recipes.preparationLabel',
  notes: 'recipes.notesLabel',
  url: 'recipes.urlLabel',
};

const FILE_PROBLEMS: Record<FileProblem, string> = {
  xlsx: 'recipes.csv.errorExcel',
  not_text: 'recipes.csv.errorNotCsv',
  empty: 'recipes.csv.errorNoRows',
  header_only: 'recipes.csv.errorNoRows',
  too_large: 'recipes.csv.errorTooLarge',
  too_many_rows: 'recipes.csv.errorTooLarge',
};

const PROBLEMS: Record<string, string> = {
  title_missing: 'recipes.csv.reasonNoName',
  servings: 'recipes.servingsInvalid',
  exists: 'recipes.csv.reasonExists',
  twice_in_file: 'recipes.csv.reasonTwice',
  mirrored: 'recipes.csv.reasonMirrored',
  ambiguous: 'recipes.csv.reasonAmbiguous',
};

const WARNINGS: Record<string, string> = {
  link_in_notes: 'recipes.csv.warningLink',
  extra_in_notes: 'recipes.csv.warningExtra',
};

const ACTIONS: Record<Action, string> = {
  create: 'recipes.csv.actionNew',
  rename: 'recipes.csv.actionRename',
  overwrite: 'recipes.csv.actionOverwrite',
  skip: 'recipes.csv.actionSkip',
  error: 'recipes.csv.actionError',
};

/* What needs a look stands first: in a list of hundreds a failed row is otherwise lost. */
const ROW_ORDER: Action[] = ['error', 'skip', 'overwrite', 'rename', 'create'];

const written = (counts: Report['counts']) => counts.create + counts.rename + counts.overwrite;

function mealWords() {
  return Object.fromEntries(mealTypeOptions()
    .map(({ key, label }) => [key, [label, ...(MEAL_WORDS[key] ?? [])]]));
}

function reportRow(entry: ReportRow, recipe: ImportRecipe) {
  const notes = [
    // Every reason without a sentence of its own is a length or a count.
    entry.problem ? t(PROBLEMS[entry.problem] ?? 'recipes.csv.reasonTooLong') : '',
    entry.new_title ? t('recipes.csv.renamedTo', { name: entry.new_title }) : '',
    ...entry.warnings.map((w) => t(WARNINGS[w])),
  ].filter(Boolean);
  return html`<li class="recipe-import__row recipe-import__row--${entry.action}">
    <span class="recipe-import__action">${t(ACTIONS[entry.action])}</span>
    <span class="recipe-import__name">${entry.title}</span>
    <span class="recipe-import__meta form-hint">${t('recipes.csv.row', { row: recipe.rows.join(', ') })}${notes.length ? ` · ${notes.join(' · ')}` : ''}</span>
  </li>`;
}

export function openRecipeImport() {
  // The toolbar button and the empty state both end here.
  if (readOnly()) return;

  let table: RecipeTable | null = null;
  let mapping: Mapping | null = null;
  let recipes: ImportRecipe[] = [];
  let unused: string[] = [];
  let report: Report | null = null;
  let onDuplicate = 'skip';
  /* One key per previewed import: a second tap or a retry after a lost answer
   * gets the first answer instead of a second import. */
  let attemptKey = '';
  let fileError = '';
  let error = '';
  let busy = false;
  let fileRead = 0;
  let previewRun = 0;
  let body: HTMLElement;
  let dialog: DialogHandle;

  const request = (dryRun: boolean) => ({
    dry_run: dryRun,
    on_duplicate: onDuplicate,
    recipes: recipes.map(({ rows, ...recipe }) => ({ row: rows[0], ...recipe })),
  });

  // The dialog lifts the footer out of the body, so parts are looked up on its panel.
  const part = <T extends HTMLElement = HTMLElement>(id: string) => (body.closest('.modal-panel') ?? body).querySelector<T>(`#recipe-import-${id}`)!;

  const columnSelect = (field: Field) => html`
    <div class="form-group">
      <label class="form-label" for="recipe-import-${field}">${t(FIELD_LABELS[field])}</label>
      <select class="form-input" id="recipe-import-${field}" @change=${(e: Event) => {
        const value = (e.target as HTMLSelectElement).value;
        mapping![field] = value === '' ? null : Number(value);
        void preview();
      }}>
        <option value="" ?selected=${mapping![field] === null}>${t('recipes.csv.columnNone')}</option>
        ${table!.header.map((name, at) => html`<option value=${at} ?selected=${mapping![field] === at}>${name || t('recipes.csv.columnNumber', { number: at + 1 })}</option>`)}
      </select>
    </div>`;

  /* draw() replaces what it is given, so what keeps a value or the focus is
   * drawn once: the file field and the frame by mount(), the column and
   * duplicate choices once per file, and only the plan on every change. */
  const paintChoices = () => {
    draw(part('choices'), !table ? nothing : html`
      <fieldset class="recipe-import__columns">
        <legend class="form-label">${t('recipes.csv.columnsTitle')}</legend>
        ${FIELDS.map(columnSelect)}
      </fieldset>
      <p class="form-hint recipe-import__unused" id="recipe-import-unused" hidden></p>
      <div class="form-group">
        <label class="form-label" for="recipe-import-duplicates">${t('recipes.csv.duplicatesLabel')}</label>
        <select class="form-input" id="recipe-import-duplicates" aria-describedby="recipe-import-overwrite-hint" @change=${(e: Event) => {
          onDuplicate = (e.target as HTMLSelectElement).value;
          void preview();
        }}>
          <option value="skip">${t('recipes.csv.duplicateSkip')}</option>
          <option value="overwrite">${t('recipes.csv.duplicateOverwrite')}</option>
          <option value="rename">${t('recipes.csv.duplicateRename')}</option>
        </select>
        <p class="form-hint" id="recipe-import-overwrite-hint">${t('recipes.csv.overwriteHint')}</p>
      </div>`);
  };

  const paintPlan = () => {
    const note = (body.closest('.modal-panel') ?? body).querySelector<HTMLElement>('#recipe-import-unused');
    if (note) {
      note.textContent = unused.length ? t('recipes.csv.unused', { columns: unused.join(', ') }) : '';
      note.hidden = !unused.length;
    }
    part('summary').textContent = report ? t('recipes.csv.summary', report.counts) : '';
    part('error').textContent = error;
    part('error').hidden = !error;
    draw(part('rows'), report ? html`${report.rows
      .map((entry, i) => ({ entry, recipe: recipes[i] }))
      .sort((a, b) => ROW_ORDER.indexOf(a.entry.action) - ROW_ORDER.indexOf(b.entry.action))
      .map(({ entry, recipe }) => reportRow(entry, recipe))}` : nothing);
    const count = report ? written(report.counts) : 0;
    const button = part<HTMLButtonElement>('commit');
    button.disabled = busy || !count;
    // What the running import was built from is not to be changed under it.
    for (const field of (body.closest('.modal-panel') ?? body).querySelectorAll<HTMLInputElement>('input, select')) field.disabled = busy;
    button.textContent = t('recipes.csv.confirm', { number: count });
  };

  /** The plan for the current columns; a late answer of an earlier choice is dropped. */
  const preview = async () => {
    const run = ++previewRun;
    report = null;
    error = '';
    recipes = [];
    unused = [];
    if (table && mapping) {
      ({ recipes, unused } = buildRecipes(table, mapping, mealWords()));
      if (mapping.title === null) error = t('recipes.csv.needName');
    }
    paintPlan();
    if (!table || error) return;
    try {
      const res = await api.post('/recipes/import', request(true));
      if (run !== previewRun) return;
      report = res.data;
      attemptKey = randomIdempotencyKey();
    } catch (err) {
      if (run !== previewRun) return;
      error = errorSentence(err);
    }
    paintPlan();
  };

  const chooseFile = async (e: Event) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    const run = ++fileRead;
    table = null;
    fileError = '';
    // The plan of the last file must not be importable while this one is read.
    previewRun += 1;
    report = null;
    paintPlan();
    if (file) {
      try {
        // Judged by size first, so a huge file is not read into memory.
        const read = file.size > MAX_IMPORT_BYTES
          ? { problem: 'too_large' as const }
          : readRecipeFile(new Uint8Array(await file.arrayBuffer()));
        if (run !== fileRead) return;
        if (read.problem) fileError = t(FILE_PROBLEMS[read.problem]);
        else {
          table = read.table;
          mapping = guessMapping(table!.header);
          onDuplicate = 'skip';
        }
      } catch {
        if (run !== fileRead) return;
        fileError = t('recipes.csv.errorNotCsv');
      }
    }
    part('file-error').textContent = fileError;
    part('file-error').hidden = !fileError;
    paintChoices();
    await preview();
  };

  const commit = async () => {
    if (busy || !report || readOnly()) return;
    busy = true;
    error = '';
    paintPlan();
    const owner = recipesMod._container;
    try {
      const expected = report.rows.flatMap((entry) => entry.recipe_id ?? []);
      const res = await api.post('/recipes/import', { ...request(false), expected_overwrite: expected }, { headers: { 'Idempotency-Key': attemptKey } });
      // A 200 whose body was lost on the way: written perhaps, so the key stays.
      if (!res?.data) throw Object.assign(new Error('The import answered without a readable report.'), { status: 0 });
      const done: Report = res.data;
      if (dialog.isOpen()) dialog.close({ force: true });
      showToast(t('recipes.csv.done', {
        number: written(done.counts), skipped: done.counts.skip, failed: done.counts.error,
      }), 'success');
      if (!stillShown(owner)) return;
      await reloadAfterSave(async () => {
        await loadRecipes();
        if (stillShown(owner)) {
          renderRecipeList({ repaint: true });
          refocusAfterRender();
        }
      });
    } catch (err) {
      busy = false;
      // Closed meanwhile: the dialog cannot say it, so the toast does.
      if (!dialog.isOpen()) {
        showToast(errorSentence(err), 'danger');
        return;
      }
      // The household's recipes changed since the preview: show the new plan.
      if ((err as { data?: { reason?: string } }).data?.reason === 'recipes_import_changed') {
        await preview();
        error = errorSentence(err);
      } else {
        error = errorSentence(err);
        // A clear refusal wrote nothing; only an open outcome keeps the key.
        if (!outcomeUnknown(err as { status?: number })) attemptKey = randomIdempotencyKey();
      }
      paintPlan();
    }
  };

  const frame = () => html`
    <div class="form-group">
      <p class="form-hint" id="recipe-import-intro">${t('recipes.csv.intro')}</p>
      <label class="form-label" for="recipe-import-file">${t('recipes.csv.fileLabel')}</label>
      <input type="file" class="form-input" id="recipe-import-file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
             aria-describedby="recipe-import-intro" @change=${chooseFile}>
      <p class="form-error" id="recipe-import-file-error" role="alert" hidden></p>
    </div>
    <div id="recipe-import-choices"></div>
    <p class="recipe-import__summary" id="recipe-import-summary" role="status"></p>
    <p class="form-error" id="recipe-import-error" role="alert" hidden></p>
    <ul class="recipe-import__rows" id="recipe-import-rows"></ul>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <button type="button" class="btn btn--secondary" @click=${() => dialog.close()}>${t('common.cancel')}</button>
      <button type="button" class="btn btn--primary" id="recipe-import-commit" disabled @click=${commit}>${t('recipes.csv.confirm', { number: 0 })}</button>
    </div>`;

  dialog = openSharedModal({
    title: t('recipes.csv.title'),
    size: 'md',
    mount: (el: HTMLElement) => { body = el; draw(el, frame()); },
  });
}
