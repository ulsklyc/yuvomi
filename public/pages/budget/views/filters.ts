/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { state, budgetMod, budgetHooks } from '../state.ts';
import { reloadMonth } from '../data.ts';

/* Die Delegation fuer Filter-Tipps im Seitenkoerper: Kategorie- und
 * Unterkategorie-Balken, die Chips im Listenkopf, "Filter leeren". Als eigene
 * Funktion, damit ein Test den Tipp durch DIESELBE Stelle schickt wie der
 * Browser - was der Balken an den Filter weiterreicht, steht hier. */
export function onBudgetBodyClick(event: Event, budgetBody: Element | null): void {
  const subcategoryButton = (event.target as Element).closest<HTMLElement>(
    'button[data-subcategory-category][data-subcategory-filter]'
  );

  if (subcategoryButton && budgetBody!.contains(subcategoryButton)) {
    toggleSubcategoryFilter(
      subcategoryButton.dataset.subcategoryCategory as string,
      subcategoryButton.dataset.subcategoryFilter as string
    );
    return;
  }

  const chipCategoryButton = (event.target as Element).closest<HTMLElement>(
    'button[data-clear-category-filter]'
  );

  if (chipCategoryButton && budgetBody!.contains(chipCategoryButton)) {
    toggleCategoryFilter(chipCategoryButton.dataset.clearCategoryFilter);
    return;
  }
  const chipSubcategoryButton = (event.target as Element).closest<HTMLElement>(
    'button[data-clear-subcategory-category][data-clear-subcategory-key]'
  );

  if (chipSubcategoryButton && budgetBody!.contains(chipSubcategoryButton)) {
    toggleSubcategoryFilter(
      chipSubcategoryButton.dataset.clearSubcategoryCategory as string,
      chipSubcategoryButton.dataset.clearSubcategoryKey as string
    );
    return;
  }

  const categoryButton = (event.target as Element).closest<HTMLElement>('button[data-category-filter]');
  if (categoryButton && budgetBody!.contains(categoryButton)) {
    toggleCategoryFilter(categoryButton.dataset.categoryFilter, categoryButton.dataset.categoryKind);
    return;
  }

  const clearBudgetFilterButton = (event.target as Element).closest<HTMLElement>('button[data-clear-budget-filters]');
  if (clearBudgetFilterButton && budgetBody!.contains(clearBudgetFilterButton)) {
    void clearBudgetFilters();
  }
}

export function toggleCategoryFilter(category: string | null | undefined, kind: string | null | undefined = null): void {
  state.categoryFilter = state.categoryFilter === category ? null : (category as string);
  state.subcategoryFilter = null;
  budgetHooks.renderBody!();
  focusFilterResult({ category, kind });
}

export function toggleSubcategoryFilter(category: string, key: string): void {
  const current = state.subcategoryFilter;
  if (current?.category === category && current!.key === key) {
    state.subcategoryFilter = null;
  } else {
    state.subcategoryFilter = { category, key };
  }

  budgetHooks.renderBody!();
  focusFilterResult({ category, subcategoryKey: key });
}

export async function clearBudgetFilters(): Promise<void> {
  const needsReload = state.accountFilterId != null;
  state.accountFilterId = null;
  state.accountFilterFrom = null;
  state.categoryFilter = null;
  state.subcategoryFilter = null;
  state.responsibleFilterId = null;
  state.responsibleFilterCachedName = '';
  if (needsReload) await reloadMonth();
  budgetHooks.renderBody!();
  focusFilterResult({ focusList: true });
}

/* Stehen Balken und Liste nebeneinander? Dieselbe Frage, die das CSS stellt
 * (`@container budget-page (min-width: 960px)`, budget.css), an dieselbe
 * Flaeche: die Inhaltsbreite von `#budget-body`, nicht die des Fensters. Mit
 * der Seitenleiste daneben ist ein 1200px-Fenster eine einspaltige Flaeche -
 * `matchMedia` hielt sie fuer zweispaltig und liess den Fokus auf einem Balken,
 * dessen Liste eine Bildschirmhoehe tiefer stand (#1593: "below a 960 px
 * container"). */
const BUDGET_TWO_COLUMN_MIN = 960;
function budgetBodyIsTwoColumn(body: Element): boolean {
  const style = globalThis.getComputedStyle?.(body);
  const padding = style
    ? (Number.parseFloat(style.paddingInlineStart) || 0) + (Number.parseFloat(style.paddingInlineEnd) || 0)
    : 0;
  return (body.clientWidth || 0) - padding >= BUDGET_TWO_COLUMN_MIN;
}

export function focusFilterResult({ category = null, kind = null, subcategoryKey = null, focusList = false }: {
  category?: string | null;
  kind?: string | null;
  subcategoryKey?: string | null;
  focusList?: boolean;
} = {}): void {
  const body = budgetMod._container?.querySelector('#budget-body');
  if (!body) return;

  const narrow = !budgetBodyIsTwoColumn(body);
  const listHeading = body.querySelector<HTMLElement>('.budget-list-header__title');
  if (narrow) {
    body.querySelector('.budget-list-section')?.scrollIntoView?.({ block: 'start' });
    listHeading?.focus({ preventScroll: true });
    return;
  }

  let target: HTMLElement | null = null;
  if (!focusList && category != null) {
    const selector = subcategoryKey == null
      ? 'button[data-category-filter]'
      : 'button[data-subcategory-category][data-subcategory-filter]';
    const matches = [...body.querySelectorAll<HTMLElement>(selector)].filter((button) => (
      subcategoryKey == null
        ? button.dataset.categoryFilter === category
        : button.dataset.subcategoryCategory === category
          && button.dataset.subcategoryFilter === subcategoryKey
    ));
    // Eine Kategorie mit Einnahmen und Ausgaben hat ZWEI Balken. Der Fokus
    // gehoert dem getippten (sein Block reist als `kind` mit), nicht dem
    // ersten Treffer im Dokument - sonst springt er in den anderen Block. Ohne
    // `kind` (der Chip im Listenkopf) oder wenn der Block nach dem Neuaufbau
    // fehlt, bleibt es beim ersten.
    target = matches.find((button) => kind != null && button.dataset.categoryKind === kind)
      ?? matches[0]
      ?? null;
  }
  (target ?? listHeading)?.focus();
}
