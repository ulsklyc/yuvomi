/**
 * Modul: Toast-Lage ueber offenen Dialogen (#1160)
 * Zweck: Der untere Shell-Stapel (Toasts, Sammelpille) weicht den Bedienleisten
 *        eines offenen Dialogs aus. Er bleibt sichtbar, aber er liegt nicht ueber
 *        Kopf, Fuss oder Aktionszeile eines Dialogs und nimmt deshalb keinen
 *        Klick, der dem Dialog gilt.
 *
 * ANLASS (12.09.2026, gemessen bei 1280x900): der Toast einer faelligen
 * Erinnerung lag genau auf "Speichern" des Kalenderdialogs. `elementFromPoint`
 * auf der Knopfmitte lieferte `.toast--reminder`, der Klick verwarf die
 * Erinnerung und speicherte nichts - ohne Fehlermeldung. Der Stapel steht ueber
 * Dialogen (`--z-toast` ueber `--z-modal`), damit eine Meldung waehrend eines
 * Dialogs sichtbar bleibt; positioniert ist er aber fuer die Seite, nicht fuer
 * den Dialog. Auf dem Telefon lag er ebenso ueber der ersten Fusszeile des
 * Sheets.
 *
 * WARUM NICHT `pointer-events: none` AUF DEM TOAST: dann gaebe er den Klick
 * zwar durch, verdeckte den Knopf aber weiter - wer "Speichern" nicht sieht,
 * trifft ihn auch nicht. Und der Erinnerungs-Toast IST bedienbar (Verwerfen,
 * Oeffnen). Der Behaelter ist seit jeher `pointer-events: none`, nur der Toast
 * selbst nimmt Klicks; das bleibt so.
 *
 * WARUM NICHT CSS-ANKERPOSITIONIERUNG: sie ist nicht Baseline-weit verfuegbar
 * (iOS vor 26 kennt sie nicht), und die Entscheidung haengt an Hoehen, die erst
 * gemessen feststehen: ob ueber dem Dialog Platz fuer den Stapel ist, sieht
 * keine Regel voraus.
 *
 * DIE ZUSAGE, und sie gilt fuer JEDE Geometrie (test:toast-placement rechnet
 * sie ueber tausende nach): der Stapel liegt ganz im Bild, innerhalb der
 * Sicherheitszonen, und er verdeckt keine Bedienleiste, solange es irgendeine
 * Lage gibt, die keine verdeckt. Die erste Fassung hielt das nicht: bei einem
 * Vollbild-Dialog ohne erkannte Leisten landete der Stapel ganz ueber dem
 * oberen Rand, unsichtbar und nicht mehr wegzuklicken (Review an #1421).
 *
 * DIE REIHENFOLGE DER LAGEN, jeweils die erste, die passt:
 *   1. Wo er steht, wenn er keinen Dialog beruehrt - eine Meldung springt nicht
 *      ohne Grund.
 *   2. Ueber dem Dialog (Telefon: der Streifen ueber dem Sheet; Desktop: ueber
 *      einem kurzen Dialog). Er verdeckt dann nichts.
 *   3. Unter dem Dialog, aus demselben Grund.
 *   4. Wo er steht, wenn er dort nur Inhalt verdeckt, keine Bedienleiste.
 *      Liegt er dort auf einer Sperrzone und ist kein Dialog offen: zuerst zur
 *      Seite, in derselben Hoehe (#1955, siehe unten).
 *   5. Im Dialog, direkt ueber seiner unteren Bedienleiste; er verdeckt dann das
 *      Ende des scrollbaren Inhalts, der sich unter ihm hervorholen laesst.
 *   6. Jede andere freie Lage, die naechste zu seinem Platz. Freie Lagen liegen
 *      immer an einer Kante - einer Leiste oder des Bildes -, deshalb reicht es,
 *      diese Kanten durchzugehen.
 *   7. Gibt es keine freie Lage, die mit der kleinsten verdeckten Flaeche. Ist
 *      der Stapel hoeher als das Bild, beginnt er oben, damit sein erster
 *      Toast sichtbar und wegzuklicken bleibt.
 *
 * WO DIE LEISTEN SIND: `.modal-panel__header/__footer` und `.modal-actions`
 * (openModal, confirmModal, Detailansicht) und `[data-dialog-actions]` fuer
 * Dialoge mit eigenen Kopf- und Fusszeilen - UND IMMER DAZU jeder sichtbare
 * Knopf und Link des Dialogs. Die Auszeichnung ist eine Verstaerkung, keine
 * Voraussetzung: openModal-Dialoge tragen immer einen `.modal-panel__header`,
 * ihre Speichern-Zeile steht aber oft in einer eigenen Klasse im Koerper
 * (`.settings-form-actions`; bis R17 auch `.housekeeping-form-submit`). Solange der
 * Rueckfall nur griff, wenn GAR NICHTS ausgezeichnet war, lag dort "Speichern"
 * wieder unter dem Toast (Ersatz-Review an #1421, gemessen an "Mitglied
 * bearbeiten"). Weggescrollte Knoepfe zaehlen nicht: jede Flaeche wird auf den
 * sichtbaren Ausschnitt ihrer scrollenden Vorfahren beschnitten, und ein Scroll
 * misst neu. Welcher Dialog welche Leisten auszeichnet, haelt das Register in
 * test/test-toast-placement.js fest.
 *
 * DAZU DAS FOKUSSIERTE ELEMENT (WCAG 2.4.11, Focus Not Obscured): ein Feld ist
 * keine Leiste, aber wer per Tab darauf landet, muss seinen Fokus sehen. Die
 * a11y-Runde auf 64cc2f5c0 mass im Budget-Dialog bei 375px `#bm-title` ganz
 * unter dem Toast, in "Mitglied bearbeiten" und Housekeeping ebenso ein Feld.
 * Frei gehalten wird nur das GERADE fokussierte Element, nicht jedes Feld -
 * sonst faende der Stapel in einem Formular nie Platz und klappte staendig
 * ein. Es zaehlt nur, wenn es in einem offenen Dialog liegt und nicht der
 * Dialog selbst ist; `focusin` misst neu, beschnitten wie die Knoepfe.
 *
 * FINDET SICH KEIN FREIER PLATZ und stehen mehrere Toasts im Stapel, zeigt er
 * nur noch den juengsten (bei 568x320 deckten drei Toasts im Kalender-Editor
 * dessen Kopf). Die uebrigen bleiben im Dokument, zurueckgenommen
 * (`.toast--tucked`) und `inert`, und kommen wieder, sobald Platz ist.
 *
 * SPERRZONEN AUSSERHALB VON DIALOGEN (#1917): `[data-toast-keepout]`. Eine
 * Seite zeichnet damit aus, was eine Meldung nie verdecken darf, auch wenn kein
 * Dialog offen ist - die Uhr und der Fuss der Wand. Anlass: der Hinweis beim
 * Einschalten des Wand-Modus lag bis rund 834px Breite acht Sekunden auf der
 * Uhr, also auf dem einen, wofuer die Flaeche da ist (gemessen 390x844: Uhrzeit
 * und Datum zu 100 % verdeckt). Der Stapel steht dort seit #1559 oben, weil
 * unten die Startknoepfe liegen; dass oben "nur die Uhr steht, die nichts
 * annimmt", stimmte fuer den Tipp und nicht fuer das Auge.
 * Die Regel sitzt hier und nicht an der Seite: das Modul kennt keinen
 * Seitenselektor, es liest das Attribut, und jede kuenftige Meldung an jeder
 * Flaeche, die es setzt, weicht ebenso. Eine Sperrzone zaehlt wie eine
 * Bedienleiste; liegt der Stapel an seinem Platz auf einer, nimmt er die
 * naechste freie Lage, in seiner eigenen Breite. Unter einem MODALEN Dialog
 * zaehlt sie nicht: dessen Hintergrund deckt sie ab. Ohne das Attribut im
 * Dokument aendert sich nichts.
 *
 * ZUERST ZUR SEITE (#1955), dann erst nach oben oder unten: nur senkrecht
 * gesprungen lag der Hinweis bei 768x1024 auf der ersten Programmzeile, obwohl
 * neben der Uhr Platz war. Der Schritt gilt nur, wenn der GANZE Stapel in
 * seiner normalen Breite mit dem ueblichen Abstand neben die Zone passt - eine
 * Breitengrenze braucht es damit nicht, und ein Telefon bekommt nie einen
 * gequetschten Toast. Sind beide Seiten frei, gewinnt das Zeilenende (LTR
 * rechts, RTL links). Nur ohne offenen Dialog und ohne Detailspalte; dort
 * bleiben die Lagen, wie sie sind.
 *
 * Die Abstaende kommen aus tokens.css (`--toast-dock-gap` in layout.css), die
 * Lage schreibt dieses Modul als drei Variablen an den Stapel; die Regel, die
 * sie liest, steht bei `.shell-bottom-stack[data-dock]` in layout.css.
 */

import { PERSISTENT_TOAST_SELECTOR } from './toast-surface.ts';

type RectEdges = { top: number; bottom: number; left: number; right: number };
type RectBox = RectEdges & { width: number; height: number };
type PlaceResult = { top: number; covers: boolean; left?: number };
type ToastStyle = {
  setProperty(name: string, value: string): void;
  removeProperty(name: string): void;
};
type ToastLike = {
  classList: { contains(token: string): boolean; add(...tokens: string[]): void; remove(...tokens: string[]): void };
  dataset?: { toastYielded?: string; [key: string]: string | undefined };
  inert?: boolean;
  getClientRects?(): ArrayLike<unknown>;
  dispatchEvent?(event: Event): unknown;
};
type StackElement = {
  dataset: { dock?: string; [key: string]: string | undefined };
  style: ToastStyle;
  querySelectorAll(selector: string): Iterable<ToastLike>;
  getBoundingClientRect(): RectBox;
};
type PlacementInput = {
  viewport: { width: number; height: number };
  gap: number;
  safeTop?: number;
  safeBottom?: number;
  safeLeft?: number;
  safeRight?: number;
  stack: RectEdges;
  dockedHeight: number;
  dockedWidth: number;
  dockedCenter: number;
  primary: RectBox;
  dialogs: RectEdges[];
  zones: RectEdges[];
  keepClear?: RectEdges[];
  focused?: RectEdges | null;
  beside?: boolean;
  keepout?: RectEdges[];
  sidestep?: 'left' | 'right' | null;
};
type YieldInput = {
  decision: { top: number } | null;
  stack: RectEdges;
  dockedHeight: number;
  dockedWidth: number;
  dockedCenter: number;
  dialogs: RectEdges[];
};

/**
 * Was als offener Dialog zaehlt: jede Dialogrolle, sichtbar und nicht inert -
 * und die Tafel des geteilten Modals. Dort traegt seit D7 das native `<dialog>`
 * die Rolle (implizit, ohne Attribut); gemessen wird aber die Tafel, nicht der
 * Knoten ueber dem ganzen Bild. `.dialog-surface` sind die nativen Dialoge, die
 * sich selbst oeffnen (Symbolwahl, Avatar-Zuschnitt, #3821): sie liegen ueber
 * dem Stapel und verdeckten die Meldung, statt dass sie ausweicht.
 */
export const DIALOG_SELECTOR = '[role="dialog"], .modal-panel, .dialog-surface';

/**
 * DIE DETAILSPALTE VON LISTE+DETAIL ZAEHLT WIE EIN DIALOG (Re-Critique
 * 2026-09-28, A3 P1-1). Sie ist keiner - kein Hintergrund, keine Fokusfalle -,
 * aber ihr Fuss ist eine Bedienleiste wie der eines Dialogs: bei 1280x800
 * lag der Erinnerungs-Toast auf "Loeschen" im Fuss der Aufgabe, und
 * `elementFromPoint` auf der Knopfmitte lieferte den Toast. Ein Klick dort
 * verwarf die Erinnerung, statt zu loeschen - #1160, nur ohne Dialog.
 *
 * Unter der Split-Schwelle ist die Spalte `display: none` und faellt von
 * selbst heraus. Ueber einem MODALEN Dialog zaehlt sie nicht: dann liegt sie
 * unter seinem Hintergrund und ist ohnehin nicht zu erreichen.
 *
 * WAS SIE NICHT ERBT: das Weichen des dauerhaften Toasts (R9 M14). Die
 * Erinnerung weicht einem Dialog, weil sie dort ueber einem Formular stuende,
 * in dem gerade jemand schreibt. Die Spalte steht, solange eine Zeile gewaehlt
 * ist - wiche die Erinnerung ihr, saehe man sie am Desktop fast nie.
 */
export const PANE_SELECTOR = '.split-view__detail';

/**
 * DIE DETAILSPALTE IST EINE SPERRZONE, KEIN DIALOG (Critique R22, D18). Ohne
 * Dialog richtete sich der Stapel an der Spalte aus wie an einem Dialog und
 * landete mittig ueber ihrem Inhalt (gemessen a1: Aufgaben 1440, y 432, ueber
 * den Tags; s1: x 883-1263 in der Spalte 738-1408). Er gehoert aber zur Liste,
 * deren Handlung er meldet: unten in der Listenspalte, in deren Breite. Die
 * Spalte bleibt frei wie eine Sperrzone (`keepout`), ihre Leisten ebenso.
 *
 * Rein, damit sie ohne Browser pruefbar ist.
 * @param input
 * @param input.stack  der Stapel an seinem Platz
 * @param input.list   die Listenspalte neben der Detailspalte
 * @param input.gap
 * @returns
 */
export function listColumnDock({ stack, list, gap }: { stack: { width: number }; list: { left: number; width: number }; gap: number }): { width: number; center: number } {
  const room = Math.max(list.width - 2 * gap, 0);
  const width = Math.min(stack.width, room) || stack.width;
  return { width, center: list.left + list.width / 2 };
}

/** Dialog oder Detailspalte: jede Flaeche, deren Leisten der Stapel frei haelt. */
const SURFACE_SELECTOR = `${DIALOG_SELECTOR}, ${PANE_SELECTOR}`;

/**
 * Sperrzone ausserhalb von Dialogen (#1917): was dieses Attribut traegt, haelt
 * der Stapel frei wie eine Bedienleiste. Siehe Kopf.
 */
export const KEEPOUT_SELECTOR = '[data-toast-keepout]';

/**
 * FLAECHEN, VOR DENEN DER STAPEL GANZ WEICHT (Critique R21): `[data-toast-yield]`.
 * Das Mehr-Blatt steht fast so hoch wie das Bild; es gab keine freie Lage, und
 * der Rueckgaengig-Toast landete oben auf Griff und Suche (gemessen 390x844:
 * Toast 12-66 ueber dem Blatt ab 32, die Suche ab 62). Das Blatt ist ein
 * Startpunkt in einen anderen Raum, keine Arbeit an der Seite, deren Meldung
 * der Toast ist. Solange es offen ist, nimmt der Stapel seine Toasts zurueck
 * (`inert`, wie beim Weichen vor einem Dialog) und haelt ihre Frist an
 * (`toast:hold`, utils/toast-show.ts) - mit dem Schliessen kommen sie mit der
 * Restfrist wieder, ein Rueckgaengig geht nicht verloren.
 */
export const YIELD_SELECTOR = '[data-toast-yield]';

/** Die ausgezeichneten Bedienleisten eines Dialogs (und der Detailspalte). */
export const ACTION_ZONE_SELECTOR =
  '.modal-panel__header, .modal-panel__footer, .modal-actions, [data-dialog-actions], '
  + '.split-view__detail-head, .split-view__detail-footer';

/**
 * Immer dazu: die Bedienelemente selbst. `summary` ist der Ausloeser einer
 * Klappe ("Weitere Einstellungen" im Budget-Dialog) und nimmt einen Klick wie
 * ein Knopf; lag der Toast darauf, traf ein Klick dort den Toast.
 */
const CONTROL_SELECTOR = 'button, [type="submit"], a[href], [role="button"], summary';

/** Rueckfall fuer einen Dialog ganz ohne Knoepfe (Datumswahl ohne Leiste). */
const FIELD_SELECTOR = 'input, select, textarea, [tabindex]:not([tabindex="-1"])';

function intersects(a: RectEdges, b: RectEdges): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function overlapArea(a: RectEdges, b: RectEdges): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Entscheidet die Lage des Stapels. Rein, damit sie ohne Browser pruefbar ist.
 *
 * @param input
 * @param input.viewport
 * @param input.gap              Abstand zu Dialogkanten und Bildrand (px)
 * @param [input.safeTop=0]      obere Sicherheitszone (px)
 * @param [input.safeBottom=0]   untere Sicherheitszone (px)
 * @param [input.safeLeft=0]     linke Sicherheitszone (px), nur fuer den Schritt zur Seite
 * @param [input.safeRight=0]    rechte Sicherheitszone (px), ebenso
 * @param input.stack    Lage des Stapels an seinem Platz
 * @param input.dockedHeight     Hoehe des Stapels in der Dialogbreite
 * @param input.dockedWidth
 * @param input.dockedCenter     waagerechte Mitte am Dialog
 * @param input.primary  der Dialog, an dem er sich ausrichtet
 * @param input.dialogs alle offenen Dialoge
 * @param input.zones   alle Bedienleisten
 * @param [input.keepClear=[]] Shell-Flaechen, die frei
 *        bleiben muessen, solange daneben Platz ist (die sichtbare untere Navigation)
 * @param [input.focused=null] das fokussierte Element im
 *        Dialog; es zaehlt wie eine Bedienleiste (WCAG 2.4.11)
 * @param [input.beside=true] Lage 2 und 3 (ueber und unter dem
 *        Dialog) erlaubt. Nicht an der Detailspalte: ueber ihr steht der
 *        Seitenkopf mit seinen Werkzeugen, unter ihr nichts.
 * @param [input.keepout=[]] Sperrzonen ausserhalb von
 *        Dialogen (`[data-toast-keepout]`, #1917). Sie zaehlen wie Bedienleisten,
 *        und der Stapel weicht ihnen auch, wenn er keinen Dialog beruehrt -
 *        dann ohne die Lagen am Dialog (2, 3 und 5), `primary` darf fehlen.
 * @param [input.sidestep=null] erlaubt den Schritt zur Seite (#1955) und nennt
 *        die bevorzugte Seite
 * @returns null = der Stapel bleibt,
 *          wo er steht; `covers` = auch diese Lage beruehrt eine Leiste;
 *          `left` nur beim Schritt zur Seite, sonst gilt `dockedCenter`
 */
export function chooseToastPlacement({
  viewport, gap, safeTop = 0, safeBottom = 0, safeLeft = 0, safeRight = 0,
  stack, dockedHeight, dockedWidth, dockedCenter,
  primary, dialogs, zones: marked, keepClear = [], focused = null, beside = true,
  keepout = [], sidestep = null,
}: PlacementInput): PlaceResult | null {
  const atDialog = dialogs.some((d) => intersects(stack, d));
  if (!atDialog && !keepout.some((k) => intersects(stack, k))) return null;
  const zones = [...marked, ...(focused ? [focused] : []), ...keepout];

  const h = dockedHeight;
  const left = dockedCenter - dockedWidth / 2;
  const right = dockedCenter + dockedWidth / 2;
  const minTop = safeTop + gap;
  const maxTop = viewport.height - safeBottom - gap - h;
  const at = (top: number): RectBox => ({ top, bottom: top + h, left, right, width: dockedWidth, height: h });
  const clear = (top: number, list: RectEdges[]): boolean => !list.some((r) => intersects(at(top), r));
  // Im Bild UND neben der Navigation: die Grundlage des Stapels haelt ihr
  // `--nav-bottom-height` frei, eine Lage am Dialog muss das ebenso. Ein
  // Popover (Detailansicht ab 768px) deckt sie nicht ab, ein Toast darauf
  // naehme ihre Tipps (Review an #1421).
  const inBounds = (top: number): boolean => top >= minTop && top <= maxTop;
  const inView = (top: number): boolean => inBounds(top) && clear(top, keepClear);

  const result = (top: number): PlaceResult => ({ top, covers: !clear(top, zones) });

  // 2. und 3.: neben dem Dialog, ohne ihn zu beruehren.
  for (const top of atDialog && beside ? [primary.top - gap - h, primary.bottom + gap] : []) {
    if (inView(top) && clear(top, dialogs)) return result(top);
  }

  // 4. Am eigenen Platz, solange dort keine Bedienleiste liegt.
  if (!zones.some((z) => intersects(stack, z))) return null;

  // Zur Seite (#1955): selbe Hoehe, volle Breite, neben einer Kante. Die
  // bevorzugte Seite zuerst, auf ihr der kuerzeste Weg.
  const row = stack.top;
  if (sidestep && inBounds(row)) {
    const blocked = [...zones, ...keepClear];
    const preferred = (x: number): boolean => (sidestep === 'right' ? x > left : x < left);
    const [x] = blocked
      .flatMap((z) => [z.right + gap, z.left - gap - dockedWidth])
      .filter((to) => to >= safeLeft + gap && to + dockedWidth <= viewport.width - safeRight - gap)
      .filter((to) => {
        const moved = { ...at(row), left: to, right: to + dockedWidth };
        return !blocked.some((z) => intersects(moved, z));
      })
      .sort((m, n) => Number(preferred(n)) - Number(preferred(m)) || Math.abs(m - left) - Math.abs(n - left));
    if (x !== undefined) return { top: row, left: x, covers: false };
  }

  // 5. Ueber der unteren Bedienleiste des Dialogs.
  const middle = atDialog ? primary.top + primary.height / 2 : 0;
  const lower = atDialog
    ? zones.filter((z) => z.top >= middle && z.left < primary.right && z.right > primary.left)
    : [];
  if (lower.length) {
    const top = Math.min(...lower.map((z) => z.top)) - gap - h;
    if (inView(top) && clear(top, zones)) return result(top);
  }

  // 6. Die naechste freie Lage an einer Kante - erst mit Abstand zur Leiste,
  // dann auf Stoss, wenn die Luecke fuer den Abstand zu schmal ist.
  const edgesAt = (margin: number): number[] => [minTop, maxTop, ...[...zones, ...keepClear]
    .flatMap((z) => [z.top - margin - h, z.bottom + margin])];
  const candidates = [...edgesAt(gap), ...edgesAt(0)].filter(inView);
  const nearest = (list: number[]): number | undefined => list
    .filter((top) => clear(top, zones))
    .sort((a, b) => Math.abs(a - stack.top) - Math.abs(b - stack.top))[0];
  const free = nearest(edgesAt(gap).filter(inView)) ?? nearest(edgesAt(0).filter(inView));
  if (free !== undefined) return result(free);

  // 7. Nichts ist frei: die kleinste verdeckte Flaeche, und immer im Bild -
  // neben der Navigation, wenn es das gibt, sonst auch auf ihr.
  if (maxTop < minTop) return result(minTop);
  const fallback = candidates.length
    ? candidates
    : [...edgesAt(gap), ...edgesAt(0)].filter(inBounds);
  let best = minTop;
  let bestArea = Infinity;
  for (const top of fallback.length ? fallback : [minTop]) {
    const area = zones.reduce((sum, z) => sum + overlapArea(at(top), z), 0);
    if (area < bestArea) {
      best = top;
      bestArea = area;
    }
  }
  return result(best);
}

/**
 * MUSS EIN DAUERHAFTER TOAST WEICHEN? (R9 M14) Ja, sobald die gewaehlte Lage
 * einen offenen Dialog beruehrt - auch dort, wo sie keine Bedienleiste
 * verdeckt (Lage 4 und 5 oben). Eine Rueckmeldung mit Frist darf dort fuenf
 * Sekunden stehen; eine Erinnerung stand dort dreissig, ueber dem Formular,
 * in dem jemand gerade schreibt. Neben dem Dialog (Lage 1 bis 3) bleibt sie
 * sichtbar. Rein, damit sie ohne Browser pruefbar ist.
 *
 * @param input
 * @param input.decision  Ergebnis von chooseToastPlacement
 * @param input.stack        Lage am eigenen Platz
 * @param input.dockedHeight
 * @param input.dockedWidth
 * @param input.dockedCenter
 * @param input.dialogs
 * @returns
 */
export function persistentToastMustYield({
  decision, stack, dockedHeight, dockedWidth, dockedCenter, dialogs,
}: YieldInput): boolean {
  const rect = decision
    ? {
      top: decision.top,
      bottom: decision.top + dockedHeight,
      left: dockedCenter - dockedWidth / 2,
      right: dockedCenter + dockedWidth / 2,
    }
    : stack;
  return dialogs.some((d) => intersects(rect, d));
}

function isOpen(el: Element): boolean {
  if (el.closest('[inert]')) return false;
  // OHNE `opacityProperty`: ein Dialog faehrt mit Deckkraft 0 ein, und gemessen
  // wird im ersten Frame nach dem Einfuegen. Mit ihr galt der Kalenderdialog
  // dort als geschlossen, und niemand fragte nach der Einfahrt wieder nach.
  const visible = typeof el.checkVisibility === 'function'
    ? el.checkVisibility({ visibilityProperty: true })
    : el.getClientRects().length > 0;
  if (!visible) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0
    && r.bottom > 0 && r.right > 0
    && r.top < document.documentElement.clientHeight
    && r.left < document.documentElement.clientWidth;
}

function openDialogs(): Element[] {
  return [...document.querySelectorAll(DIALOG_SELECTOR)].filter(isOpen);
}

const isModal = (d: Element): boolean => d.getAttribute('aria-modal') === 'true' || d.matches('.modal-panel, .dialog-surface');

/**
 * Die offenen Detailspalten - nur, solange kein modaler Dialog offen ist
 * (dessen Hintergrund deckt sie ab). Siehe PANE_SELECTOR.
 */
function openPanes(dialogEls: Element[]): Element[] {
  if (dialogEls.some(isModal)) return [];
  return [...document.querySelectorAll(PANE_SELECTOR)].filter(isOpen);
}

/** Dialoge und Detailspalten - alles, dessen Leisten der Stapel frei haelt. */
function openSurfaces(): Element[] {
  const dialogs = openDialogs();
  return [...dialogs, ...openPanes(dialogs)];
}

/**
 * Das sichtbare Rechteck eines Elements: beschnitten auf jeden scrollenden oder
 * schneidenden Vorfahren bis zum Dialog. Ein weggescrollter Knopf ist keine
 * Leiste - er liegt hinter dem Rand des Koerpers, nicht unter dem Toast.
 */
function clippedRect(el: Element, dialog: Element): RectBox | null {
  const r = el.getBoundingClientRect();
  let top = r.top;
  let bottom = r.bottom;
  let left = r.left;
  let right = r.right;
  for (let node = el.parentElement; node && node !== dialog.parentElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const c = node.getBoundingClientRect();
    top = Math.max(top, c.top);
    bottom = Math.min(bottom, c.bottom);
    left = Math.max(left, c.left);
    right = Math.min(right, c.right);
    if (node === dialog) break;
  }
  if (bottom - top <= 0 || right - left <= 0) return null;
  return { top, bottom, left, right, width: right - left, height: bottom - top };
}

/**
 * Das fokussierte Element, wenn es in einem der offenen Dialoge liegt -
 * beschnitten auf seinen sichtbaren Ausschnitt. Fokus auf `body`, ausserhalb
 * der Dialoge oder auf dem Dialog selbst (openModal fokussiert das Panel)
 * zaehlt nicht: dessen Rechteck ist der ganze Dialog.
 *
 * EIN VISUELL VERSTECKTES FELD ZEIGT SEINEN FOKUS AM LABEL (#1429-Folge). Die
 * Personen-Chips (`.user-ms`) verstecken ihre Checkbox als 1x1-Pixel am linken
 * Rand; den Fokusring traegt das Label. Frei gehalten wurde nur das Pixel, und
 * im Kalender-Editor lag bei 1280x900 jeder Chip beim Tab-Fokus unter dem
 * Toast. Ist das Feld hoechstens einen Pixel breit oder hoch, zaehlt deshalb
 * sein Label - das umschliessende oder das per `for` verbundene.
 */
function focusedRect(dialogEls: Element[]): RectBox | null {
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) return null;
  const dialog = active.closest(SURFACE_SELECTOR);
  if (!dialog || active === dialog || !dialogEls.includes(dialog)) return null;
  if (active.getClientRects().length === 0) return null;
  return clippedRect(visibleFocusTarget(active), dialog);
}

function visibleFocusTarget(active: Element): Element {
  const r = active.getBoundingClientRect();
  if (r.width > 1 && r.height > 1) return active;
  const label = active.closest('label') ?? (active as HTMLInputElement).labels?.[0];
  return label && label.getClientRects().length > 0 ? label : active;
}

function visibleRects(elements: Element[], dialog: Element): RectBox[] {
  return elements
    .filter((el) => el.getClientRects().length > 0)
    .map((el) => clippedRect(el, dialog))
    .filter(Boolean) as RectBox[];
}

/**
 * Die Bedienleisten eines Dialogs: die ausgezeichneten UND seine Knoepfe, und
 * nur wenn er beides nicht hat, seine Felder oder er selbst.
 */
function dialogZones(dialog: Element): RectBox[] {
  const own = (selector: string) => [...dialog.querySelectorAll(selector)]
    .filter((el) => el.closest(SURFACE_SELECTOR) === dialog);
  const zones = [
    ...visibleRects(own(ACTION_ZONE_SELECTOR), dialog),
    ...visibleRects(own(CONTROL_SELECTOR), dialog),
  ];
  if (zones.length) return zones;
  const fields = visibleRects(own(FIELD_SELECTOR), dialog);
  return fields.length ? fields : [dialog.getBoundingClientRect()];
}

/**
 * Shell-Flaechen, die der Stapel frei laesst: die untere Navigation, solange
 * sie sichtbar ist und kein Dialog-Hintergrund ueber ihr liegt. Ein modales
 * Overlay deckt sie ab (dann ist sie ohnehin nicht zu erreichen), ein Popover
 * nicht.
 */
function uncoveredChrome(): DOMRect[] {
  const nav = document.querySelector('.nav-bottom');
  if (!nav || nav.getClientRects().length === 0) return [];
  const r = nav.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return [];
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return hit && nav.contains(hit) ? [r] : [];
}

/**
 * Die Sperrzonen der Seite (#1917), beschnitten auf ihren sichtbaren Ausschnitt:
 * eine weggescrollte Uhr liegt hinter dem Rand, nicht unter dem Toast. Unter
 * einem modalen Dialog zaehlen sie nicht (sein Hintergrund deckt sie ab), in
 * einem `inert`-Zweig auch nicht.
 */
function keepoutElements(dialogEls: Element[]): Element[] {
  if (dialogEls.some(isModal)) return [];
  return [...document.querySelectorAll(KEEPOUT_SELECTOR)].filter(isOpen);
}

function keepoutRects(elements: Element[]): RectBox[] {
  return visibleRects(elements, document.documentElement);
}

function pxProperty(el: object, name: string): number {
  const value = parseFloat(getComputedStyle(el as Element).getPropertyValue(name));
  return Number.isFinite(value) ? value : 0;
}

/**
 * WANN EIN TOAST KAM, nicht wo er steht. Der Stapel haengt die bestimmte
 * Live-Region (Fehler, Warnungen) immer HINTER die hoefliche (Erinnerungen);
 * wer "den letzten" nach DOM-Reihenfolge behielt, behielt deshalb jede
 * Fehlermeldung und nahm die Erinnerung zurueck, die gerade eingetroffen war
 * (Review an #1421). Die Beobachtung des Stapels vergibt die Nummer beim
 * Einfuegen.
 */
const ARRIVAL = new WeakMap<ToastLike, number>();
let arrivalCount = 0;

function noteArrivals(records: MutationRecord[]): void {
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      const toasts: ToastLike[] = (node as Element).matches('.toast') ? [node as Element] : [...(node as Element).querySelectorAll('.toast')];
      for (const toast of toasts) if (!ARRIVAL.has(toast)) ARRIVAL.set(toast, ++arrivalCount);
    }
  }
}

/** Der Stapel nimmt zurueckgenommene Toasts wieder auf. */
function untuck(stack: StackElement): void {
  for (const toast of stack.querySelectorAll('.toast--tucked')) {
    toast.classList.remove('toast--tucked');
    toast.inert = false;
  }
}

/**
 * Nimmt alle Toasts bis auf den juengsten zurueck. Sie bleiben im Dokument,
 * sind aber `inert`: ihre Knoepfe (Verwerfen, Oeffnen) waren sonst per Tab
 * erreichbar - unsichtbar, ohne Fokusring, unter einem Dialog ohne Fokusfalle
 * wie der Symbolwahl im Kalender (Review an #1421). Gibt zurueck, ob sich
 * etwas geaendert hat.
 */
function tuckAllButNewest(stack: StackElement): boolean {
  // Schon zurueckgenommene (ein dauerhafter Toast, der dem Dialog weicht)
  // zaehlen nicht mit - sonst bliebe ausgerechnet er als der „juengste" stehen.
  const toasts = [...stack.querySelectorAll('.toast')]
    .filter((t) => !t.classList.contains('toast--tucked') && t.getClientRects!().length > 0);
  if (toasts.length < 2) return false;
  // Ohne Nummer (vor der Beobachtung eingefuegt) gilt ein Toast als aelter als
  // jeder nummerierte, und unter diesen entscheidet die DOM-Reihenfolge.
  const rank = (i: number): number => ARRIVAL.get(toasts[i]) ?? i - toasts.length;
  let newestIndex = 0;
  for (let i = 1; i < toasts.length; i += 1) if (rank(i) > rank(newestIndex)) newestIndex = i;
  const newest = toasts[newestIndex];
  for (const toast of toasts) {
    if (toast === newest) continue;
    toast.classList.add('toast--tucked');
    toast.inert = true;
  }
  return true;
}

function undock(stack: StackElement): void {
  untuck(stack);
  clearDock(stack);
}

/** Weicht vor einer offenen `[data-toast-yield]`-Flaeche: zurueck und Frist angehalten. */
function yieldStack(stack: StackElement): void {
  for (const toast of stack.querySelectorAll('.toast')) {
    if (toast.dataset!.toastYielded) continue;
    toast.dataset!.toastYielded = '1';
    toast.classList.add('toast--tucked');
    toast.inert = true;
    toast.dispatchEvent!(new CustomEvent('toast:hold'));
  }
}

/** Die Flaeche ist zu: die geweichten Toasts kommen mit ihrer Restfrist wieder. */
function releaseYield(stack: StackElement): void {
  for (const toast of stack.querySelectorAll('.toast[data-toast-yielded]')) {
    delete toast.dataset!.toastYielded;
    toast.classList.remove('toast--tucked');
    toast.inert = false;
    toast.dispatchEvent!(new CustomEvent('toast:release'));
  }
}

/** Der Stapel steht wieder an seinem Platz; Zurueckgenommenes bleibt es. */
function clearDock(stack: StackElement): void {
  delete stack.dataset.dock;
  stack.style.removeProperty('--toast-dock-top');
  stack.style.removeProperty('--toast-dock-center');
  stack.style.removeProperty('--toast-dock-width');
}

/**
 * Misst und setzt die Lage des Stapels einmal. Gibt die gewaehlte Lage zurueck
 * (oder null, wenn er an seinem Platz bleibt).
 * @param stack
 */
export function placeToastStack(stack: StackElement): PlaceResult | null {
  if ([...document.querySelectorAll(YIELD_SELECTOR)].some(isOpen)) {
    yieldStack(stack);
    clearDock(stack);
    return null;
  }
  releaseYield(stack);
  undock(stack);
  const rect = stack.getBoundingClientRect();
  if (rect.height === 0) return null;

  const realDialogs = openDialogs();
  const panes = openPanes(realDialogs);
  const keepout = keepoutRects(keepoutElements(realDialogs));
  // Ohne Dialog, mit Detailspalte: unten in die Listenspalte (D18, listColumnDock).
  if (!realDialogs.length && panes.length) return placeBesidePane(stack, rect, panes, keepout);
  const dialogEls = [...realDialogs, ...panes];
  if (!dialogEls.length && !keepout.length) return null;
  // Ausgerichtet wird am obersten MODALEN Dialog; eine Datumswahl oder ein
  // Popover in ihm bekommt keine eigene Lage, zaehlt aber als Bedienflaeche.
  // Ohne Dialog richtet sich der Stapel an der Detailspalte aus.
  const modal = realDialogs.filter(isModal);
  const candidates = modal.length ? modal : (realDialogs.length ? realDialogs : dialogEls);
  const primaryEl = candidates[candidates.length - 1];

  const dialogs = dialogEls.map((d) => d.getBoundingClientRect());
  // Ein Dialog, in dem ein anderer offen ist (die Dokumentauswahl im
  // Aufgabenformular), liegt unter ihm; seine Leisten sind dann nicht zu
  // erreichen und nehmen dem Stapel nur Platz.
  const zones = dialogEls
    .filter((d) => !dialogEls.some((other) => other !== d && d.contains(other)))
    .flatMap(dialogZones);

  const viewport = {
    width: document.documentElement.clientWidth,
    height: document.documentElement.clientHeight,
  };
  const gap = pxProperty(stack, '--toast-dock-gap');
  // AUSGERICHTET WIRD AM DIALOG NUR, WENN DER STAPEL IHN BERUEHRT. Weicht er
  // allein einer Sperrzone (#1917), behaelt er die Breite seines Platzes und
  // rueckt nur neben die Zone (#1955) oder senkrecht in seiner Mitte. Ohne Sperrzone ist der Fall derselbe wie zuvor: beruehrt der Stapel
  // keinen Dialog, bleibt er stehen, gleich in welcher Breite gemessen wurde.
  const atDialog = dialogs.some((d) => intersects(rect, d));
  const primary = atDialog ? primaryEl.getBoundingClientRect() : rect;
  const width = atDialog
    ? Math.min(rect.width, Math.max(primary.width - 2 * gap, 0)) || rect.width
    : rect.width;
  const half = width / 2;
  const center = atDialog
    ? Math.min(Math.max(primary.left + primary.width / 2, gap + half), viewport.width - gap - half)
    : rect.left + half;

  // In der Dialogbreite messen: ein schmalerer Stapel bricht um und wird hoeher.
  stack.style.setProperty('--toast-dock-width', `${width}px`);
  stack.style.setProperty('--toast-dock-center', `${center}px`);
  stack.dataset.dock = 'measure';

  const input = {
    viewport,
    gap,
    safeTop: pxProperty(document.documentElement, '--safe-area-inset-top'),
    safeBottom: pxProperty(document.documentElement, '--safe-area-inset-bottom'),
    safeLeft: pxProperty(document.documentElement, '--safe-area-inset-left'),
    safeRight: pxProperty(document.documentElement, '--safe-area-inset-right'),
    stack: rect,
    dockedHeight: stack.getBoundingClientRect().height,
    dockedWidth: width,
    dockedCenter: center,
    primary,
    dialogs,
    zones,
    keepClear: uncoveredChrome(),
    focused: focusedRect(dialogEls),
    beside: realDialogs.length > 0,
    keepout,
    // Zur Seite nur ohne Dialog und Detailspalte (#1955): dort aendert sich nichts.
    sidestep: dialogEls.length ? null : inlineEndSide(),
  };
  let decision = chooseToastPlacement(input);
  // Kein freier Platz fuer den ganzen Stapel: nur der letzte Toast bleibt sichtbar.
  if (decision?.covers && tuckAllButNewest(stack)) {
    decision = chooseToastPlacement({ ...input, dockedHeight: stack.getBoundingClientRect().height });
  }
  // Ein dauerhafter Toast, dessen Lage den Dialog beruehrt, weicht ganz (R9
  // M14) - zurueckgenommen wie oben, er kommt mit dem Schliessen wieder. Der
  // Rest des Stapels sucht seine Lage danach ohne ihn, von vorn.
  const persistent = [...stack.querySelectorAll(PERSISTENT_TOAST_SELECTOR)]
    .filter((t) => t.getClientRects!().length > 0);
  // Nur ein echter Dialog laesst ihn weichen, nicht die Detailspalte.
  const yielded = persistent.length > 0 && realDialogs.length > 0 && persistentToastMustYield({
    ...input,
    decision,
    dockedHeight: stack.getBoundingClientRect().height,
    dialogs: realDialogs.map((d) => d.getBoundingClientRect()),
  });
  if (yielded) {
    untuck(stack);
    for (const toast of persistent) {
      toast.classList.add('toast--tucked');
      toast.inert = true;
    }
    const rest = [...stack.querySelectorAll('.toast')].some((t) => !t.classList.contains('toast--tucked'));
    if (!rest) {
      clearDock(stack);
      return null;
    }
    const again = { ...input, stack: stack.getBoundingClientRect(), dockedHeight: stack.getBoundingClientRect().height };
    decision = chooseToastPlacement(again);
    if (decision?.covers && tuckAllButNewest(stack)) {
      decision = chooseToastPlacement({ ...again, dockedHeight: stack.getBoundingClientRect().height });
    }
  }
  if (!decision) {
    if (yielded) clearDock(stack);
    else undock(stack);
    return null;
  }
  stack.style.setProperty('--toast-dock-top', `${decision.top}px`);
  if (decision.left !== undefined) {
    stack.style.setProperty('--toast-dock-center', `${decision.left + width / 2}px`);
  }
  stack.dataset.dock = 'placed';
  return decision;
}

/** Das Zeilenende der Schreibrichtung: LTR rechts, RTL links. */
const inlineEndSide = (): 'left' | 'right' => (document.documentElement.dir === 'rtl' ? 'left' : 'right');

/**
 * Der Stapel neben der Detailspalte (D18): in Breite und Mitte der Listenspalte,
 * senkrecht an seinem Platz - es sei denn, dort liegt eine Sperrzone oder die
 * Spalte selbst; dann sucht chooseToastPlacement die naechste freie Hoehe.
 */
function placeBesidePane(stack: StackElement, rect: RectBox, panes: Element[], keepout: RectBox[]): PlaceResult | null {
  const pane = panes[panes.length - 1];
  const list = pane.closest('.split-view')?.querySelector('.split-view__list');
  const listRect = list && list.getClientRects().length > 0 ? list.getBoundingClientRect() : null;
  if (!listRect || listRect.width === 0) {
    clearDock(stack);
    return null;
  }
  const gap = pxProperty(stack, '--toast-dock-gap');
  const { width, center } = listColumnDock({ stack: rect, list: listRect, gap });
  stack.style.setProperty('--toast-dock-width', `${width}px`);
  stack.style.setProperty('--toast-dock-center', `${center}px`);
  stack.dataset.dock = 'measure';
  const height = stack.getBoundingClientRect().height;
  const at = { top: rect.bottom - height, bottom: rect.bottom, left: center - width / 2, right: center + width / 2, width, height };
  const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
  const paneZones = panes.flatMap((p) => [p.getBoundingClientRect(), ...dialogZones(p)]);
  const decision = chooseToastPlacement({
    viewport,
    gap,
    safeTop: pxProperty(document.documentElement, '--safe-area-inset-top'),
    safeBottom: pxProperty(document.documentElement, '--safe-area-inset-bottom'),
    stack: at,
    dockedHeight: height,
    dockedWidth: width,
    dockedCenter: center,
    primary: at,
    dialogs: [],
    zones: [],
    keepClear: uncoveredChrome(),
    focused: null,
    beside: false,
    keepout: [...keepout, ...paneZones],
  });
  stack.style.setProperty('--toast-dock-top', `${decision ? decision.top : at.top}px`);
  stack.dataset.dock = 'placed';
  return decision ?? { top: at.top, covers: false };
}

/**
 * Haelt die Lage des Stapels aktuell: wenn ein Toast kommt oder geht, ein
 * Dialog auf- oder zugeht, sich seine Groesse aendert oder er fertig
 * eingefahren ist (die Einfahrt skaliert und verschiebt das Panel, gemessen
 * wird deshalb erst nach `animationend`). Einmal je Frame, und nur, solange
 * etwas im Stapel steht.
 *
 * @param stack
 * @returns baut die Beobachter wieder ab
 */
export function watchToastPlacement(stack: HTMLElement): () => void {
  let frame = 0;
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : null;
  const dialogMutations = new MutationObserver(() => schedule());
  let observedDialogs: Element[] = [];
  let observedKeepouts: Element[] = [];
  const occupied = () => Boolean(stack.querySelector(':scope > :not(:empty)'));

  function observeDialogs() {
    const current = occupied() ? openSurfaces() : [];
    // Sperrzonen (#1917) wachsen und wandern ohne Umbau des Dokuments: der Fuss
    // der Wand bricht um, die Uhr scrollt mit der Flaeche weg. Ihre Groesse
    // sieht derselbe Beobachter wie die der Dialoge, den Scroll `onScroll`.
    const zones = occupied() ? keepoutElements(current) : [];
    const same = (a: Element[], b: Element[]): boolean => a.length === b.length && a.every((el, i) => el === b[i]);
    if (same(current, observedDialogs) && same(zones, observedKeepouts)) return;
    observedDialogs = current;
    observedKeepouts = zones;
    dialogMutations.disconnect();
    resize?.disconnect();
    resize?.observe(stack);
    for (const d of current) {
      // Nur Attribute: Knoten, die kommen und gehen, sieht schon der
      // Beobachter am Dokument.
      dialogMutations.observe(d.closest('.modal-overlay') ?? d, {
        subtree: true, attributes: true, attributeFilter: ['inert', 'hidden', 'class'],
      });
      resize?.observe(d);
    }
    for (const zone of zones) resize?.observe(zone);
  }

  function run() {
    frame = 0;
    placeToastStack(stack);
    observeDialogs();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(run);
  }

  const stackMutations = new MutationObserver((records) => {
    noteArrivals(records);
    schedule();
  });
  stackMutations.observe(stack, { childList: true, subtree: true });
  // Der ganze Baum unter `body`, nicht nur seine Kinder: Dialoge entstehen auch
  // tiefer (das Onboarding in der Shell, die Auswahlfenster in einem Formular).
  // Waehrend der Stapel leer ist, kostet ein Umbau damit nur diese eine Abfrage.
  const documentMutations = new MutationObserver(() => {
    if (occupied() || stack.dataset.dock) schedule();
  });
  documentMutations.observe(document.body, { childList: true, subtree: true });
  resize?.observe(stack);

  // Nach JEDER Einfahrt neu messen, solange etwas im Stapel steht - nicht nur,
  // wenn schon ein Dialog bekannt ist: der erste Blick faellt in dessen Einfahrt.
  const onSettled = () => { if (occupied()) schedule(); };
  window.addEventListener('resize', schedule);
  // Die Bildschirmtastatur verkleinert nur den sichtbaren Ausschnitt.
  window.visualViewport?.addEventListener('resize', onSettled);
  document.addEventListener('animationend', onSettled, true);
  document.addEventListener('transitionend', onSettled, true);
  // Der Koerper eines Dialogs scrollt, und mit ihm wandern seine Knoepfe unter
  // den Stapel (Einkauf, Artikel-Details bei 1280x700). Scroll bubbelt nicht,
  // daher in der Capture-Phase; passiv und je Frame einmal.
  // Beim Scrollen der Seite ohne Dialog gibt es nichts zu messen: ohne offenen
  // Dialog, ohne Sperrzone und ohne gesetzte Lage steigt der Beobachter vor
  // jeder Messung aus.
  const onScroll = () => {
    if (!stack.dataset.dock && !observedDialogs.length && !observedKeepouts.length) return;
    onSettled();
  };
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  // Das fokussierte Feld zaehlt als Bedienflaeche (WCAG 2.4.11): ein Tab in
  // einem Dialog misst neu. Fokus ohne offenen Dialog oder ausserhalb von ihm
  // steigt vor jeder Messung aus.
  const onFocus = (event: Event) => {
    if (!observedDialogs.some((d) => d.contains(event.target as Node | null))) return;
    schedule();
  };
  document.addEventListener('focusin', onFocus);
  schedule();

  return () => {
    if (frame) cancelAnimationFrame(frame);
    stackMutations.disconnect();
    documentMutations.disconnect();
    dialogMutations.disconnect();
    resize?.disconnect();
    window.removeEventListener('resize', schedule);
    window.visualViewport?.removeEventListener('resize', onSettled);
    document.removeEventListener('scroll', onScroll, { capture: true });
    document.removeEventListener('focusin', onFocus);
    document.removeEventListener('animationend', onSettled, true);
    document.removeEventListener('transitionend', onSettled, true);
    undock(stack);
  };
}
