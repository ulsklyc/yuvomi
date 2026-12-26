/**
 * Modul: Symbolleiste mit rovingem tabindex (APG toolbar)
 * Zweck: Eine Gruppe sichtbarer Aktionen ist EIN Tab-Stopp; die Pfeiltasten
 *        laufen innerhalb der Gruppe. Gebaut fuer die Aktionen je Dokument
 *        (Critique 2026-09-25, Sam: drei Tab-Stopps je Dokument, 27 bei neun
 *        Dokumenten) - die Aktionen bleiben sichtbar und klickbar, nur die
 *        Tab-Taste springt von Dokument zu Dokument.
 * Abhaengigkeiten: keine. `rovingIndex` ist rein und laeuft in
 *        test:documents-ux als Programm; `wireRovingToolbars` haengt einen
 *        einzigen delegierten Listener an den Traeger, damit ein Neuzeichnen
 *        der Liste keinen Listener je Zeile hinterlaesst.
 *
 * Markup-Vertrag: `[role="toolbar"]` mit genau einem Eintrag `tabindex="0"`
 * und allen weiteren auf `tabindex="-1"`.
 */

type RovingMeasured = { getClientRects(): ArrayLike<unknown> };
type RovingStopItem = RovingMeasured & { tabIndex: number };
type RovingToolbarLike = {
  querySelector(selector: string): RovingStopItem | null;
  querySelectorAll(selector: string): Iterable<RovingStopItem>;
};
type RovingRootLike = { querySelectorAll(selector: string): Iterable<RovingToolbarLike> };
type RovingWireRoot = {
  dataset: Record<string, string | undefined>;
  addEventListener(type: string, listener: (event: Event) => void): void;
  querySelectorAll(selector: string): Iterable<unknown>;
};

/**
 * Wohin eine Taste den Fokus in einer Leiste mit `count` Eintraegen schickt.
 * Links/Rechts laufen im Kreis, Pos1/Ende springen an den Rand. Hoch und
 * Runter gehoeren NICHT dazu: eine waagerechte Leiste in einer scrollenden
 * Liste nimmt der Seite nicht das Scrollen weg.
 *
 * @returns  neuer Index, oder null, wenn die Taste nicht zur Leiste gehoert
 */
export function rovingIndex(key: string, index: number, count: number): number | null {
  if (!count) return null;
  if (key === 'ArrowRight') return (index + 1) % count;
  if (key === 'ArrowLeft') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** Die bedienbaren Eintraege einer Leiste - ausgeblendete (display: none) zaehlen nicht. */
export function toolbarItems(toolbar: Element): HTMLElement[];
export function toolbarItems<T extends RovingMeasured>(toolbar: { querySelectorAll(selector: string): Iterable<T> }): T[];
export function toolbarItems(toolbar: { querySelectorAll(selector: string): Iterable<RovingMeasured> }): RovingMeasured[] {
  return [...toolbar.querySelectorAll('[tabindex]')].filter((el) => el.getClientRects().length > 0);
}

/** Den Tab-Stopp der Leiste auf `target` legen. */
function setStop(toolbar: Element | RovingToolbarLike, target: Element | RovingStopItem): void {
  for (const el of (toolbar as RovingToolbarLike).querySelectorAll('[tabindex]')) el.tabIndex = el === target ? 0 : -1;
}

/**
 * Verdrahtet alle `[role="toolbar"]` unter `root` - einmal je Traeger. Faellt
 * der Tab-Stopp auf einen ausgeblendeten Eintrag (Herunterladen unter 30rem),
 * waere die Leiste per Tab unerreichbar; deshalb greift beim Fokus-Eintritt
 * und bei jeder Taste der erste SICHTBARE Eintrag.
 */
export function wireRovingToolbars(root: HTMLElement | null | undefined): void;
export function wireRovingToolbars(root: RovingWireRoot | null | undefined): void;
export function wireRovingToolbars(root: HTMLElement | RovingWireRoot | null | undefined): void {
  if (!root || root.dataset.rovingToolbars === 'wired') return;
  root.dataset.rovingToolbars = 'wired';
  root.addEventListener('keydown', (event) => {
    const toolbar = (event.target as Element).closest?.<HTMLElement>('[role="toolbar"]');
    if (!toolbar || !(root as HTMLElement).contains(toolbar)) return;
    const items = toolbarItems(toolbar);
    const next = rovingIndex((event as KeyboardEvent).key, Math.max(0, items.indexOf(event.target as HTMLElement)), items.length);
    if (next === null) return;
    event.preventDefault();
    setStop(toolbar, items[next]);
    items[next].focus();
  });
  // Ein Klick oder Fokus auf einen Eintrag macht ihn zum Einstieg der Leiste:
  // wer zurueck-tabbt, landet dort, wo er zuletzt war.
  root.addEventListener('focusin', (event) => {
    const toolbar = (event.target as Element).closest?.<HTMLElement>('[role="toolbar"]');
    if (!toolbar || !(root as HTMLElement).contains(toolbar) || !(event.target as Element).matches('[tabindex]')) return;
    setStop(toolbar, event.target as Element);
  });
  // WAS SICHTBAR IST, ENTSCHEIDET DIE BREITE, NICHT DAS ZEICHNEN. Unter 30rem
  // blenden die Dokumentzeilen Auge und Herunterladen aus (Re-Critique
  // 2026-09-25). Wer breit anfaengt und schmal wird - Drehen, Fenster, die
  // Ordnerleiste klappt auf -, hat den Einstieg noch auf dem Auge, und ein
  // Einstieg auf display: none nimmt die ganze Leiste aus der Tab-Kette. Der
  // Traeger aendert dabei seine Groesse, also zieht das der Beobachter nach.
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => repairRovingStops(root as HTMLElement)).observe(root as HTMLElement);
  }
}

/**
 * Nach dem Zeichnen: steht der Einstieg einer Leiste auf einem ausgeblendeten
 * Eintrag, rueckt er auf den ersten sichtbaren.
 */
export function repairRovingStops(root: Element | null | undefined): void;
export function repairRovingStops(root: RovingRootLike | null | undefined): void;
export function repairRovingStops(root: Element | RovingRootLike | null | undefined): void {
  // Je Satz von Eintraegen EINMAL messen: Leisten derselben Liste mit denselben
  // Eintraegen blenden dieselben aus. Je Zeile gefragt, legte jede Frage in
  // einer aufgeschobenen Zeile (content-visibility) deren Layout nach.
  const seen = new Map<string, boolean[]>();
  for (const toolbar of (root as RovingRootLike | null | undefined)?.querySelectorAll('[role="toolbar"]') ?? []) {
    const items = [...toolbar.querySelectorAll('[tabindex]')];
    const key = shapeOf(toolbar, items);
    let shown = key === null ? undefined : seen.get(key);
    if (!shown) {
      shown = items.map((el) => el.getClientRects().length > 0);
      // Eine ganz ausgeblendete Leiste sagt nichts ueber die anderen.
      if (key !== null && shown.includes(true)) seen.set(key, shown);
    }
    const stop = items.findIndex((el) => el.tabIndex === 0);
    if (stop >= 0 && shown[stop]) continue;
    const first = items[shown.indexOf(true)];
    if (first) setStop(toolbar, first);
  }
}

/**
 * Woran die Sichtbarkeit haengt: `data-read-bar` an der Leiste (documents.css)
 * und die Art jedes Eintrags. null: nicht erkennbar, dann wird gemessen.
 */
function shapeOf(toolbar: RovingToolbarLike, items: RovingStopItem[]): string | null {
  const kinds: string[] = [];
  for (const el of items as (RovingStopItem & Partial<HTMLElement>)[]) {
    if (!el.getAttribute) return null;
    kinds.push(`${el.tagName} ${el.getAttribute('data-action')} ${el.hidden}`);
  }
  return `${(toolbar as Partial<Element>).hasAttribute?.('data-read-bar')} ${kinds.join()}`;
}

/**
 * Der Einstieg der ersten Leiste unter `root`, sofern er sichtbar ist - das
 * Ziel der Sprungmarke "Zu den Dokumenten". Vorher `repairRovingStops`
 * gelaufen, ist das der erste sichtbare Eintrag des ersten Dokuments.
 *
 * @returns
 */
export function firstRovingStop(root: Element | null | undefined): HTMLElement | null;
export function firstRovingStop(root: RovingRootLike | null | undefined): RovingStopItem | null;
export function firstRovingStop(root: Element | RovingRootLike | null | undefined): RovingStopItem | null {
  for (const toolbar of (root as RovingRootLike | null | undefined)?.querySelectorAll('[role="toolbar"]') ?? []) {
    const stop = toolbar.querySelector('[tabindex="0"]');
    if (stop && stop.getClientRects().length > 0) return stop;
  }
  return null;
}
