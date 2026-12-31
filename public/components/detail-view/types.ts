/**
 * Module: types of the shared read view (phase 4, R3)
 * Purpose: the options a caller passes and the state the parts share. Types only: the parts import them
 *          with `import type`, nothing of this file is left at run time.
 * Dependencies: /components/dialog-focus.ts (type of the focus note)
 */
import type { rememberFocus } from '/components/dialog-focus.ts';

/** Schliesst DIESE Ansicht: das Blatt, das Popover oder das Abmelden der Spalte. */
export type DetailClose = (options?: { force?: boolean; fokus?: boolean }) => Promise<unknown>;

/** Was ein Knopf der Leseansicht seinem Handler mitgibt. */
interface DetailActionContext {
  close: DetailClose;
  button: HTMLButtonElement;
}

/** Eine Folgeaktion am Ende einer Zeile. */
export interface DetailRowAction {
  id?: string;
  label: string;
  icon?: string;
  onClick: (context: { button: HTMLButtonElement }) => unknown;
}

/** Eine Metazeile, siehe rowMarkup (rows.ts). `hidden` nimmt sie aus der Ansicht. */
export interface DetailRow {
  icon?: string;
  label?: string;
  value?: string | null;
  node?: HTMLElement | null;
  multiline?: boolean;
  hidden?: boolean;
  action?: DetailRowAction | DetailRowAction[] | null;
}

/** Eine benannte Gruppe von Metazeilen, siehe rows.ts. */
export interface DetailGroup {
  group?: string;
  rows: DetailEntry<DetailRow>[];
  hidden?: boolean;
}

/** Ein Eintrag einer Liste, in der `bedingung && {…}` stehen darf. */
export type DetailEntry<T> = T | null | undefined | false | '' | 0;

export type DetailSection = DetailEntry<DetailRow | DetailGroup>;

/** Eine Person im Kopf der Leseansicht. */
export interface DetailPerson {
  display_name?: string | null;
  color?: string | null;
  avatar_data?: string | null;
}

/** Der Kopf ueber den Zeilen, siehe headMarkup (head.ts). */
export interface DetailHead {
  media?: HTMLElement | null;
  dot?: string | null;
  subtitle?: string | null;
  subtitleLabel?: string;
  facts?: DetailEntry<string>[];
  people?: DetailPerson[];
  peopleLabel?: string;
}

/** Eine Objektaktion der Fusszeile, siehe detailFooterEl (footer.ts). */
export interface DetailAction {
  id?: string;
  label?: string;
  icon?: string;
  variant?: string;
  align?: string;
  /** Hinter die Ellipse statt in den Fuss. */
  more?: boolean;
  /** Das Formular dieser Aktion legt sich in die Detailspalte. */
  dock?: boolean;
  hidden?: boolean;
  onClick?: (context: DetailActionContext) => unknown;
}

/** Der Weg ins Formular: im Blatt `mount`, in Popover und Spalte `standalone`. */
interface DetailEdit {
  label?: string;
  title?: string;
  ready?: PromiseLike<unknown> | null;
  mount?: (panel: HTMLElement, pane: HTMLElement) => unknown;
  standalone?: () => unknown;
}

/** Die Optionen von openDetailView; was jede bedeutet, steht dort (index.ts). */
export interface DetailViewOptions {
  title?: string;
  accentColor?: string | null;
  head?: DetailHead | null;
  anchor?: HTMLElement | null;
  pane?: HTMLElement | null;
  sections?: DetailSection[];
  rowLayout?: string;
  actions?: DetailEntry<DetailAction>[];
  edit?: DetailEdit | null;
  keepPrimary?: boolean;
  size?: string;
  onClose?: () => unknown;
  key?: string | null;
}

/** Der Zustand eines Blatts zwischen Leseansicht und Formular. */
export interface SheetState {
  mode: 'detail' | 'switching' | 'form';
  detailPane: HTMLElement | null;
  formPane: HTMLElement | null;
  detailFooter: HTMLElement | null;
  formFooter: HTMLElement | null;
  primaryEdit: boolean;
  formCancel?: HTMLElement | null;
}

/** Was updateHeaderAction am Kopfknopf umstellt; das Muster dort nennt nur `hidden` einen Typ. */
export type HeaderActionPatch = { label?: string; onClick?: () => unknown; hidden?: boolean };

export type ApplySections = (sections: DetailSection[]) => void;

export interface ActivePopover {
  el: HTMLElement;
  anchor: HTMLElement;
  merker: ReturnType<typeof rememberFocus>;
  onClose?: () => unknown;
  overlayToken: number;
  teardown: () => void;
}
