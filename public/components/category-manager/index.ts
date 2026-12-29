/**
 * Modul: Generischer Category-Manager Web Component
 * Zweck: Wiederverwendbare Verwaltung von Kategorien (und optional Subkategorien)
 *        für Budget, Tasks, Contacts. Konfiguration per configure().
 * Abhängigkeiten: /api.js, /i18n.js, lit-html über /utils/lit-draw.ts (docs/frontend-templates.md)
 *
 * Verhalten:
 *   - configure({ basePath, groups, groupField, supportsSubcategories, labelResolver, titleKey, hintKey,
 *                 addMaxLength, localizedLabels,
 *                 deleteConfirmKey, deleteDetailKey, subDeleteDetailKey, errorFallbackKey,
 *                 alreadyDeletedReason, numericKeys,
 *                 addedKey, renamedKey, deletedKey, deleteNamedKey, iconFallback })
 *   - `iconFallback`: nur wer eins nennt, bekommt die Symbolwahl (icons.ts, #1991) -
 *     seine Route nimmt `icon` bei POST und allein bei PUT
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
import { html } from 'lit-html';
import { api } from '/api.js';
import { t, getLocale } from '/i18n.js';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import { isDragActive } from '/utils/sortable.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { showToast } from '/utils/toast-show.ts';
import { errorSentence, isGone } from '/utils/friendly-error.ts';
import { holdUntilStyled, warmStyle } from '/utils/component-style.ts';
import { groupSection, subList, unifiedAddForm } from './markup.ts';
import { addSub, deleteCategory, deleteSub, renameCategory, renameSub, toggleColors } from './mutations.ts';
import { destroySortables, destroySortablesIn, moveCategory, moveSub, wireSortableIn } from './reorder.ts';
import { wireCategoryScopeHelp } from './scope-help.ts';
import { chooseAddIcon, chooseIcon } from './icons.ts';
import type { CategoryChangeDetail, CategoryError, CategoryGroup, CategoryItem, CategoryManagerOptions, SortableInstance } from './types.ts';

// Nicht in index.html (Critique R19): vorgeladen, sobald eine Seite dieses
// Modul importiert, und der Verwalter zeigt sich erst mit seinem Blatt.
// Der Tag-Verwalter (tag-manager.ts) traegt dieselben Klassen.
const CATEGORY_MANAGER_STYLE = '/styles/category-manager.css';
warmStyle(CATEGORY_MANAGER_STYLE);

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
  declare _iconFallback: string | null;
  declare _iconBusy: Set<string>;
  declare _addIcons: Map<string, string>;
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
    // Siehe `deleteCategory`: der Grund, mit dem die Route des Aufrufers sagt "diese
    // Zeile gibt es nicht mehr". Ohne ihn bleibt jedes gescheiterte Loeschen
    // ein Fehler.
    this._alreadyDeletedReason = null;
    // Siehe `persistOrder`: die Reihenfolge als Zahlen statt als Schluesseltext.
    this._numericKeys = false;
    this._iconFallback = null;
    this._iconBusy = new Set();
    this._addIcons = new Map();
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
    this._iconFallback = opts.iconFallback ?? null;
    holdUntilStyled(this, CATEGORY_MANAGER_STYLE);
    this._renderShell();
    this._load();
  }

  disconnectedCallback(): void {
    this._disposeScopeHelp?.();
    this._root?.removeEventListener('click', this._onClick);
    this._root?.removeEventListener('submit', this._onSubmit);
    this._root?.removeEventListener('keydown', this._onKeydown);
    destroySortables(this);
  }

  _renderShell(): void {
    // Der Titel wird bewusst NICHT gerendert: die Komponente lebt stets in einem
    // Modal, dessen Kopfzeile denselben Titel (titleKey) bereits zeigt — ein
    // eigenes <h3> wäre eine sicht- und vorlesbare Dopplung. titleKey bleibt in
    // configure() akzeptiert (Aufrufer unverändert), steuert aber nur den Modal-Titel.
    draw(this, html`
      <div class="cat-manager">
        <p class="cat-manager__hint">${t(this._hintKey)}</p>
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

  // GET ohne Render: setzt _cats aus der Server-Antwort. Wirft weiter,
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
      showToast(this._errMsg(err as CategoryError), 'danger');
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

  // Läuft irgendwo ein Drag (z. B. eine zweite Zeile, die gezogen wird, während
  // der vorige Drag noch auf persistOrder wartet)? Dann den Render bis zum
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
    destroySortables(this);
    draw(this._groupsEl, html`${this._groups.map((g) => groupSection(this, g))}${unifiedAddForm(this)}`);
    this._wireScopeHelp();
    wireSortableIn(this, this._groupsEl);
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
    destroySortablesIn(this, oldSection);
    const [newSection] = elementsOf(groupSection(this, g));
    oldSection.replaceWith(newSection);
    wireSortableIn(this, newSection);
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
    // undefined, wenn die Gruppe keine Sublists führt
    const newSub: HTMLElement | undefined = elementsOf(subList(this, cat, g))[0];
    if (oldSub) destroySortablesIn(this, oldSub);
    if (oldSub && newSub) oldSub.replaceWith(newSub);
    else if (oldSub) oldSub.remove();
    else if (newSub) row.appendChild(newSub);
    else return;
    if (newSub) wireSortableIn(this, row);
  }

  async _pickIcon(current: string, owner: Element | null): Promise<string | null | undefined> {
    const { openIconPicker } = await import('/components/icon-picker.ts');
    return openIconPicker(current, { owner });
  }

  _announce(message: string): void {
    if (this._announceEl) this._announceEl.textContent = message;
  }

  /**
   * BEIM LOESCHEN KOMMT DIESES EREIGNIS, WENN DAS ELEMENT SCHON AUS DEM DOKUMENT
   * IST (gemessen 08.09.2026 im laufenden Browser: `document.contains(el)` ist
   * dann false).
   *
   * `deleteCategory()` fragt ueber `confirmOverModal`, und das schliesst nach einem Ja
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
      // Aufgaben zaehlen nur Sichtbares: bei 0 der Satz ohne Zahl.
      case 'category_in_use':    return count === 0 ? t('category.errorStillInUse') : t('category.errorInUse', { count });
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
    showToast(this._errMsg(err), 'danger');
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
      await addSub(this, subForm.dataset.parent as string, name);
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
      const icon = this._iconFallback ? this._addIcons.get(form.dataset.group ?? '') : undefined;
      if (icon) body.icon = icon;
      const res = await api.post(this._basePath, body);
      this._cats.push(res.data);
      // A choice made while this request ran belongs to the next entry.
      if (icon && this._addIcons.get(form.dataset.group ?? '') === icon) this._addIcons.delete(form.dataset.group ?? '');
      this._renderGroup(group ?? '');
      if (this._unifiedAdd) input.value = '';
      showToast(t(this._addedKey), 'success');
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
      if (action === 'sub-rename') await renameSub(this, parent, subKey);
      else if (action === 'sub-up') await moveSub(this, parent, subKey, -1);
      else if (action === 'sub-down') await moveSub(this, parent, subKey, 1);
      else if (action === 'sub-delete') await deleteSub(this, parent, subKey);
      return;
    }
    if (action === 'add-icon') {
      await chooseAddIcon(this, target.closest<HTMLElement>('.cat-add-form')?.dataset.group ?? '', target);
      return;
    }
    const row = target.closest<HTMLElement>('[data-key]');
    if (!row) return;
    const key = row.dataset.key as string;
    if (action === 'color') { toggleColors(this, row); return; }
    if (action === 'icon') { await chooseIcon(this, key, target); return; }
    if (action === 'rename') await renameCategory(this, key);
    else if (action === 'up') await moveCategory(this, key, -1);
    else if (action === 'down') await moveCategory(this, key, 1);
    else if (action === 'delete') await deleteCategory(this, key);
  }

  /**
   * Der Tastaturpfad am Griff (#2152): Pfeil hoch/runter verschiebt die Zeile
   * um einen Platz, ueber dieselben `moveCategory`/`moveSub` wie das Menue und damit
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
      await moveSub(this, subRow.dataset.parent as string, subRow.dataset.subkey as string, delta, { fromHandle: true });
    } else {
      const row = handle.closest<HTMLElement>('.cat-row');
      if (row) await moveCategory(this, row.dataset.key as string, delta, { fromHandle: true });
    }
  }

  _findSub(parent: string, subKey: string): { cat: CategoryItem; sub: CategoryItem } | null {
    const cat = this._cats.find((c) => this._keyOf(c) === parent);
    if (!cat) return null;
    const sub = (cat.subcategories || []).find((s) => this._keyOf(s) === subKey);
    return sub ? { cat, sub } : null;
  }
}

customElements.define('yuvomi-category-manager', CategoryManagerElement);
export { CategoryManagerElement };
