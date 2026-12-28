/**
 * Module: category manager - the shapes its parts share (phase 4, R3)
 * Purpose: what a caller hands to `configure()`, a row as the manager reads it, the events and
 *          refusals it answers. Types only.
 */

/** Eine Gruppe der Liste, wie `configure({ groups })` sie reicht. */
export interface CategoryGroup {
  key: string;
  labelKey?: string;
  addLabelKey?: string;
  subcategories?: boolean;
}

/** Eine Zeile der Server-Antwort oder einer Unterzeile, gelesen mit den Feldern dieser Komponente. */
export interface CategoryItem {
  key?: string | number;
  id?: string | number;
  label?: string | null;
  name?: string;
  type?: string;
  group?: string;
  icon?: string | null;
  color?: string | null;
  subcategories?: CategoryItem[];
  [field: string]: unknown;
}

/** Was ein Aufrufer dem Verwalter in `configure()` mitgibt. */
export interface CategoryManagerOptions {
  basePath: string;
  groups?: CategoryGroup[];
  groupField?: string;
  supportsSubcategories?: boolean;
  localizedLabels?: boolean;
  labelResolver?: (item: CategoryItem) => string | undefined;
  titleKey?: string;
  hintKey?: string;
  addPlaceholderKey?: string;
  colors?: string[];
  unifiedAdd?: boolean;
  rowIconResolver?: (item: CategoryItem) => string | null | undefined;
  addScopeLabelKey?: string;
  addScopeHelpKey?: string;
  addMaxLength?: number;
  deleteConfirmKey?: string;
  deleteDetailKey?: string;
  subDeleteDetailKey?: string;
  errorFallbackKey?: string;
  addedKey?: string;
  renamedKey?: string;
  deletedKey?: string;
  deleteNamedKey?: string;
  alreadyDeletedReason?: string;
  numericKeys?: boolean;
  /** Turns the icon choice on; the icon of an entry that has none. */
  iconFallback?: string;
}

/** Die Optionen, die dieser Verwalter dem Sortable-Wrapper uebergibt. */
export interface SortableOptions {
  handle?: string;
  draggable?: string;
  onEnd?: (evt: SortableEndEvent) => void;
  sort?: boolean;
  rendererOwned?: boolean;
}

/** Die Sortable-Instanz, wie der Wrapper sie liefert. */
export interface SortableInstance {
  el?: Element;
  destroy: () => void;
}

/** Das rohe SortableJS-Ereignis am Drag-Ende. */
export interface SortableEndEvent {
  item?: HTMLElement | null;
}

/** Ein gespeicherter Add-Eingabewert, den ein Teil-Render zurueckschreibt. */
export interface AddInputSnapshot {
  isSub: boolean;
  match: string;
  value: string;
}

/** Fehlerform des Servers, wie `_errMsg` sie liest. */
export interface CategoryError {
  status?: number;
  data?: { reason?: string; count?: number };
}

/** Was `category-manager-changed` als `detail` traegt. */
export interface CategoryChangeDetail {
  action?: string;
  key?: string;
  item?: CategoryItem;
}
