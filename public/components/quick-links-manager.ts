/**
 * Modul: Schnellzugriffe verwalten (#469)
 * Zweck: Der Dialog hinter der Kachelreihe auf der Übersicht - anlegen, ändern,
 *        sortieren, löschen.
 * Abhängigkeiten: /api.js, /components/modal.js, /utils/quick-link-url.js, lit-html
 *
 * WARUM DIE VERWALTUNG IM DIALOG WOHNT UND NICHT AUF EINER SEITE. Die Reihe ist
 * ausdrücklich kein Modul (#469): sie bekommt keinen Navigationseintrag, weil
 * eine Seite, auf der man drei Links pflegt, die Leiste teurer macht als sie
 * wert ist. Wer die Kacheln sieht, ist schon dort, wo sie hingehören - der Weg
 * zur Pflege geht deshalb von der Kachel aus.
 *
 * DIE ADRESSE PRUEFT DER BROWSER MIT DERSELBEN FUNKTION WIE DER SERVER
 * (/utils/quick-link-url.js). Das Formular widerspricht damit sofort statt nach
 * dem Absenden, und beide sagen dasselbe - eine eigene Regel hier wäre die
 * zweite Wahrheit, und sie liefe genau bei den Eingaben auseinander, auf die
 * es ankommt.
 *
 * ONE STATE, ONE RENDER PATH PER CHANGE (Phase 3, P1, criterion K3). The
 * manager of one opening keeps its list in memory (`ManagerState.items`) and
 * draws only from it. A reorder changes the list in memory and draws again;
 * the order is never read back from the DOM. After a form the list comes from
 * the server again - the server decides visibility and edit rights, a second
 * rule here would be the second truth the header above warns about - and the
 * manager is drawn once, with the focus on the row the change came from.
 * The dialog slot is shared with the form (the modal layer does not stack),
 * so after a form the manager is a new dialog either way.
 *
 * RENDERER: lit-html (Phase 3, P2). Manager, row and form are `html` templates
 * drawn by `render()`; there is no markup string and no HTML escaping in this file -
 * a binding writes text and attribute values through the DOM, never through
 * the HTML parser. The rules this file keeps:
 * - ONE OWNER PER CONTAINER. The dialog body and the footer are lit
 *   containers (openModal `mount`); nothing else writes their children. The
 *   modal layer only lifts the footer element itself to the panel and
 *   decorates static template nodes (classes, the trash icon of Delete).
 *   Foreign DOM enters only as a node value of a child binding: the face
 *   (`faceInner`), the Lucide icons (`icon`) and the shared colour picker.
 * - KEYED LIST. `repeat()` keys the rows by id, so a reorder moves the rows'
 *   nodes (focus, Sortable state and the face survive) instead of rewriting
 *   them. SortableJS hands its own move back before it reports it
 *   (`rendererOwned`, utils/sortable.ts), so lit's markers stay in order.
 * - USER VALUES ARE STATE. Name and URL follow their `input` into the form
 *   state, so a draw (colour, symbol, busy) never writes an older value over
 *   what was typed. They are bound with `live()`: a draw compares with the
 *   field as it is, not with the last drawn value, so the state stays the
 *   truth even when something sets `.value` without an `input` event (lit
 *   docs, `live`). Without the `input` step, `live()` would write the stale
 *   state over the typing - the two belong together.
 * - NO URL ATTRIBUTE BINDING here; one would go through `safeUrl()`
 *   (utils/safe-url.ts). The face image is a DOM node from `faceInner`.
 * - TEARDOWN: a draw after the dialog signal fell is a no-op, and the root
 *   parts are disconnected (`setConnected(false)`); the DOM goes with the
 *   overlay, so the closing dialog keeps its content through its exit.
 *
 * LIFECYCLE: the dialog signal of components/modal.js (E4). The first list is
 * an open wish (`beginModalOpen()`, also the request's signal); a form hands
 * back only while its own dialog signal stands; the return to the manager is a
 * new open wish that a route change or any other dialog ends. No token
 * (`captureOpenContext`/`isModalContextCurrent`) any more - the lint rule
 * MODAL-TOKEN keeps it that way.
 */

import { html, render, nothing } from 'lit-html';
import type { RootPart, TemplateResult } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { live } from 'lit-html/directives/live.js';
import { guard } from 'lit-html/directives/guard.js';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { USER_COLOR_DEFAULT } from '/utils/color.ts';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.ts';
import { prefersInkText } from '/utils/contrast.ts';
import { openModal, closeModal, captureModalContext, isOwnModalOpen, beginModalOpen, confirmOverModal, reportFieldError, btnError, dialogInitialFocus } from '/components/modal.js';
import { normalizeQuickLinkUrl, quickLinkHost } from '/shared/quick-link-url.ts';
import { iconElement } from '/utils/lucide-icons.ts';
import { sortableSet } from '/utils/sortable.ts';
import { errorSentence, isGone, isAlreadyDeleted } from '/utils/friendly-error.ts';

/** A tile as GET /api/v1/quick-links answers it (server/routes/quick-links.js). */
interface QuickLink {
  id: number;
  name: string;
  url: string;
  icon_data?: string | null;
  icon_name?: string | null;
  color?: string | null;
  visibility?: string;
  /** Only in the list answer; a tile this person just saved is theirs to edit. */
  can_edit?: boolean;
}

/** What `mount` and `onSave` get from openModal(). */
interface DialogLifecycle {
  signal: AbortSignal;
}

/** Where the focus goes when the manager is drawn: a selector, or the dialog's own first focus. */
type FocusAfter = string | null;

/** Die Sortable-Instanz der Verwaltung: frei beim Neuaufbau und beim Schliessen (Codex an #2177). */
const manageSortables = sortableSet();

/** Dieselben Werte wie in server/routes/quick-links.js. */
const VISIBILITY_VALUES = ['all', 'private'];

/**
 * So groß darf ein Kachelbild werden - derselbe Deckel wie im Server
 * (server/routes/quick-links.js), wo auch die Begründung steht. Der Zuschnitt
 * liefert 20 bis 40 KB; diese Zahl fängt die Ausreißer ab, bevor sie über die
 * Leitung gehen.
 */
const MAX_ICON_DATA_LENGTH = 128 * 1024;

/**
 * Die Absage der Adressprüfung als Satz, den jemand lesen kann.
 *
 * ALS TABELLE MIT AUSGESCHRIEBENEN SCHLUESSELN und nicht als ein aus dem Grund
 * zusammengesetzter Name: ein zur Laufzeit gebauter Schlüssel ist für jeden
 * Guard unsichtbar, der die Locale-Dateien gegen die Aufrufstellen hält - er
 * fände ihn nie, meldete die vier Schlüssel als unbenutzt, und ein fehlender
 * vierter stünde als `undefined` in der Oberfläche, ohne dass ein Test das sieht.
 * (Der Guard, der das prüft, hat diese Zeile beim ersten Anlauf selbst
 * angemahnt - er las den Beispielnamen im Kommentar als Aufrufstelle.)
 */
const URL_ERROR_KEYS: Record<string, string> = {
  'empty':     'quickLinks.urlRequired',
  'too-long':  'quickLinks.urlTooLong',
  'protocol':  'quickLinks.urlProtocol',
  'malformed': 'quickLinks.urlInvalid',
};

/**
 * Die Farbe einer Kachel ohne Bild waehlt der geteilte Farbwaehler
 * (utils/color-picker.ts, Critique R24 E6): dieselben Familientoene, aus
 * denen auch ein Mitglied seine Farbe waehlt - eine Kachel neben einem
 * Mitgliedsbild spricht aus derselben Palette. Bis R24 hiessen die sechs
 * Swatches hier nach ihrem Hex-Wert ("Farbe #007AFF").
 *
 * Der Rueckfall fuer eine Kachel ohne gespeicherte Farbe bleibt das Blau der
 * alten Palette: Bestandskacheln aendern ihr Gesicht nicht.
 */
const TILE_FALLBACK_COLOR = '#007AFF';

function monogram(name: string | null | undefined): string {
  // Der erste BUCHSTABE, nicht das erste Zeichen: ein Name wie "🎬 Jellyfin"
  // ergäbe sonst eine Kachel, die auf jedem Gerät anders aussieht.
  const match = String(name ?? '').match(/\p{L}|\p{N}/u);
  return (match ? match[0] : '?').toUpperCase();
}

/**
 * Das Gesicht einer Kachel - Bild, Symbol oder Buchstabe, in dieser Reihenfolge.
 *
 * WER EIN BILD HOCHGELADEN HAT, HAT DIE AUFWENDIGERE WAHL GETROFFEN, und sie
 * gewinnt deshalb gegen ein Symbol, das daneben noch in der Zeile steht. Die
 * Rangfolge steht hier und nicht im Schema (Migration v163): sie ist eine
 * Anzeigefrage, und ein CHECK, der nur eine der beiden Spalten zuliesse, machte
 * aus jedem Wechsel zwischen den Gesichtern zwei Schreibvorgänge statt einem.
 *
 * GIBT DOM UND KEINE ZEICHENKETTE. Das Symbol kommt als fertiges `<svg>` von
 * `iconElement()`; als Markup zurückgegeben müsste es erst wieder geparst
 * werden, und der Weg dorthin führte über `data-lucide` plus einen
 * `createIcons()`-Lauf, den der Aufrufer nach jedem Einfügen selbst nachholen
 * muss. Diese zweite Pflicht fällt genau dann aus, wenn eine Kachel abseits des
 * gewohnten Renderwegs entsteht - der Knopf bleibt leer bis zum Reload (#668).
 * `iconElement()` hat sie nicht: das Zeichen ist fertig, wenn es zurückkommt.
 * In den Templates steht der Knoten als Wert einer Kind-Bindung (`face()`).
 *
 * KENNT LUCIDE DEN NAMEN NICHT, GILT DER BUCHSTABE. Ein Symbolname steht in
 * der Datenbank und überlebt ein Lucide-Update, das ihn umbenennt; die Kachel
 * fällt dann auf ihr Ersatzgesicht zurück statt leer zu bleiben.
 */
function faceInner(iconData: string | null | undefined, iconName: string | null | undefined, name: string): Node {
  if (iconData) {
    const img = document.createElement('img');
    img.src = iconData;
    img.alt = '';
    return img;
  }

  if (iconName) {
    const svg = iconElement(iconName);
    if (svg) return svg;
  }

  const span = document.createElement('span');
  span.className = 'quick-link-face__monogram';
  span.textContent = monogram(name);
  return span;
}

/**
 * The face as a child binding: built again only when what it shows changes
 * (`guard`), so a draw that changes something else keeps the node - an image
 * is not decoded again, a moved row keeps its face. The name counts only for
 * the monogram.
 */
function face(iconData: string | null | undefined, iconName: string | null | undefined, name: string) {
  const letter = iconData || iconName ? '' : monogram(name);
  return guard([iconData ?? null, iconName ?? null, letter], () => faceInner(iconData, iconName, name));
}

/**
 * A Lucide icon as a node for a child binding, shaped as `createIcons()` shapes
 * an `<i data-lucide>` (classes `lucide lucide-<name>` plus the own ones), but
 * without `data-lucide`: a later global `createIcons()` would otherwise replace
 * the node under lit's feet. `guard([])` builds it once per binding. With a
 * `label` the icon is named instead of hidden. Without Lucide: nothing.
 */
function icon(name: string, className = '', label = '') {
  return guard([name, className, label], () => {
    const svg = iconElement(name, { class: ['lucide', `lucide-${name}`, className].filter(Boolean).join(' ') });
    if (!svg) return nothing;
    if (label) {
      svg.removeAttribute('aria-hidden');
      svg.setAttribute('aria-label', label);
    }
    return svg;
  });
}

/**
 * Die Klasse, die dem Gesicht seine lesbare Schriftfarbe gibt.
 * Weiss auf einer frei gewaehlten Farbe haelt WCAG AA nicht durchgehend -
 * dieselbe Messung, die die Avatar-Initialen einmal gekostet hat.
 */
function faceInk(color: string): string {
  return prefersInkText(color) ? ' quick-link-face--ink' : '';
}

/**
 * Liest eine Bilddatei und lässt sie zuschneiden.
 * Derselbe Weg wie beim Mitgliedsfoto (#901) - hier nur mit der engeren
 * Obergrenze einer Kachel und dem eigenen Vokabular: was hier gewählt wird,
 * ist ein Symbol und kein Profilbild.
 * @returns Data-URL, oder undefined bei Abbruch
 */
async function readIconAsDataUrl(file: File | undefined): Promise<string | undefined> {
  const { pickCroppedImage } = await import('/utils/avatar-crop.ts');
  return pickCroppedImage(file, {
    maxDataLength: MAX_ICON_DATA_LENGTH,
    messageKeys: {
      type:         'quickLinks.iconTypeError',
      read:         'quickLinks.iconReadError',
      dataTooLarge: 'quickLinks.iconTooLarge',
    },
  });
}

/* DER SATZ DER APP, NIE DER DES SERVERS (#1909). Bis dahin zeigte ein
 * gescheitertes Speichern oder Loeschen hier `err.data.error` - den Text des
 * Servers ("Schnellzugriff nicht gefunden", "At most 24 quick links ...") in
 * jeder Sprache. Jetzt nennt der Server den Fall (`reason`), und der Satz
 * kommt aus utils/friendly-error.ts. */
/** Loeschen, das schon erledigt ist, ist kein Fehler. */
async function deleteUnlessGone(path: string): Promise<void> {
  try {
    await api.delete(path);
  } catch (err) {
    if (!isAlreadyDeleted(err, 'quick_links_link_not_found')) throw err;
  }
}

function toast(message: string, kind: 'success' | 'danger'): void {
  (window as Window & { yuvomi?: { showToast?: (text: string, type: string) => void } }).yuvomi?.showToast?.(message, kind);
}

// --------------------------------------------------------
// lit containers of a dialog
// --------------------------------------------------------

/** The two templates of a dialog: its body and its footer. */
interface DialogView {
  body: () => TemplateResult;
  footer: () => TemplateResult;
}

/**
 * Draws a dialog through lit: a host in the body is one container, the footer a second
 * one (an element the modal layer lifts to the panel, mountFooter). Returns
 * `draw`, the one render path of the dialog; it does nothing once the dialog
 * signal fell. On that signal the root parts are disconnected - what lit
 * needs for AsyncDirectives (none in this file) - and the DOM stays for the
 * exit animation and goes with the overlay.
 */
function mountDialog(body: HTMLElement, { signal }: DialogLifecycle, view: DialogView): () => void {
  // Each container has one writer (docs/frontend-templates.md, LIT-CONTAINER):
  // lit draws into `host`, the footer is its sibling, and openModal lifts the
  // footer to the panel right after `mount` returns. `renderer-host` is
  // display: contents, so the body's flex gap still spaces lit's own nodes.
  const host = document.createElement('div');
  host.className = 'renderer-host';
  const footer = document.createElement('div');
  footer.className = 'modal-panel__footer modal-panel__footer--plain';
  body.append(host, footer);
  const parts: RootPart[] = [];
  const draw = () => {
    if (signal.aborted) return;
    // lit's own render(), not draw() from utils/lit-draw.ts (#3338): this
    // dialog draws into the SAME containers again on every input, and
    // `repeat()`/`live()`/`guard()` keep the rows, the typed value and the
    // focus across those draws. draw() makes fresh nodes each time, which
    // would drop all three. The icons need no createIcons: `icon()` above
    // hands them over as SVG nodes (iconElement), without data-lucide.
    parts[0] = render(view.body(), host);
    parts[1] = render(view.footer(), footer);
  };
  draw();
  signal.addEventListener('abort', () => parts.forEach((part) => part.setConnected(false)), { once: true });
  return draw;
}

/**
 * Draws, and gives the focus back to the element that had it when the draw
 * moved it out of the document for a moment (`repeat()` moves rows with
 * insertBefore; a moved focused element loses the focus).
 */
function drawKeepingFocus(draw: () => void): void {
  const active = document.activeElement as HTMLElement | null;
  draw();
  if (active && active !== document.activeElement && active.isConnected) active.focus();
}

/**
 * The shared colour picker is string markup with its own DOM behaviour
 * (utils/color-picker.ts). It enters the form as one node value: the picker
 * owns its subtree, lit owns the slot.
 */
function colorPickerNode(value: string): Element {
  const holder = document.createElement('div');
  holder.insertAdjacentHTML('beforeend', colorPickerHtml({ id: 'quick-link-color', value, labelledBy: 'quick-link-color-label' }));
  return holder.firstElementChild!;
}

// --------------------------------------------------------
// Formular für eine Kachel
// --------------------------------------------------------

interface FormState {
  name: string;
  url: string;
  iconData: string | null;
  iconName: string | null;
  color: string;
  visibility: string;
  /** The save request is running: the button is disabled and shows "…". */
  busy: boolean;
}

/** What the form template binds besides its state. */
interface FormBindings {
  isEdit: boolean;
  picker: Element;
  /** Name of the tile as it was opened: the label of Delete (decorateFooterDelete reads the typed name at mount). */
  openedName: string;
  onName: (event: Event) => void;
  onUrl: (event: Event) => void;
  onSymbol: (event: Event) => void;
  onPick: () => void;
  onFile: (event: Event) => void;
  onClear: () => void;
  onCancel: () => void;
  onDelete: () => void;
  onSave: () => void;
}

function formTemplate(state: FormState, b: FormBindings): TemplateResult {
  return html`
    <div class="quick-link-form">
      <div class="quick-link-form__face">
        <button type="button" class="quick-link-face quick-link-face--lg${faceInk(state.color)}" id="quick-link-icon-trigger"
                style="--quick-link-color:${state.color}"
                aria-label="${t('quickLinks.iconChoose')}" @click=${b.onSymbol}>${face(state.iconData, state.iconName, state.name)}</button>
        <div class="quick-link-form__face-actions">
          <button type="button" class="btn btn--secondary btn--sm" id="quick-link-icon-symbol" @click=${b.onSymbol}>
            ${t('quickLinks.iconSymbol')}
          </button>
          <button type="button" class="btn btn--secondary btn--sm" id="quick-link-icon-pick" @click=${b.onPick}>
            ${t('quickLinks.iconPick')}
          </button>
          <button type="button" class="btn btn--ghost btn--sm" id="quick-link-icon-clear"
                  ?hidden=${!state.iconData && !state.iconName} @click=${b.onClear}>
            ${t('quickLinks.iconClear')}
          </button>
        </div>
        <p class="form-hint">${t('quickLinks.iconHint')}</p>
        <input type="file" id="quick-link-icon-file" accept="image/png,image/jpeg,image/webp" hidden @change=${b.onFile}>
      </div>

      <div class="form-group">
        <label class="form-label" for="quick-link-name">${t('quickLinks.nameLabel')}</label>
        <input type="text" class="form-input" id="quick-link-name" maxlength="100"
               .value=${live(state.name)} placeholder="${t('quickLinks.namePlaceholder')}" @input=${b.onName}>
      </div>

      <div class="form-group">
        <label class="form-label" for="quick-link-url">${t('quickLinks.urlLabel')}</label>
        <input type="text" class="form-input" id="quick-link-url" inputmode="url"
               .value=${live(state.url)} placeholder="${t('quickLinks.urlPlaceholder')}" @input=${b.onUrl}>
        <p class="form-hint">${t('quickLinks.urlHint')}</p>
      </div>

      <div class="form-group">
        <span class="form-label" id="quick-link-color-label">${t('quickLinks.colorLabel')}</span>
        ${b.picker}
      </div>

      <div class="form-group">
        <label class="form-label" for="quick-link-visibility">${t('quickLinks.visibilityLabel')}</label>
        <select class="form-input" id="quick-link-visibility">
          <option value="all" ?selected=${state.visibility === 'all'}>${t('quickLinks.visibilityAll')}</option>
          <option value="private" ?selected=${state.visibility === 'private'}>${t('quickLinks.visibilityPrivate')}</option>
        </select>
        <p class="form-hint">${t('quickLinks.visibilityHint')}</p>
      </div>
    </div>`;
}

/**
 * The footer of the form. Delete carries its word in a `.btn__label` span: the
 * modal layer (decorateFooterDelete) then only adds classes, the trash icon
 * and the name to static nodes instead of moving a bound text node.
 */
function formFooterTemplate(state: FormState, b: FormBindings): TemplateResult {
  const deleteName = b.openedName.trim();
  return html`
      ${b.isEdit
    ? html`<button type="button" class="btn btn--danger-outline" id="quick-link-delete"
                   aria-label="${deleteName ? t('common.deleteNamed', { name: deleteName }) : nothing}"
                   @click=${b.onDelete}><span class="btn__label">${t('common.delete')}</span></button>`
    : nothing}
      <button type="button" class="btn btn--secondary" id="quick-link-cancel" @click=${b.onCancel}>${t('common.cancel')}</button>
      <button type="button" class="btn btn--primary" id="quick-link-save" ?disabled=${state.busy}
              @click=${b.onSave}>${state.busy ? '…' : (b.isEdit ? t('common.save') : t('common.add'))}</button>`;
}

/** What a form hands back to the manager: the tile as the server saved it, or the id that is gone. */
type FormResult = { saved: QuickLink } | { removed: number };

/**
 * After every change that reached the server. `wish` is the open wish of the
 * way back to the manager, null when there is none: the form was closed by the
 * user, replaced by another dialog or left with its page while it saved. The
 * change itself counts either way (the overview reloads).
 */
type FormDone = (result: FormResult, wish: AbortSignal | null) => Promise<void>;

/**
 * Formular für eine neue oder bestehende Kachel.
 * @param link  null = neu
 * @param onDone nach erfolgreichem Speichern oder Löschen, mit dem, was jetzt gilt
 */
function openQuickLinkForm(link: QuickLink | null, onDone: FormDone): void {
  const isEdit = Boolean(link);
  const state: FormState = {
    name: link?.name ?? '',
    url: link?.url ?? '',
    iconData: link?.icon_data ?? null,
    iconName: link?.icon_name ?? null,
    color: link?.color ?? USER_COLOR_DEFAULT,
    visibility: link?.visibility && VISIBILITY_VALUES.includes(link.visibility) ? link.visibility : 'all',
    busy: false,
  };
  /** The one render path of this form, set by `mount`. */
  let draw = () => {};
  let panel: HTMLElement | null = null;
  let dialogSignal: AbortSignal | null = null;

  /* DAS GESICHT SELBST FUEHRT ZUM SYMBOL, NICHT ZUM DATEIDIALOG.
   *
   * Vorher war es der Bild-Upload, weil es nur den gab. Jetzt gibt es zwei
   * Wege, und der Griff auf die Vorschau soll den nehmen, der nichts
   * kostet: kein Dateibrowser, kein Zuschnitt, kein Bild, das irgendwo
   * gesucht werden muss. Wer ein eigenes Bild will, sagt das ausdrücklich. */
  const onSymbol = async (event: Event) => {
    const trigger = event.currentTarget as HTMLElement;
    const { openIconPicker } = await import('/components/icon-picker.ts');
    const chosen = await openIconPicker(state.iconName, { owner: trigger });
    if (chosen === undefined) return;
    state.iconName = chosen;
    // Ein gewähltes Symbol setzt das Bild ab: sonst gewänne das Bild in
    // der Anzeige (siehe faceInner), und die Wahl bliebe folgenlos.
    if (chosen) state.iconData = null;
    draw();
  };

  const onFile = async (event: Event) => {
    const fileInput = event.currentTarget as HTMLInputElement;
    const file = fileInput.files?.[0];
    fileInput.value = '';
    try {
      const data = await readIconAsDataUrl(file);
      if (data === undefined) return;
      state.iconData = data;
      // Umgekehrt genauso: ein hochgeladenes Bild ersetzt das Symbol,
      // statt es unsichtbar in der Zeile stehen zu lassen.
      state.iconName = null;
      draw();
    } catch (err) {
      // Die Pruefung des Bildes sagt ihren eigenen Satz (ImageProblem);
      // jeder andere Wurf den allgemeinen, nie seinen eigenen Text (#1909).
      const problem = err as { name?: string, sentence?: string } | null;
      toast(problem?.name === 'ImageProblem' && problem.sentence ? problem.sentence : t('common.errorGeneric'), 'danger');
    }
  };

  const onDelete = async () => {
    if (!link) return;
    // OHNE `danger: true`, und das ist eine Entscheidung: die Warnfarbe ist
    // für Handlungen reserviert, die etwas zerstören, das nicht
    // wiederkommt. Ein gelöschter Link ist ein Name und eine Adresse - in
    // zehn Sekunden wieder eingetippt. Wer hier rot einfärbt, entwertet das
    // Rot an den Stellen, an denen es zählt.
    //
    // `confirmOverModal` statt `confirmModal`, weil dieser Dialog über
    // einem offenen Modal aufgeht: er parkt es, statt es zu verdrängen -
    // und schließt es selbst, sobald bestätigt wurde.
    const ok = await confirmOverModal(t('quickLinks.deleteConfirm', { name: link.name }));
    if (!ok) return;
    // The confirmation closed the form; the way back starts now, before
    // the request, so a route change during it ends the way back too.
    const wish = beginModalOpen();
    try {
      // Schon geloescht (eine andere Person war schneller) ist erledigt (#1909).
      await deleteUnlessGone(`/quick-links/${link.id}`);
      toast(t('quickLinks.deleted'), 'success');
      await onDone({ removed: link.id }, wish);
    } catch (err) {
      toast(errorSentence(err, 'quickLinks.deleteError'), 'danger');
    }
  };

  const onSave = async () => {
    if (!panel || !dialogSignal || state.busy) return;
    const signal = dialogSignal;
    const nameInput = panel.querySelector<HTMLInputElement>('#quick-link-name')!;
    const urlInput = panel.querySelector<HTMLInputElement>('#quick-link-url')!;
    const saveBtn = panel.querySelector<HTMLButtonElement>('#quick-link-save')!;
    const name = state.name.trim();
    const rawUrl = state.url.trim();

    if (!name) return reportFieldError(nameInput, t('quickLinks.nameRequired'));
    // Dieselbe Prüfung wie im Server, aus derselben Datei.
    const parsed = normalizeQuickLinkUrl(rawUrl);
    if (!parsed.ok) return reportFieldError(urlInput, t(URL_ERROR_KEYS[parsed.reason] ?? URL_ERROR_KEYS.malformed));

    const body = {
      name,
      url: parsed.url,
      icon_data: state.iconData,
      icon_name: state.iconName,
      color: state.color,
      visibility: panel.querySelector<HTMLSelectElement>('#quick-link-visibility')!.value,
    };

    // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
    // Anfrage aufgegangen ist (#1997).
    const modalContext = captureModalContext();
    // Still the form the user is looking at: not closed, replaced or left
    // with its page (its signal), and not parked under a question such as
    // "Discard changes?" (#1997) - only then does the manager come back.
    const stillOpen = () => !signal.aborted && isOwnModalOpen(modalContext);
    state.busy = true;
    draw();
    try {
      const answer = isEdit && link
        ? await api.put(`/quick-links/${link.id}`, body)
        : await api.post('/quick-links', body);
      // The way back only while this form still stands; otherwise the
      // save is done and nothing reopens.
      const wish = stillOpen() ? beginModalOpen() : null;
      closeModal({ force: true, context: modalContext });
      toast(isEdit ? t('quickLinks.saved') : t('quickLinks.added'), 'success');
      await onDone({ saved: answer?.data as QuickLink }, wish);
    } catch (err) {
      toast(errorSentence(err, 'quickLinks.saveError'), 'danger');
      // Die Kachel gibt es nicht mehr: der Dialog hat nichts mehr zu
      // speichern, die Verwaltung kommt mit dem aktuellen Stand (#1909).
      if (isGone(err) && link) {
        const wish = stillOpen() ? beginModalOpen() : null;
        closeModal({ force: true, context: modalContext });
        await onDone({ removed: link.id }, wish);
        return;
      }
      btnError(saveBtn);
      state.busy = false;
      draw();
    }
  };

  const bindings: FormBindings = {
    isEdit,
    picker: colorPickerNode(state.color),
    openedName: link?.name ?? '',
    // Der Buchstabe folgt dem Namen beim Tippen: die Vorschau ist die Kachel,
    // die gleich auf der Übersicht steht, und nicht ihr Platzhalter.
    onName: (event) => {
      state.name = (event.currentTarget as HTMLInputElement).value;
      draw();
    },
    onUrl: (event) => {
      state.url = (event.currentTarget as HTMLInputElement).value;
    },
    onSymbol,
    onPick: () => panel?.querySelector<HTMLInputElement>('#quick-link-icon-file')?.click(),
    onFile,
    onClear: () => {
      state.iconData = null;
      state.iconName = null;
      draw();
    },
    onCancel: () => closeModal(),
    onDelete,
    onSave,
  };

  openModal({
    title: isEdit ? t('quickLinks.editTitle') : t('quickLinks.addTitle'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4).
    initialFocus: dialogInitialFocus(isEdit),
    size: 'sm',
    mount(body: HTMLElement, lifecycle: DialogLifecycle) {
      dialogSignal = lifecycle.signal;
      draw = mountDialog(body, lifecycle, {
        body: () => formTemplate(state, bindings),
        footer: () => formFooterTemplate(state, bindings),
      });
    },
    onSave(dialogPanel: HTMLElement) {
      panel = dialogPanel;
      // Die Farbe ist der geteilte Waehler; die Kachel oben malt jede Wahl mit.
      wireColorPicker(dialogPanel);
      dialogPanel.querySelector<HTMLInputElement>('#quick-link-color')?.addEventListener('change', (e) => {
        state.color = (e.target as HTMLInputElement).value;
        draw();
      });
    },
  });
}

// --------------------------------------------------------
// Übersicht der Kacheln
// --------------------------------------------------------

/**
 * Das Label des Griffs: Objekt und Position (wie im Einkauf). Es folgt der
 * Reihenfolge im Speicher; jeder Zug zeichnet es neu.
 */
function handleLabel(name: string, index: number, total: number): string {
  return `${t('shopping.reorderHandle', { name })}, ${t('shopping.reorderPosition', { index, total })}`;
}

/** What a row binds besides its tile. */
interface RowBindings {
  onEdit: (item: QuickLink) => void;
}

/**
 * D10 ZEILEN-ENDZONE (#2152): [Bearbeiten][Griff], der Griff ganz rechts.
 * Bis dahin stand er als `aria-hidden`-Span VOR dem Symbol - ein Ziehziel
 * ohne Tastaturweg: wer ohne Maus und Finger sortieren wollte, konnte es
 * nicht. Jetzt ein Button wie `.list-row__drag` im Einkauf, die Pfeiltasten
 * bei Fokus sind der Tastaturpfad. Eine Kachel allein hat keine Reihenfolge.
 * Der Bearbeiten-Knopf ist die Form von `rowActionHtml()` (utils/row-action.ts).
 */
function rowTemplate(s: QuickLink, index: number, total: number, b: RowBindings): TemplateResult {
  const color = s.color || TILE_FALLBACK_COLOR;
  return html`
    <li class="quick-link-manage-row" data-id="${s.id}" data-name="${s.name}">
      <span class="quick-link-face${faceInk(color)}" style="--quick-link-color:${color}" data-face>${face(s.icon_data, s.icon_name, s.name)}</span>
      <span class="quick-link-manage-row__body">
        <span class="quick-link-manage-row__name">${s.name}</span>
        <span class="quick-link-manage-row__host">${quickLinkHost(s.url)}</span>
      </span>
      ${s.visibility === 'private' ? icon('lock', 'quick-link-manage-row__private', t('quickLinks.privateBadge')) : nothing}
      ${s.can_edit
    ? html`<button type="button" class="row-action" aria-label="${t('quickLinks.editOne', { name: s.name })}" data-edit="${s.id}"
                   @click=${() => b.onEdit(s)}>${icon('pencil')}</button>`
    // EINE FREMDE KACHEL IST SICHTBAR, ABER NICHT BEARBEITBAR, und das steht
    // hier auch so da. Ein Knopf, den der Server mit 403 beantwortet, wäre die
    // schlechtere Auskunft als gar keiner.
    : html`<span class="quick-link-manage-row__locked">${t('quickLinks.notYours')}</span>`}${total > 1
    ? html`
      <button type="button" class="row-action list-row__drag quick-link-manage-row__handle" data-sortable-handle
              aria-label="${handleLabel(s.name, index, total)}" title="${t('shopping.reorderHandleHint')}">
        ${icon('grip-vertical', 'icon-md')}
      </button>`
    : nothing}
    </li>`;
}

/** What the manager binds besides its list. */
interface ManagerBindings extends RowBindings {
  onKeydown: (event: KeyboardEvent) => void;
  onAdd: () => void;
  onClose: () => void;
}

function managerTemplate(items: QuickLink[], b: ManagerBindings): TemplateResult {
  const list = items.length
    ? html`<ul class="quick-link-manage-list" id="quick-link-manage-list" @keydown=${b.onKeydown}>${repeat(items, (s) => s.id, (s, i) => rowTemplate(s, i + 1, items.length, b))}</ul>`
    : html`<p class="quick-link-manage-empty">${t('quickLinks.emptyManage')}</p>`;
  return html`
      ${list}
      <button type="button" class="btn btn--secondary quick-link-manage-add" id="quick-link-add" @click=${b.onAdd}>
        ${icon('plus')}
        <span>${t('quickLinks.add')}</span>
      </button>`;
}

function managerFooterTemplate(b: ManagerBindings): TemplateResult {
  return html`
        <button type="button" class="btn btn--secondary" id="quick-link-manage-close" @click=${b.onClose}>${t('common.close')}</button>`;
}

/** `items` in the order of `ids`; ids that are not there are skipped. */
function inOrder(items: QuickLink[], ids: number[]): QuickLink[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * Where the focus goes when the row `id` changed: its own edit button, or -
 * on a tile of someone else - its handle; a removed row hands the focus to the
 * row that took its place, then to the one before it, then to "Add". The user
 * keeps their place in the list instead of starting over at the dialog's top
 * (WAI-ARIA APG dialog pattern: focus returns to the element that invoked the
 * form, or to a logical successor when that element is gone).
 */
function focusFor(items: QuickLink[], index: number): FocusAfter {
  const item = items[Math.min(index, items.length - 1)];
  if (!item) return '#quick-link-add';
  const row = `.quick-link-manage-row[data-id="${item.id}"]`;
  if (item.can_edit) return `${row} [data-edit]`;
  return items.length > 1 ? `${row} [data-sortable-handle]` : '#quick-link-add';
}

/** The manager of one opening: its list in memory and the one way to draw it. */
interface ManagerState {
  items: QuickLink[];
  /** The order the server holds - where a refused move goes back to. */
  savedIds: number[];
  /** EIN ZUG ZUR ZEIT (Codex an #2177): the order being saved, else null. */
  inflight: number[] | null;
  /** The running order save; a list read after a form waits for it. */
  saving: Promise<void> | null;
}

function createManager(initial: QuickLink[], onChange: () => unknown): { open: (focus?: FocusAfter) => void } {
  const state: ManagerState = { items: initial, savedIds: initial.map((s) => s.id), inflight: null, saving: null };
  /** The one render path of the open manager dialog, set by `mount`. */
  let draw = () => {};

  /**
   * After a form: the list again from the server, then the manager once, with
   * the focus on the row the change came from (focusFor).
   */
  const afterForm: FormDone = async (result, wish) => {
    const before = state.items;
    await onChange();
    // Coming back is an open wish: another dialog or a route change while the
    // overview reloads ends it, and the manager stays closed.
    if (!wish) return;
    // ONE WRITER OF THE STATE AT A TIME: an order save that is still running
    // (a move, then "add" at once) answers first. Read before it, the list
    // shows the old order, and the save's late answer writes its ids over the
    // fresh list - a refused move later went back to a list without the new row.
    await state.saving?.catch(() => {});
    const items = await loadList(wish);
    if (!items) return;
    state.items = items;
    state.savedIds = items.map((s) => s.id);
    const index = 'saved' in result
      ? items.findIndex((s) => s.id === result.saved?.id)
      : before.findIndex((s) => s.id === result.removed);
    open(index >= 0 ? focusFor(items, index) : null);
  };

  // Die Reihenfolge gilt für den ganzen Haushalt, nicht pro Person: es
  // ist EINE Reihe, und zwei Mitglieder, die sie verschieden sortieren,
  // hätten zwei Wahrheiten über dieselben Kacheln. Wer eine eigene
  // Ordnung will, hat dafür die privaten Kacheln.
  const persistOrder = (): Promise<void> => {
    const run = saveOrder();
    state.saving = run;
    return run.finally(() => { if (state.saving === run) state.saving = null; });
  };
  const saveOrder = async () => {
    const ids = state.items.map((s) => s.id);
    state.inflight = ids;
    try {
      await api.put('/quick-links/order', { ids });
    } catch {
      toast(t('quickLinks.orderError'), 'danger');
      state.items = inOrder(state.items, state.savedIds);
      drawKeepingFocus(draw);
      return;
    } finally {
      state.inflight = null;
    }
    state.savedIds = ids;
    await onChange();
  };

  /** Moves the item at `from` to `to` in memory; false while a move is saving. */
  const move = (from: number, to: number): boolean => {
    if (state.inflight) return false;
    const items = [...state.items];
    const [moved] = items.splice(from, 1);
    items.splice(to, 0, moved);
    state.items = items;
    return true;
  };

  const bindings: ManagerBindings = {
    onEdit: (item) => openQuickLinkForm(item, afterForm),
    onAdd: () => openQuickLinkForm(null, afterForm),
    onClose: () => closeModal({ force: true }),
    // Der Tastaturpfad am Griff (#2152): Pfeil hoch/runter verschiebt die
    // Zeile um einen Platz im Speicher, `repeat()` zieht ihren Knoten nach,
    // der Fokus bleibt auf dem Griff.
    onKeydown: (event) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      const handle = (event.target as Element | null)?.closest?.<HTMLElement>('[data-sortable-handle]');
      if (!handle) return;
      event.preventDefault();
      const row = handle.closest<HTMLElement>('.quick-link-manage-row');
      const from = state.items.findIndex((s) => String(s.id) === row?.dataset.id);
      const to = event.key === 'ArrowUp' ? from - 1 : from + 1;
      if (!row || from < 0 || to < 0 || to >= state.items.length) return;
      if (!move(from, to)) return;
      drawKeepingFocus(draw);
      persistOrder();
    },
  };

  /** Das Ziehen: SortableJS reports the move, memory follows, `repeat()` moves the row. */
  const wireSortable = (list: HTMLElement) => {
    manageSortables.clear();
    manageSortables.add(list, {
      handle: '[data-sortable-handle]',
      draggable: '.quick-link-manage-row',
      // The rows are lit's: SortableJS puts the dragged row back before it
      // reports the move (utils/sortable.ts), and the draw moves it. A drop
      // while a move is saving draws the order in memory (one move at a time).
      rendererOwned: true,
      onEnd: (evt: { oldIndex: number, newIndex: number }) => {
        const moved = move(evt.oldIndex, evt.newIndex);
        drawKeepingFocus(draw);
        if (moved) persistOrder();
      },
    }).catch(() => { /* ohne SortableJS bleibt der Tastaturpfad */ });
  };

  /** A manager dialog drawn from `state.items`; later changes draw into it. */
  const open = (focus: FocusAfter = null) => {
    openModal({
      title: t('quickLinks.manageTitle'),
      size: 'sm',
      ...(focus ? { initialFocus: focus } : {}),
      onClose: () => manageSortables.clear(),
      mount(body: HTMLElement, lifecycle: DialogLifecycle) {
        draw = mountDialog(body, lifecycle, {
          body: () => managerTemplate(state.items, bindings),
          footer: () => managerFooterTemplate(bindings),
        });
      },
      onSave(panel: HTMLElement) {
        const list = panel.querySelector<HTMLElement>('#quick-link-manage-list');
        if (list) wireSortable(list);
      },
    });
  };

  return { open };
}

/**
 * The list of quick links for an open wish; null when the wish ended or the
 * list could not be loaded (then with a toast).
 */
async function loadList(wish: AbortSignal): Promise<QuickLink[] | null> {
  try {
    const items: QuickLink[] = (await api.get('/quick-links', { signal: wish }))?.data ?? [];
    return wish.aborted ? null : items;
  } catch {
    if (!wish.aborted) toast(t('quickLinks.loadError'), 'danger');
    return null;
  }
}

/**
 * Öffnet die Verwaltung.
 * @param opts.onChange  nach jeder Änderung (Übersicht neu laden)
 */
export async function openQuickLinksManager({ onChange = () => {} }: { onChange?: () => unknown } = {}): Promise<void> {
  // Kommt die Liste erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht die Verwaltung nicht mehr auf (#1997).
  // The wish is also the request's signal: a newer wish cancels the older list.
  const items = await loadList(beginModalOpen());
  if (items) createManager(items, onChange).open();
}
