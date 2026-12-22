/**
 * Modul: Generischer Category-Manager Web Component
 * Zweck: Wiederverwendbare Verwaltung von Kategorien (und optional Subkategorien)
 *        für Budget, Tasks, Contacts. Konfiguration per configure().
 * Abhängigkeiten: /api.js, /i18n.js, /utils/html.ts
 *
 * Verhalten:
 *   - configure({ basePath, groups, groupField, supportsSubcategories, labelResolver, titleKey, hintKey,
 *                 addMaxLength, localizedLabels,
 *                 deleteConfirmKey, deleteDetailKey, subDeleteDetailKey, errorFallbackKey,
 *                 alreadyDeletedReason, numericKeys,
 *                 addedKey, renamedKey, deletedKey, deleteNamedKey })
 *   - Lädt via api.get(basePath); mutiert über post/put/patch/delete relativ zu basePath
 *   - `localizedLabels: true` haengt der Listenanfrage `?lang=<Oberflaechensprache>` an -
 *     fuer Routen, die ihre Labels auf dem Server uebersetzen (heute nur Budget, #1859)
 *   - Dispatcht nach jeder Mutation `category-manager-changed`
 *   - Zeigt Server-Guard-Fehler (in-use/last) als Toast
 *   - `errorFallbackKey`: der allgemeine Satz fuer einen Fehler ohne bekannten Grund,
 *     ohne ihn `common.errorGeneric`. Der Text des Servers kommt nie in den Toast
 *     (#1909): jedes Modul nennt die Faelle seines Verwalters als `reason`
 *   - `alreadyDeletedReason`: der `reason`, mit dem die Route des Aufrufers beim
 *     Loeschen sagt "diese Zeile gibt es nicht mehr" (jemand anderes war schneller).
 *     Wer ihn setzt, bekommt dafuer den Erfolgsweg statt eines Fehlers (#1909, heute
 *     der Einkauf); ohne ihn bleibt jedes gescheiterte Loeschen ein Fehler. Die
 *     Komponente kennt selbst keinen Grund eines Moduls
 *   - `addedKey`, `renamedKey`, `deletedKey`: die drei Erfolgs-Toasts einer Zeile,
 *     `deleteNamedKey` (mit `{{name}}`): der zugaengliche Name ihres Loeschknopfs.
 *     Das sind die Texte, die das DING beim Namen nennen ("Kategorie geloescht");
 *     wer etwas anderes verwaltet, nennt sie selbst (#1929, heute die Laeden des
 *     Einkaufs). Ohne sie bleibt der bisherige `category.*`-Text. Unterzeilen
 *     behalten ihre eigenen Texte
 *   - `numericKeys: true` schickt die Reihenfolge (`PATCH basePath/reorder` und
 *     die der Unterzeilen, `.../subcategories/reorder`) als Zahlen statt als
 *     Text der Schluessel (#2810). Nur fuer Verwalter, deren Schluessel sicher
 *     Ziffern-IDs sind (heute die Lagerorte des Vorrats und des Inventars und die
 *     Kategorien des Einkaufs); ohne die Option bleibt es Text, wie die anderen
 *     Routen es lesen
 *   - Räumt Listener in disconnectedCallback() auf
 *
 * VERTRAG FUER AUFRUFER: die Auffrischung gehoert in den Ereignis-Handler, nicht
 * in ein onClose des Modals, und niemand meldet sich beim Schliessen ab. Grund
 * steht bei `_notifyChanged()`.
 *
 * ZWEITER VERTRAG: WER DEN VERWALTER OEFFNET, DARF SCHREIBEN (#1265). Die
 * Komponente fragt das Recht nicht selbst. Jeder `basePath` gehoert dem Modul
 * der Seite, die ihn oeffnet (`/tasks/categories` in tasks.js, `/pantry/locations`
 * in pantry.js ...) - die Frage ist also dieselbe, die die Seite fuer ihre
 * anderen Knoepfe ohnehin mit ihrem `readOnly()` stellt, und der Aufrufer
 * versteckt bei Nur-lesen den AUSLOESER (Vorbild: der Menue-Eintrag
 * `manage-categories` im Werkzeugmenue von tasks.js). Fragte die Komponente
 * selbst, stuende die Frage zweimal da, und der Ausloeser bliebe trotzdem
 * stehen - er oeffnete dann einen Dialog, in dem
 * es nichts zu tun gibt. `npm run test:module-write-access` haelt die
 * Voraussetzung: ein `basePath` in ein FREMDES Modul macht die Suite rot, denn
 * dort muesste der Aufrufer `mayWritePath()` aus /utils/module-access.ts fragen.
 */
import { api } from '/api.js';
import { t, getLocale } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { makeSortable, isDragActive } from '/utils/sortable.ts';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { errorSentence, isGone, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { holdUntilStyled, warmStyle } from '/utils/component-style.ts';

// Nicht in index.html (Critique R19): vorgeladen, sobald eine Seite dieses
// Modul importiert, und der Verwalter zeigt sich erst mit seinem Blatt.
// Der Tag-Verwalter (tag-manager.ts) traegt dieselben Klassen.
const CATEGORY_MANAGER_STYLE = '/styles/category-manager.css';
warmStyle(CATEGORY_MANAGER_STYLE);

/**
 * Die Beschriftungen der Palette, in der Reihenfolge der Toene, die der Server
 * unter `categoryColors` ausliefert. Eine Farbe ohne Namen ist fuer einen
 * Screenreader ein Knopf ohne Aussage - und `aria-label` ist hier der EINZIGE
 * Traeger, weil ein Farbfeld keinen Text hat.
 */
const COLOR_LABEL_KEYS = [
  'category.colorGreen',
  'category.colorOcher',
  'category.colorViolet',
  'category.colorTeal',
  'category.colorOrange',
  'category.colorRed',
  'category.colorGrey',
];

/** Eine Gruppe der Liste, wie `configure({ groups })` sie reicht. */
interface CategoryGroup {
  key: string;
  labelKey?: string;
  addLabelKey?: string;
  subcategories?: boolean;
}

/** Eine Zeile der Server-Antwort oder einer Unterzeile, gelesen mit den Feldern dieser Komponente. */
interface CategoryItem {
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
interface CategoryManagerOptions {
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
}

/** Die Optionen, die dieser Verwalter dem Sortable-Wrapper uebergibt. */
interface SortableOptions {
  handle?: string;
  draggable?: string;
  onEnd?: (evt: SortableEndEvent) => void;
  sort?: boolean;
  rendererOwned?: boolean;
}

/** Die Sortable-Instanz, wie der Wrapper sie liefert. */
interface SortableInstance {
  el?: Element;
  destroy: () => void;
}

/** Das rohe SortableJS-Ereignis am Drag-Ende. */
interface SortableEndEvent {
  item?: HTMLElement | null;
}

/** Ein gespeicherter Add-Eingabewert, den ein Teil-Render zurueckschreibt. */
interface AddInputSnapshot {
  isSub: boolean;
  match: string;
  value: string;
}

/** Fehlerform des Servers, wie `_errMsg` sie liest. */
interface CategoryError {
  status?: number;
  data?: { reason?: string; count?: number };
}

/** Was `category-manager-changed` als `detail` traegt. */
interface CategoryChangeDetail {
  action?: string;
  key?: string;
  item?: CategoryItem;
}

/** Shared by the manager and the Notes editor; listeners belong to their root. */
export function wireCategoryScopeHelp(root: HTMLElement): () => void {
  const button = root.querySelector<HTMLElement>('.category-scope-help');
  if (!button) return () => {};
  // Der Notizen-Editor rendert den Knopf selbst; ohne dieses Blatt stuende
  // sein Tooltip als offener Fliesstext neben dem Bereichsfeld.
  holdUntilStyled(button, CATEGORY_MANAGER_STYLE);
  const controller = new AbortController();
  const { signal } = controller;
  let pinned = false;
  const setOpen = (open: boolean) => button.setAttribute('aria-expanded', String(open));
  setOpen(false);
  button.addEventListener('mouseenter', () => setOpen(true), { signal });
  button.addEventListener('focus', () => setOpen(true), { signal });
  button.addEventListener('mouseleave', () => {
    if (!pinned && document.activeElement !== button) setOpen(false);
  }, { signal });
  button.addEventListener('blur', () => { pinned = false; setOpen(false); }, { signal });
  button.addEventListener('click', () => { pinned = !pinned; setOpen(pinned); }, { signal });
  button.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  }, { signal });
  // Hover does not move focus: Escape can originate in a different form field.
  root.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape' && button.getAttribute('aria-expanded') === 'true') {
      event.stopPropagation();
      pinned = false;
      setOpen(false);
    }
  }, { signal, capture: true });
  return () => controller.abort();
}

class CategoryManagerElement extends HTMLElement {
  declare _basePath: string;
  declare _groups: CategoryGroup[];
  declare _groupField: string;
  declare _supportsSub: boolean;
  declare _labelResolver: (item: CategoryItem) => string | undefined;
  declare _titleKey: string;
  declare _hintKey: string;
  declare _addPlaceholderKey: string;
  declare _deleteConfirmKey: string;
  declare _deleteDetailKey: string;
  declare _subDeleteDetailKey: string;
  declare _addedKey: string;
  declare _renamedKey: string;
  declare _deletedKey: string;
  declare _deleteNamedKey: string;
  declare _errorFallbackKey: string | null;
  declare _alreadyDeletedReason: string | null;
  declare _numericKeys: boolean;
  declare _colors: string[];
  declare _unifiedAdd: boolean;
  declare _rowIconResolver: ((item: CategoryItem) => string | null | undefined) | null;
  declare _addScopeLabelKey: string;
  declare _addScopeHelpKey: string;
  declare _addMaxLength: number;
  declare _cats: CategoryItem[];
  declare _sortables: SortableInstance[];
  declare _localizedLabels?: boolean;
  declare _disposeScopeHelp?: () => void;
  declare _root: HTMLElement;
  declare _groupsEl: Element | null;
  declare _announceEl: Element | null;
  declare _renderDeferred?: boolean;
  declare _reorderBusy?: boolean;
  declare _dragWarned?: boolean;
  declare _menuSeq?: number;

  constructor() {
    super();
    this._basePath = '';
    this._groups = [{ key: '', labelKey: '', addLabelKey: 'common.add' }];
    // Existing category APIs use `type`; callers with another canonical field
    // (Notes uses `scope`) opt in without changing the legacy contract.
    this._groupField = 'type';
    this._supportsSub = false;
    this._labelResolver = (item: CategoryItem) => item.label ?? item.name; // Server liefert lokalisiertes `label`
    this._titleKey = 'category.manageTitle';
    this._hintKey = 'category.manageHint';
    // Der Vorrat verwaltet mit derselben Komponente Lagerorte, keine
    // Kategorien - dort las das Eingabefeld „Neue Kategorie" in einem Dialog
    // mit dem Titel „Lagerorte verwalten" (Critique). titleKey/hintKey waren
    // schon konfigurierbar, das Feld selbst nicht.
    this._addPlaceholderKey = 'category.addPlaceholder';
    // Was das Loeschen anrichtet, entscheidet der Server des jeweiligen Moduls,
    // nicht diese Komponente: Budget/Tasks/Kontakte weisen benutzte Kategorien
    // mit 409 ab, Einkauf schiebt die Artikel auf eine Ersatzkategorie und der
    // Vorrat laesst sie unzugeordnet zurueck. Ein geteilter Folgentext waere
    // fuer zwei der fuenf Aufrufer schlicht falsch - dieselbe Falle wie beim
    // Platzhalter oben, nur folgenreicher.
    // Auch die FRAGE gehoert dem Aufrufer, nicht nur die Folgenbeschreibung:
    // wer Laeden verwaltet, liest sonst "Kategorie „Rewe" loeschen?" in einem
    // Dialog, der "Laeden verwalten" heisst.
    this._deleteConfirmKey = 'category.deleteConfirm';
    this._deleteDetailKey = 'category.deleteConfirmDetail';
    this._subDeleteDetailKey = 'category.deleteSubConfirmDetail';
    // Dieselbe Falle ein drittes Mal (#1929): die Rueckfrage sprach schon vom
    // Laden, der Toast danach sagte "Kategorie geloescht" und der Loeschknopf
    // hiess fuer einen Screenreader "Kategorie Rewe loeschen". Jeder Text, der
    // das Ding beim Namen nennt, gehoert dem Aufrufer; die uebrigen
    // (`renameNamed`, `moveUpNamed`, `dragHandle` ...) nennen es in keiner
    // Sprache und bleiben geteilt.
    this._addedKey = 'category.added';
    this._renamedKey = 'category.renamed';
    this._deletedKey = 'category.deleted';
    this._deleteNamedKey = 'category.deleteNamed';
    // Siehe `_errMsg`: gesetzt heisst, der Text des Servers erreicht den Toast nie.
    this._errorFallbackKey = null;
    // Siehe `_delete`: der Grund, mit dem die Route des Aufrufers sagt "diese
    // Zeile gibt es nicht mehr". Ohne ihn bleibt jedes gescheiterte Loeschen
    // ein Fehler.
    this._alreadyDeletedReason = null;
    // Siehe `_persistOrder`: die Reihenfolge als Zahlen statt als Schluesseltext.
    this._numericKeys = false;
    // OPT-IN: nur wer eine Palette mitgibt, bekommt die Farbwahl. Fuenf der
    // sechs Aufrufer zeigen ihre Kategorien nirgends als farbige Marke - dort
    // waere ein Farbknopf eine Einstellung ohne Wirkung.
    this._colors = [];
    // Optional note-category presentation: one shared name+scope form instead
    // of one add form per group, plus a caller-provided row glyph.
    this._unifiedAdd = false;
    this._rowIconResolver = null;
    this._addScopeLabelKey = 'noteCategories.scopeLabel';
    this._addScopeHelpKey = '';
    this._addMaxLength = 60;
    this._cats = [];
    this._sortables = [];
    this._onClick = this._onClick.bind(this);
    this._onSubmit = this._onSubmit.bind(this);
    this._onKeydown = this._onKeydown.bind(this);
  }

  configure(opts: CategoryManagerOptions): void {
    this._basePath = opts.basePath;
    if (Array.isArray(opts.groups) && opts.groups.length) this._groups = opts.groups;
    if (typeof opts.groupField === 'string' && opts.groupField) this._groupField = opts.groupField;
    this._supportsSub = !!opts.supportsSubcategories;
    this._localizedLabels = !!opts.localizedLabels;
    if (typeof opts.labelResolver === 'function') this._labelResolver = opts.labelResolver;
    if (opts.titleKey) this._titleKey = opts.titleKey;
    if (opts.hintKey) this._hintKey = opts.hintKey;
    if (opts.addPlaceholderKey) this._addPlaceholderKey = opts.addPlaceholderKey;
    if (Array.isArray(opts.colors)) this._colors = opts.colors;
    this._unifiedAdd = !!opts.unifiedAdd;
    this._rowIconResolver = typeof opts.rowIconResolver === 'function' ? opts.rowIconResolver : null;
    if (opts.addScopeLabelKey) this._addScopeLabelKey = opts.addScopeLabelKey;
    if (opts.addScopeHelpKey) this._addScopeHelpKey = opts.addScopeHelpKey;
    if (Number.isInteger(opts.addMaxLength) && opts.addMaxLength! > 0) {
      this._addMaxLength = opts.addMaxLength!;
    }
    if (opts.deleteConfirmKey) this._deleteConfirmKey = opts.deleteConfirmKey;
    if (opts.deleteDetailKey) this._deleteDetailKey = opts.deleteDetailKey;
    if (opts.subDeleteDetailKey) this._subDeleteDetailKey = opts.subDeleteDetailKey;
    if (opts.errorFallbackKey) this._errorFallbackKey = opts.errorFallbackKey;
    if (opts.addedKey) this._addedKey = opts.addedKey;
    if (opts.renamedKey) this._renamedKey = opts.renamedKey;
    if (opts.deletedKey) this._deletedKey = opts.deletedKey;
    if (opts.deleteNamedKey) this._deleteNamedKey = opts.deleteNamedKey;
    if (typeof opts.alreadyDeletedReason === 'string' && opts.alreadyDeletedReason) {
      this._alreadyDeletedReason = opts.alreadyDeletedReason;
    }
    this._numericKeys = opts.numericKeys === true;
    holdUntilStyled(this, CATEGORY_MANAGER_STYLE);
    this._renderShell();
    this._load();
  }

  disconnectedCallback(): void {
    this._disposeScopeHelp?.();
    this._root?.removeEventListener('click', this._onClick);
    this._root?.removeEventListener('submit', this._onSubmit);
    this._root?.removeEventListener('keydown', this._onKeydown);
    this._destroySortables();
  }

  _renderShell(): void {
    this.replaceChildren();
    // Der Titel wird bewusst NICHT gerendert: die Komponente lebt stets in einem
    // Modal, dessen Kopfzeile denselben Titel (titleKey) bereits zeigt — ein
    // eigenes <h3> wäre eine sicht- und vorlesbare Dopplung. titleKey bleibt in
    // configure() akzeptiert (Aufrufer unverändert), steuert aber nur den Modal-Titel.
    this.insertAdjacentHTML('beforeend', `
      <div class="cat-manager">
        <p class="cat-manager__hint">${esc(t(this._hintKey))}</p>
        <div class="sr-only" role="status" aria-live="polite" id="cat-manager-announce"></div>
        <div class="cat-manager__groups" id="cat-manager-groups"></div>
      </div>`);
    this._root = this.querySelector('.cat-manager') as HTMLElement;
    this._groupsEl = this.querySelector('#cat-manager-groups');
    this._announceEl = this.querySelector('#cat-manager-announce');
    this._root.addEventListener('click', this._onClick);
    this._root.addEventListener('submit', this._onSubmit);
    this._root.addEventListener('keydown', this._onKeydown);
    // Die Mehr-Menues der Zeilen (R19): Lage, Schliessen nach der Wahl, Pfeiltasten.
    installPopoverMenus(this._root);
  }

  // Der Pfad der Listenanfrage. Uebersetzt die Route ihre Labels selbst
  // (`localizedLabels`), nennt die Komponente ihr die Sprache der Oberflaeche:
  // die ist je Browser gewaehlt, und ohne `lang` antwortet die Route in der
  // Sprache des Haushalts - richtig fuer die meisten, falsch fuer das Mitglied,
  // dessen Browser eine andere spricht (#1859). Gelesen je Abruf, nicht in
  // configure(): die Sprache kann zwischen zwei Abrufen wechseln. Nur am GET -
  // die Schreibwege bauen ihre Pfade weiter aus dem nackten basePath.
  _listPath(): string {
    if (!this._localizedLabels) return this._basePath;
    return `${this._basePath}?lang=${encodeURIComponent(getLocale())}`;
  }

  // GET ohne Render: setzt this._cats aus der Server-Antwort. Wirft weiter,
  // damit der aufrufende Mutations-Handler (mit eigenem try/catch) selbst
  // entscheidet, welchen Ausschnitt er danach neu zeichnet.
  async _fetch(): Promise<void> {
    const res = await api.get(this._listPath());
    this._cats = res.data ?? [];
  }

  // Voll-Load: Erstbefüllung (configure) und generischer Refresh — lädt und
  // baut die gesamte Komponente neu auf.
  async _load(): Promise<void> {
    try {
      await this._fetch();
      this._render();
    } catch (err) {
      // BEWUSST NICHT `_fail`: das Laden darf sich nicht selbst wieder
      // anstossen, wenn es scheitert.
      window.yuvomi?.showToast(this._errMsg(err as CategoryError), 'danger');
    }
  }

  _inGroup(groupKey: string | null): CategoryItem[] {
    if (!groupKey) return this._cats;
    return this._cats.filter((c) => this._groupOf(c) === groupKey);
  }

  _groupOf(item: CategoryItem | null | undefined): string {
    return item?.[this._groupField] as string ?? item?.type ?? item?.group ?? '';
  }

  /* Stabiler Zeilen-Schlüssel: Budget/Tasks/Kontakte liefern `key`,
   * Einkauf numerische `id` (Audit F-15 — eine Komponente für alle vier). */
  _keyOf(item: CategoryItem): string {
    return String(item.key ?? item.id);
  }

  // Markup einer Gruppen-Sektion (cat-list + Add-Form; Sublists stecken in den
  // Zeilen via _rowHtml→_subListHtml). Geteilt von Voll- und Teil-Render.
  _groupSectionHtml(g: CategoryGroup): string {
    const items = this._inGroup(g.key);
    return `
      <section class="cat-group" data-group="${esc(g.key)}">
        ${g.labelKey ? `<h4 class="cat-group__title">${esc(t(g.labelKey))}</h4>` : ''}
        <ul class="cat-list">
          ${items.map((c, i) => this._rowHtml(c, g, i + 1, items.length)).join('')}
        </ul>
        ${this._unifiedAdd ? '' : `<form class="cat-add-form" data-group="${esc(g.key)}" novalidate autocomplete="off">
          <input class="form-input" type="text" maxlength="${this._addMaxLength}"
                 placeholder="${esc(t(this._addPlaceholderKey))}"
                 aria-label="${esc(t(this._addPlaceholderKey))}" />
          <button type="submit" class="btn btn--primary">${esc(t(g.addLabelKey || 'common.add'))}</button>
        </form>`}
      </section>`;
  }

  _unifiedAddFormHtml(): string {
    if (!this._unifiedAdd) return '';
    const hasScopeChoice = this._groups.length > 1;
    const help = hasScopeChoice && this._addScopeHelpKey
      ? `<button type="button" class="category-scope-help" aria-expanded="false" aria-label="${esc(t(this._addScopeHelpKey))}">
          <i data-lucide="info" aria-hidden="true"></i>
          <span class="category-scope-help__tooltip u-meta" id="cat-manager-scope-help" role="tooltip">${esc(t(this._addScopeHelpKey))}</span>
        </button>`
      : '';
    return `<form class="cat-add-form cat-add-form--unified" data-group="${esc(this._groups[0]?.key ?? '')}"
                  novalidate autocomplete="off">
      <input class="form-input" type="text" maxlength="${this._addMaxLength}"
             placeholder="${esc(t(this._addPlaceholderKey))}"
             aria-label="${esc(t(this._addPlaceholderKey))}" />
      ${hasScopeChoice ? `<div class="cat-add-form__scope">
        <select class="form-input" name="category-scope" aria-label="${esc(t(this._addScopeLabelKey))}"
                ${help ? 'aria-describedby="cat-manager-scope-help"' : ''}>
          ${this._groups.map((group) => `<option value="${esc(group.key)}">${esc(t(group.labelKey))}</option>`).join('')}
        </select>${help}
      </div>` : ''}
      <button type="submit" class="btn btn--primary">${esc(t(this._groups[0]?.addLabelKey || 'common.add'))}</button>
    </form>`;
  }

  // Läuft irgendwo ein Drag (z. B. eine zweite Zeile, die gezogen wird, während
  // der vorige Drag noch auf _persistOrder wartet)? Dann den Render bis zum
  // nächsten Frame verschieben, statt die aktive Sortable-Instanz mitten im Zug
  // zu zerstören und den laufenden Drag kommentarlos abzubrechen. Teil-Renderer
  // fallen in diesem seltenen Fall bewusst auf den (deferten) Voll-Render zurück.
  _deferForDrag(): boolean {
    if (!isDragActive()) return false;
    if (!this._renderDeferred) {
      this._renderDeferred = true;
      requestAnimationFrame(() => { this._renderDeferred = false; this._render(); });
    }
    return true;
  }

  // Voll-Render: baut alle Gruppen neu auf. Erstbefüllung + Fallback, wenn ein
  // Teil-Render sein Ziel nicht findet.
  _render(): void {
    if (!this._groupsEl) return;
    if (this._deferForDrag()) return;
    this._destroySortables();
    this._groupsEl.replaceChildren();
    this._groups.forEach((g) => {
      const tmp = document.createElement('div');
      tmp.insertAdjacentHTML('beforeend', this._groupSectionHtml(g));
      this._groupsEl!.appendChild(tmp.firstElementChild as Element);
    });
    this._groupsEl.insertAdjacentHTML('beforeend', this._unifiedAddFormHtml());
    this._wireScopeHelp();
    if (window.lucide) window.lucide.createIcons({ el: this._groupsEl });
    this._wireSortableIn(this._groupsEl);
  }

  _wireScopeHelp(): void {
    this._disposeScopeHelp?.();
    this._disposeScopeHelp = wireCategoryScopeHelp(this.closest?.('.modal-panel') as HTMLElement || this._groupsEl as HTMLElement);
  }

  // Teil-Render einer einzelnen Gruppe: baut nur deren Sektion (cat-list +
  // Add-Form + eigene Sublists) neu und verdrahtet ausschließlich deren
  // Sortable-Instanzen neu — andere Gruppen (samt Instanzen) bleiben unberührt.
  // Fällt bei laufendem Drag oder fehlender Sektion auf den Voll-Render zurück.
  _renderGroup(groupKey: string): void {
    if (!this._groupsEl) return;
    if (this._deferForDrag()) return;
    const g = this._groups.find((gr) => gr.key === groupKey);
    const oldSection = this._groupsEl.querySelector(`.cat-group[data-group="${CSS.escape(groupKey ?? '')}"]`);
    if (!g || !oldSection) { this._render(); return; }
    this._destroySortablesIn(oldSection);
    const tmp = document.createElement('div');
    tmp.insertAdjacentHTML('beforeend', this._groupSectionHtml(g));
    const newSection = tmp.firstElementChild as Element;
    oldSection.replaceWith(newSection);
    if (window.lucide) window.lucide.createIcons({ el: newSection });
    this._wireSortableIn(newSection);
  }

  // Teil-Render einer einzelnen Sublist: ersetzt nur die cat-sublist eines
  // Parents und verdrahtet deren Sub-Sortable neu; die cat-list-Instanz des
  // Parents bleibt bestehen (die Sublist ist Enkel der Liste, kein direktes
  // Listen-Kind). Fällt bei Drag oder fehlendem Ziel auf den Voll-Render zurück.
  _renderSublist(parentKey: string): void {
    if (!this._groupsEl || !this._supportsSub) return;
    if (this._deferForDrag()) return;
    const cat = this._cats.find((c) => this._keyOf(c) === parentKey);
    const groupKey = cat ? this._groupOf(cat) : '';
    const g = this._groups.find((gr) => gr.key === groupKey);
    const row = this._groupsEl.querySelector(`.cat-row[data-key="${CSS.escape(parentKey ?? '')}"]`);
    if (!cat || !g || !row) { this._render(); return; }
    const oldSub = row.querySelector(`:scope > .cat-sublist[data-parent="${CSS.escape(parentKey ?? '')}"]`);
    const tmp = document.createElement('div');
    tmp.insertAdjacentHTML('beforeend', this._subListHtml(cat, g));
    const newSub = tmp.firstElementChild; // null, wenn die Gruppe keine Sublists führt
    if (oldSub) this._destroySortablesIn(oldSub);
    if (oldSub && newSub) oldSub.replaceWith(newSub);
    else if (oldSub) oldSub.remove();
    else if (newSub) row.appendChild(newSub);
    else return;
    if (newSub) {
      if (window.lucide) window.lucide.createIcons({ el: newSub });
      this._wireSortableIn(row);
    }
  }

  /* Drag ist nie der einzige Weg: die Pfeiltasten am Griff (`_onKeydown`) und
   * Auf/Ab im Mehr-Menue bleiben der tastatur- und schalterbedienbare
   * Reorder-Pfad und rufen denselben _persistOrder/_persistSubOrder-Handler
   * wie das Drag-Ende auf.
   *
   * Scope-fähig: `root` ist beim Voll-Render der Groups-Container, beim
   * Teil-Render nur die neu gebaute Gruppen-Sektion bzw. Parent-Zeile — so
   * werden ausschließlich die Listen des neu gezeichneten Ausschnitts verdrahtet. */
  _wireSortableIn(root: Element): void {
    root.querySelectorAll<HTMLElement>('.cat-list').forEach((listEl) => {
      const groupKey = listEl.closest<HTMLElement>('.cat-group')?.dataset.group ?? '';
      makeSortable(listEl, {
        handle: '.cat-row__handle',
        onEnd: (evt: SortableEndEvent) => {
          const movedKey = evt.item?.dataset.key;
          const orderedKeys = Array.from(listEl.children as HTMLCollectionOf<HTMLElement>).map((el) => el.dataset.key);
          // Nur der Drag-Pfad hat das DOM schon optimistisch umgestellt (SortableJS
          // verschiebt vor dem PATCH); ein Fehler braucht daher hier einen
          // Rollback-Render. Der Button-Pfad (_move) mutiert das DOM nie vorab.
          // Speichert gerade ein anderer Zug, wird dieser sofort zurueckgenommen.
          if (this._reorderBusy) { this._renderGroup(groupKey); return; }
          this._persistOrder(groupKey, orderedKeys, movedKey, { rollbackRender: true });
        },
      } as SortableOptions).then((instance) => this._trackSortable(instance as SortableInstance | null, listEl)).catch((err) => this._warnDragUnavailable(err));
    });
    if (!this._supportsSub) return;
    root.querySelectorAll<HTMLElement>('.cat-sublist').forEach((subListEl) => {
      const parentKey = subListEl.dataset.parent as string;
      makeSortable(subListEl, {
        handle: '.cat-subrow__handle',
        draggable: '.cat-subrow',
        onEnd: (evt: SortableEndEvent) => {
          const movedSubKey = evt.item?.dataset.subkey;
          const orderedSubKeys = Array.from(subListEl.children as HTMLCollectionOf<HTMLElement>)
            .filter((el) => el.matches('.cat-subrow'))
            .map((el) => el.dataset.subkey);
          if (this._reorderBusy) { this._renderSublist(parentKey); return; }
          this._persistSubOrder(parentKey, orderedSubKeys, movedSubKey, { rollbackRender: true });
        },
      } as SortableOptions).then((instance) => this._trackSortable(instance as SortableInstance | null, subListEl)).catch((err) => this._warnDragUnavailable(err));
    });
  }

  // Instanzen einer inzwischen überholten _render()-Runde (Element schon aus
  // dem DOM entfernt, bevor der lazy SortableJS-Import fertig war) sofort
  // wieder freigeben statt sie in _sortables mitzuführen.
  _trackSortable(instance: SortableInstance | null, el: Element): void {
    if (!instance) return;
    if (el.isConnected) this._sortables.push(instance);
    else instance.destroy();
  }

  _destroySortables(): void {
    this._sortables.forEach((s) => s?.destroy?.());
    this._sortables = [];
  }

  // Nur die Sortable-Instanzen freigeben, deren Liste (s.el) innerhalb von
  // `container` liegt — für Teil-Render, der andere Listen unangetastet lässt.
  // Vor dem DOM-Austausch aufrufen, solange s.el noch Nachfahre von container ist.
  _destroySortablesIn(container: Element): void {
    this._sortables = this._sortables.filter((s) => {
      if (s?.el && container.contains(s.el)) { s.destroy?.(); return false; }
      return true;
    });
  }

  // Nach einem erfolgreichen Button-Reorder den Fokus auf der bewegten Zeile
  // halten: der Teil-Render hat den geklickten Auf/Ab-Button neu gebaut, sonst
  // fiele der Fokus auf <body>. Bevorzugt die gedrückte Richtung; ist dieser
  // Button am Listenrand nun deaktiviert, auf die Gegenrichtung ausweichen,
  // sonst auf den Umbenennen-Button (letzter Rückfall, nie <body>). Nur der
  // Button-Pfad ruft das auf — der Drag-Pfad übergibt bewusst keine Fokus-Absicht.
  _restoreReorderFocus(rowSelector: string, dir: string | null, prefix = '', { fromHandle = false }: { fromHandle?: boolean } = {}): void {
    const row = this._groupsEl?.querySelector<HTMLElement>(rowSelector);
    if (!row) return;
    const pick = (action: string) => {
      const el = row.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
      return el && !el.disabled ? el : null;
    };
    // Seit R19 stehen Auf/Ab im Mehr-Menue der Zeile, das nach der Wahl zu
    // ist: der Fokus geht an dessen Knopf (die bewegte Zeile), nie auf <body>.
    const own = (el: Element | null | undefined) => el?.closest('.cat-row, .cat-subrow') === row;
    // Kam der Schritt vom Griff (Pfeiltaste), bleibt der Fokus auf dem Griff:
    // so laesst sich eine Zeile mit wiederholtem Druck weiterschieben. Die
    // Herkunft reist MIT DEM VORGANG (Codex an #2177): ein geteilter Merker
    // wurde von der ersten Antwort verbraucht, wenn eine zweite Pfeiltaste
    // waehrend der laufenden Anfrage kam, und die zweite fiel auf Mehr.
    const handle = fromHandle
      ? [...row.querySelectorAll<HTMLElement>('[data-reorder-handle]')].find(own)
      : null;
    const more = [...row.querySelectorAll<HTMLElement>('.row-action--more')].find(own);
    const opposite = dir === 'down' ? 'up' : 'down';
    const target = handle
      || more
      || pick(`${prefix}${dir}`)
      || pick(`${prefix}${opposite}`)
      || row.querySelector<HTMLElement>(`[data-action="${prefix}rename"]`);
    target?.focus();
  }

  // Einmalig warnen, wenn der lazy SortableJS-Import scheitert (statt bei jedem
  // Render still zu schlucken): Drag bleibt unverfügbar, die Auf/Ab-Buttons
  // funktionieren unbeeinflusst weiter. Diagnose-Log, kein Nutzer-Toast.
  _warnDragUnavailable(err: unknown): void {
    if (this._dragWarned) return;
    this._dragWarned = true;
    console.warn('[yuvomi-category-manager] Drag-and-Drop nicht verfügbar (SortableJS-Import fehlgeschlagen); Auf/Ab-Buttons bleiben nutzbar.', err);
  }

  _announce(message: string): void {
    if (this._announceEl) this._announceEl.textContent = message;
  }

  // Ungespeicherten Text in offenen „Kategorie hinzufügen"-Feldern über einen
  // (Rollback-)Rebuild retten: der Teil-Render verwirft die Formulare des neu
  // gebauten Ausschnitts, also die Werte vorher pro Gruppe/Elternschlüssel
  // einsammeln und danach zurückschreiben (nicht neu gebaute Felder bleiben
  // unberührt, das Zurückschreiben ist für sie ein No-op).
  _snapshotAddInputs(): AddInputSnapshot[] {
    const snapshot: AddInputSnapshot[] = [];
    this._groupsEl?.querySelectorAll<HTMLElement>('.cat-add-form, .cat-subadd-form').forEach((form) => {
      const input = form.querySelector<HTMLInputElement>('input');
      if (input?.value) {
        snapshot.push({
          isSub: form.classList.contains('cat-subadd-form'),
          match: form.dataset.parent ?? form.dataset.group ?? '',
          value: input.value,
        });
      }
    });
    return snapshot;
  }

  _restoreAddInputs(snapshot: AddInputSnapshot[]): void {
    if (!snapshot?.length) return;
    snapshot.forEach(({ isSub, match, value }) => {
      const sel = isSub
        ? `.cat-subadd-form[data-parent="${CSS.escape(match)}"]`
        : `.cat-add-form[data-group="${CSS.escape(match)}"]`;
      const input = this._groupsEl?.querySelector(sel)?.querySelector<HTMLInputElement>('input');
      if (input) input.value = value;
    });
  }

  _rowHtml(cat: CategoryItem, group: CategoryGroup, position: number, total: number): string {
    const isFirst = position === 1;
    const isLast = position === total;
    return `
      <li class="cat-row" data-key="${esc(this._keyOf(cat))}">
        ${this._markHtml(cat)}
        <button type="button" class="cat-row__name" data-action="rename"
              title="${esc(t('category.renameHint'))}">${esc(this._labelResolver(cat))}</button>
        <div class="cat-row__actions row-actions">
          ${this._rowActionsHtml(this._labelResolver(cat), { isFirst, isLast })}
          ${this._handleHtml(this._labelResolver(cat), 'cat-row__handle', position, total)}
        </div>
        ${this._colorStripHtml(cat)}
        ${this._subListHtml(cat, group)}
      </li>`;
  }

  /**
   * Die vier Zeilenaktionen einer Kategorie oder Unterkategorie.
   *
   * ZEILENAKTION DER SHELL (Komponenten-Kanon 2026-09-26): `.row-action`, das
   * Loeschen `.row-action--danger`, und jeder Knopf nennt sein OBJEKT. Vorher
   * standen hier `btn--icon btn--ghost` und fuer das Loeschen ein roter Ring
   * (`btn--danger-outline`) - fuenfmal untereinander, und alle fuenf hiessen fuer
   * einen Screenreader nur „Loeschen" (Critique A7, Sam), waehrend die Familie
   * nebenan „Alex Johnson loeschen" sagte.
   */
  _rowActionsHtml(name: string | undefined, { isFirst, isLast, sub = false }: { isFirst: boolean; isLast: boolean; sub?: boolean }): string {
    const prefix = sub ? 'sub-' : '';
    // EIN MEHR-KNOPF STATT VIER ICONS (R19, Critique 2026-10-16; Regel R18 in
    // ignore.md und DESIGN.md: hoechstens zwei sichtbare Zeilenaktionen plus
    // Mehr). Vier 48px-Ziele liessen dem Namen bei 390px 5 Zeichen
    // ("Vorrat...", "Kuehls..."). Der Name selbst bleibt das Umbenennen-Ziel,
    // der Griff das Ziehen; im Menue stehen Umbenennen, die zwei Schritte fuer
    // Tastatur und Schalter und das Loeschen - mit denselben `data-action`, auf
    // die `_onClick` hoert.
    this._menuSeq = (this._menuSeq ?? 0) + 1;
    return rowMenuHtml({
      id: `cat-row-menu-${this._menuSeq}`,
      label: t('common.moreActionsNamed', { name }),
      items: [
        { action: `${prefix}rename`, icon: 'pencil', label: t('category.renameNamed', { name }) },
        { action: `${prefix}up`, icon: 'chevron-up', label: t('category.moveUpNamed', { name }), disabled: isFirst },
        { action: `${prefix}down`, icon: 'chevron-down', label: t('category.moveDownNamed', { name }), disabled: isLast },
        {
          action: `${prefix}delete`,
          icon: 'trash-2',
          danger: true,
          label: t(sub ? 'category.deleteSubNamed' : this._deleteNamedKey, { name }),
        },
      ],
    });
  }

  /**
   * DER GRIFF STEHT GANZ RECHTS (DESIGN.md D10 Zeilen-Endzone, #2152):
   * [Mehr-Knopf][Griff], wie im Einkauf und in den Aufgaben. Bis dahin stand er
   * als `role="img"` VOR der Marke - ein Ziehziel ohne Tastaturweg, das die
   * Zeile von links her anders anfing als jede andere Liste der App.
   *
   * Ein BUTTON wie `.list-row__drag` (list-row.css): die Pfeiltasten am
   * fokussierten Griff sind der Tastaturpfad (`_onKeydown`), derselbe
   * Persistenz-Handler wie das Drag-Ende. Auf und Ab bleiben zusaetzlich im
   * Mehr-Menue - fuer Schalter und Screenreader auf dem Telefon, die keine
   * Pfeiltaste haben. Das Label nennt Objekt und Position.
   */
  _handleHtml(name: string | undefined, cls: string, position: number, total: number): string {
    const label = `${t('shopping.reorderHandle', { name })}, ${t('shopping.reorderPosition', { index: position, total })}`;
    return `<button type="button" class="row-action list-row__drag ${cls}" data-reorder-handle
              aria-label="${esc(label)}" title="${esc(t('shopping.reorderHandleHint'))}">
              <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
            </button>`;
  }

  /**
   * Das Zeichen der Zeile - als Vollton-Marke, wo eine Palette konfiguriert ist.
   *
   * Die Marke IST die Vorschau: sie zeigt Ton und Glyph genau so, wie die
   * Kategorie danach in der Liste steht (Vollton-Regel, DESIGN.md). Ohne
   * kuratierten Ton bleibt sie neutral - auch das ist die Vorschau, nicht ein
   * Fehlen.
   */
  _markHtml(cat: CategoryItem): string {
    const icon = this._rowIconResolver?.(cat) || cat.icon;
    // Ohne Palette bleibt es beim nackten Zeichen - fuenf der sechs Aufrufer
    // zeigen ihre Kategorien nirgends als farbige Marke.
    if (!this._colors.length) {
      return icon
        ? `<i data-lucide="${esc(icon)}" class="cat-row__icon icon-md" aria-hidden="true"></i>`
        : '';
    }
    const glyph = icon
      ? `<i data-lucide="${esc(icon)}" class="icon-md" aria-hidden="true"></i>`
      : '';
    const vivid = cat.color ? ' vivid-mark' : '';
    const style = cat.color ? ` style="--seal-accent:${esc(cat.color)}"` : '';
    return `
      <button type="button" class="cat-row__mark${vivid}" data-action="color"
              aria-expanded="false" aria-label="${esc(t('category.colorPick'))}"
              title="${esc(t('category.colorPick'))}"${style}>${glyph}</button>`;
  }

  /**
   * Die Palette einer Zeile, eingeklappt bis jemand die Marke drueckt.
   *
   * Immer sichtbar waeren es acht Punkte MAL sieben Zeilen in einem kleinen
   * Dialog; als Aufklapper zeigt die Zeile ihren Ton und die Wahl erscheint
   * dort, wo sie gebraucht wird. `radiogroup`, weil genau einer gilt.
   */
  _colorStripHtml(cat: CategoryItem): string {
    if (!this._colors.length) return '';
    // EIN FARBWAEHLER (Critique R24, E6; Uebergabe S3): die Kategorietoene
    // sind kuratierte Token-Werte und gehen OHNE "Eigene" durch denselben
    // Baustein wie jede Farbreihe der App (utils/color-picker.js) - vorher
    // eine eigene Swatch-Klasse mit wireTablist. "Keine Farbe" ist der leere
    // Wert und steht vorn als ruhige Mulde.
    const options = [
      { value: '', paint: 'var(--color-fill-well)', label: t('category.colorNone'), title: t('category.colorNone') },
      ...this._colors.map((c, i) => ({ value: c, label: t(COLOR_LABEL_KEYS[i] ?? 'category.colorPick'), title: t(COLOR_LABEL_KEYS[i] ?? 'category.colorPick') })),
    ];
    return `
      <div class="cat-row__colors" hidden>
        ${colorPickerHtml({ value: cat.color ?? '', label: t('category.colorPick'), options, custom: false, inputClass: 'cat-row__color-value' })}
      </div>`;
  }

  _subListHtml(cat: CategoryItem, group: CategoryGroup | undefined): string {
    if (!this._supportsSub || !group?.subcategories) return '';
    const subs = cat.subcategories || [];
    return `
      <ul class="cat-sublist" data-parent="${esc(this._keyOf(cat))}">
        ${subs.map((s, j, arr) => `
          <li class="cat-subrow" data-subkey="${esc(this._keyOf(s))}" data-parent="${esc(this._keyOf(cat))}">
            <button type="button" class="cat-subrow__name" data-action="sub-rename">${esc(this._labelResolver(s))}</button>
            <div class="cat-row__actions row-actions">
              ${this._rowActionsHtml(this._labelResolver(s), { isFirst: j === 0, isLast: j === arr.length - 1, sub: true })}
              ${this._handleHtml(this._labelResolver(s), 'cat-subrow__handle', j + 1, arr.length)}
            </div>
          </li>`).join('')}
        <li><form class="cat-subadd-form" data-parent="${esc(this._keyOf(cat))}" novalidate autocomplete="off">
          <input class="form-input" type="text" maxlength="60" placeholder="${esc(t('category.addSubPlaceholder'))}" aria-label="${esc(t('category.addSubPlaceholder'))}" />
          <button type="submit" class="btn btn--secondary">${esc(t('common.add'))}</button>
        </form></li>
      </ul>`;
  }

  /**
   * BEIM LOESCHEN KOMMT DIESES EREIGNIS, WENN DAS ELEMENT SCHON AUS DEM DOKUMENT
   * IST (gemessen 08.09.2026 im laufenden Browser: `document.contains(el)` ist
   * dann false).
   *
   * `_delete()` fragt ueber `confirmOverModal`, und das schliesst nach einem Ja
   * das Modal darunter gleich mit ab (`closeModal({ force: true })`), BEVOR es
   * zurueckkehrt - `api.delete` laeuft also erst danach. Fuer die Aufrufer folgen
   * daraus zwei Dinge, und beide gelten fuer JEDEN von ihnen:
   *
   *   - Kein `removeEventListener` in onClose. Wer beim Schliessen abmeldet,
   *     verpasst genau die Loeschung - und behaelt einen lokalen Stand, der eine
   *     Kategorie anbietet, die der Server nicht mehr kennt. Ein Leck entsteht
   *     dadurch nicht: das Element entsteht je Oeffnen neu und wird mit dem
   *     Overlay verworfen, der Listener geht mit ihm.
   *   - Kein `changed`-Merker, der in onClose ausgewertet wird. Er stuende beim
   *     Loeschen auf false. Die Auffrischung gehoert in den Handler selbst.
   */
  _notifyChanged(detail: CategoryChangeDetail = {}): void {
    this.dispatchEvent(new CustomEvent('category-manager-changed', { bubbles: true, detail }));
  }

  // Server-Guard-Fehler in die UI-Sprache übersetzen: die Route liefert einen
  // stabilen `reason`-Code (+ optional `count`) in err.data.
  //
  // Unbekannte Fehler (#1909): `errorSentence` sagt den Satz eines anderen
  // bekannten Grundes (der Laden heisst schon so, die Kategorie wurde
  // inzwischen geloescht) oder den allgemeinen der Stelle, nie den des Servers.
  _errMsg(err: CategoryError | null | undefined): string {
    const reason = err?.data?.reason;
    const count = err?.data?.count;
    switch (reason) {
      case 'category_in_use':    return t('category.errorInUse', { count });
      case 'category_last':      return t('category.errorLast');
      case 'category_exists':    return t('category.errorExists');
      case 'subcategory_in_use': return t('category.errorSubInUse', { count });
      case 'subcategory_last':   return t('category.errorSubLast');
      case 'subcategory_exists': return t('category.errorSubExists');
      default:
        return errorSentence(err, this._errorFallbackKey ?? 'common.errorGeneric');
    }
  }

  /**
   * Der eine Weg, auf dem eine gescheiterte Aenderung gemeldet wird.
   *
   * Sagt der Server, dass es die Zeile nicht mehr gibt (`isGone`, #1909) -
   * jemand anderes hat sie geloescht, waehrend dieser Dialog offen war -,
   * holt die Komponente ihre Liste selbst neu und meldet dem Aufrufer eine
   * Aenderung, damit auch die Seite darunter nachzieht. Der Satz raet nicht
   * mehr zum Neuladen.
   */
  _fail(err: CategoryError | null | undefined): void {
    window.yuvomi?.showToast(this._errMsg(err), 'danger');
    if (!isGone(err)) return;
    // Beim Loeschen ist das Element schon aus dem Dokument (siehe
    // `_notifyChanged`): dann gibt es hier nichts mehr zu zeichnen.
    if (this.isConnected) this._load();
    this._notifyChanged();
  }

  async _onSubmit(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    const subForm = (e.target as Element).closest<HTMLFormElement>('.cat-subadd-form');
    if (subForm) {
      const input = subForm.querySelector('input') as HTMLInputElement;
      const name = input.value.trim();
      if (!name) return;
      await this._subAdd(subForm.dataset.parent as string, name);
      return;
    }
    const form = (e.target as Element).closest<HTMLFormElement>('.cat-add-form');
    if (!form) return;
    const input = form.querySelector('input') as HTMLInputElement;
    const name = input.value.trim();
    if (!name) return;
    const group = form.querySelector<HTMLSelectElement>('[name="category-scope"]')?.value || form.dataset.group;
    try {
      const body: Record<string, string> = { name };
      if (group) body[this._groupField] = group;
      const res = await api.post(this._basePath, body);
      this._cats.push(res.data);
      this._renderGroup(group ?? '');
      if (this._unifiedAdd) input.value = '';
      window.yuvomi?.showToast(t(this._addedKey), 'success');
      this._notifyChanged();
    } catch (err) {
      this._fail(err as CategoryError);
    }
  }

  async _onClick(e: MouseEvent): Promise<void> {
    const target = (e.target as Element).closest<HTMLElement>('[data-action]');
    if (!target) return;
    const action = target.dataset.action as string;
    if (action.startsWith('sub-')) {
      const subRow = target.closest<HTMLElement>('[data-subkey]');
      if (!subRow) return;
      const parent = subRow.dataset.parent as string;
      const subKey = subRow.dataset.subkey as string;
      if (action === 'sub-rename') await this._subRename(parent, subKey);
      else if (action === 'sub-up') await this._subMove(parent, subKey, -1);
      else if (action === 'sub-down') await this._subMove(parent, subKey, 1);
      else if (action === 'sub-delete') await this._subDelete(parent, subKey);
      return;
    }
    const row = target.closest<HTMLElement>('[data-key]');
    if (!row) return;
    const key = row.dataset.key as string;
    if (action === 'color') { this._toggleColors(row); return; }
    if (action === 'rename') await this._rename(key);
    else if (action === 'up') await this._move(key, -1);
    else if (action === 'down') await this._move(key, 1);
    else if (action === 'delete') await this._delete(key);
  }

  /**
   * Der Tastaturpfad am Griff (#2152): Pfeil hoch/runter verschiebt die Zeile
   * um einen Platz, ueber dieselben `_move`/`_subMove` wie das Menue und damit
   * ueber denselben Persistenz-Pfad wie das Drag-Ende.
   */
  async _onKeydown(e: KeyboardEvent): Promise<void> {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const handle = (e.target as Element).closest?.('[data-reorder-handle]');
    if (!handle) return;
    e.preventDefault();
    const delta = e.key === 'ArrowUp' ? -1 : 1;
    const subRow = handle.closest<HTMLElement>('.cat-subrow');
    if (subRow) {
      await this._subMove(subRow.dataset.parent as string, subRow.dataset.subkey as string, delta, { fromHandle: true });
    } else {
      const row = handle.closest<HTMLElement>('.cat-row');
      if (row) await this._move(row.dataset.key as string, delta, { fromHandle: true });
    }
  }

  _toggleColors(row: HTMLElement): void {
    const strip = row.querySelector<HTMLElement>('.cat-row__colors');
    const btn = row.querySelector<HTMLElement>('.cat-row__mark');
    if (!strip || !btn) return;
    const open = strip.hidden;
    // Erst beim Aufklappen verdrahten: der Streifen wird bei jedem
    // Gruppen-Render neu gebaut, und eine Verdrahtung im Voraus waere N
    // Listener fuer eine Palette, die meistens niemand oeffnet.
    if (open && !strip.dataset.wired) {
      strip.dataset.wired = '1';
      wireColorPicker(strip);
      strip.querySelector('.cat-row__color-value')
        ?.addEventListener('change', (e) => this._setColor(row.dataset.key as string, (e.target as HTMLInputElement).value));
    }
    // Nur eine Palette gleichzeitig: zwei offene Streifen in einer kurzen
    // Liste lesen sich als Mehrfachauswahl.
    for (const other of this.querySelectorAll<HTMLElement>('.cat-row__colors')) other.hidden = true;
    for (const other of this.querySelectorAll<HTMLElement>('.cat-row__mark')) other.setAttribute('aria-expanded', 'false');
    strip.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) strip.querySelector<HTMLElement>('.color-swatch[aria-checked="true"], .color-swatch')?.focus();
  }

  async _setColor(key: string, color: string): Promise<void> {
    const cat = this._cats.find((c) => this._keyOf(c) === key);
    if (!cat || (cat.color ?? '') === color) return;
    try {
      // NUR die Farbe schicken: der Name der sieben Seed-Kategorien lebt als
      // `label_key` und wuerde beim Mitschicken auf die Sprache dieses
      // Klienten festgenagelt (siehe die Route).
      const res = await api.put(`${this._basePath}/${encodeURIComponent(key)}`, { color: color || null });
      const idx = this._cats.findIndex((c) => this._keyOf(c) === key);
      if (idx >= 0) this._cats[idx] = res.data;
      // KEIN Re-Render der Gruppe, und das ist keine Optimierung: eine
      // radiogroup wechselt bei JEDER Pfeiltaste ihren Wert. Ein Neubau der
      // Zeilen nimmt dabei den Fokus mit und schliesst den Streifen - nach
      // genau einem Schritt waere die Tastaturbedienung zu Ende. Geaendert hat
      // sich ohnehin nur die Marke.
      this._paintMark(key, res.data.color);
      this._notifyChanged();
    } catch (err) {
      this._fail(err as CategoryError);
    }
  }

  /** Die Marke einer Zeile auf einen neuen Ton setzen, ohne die Zeile neu zu bauen. */
  _paintMark(key: string, color: string | null | undefined): void {
    const mark = this.querySelector<HTMLElement>(`[data-key="${CSS.escape(String(key))}"] .cat-row__mark`);
    if (!mark) return;
    mark.classList.toggle('vivid-mark', !!color);
    if (color) mark.style.setProperty('--seal-accent', color);
    else mark.style.removeProperty('--seal-accent');
  }

  async _rename(key: string): Promise<void> {
    const cat = this._cats.find((c) => this._keyOf(c) === key);
    if (!cat) return;
    const { promptModal, captureModalContext, isModalContextCurrent } = await import('/components/modal.js');
    const current = this._labelResolver(cat);
    let promptValue = current;
    while (true) {
      const newName = await promptModal(t('category.renamePrompt'), promptValue);
      if (!newName || newName === current) return;
      const modalContext = captureModalContext();
      try {
        const res = await api.put(`${this._basePath}/${encodeURIComponent(key)}`, { name: newName });
        const idx = this._cats.findIndex((c) => this._keyOf(c) === key);
        if (idx >= 0) this._cats[idx] = res.data;
        this._renderGroup(this._groupOf(cat));
        window.yuvomi?.showToast(t(this._renamedKey), 'success');
        this._notifyChanged();
        return;
      } catch (err) {
        this._fail(err as CategoryError);
        if ((err as CategoryError)?.status !== 409) return;
        // Der 409 darf nur den Prompt wiederholen, aus dem diese Anfrage kam.
        // Ein inzwischen geoeffnetes (selbst schon wieder geschlossenes)
        // Modal oder eine neue Seiteninstanz besitzt den Shared-Slot; dort
        // wuerde promptModal() den fremden Dialog sonst mit force wegraeumen.
        if (!isModalContextCurrent(modalContext)) return;
        promptValue = newName;
      }
    }
  }

  async _move(key: string, delta: number, { fromHandle = false }: { fromHandle?: boolean } = {}): Promise<void> {
    // EIN ZUG ZUR ZEIT (Codex an #2177): ein zweiter Schritt, waehrend der
    // erste noch speichert, rechnete auf einem Stand, den der Server noch
    // nicht bestaetigt hat - scheitert der erste, stuende eine Folge da, die
    // es nirgends gibt. Der Schritt entfaellt; der naechste Druck nach der
    // Antwort zaehlt wieder.
    if (this._reorderBusy) return;
    const cat = this._cats.find((c) => this._keyOf(c) === key);
    if (!cat) return;
    const groupKey = this._groupOf(cat);
    // Auf einer Kopie arbeiten: _inGroup('') liefert bei gruppenlosen Modulen
    // (z. B. Kontakte) die LIVE-this._cats-Referenz zurück. Ein In-place-Swap
    // würde den State schon vor der Persistenz optimistisch umstellen — bei einem
    // fehlgeschlagenen Reorder (Button-Pfad rendert dann bewusst nicht) bliebe
    // this._cats in der ungespeicherten Reihenfolge zurück und der nächste
    // _render() zeigte sie an. Nur die berechnete Schlüsselliste zählt hier.
    const group = this._inGroup(groupKey).slice();
    const idx = group.findIndex((c) => this._keyOf(c) === key);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= group.length) return;
    [group[idx], group[nextIdx]] = [group[nextIdx], group[idx]];
    // Fokus-Absicht mitgeben: nur der Button-Pfad (nicht Drag) soll den Fokus
    // nach dem Teil-Render auf der bewegten Zeile halten.
    await this._persistOrder(groupKey, group.map((c) => this._keyOf(c)), key, {
      focusKey: key,
      focusDir: delta > 0 ? 'down' : 'up',
      fromHandle,
    });
  }

  // Gemeinsamer Persistenz-Pfad für Auf/Ab-Buttons UND Drag-Ende (_wireSortableIn):
  // beide berechnen nur die neue Reihenfolge, dieser Handler übernimmt PATCH +
  // Refresh + Ansage. Bei Erfolg ersetzt die volle Server-Liste (contacts/tasks/
  // shopping liefern sie im PATCH bereits mit) den State direkt; nur Antworten
  // ohne Liste (budget: {data:true}) holen den Stand per zusätzlichem GET nach.
  // Bei Fehlern rollt NUR der Drag-Pfad zurück (rollbackRender): SortableJS hat
  // das DOM schon optimistisch umgestellt, ein Rebuild aus dem unveränderten
  // State stellt die servergültige Reihenfolge wieder her. Der Button-Pfad
  // rendert bewusst NICHT (sonst Fokusverlust auf dem gerade geklickten Auf/Ab-
  // Button und Verlust ungespeicherten Texts in offenen Add-Feldern).
  async _persistOrder(groupKey: string, orderedKeys: Array<string | undefined>, movedKey: string | undefined, { rollbackRender = false, focusKey = null, focusDir = null, fromHandle = false }: { rollbackRender?: boolean; focusKey?: string | null; focusDir?: string | null; fromHandle?: boolean } = {}): Promise<void> {
    this._reorderBusy = true;
    try {
      // Drag- und Button-Pfad laufen beide hier durch: die Schluessel sind Text
      // (dataset.key, _keyOf), eine id-gefuehrte Route bekommt Zahlen (#2810).
      const body: Record<string, unknown> = { order: this._numericKeys ? orderedKeys.map(Number) : orderedKeys };
      if (groupKey) body[this._groupField] = groupKey;
      const res = await api.patch(`${this._basePath}/reorder`, body);
      if (Array.isArray(res?.data)) this._cats = res.data;
      else await this._fetch();
      this._renderGroup(groupKey);
      if (focusKey) this._restoreReorderFocus(`.cat-row[data-key="${CSS.escape(focusKey)}"]`, focusDir, '', { fromHandle });
      if (movedKey) this._announceMove(movedKey, { groupKey });
      this._notifyChanged();
    } catch (err) {
      this._fail(err as CategoryError);
      if (rollbackRender) {
        const inputs = this._snapshotAddInputs();
        this._renderGroup(groupKey);
        this._restoreAddInputs(inputs);
      }
    } finally {
      this._reorderBusy = false;
    }
  }

  // Position/Gesamtzahl NACH dem Refresh aus dem frischen State neu bestimmen
  // (nicht aus dem vor dem await berechneten orderedKeys-Array): bei einer
  // nebenläufigen Änderung könnte die lokal berechnete Liste sonst von der
  // tatsächlich gerenderten abweichen.
  _announceMove(key: string, { groupKey = null, parentKey = null }: { groupKey?: string | null; parentKey?: string | null } = {}): void {
    let list: CategoryItem[];
    let cat: CategoryItem | undefined;
    if (parentKey != null) {
      const found = this._findSub(parentKey, key);
      if (!found) return;
      cat = found.sub;
      list = found.cat.subcategories || [];
    } else {
      list = this._inGroup(groupKey);
      cat = list.find((c) => this._keyOf(c) === key);
    }
    const idx = list.findIndex((c) => this._keyOf(c) === key);
    if (idx < 0) return;
    this._announce(t('category.reorderAnnounce', {
      name: cat ? this._labelResolver(cat) : '',
      position: idx + 1,
      total: list.length,
    }));
  }

  async _delete(key: string): Promise<void> {
    const cat = this._cats.find((c) => this._keyOf(c) === key);
    if (!cat) return;
    const { confirmOverModal } = await import('/components/modal.js');
    const confirmed = await confirmOverModal(
      t(this._deleteConfirmKey, { name: this._labelResolver(cat) }),
      { danger: true, confirmLabel: t('common.delete'), detail: t(this._deleteDetailKey) }
    );
    if (!confirmed) return;
    try {
      try {
        await api.delete(`${this._basePath}/${encodeURIComponent(key)}`);
      } catch (err) {
        // JEMAND ANDERES HAT DIE ZEILE SCHON GELOESCHT: das Ziel ist erreicht,
        // also laeuft der Erfolgsweg darunter - Zeile raus, "Geloescht", und
        // die Seite erfaehrt es wie jedes Loeschen. Nur mit dem Grund, den der
        // Aufrufer genannt hat (`alreadyDeletedReason`); alles andere ist ein
        // Fehler und geht an `_fail`.
        if (!this._alreadyDeletedReason || !isAlreadyDeleted(err, this._alreadyDeletedReason)) throw err;
      }
      this._cats = this._cats.filter((c) => this._keyOf(c) !== key);
      this._renderGroup(this._groupOf(cat));
      window.yuvomi?.showToast(t(this._deletedKey), 'default');
      this._notifyChanged({ action: 'delete', key, item: cat });
    } catch (err) {
      this._fail(err as CategoryError);
    }
  }

  _findSub(parent: string, subKey: string): { cat: CategoryItem; sub: CategoryItem } | null {
    const cat = this._cats.find((c) => this._keyOf(c) === parent);
    if (!cat) return null;
    const sub = (cat.subcategories || []).find((s) => this._keyOf(s) === subKey);
    return sub ? { cat, sub } : null;
  }

  async _subAdd(parent: string, name: string): Promise<unknown> {
    try {
      const res = await api.post(
        `${this._basePath}/${encodeURIComponent(parent)}/subcategories`,
        { name }
      );
      await this._fetch();
      this._renderSublist(parent);
      window.yuvomi?.showToast(t('category.added'), 'success');
      this._notifyChanged();
      return res;
    } catch (err) {
      this._fail(err as CategoryError);
    }
  }

  async _subRename(parent: string, subKey: string): Promise<void> {
    const found = this._findSub(parent, subKey);
    if (!found) return;
    const { promptModal } = await import('/components/modal.js');
    const current = this._labelResolver(found.sub);
    const newName = await promptModal(t('category.renamePrompt'), current);
    if (!newName || newName === current) return;
    try {
      await api.put(
        `${this._basePath}/${encodeURIComponent(parent)}/subcategories/${encodeURIComponent(subKey)}`,
        { name: newName }
      );
      await this._fetch();
      this._renderSublist(parent);
      window.yuvomi?.showToast(t('category.renamed'), 'success');
      this._notifyChanged();
    } catch (err) {
      this._fail(err as CategoryError);
    }
  }

  async _subMove(parent: string, subKey: string, delta: number, { fromHandle = false }: { fromHandle?: boolean } = {}): Promise<void> {
    if (this._reorderBusy) return;
    const cat = this._cats.find((c) => this._keyOf(c) === parent);
    if (!cat) return;
    const subs = (cat.subcategories || []).slice();
    const idx = subs.findIndex((s) => this._keyOf(s) === subKey);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= subs.length) return;
    [subs[idx], subs[nextIdx]] = [subs[nextIdx], subs[idx]];
    await this._persistSubOrder(parent, subs.map((s) => this._keyOf(s)), subKey, {
      focusSubKey: subKey,
      focusDir: delta > 0 ? 'down' : 'up',
      fromHandle,
    });
  }

  // Sub-Pendant zu _persistOrder, gleicher Vertrag (Auf/Ab-Buttons + Drag-Ende
  // in _wireSortableIn rufen beide diesen Handler mit der neuen Reihenfolge auf;
  // nur der Drag-Pfad rollt bei Fehlern per rollbackRender zurück).
  async _persistSubOrder(parent: string, orderedSubKeys: Array<string | undefined>, movedSubKey: string | undefined, { rollbackRender = false, focusSubKey = null, focusDir = null, fromHandle = false }: { rollbackRender?: boolean; focusSubKey?: string | null; focusDir?: string | null; fromHandle?: boolean } = {}): Promise<void> {
    this._reorderBusy = true;
    try {
      const res = await api.patch(
        `${this._basePath}/${encodeURIComponent(parent)}/subcategories/reorder`,
        // Wie _persistOrder: eine id-gefuehrte Route bekommt Zahlen (#2810).
        { order: this._numericKeys ? orderedSubKeys.map(Number) : orderedSubKeys }
      );
      if (Array.isArray(res?.data)) this._cats = res.data;
      else await this._fetch();
      this._renderSublist(parent);
      if (focusSubKey) this._restoreReorderFocus(`.cat-subrow[data-subkey="${CSS.escape(focusSubKey)}"]`, focusDir, 'sub-', { fromHandle });
      if (movedSubKey) this._announceMove(movedSubKey, { parentKey: parent });
      this._notifyChanged();
    } catch (err) {
      this._fail(err as CategoryError);
      if (rollbackRender) {
        const inputs = this._snapshotAddInputs();
        this._renderSublist(parent);
        this._restoreAddInputs(inputs);
      }
    } finally {
      this._reorderBusy = false;
    }
  }

  async _subDelete(parent: string, subKey: string): Promise<void> {
    const found = this._findSub(parent, subKey);
    if (!found) return;
    const { confirmOverModal } = await import('/components/modal.js');
    const confirmed = await confirmOverModal(
      t('category.deleteSubConfirm', { name: this._labelResolver(found.sub) }),
      { danger: true, confirmLabel: t('common.delete'), detail: t(this._subDeleteDetailKey) }
    );
    if (!confirmed) return;
    try {
      await api.delete(
        `${this._basePath}/${encodeURIComponent(parent)}/subcategories/${encodeURIComponent(subKey)}`
      );
      await this._fetch();
      this._renderSublist(parent);
      window.yuvomi?.showToast(t('category.deleted'), 'default');
      this._notifyChanged();
    } catch (err) {
      this._fail(err as CategoryError);
    }
  }
}

customElements.define('yuvomi-category-manager', CategoryManagerElement);
export { CategoryManagerElement };
