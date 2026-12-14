/**
 * The category field of the editor: the chosen categories as chips, the combobox that suggests
 * and selects them, and the button that creates a category the household does not have yet.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { reportFieldError } from '/components/modal.js';
import { draw, fieldDefault } from '/utils/lit-draw.ts';
import { hintFoldMarkup } from '/utils/fold-markup.ts';
import { isImeComposing } from '/utils/ux.js';
import { errorSentence } from '/utils/friendly-error.js';
import { showToast } from '/utils/toast-show.js';
import {
  categoryCreationState,
  closeCategoryPicker,
  findCategorySuggestions,
  findExactCategory,
  moveCategoryPickerOption,
} from '/utils/note-category-picker.js';
import { NOTE_CATEGORY_NAME_MAX_LENGTH } from '/shared/note-category-name.js';
import { state } from '../state.ts';
import { categoryScopeLabel } from '../common.ts';
import { renderFilters } from '../views/filters.ts';
import type { NoteCategory } from '../types.ts';

function assignableCategories() {
  // The API already returns only the current user's personal categories plus
  // the shared household catalog. Managing that catalog is permission-gated;
  // using an existing household category is intentionally available to all.
  return state.categories;
}

function renderSelectedCategory(category: NoteCategory) {
  return html`<span class="note-category-selection" data-selected-category-id="${category.id}">
    <input type="checkbox" name="note-category" ${fieldDefault(String(category.id))} checked hidden>
    <i data-lucide="${category.scope === 'personal' ? 'user' : 'home'}" aria-hidden="true"></i>
    <span class="note-category-selection__name">${category.name}</span>
    <button type="button" class="note-category-selection__remove" data-category-remove="${category.id}"
            aria-label="${t('noteCategories.removeAction', { name: category.name })}">
      <i data-lucide="x" aria-hidden="true"></i>
    </button>
  </span>`;
}

function renderSelectedCategories(selectedIds: number[]) {
  const selected = new Set(selectedIds.map(Number));
  return assignableCategories()
    .filter((category) => selected.has(Number(category.id)))
    .map(renderSelectedCategory);
}

function renderCategoryScopeControl() {
  if (!state.canManageHousehold) return nothing;
  /* DIE WAHL TRAEGT IHR LABEL (Critique R24 G4-Notizen-P3-1): "Persoenlich"
   * stand als Auswahl ohne sichtbaren Namen, die Erklaerung hinter einem
   * Info-Zeichen als Tooltip. Jetzt "Kategorietyp" als Label ueber der Wahl,
   * die Erklaerung hinter "Mehr dazu" wie jede Hilfe eines Formulars. */
  return html`<div class="form-field note-category-editor__scope">
    <label class="form-label" for="note-category-new-scope">${t('noteCategories.scopeLabel')}</label>
    <select class="form-input" id="note-category-new-scope">
      <option value="personal">${t('noteCategories.personal')}</option>
      <option value="household">${t('noteCategories.household')}</option>
    </select>
    ${hintFoldMarkup({ more: html`<p class="form-hint">${t('noteCategories.scopeHelp')}</p>` })}
  </div>`;
}

export function renderCategoryEditor(selectedIds: number[] = []) {
  return html`
    <div class="form-group note-category-editor">
      <label class="form-label" for="note-category-search">${t('noteCategories.categories')}</label>
      <div class="note-category-editor__choices" id="note-category-choices">
        ${renderSelectedCategories(selectedIds)}
      </div>
      <div class="note-category-picker">
        <div class="note-category-picker__combobox">
          <input type="text" class="form-input" id="note-category-search" maxlength="${NOTE_CATEGORY_NAME_MAX_LENGTH}"
                 placeholder="${t('noteCategories.searchPlaceholder')}" role="combobox"
                 aria-autocomplete="list" aria-expanded="false" aria-controls="note-category-suggestions"
                 autocomplete="off">
          <div class="note-category-picker__list" id="note-category-suggestions" role="listbox"
               aria-label="${t('noteCategories.searchResultsLabel')}" hidden></div>
        </div>
        <div class="note-category-editor__create" id="note-category-create-row" ?hidden=${!state.canManageHousehold}>
          ${renderCategoryScopeControl()}
          <button type="button" class="btn btn--secondary" id="note-category-create" hidden></button>
        </div>
      </div>
    </div>`;
}

function categoryOptionsMarkup(suggestions: NoteCategory[]) {
  return html`${suggestions.map((category) => html`
          <button type="button" class="note-category-picker__option" role="option"
                  id="note-category-option-${category.id}" data-category-option="${category.id}" tabindex="-1"
                  aria-selected="false">
            <i data-lucide="${category.scope === 'personal' ? 'user' : 'home'}" aria-hidden="true"></i>
            <span>${category.name}</span>
            <span class="note-category-picker__scope">${categoryScopeLabel(category)}</span>
          </button>`)}`;
}

/** What the editor needs from the field after wiring it. */
export interface CategoryPicker {
  /** The create button: the save path disables it while the note is saved. */
  createButton: HTMLButtonElement;
  /** Is a category being created right now? Then the note waits. */
  createPending: () => boolean;
  /** Fetches the categories again and drops chosen ones that are gone. */
  offerCurrentCategories: () => Promise<void>;
}

/**
 * Wires the category field of an open editor. `editorIsCurrent` tells whether the editor is
 * still the open one, `savePending` whether the note is being saved, `saveButton` is the save
 * button the create path disables while it runs.
 */
export function wireCategoryPicker(panel: HTMLElement, { editorIsCurrent, savePending, saveButton }: {
  editorIsCurrent: () => boolean;
  savePending: () => boolean;
  saveButton: HTMLButtonElement;
}): CategoryPicker {
  const categoryChoices = panel.querySelector<HTMLElement>('#note-category-choices')!;
  const categorySearch = panel.querySelector<HTMLInputElement>('#note-category-search')!;
  const categoryList = panel.querySelector<HTMLElement>('#note-category-suggestions')!;
  const categoryCreateRow = panel.querySelector<HTMLElement>('#note-category-create-row')!;
  const categoryCreateButton = panel.querySelector<HTMLButtonElement>('#note-category-create')!;
  const categoryScopeSelect = panel.querySelector<HTMLSelectElement>('#note-category-new-scope');
  let activeCategoryOption = -1;
  let pendingCategoryCreate: Promise<unknown> | null = null;

  const selectedCreationScope = () => categoryScopeSelect?.value || 'personal';
  // The exact match in the chosen scope (utils/note-category-picker.js types its
  // scope parameter by its default, null).
  const exactCategory = (name: string): NoteCategory | null => findExactCategory(assignableCategories(), name, selectedCreationScope() as never);

  const selectedCategoryIds = () => [...categoryChoices.querySelectorAll<HTMLInputElement>('input[name="note-category"]:checked')]
    .map((item) => Number(item.value));

  function closeCategorySuggestions() {
    activeCategoryOption = closeCategoryPicker({ categoryList, categorySearch });
  }

  function paintActiveCategoryOption(options: HTMLElement[]) {
    options.forEach((option, index) => {
      const active = index === activeCategoryOption;
      option.classList.toggle('is-active', active);
      option.setAttribute('aria-selected', String(active));
    });
    const active = options[activeCategoryOption];
    if (active) {
      categorySearch.setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView({ block: 'nearest' });
    } else {
      categorySearch.removeAttribute('aria-activedescendant');
    }
  }

  function renderCategorySuggestions({ open = true } = {}) {
    const query = categorySearch.value;
    const available = assignableCategories();
    const suggestions = findCategorySuggestions(available, selectedCategoryIds(), query);
    const creation = categoryCreationState(
      available,
      query,
      selectedCreationScope(),
      !!categoryScopeSelect,
    );

    draw(categoryList, categoryOptionsMarkup(suggestions));
    window.lucide?.createIcons({ el: categoryList });
    activeCategoryOption = activeCategoryOption >= suggestions.length ? -1 : activeCategoryOption;
    paintActiveCategoryOption([...categoryList.querySelectorAll<HTMLElement>('[role="option"]')]);

    const showList = open && suggestions.length > 0;
    categoryList.hidden = !showList;
    categorySearch.setAttribute('aria-expanded', String(showList));
    categoryCreateRow.hidden = !creation.showControls;
    categoryCreateButton.hidden = !creation.canCreate;
    if (creation.canCreate) {
      categoryCreateButton.textContent = t('noteCategories.createAction', { name: query.trim() });
    }
  }

  function selectCategory(category: NoteCategory | undefined) {
    if (!category || categoryChoices.querySelector(`[data-selected-category-id="${CSS.escape(String(category.id))}"]`)) return;
    draw(categoryChoices, renderSelectedCategory(category), 'beforeend');
    window.lucide?.createIcons({ el: categoryChoices });
    categorySearch.value = '';
    renderCategorySuggestions({ open: false });
    closeCategorySuggestions();
    categorySearch.focus();
  }

  categoryChoices.addEventListener('click', (event) => {
    const remove = (event.target as Element).closest('[data-category-remove]');
    if (!remove) return;
    remove.closest('[data-selected-category-id]')?.remove();
    renderCategorySuggestions({ open: document.activeElement === categorySearch });
    categorySearch.focus();
  });

  categorySearch.addEventListener('focus', () => renderCategorySuggestions());
  categorySearch.addEventListener('input', () => {
    activeCategoryOption = -1;
    renderCategorySuggestions();
  });
  categorySearch.addEventListener('keydown', (event) => {
    const popupOpen = !categoryList.hidden;
    if (
      ['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)
      || (event.key === 'Escape' && popupOpen)
    ) {
      // The modal also handles Enter/Escape. A consumed combobox key must
      // select/close only here, never save or close the whole note modal.
      // Once the popup is closed, Escape belongs to the modal again.
      event.stopPropagation();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const movement = moveCategoryPickerOption({
        categoryList,
        categorySearch,
        renderSuggestions: renderCategorySuggestions,
        activeIndex: activeCategoryOption,
        direction,
      });
      activeCategoryOption = movement.activeIndex;
    } else if (event.key === 'Enter' && !isImeComposing(event)) {
      event.preventDefault();
      const options = [...categoryList.querySelectorAll<HTMLElement>('[role="option"]')];
      const active = options[activeCategoryOption];
      if (active) active.click();
      else {
        const exact = exactCategory(categorySearch.value);
        if (exact) selectCategory(exact);
        else if (!categoryCreateButton.hidden) categoryCreateButton.click();
      }
    } else if (event.key === 'Escape' && popupOpen) {
      event.preventDefault();
      closeCategorySuggestions();
    }
  });

  categoryList.addEventListener('click', (event) => {
    const option = (event.target as Element).closest<HTMLElement>('[data-category-option]');
    if (!option) return;
    const category = assignableCategories().find((item) => Number(item.id) === Number(option.dataset.categoryOption));
    selectCategory(category);
  });

  categoryList.addEventListener('pointerdown', (event) => {
    const option = (event.target as Element).closest('[data-category-option]');
    if (!option || event.button !== 0) return;
    // The options use aria-activedescendant and intentionally stay out of
    // the tab order. Keep focus on the input until the following click;
    // otherwise focusout hides the list before touch/click can select it.
    event.preventDefault();
  });

  categoryScopeSelect?.addEventListener('change', () => renderCategorySuggestions({
    open: document.activeElement === categorySearch,
  }));

  panel.querySelector('.note-category-picker')?.addEventListener('focusout', () => {
    queueMicrotask(() => {
      if (!panel.querySelector('.note-category-picker')?.contains(document.activeElement)) closeCategorySuggestions();
    });
  });

  categoryCreateButton?.addEventListener('click', async () => {
    if (!editorIsCurrent() || pendingCategoryCreate || savePending()) return;
    const name = categorySearch.value.trim();
    if (!name) {
      reportFieldError(categorySearch, t('common.required'));
      return;
    }
    const exact = exactCategory(name);
    if (exact) {
      selectCategory(exact);
      return;
    }
    categoryCreateButton.disabled = true;
    saveButton.disabled = true;
    const scope = selectedCreationScope();
    const createRequest = api.post('/notes/categories', { name, scope });
    pendingCategoryCreate = createRequest;
    try {
      const res = await createRequest;
      const category: NoteCategory = res.data;
      if (!state.categories.some((item) => Number(item.id) === Number(category.id))) {
        state.categories.push(category);
      }
      if (!editorIsCurrent()) return;
      selectCategory(category);
      renderFilters();
    } catch (err) {
      if (editorIsCurrent()) {
        showToast(errorSentence(err), 'danger');
      }
    } finally {
      if (pendingCategoryCreate === createRequest) pendingCategoryCreate = null;
      if (editorIsCurrent() && !savePending()) {
        categoryCreateButton.disabled = false;
        saveButton.disabled = false;
      }
    }
  });

  async function offerCurrentCategories() {
    try {
      const res = await api.get('/notes/categories');
      state.categories = res.data ?? [];
      state.canManageHousehold = !!res.meta?.can_manage_household;
    } catch {
      return;
    }
    if (!editorIsCurrent()) return;
    const known = new Set(state.categories.map((category) => Number(category.id)));
    for (const chip of [...categoryChoices.querySelectorAll<HTMLElement>('[data-selected-category-id]')]) {
      if (!known.has(Number(chip.dataset.selectedCategoryId))) chip.remove();
    }
    renderCategorySuggestions({ open: false });
    renderFilters();
    categorySearch.focus();
  }

  return {
    createButton: categoryCreateButton,
    createPending: () => pendingCategoryCreate !== null,
    offerCurrentCategories,
  };
}
