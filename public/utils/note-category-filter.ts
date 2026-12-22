type FilterCategory = { id?: number | string | null; name?: string };

type FilterNote = { categories?: FilterCategory[] | null };

type FilterState = {
  categories?: FilterCategory[] | null;
  filterCategoryIds?: Array<number | string> | null;
  notes?: FilterNote[] | null;
};

/** Returns true when a note contains every selected category (AND filter). */
export function noteMatchesCategories(note: FilterNote, selectedCategoryIds: Array<number | string> | null | undefined): boolean {
  if (!selectedCategoryIds?.length) return true;
  const assigned = new Set((note.categories || []).map((category) => Number(category.id)));
  return selectedCategoryIds.every((id) => assigned.has(Number(id)));
}

/** Kategorie-IDs, die in der aktuellen Notizmenge tatsaechlich vorkommen. */
export function occupiedNoteCategoryIds(notes: FilterNote[] | null | undefined): Set<number> {
  return new Set(
    (notes || []).flatMap((note) => (note.categories || []).map((category) => Number(category.id))),
  );
}

/** Drops filters whose category disappeared since the previous page visit. */
export function pruneMissingNoteCategoryIds<T extends number | string>(selectedCategoryIds: T[] | null | undefined, categories: FilterCategory[] | null | undefined): T[] {
  const visibleIds = new Set((categories || []).map((category) => Number(category.id)));
  return (selectedCategoryIds || []).filter((id) => visibleIds.has(Number(id)));
}

/**
 * Entfernt eine serverseitig gelöschte Kategorie sofort aus allen Notes-
 * Ansichten. Der anschließende GET bleibt die autoritative Reconciliation,
 * aber ein vorübergehender Ladefehler darf keine gelöschten Badges konservieren.
 */
export function removeNoteCategoryFromState(state: FilterState, categoryId: unknown): void {
  const id = Number(categoryId);
  state.categories = (state.categories || []).filter((category) => Number(category.id) !== id);
  state.filterCategoryIds = (state.filterCategoryIds || []).filter((selectedId) => Number(selectedId) !== id);
  state.notes = (state.notes || []).map((note) => {
    const categories = (note.categories || []).filter((category) => Number(category.id) !== id);
    return categories.length === (note.categories || []).length ? note : { ...note, categories };
  });
}
