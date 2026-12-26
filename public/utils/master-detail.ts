/**
 * Modul: Liste + Detail (Master/Detail im Mac-Stil)
 * Zweck: Der geteilte Baustein des Breitenregimes „Liste + Detail"
 *        (DESIGN.md, Breitenregel). Ab einer Modulflaeche von 65rem steht links
 *        die Liste, rechts das Detail der AUSGEWAEHLTEN Zeile - wie in Mail,
 *        Erinnerungen und Kontakte. Darunter bleibt alles, wie es ist: die
 *        Zeile oeffnet ihr Modal, Sheet oder ihren Aufklapper.
 * Abhaengigkeiten: utils/empty-state.ts, i18n.js (Fehlerzustand der Spalte)
 *
 * WER WAS BESITZT
 *   - Die GEOMETRIE gehoert der Shell (`.split-view` in layout.css): eine
 *     Container Query auf die Modulflaeche entscheidet, ob die Detailspalte
 *     steht. Ein Modul setzt keine Breite und keinen Breakpoint.
 *   - Der ZUSTAND gehoert diesem Baustein: welche Zeile ausgewaehlt ist, die
 *     Adresse (`?open=`), Zurueck-Taste, Pfeiltasten, Enter/Esc, Leerzustand.
 *   - Der INHALT gehoert dem Modul: `renderDetail()` zeichnet das Detail in
 *     den Koerper der Spalte - am besten ueber `openDetailView({ pane })` aus
 *     components/detail-view/index.ts, dasselbe Markup wie im Popover und im Sheet.
 *
 * OB DIE SPALTE STEHT, ENTSCHEIDET DAS CSS, NICHT DIESE DATEI. `matchMedia`
 * kennt keine Container Queries, und eine zweite Schwelle hier liefe der im
 * Stylesheet davon. Der Baustein fragt deshalb die gerechnete Darstellung der
 * Detailspalte ab (`display: none` unter der Schwelle) und hoert per
 * ResizeObserver auf Wechsel.
 *
 * API
 *   splitViewDetailHtml({ id, label, empty })  -> Markup der rechten Spalte
 *   mountMasterDetail({ root, list, ... })     -> Handle, siehe dort
 *   handleMasterDetailPopstate()               -> vom Router (popstate)
 *   detailPaneHeaderEl({ title, actions })     -> Kopf der Detailspalte
 *   setSelectionBulk(handle, spec|null)        -> Sammelaktionen einer Auswahl:
 *        in der Spalte als „N ausgewaehlt" (Muster Mail), darunter als Pille
 */

import { esc } from '/utils/html.ts';
import { emptyStateEl, mountLoadError } from '/utils/empty-state.ts';
import { t } from '/i18n.js';
import { swapContent } from '/utils/content-swap.ts';
import { setBulkPill, clearBulkPill, setBulkPane } from '/utils/bulk-pill.ts';
import { dockNextModal } from '/components/modal/dock.ts';
import { onceOverlaysClosed } from '/utils/overlay-history.ts';

type DetailId = string | number | null | undefined;
type HistoryMode = 'push' | 'replace' | 'none';
type SelectOptions = { history?: HistoryMode; focus?: 'row' | 'detail' | false };
type ClearOptions = { history?: HistoryMode; repick?: boolean };
type BulkSpec = Parameters<typeof setBulkPill>[0];
type DetailAction = {
  label?: string;
  icon?: string;
  variant?: string;
  id?: string;
  iconOnly?: boolean;
  dock?: boolean;
  hidden?: boolean;
  onClick?: (ctx: { button: HTMLButtonElement }) => unknown;
};
type DetailEmpty = { icon?: string; title?: string; hint?: string };
type AddressAdapter = {
  read: (loc: Location) => string | null | undefined;
  href: (id: string | null) => string;
};
type MasterDetailOptions = {
  root: HTMLElement;
  list?: HTMLElement | null;
  param?: string;
  renderDetail?: (id: string, body: HTMLElement, ctx: { signal: AbortSignal }) => unknown;
  openNarrow?: (id: string, trigger: HTMLElement | null | undefined, ctx: { signal: AbortSignal }) => unknown;
  onEnter?: (id: string) => unknown;
  onModeChange?: (state: { split: boolean; selectedId: string | null }) => unknown;
  narrow?: 'sheet' | 'accordion';
  deepLinkNarrow?: boolean;
  claimInitial?: boolean;
  onNarrowSync?: (id: string) => unknown;
  onDeselect?: () => unknown;
  preselect?: boolean | ((ids: string[]) => string | null);
  address?: AddressAdapter | null;
  signal?: AbortSignal | null;
  splitMedia?: string | null;
};
interface MasterDetailHandle {
  open: (id: DetailId, trigger?: HTMLElement | null) => void;
  select: (id: DetailId, opts?: SelectOptions) => void;
  clear: (opts?: ClearOptions) => void;
  refresh: (opts?: { repaint?: boolean }) => void;
  destroy: () => void;
  isSplit: () => boolean;
  setBulk: (spec: BulkSpec | null) => void;
  selectedId: () => string | null;
}
type InternalHandle = MasterDetailHandle & {
  _pathname: string;
  _root: HTMLElement;
  _syncFromUrl: () => void;
  _ownsAddress: () => boolean;
};

/** Wie lange die Ansage der Auswahlzahl wartet: schnelles Tippen sagt nur die letzte Zahl. */
const BULK_ANNOUNCE_MS = 400;

/** Die eine lebende Instanz. Es gibt je Seite hoechstens eine Liste + Detail. */
let active: InternalHandle | null = null;

/**
 * Markup der rechten Spalte: Leerzustand und (leerer) Detail-Koerper.
 *
 * Der Leerzustand ist ruhig und kurz („Waehle einen Kontakt") - er steht nur,
 * solange nichts ausgewaehlt ist, und sagt, was die Spalte tut.
 *
 * @param opts
 * @param opts.id                 Praefix fuer IDs, z.B. `contacts`
 * @param opts.label              Zugaenglicher Name der Spalte
 * @param opts.empty
 * @returns
 */
export function splitViewDetailHtml({ id, label, empty = {} }: { id: string; label: string; empty?: DetailEmpty }): string {
  const emptyBox = emptyStateEl({
    icon: empty.icon,
    title: empty.title,
    description: empty.hint,
    className: 'split-view__empty-state',
  });
  return `
    <section class="split-view__detail" id="${esc(id)}-detail" aria-label="${esc(label)}" tabindex="-1">
      <div class="split-view__empty" data-md-empty>${emptyBox.outerHTML}</div>
      <div class="split-view__detail-body" data-md-body hidden></div>
    </section>`;
}

/**
 * Kopf der Detailspalte: Titel links, Aktionen rechts - der eigene Kopf, den
 * Mail ueber der Nachricht fuehrt. Per DOM-API, weil der Titel Nutzerdaten ist.
 *
 * @param opts
 * @param opts.title
 * @param [opts.actions]
 *   `dock`: die Aktion oeffnet ein Formular, das sich in DIESE Spalte legt
 *   statt als Fenster darueber („Bearbeiten", Critique R19; components/modal.js,
 *   dockNextModal). Unter der Schwelle steht die Spalte nicht - dann bleibt es
 *   das Modal.
 * @returns
 */
export function detailPaneHeaderEl({ title = '', actions = [] }: { title?: string; actions?: DetailAction[] } = {}): HTMLElement {
  const head = document.createElement('header');
  head.className = 'split-view__detail-head';
  const h = document.createElement('h2');
  h.className = 'split-view__detail-title';
  h.textContent = title;
  head.appendChild(h);
  const visible = actions.filter((a) => a && !a.hidden);
  if (visible.length) {
    const bar = document.createElement('div');
    bar.className = 'split-view__detail-actions';
    for (const action of visible) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn btn--${action.variant ?? 'secondary'}${action.iconOnly ? ' btn--icon' : ''}`;
      if (action.id) btn.id = action.id;
      if (action.icon) {
        const i = document.createElement('i');
        i.className = 'icon-md';
        i.dataset.lucide = action.icon;
        i.setAttribute('aria-hidden', 'true');
        btn.appendChild(i);
      }
      if (action.iconOnly) {
        btn.setAttribute('aria-label', action.label ?? '');
        btn.setAttribute('title', action.label ?? '');
      } else {
        btn.append(document.createTextNode(action.label ?? ''));
      }
      if (typeof action.onClick === 'function') {
        btn.addEventListener('click', () => {
          if (action.dock) dockNextModal(btn.closest('.split-view__detail'));
          action.onClick!({ button: btn });
        });
      }
      bar.appendChild(btn);
    }
    head.appendChild(bar);
  }
  return head;
}

/** Adresse mit gesetztem oder entferntem Parameter, alle anderen bleiben. */
function urlWith(param: string, id: DetailId): string {
  const url = new URL(location.href);
  if (id == null || id === '') url.searchParams.delete(param);
  else url.searchParams.set(param, String(id));
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Alles an der Adresse AUSSER der Auswahl: die uebrigen Parameter und der
 * Anker. Unterscheidet sich das zwischen zwei Eintraegen, ist Zurueck/Vor
 * keine Auswahl-Geste mehr, sondern ein anderer Zustand der Seite.
 */
function addressRest(param: string): string {
  const params = new URLSearchParams(location.search);
  params.delete(param);
  return `${params.toString()}${location.hash}`;
}

function writeHistory(mode: HistoryMode, hrefFor: (id: string | null) => string, id: string | null): void {
  if (mode === 'none') return;
  const path = hrefFor(id);
  if (path === `${location.pathname}${location.search}${location.hash}`) return;
  // `path` im State: der Router liest ihn bei popstate (shell/router/global-events.ts).
  if (mode === 'push') history.pushState({ path }, '', path);
  else history.replaceState({ ...(history.state ?? {}), path }, '', path);
}

/** Das Handle eines Aufbaus, der nicht stattfindet: jede Frage „nichts". */
function inertHandle(): MasterDetailHandle {
  const noop = () => {};
  return {
    open: noop, select: noop, clear: noop, refresh: noop, destroy: noop,
    isSplit: () => false,
    selectedId: () => null,
    // Ohne Spalte gibt es nur die Pille.
    setBulk: (spec) => { if (spec) setBulkPill(spec); else clearBulkPill(); },
  };
}

/**
 * Die Sammelaktionen einer Mehrfachauswahl - EIN Weg fuer jede Seite mit Liste
 * + Detail (Critique R19, Muster Apple Mail). Ab der Split-Schwelle zeigt die
 * Detailspalte „N ausgewaehlt" mit den Aktionen, und die schwebende Pille
 * entfaellt: sie stand ueber dem Detail einer anderen Zeile, und dessen
 * eigenes Loeschen stand daneben. Darunter (und ohne Baustein, z. B. im
 * Aufgaben-Brett) bleibt es die Pille. Wechselt die Darstellung waehrend der
 * Auswahl, zieht die Auswahl mit.
 *
 * @param handle  das Handle aus mountMasterDetail()
 * @param spec  wie setBulkPill(); `null` beendet die Auswahl
 */
export function setSelectionBulk(handle: MasterDetailHandle | null | undefined, spec: BulkSpec | null): void {
  if (handle?.setBulk) handle.setBulk(spec);
  else if (spec) setBulkPill(spec);
  else clearBulkPill();
}

/**
 * Haengt Liste + Detail an eine Seite.
 *
 * Markup (vom Modul gebaut, Geometrie aus layout.css):
 *
 *   <div class="split-view">
 *     <div class="split-view__list"> ... die bestehende Liste ... </div>
 *     ${splitViewDetailHtml({...})}
 *   </div>
 *
 * Jede auswaehlbare Zeile traegt `data-md-id="<id>"`. Fokussiert wird bei
 * Pfeiltasten das Element mit `data-md-focus` in der Zeile, sonst die Zeile
 * selbst (die ist dann ein Knopf oder hat tabindex).
 *
 * @param opts
 * @param opts.root         `.split-view`
 * @param [opts.list]       Ereignis-Wurzel der Tastatur; Standard `.split-view__list`
 * @param [opts.param='open']    Name des Adress-Parameters. EIN Name fuer
 *        alle Liste-+-Detail-Seiten: `?open=<id>` ist der Deep-Link, den globale
 *        Suche und Essenskarten schon setzten - ein zweiter hiesse zwei Adressen
 *        fuer dieselbe Sache.
 * @param opts.renderDetail
 *        Zeichnet das Detail in `body`. DER RUECKGABE-VERTRAG:
 *        - `false`: diese ID gibt es nicht (mehr) oder sie ist nicht sichtbar
 *          (404/403) - die Auswahl faellt auf den Leerzustand, `?open=` geht.
 *        - Wurf: voruebergehend (Netz, 500, Zeitueberschreitung) - Auswahl
 *          und Adresse bleiben, die Spalte zeigt einen Fehlerzustand mit
 *          „Erneut versuchen". Ein Fehler ist nie ein „gibt es nicht".
 *        - alles andere: gezeichnet.
 * @param opts.openNarrow
 *        Unter der Schwelle: der bisherige Weg (Modal/Sheet/Aufklapper). Wer
 *        erst laedt, prueft danach `ctx.signal`: es bricht ab, sobald ein
 *        neues Oeffnen, Vor/Zurueck, ein Wechsel der Darstellung oder das
 *        Verlassen der Seite die Lage geaendert hat.
 * @param [opts.onEnter]
 *        Enter auf der ausgewaehlten Zeile in der Spalte (z.B. Bearbeiten);
 *        ohne Angabe fokussiert Enter das Detail.
 * @param [opts.onModeChange]
 *        Die Darstellung hat gewechselt (Fenster, Seitenleiste). Gerufen BEVOR
 *        der Baustein eine gemerkte Auswahl in die Spalte zeichnet - ein Modul,
 *        das die Zeile erst zeigen muss (Inventar: Kategorie oeffnen), tut das
 *        hier, damit Markierung und `refresh()` sie finden.
 * @param [opts.narrow='sheet']
 *        Was der bisherige Weg unter der Schwelle IST. Ein Blatt zeigt genau
 *        einen Eintrag - dann folgen gemerkte Auswahl und `?open=` dem, der
 *        geoeffnet wird. Ein Akkordeon (Rezepte) haelt mehrere offen und
 *        schreibt keine Adresse; `?open=` ist dort nur der Einstieg.
 * @param [opts.deepLinkNarrow=false]
 *        `?open=` auch unter der Schwelle einloesen (oeffnet `openNarrow`).
 * @param [opts.onDeselect]
 *        Die Auswahl ist zu Ende: Esc, Zurueck/Vor auf eine Adresse ohne
 *        Auswahl, die gewaehlte Zeile ist weg (`refresh`, Suche, Loeschen),
 *        `clear()`, eine ID, die es nicht gibt, oder unter der Schwelle das
 *        Blatt zu, das `?open=` mitnimmt. Nicht bei einem Wechsel auf einen
 *        anderen Eintrag (den zeichnet `renderDetail`) und nicht beim
 *        Neuzeichnen desselben. Fuer Seiten, die auf eine Antwort warten, um
 *        fuer den gewaehlten Eintrag etwas zu oeffnen (Rezepte: die Zuordnung
 *        einer Zutat, #1997) - der Wunsch endet mit der Auswahl.
 * @param [opts.onNarrowSync]
 *        Unter der Schwelle OHNE `deepLinkNarrow`: Zurueck/Vor auf `?open=`
 *        hat Auswahl und Adresse bewegt, die Seite zeigt den Eintrag auf ihre
 *        Art (Rezepte: den Aufklapper aufmachen), ohne dass ein Blatt aufgeht.
 * @param [opts.claimInitial=true]
 *        `false`: den `?open=` beim Aufbau NICHT einloesen und die Adresse
 *        stehen lassen - die Seite hat den Link schon selbst eingeloest
 *        (Aufgaben: ein Blatt fuer eine Aufgabe, die in der Liste keine Zeile
 *        hat). Kopieren und Neuladen tragen den Link dann weiter.
 * @param [opts.preselect=true]
 *        ERSTE ZEILE VORWAEHLEN, wie Mail und Kontakte am Mac: ein Split, der
 *        beim Einstieg rechts nur „Waehle ..." zeigt, verschenkt die Haelfte
 *        der Flaeche (Re-Critique 27.09., A8). In der Spalte und solange die
 *        Adresse keine Auswahl nennt, waehlt der Baustein die erste sichtbare
 *        Zeile - per `replaceState`, ohne Fokus zu bewegen. Eine Funktion
 *        bekommt die sichtbaren IDs und nennt die eigene Wahl (`null` = keine).
 *        Versucht beim Aufbau, bei `refresh()` (Liste kam spaeter) und beim
 *        Wechsel in die Spalte - aber nur, solange in diesem Aufbau noch nie
 *        etwas gewaehlt war: wer abwaehlt (Esc), bekommt den Leerzustand.
 *        Unter der Schwelle nie. `false` schaltet es ab.
 * @param [opts.address]
 *        Eine Auswahl, die als PFAD adressiert ist (`/health/<bereich>`,
 *        `/settings/<gruppe>/<blatt>`) statt als `?param=`. `read` nennt die
 *        Auswahl der Adresse (`null` = diese Seite ohne Auswahl, `undefined` =
 *        die Adresse gehoert nicht zu dieser Seite - Zurueck/Vor dorthin
 *        zeichnet der Router); `href` baut die Adresse einer Auswahl. Mit
 *        `address` gilt `param` nicht.
 * @param [opts.signal] Router-Signal; Abbruch baut ab.
 * @param [opts.splitMedia]      Media Query, unter der die Spalte sicher fehlt
 *        (die Schwelle der Container-Abfrage als Fensterbreite); `isSplit()`
 *        fragt darunter die Box nicht ab.
 * @returns
 */
export function mountMasterDetail({
  root, list, param = 'open', renderDetail, openNarrow, onEnter, onModeChange,
  narrow = 'sheet', deepLinkNarrow = false, claimInitial = true, onNarrowSync, onDeselect,
  preselect = true, address = null, signal, splitMedia = null,
}: MasterDetailOptions = {} as MasterDetailOptions): MasterDetailHandle {
  if (!root) throw new TypeError('mountMasterDetail: root fehlt');
  const listEl = (list ?? root.querySelector<HTMLElement>('.split-view__list'))!;
  const detailEl = root.querySelector<HTMLElement>('.split-view__detail')!;
  const emptyEl = root.querySelector<HTMLElement>('[data-md-empty]')!;
  const bodyEl = root.querySelector<HTMLElement>('[data-md-body]')!;
  if (!listEl || !detailEl || !emptyEl || !bodyEl) {
    throw new TypeError('mountMasterDetail: .split-view braucht __list und die Spalte aus splitViewDetailHtml()');
  }
  // EIN VERSPAETETER AUFBAU HAENGT NICHTS EIN. Es gibt je Seite eine Instanz
  // (`active`), und jede neue ersetzt die alte. Ein Neuaufbau gegen einen Baum,
  // den der Router schon weggeraeumt hat (Wiederholen nach Ladefehler, Antwort
  // nach dem Wegnavigieren), raeumte sonst die Instanz der Seite ab, auf der
  // der Nutzer jetzt steht - Zurueck und Fensterwechsel liefen ins Leere.
  if (!root.isConnected || signal?.aborted) return inertHandle();

  let selected: string | null = null;
  let renderSeq = 0;
  let renderAbort: AbortController | null = null;
  let lastSplit: boolean | null = null;
  let narrowAbort: AbortController | null = null;
  const pathname = location.pathname;
  // Der Rest der Adresse, auf dem diese Seite gezeichnet ist (Aufgaben:
  // `?view=`). Der Baustein schreibt nur `param` - aendert Zurueck/Vor etwas
  // anderes, gehoert die Geste dem Router.
  const rest = addressRest(param);
  const teardown = new AbortController();
  // Die Adresse der Auswahl: `?param=` (Standard) oder ein Pfad des Moduls.
  // `readAddress()`: string = diese Auswahl, null = keine, undefined = die
  // Adresse gehoert nicht (mehr) zu dieser Seite.
  const readAddress: () => string | null | undefined = address
    ? () => address.read(location)
    : () => {
      if (location.pathname !== pathname || addressRest(param) !== rest) return undefined;
      return new URLSearchParams(location.search).get(param);
    };
  const hrefFor: (id: string | null) => string = address ? (id) => address.href(id ?? null) : (id) => urlWith(param, id);
  // Vorwahl scharf, bis in diesem Aufbau zum ersten Mal etwas gewaehlt war.
  let autoPick = preselect !== false;
  // Die Auswahl, deren Zeile zuletzt in der Liste stand. Faellt sie weg, hat
  // die Liste den Zusammenhang gewechselt; eine Auswahl, die NIE eine Zeile
  // hatte (unbekannter Deep-Link), ist dagegen ein „gibt es nicht".
  let shownSelection: string | null = null;
  // Die Sammelaktionen einer laufenden Mehrfachauswahl (setSelectionBulk).
  let bulkSpec: BulkSpec | null = null;
  let bulkHost: HTMLElement | null = null;
  // Die Ansage der Auswahl in der Spalte (siehe announceBulk).
  let bulkLive: HTMLElement | null = null;
  let bulkAnnounceTimer: ReturnType<typeof setTimeout> | null = null;
  let bulkAnnounced = '';

  // `splitMedia` (R22-F): die Fensterbreite, unter der die Spalte sicher
  // fehlt - die Flaeche ist nie breiter als das Fenster. Darunter wird die Box
  // nicht abgefragt: getComputedStyle loest die Container-Abfrage auf und
  // erzwang mitten im Aufbau ein Layout (Kalender-Agenda 390px, 4x CPU: 9 ms).
  const isSplit = (): boolean => root.isConnected
    && !(splitMedia && typeof window.matchMedia === 'function' && !window.matchMedia(splitMedia).matches)
    && getComputedStyle(detailEl).display !== 'none';

  const shown = (row: HTMLElement): boolean => !row.hidden && row.getClientRects().length > 0;
  const rows = (): HTMLElement[] => [...listEl.querySelectorAll<HTMLElement>('[data-md-id]')].filter(shown);
  // DIE VORWAHL FRAGT NUR BIS ZUR ERSTEN SICHTBAREN ZEILE (Critique R22, D22).
  // `getClientRects()` an einer Zeile in einer aufgeschobenen Gruppe
  // (`content-visibility: auto`) zwingt deren ganzes Layout nach - `rows()`
  // tat das beim Aufbau fuer JEDE Zeile und hob die Regel am Desktop auf: 261
  // Aufgaben, 162 ms erzwungenes Layout bei 4x CPU, im Frame des Wechsels.
  // Die Pfeiltasten fragen weiter alle (dann zaehlt die Reihenfolge).
  const firstRow = (): HTMLElement | null => {
    for (const row of listEl.querySelectorAll<HTMLElement>('[data-md-id]')) if (shown(row)) return row;
    return null;
  };
  const rowFor = (id: DetailId): HTMLElement | null => listEl.querySelector<HTMLElement>(`[data-md-id="${CSS.escape(String(id))}"]`);
  const focusTarget = (row: HTMLElement | null | undefined): HTMLElement | null | undefined => row?.querySelector<HTMLElement>('[data-md-focus]') ?? row;

  function markSelection(): void {
    for (const row of listEl.querySelectorAll<HTMLElement>('[data-md-id].is-selected, [data-md-id] [aria-current="true"]')) {
      const host = row.closest<HTMLElement>('[data-md-id]') ?? row;
      host.classList.remove('is-selected');
      focusTarget(host)?.removeAttribute('aria-current');
    }
    if (selected == null) return;
    // IM AUSWAHLMODUS IST KEINE ZEILE "AKTUELL" (Re-Kritik 2026-10-17): die
    // Spalte zeigt "N ausgewaehlt" statt des Details, die zuvor geoeffnete
    // Zeile blieb aber violett markiert - bei "0 ausgewaehlt" sah sie aus wie
    // ausgewaehlt. Die Markierung kehrt zurueck, wenn das Detail zurueckkehrt
    // (applyBulk ruft markSelection in beide Richtungen).
    if (detailEl.classList.contains('is-selecting')) return;
    const row = rowFor(selected);
    if (!row) return;
    shownSelection = selected;
    row.classList.add('is-selected');
    // `aria-current` statt `aria-selected`: die Zeilen sind Knoepfe in einer
    // Liste, keine Optionen einer Listbox - „aktuell" ist die ehrliche Ansage.
    focusTarget(row)?.setAttribute('aria-current', 'true');
  }

  /**
   * Waehrend ein Renderer laedt, gehoert die Spalte schon der NEUEN Auswahl.
   * Der alte Inhalt bleibt stehen (kein Flackern bei schnellen Antworten),
   * nimmt aber keine Klicks und keinen Fokus mehr: Bearbeiten oder Loeschen
   * traefe sonst den vorigen Eintrag, waehrend links der neue markiert ist.
   */
  function setBusy(on: boolean): void {
    bodyEl.inert = on;
    if (on) bodyEl.setAttribute('aria-busy', 'true');
    else bodyEl.removeAttribute('aria-busy');
  }

  function showEmpty(): void {
    renderAbort?.abort();
    renderAbort = null;
    setBusy(false);
    bodyEl.replaceChildren();
    bodyEl.hidden = true;
    emptyEl.hidden = false;
  }

  /**
   * @param id
   * @param [opts] `swap`: die AUSWAHL hat gewechselt - der
   *   neue Inhalt blendet ein (utils/content-swap.ts, ohne Richtung: nur
   *   `opacity`, ein Versatz machte die Spalte fuer die Dauer zum Bezugsrahmen
   *   ihres klebenden Kopfes). Ein Neuzeichnen DERSELBEN Auswahl (nach dem
   *   Speichern, `refresh({ repaint })`) blendet nicht: dort wechselt ein
   *   Wert, nicht der Gegenstand.
   */
  async function paint(id: string, { swap = false }: { swap?: boolean } = {}): Promise<void> {
    const seq = ++renderSeq;
    renderAbort?.abort();
    renderAbort = new AbortController();
    emptyEl.hidden = true;
    bodyEl.hidden = false;
    bodyEl.scrollTop = 0;
    setBusy(true);
    let result: unknown;
    let failure: unknown = null;
    try {
      result = await renderDetail?.(String(id), bodyEl, { signal: renderAbort.signal });
    } catch (err) {
      failure = err ?? new Error('renderDetail');
    }
    // Eine spaetere Auswahl hat diese ueberholt: ihr Ergebnis gilt nicht mehr -
    // und sie gibt die Spalte auch nicht frei, die gehoert der neueren.
    if (seq !== renderSeq) return;
    setBusy(false);
    if (failure) {
      // Ein Fehler im Modul-Renderer darf die Liste nicht mitreissen - aber er
      // darf auch nicht still verschwinden (reference: stilles catch). Ohne
      // HTTP-Status ist es eher ein Programmfehler als ein Netzproblem.
      if (!Number.isInteger((failure as { status?: unknown })?.status)) console.error('[master-detail] renderDetail fehlgeschlagen:', failure);
      showLoadError(failure);
      return;
    }
    if (result === false) {
      selected = null;
      markSelection();
      showEmpty();
      writeHistory('replace', hrefFor, null);
      onDeselect?.();
      return;
    }
    if (window.lucide) window.lucide.createIcons({ el: bodyEl });
    // Erst hier: der Inhalt steht fertig da (der Tausch war renderDetail), die
    // Blende haengt an nichts - laeuft sie nicht, ist die Spalte trotzdem da.
    if (swap) swapContent(bodyEl, null);
  }

  /**
   * Voruebergehender Fehler: die Auswahl bleibt, die Spalte sagt es und bietet
   * den Weg zurueck. Ein Leerzustand hier behauptete, es gaebe den Eintrag
   * nicht - und raeumte den Link weg, den ein zweiter Versuch noch fuende.
   */
  function showLoadError(error: unknown): void {
    emptyEl.hidden = true;
    bodyEl.hidden = false;
    mountLoadError(bodyEl, {
      title: t('common.errorOccurred'),
      description: t('common.loadErrorDescription'),
      error,
      retryLabel: t('common.retry'),
      onRetry: () => { if (selected != null) paint(selected); },
    });
  }

  /**
   * Waehlt eine Zeile aus (nur in der Spalten-Darstellung sinnvoll).
   * @param id
   * @param [opts]
   */
  function select(id: DetailId, { history: mode = 'push', focus = false }: SelectOptions = {}): void {
    if (id == null || id === '') { clear({ history: mode }); return; }
    const same = selected != null && String(selected) === String(id);
    selected = String(id);
    autoPick = false;
    markSelection();
    writeHistory(same ? 'none' : mode, hrefFor, selected);
    if (!same || bodyEl.hidden) paint(selected, { swap: !same });
    if (focus === 'row') focusTarget(rowFor(selected))?.focus();
    else if (focus === 'detail') detailEl.focus();
  }

  /**
   * Hebt die Auswahl auf.
   * @param [opts]
   *   `repick`: die Liste wechselt gleich ihren Zusammenhang (Aufgaben: Liste
   *   und Verlauf in derselben Spalte). Die Vorwahl wird wieder scharf - wie
   *   wenn eine gezeigte Zeile wegfaellt (refresh) -, und der naechste
   *   refresh() mit Zeilen waehlt die erste, wie Mail beim Ordnerwechsel.
   *   Ohne `repick` bleibt es beim Leerzustand (Esc: der Nutzer hat abgewaehlt).
   */
  function clear({ history: mode = 'replace', repick = false }: ClearOptions = {}): void {
    const ended = selected != null;
    selected = null;
    renderSeq += 1;
    markSelection();
    showEmpty();
    writeHistory(mode, hrefFor, null);
    if (repick) autoPick = preselect !== false;
    if (ended) onDeselect?.();
  }

  /** Ein laufendes Oeffnen unter der Schwelle ist ueberholt. */
  function abortNarrow(): void {
    narrowAbort?.abort();
    narrowAbort = null;
  }

  /** Der bisherige Weg, mit einem Signal fuer den, der erst laedt. */
  function callNarrow(id: DetailId, trigger?: HTMLElement | null): void {
    abortNarrow();
    narrowAbort = new AbortController();
    const narrowSignal = narrowAbort.signal;
    openNarrow?.(String(id), trigger, { signal: narrowSignal });
    // `?open=` GEHT MIT DEM BLATT (Critique R22, D2). Unter der Schwelle nennt
    // die Adresse das offene Blatt; nach dem Schliessen blieb sie stehen, und
    // ein Neuladen oeffnete es wieder (gemessen mobil: Aufgaben, Kontakte).
    // Ist das letzte Overlay zu und nennt die Adresse noch DIESEN Eintrag,
    // nimmt `replaceState` die Auswahl weg - kein neuer Schritt. In der Spalte
    // ist die Adresse die Auswahl und bleibt (der Wechsel bricht das Signal ab).
    if (narrow !== 'sheet') return;
    const shown = String(id);
    onceOverlaysClosed(() => {
      if (narrowSignal.aborted || active !== handle || isSplit()) return;
      if (readAddress() !== shown) return;
      selected = null;
      writeHistory('replace', hrefFor, null);
      onDeselect?.();
    }, { signal: narrowSignal });
  }

  /**
   * Der eine Einstieg fuer einen Klick auf eine Zeile: in der Spalte waehlt er
   * aus, darunter oeffnet er den bisherigen Weg.
   */
  function open(id: DetailId, trigger?: HTMLElement | null): void {
    if (isSplit()) { select(id, { history: 'push' }); return; }
    // Unter der Schwelle waehlt ein Klick nichts aus - AUSSER es gibt schon
    // eine gemerkte Auswahl (Spalte vor dem Schmalerwerden, Deep-Link). Dann
    // folgen Auswahl und `?open=` dem geoeffneten Eintrag, sonst nennte die
    // Adresse den alten, und beim Verbreitern stuende er in der Spalte.
    // ERSETZT statt gestapelt: das Blatt legt seinen eigenen Zurueck-Schritt
    // an (overlay-history); ein zweiter fuehrte nach dem Schliessen auf den
    // alten Eintrag und oeffnete bei `deepLinkNarrow` dessen Blatt erneut.
    // Nur wo schmal ein BLATT aufgeht (Kontakte, Aufgaben, Inventar - auch ohne
    // `deepLinkNarrow`): ein Aufklapp-Akkordeon wie die Rezepte schreibt unter
    // der Schwelle keine Adresse, dort ist `?open=` nur der Einstieg.
    if (narrow === 'sheet' && selected != null && String(selected) !== String(id)) {
      selected = String(id);
      writeHistory('replace', hrefFor, selected);
    }
    callNarrow(id, trigger);
  }

  /**
   * Vorwahl (opts.preselect): in der Spalte, ohne Auswahl in der Adresse, und
   * nur, solange in diesem Aufbau noch nie etwas gewaehlt war. `replace`: der
   * Einstieg ist kein Schritt fuer die Zurueck-Taste.
   */
  function tryPreselect(): void {
    if (!autoPick || selected != null || !isSplit()) return;
    // Nennt die Adresse eine Auswahl (auch eine, die die Seite selbst
    // einloest - Aufgaben mit `claimInitial: false`), gilt die.
    if (readAddress() != null) return;
    const ids = typeof preselect === 'function'
      ? rows().map((row) => row.dataset.mdId).filter((id): id is string => id != null && id !== '')
      : [firstRow()?.dataset.mdId].filter((id): id is string => id != null && id !== '');
    if (!ids.length) return;
    const id = typeof preselect === 'function' ? preselect(ids) : ids[0];
    if (id == null || id === '') return;
    select(id, { history: 'replace' });
  }

  /** Nach einem Neuaufbau der Liste: Markierung neu setzen, Verschwundenes raeumen. */
  function refresh({ repaint = false }: { repaint?: boolean } = {}): void {
    if (selected != null && !rowFor(selected)) {
      const hadRow = shownSelection === selected;
      clear({ history: 'replace' });
      // Die Liste hat den Zusammenhang gewechselt (andere Kategorie, Filter,
      // Suche, geloescht): wie Mail beim Ordnerwechsel steht dann wieder der
      // erste Eintrag rechts. Nur ein Esc des Nutzers laesst die Spalte leer -
      // und ein Deep-Link auf etwas, das es nicht gibt (Rueckgabe-Vertrag).
      if (hadRow) {
        autoPick = preselect !== false;
        tryPreselect();
      }
      return;
    }
    markSelection();
    if (repaint && selected != null && isSplit()) paint(selected);
    tryPreselect();
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!isSplit()) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const row = (event.target as Element).closest?.<HTMLElement>('[data-md-id]');
    if (!row || !listEl.contains(row)) return;
    // Nur von der Zeile selbst, nicht aus Feldern oder Knoepfen IN ihr heraus
    // (Abhaken, Menue): dort gehoeren die Tasten dem Element.
    if (event.target !== focusTarget(row)) return;
    const all = rows();
    const index = all.indexOf(row);
    let next: HTMLElement | null = null;
    // Ohne Auswahl nimmt der erste Pfeil die Zeile, auf der der Fokus steht -
    // wie Mail nach Tab in die Liste. Sonst sprang er an ihr vorbei, und
    // rechts stand nie, worauf der Fokus lag.
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && selected == null) next = row;
    else if (event.key === 'ArrowDown') next = all[Math.min(all.length - 1, index + 1)];
    else if (event.key === 'ArrowUp') next = all[Math.max(0, index - 1)];
    else if (event.key === 'Home') next = all[0];
    else if (event.key === 'End') next = all[all.length - 1];
    if (next) {
      event.preventDefault();
      // Pfeile schreiben KEINE neuen History-Eintraege: wer durch zwanzig
      // Kontakte blaettert, will mit einem Zurueck nicht zwanzigmal zurueck.
      select(next.dataset.mdId, { history: selected == null ? 'push' : 'replace', focus: 'row' });
      next.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    if (event.key === 'Enter' && String(row.dataset.mdId) === selected) {
      // Enter auf der schon gewaehlten Zeile: wie in Mail „oeffnen". Die erste
      // Aktivierung (Klick/Enter auf eine andere Zeile) waehlt nur aus - das
      // uebernimmt der Klick-Handler des Moduls ueber open().
      event.preventDefault();
      if (typeof onEnter === 'function') {
        // Enter heisst bei den Modulen „bearbeiten": das Formular legt sich in
        // die Spalte wie nach dem Knopf in ihrem Kopf (R19, dockNextModal).
        dockNextModal(detailEl);
        onEnter(selected as string);
      } else detailEl.focus();
      return;
    }
    if (event.key === 'Escape' && selected != null) {
      event.preventDefault();
      clear({ history: 'replace' });
    }
  }

  function onDetailKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || selected == null) return;
    // Esc im Detail fuehrt zur Zeile zurueck (Fokus), die Auswahl bleibt -
    // dieselbe Richtung wie ein Schliessen, ohne das Gelesene wegzuwerfen.
    // Ein offenes Menue oder Feld im Detail hat Esc schon selbst verbraucht.
    if (event.defaultPrevented) return;
    // EIN OFFENES POPOVER-MENUE SCHLIESST DER BROWSER SELBST (R24, Critique G5
    // P2-5) - aber erst NACH keydown und nur, wenn niemand preventDefault()
    // gerufen hat. Hier stand der Fokus im Menue, also kam Esc vor dem Browser
    // an: das "..." des Fastens blieb offen, und der Fokus sprang in die
    // Bereichsliste. Ein Menue (Fokus im Panel) und sein Ausloeser, solange
    // es offen ist, behalten Esc fuer sich.
    if ((event.target as Element | null)?.closest?.('[popover], [aria-haspopup][aria-expanded="true"]')) return;
    const row = rowFor(selected);
    if (!row) return;
    event.preventDefault();
    focusTarget(row)?.focus();
  }

  /**
   * Die Auswahl dorthin, wo sie gerade steht: in die Spalte oder in die Pille.
   * Der Traeger in der Spalte verdeckt Detail und Leerzustand nur (CSS,
   * `.split-view__detail.is-selecting`), statt sie zu leeren - nach der
   * Auswahl steht wieder das Detail da, das vorher stand.
   */
  /**
   * DIE ZAHL WIRD ANGESAGT, WO SIE NICHT BEIM FOKUS STEHT (R19-Nachlese,
   * modern-web-guidance „accessibility", Live Regions). In der Spalte steht
   * „3 ausgewaehlt" eine Spalte neben dem Auswahlkreis, auf dem der Fokus
   * liegt; der Kreis sagt nur „gedrueckt". Eine hoefliche Region (polite, nie
   * assertive) traegt die Zahl nach - entprellt, damit schnelles Tippen nicht
   * jede Zwischenzahl vorliest, und nur, wenn sich der Satz aendert. Die Region
   * steht dauerhaft in der Spalte (eine mit ihrem Inhalt neu gebaute sagt
   * nichts an) und gilt nur der Spalte: die Pille unter der Schwelle bleibt
   * bewusst ohne Ansage (bulk-pill.js, Kopf).
   */
  function announceBulk(text: string): void {
    if (!bulkLive) {
      bulkLive = document.createElement('span');
      bulkLive.className = 'split-view__selection-live sr-only';
      bulkLive.setAttribute('aria-live', 'polite');
      bulkLive.setAttribute('aria-atomic', 'true');
      detailEl.append(bulkLive);
    }
    clearTimeout(bulkAnnounceTimer as ReturnType<typeof setTimeout> | undefined);
    if (!text) {
      bulkAnnounced = '';
      bulkLive.textContent = '';
      return;
    }
    if (text === bulkAnnounced) return;
    bulkAnnounceTimer = setTimeout(() => {
      bulkAnnounced = text;
      (bulkLive as HTMLElement).textContent = text;
    }, BULK_ANNOUNCE_MS);
  }

  function applyBulk(): void {
    const split = isSplit();
    if (!bulkSpec || !split) {
      if (bulkLive) announceBulk('');
      const wasSelecting = detailEl.classList.contains('is-selecting');
      detailEl.classList.remove('is-selecting');
      if (wasSelecting) markSelection();
      if (bulkHost) bulkHost.hidden = true;
      bulkHost?.replaceChildren();
      if (bulkSpec) setBulkPill(bulkSpec);
      return;
    }
    clearBulkPill();
    if (!bulkHost) {
      bulkHost = document.createElement('div');
      bulkHost.className = 'split-view__selection';
      detailEl.append(bulkHost);
    }
    bulkHost.hidden = false;
    const entering = !detailEl.classList.contains('is-selecting');
    detailEl.classList.add('is-selecting');
    if (entering) markSelection();
    setBulkPane(bulkHost, bulkSpec);
    announceBulk(bulkSpec.label);
  }

  function setBulk(spec: BulkSpec | null): void {
    const wasPane = Boolean(bulkSpec) && detailEl.classList.contains('is-selecting');
    bulkSpec = spec ?? null;
    if (!bulkSpec) {
      // Stand der Fokus in der Spalte, die gleich wieder das Detail zeigt, geht
      // er auf die Spalte statt auf <body>.
      const hadFocus = wasPane && bulkHost?.contains(document.activeElement);
      applyBulk();
      clearBulkPill();
      if (hadFocus) detailEl.focus();
      return;
    }
    applyBulk();
  }

  listEl.addEventListener('keydown', onKeydown, { signal: teardown.signal });
  detailEl.addEventListener('keydown', onDetailKeydown, { signal: teardown.signal });

  // Moduswechsel (Fenster schmaler/breiter, Seitenleiste ein-/ausgeklappt).
  // Breiter mit einer Auswahl in der Adresse: das Detail zeichnen. Schmaler:
  // nichts oeffnen - ein Modal, das beim Ziehen am Fensterrand aufspringt,
  // waere eine Handlung, die niemand ausgeloest hat.
  const ro = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      const split = isSplit();
      if (split === lastSplit) return;
      lastSplit = split;
      abortNarrow();
      onModeChange?.({ split, selectedId: selected });
      if (bulkSpec) applyBulk();
      if (split && selected != null) {
        markSelection();
        paint(selected);
      } else if (split) {
        tryPreselect();
      }
    })
    : null;
  ro?.observe(root);

  function destroy(): void {
    teardown.abort();
    bulkSpec = null;
    clearTimeout(bulkAnnounceTimer as ReturnType<typeof setTimeout> | undefined);
    abortNarrow();
    renderAbort?.abort();
    ro?.disconnect();
    if (active === handle) active = null;
  }
  signal?.addEventListener('abort', destroy, { once: true });

  /** Zurueck/Vor innerhalb derselben Seite: Auswahl aus der Adresse. */
  function syncFromUrl(): void {
    abortNarrow();
    const id = readAddress();
    if (!id) {
      if (selected != null) clear({ history: 'none' });
      return;
    }
    if (isSplit()) { select(id, { history: 'none' }); return; }
    selected = String(id);
    // Unter der Schwelle gilt dieselbe Regel wie beim Laden: wer den Link
    // einloesen laesst, bekommt auch bei Vor/Zurueck auf `?open=` das Blatt -
    // sonst nennt die Adresse einen Eintrag, und zu sehen ist die Liste. Das
    // Zurueck AUS dem Blatt faengt der Router vorher ab (overlay-history).
    if (deepLinkNarrow) callNarrow(id);
    else onNarrowSync?.(id);
  }

  const handle: InternalHandle = {
    open,
    select,
    clear,
    refresh,
    destroy,
    isSplit,
    setBulk,
    selectedId: () => selected,
    // Fuer handleMasterDetailPopstate(); kein Teil der Modul-API.
    _pathname: pathname,
    _root: root,
    _syncFromUrl: syncFromUrl,
    _ownsAddress: () => readAddress() !== undefined,
  };
  active?.destroy();
  active = handle;

  // Deep-Link: `?open=` beim Aufbau einloesen.
  lastSplit = isSplit();
  const initial = claimInitial ? readAddress() : null;
  if (initial) {
    if (lastSplit) select(initial, { history: 'none' });
    else {
      // ERST merken, dann oeffnen: die Adresse nennt eine Auswahl, auch
      // wenn sie unter der Schwelle als Blatt erscheint. Wird das Fenster
      // danach breiter, zeichnet der ResizeObserver genau diesen Eintrag -
      // ohne den Merker stuende neben `?open=` der Leerzustand.
      selected = String(initial);
      if (deepLinkNarrow) callNarrow(selected);
    }
  }
  tryPreselect();

  return handle;
}

/**
 * `?<param>=<value>` geht, sobald das Blatt dazu zu ist (Critique R22, D2) -
 * fuer Seiten, die ihren Deep-Link SELBST einloesen (Kalender `?open=<id>`,
 * Rezepte unter der Schwelle). Dieselbe Regel wie im Baustein: erst wenn das
 * letzte Overlay zu ist, nur wenn die Adresse noch genau diesen Wert nennt,
 * nie in der Spalte (dort ist sie die Auswahl), per `replaceState`.
 * @param param
 * @param value
 * @param [options] - das Seitensignal
 */
export function releaseAddressOnClose(param: string, value: string | number, { signal = null }: { signal?: AbortSignal | null } = {}): void {
  const pathname = location.pathname;
  const wanted = String(value);
  onceOverlaysClosed(() => {
    if (signal?.aborted || location.pathname !== pathname) return;
    if (new URLSearchParams(location.search).get(param) !== wanted) return;
    if (active?._root.isConnected && active._pathname === pathname && active.isSplit()) return;
    writeHistory('replace', (id) => urlWith(param, id), null);
  }, { signal });
}

/**
 * Vom Router bei popstate gerufen, BEVOR er die Seite neu zeichnet.
 *
 * Eine Auswahl ist ein Zustand derselben Seite. Ohne diesen Haken zeichnete
 * jedes Zurueck die ganze Seite neu (Skelett, Seitenuebergang, Scrollstand) -
 * fuer einen Wechsel der rechten Spalte.
 *
 * @returns true, wenn die Geste hier verbraucht wurde
 */
export function handleMasterDetailPopstate(): boolean {
  if (!active) return false;
  if (!active._root.isConnected) { active.destroy(); return false; }
  // NUR die Auswahl - auf derselben Seite (Pfad, bei Pfad-Adressen fragt
  // `address.read`). Aufgaben fuehren `?view=list|kanban|history` in der
  // Adresse; nimmt Zurueck die Ansicht mit, muss die Seite neu zeichnen - ein
  // verbrauchtes popstate liesse das Brett unter einer Listen-Adresse stehen.
  if (!active._ownsAddress()) return false;
  active._syncFromUrl();
  return true;
}
