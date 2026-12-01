/**
 * Modul: Schnellzugriffe verwalten (#469)
 * Zweck: Der Dialog hinter der Kachelreihe auf der Übersicht - anlegen, ändern,
 *        sortieren, löschen.
 * Abhängigkeiten: /api.js, /components/modal.js, /utils/quick-link-url.js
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
 * draws only from it (`render`). A reorder changes the list in memory and
 * moves the one row; the order is never read back from the DOM. After a form
 * the list comes from the server again - the server decides visibility and
 * edit rights, a second rule here would be the second truth the header above
 * warns about - and the manager is drawn once, with the focus on the row the
 * change came from. Until P1 every change reopened the manager through a
 * recursive `openQuickLinksManager()` that captured its open context only
 * after the save (a save ending on another page opened the manager there).
 * The dialog slot is shared with the form (the modal layer does not stack),
 * so after a form the manager is a new dialog either way.
 *
 * LIFECYCLE: the dialog signal of components/modal.js (E4). The first list is
 * an open wish (`beginModalOpen()`, also the request's signal); a form hands
 * back only while its own dialog signal stands; the return to the manager is a
 * new open wish that a route change or any other dialog ends. No token
 * (`captureOpenContext`/`isModalContextCurrent`) any more - the lint rule
 * MODAL-TOKEN keeps it that way.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { rowActionHtml } from '/utils/row-action.js';
import { USER_COLOR_DEFAULT } from '/utils/color.js';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.js';
import { prefersInkText } from '/utils/contrast.js';
import { openModal, closeModal, captureModalContext, isOwnModalOpen, beginModalOpen, confirmOverModal, reportFieldError, btnError, dialogInitialFocus } from '/components/modal.js';
import { normalizeQuickLinkUrl, quickLinkHost } from '/utils/quick-link-url.js';
import { iconElement } from '/utils/lucide-icons.js';
import { sortableSet, restoreOrder } from '/utils/sortable.js';
import { errorSentence, isGone, isAlreadyDeleted } from '/utils/friendly-error.js';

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

/** What `content` and `onSave` get from openModal(). */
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
 * (utils/color-picker.js, Critique R24 E6): dieselben Familientoene, aus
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
  const { pickCroppedImage } = await import('/utils/avatar-crop.js');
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
 * kommt aus utils/friendly-error.js. */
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
// Formular für eine Kachel
// --------------------------------------------------------

interface FormState {
  name: string;
  url: string;
  iconData: string | null;
  iconName: string | null;
  color: string;
  visibility: string;
}

function formHtml(state: FormState, isEdit: boolean): string {
  return `
    <div class="quick-link-form">
      <div class="quick-link-form__face">
        <button type="button" class="quick-link-face quick-link-face--lg${faceInk(state.color)}" id="quick-link-icon-trigger"
                style="--quick-link-color:${esc(state.color)}"
                aria-label="${esc(t('quickLinks.iconChoose'))}"></button>
        <div class="quick-link-form__face-actions">
          <button type="button" class="btn btn--secondary btn--sm" id="quick-link-icon-symbol">
            ${esc(t('quickLinks.iconSymbol'))}
          </button>
          <button type="button" class="btn btn--secondary btn--sm" id="quick-link-icon-pick">
            ${esc(t('quickLinks.iconPick'))}
          </button>
          <button type="button" class="btn btn--ghost btn--sm" id="quick-link-icon-clear"
                  ${state.iconData || state.iconName ? '' : 'hidden'}>
            ${esc(t('quickLinks.iconClear'))}
          </button>
        </div>
        <p class="form-hint">${esc(t('quickLinks.iconHint'))}</p>
        <input type="file" id="quick-link-icon-file" accept="image/png,image/jpeg,image/webp" hidden>
      </div>

      <div class="form-group">
        <label class="form-label" for="quick-link-name">${esc(t('quickLinks.nameLabel'))}</label>
        <input type="text" class="form-input" id="quick-link-name" maxlength="100"
               value="${esc(state.name)}" placeholder="${esc(t('quickLinks.namePlaceholder'))}">
      </div>

      <div class="form-group">
        <label class="form-label" for="quick-link-url">${esc(t('quickLinks.urlLabel'))}</label>
        <input type="text" class="form-input" id="quick-link-url" inputmode="url"
               value="${esc(state.url)}" placeholder="${esc(t('quickLinks.urlPlaceholder'))}">
        <p class="form-hint">${esc(t('quickLinks.urlHint'))}</p>
      </div>

      <div class="form-group">
        <span class="form-label" id="quick-link-color-label">${esc(t('quickLinks.colorLabel'))}</span>
        ${colorPickerHtml({ id: 'quick-link-color', value: state.color, labelledBy: 'quick-link-color-label' })}
      </div>

      <div class="form-group">
        <label class="form-label" for="quick-link-visibility">${esc(t('quickLinks.visibilityLabel'))}</label>
        <select class="form-input" id="quick-link-visibility">
          <option value="all" ${state.visibility === 'all' ? 'selected' : ''}>${esc(t('quickLinks.visibilityAll'))}</option>
          <option value="private" ${state.visibility === 'private' ? 'selected' : ''}>${esc(t('quickLinks.visibilityPrivate'))}</option>
        </select>
        <p class="form-hint">${esc(t('quickLinks.visibilityHint'))}</p>
      </div>
    </div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      ${isEdit
    ? `<button type="button" class="btn btn--danger-outline" id="quick-link-delete">${esc(t('common.delete'))}</button>`
    : ''}
      <button type="button" class="btn btn--secondary" id="quick-link-cancel">${esc(t('common.cancel'))}</button>
      <button type="button" class="btn btn--primary" id="quick-link-save">${esc(isEdit ? t('common.save') : t('common.add'))}</button>
    </div>`;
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
  };

  openModal({
    title: isEdit ? t('quickLinks.editTitle') : t('quickLinks.addTitle'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4).
    initialFocus: dialogInitialFocus(isEdit),
    size: 'sm',
    content: formHtml(state, isEdit),
    onSave(panel: HTMLElement, { signal }: DialogLifecycle) {
      const face = panel.querySelector<HTMLButtonElement>('#quick-link-icon-trigger')!;
      const fileInput = panel.querySelector<HTMLInputElement>('#quick-link-icon-file')!;
      const clearBtn = panel.querySelector<HTMLButtonElement>('#quick-link-icon-clear')!;
      const nameInput = panel.querySelector<HTMLInputElement>('#quick-link-name')!;

      const repaintFace = () => {
        face.style.setProperty('--quick-link-color', state.color);
        face.classList.toggle('quick-link-face--ink', prefersInkText(state.color));
        face.replaceChildren(faceInner(state.iconData, state.iconName, state.name));
        clearBtn.hidden = !state.iconData && !state.iconName;
      };

      repaintFace();

      // Der Buchstabe folgt dem Namen beim Tippen: die Vorschau ist die Kachel,
      // die gleich auf der Übersicht steht, und nicht ihr Platzhalter.
      nameInput.addEventListener('input', () => {
        state.name = nameInput.value;
        if (!state.iconData && !state.iconName) repaintFace();
      });

      /* DAS GESICHT SELBST FUEHRT ZUM SYMBOL, NICHT ZUM DATEIDIALOG.
       *
       * Vorher war es der Bild-Upload, weil es nur den gab. Jetzt gibt es zwei
       * Wege, und der Griff auf die Vorschau soll den nehmen, der nichts
       * kostet: kein Dateibrowser, kein Zuschnitt, kein Bild, das irgendwo
       * gesucht werden muss. Wer ein eigenes Bild will, sagt das ausdrücklich. */
      const openSymbolPicker = async (event: Event) => {
        const trigger = event.currentTarget as HTMLElement;
        const { openIconPicker } = await import('/components/icon-picker.js');
        const chosen = await openIconPicker(state.iconName, { owner: trigger });
        if (chosen === undefined) return;
        state.iconName = chosen;
        // Ein gewähltes Symbol setzt das Bild ab: sonst gewänne das Bild in
        // der Anzeige (siehe faceInner), und die Wahl bliebe folgenlos.
        if (chosen) state.iconData = null;
        repaintFace();
      };

      [face, panel.querySelector('#quick-link-icon-symbol')].forEach((el) => {
        el?.addEventListener('click', openSymbolPicker);
      });

      panel.querySelector('#quick-link-icon-pick')?.addEventListener('click', () => fileInput.click());

      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        try {
          const data = await readIconAsDataUrl(file);
          if (data === undefined) return;
          state.iconData = data;
          // Umgekehrt genauso: ein hochgeladenes Bild ersetzt das Symbol,
          // statt es unsichtbar in der Zeile stehen zu lassen.
          state.iconName = null;
          repaintFace();
        } catch (err) {
          // Die Pruefung des Bildes sagt ihren eigenen Satz (ImageProblem);
          // jeder andere Wurf den allgemeinen, nie seinen eigenen Text (#1909).
          const problem = err as { name?: string, sentence?: string } | null;
          toast(problem?.name === 'ImageProblem' && problem.sentence ? problem.sentence : t('common.errorGeneric'), 'danger');
        }
      });

      clearBtn.addEventListener('click', () => {
        state.iconData = null;
        state.iconName = null;
        repaintFace();
      });

      // Die Farbe ist der geteilte Waehler; die Kachel oben malt jede Wahl mit.
      wireColorPicker(panel);
      panel.querySelector<HTMLInputElement>('#quick-link-color')?.addEventListener('change', (e) => {
        state.color = (e.target as HTMLInputElement).value;
        repaintFace();
      });

      panel.querySelector('#quick-link-cancel')?.addEventListener('click', () => closeModal());

      panel.querySelector('#quick-link-delete')?.addEventListener('click', async () => {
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
      });

      const saveBtn = panel.querySelector<HTMLButtonElement>('#quick-link-save')!;
      saveBtn.addEventListener('click', async () => {
        const urlInput = panel.querySelector<HTMLInputElement>('#quick-link-url')!;
        const name = nameInput.value.trim();
        const rawUrl = urlInput.value.trim();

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

        const label = saveBtn.textContent;
        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
        // Anfrage aufgegangen ist (#1997).
        const modalContext = captureModalContext();
        // Still the form the user is looking at: not closed, replaced or left
        // with its page (its signal), and not parked under a question such as
        // "Discard changes?" (#1997) - only then does the manager come back.
        const stillOpen = () => !signal.aborted && isOwnModalOpen(modalContext);
        saveBtn.disabled = true;
        saveBtn.textContent = '…';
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
          saveBtn.disabled = false;
          saveBtn.textContent = label;
        }
      });
    },
  });
}

// --------------------------------------------------------
// Übersicht der Kacheln
// --------------------------------------------------------

/**
 * Hängt die Gesichter in die eben gezeichneten Zeilen.
 *
 * DIE ZEILEN SIND MARKUP, DAS GESICHT IST DOM - deshalb der Nachlauf. Die
 * Liste als Zeichenkette zu bauen ist hier die richtige Form (sie ist statisch
 * und wird am Stück ersetzt); das Symbol darin kommt aber als fertiges `<svg>`
 * aus dem Vorrat und nicht als Markup, das erneut geparst werden müsste. Die
 * Zeile trägt ihre Angaben so lange in `data-`-Attributen mit sich.
 */
function paintFaces(scope: ParentNode, items: QuickLink[]): void {
  const byId = new Map(items.map((s) => [String(s.id), s]));
  scope.querySelectorAll<HTMLElement>('.quick-link-manage-row [data-face]').forEach((face) => {
    const item = byId.get(face.closest<HTMLElement>('.quick-link-manage-row')?.dataset.id ?? '');
    if (item) face.replaceChildren(faceInner(item.icon_data, item.icon_name, item.name));
  });
}

/**
 * Das Label des Griffs: Objekt und Position (wie im Einkauf). Nach einem
 * Schritt per Pfeiltaste zieht `refreshHandleLabels` es nach.
 */
function handleLabel(name: string, index: number, total: number): string {
  return `${t('shopping.reorderHandle', { name })}, ${t('shopping.reorderPosition', { index, total })}`;
}

/**
 * D10 ZEILEN-ENDZONE (#2152): [Bearbeiten][Griff], der Griff ganz rechts.
 * Bis dahin stand er als `aria-hidden`-Span VOR dem Symbol - ein Ziehziel
 * ohne Tastaturweg: wer ohne Maus und Finger sortieren wollte, konnte es
 * nicht. Jetzt ein Button wie `.list-row__drag` im Einkauf, die Pfeiltasten
 * bei Fokus sind der Tastaturpfad. Eine Kachel allein hat keine Reihenfolge.
 */
function handleHtml(name: string, index: number, total: number): string {
  return `
      <button type="button" class="row-action list-row__drag quick-link-manage-row__handle" data-sortable-handle
              aria-label="${esc(handleLabel(name, index, total))}" title="${esc(t('shopping.reorderHandleHint'))}">
        <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
      </button>`;
}

function listRowHtml(s: QuickLink, canEdit: boolean | undefined, index = 1, total = 1): string {
  const host = quickLinkHost(s.url);
  return `
    <li class="quick-link-manage-row" data-id="${s.id}" data-name="${esc(s.name)}">
      <span class="quick-link-face${faceInk(s.color || TILE_FALLBACK_COLOR)}" style="--quick-link-color:${esc(s.color || TILE_FALLBACK_COLOR)}" data-face></span>
      <span class="quick-link-manage-row__body">
        <span class="quick-link-manage-row__name">${esc(s.name)}</span>
        <span class="quick-link-manage-row__host">${esc(host)}</span>
      </span>
      ${s.visibility === 'private'
    ? `<i data-lucide="lock" class="quick-link-manage-row__private" aria-label="${esc(t('quickLinks.privateBadge'))}"></i>`
    : ''}
      ${canEdit
    ? rowActionHtml({ icon: 'pencil', label: t('quickLinks.editOne', { name: s.name }), attrs: { 'data-edit': s.id } })
    // EINE FREMDE KACHEL IST SICHTBAR, ABER NICHT BEARBEITBAR, und das steht
    // hier auch so da. Ein Knopf, den der Server mit 403 beantwortet, wäre die
    // schlechtere Auskunft als gar keiner.
    : `<span class="quick-link-manage-row__locked">${esc(t('quickLinks.notYours'))}</span>`}${total > 1 ? handleHtml(s.name, index, total) : ''}
    </li>`;
}

function managerHtml(items: QuickLink[]): string {
  const body = items.length
    ? `<ul class="quick-link-manage-list" id="quick-link-manage-list">${items.map((s, i) => listRowHtml(s, s.can_edit, i + 1, items.length)).join('')}</ul>`
    : `<p class="quick-link-manage-empty">${esc(t('quickLinks.emptyManage'))}</p>`;
  return `
      ${body}
      <button type="button" class="btn btn--secondary quick-link-manage-add" id="quick-link-add">
        <i data-lucide="plus" aria-hidden="true"></i>
        <span>${esc(t('quickLinks.add'))}</span>
      </button>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" id="quick-link-manage-close">${esc(t('common.close'))}</button>
      </div>`;
}

/** The labels follow the order in memory, not the DOM. */
function refreshHandleLabels(list: HTMLElement, items: QuickLink[]): void {
  const position = new Map(items.map((item, i) => [String(item.id), i]));
  list.querySelectorAll<HTMLElement>('.quick-link-manage-row').forEach((row) => {
    const i = position.get(row.dataset.id ?? '');
    if (i === undefined) return;
    row.querySelector('[data-sortable-handle]')?.setAttribute('aria-label', handleLabel(items[i].name, i + 1, items.length));
  });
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

function createManager(initial: QuickLink[], onChange: () => unknown): { render: (focus?: FocusAfter) => void } {
  const state: ManagerState = { items: initial, savedIds: initial.map((s) => s.id), inflight: null, saving: null };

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
    render(index >= 0 ? focusFor(items, index) : null);
  };

  /** Der Tastaturpfad am Griff (#2152) und das Ziehen: one move, one save. */
  const wireOrder = (list: HTMLElement) => {
    const persistOrder = (): Promise<void> => {
      const run = saveOrder();
      state.saving = run;
      return run.finally(() => { if (state.saving === run) state.saving = null; });
    };
    const saveOrder = async () => {
      // Die Reihenfolge gilt für den ganzen Haushalt, nicht pro Person: es
      // ist EINE Reihe, und zwei Mitglieder, die sie verschieden sortieren,
      // hätten zwei Wahrheiten über dieselben Kacheln. Wer eine eigene
      // Ordnung will, hat dafür die privaten Kacheln.
      const ids = state.items.map((s) => s.id);
      state.inflight = ids;
      refreshHandleLabels(list, state.items);
      try {
        await api.put('/quick-links/order', { ids });
      } catch {
        toast(t('quickLinks.orderError'), 'danger');
        state.items = inOrder(state.items, state.savedIds);
        restoreOrder(list, state.savedIds, (li: HTMLElement) => li.dataset.id ?? '');
        refreshHandleLabels(list, state.items);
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

    // Pfeil hoch/runter verschiebt die Zeile um einen Platz, der Fokus bleibt
    // auf dem Griff - die Zeile wird verschoben, nicht neu gezeichnet.
    list.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      const handle = (event.target as Element | null)?.closest?.<HTMLElement>('[data-sortable-handle]');
      if (!handle) return;
      event.preventDefault();
      const row = handle.closest<HTMLElement>('.quick-link-manage-row');
      const from = state.items.findIndex((s) => String(s.id) === row?.dataset.id);
      const to = event.key === 'ArrowUp' ? from - 1 : from + 1;
      if (!row || from < 0 || to < 0 || to >= state.items.length) return;
      if (!move(from, to)) return;
      const sibling = event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
      if (event.key === 'ArrowUp') list.insertBefore(row, sibling);
      else list.insertBefore(sibling as Node, row);
      handle.focus();
      persistOrder();
    });
    manageSortables.clear();
    manageSortables.add(list, {
      handle: '[data-sortable-handle]',
      draggable: '.quick-link-manage-row',
      // SortableJS has moved the row already; memory follows the move it
      // reports. A drop while a move is saving goes back (one move at a time).
      onEnd: (evt: { oldIndex: number, newIndex: number }) => {
        if (move(evt.oldIndex, evt.newIndex)) {
          persistOrder();
          return;
        }
        restoreOrder(list, state.items.map((s) => s.id), (li: HTMLElement) => li.dataset.id ?? '');
        refreshHandleLabels(list, state.items);
      },
    }).catch(() => { /* ohne SortableJS bleibt der Tastaturpfad */ });
  };

  /** The one render path: the whole manager from `state.items`. */
  const render = (focus: FocusAfter = null) => {
    openModal({
      title: t('quickLinks.manageTitle'),
      size: 'sm',
      ...(focus ? { initialFocus: focus } : {}),
      onClose: () => manageSortables.clear(),
      content: managerHtml(state.items),
      onSave(panel: HTMLElement) {
        paintFaces(panel, state.items);
        panel.querySelector('#quick-link-manage-close')?.addEventListener('click', () => closeModal({ force: true }));
        panel.querySelector('#quick-link-add')?.addEventListener('click', () => openQuickLinkForm(null, afterForm));
        panel.querySelectorAll<HTMLElement>('[data-edit]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const s = state.items.find((x) => String(x.id) === btn.dataset.edit);
            if (s) openQuickLinkForm(s, afterForm);
          });
        });
        const list = panel.querySelector<HTMLElement>('#quick-link-manage-list');
        if (list) wireOrder(list);
      },
    });
  };

  return { render };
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
  if (items) createManager(items, onChange).render();
}

// #1997: das Formular einer Kachel, bis in seinen Speichern-Weg.
export const __test = { openQuickLinkForm, listRowHtml };
