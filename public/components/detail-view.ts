/**
 * Modul: Geteilte Detail-/Vorschauansicht
 * Zweck: Eine bestehende Entität ansehen, ohne im Formular zu landen. Antippen
 *        öffnet eine reine Leseansicht ohne ein einziges Eingabefeld - damit
 *        kann die Bildschirmtastatur strukturell nicht aufgehen. „Bearbeiten"
 *        im Kopf ist eine benannte Absicht und mountet das Formular erst dann.
 * Abhängigkeiten: modal.js (Sheet-Präsentation, Fußzeilen-Umzug, Dirty-Basis),
 *                 i18n.js (t), detail-view.css
 *
 * API:
 *   openDetailView({ title, accentColor, head, anchor, pane, sections, actions, edit, size, onClose })
 *   closeDetailView({ force, fokus }) → Promise<void>
 *
 * Drei Präsentationen, eine Aufrufer-API: mit `pane` (die Detailspalte aus
 * Liste + Detail, utils/master-detail.ts) steht die Ansicht in der Spalte;
 * sonst ab 768px UND mit Anker als verankertes Popover am Auslöser, sonst als
 * Bottom-Sheet über openModal(). Der Inhalt kommt in allen drei Fällen aus
 * demselben Renderer.
 */

import { t } from '/i18n.js';
import {
  openModal, closeModal, mountFooter, refreshDirtySnapshot, forgetRestore,
  focusFirstField, updateHeaderAction, rememberFocus, restoreFocusAfterClose,
  dockNextModal,
} from '/components/modal.js';
import { pushOverlay, dropOverlay } from '/utils/overlay-history.ts';
import { durationToken } from '/utils/motion-tokens.ts';
import { detailPaneHeaderEl } from '/utils/master-detail.ts';
import { getReadableTextColor, AVATAR_FALLBACK_COLOR } from '/utils/color.ts';
import { initials } from '/utils/initials.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';

// Ab dieser Breite ist ein Popover am Auslöser die bessere Präsentation: Der
// Auslöser bleibt sichtbar, der Weg ist kurz. Darunter deckt ein 320px-Kärtchen
// den halben Bildschirm ab, ohne die Verankerung lesbar zu machen - dort ist
// das Sheet vom unteren Rand die Bewegung, die der Rest der App ohnehin macht.
const POPOVER_MIN_WIDTH = 768;

// Abstand des Popovers zum Auslöser und zum Viewport-Rand.
const POPOVER_GAP = 8;
const POPOVER_MARGIN = 8;

/** Schliesst DIESE Ansicht: das Blatt, das Popover oder das Abmelden der Spalte. */
export type DetailClose = (options?: { force?: boolean; fokus?: boolean }) => Promise<unknown>;

/** Was ein Knopf der Leseansicht seinem Handler mitgibt. */
interface DetailActionContext {
  close: DetailClose;
  button: HTMLButtonElement;
}

/** Eine Metazeile, siehe detailRowEl. `hidden` nimmt sie aus der Ansicht. */
export interface DetailRow {
  icon?: string;
  label?: string;
  value?: string | null;
  node?: HTMLElement | null;
  multiline?: boolean;
  hidden?: boolean;
  action?: DetailRowAction | DetailRowAction[] | null;
}

/** Eine Folgeaktion am Ende einer Zeile. */
interface DetailRowAction {
  id?: string;
  label: string;
  icon?: string;
  onClick: (context: { button: HTMLButtonElement }) => unknown;
}

/** Eine benannte Gruppe von Metazeilen, siehe detailGroupEl. */
export interface DetailGroup {
  group?: string;
  rows: DetailEntry<DetailRow>[];
  hidden?: boolean;
}

/** Ein Eintrag einer Liste, in der `bedingung && {…}` stehen darf. */
type DetailEntry<T> = T | null | undefined | false | '' | 0;

export type DetailSection = DetailEntry<DetailRow | DetailGroup>;

/** Eine Person im Kopf der Leseansicht. */
interface DetailPerson {
  display_name?: string | null;
  color?: string | null;
  avatar_data?: string | null;
}

/** Der Kopf ueber den Zeilen, siehe detailHeadEl. */
export interface DetailHead {
  media?: HTMLElement | null;
  dot?: string | null;
  subtitle?: string | null;
  subtitleLabel?: string;
  facts?: DetailEntry<string>[];
  people?: DetailPerson[];
  peopleLabel?: string;
}

/** Eine Objektaktion der Fusszeile, siehe detailFooterEl. */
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

/** Die Optionen von openDetailView; was jede bedeutet, steht dort. */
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
interface SheetState {
  mode: 'detail' | 'switching' | 'form';
  detailPane: HTMLElement | null;
  formPane: HTMLElement | null;
  detailFooter: HTMLElement | null;
  formFooter: HTMLElement | null;
  primaryEdit: boolean;
  formCancel?: HTMLElement | null;
}

/** Was updateHeaderAction am Kopfknopf umstellt; das Muster dort nennt nur `hidden` einen Typ. */
type HeaderActionPatch = { label?: string; onClick?: () => unknown; hidden?: boolean };

type ApplySections = (sections: DetailSection[]) => void;

interface ActivePopover {
  el: HTMLElement;
  anchor: HTMLElement;
  merker: ReturnType<typeof rememberFocus>;
  onClose?: () => unknown;
  overlayToken: number;
  teardown: () => void;
}

let activePopover: ActivePopover | null = null;

// Jede geöffnete Ansicht bekommt eine Nummer; nur die zuletzt geöffnete nimmt
// nachgereichte Zeilen an. Sonst schriebe eine verspätete Serverantwort in die
// Ansicht, die der Nutzer inzwischen geöffnet hat.
let viewSeq = 0;
let activeViewToken = 0;

// Das offene Blatt und WESSEN Leseansicht es zeigt (`opts.key`, z.B.
// `contact:42`). Wird dieselbe Auswahl in die Detailspalte befoerdert
// (Fenster breiter, utils/master-detail.ts), geht genau dieses Blatt zu -
// sonst stuende das Detail doppelt da, und das Overlay blockierte die Spalte.
// Der Schluessel ist die Grenze: ein Blatt eines anderen Eintrags oder eines
// fremden Moduls bleibt stehen.
let activeSheet: { token: number; key: string | null } | null = null;

function reduceMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function renderIcons(el: Element) {
  if (window.lucide) window.lucide.createIcons({ el });
}

// --------------------------------------------------------
// Renderer
// --------------------------------------------------------

/**
 * Eine Metazeile: Icon links, darüber/daneben das Label, darunter der Wert.
 *
 * `value` wird als Text gesetzt, nie als Markup - dafür braucht der Aufrufer
 * keine Escaping-Disziplin. Wer mehr als Text braucht (Chips, Badges, Bild),
 * übergibt ein fertiges Element als `node`; dieser Pfad hängt den Knoten
 * ungeprüft ein, die Garantie gilt dort also nur so weit, wie der Aufrufer ihn
 * selbst über createElement/textContent gebaut hat.
 *
 * FOLGEAKTION (`action`): ein leiser Knopf am Ende der Zeile, der mit genau
 * diesem Wert weiterarbeitet - „In Maps oeffnen" an der Ort-Zeile, wie Apple
 * Kalender ihn fuehrt. Er gehoert zur Zeile, nicht in die Fusszeile: dort
 * stand er als dritte Aktion und brach den Fuss auf drei Reihen (A2 P3). Der
 * Wert bleibt reiner Text - die Aktion ist ausdruecklich, kein Link auf
 * Freitext wie „Zoom" (#1110).
 *
 * @param {{icon?: string, label: string, value?: string, node?: HTMLElement, multiline?: boolean,
 *   action?: {id?: string, label: string, icon?: string, onClick: Function} | Array}} row
 *   Eine Zeile darf auch mehrere tragen (Karte und Kopieren am Ort, #2535).
 * @returns {HTMLElement|null}
 */
export function detailRowEl({ icon, label, value, node, multiline = false, action = null }: DetailRow = {}): HTMLElement | null {
  const hasContent = node instanceof HTMLElement || (typeof value === 'string' && value.trim().length > 0);
  if (!hasContent) return null;

  const row = document.createElement('div');
  // `--text`: der Wert ist reiner Text (kein Knoten mit Chips, Liste, Bild) -
  // nur solche Zeilen duerfen in der Info-Listen-Form nebeneinander stehen.
  row.className = ['detail-row', multiline && 'detail-row--multiline', !(node instanceof HTMLElement) && 'detail-row--text']
    .filter(Boolean).join(' ');

  if (icon) {
    const i = document.createElement('i');
    i.className = 'detail-row__icon';
    i.dataset.lucide = icon;
    i.setAttribute('aria-hidden', 'true');
    row.appendChild(i);
  }

  const text = document.createElement('div');
  text.className = 'detail-row__text';

  if (label) {
    const lab = document.createElement('span');
    lab.className = 'detail-row__label';
    lab.textContent = label;
    text.appendChild(lab);
  }

  if (node instanceof HTMLElement) {
    node.classList.add('detail-row__value');
    text.appendChild(node);
  } else {
    const val = document.createElement('span');
    val.className = 'detail-row__value';
    val.textContent = value!;
    text.appendChild(val);
  }

  row.appendChild(text);

  for (const entry of [action ?? []].flat()) {
    if (typeof entry.onClick !== 'function') continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn--ghost btn--sm detail-row__action';
    if (entry.id) btn.id = entry.id;
    if (entry.icon) {
      const i = document.createElement('i');
      i.className = 'icon-sm';
      i.dataset.lucide = entry.icon;
      i.setAttribute('aria-hidden', 'true');
      btn.appendChild(i);
    }
    btn.append(document.createTextNode(entry.label ?? ''));
    btn.addEventListener('click', () => entry.onClick({ button: btn }));
    row.appendChild(btn);
  }
  return row;
}

/**
 * Die Sichtbarkeitszeile für das all/assignees/private-Modell, das Kalender und
 * Aufgaben teilen: „Alle" ist der Normalfall und schweigt, alles andere benennt
 * sich.
 *
 * Bewusst NICHT allgemeingültig: Dokumente (family/restricted/private plus
 * Mitgliederliste), Budget (shared/private als Boolean) und Gesundheit (eigener
 * i18n-Namespace je Bereich) haben je ein anderes Modell. Ein drittes Modul mit
 * abweichendem Modell baut seine Zeile über detailRowEl selbst, statt diese
 * Funktion um Sonderfälle zu erweitern.
 *
 * @param {string|null|undefined} visibility - 'all' | 'assignees' | 'private'
 * @returns {{icon: string, label: string, value: string}}
 */
export function visibilityRow(visibility: string | null | undefined) {
  const restricted = visibility && visibility !== 'all';
  return {
    icon: visibility === 'private' ? 'lock' : 'users',
    label: t('common.visibility.label'),
    value: restricted
      ? (visibility === 'private' ? t('common.visibility.private') : t('common.visibility.assignees'))
      : '',
  };
}

/**
 * Die Zeile „Zugewiesen". Das Icon folgt der Anzahl (eine Person vs. mehrere),
 * und genau diese Kopplung stand in beiden Modulen wortgleich.
 *
 * @param {Array<{display_name?: string}>} users
 * @param {string} label            - modul-eigene Beschriftung
 * @param {string} [fallbackName]   - Anzeigename, wenn keine Nutzer verknüpft
 *                                    sind (der Kalender führt freie Namen)
 * @returns {{icon: string, label: string, value: string}}
 */
export function assignedRow(users: Array<{ display_name?: string | null }> | null | undefined, label: string, fallbackName = '') {
  const names = (users ?? []).map((u) => u.display_name).filter(Boolean);
  return {
    icon: names.length > 1 ? 'users' : 'user',
    label,
    value: names.length ? names.join(', ') : fallbackName,
  };
}

/**
 * DER KOPF DER LESEANSICHT (Critique R18, 2026-10-07).
 *
 * Termin, Aufgabe und Geburtstag oeffneten als Liste von Schluessel-Wert-
 * Zeilen: WANN stand in derselben Groesse wie "Sichtbarkeit", die Personen als
 * Kommatext, darueber eine frei stehende 2px-Farblinie. Die Kontakte hatten
 * die Antwort schon (Monogramm und Schnellaktionen ueber den Zeilen,
 * contacts.js `contactCardEl`) - als Karte, die das Modul nach dem Oeffnen
 * selbst in den Baum haengt. Dieser Kopf ist dasselbe Muster als Teil der
 * API: was eine Entitaet AUSMACHT, steht ueber den Zeilen, die sie beschreiben.
 *
 * Der TITEL bleibt, wo er ist (Kopfzeile des Blatts, des Popovers, der
 * Spalte) - der Kopf wiederholt ihn nicht. Er traegt, jeweils optional:
 *   - `media`    ein grosses Bild oder Monogramm (Geburtstag)
 *   - `dot`      einen Farbpunkt vor der Unterzeile (Kalenderfarbe); er loest
 *                den Farbstreifen ab, der ohne Bezug ueber dem Blatt hing
 *   - `subtitle` die eine Angabe, nach der man die Ansicht oeffnet, in Worten
 *                ("Heute, 20:00 - 22:00", "Heute faellig"); `subtitleLabel`
 *                nennt sie Screenreadern beim Namen ("Wann"), wie es die
 *                Zeile tat, die sie abloest
 *   - `facts`    hoechstens zwei Kennzahlen ("wird 41", "in 26 Tagen")
 *   - `people`   Personen als Avatar mit Namen statt als Kommatext
 *
 * Alles entsteht ueber die DOM-API (textContent, Attribute) - wie der Rest
 * dieser Komponente, kein Markup-String. Ohne einen einzigen Teil entsteht
 * kein Kopf.
 *
 * @param {{media?: HTMLElement, dot?: string, subtitle?: string, subtitleLabel?: string, facts?: string[],
 *   people?: Array<{display_name?: string, color?: string, avatar_data?: string}>, peopleLabel?: string}} [head]
 * @returns {HTMLElement|null}
 */
export function detailHeadEl(head?: DetailHead | null): HTMLElement | null {
  if (!head) return null;
  const subtitle = typeof head.subtitle === 'string' ? head.subtitle.trim() : '';
  const facts = (head.facts ?? []).filter((fact) => typeof fact === 'string' && fact.trim()).slice(0, 2);
  const people = (head.people ?? []).filter((person) => person?.display_name);
  const media = head.media instanceof HTMLElement ? head.media : null;
  if (!subtitle && !facts.length && !people.length && !media) return null;

  const el = document.createElement('div');
  el.className = media ? 'detail-head detail-head--media' : 'detail-head';

  if (media) {
    const frame = document.createElement('div');
    frame.className = 'detail-head__media';
    frame.appendChild(media);
    el.appendChild(frame);
  }

  if (subtitle) {
    const line = document.createElement('p');
    line.className = 'detail-head__subtitle';
    if (head.dot) {
      const dot = document.createElement('span');
      dot.className = 'detail-head__dot';
      dot.style.setProperty('--detail-accent', head.dot);
      dot.setAttribute('aria-hidden', 'true');
      line.appendChild(dot);
    }
    if (head.subtitleLabel) {
      const label = document.createElement('span');
      label.className = 'sr-only';
      label.textContent = `${head.subtitleLabel}: `;
      line.appendChild(label);
    }
    const text = document.createElement('span');
    text.textContent = subtitle;
    line.appendChild(text);
    el.appendChild(line);
  }

  if (facts.length) {
    const row = document.createElement('p');
    row.className = 'detail-head__facts';
    facts.forEach((fact) => {
      const item = document.createElement('span');
      item.className = 'detail-head__fact';
      item.textContent = fact as string;
      row.appendChild(item);
    });
    el.appendChild(row);
  }

  if (people.length) {
    const list = document.createElement('ul');
    list.className = 'detail-head__people';
    if (head.peopleLabel) list.setAttribute('aria-label', head.peopleLabel);
    people.forEach((person) => {
      const item = document.createElement('li');
      item.className = 'detail-head__person';
      const avatar = personAvatarEl(person);
      const name = document.createElement('span');
      name.className = 'detail-head__name';
      name.textContent = person.display_name!;
      item.append(avatar, name);
      list.appendChild(item);
    });
    el.appendChild(list);
  }
  return el;
}

/**
 * Die Scheibe einer Person: ihr Bild, sonst ihre Initialen auf ihrer
 * Identitaetsfarbe (dieselbe wie im Avatar-Stapel der Listen,
 * user-multi-select.ts). Schmuck neben dem Namen, der daneben steht - deshalb
 * `aria-hidden` und ein leeres `alt`.
 */
function personAvatarEl(person: DetailPerson) {
  const avatar = document.createElement('span');
  avatar.className = 'detail-head__avatar';
  avatar.setAttribute('aria-hidden', 'true');
  if (person.avatar_data) {
    const img = document.createElement('img');
    // `loading` vor `src`: sonst laedt Safari sofort statt faul (#2048).
    img.loading = 'lazy';
    img.alt = '';
    img.src = person.avatar_data;
    avatar.appendChild(img);
    return avatar;
  }
  const color = person.color ?? AVATAR_FALLBACK_COLOR;
  avatar.style.setProperty('background-color', color);
  avatar.style.setProperty('color', getReadableTextColor(color));
  avatar.textContent = initials(person.display_name);
  return avatar;
}

/**
 * Der Lese-Körper: optionaler Kopf (`head`, siehe detailHeadEl) oder
 * Farbstreifen, dann die sichtbaren Metazeilen.
 * Zeilen ohne Inhalt fallen weg, statt als leere Zeile dazustehen - eine
 * Detailansicht zeigt, was da ist, und schweigt über den Rest.
 */
function detailBodyEl({ accentColor, head, sections = [], rowLayout = 'stacked' }: DetailViewOptions) {
  const view = document.createElement('div');
  // `rowLayout: 'inline'` (R19): schmal stehen Label und Wert einer Textzeile
  // in EINER Zeile, Label vorn, Wert am Ende - wie eine Info-Liste in iOS.
  // Opt-in je Modul (Inventar), weil die anderen Leseansichten Fliesstext und
  // Termine tragen, fuer die das Untereinander die richtige Form ist.
  view.className = rowLayout === 'inline' ? 'detail-view detail-view--inline-rows' : 'detail-view';

  const headEl = detailHeadEl(head);
  if (headEl) view.appendChild(headEl);

  // Mit einem Farbpunkt im Kopf entfaellt der Streifen: dieselbe Farbe stuende
  // sonst zweimal da, einmal davon ohne Bezug.
  if (accentColor && !(headEl && head!.dot)) {
    const accent = document.createElement('div');
    accent.className = 'detail-view__accent';
    accent.style.setProperty('--detail-accent', accentColor);
    view.appendChild(accent);
  }

  const rows = document.createElement('div');
  rows.className = 'detail-view__rows';
  sections
    .filter((s) => s && !s.hidden)
    .map((s) => (Array.isArray((s as DetailGroup).rows) ? detailGroupEl(s as DetailGroup) : detailRowEl(s as DetailRow)))
    .filter(Boolean)
    .forEach((row) => rows.appendChild(row!));
  view.appendChild(rows);

  return view;
}

/**
 * Eine benannte Gruppe von Metazeilen (`{ group, rows }`) - wie die
 * Abschnitte einer Kontaktkarte bei Apple. Dreizehn lose Zeilen lesen sich wie
 * ein Formular; nach Kauf, Garantie und Zustand gegliedert, findet das Auge
 * die Frage, die es hat (A6 P3-3). Ohne eine Zeile mit Inhalt faellt die
 * Gruppe ganz weg, samt Titel.
 *
 * @param {{group: string, rows: Array}} section
 * @returns {HTMLElement|null}
 */
function detailGroupEl({ group, rows = [] }: DetailGroup) {
  const built = (rows.filter((r) => r && !r.hidden) as DetailRow[]).map(detailRowEl).filter(Boolean);
  if (!built.length) return null;
  const box = document.createElement('section');
  box.className = 'detail-group';
  if (group) {
    const title = document.createElement('h3');
    title.className = 'detail-group__title';
    title.textContent = group;
    box.appendChild(title);
    box.setAttribute('aria-label', group);
  }
  const list = document.createElement('div');
  list.className = 'detail-group__rows';
  built.forEach((row) => list.appendChild(row!));
  box.appendChild(list);
  return box;
}

/**
 * Fußzeile mit den Objektaktionen. Bewusst `.modal-panel__footer`, damit sie im
 * Sheet-Modus vom Fußzeilen-Umzug in modal.js erfasst wird und unter der Falz
 * stehen bleibt statt mitzuscrollen.
 */
/**
 * BEARBEITEN IST UEBERALL DER PRIMAERKNOPF AM FUSS (R19, Ulas 2026-10-16).
 * Die Critique fand es mal gefuellt am Fuss (Kontakte, Inventar, Termine,
 * Notizen), mal umrandet im Kopf (Aufgaben-Blatt, jede Detailspalte, Abos,
 * Geburtstage am Desktop) - dieselbe Handlung in zwei Gewichten an zwei
 * Orten. Jetzt steht sie in Blatt, Popover und Detailspalte als EIN
 * gefuellter Knopf am Ende der Fusszeile, und weil ein Fuss nur EINE
 * Hauptaktion hat, treten andere Primaerknoepfe dort zurueck (sekundaer).
 * `edit.primary: false` gibt es nicht mehr als Ausweg.
 *
 * DIE AUSNAHME HEISST `keepPrimary` (Ulas 2026-10-16, nur Aufgaben): wer
 * eine Aufgabe oeffnet, will sie meist abhaken. Dort bleibt der EIGENE
 * Primaerknopf des Aufrufers (Erledigen bzw. Wieder oeffnen) gefuellt, und
 * Bearbeiten tritt als sekundaerer Knopf direkt davor. Auch dann gibt es genau
 * EINEN Primaerknopf: weitere treten zurueck. Hat der Aufrufer keinen (etwa
 * eine abgelegte Aufgabe), wird Bearbeiten wie ueberall der Primaerknopf.
 *
 * @param {Array} actions   die Objektaktionen der Ansicht
 * @param {object|null} edit der Bearbeiten-Knopf ({ id, label, onClick, dock? })
 * @param {{ keepPrimary?: boolean }} [opts]
 * @returns {Array}
 */
export function withPrimaryEdit(actions: DetailEntry<DetailAction>[] | null = [], edit: DetailAction | null = null, { keepPrimary = false }: { keepPrimary?: boolean } = {}): DetailAction[] {
  const list = (actions ?? []).filter(Boolean) as DetailAction[];
  const keep = keepPrimary ? list.findIndex((action) => action.variant === 'primary') : -1;
  if (!edit) return list;
  const stepped = list.map((action, i) => (action.variant === 'primary' && i !== keep ? { ...action, variant: 'secondary' } : action));
  if (keep < 0) return [...stepped, { icon: 'pencil', ...edit, variant: 'primary' }];
  return [...stepped.slice(0, keep), { icon: 'pencil', ...edit, variant: 'secondary' }, ...stepped.slice(keep)];
}

export function detailFooterEl(actions: DetailEntry<DetailAction>[] = [], close: DetailClose = closeDetailView): HTMLElement | null {
  const visible = actions.filter((a) => a && !a.hidden) as DetailAction[];
  if (!visible.length) return null;

  const footer = document.createElement('div');
  footer.className = 'modal-panel__footer modal-panel__footer--plain detail-view__footer';

  // SELTENE HANDLUNGEN STEHEN IM MEHR-MENUE, MIT WORT (R24, G5-Kontakte-P3-2,
  // G3-Rezepte-P3-3). "Als vCard exportieren" und "Duplizieren" standen als
  // leiser Knopf im Fuss und falteten mobil zum nackten Symbol (Download, zwei
  // Blaetter) - ein Zeichen ohne Wort fuer eine Handlung, die man selten sucht.
  // `more: true` legt sie hinter EINE Ellipse an der Stelle der ersten; der
  // Eintrag traegt Symbol und Wort, und der Fuss bleibt [Loeschen] [...]
  // [Bearbeiten] in jeder Breite.
  // Steht im Fuss NUR Seltenes (gespiegeltes Rezept: nur Duplizieren), ist es
  // die Handlung des Fusses und steht als Knopf mit Wort - ein Menue hinter
  // einer Ellipse ohne Nachbarn fragte nach nichts.
  const folds = visible.some((a) => !a.more);
  const overflow = folds ? visible.filter((a) => a.more) : [];
  let moreSlot: HTMLElement | null = null;

  visible.forEach((action) => {
    if (action.more && folds) {
      if (!moreSlot) {
        moreSlot = footerMoreMenuEl(overflow, close);
        footer.appendChild(moreSlot);
      }
      return;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn btn--${action.variant ?? 'secondary'}`;
    if (action.id) btn.id = action.id;
    if (action.align === 'start') btn.classList.add('detail-view__action--start');
    if (action.icon) {
      const i = document.createElement('i');
      i.className = 'icon-md';
      i.dataset.lucide = action.icon;
      i.setAttribute('aria-hidden', 'true');
      btn.appendChild(i);
    }
    // Die Beschriftung in einem eigenen Knoten: in einer schmalen Detailspalte
    // (1280er-Laptop, 552px) tritt sie bei leisen Knoepfen mit Icon hinter das
    // Icon zurueck, damit der Fuss EINE Reihe bleibt (layout.css); der Name
    // bleibt fuer Screenreader und als Tooltip.
    if (action.label) {
      const label = document.createElement('span');
      label.className = 'btn__label';
      label.textContent = action.label;
      btn.appendChild(label);
      if (action.icon) btn.title = action.label;
    }
    if (typeof action.onClick === 'function') {
      btn.addEventListener('click', () => {
        // In der Detailspalte legt sich das Formular IN die Spalte (R19).
        if (action.dock) dockNextModal(btn.closest('.split-view__detail'));
        action.onClick!({ close, button: btn });
      });
    }
    footer.appendChild(btn);
  });

  if (moreSlot) installPopoverMenus(footer);
  return footer;
}

/**
 * Das Mehr-Menue eines Detail-Fusses: Ausloeser (Ellipse, Name "Weitere
 * Aktionen") und Panel in einer Huelle, damit der Fuss es wie EINEN Knopf
 * zaehlt. Die Eintraege rufen dieselben `onClick` wie ein Fussknopf.
 */
function footerMoreMenuEl(actions: DetailAction[], close: DetailClose) {
  const wrap = document.createElement('div');
  wrap.className = 'detail-view__more';
  const panelId = `detail-view-more-${Math.random().toString(36).slice(2, 9)}`;
  const label = t('common.moreActions');
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'btn btn--ghost btn--icon detail-view__more-btn popover-menu__trigger';
  trigger.setAttribute('popovertarget', panelId);
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', label);
  trigger.title = label;
  const glyph = document.createElement('i');
  glyph.className = 'icon-md';
  glyph.dataset.lucide = 'ellipsis';
  glyph.setAttribute('aria-hidden', 'true');
  trigger.appendChild(glyph);

  const panel = document.createElement('div');
  panel.className = 'popover-menu';
  panel.id = panelId;
  panel.setAttribute('popover', '');
  panel.setAttribute('role', 'menu');
  for (const action of actions) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'popover-menu__item';
    item.setAttribute('role', 'menuitem');
    if (action.id) item.id = action.id;
    if (action.icon) {
      const i = document.createElement('i');
      i.className = 'icon-md';
      i.dataset.lucide = action.icon;
      i.setAttribute('aria-hidden', 'true');
      item.appendChild(i);
    }
    const name = document.createElement('span');
    name.textContent = action.label!;
    item.appendChild(name);
    item.addEventListener('click', () => {
      panel.hidePopover?.();
      if (typeof action.onClick === 'function') action.onClick({ close, button: trigger });
    });
    panel.appendChild(item);
  }
  wrap.append(trigger, panel);
  return wrap;
}

// --------------------------------------------------------
// Pane-Wechsel: Detailansicht → Formular
// --------------------------------------------------------

/**
 * Der animierte Höhenübergang. Das Sheet steht auf Inhaltshöhe (der „medium"-
 * Detent) und wächst beim Wechsel auf Formularhöhe. Ohne diesen Übergang
 * springt es, was den Wechsel wie einen Seitenwechsel aussehen lässt statt wie
 * einen Moduswechsel derselben Karte.
 *
 * Gemessen wird vor und nach dem Tausch; dazwischen liegt der Aufruf, der den
 * Inhalt austauscht. Unter `prefers-reduced-motion` läuft nur der Tausch.
 */
function withHeightTransition(panel: HTMLElement, swap: () => void) {
  if (reduceMotion() || typeof panel.getBoundingClientRect !== 'function') {
    swap();
    return;
  }

  const from = panel.getBoundingClientRect().height;
  swap();
  const to = panel.getBoundingClientRect().height;
  if (!from || !to || Math.abs(to - from) < 2) return;

  // Die Starthöhe steht synchron, noch ohne Übergang - sonst würde schon dieser
  // erste Schreibvorgang animiert. Danach zwei Frames: der erste schaltet den
  // Übergang scharf, der zweite schreibt das Ziel. In einem Frame fasste der
  // Browser Scharfschalten und Zielwert in denselben Style-Recalc und animierte
  // gar nicht.
  panel.style.height = `${from}px`;
  panel.style.overflow = 'hidden';
  requestAnimationFrame(() => {
    panel.classList.add('modal-panel--resizing');
    requestAnimationFrame(() => { panel.style.height = `${to}px`; });
  });

  // Sicherung: bleibt das transitionend aus (unterbrochener Übergang, Tab im
  // Hintergrund), darf die feste Höhe nicht stehen bleiben. Im Normalfall kommt
  // das Ereignis nach ~200ms und räumt den Timer ab, sonst liefe er nach jedem
  // Wechsel noch einmal ins Leere.
  let fallback: ReturnType<typeof setTimeout> | null = null;
  const done = () => {
    if (fallback) { clearTimeout(fallback); fallback = null; }
    panel.classList.remove('modal-panel--resizing');
    panel.style.height = '';
    panel.style.overflow = '';
  };
  panel.addEventListener('transitionend', (e) => {
    if (e.propertyName === 'height') done();
  }, { once: true });
  fallback = setTimeout(done, 400);
}

function crossFade(el: HTMLElement | null) {
  if (!el || reduceMotion()) return;
  el.classList.remove('detail-pane--enter');
  void el.offsetWidth; // Reflow: Animation bei jedem Wechsel neu starten
  el.classList.add('detail-pane--enter');
}

/** Die Kopfzeile benennt die Ansicht und wechselt mit ihr. */
function setPanelTitle(panel: HTMLElement, text: string) {
  const el = panel.querySelector('.modal-panel__title');
  if (el) el.textContent = text;
}

/**
 * Nimmt die aktuell am Panel hängende Fußzeile ab und gibt sie zurück.
 *
 * Jede Ansicht hat ihre eigene Fußzeile - die Detailansicht führt Objektaktionen,
 * das Formular Abbrechen/Speichern. Beim Wechsel wird die eine abgehängt und
 * aufbewahrt, statt sie zu verwerfen: `mountFooter` räumt konkurrierende
 * Fußzeilen weg, und ein verworfener Knoten wäre beim Zurückwechseln fort.
 */
function detachFooter(panel: HTMLElement): HTMLElement | null {
  const footer = ([...panel.children] as HTMLElement[]).find((el) => el.classList?.contains('modal-panel__footer'));
  footer?.remove();
  return footer ?? null;
}

/**
 * Wechsel in den Bearbeitungsmodus.
 *
 * Beim ERSTEN Wechsel ist die Reihenfolge nicht beliebig - sie löst die drei
 * Fallen aus 4.3 des Plans in genau dieser Folge:
 *   1. mount()               - das Formular entsteht erst jetzt
 *   2. mountFooter()         - sonst bliebe die Formular-Fußzeile im
 *                              scrollenden Body und „Speichern" löste kein
 *                              submit aus (#543)
 *   3. refreshDirtySnapshot()- sonst meldet das Schließen „Änderungen
 *                              verwerfen?", obwohl niemand etwas geändert hat
 *   4. focusFirstField()     - sonst bleibt der Fokus auf dem verschwundenen
 *                              „Bearbeiten"-Button
 *
 * Ab dem zweiten Wechsel laufen 1 bis 3 bewusst NICHT mehr: Das Formular steht
 * samt Eingaben, seine Fußzeile trägt die form-Attribute aus dem ersten
 * mountFooter dauerhaft am Knoten, und ein erneuter Snapshot würde genau die
 * ungespeicherten Eingaben als Ausgangsstand einfrieren. Wer die Fußzeilen-
 * Verwaltung hier ändert, muss #543 für diesen Pfad neu prüfen - das
 * Wiederanhängen verlässt sich auf den Zustand vom ersten Mal.
 *
 * Vor dem Mount wird auf `edit.ready` gewartet, falls der Aufrufer es mitgibt.
 * Das ist die Sperre für Daten, die die Leseansicht nachlädt, das Formular aber
 * VOLLSTÄNDIG braucht: Baut es ohne sie auf, hält es die fehlenden Felder für
 * geleert und schreibt diese Leere beim Speichern fest. In aller Regel ist das
 * Promise längst erfüllt (man liest erst, dann bearbeitet man), der Wechsel
 * kostet dann nur einen Microtask.
 */
async function switchToForm(panel: HTMLElement, opts: DetailViewOptions, state: SheetState) {
  const body = panel.querySelector('.modal-panel__body');
  if (!body || state.mode !== 'detail') return;

  // Zwischenzustand VOR dem await: Ohne ihn baute ein zweiter Klick auf
  // „Bearbeiten" das Formular ein zweites Mal auf und verwürfe die Eingaben des
  // ersten Aufbaus.
  state.mode = 'switching';
  if (opts.edit?.ready) {
    try {
      await opts.edit.ready;
    } catch {
      // Die Sperre darf den Wechsel nicht verhindern - scheitert das Nachladen,
      // versorgt sich das Formular aus dem, was der Aufrufer sonst hat.
    }
    // Zwischenzeitlich geschlossen oder schon wieder zurückgewechselt.
    if ((state.mode as SheetState['mode']) !== 'switching' || !panel.isConnected) return;
  }

  let firstMount = false;

  withHeightTransition(panel, () => {
    state.detailPane!.hidden = true;
    state.detailFooter = detachFooter(panel) ?? state.detailFooter;

    if (!state.formPane) {
      firstMount = true;
      const pane = document.createElement('div');
      pane.className = 'detail-view__form';
      body.appendChild(pane);
      state.formPane = pane;
      opts.edit!.mount!(panel, pane);
      // mount() fuegt sein Markup erst jetzt ein - lange nach dem createIcons-
      // Lauf, der beim ersten Oeffnen der Leseansicht (renderIcons(panel) oben)
      // durchlief. Ohne diesen zweiten Lauf bleiben `data-lucide`-Platzhalter im
      // Formular leer, z. B. die 13 Knoepfe der Markdown-Formatierungsleiste
      // (#1141).
      renderIcons(pane);
      // Die Formular-Fußzeile entstand gerade erst im Body und muss ans Panel,
      // sonst scrollt die Primäraktion weg und ein „Speichern" mit
      // type="submit" löst außerhalb seines Formulars kein submit aus (#543).
      state.formFooter = mountFooter(panel);
      // ABBRECHEN FUEHRT IN DIE LESEANSICHT (R19, Critique 2026-10-16: "Aufgabe
      // bearbeiten" hatte mobil vier Auswege - Zurueck, x, Abbrechen,
      // Papierkorb). Kopf-"Zurueck" und Fuss-"Abbrechen" taten fast dasselbe,
      // nur Abbrechen schloss das ganze Blatt. Jetzt ist Abbrechen der eine
      // Rueckweg (wie in Apples Bearbeiten-Modus), das x schliesst, und der
      // Kopfknopf faellt weg (unten). Capture-Phase: vor dem delegierten
      // `close-modal` der Seite. Ein Formular ohne Abbrechen behaelt "Zurueck".
      state.formCancel = state.formFooter?.querySelector<HTMLElement>('[data-action="close-modal"]') ?? null;
      state.formCancel?.addEventListener('click', (event) => {
        if (state.mode !== 'form') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        switchToDetail(panel, opts, state);
      }, { capture: true });
    } else {
      // Zweiter Besuch: das Formular steht noch, samt allem, was der Nutzer
      // hineingeschrieben hat. Ein Neuaufbau würde diese Eingaben verwerfen.
      state.formPane.hidden = false;
      if (state.formFooter) panel.appendChild(state.formFooter);
    }
  });

  // Nur beim ersten Mount. Da sind die Felder frisch aus den Serverwerten
  // befüllt, also der unveränderte Ausgangsstand - genau die Basis, gegen die
  // der Dirty-Check vergleichen soll. Beim zweiten Besuch stehen dort die
  // Eingaben des Nutzers; ein Snapshot würde sie als „unverändert" einfrieren,
  // und das Schließen ginge ohne Verwerfen-Frage durch. Die Eingaben wären still
  // verloren - dieselbe Klasse Fehler, gegen die refreshDirtySnapshot antritt.
  if (firstMount) refreshDirtySnapshot();

  crossFade(state.formPane);
  // Der Titel wechselt VOR dem Fokus: Auf Fingergeräten landet focusFirstField
  // genau auf dieser Überschrift, und sie soll die Ansicht nennen, in die man
  // gerade wechselt - nicht die, aus der man kommt.
  if (opts.edit!.title) setPanelTitle(panel, opts.edit!.title);
  focusFirstField(panel);

  updateHeaderAction(panel, {
    // „Zurück", nicht „Fertig": Der Knopf wechselt die Ansicht, er übernimmt
    // nichts. „Fertig" heißt auf jeder Plattform, die der Nutzer kennt,
    // „übernehmen" - und weil die Leseansicht danach wieder den gespeicherten
    // Stand zeigt, läse sich das Versprechen wie ein Datenverlust. Gespeichert
    // wird ausschließlich über „Speichern" in der Formular-Fußzeile.
    // Traegt der Fuss ein Abbrechen, ist DAS der Rueckweg (R19) - der Kopf
    // zeigt dann nur das x.
    label: t('common.back'),
    onClick: () => switchToDetail(panel, opts, state),
    hidden: Boolean(state.formCancel),
  } as HeaderActionPatch);
  state.mode = 'form';
}

/**
 * Zurück in die Leseansicht. Das Formular bleibt im DOM: „Zurück" ist ein
 * Ansichtswechsel, kein Verwerfen. Wer danach erneut „Bearbeiten" drückt, findet
 * seine Eingaben vor, und wer das Modal schließt, bekommt weiterhin die
 * Verwerfen-Frage - der Dirty-Check sieht die Felder ja weiterhin.
 *
 * Die Leseansicht zeigt dabei bewusst wieder den GESPEICHERTEN Stand, nicht die
 * offenen Eingaben: Sie aus den Live-Feldern nachzuziehen würde ungesicherte
 * Werte wie gesicherte aussehen lassen. Deshalb heißt der Knopf „Zurück".
 */
function switchToDetail(panel: HTMLElement, opts: DetailViewOptions, state: SheetState) {
  // Nur aus einem fertig aufgebauten Formular zurück. Während `switching` steht
  // noch kein Formular, und der Kopf-Button trägt dort weiterhin „Bearbeiten".
  if (state.mode !== 'form') return;

  withHeightTransition(panel, () => {
    if (state.formPane) state.formPane.hidden = true;
    state.formFooter = detachFooter(panel) ?? state.formFooter;
    state.detailPane!.hidden = false;
    if (state.detailFooter) panel.appendChild(state.detailFooter);
  });

  crossFade(state.detailPane);

  setPanelTitle(panel, opts.title ?? '');
  const btn = updateHeaderAction(panel, {
    label: state.primaryEdit ? t('common.back') : (opts.edit!.label ?? t('common.edit')),
    onClick: () => switchToForm(panel, opts, state),
    hidden: state.primaryEdit,
  } as HeaderActionPatch);
  (state.primaryEdit ? state.detailFooter?.querySelector<HTMLElement>('#detail-view-edit') : btn)?.focus();
  state.mode = 'detail';
}

// --------------------------------------------------------
// Präsentation: Sheet
// --------------------------------------------------------

function openAsSheet(opts: DetailViewOptions, token: number): ApplySections {
  const state: SheetState = {
    mode: 'detail',
    detailPane: null, formPane: null,
    detailFooter: null, formFooter: null,
    // Immer, sobald es ein Bearbeiten gibt (R19, withPrimaryEdit).
    primaryEdit: Boolean(opts.edit),
  };
  let panelRef: HTMLElement | null = null;
  // BEARBEITEN ALS HAUPTAKTION UNTEN (Critique 2026-09-24, Persona Casey).
  // Im Sheet stand „Bearbeiten" oben im Kopf, ausser Reichweite des Daumens,
  // und „Löschen" unten in der Fusszeile - die riskanteste Aktion war die
  // erreichbarste. Mit `edit.primary` wandert Bearbeiten als Primaerknopf an
  // das Ende der Fusszeile (Daumenzone), Löschen bleibt zurueckgenommen am
  // Anfang, und der Kopfknopf erscheint erst im Formular - als „Zurück".
  // Seit R19 fuer JEDES Blatt mit Bearbeiten (withPrimaryEdit): vorher
  // Opt-in, und die Aufgabe trug Erledigen als Primaerknopf und Bearbeiten
  // umrandet im Kopf.
  const { primaryEdit } = state;

  openModal({
    title: opts.title,
    content: '',
    size: opts.size ?? 'md',
    // Kein Autofokus: Die Leseansicht hat kein Eingabefeld, und der Fokus
    // gehört auf die Aktion, die man als Nächstes will.
    initialFocus: 'none',
    onClose() {
      // Auch das X, Escape, der Backdrop und die Wischgeste enden hier - nur so
      // weiß ein nachgereichtes update(), dass seine Ansicht fort ist.
      if (activeViewToken === token) activeViewToken = 0;
      if (activeSheet?.token === token) activeSheet = null;
      opts.onClose?.();
    },
    headerAction: opts.edit
      ? (primaryEdit
        ? { label: t('common.back'), id: 'detail-view-back' }
        : { label: opts.edit.label ?? t('common.edit'), id: 'detail-view-edit' })
      : null,
    onSave(panel: HTMLElement) {
      panelRef = panel;
      const body = panel.querySelector('.modal-panel__body');

      const pane = document.createElement('div');
      pane.className = 'detail-view__pane';
      pane.appendChild(detailBodyEl(opts));
      body!.replaceChildren(pane);
      state.detailPane = pane;

      const footer = detailFooterEl(withPrimaryEdit(opts.actions, primaryEdit ? {
        id: 'detail-view-edit',
        label: opts.edit!.label ?? t('common.edit'),
        onClick: () => switchToForm(panel, opts, state),
      } : null, { keepPrimary: opts.keepPrimary }));
      if (footer) {
        body!.appendChild(footer);
        // Die Fußzeile entstand erst jetzt, nach dem Umzug in openModal - also
        // ein zweites Mal anheben.
        state.detailFooter = mountFooter(panel);
      }

      renderIcons(panel);

      if (opts.edit) {
        updateHeaderAction(panel, { onClick: () => switchToForm(panel, opts, state), hidden: primaryEdit } as HeaderActionPatch);
        (primaryEdit ? panel.querySelector<HTMLElement>('#detail-view-edit') : panel.querySelector<HTMLElement>('.modal-panel__action'))?.focus();
      } else {
        panel.querySelector<HTMLElement>('.modal-panel__close')?.focus();
      }
    },
  });

  return (sections) => {
    if (!state.detailPane || !panelRef) return;
    state.detailPane.replaceChildren(detailBodyEl({ ...opts, sections }));
    renderIcons(state.detailPane);
  };
}

// --------------------------------------------------------
// Präsentation: Popover
// --------------------------------------------------------

/**
 * Positioniert das Popover am Auslöser: erst messen, dann im Viewport halten.
 * Übernommen aus der erprobten Logik des Termin-Popups und hierher gezogen,
 * damit jedes Modul dieselbe Verankerung bekommt.
 */
function positionPopover(popover: HTMLElement, anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;

  const fitsBelow = rect.bottom + POPOVER_GAP + popRect.height <= viewportHeight - POPOVER_MARGIN;
  const top = fitsBelow
    ? rect.bottom + POPOVER_GAP
    : Math.max(POPOVER_MARGIN, rect.top - POPOVER_GAP - popRect.height);
  const left = Math.min(
    Math.max(POPOVER_MARGIN, rect.left),
    Math.max(POPOVER_MARGIN, viewportWidth - popRect.width - POPOVER_MARGIN),
  );
  const maxTop = Math.max(POPOVER_MARGIN, viewportHeight - popRect.height - POPOVER_MARGIN);

  popover.style.top = `${Math.min(Math.max(POPOVER_MARGIN, top), maxTop)}px`;
  popover.style.left = `${left}px`;
  // Der Ausgang nimmt die Karte zum Anker hin zurueck (detail-view.css): der
  // Ursprung ist die Kante am Anker, waagerecht dessen Anfang - in px
  // gerechnet wie die Position selbst, also ohne physische Seite im Blatt.
  popover.style.transformOrigin = `${Math.round(Math.min(Math.max(0, rect.left - left), popRect.width))}px ${fitsBelow ? '0' : '100%'}`;
}

/**
 * Nimmt ein geschlossenes Popover aus dem Baum - NACH seinem Ausgang
 * (Critique R18: es war in einem Frame weg). Der Zustand ist beim Aufruf schon
 * geschlossen (Marker, Fokus, `onClose`); hier geht nur noch das Bild. Die
 * Kennung faellt sofort: das naechste Popover traegt sie, und zwei Knoten mit
 * `#detail-view-popover` faende jede Abfrage den falschen.
 */
function leavePopover(el: HTMLElement) {
  el.removeAttribute('id');
  el.setAttribute('aria-hidden', 'true');
  el.inert = true;
  el.classList.add('detail-popover--closing');
  setTimeout(() => el.remove(), durationToken('--duration-xs', 120) + 40);
}

function openAsPopover(opts: DetailViewOptions): ApplySections {
  // Ein vorheriges Popover hat openDetailView bereits abgeräumt. Hier erneut zu
  // schließen nähme dieser Ansicht ihre gerade vergebene Nummer, und alles
  // Nachgereichte fiele stillschweigend auf den Boden.
  const popover = document.createElement('div');
  popover.id = 'detail-view-popover';
  popover.className = 'detail-popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-modal', 'false');
  popover.tabIndex = -1;

  const heading = document.createElement('h2');
  heading.className = 'detail-popover__title';
  heading.id = 'detail-popover-title';
  heading.textContent = opts.title ?? '';
  popover.setAttribute('aria-labelledby', heading.id);
  popover.appendChild(heading);

  let bodyEl = detailBodyEl(opts);
  popover.appendChild(bodyEl);

  // Im Popover führt „Bearbeiten" ins reguläre Formular-Modal statt in einen
  // Pane-Wechsel: ein 320px-Kärtchen ist kein Ort für sieben Selects, und der
  // Weg ist derselbe, den der Desktop schon immer ging.
  //
  // DIESELBE ORDNUNG WIE IM SHEET (Re-Kritik 2026-09-25, P2). Mit
  // `edit.primary` steht Bearbeiten dort als Primaerknopf am Ende und Löschen
  // zurueckgenommen am Anfang. Das Popover setzte Bearbeiten weiter VOR alle
  // Aktionen: Löschen stand 8px daneben, sein `--start` schob nichts mehr
  // auseinander (es war nicht mehr das erste), und „In Maps öffnen" rutschte
  // allein in eine zweite Zeile. Jetzt folgt es derselben Reihenfolge - in
  // 286px Innenbreite teilen sich Löschen und Maps die erste Zeile, Bearbeiten
  // steht als Hauptaktion unten am Ende, so weit von Löschen weg wie im Sheet.
  // Seit R19 immer so (withPrimaryEdit), nicht mehr nur mit `edit.primary`.
  const edit = opts.edit?.standalone ? {
    label: opts.edit.label ?? t('common.edit'),
    id: 'detail-popover-edit',
    onClick: () => { closeDetailView(); opts.edit!.standalone!(); },
  } : null;

  const footer = detailFooterEl(withPrimaryEdit(opts.actions, edit, { keepPrimary: opts.keepPrimary }));
  if (footer) {
    footer.classList.add('detail-popover__footer');
    popover.appendChild(footer);
  }

  document.body.appendChild(popover);
  renderIcons(popover);
  positionPopover(popover, opts.anchor!);

  const onKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      // Den Fokus gibt closeDetailView() an den Ausloeser zurueck (#1083).
      closeDetailView();
      return;
    }
    if (e.key !== 'Tab') return;
    // Fokus im Popover halten: Es liegt am Ende des Body, ein durchlaufender
    // Tab würde sonst hinter dem Auslöser landen und den Bezug verlieren.
    const focusable = popover.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])');
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const onOutsideClick = (e: MouseEvent) => {
    if (popover.isConnected && popover.contains(e.target as Node)) return;
    // DER KLICK DANEBEN SCHLIESST NUR (Re-Kritik 2026-09-28, P1). Er lief
    // weiter zu dem, was darunter lag: im Kalender war das die leere
    // Wochenspalte, und wer die Leseansicht wegklickte, bekam das Formular
    // "Neuer Termin". Der Listener sitzt deshalb in der CAPTURE-Phase am
    // Dokument, also vor jedem Handler der Seite, und schluckt den Klick -
    // samt Standardaktion, sonst folgte ein Link darunter trotzdem. Angelegt
    // wird im Kalender seit R17 (Z2) ohnehin nur per Doppelklick oder langem
    // Druck, wie bei Apple Kalender (wireTimeGridCreate) - der Riegel hier
    // bleibt fuer jede andere Flaeche unter dem Popover. Ausgenommen sind nur
    // Klicks in einer ANDEREN Ebene (Dialog, Rueckfrage, Toast): sie liegen
    // ueber dem Popover, und ihr Knopf muss tun, was er sagt. Ebenso
    // Klicks aus Code (`el.click()`), die niemand "daneben" gesetzt hat.
    const inOtherLayer = typeof (e.target as Element | null)?.closest === 'function' && Boolean((e.target as Element).closest(
      '.modal-overlay, .toast-container, [role="dialog"], [role="alertdialog"]',
    ));
    if (popover.isConnected && e.isTrusted && !inOtherLayer) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    // Ohne Fokus-Rueckgabe: wer daneben klickt, wollte woanders hin, und ein
    // Sprung zurueck zum Ausloeser naehme ihm das Ziel weg.
    closeDetailView({ fokus: false });
  };

  activePopover = {
    el: popover,
    anchor: opts.anchor!,
    // Wie `openModal` den Ausloeser merkt - damit das Schliessen ihn auch nach
    // einem Neuaufbau wiederfindet (#1083).
    merker: rememberFocus(opts.anchor!),
    onClose: opts.onClose,
    // Die Sheet-Praesentation erbt den Marker der Zurueck-Geste von modal.js;
    // das Popover ist der zweite Weg dieser API und braucht deshalb seinen
    // eigenen (#871). Es hat keinen Dirty-Guard - eine Leseansicht kann nichts
    // zu verwerfen haben -, also geht es immer zu.
    overlayToken: pushOverlay(() => { closeDetailView(); }),
    teardown() {
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('click', onOutsideClick, true);
    },
  };

  document.addEventListener('keydown', onKeydown);
  // Erst im nächsten Tick binden, sonst schließt der Klick, der das Popover
  // geöffnet hat, es sofort wieder.
  // Capture: siehe onOutsideClick - nur so kommt er VOR den Handlern der Seite.
  setTimeout(() => document.addEventListener('click', onOutsideClick, true), 0);
  popover.focus();

  return (sections) => {
    if (!popover.isConnected) return;
    const next = detailBodyEl({ ...opts, sections });
    popover.replaceChild(next, bodyEl);
    bodyEl = next;
    renderIcons(next);
    // Die Karte ist gewachsen oder geschrumpft; sonst hinge sie schief am Anker
    // oder ragte unten heraus.
    positionPopover(popover, opts.anchor!);
  };
}

// --------------------------------------------------------
// Präsentation: Detailspalte (Liste + Detail)
// --------------------------------------------------------

/**
 * Die Ansicht in der rechten Spalte von Liste + Detail.
 *
 * Kein Overlay: sie liegt in der Seite, hat keinen Marker in der History und
 * schliesst nicht - die Auswahl in der Liste entscheidet, was hier steht
 * (utils/master-detail.ts). Deshalb ist `close` fuer die Aktionen hier ein
 * reines Abmelden der Ansicht, KEIN `closeModal()`: das schloesse sonst ein
 * fremdes, gerade offenes Modal.
 *
 * Kopf wie in Mail: Titel links, „Bearbeiten" rechts. „Bearbeiten" fuehrt ins
 * regulaere Formular-Modal (`edit.standalone`) - seit R19 legt es sich dabei
 * deckungsgleich in diese Spalte (`dock`, components/modal.js dockNextModal):
 * man bearbeitet, wo man liest, und das Formular behaelt seine Fusszeile,
 * seinen Dirty-Check, seine Fokusfuehrung und den einen History-Marker.
 */
function openInPane(opts: DetailViewOptions, token: number): ApplySections {
  const pane = opts.pane!;
  const close = () => {
    if (activeViewToken === token) activeViewToken = 0;
    opts.onClose?.();
    return Promise.resolve();
  };
  const edit = opts.edit?.standalone ? {
    label: opts.edit.label ?? t('common.edit'),
    id: 'detail-pane-edit',
    // Das Formular legt sich in diese Spalte (R19), statt als Fenster darueber.
    dock: true,
    onClick: () => opts.edit!.standalone!(),
  } : null;

  const view = document.createElement('div');
  view.className = 'detail-view__pane detail-view--in-pane';
  view.appendChild(detailPaneHeaderEl({ title: opts.title ?? '' }));
  let bodyEl = detailBodyEl(opts);
  view.appendChild(bodyEl);
  // Bearbeiten als Primaerknopf am Ende des (klebenden) Fusses - wie im Blatt.
  const footer = detailFooterEl(withPrimaryEdit(opts.actions, edit, { keepPrimary: opts.keepPrimary }), close);
  if (footer) {
    // In der Spalte ist die Fusszeile Teil des Inhalts, kein Modal-Fuss: die
    // Klassen des Modal-Fusses holte sonst dessen Umzug- und Sticky-Logik an.
    footer.className = 'detail-view__footer split-view__detail-footer';
    view.appendChild(footer);
  }
  pane.replaceChildren(view);
  renderIcons(pane);

  return (sections) => {
    if (!view.isConnected) return;
    const next = detailBodyEl({ ...opts, sections });
    view.replaceChild(next, bodyEl);
    bodyEl = next;
    renderIcons(next);
  };
}

// --------------------------------------------------------
// Öffentliche API
// --------------------------------------------------------

/**
 * Öffnet die Detailansicht einer bestehenden Entität.
 *
 * @param {Object} opts
 * @param {string} opts.title            - Kopfzeile (Titel der Entität)
 * @param {string} [opts.accentColor]    - Farbstreifen oben (Kalenderfarbe o. Ä.)
 * @param {Object} [opts.head]           - Kopf ueber den Zeilen: { media?, dot?, subtitle?, subtitleLabel?, facts?, people?, peopleLabel? },
 *                                         siehe detailHeadEl. Mit `dot` entfaellt der Farbstreifen.
 * @param {HTMLElement|null} [opts.anchor] - Auslöser; ab 768px wird daran verankert
 * @param {HTMLElement} [opts.pane]      - Koerper der Detailspalte (Liste + Detail); hat Vorrang
 * @param {Array}  [opts.sections]       - Metazeilen, siehe detailRowEl
 * @param {'stacked'|'inline'} [opts.rowLayout] - schmal Label und Wert einer Zeile nebeneinander (R19), siehe detailBodyEl
 * @param {Array}  [opts.actions]        - Objektaktionen in der Fußzeile
 * @param {Object} [opts.edit]           - { label?, title?, ready?, mount(panel, pane), standalone() }
 * @param {boolean} [opts.keepPrimary]  - der eigene Primaerknopf der Aktionen bleibt, Bearbeiten
 *                                         tritt sekundaer davor (nur Aufgaben, withPrimaryEdit)
 *                                         `primary`: im Sheet als Primaerknopf am Ende der Fusszeile statt im Kopf,
 *                                         im Popover ebenso am Ende statt als Sekundaerknopf vorne
 *                                         `ready` ist ein Promise, auf das der
 *                                         Wechsel ins Formular wartet
 * @param {string} [opts.size]           - Panel-Breite wie bei openModal
 * @param {Function} [opts.onClose]
 * @param {string} [opts.key]            - Wessen Leseansicht (z.B. `contact:42`). Oeffnet
 *                                         dieselbe in der Detailspalte, geht ihr offenes Blatt zu.
 * @returns {{update: (sections: Array) => boolean, isOpen: () => boolean}}
 *          Handle zum Nachreichen von Zeilen, die beim Öffnen noch nicht da
 *          waren. Siehe `update`.
 */
export function openDetailView(opts: DetailViewOptions = {}) {
  const usePane = Boolean(opts.pane);
  const usePopover = !usePane && window.innerWidth >= POPOVER_MIN_WIDTH && !!opts.anchor;

  // Ein offenes Popover weicht zuerst - auch wenn die neue Ansicht ein Sheet
  // wird, denn openModal räumt nur Modals weg, kein Popover. Das muss VOR der
  // Nummernvergabe passieren: closeDetailView() setzt den aktiven Token auf 0
  // und löschte sonst gerade den, den wir eben ausgegeben haben.
  // Ohne activePopover-Prüfung würde closeDetailView() blind closeModal()
  // rufen und ein fremdes, offenes Modal schließen.
  // Ohne Fokus-Rueckgabe: die neue Ansicht nimmt den Fokus selbst.
  if (activePopover) closeDetailView({ fokus: false });
  // In die Spalte befoerdert: das Blatt DIESES Eintrags weicht. `activeSheet`
  // steht nur, solange das Blatt offen ist - X, Escape und ein Modal, das es
  // ersetzt, raeumen es im onClose ab; ein fremdes Modal wird so nie getroffen.
  //
  // DAS ERGEBNIS ZAEHLT. closeDetailView() fragt bei ungespeicherten
  // Aenderungen nach; wer „nicht verwerfen" sagt, behaelt das Blatt (`false`).
  // Dann bleibt es verfolgt, und die naechste Befoerderung fragt erneut -
  // vergessen stuende es ungefuehrt ueber der Spalte. Die Spalte darunter wird
  // trotzdem gefuellt: sie ist, was nach dem Schliessen stehen soll.
  if (usePane && opts.key && activeSheet?.key === opts.key) {
    const sheet = activeSheet;
    Promise.resolve(closeDetailView({ fokus: false })).then((closed) => {
      if (closed !== false && activeSheet === sheet) activeSheet = null;
    });
  }

  const token = ++viewSeq;
  activeViewToken = token;
  if (!usePane && !usePopover) activeSheet = { token, key: opts.key ?? null };

  const applySections = usePane
    ? openInPane(opts, token)
    : (usePopover ? (openAsPopover as typeof openAsSheet)(opts, token) : openAsSheet(opts, token));

  return {
    isOpen: () => activeViewToken === token,
    /**
     * Ersetzt die Metazeilen der Leseansicht.
     *
     * Für Angaben, die einen eigenen Serveraufruf kosten: Die Ansicht erscheint
     * sofort mit dem, was die Entität schon trägt, und die nachgeladene Zeile
     * kommt hinterher. Der Aufrufer übergibt die VOLLE Zeilenliste, nicht ein
     * Delta - so bleibt der Renderer die einzige Stelle, die ihre Reihenfolge
     * kennt.
     *
     * Tut nichts, wenn diese Ansicht nicht mehr die aktive ist. Ohne diese
     * Prüfung schriebe eine verspätete Antwort in die Ansicht, die der Nutzer
     * inzwischen geöffnet hat - der Termin von eben in die Karte von jetzt.
     *
     * @returns {boolean} ob die Aktualisierung angekommen ist
     */
    update(sections: DetailSection[]) {
      if (activeViewToken !== token) return false;
      applySections(sections);
      return true;
    },
  };
}

/**
 * Schließt die Detailansicht in beiden Präsentationen.
 *
 * `force: true` übergeht die „Änderungen verwerfen?"-Frage. Nötig für jede
 * Aktion, nach der es nichts mehr zu verwerfen gibt: ein erledigter
 * Schreibvorgang (#625) oder ein Löschen, das die Eingaben ohnehin mitnimmt
 * (Geburtstage, 2931a76b). Das Formular bleibt beim Zurückwechseln bewusst im
 * DOM (`hidden`), also zählt es weiter in den Dirty-Check hinein - ohne `force`
 * fragt eine Fußzeilen-Aktion nach dem Verwerfen von Feldern, über die der
 * Nutzer längst entschieden hat.
 *
 * Gibt ein Promise zurück, damit Aufrufer das Abräumen abwarten können, bevor
 * sie den Overlay-Slot erneut belegen: Das Shared-Modal kennt kein Stacking,
 * und ein nicht abgewartetes Schließen ließ das Löschen bereits laufen, während
 * die Rückfrage noch im Slot hing.
 *
 * `fokus: false` gibt den Fokus im Popover NICHT an den Auslöser zurück - für
 * den Klick daneben und für eine neue Ansicht, die ihn selbst nimmt. Das Sheet
 * läuft über `closeModal()` und dessen eigenen Restore.
 *
 * @param {{force?: boolean, fokus?: boolean}} [opts]
 * @returns {Promise<void>}
 */
/**
 * VON DER LESEANSICHT IN EIN ANDERES MODUL (Critique R21, D7: Kontakt und
 * Geburtstag fuehren zueinander). Das Blatt oder Popover geht zuerst zu - der
 * Router schliesst kein geteiltes Modal, und ueber der neuen Seite stuende
 * sonst die alte Ansicht. Der Fokus kehrt nicht zur Zeile zurueck: die Seite,
 * auf der sie stand, geht gleich weg.
 * @param {string} url  Ziel innerhalb der App (`/birthdays?open=4`)
 */
export async function leaveDetailTo(url: string) {
  await closeDetailView({ force: true, fokus: false });
  window.yuvomi?.navigate?.(url);
}

export function closeDetailView({ force = false, fokus = true }: { force?: boolean; fokus?: boolean } = {}): Promise<unknown> {
  activeViewToken = 0;
  if (activePopover) {
    const { el, teardown, onClose, overlayToken, merker } = activePopover;
    activePopover = null;
    teardown();
    leavePopover(el);
    dropOverlay(overlayToken);
    if (typeof onClose === 'function') onClose();
    // Hier wurde AN modal.js VORBEI geschlossen. Der Fokus geht an den Ausloeser
    // zurueck, mit einem eigenen Merker, damit ein `refocusAfterRender()` nach
    // dem Neuaufbau ihn wiederfindet (#1083). Ohne Rueckgabe wird der Merker nur
    // verworfen - der des vorigen Dialogs setzte den Fokus sonst in einen
    // fremden Zusammenhang.
    if (fokus && merker) restoreFocusAfterClose(merker);
    else forgetRestore();
    return Promise.resolve();
  }
  return closeModal({ force });
}
