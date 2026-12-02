import { durationToken, easingToken } from '/utils/ux.js';
import { SWAP_FROM_OPACITY } from '/utils/content-swap.js';
import { nearestPreset } from '/utils/dashboard-widgets.js';
import { isExtensionWidget } from '/utils/extension-widgets.js';
import { renderWidgetSizeMenu } from './customize/controls.ts';
import { renderSizeMiniGridCells } from './customize/options-data.ts';
import { FOCUS_IDENTITY_ATTRS } from './customize/overview.ts';
import type { WidgetConfig } from './widgets.ts';

/** Ein Inhaltszeilen-Schluessel: Selektor, Stelle unter den Treffern, ohne Scrollen (rowFocusKeyOf). */
interface RowFocusKey {
  selector: string;
  index: number;
  preventScroll: boolean;
}

/** Ein Tween-Plan je Kachel: neu einblenden, oder von der gemessenen Lage gleiten. */
type TilePlan =
  | { tile: HTMLElement; enter: true; dx?: undefined; dy?: undefined; dw?: undefined; dh?: undefined; radius?: undefined }
  | { tile: HTMLElement; enter?: false; dx: number; dy: number; dw: number; dh: number; radius: string };

export function focusKeyOf(el: Element) {
  if (el.id) return `#${CSS.escape(el.id)}`;
  if (el.hasAttribute('data-timeline-event')) return timelineFocusKeyOf(el);
  const attr = FOCUS_IDENTITY_ATTRS.find((a) => el.hasAttribute(a));
  if (!attr) return rowFocusKeyOf(el);
  const value = el.getAttribute(attr);
  const own = value ? `[${attr}="${CSS.escape(value)}"]` : `[${attr}]`;
  const tile = el.closest<HTMLElement>('.widget-wrapper[data-widget-id]')?.dataset.widgetId;
  return tile ? `.widget-wrapper[data-widget-id="${CSS.escape(tile)}"] ${own}` : own;
}

/**
 * Dasselbe fuer eine INHALTSZEILE (#1821): Termin, Notiz, Liste, Aufgabe.
 *
 * Die Flaeche baut nicht nur im Anpassen-Modus neu, sondern auch still - bei
 * der Rueckkehr in den Tab, im Viertelstundentakt, an einer Tagesgrenze, nach
 * dem Wetter. Wer mit der Tastatur auf einer Zeile stand, stand danach auf
 * <body>, und Enter tat nichts mehr. Eine Zeile hat keine Id; ihre Identitaet
 * ist, wohin sie fuehrt (`data-route`, bei Aufgaben `data-task-id`), in welcher
 * Kachel sie steht und - wo mehrere Zeilen dasselbe Ziel haben (Schichtplan,
 * Mahlzeiten) - die wievielte sie ist. Der Fokus kann auch auf einem Kind
 * liegen (der Notizkoerper traegt den Tabstopp, die Karte den Weg).
 *
 * `preventScroll`: der stille Neuaufbau darf niemanden zu einer Zeile
 * zurueckholen, von der er weggescrollt hat.
 */
function rowFocusKeyOf(el: Element): RowFocusKey | null {
  const row = el.closest?.<HTMLElement>('[data-route], [data-task-id]');
  if (!row) return null;
  const quoted = (name: string, value: string | null | undefined) => `[${name}="${CSS.escape(value as string)}"]`;
  let own = row.hasAttribute('data-task-id')
    ? quoted('data-task-id', row.getAttribute('data-task-id'))
    : quoted('data-route', row.getAttribute('data-route'));
  if (row.dataset.objectKind && row.dataset.objectId) {
    own += quoted('data-object-kind', row.dataset.objectKind) + quoted('data-object-id', row.dataset.objectId);
  }
  if (el !== row) {
    const cls = el.classList?.[0];
    if (!cls) return null;
    own += ` .${CSS.escape(cls)}`;
  }
  const tile = row.closest<HTMLElement>('.widget-wrapper[data-widget-id]')?.dataset.widgetId;
  const selector = tile ? `.widget-wrapper[data-widget-id="${CSS.escape(tile)}"] ${own}` : own;
  const root: ParentNode = row.closest('#dashboard-shell') ?? row.ownerDocument;
  const index = Math.max(0, [...root.querySelectorAll(selector)].indexOf(el));
  return { selector, index, preventScroll: true };
}

/** Zeilen, die EIN Objekt nennen: Aufgabe, Termin, Notiz, Geburtstag. */
const OBJECT_ROW_SELECTOR = '[data-task-id], [data-object-id], [data-route*="?open="]';

/** Die sichtbaren Objektzeilen der Flaeche, je die aeusserste. */
function shownObjectRows(shell: Element | null | undefined) {
  const hits = [...(shell?.querySelectorAll?.<HTMLElement>(OBJECT_ROW_SELECTOR) ?? [])];
  return hits
    .filter((el) => !hits.some((other) => other !== el && other.contains(el)))
    .filter((el) => !el.hidden && el.getClientRects?.().length !== 0);
}

/**
 * Die sichtbaren Objektzeilen der Kacheln, ohne das Heute-Blatt: das passt
 * seine Zeilen nach jedem Aufbau neu ein (am Telefon auf den ersten Schirm,
 * breit als Zeitleiste) - was dort nach dem Abgleich neu steht, ist meist
 * nur nachgerueckt, nicht angekommen.
 */
function shownTileRows(shell: Element | null | undefined) {
  return shownObjectRows(shell).filter((row) => row.closest('.widget-wrapper[data-widget-id]'));
}

/** Die Schluessel (rowFocusKeyOf) der sichtbaren Kachelzeilen - fuer rowsArriving. */
export function shownRowKeys(shell: Element | null | undefined) {
  return new Set(shownTileRows(shell).map((row) => rowFocusKeyOf(row)?.selector).filter(Boolean));
}

/**
 * Welche Kachelzeilen nach einem stillen Neuaufbau neu dazukamen (U2): die
 * eben ueber der Uebersicht angelegte Aufgabe, der Termin, die angepinnte
 * Notiz. Sie ziehen ein wie im Modul (`expandIn`, list-motion: "die
 * eingefuegte klappt ein") - das Gegenstueck zu rowsLeaving. Hoechstens drei:
 * mehr ist kein Ankommen, sondern ein neuer Stand (ein neuer Tag, ein anderes
 * Geraet), und der steht still da wie bisher.
 *
 * @param {Element} shell      die Flaeche nach dem Neuaufbau
 * @param {Set<string>} known  shownRowKeys(shell) davor
 * @returns {Element[]}
 */
export function rowsArriving(shell: Element | null | undefined, known: Set<string | undefined>) {
  if (!known?.size) return [];
  const fresh = shownTileRows(shell).filter((row) => {
    const key = rowFocusKeyOf(row)?.selector;
    return Boolean(key) && !known.has(key as string);
  });
  return fresh.length <= ROWS_ARRIVING_MAX ? fresh : [];
}
const ROWS_ARRIVING_MAX = 3;

/**
 * Welche sichtbaren Objektzeilen der Flaeche das naechste Markup nicht mehr
 * nennt (DW-P1-2) - die schliessen per `collapseRow`, bevor neu gezeichnet
 * wird. Wiedererkannt wird eine Zeile am Schluessel, mit dem auch der Fokus
 * den Neuaufbau ueberlebt (rowFocusKeyOf: Ziel, Objekt, Kachel). Gelesen wird
 * das naechste Markup in einem traegen Dokument: dort laedt kein Bild und
 * laeuft kein Skript. Schon ausgeblendete Zeilen (das Rueckgaengig-Fenster
 * eines Loeschens) haben nichts mehr zu schliessen.
 *
 * @param {Element} shell     die Flaeche vor dem Neuaufbau
 * @param {string} nextHtml   ihr Markup aus dem neuen Stand
 * @returns {Element[]}
 */
export function rowsLeaving(shell: Element | null | undefined, nextHtml: string, doc: Document | null = typeof document === 'undefined' ? null : document) {
  if (!shell?.querySelectorAll || typeof doc?.implementation?.createHTMLDocument !== 'function') return [];
  const rows = shownObjectRows(shell);
  if (!rows.length) return [];
  const next = doc.implementation.createHTMLDocument('');
  next.body.insertAdjacentHTML('afterbegin', nextHtml);
  return rows.filter((row) => {
    const key = rowFocusKeyOf(row);
    return Boolean(key) && !next.querySelector(key!.selector);
  });
}

/**
 * EIN BLOCK DER ZEITLEISTE (Critique 2026-10-26, Lauf 2). Er hat weder Id noch
 * Ziel, und nach jedem stillen Neuaufbau (Minutentakt, Beginn eines Termins)
 * stand der Fokus auf <body>. Sein Schluessel ist der Eintrag und die Stelle
 * unter den Bloecken desselben Eintrags - ein Termin fuer zwei steht in zwei
 * Spuren, und der Fokus bleibt in der eigenen.
 */
function timelineFocusKeyOf(el: Element): RowFocusKey {
  const selector = `[data-timeline-event="${CSS.escape(el.getAttribute('data-timeline-event') as string)}"]`;
  const root: ParentNode | null = el.closest('#dashboard-shell') ?? el.ownerDocument;
  const index = Math.max(0, [...(root?.querySelectorAll?.(selector) ?? [])].indexOf(el));
  return { selector, index, preventScroll: true };
}

/**
 * DER FOKUS UEBERLEBT DEN WECHSEL DER BUEHNE (Critique 2026-10-26, Lauf 2).
 * Zieht man das Fenster ueber 900px Blattbreite, baut die Uebersicht neu
 * (createPhoneProgramFit), und was eben fokussiert war, gibt es auf der neuen
 * Buehne nicht: breit steht ein Termin als Block, schmal als Zeile. Danach
 * stand der Fokus auf <body>. Die Ersatzkandidaten, wenn das Element selbst
 * nicht wiederkommt: zum Block die Zeile mit demselben Ziel (die aufgeklappte
 * Zeile des Blocks nennt es), dann der Tab-Stopp der Leiste, zuletzt der Kopf
 * des Blatts.
 * @returns {Array<string|object>} Kandidaten fuer restoreFocusAfterRebuild
 */
export function todayFocusFallbacks(active: Element | null | undefined): Array<string | RowFocusKey> {
  const sheet = active?.closest?.('.today-cockpit');
  if (!sheet) return [];
  const key = active!.getAttribute?.('data-timeline-event');
  const detail = key == null ? null : [...sheet.querySelectorAll<HTMLElement>('[data-timeline-detail]')].find((row) => row.dataset.timelineDetail === key);
  const route = detail?.querySelector('[data-route]')?.getAttribute('data-route');
  return [
    ...(route ? [{ selector: `.today-cockpit__rows [data-route="${CSS.escape(route)}"]`, index: 0, preventScroll: true }] : []),
    '.today-timeline [data-timeline-event]:not([tabindex="-1"])',
    '#today-cockpit-title',
  ];
}

/**
 * VOR dem Neuaufbau: wer hat den Fokus, und unter welchem Schluessel findet
 * man ihn danach wieder? Nur ein Element IN der Flaeche zaehlt - ein Dialog
 * oder die Navigation behalten ihren Fokus ohnehin.
 *
 * @returns {{key: (string|object|null), had: boolean}}
 */
export function captureRebuildFocus(shell: Element | null | undefined, active: Element | null, body: HTMLElement | null) {
  const had = Boolean(active) && active !== body && Boolean(shell?.contains(active));
  return { key: had ? focusKeyOf(active as Element) : null, had };
}

/**
 * NACH dem Neuaufbau: der erste Kandidat, den es gibt und der bedienbar ist,
 * bekommt den Fokus. Ein Kandidat ist ein Selektor (erster Treffer gilt: Ids,
 * Bearbeiten-Knoepfe, der Nachfolger, den eine Geste nennt) oder der Schluessel
 * einer Inhaltszeile mit Selektor UND Stelle (rowFocusKeyOf) - der kommt ohne
 * Scrollen zurueck, weil der stille Neuaufbau niemanden zu einer Zeile holen
 * darf, von der er weggescrollt hat.
 *
 * @returns {Element|null} das fokussierte Element
 */
export function restoreFocusAfterRebuild(container: Element, candidates: Array<string | RowFocusKey | null | undefined> | null | undefined) {
  for (const candidate of (candidates ?? []).filter(Boolean) as Array<string | RowFocusKey>) {
    const isRow = typeof candidate !== 'string';
    const el = isRow
      ? container.querySelectorAll<HTMLButtonElement>(candidate.selector)[candidate.index]
      : container.querySelector<HTMLButtonElement>(candidate);
    // Ein Knopf, der bei dieser Breite nicht gerendert ist (Anpassen mobil im
    // Menue, R19), nimmt keinen Fokus - weiter zum naechsten Kandidaten.
    if (el && !el.disabled && el.getClientRects?.().length !== 0) {
      if (isRow) el.focus({ preventScroll: candidate.preventScroll });
      else el.focus();
      return el;
    }
  }
  return null;
}

/* EINE ANSAGE-REGION, DIE DEN NEUAUFBAU UEBERLEBT.
 *
 * Eine Live-Region wird nur gehoert, wenn es sie schon gab, bevor ihr Text sich
 * aendert - eine, die mit dem Neuaufbau selbst entsteht, schweigt in der Regel.
 * Die Seite baut aber bei jeder Anpassen-Geste und bei jedem Timer-Wechsel neu.
 * Gesprochen wird deshalb ueber den Ansager der Shell (`#route-announcer`,
 * router.js): hoeflich, atomar, sr-only und fuer die ganze Sitzung da. Er meldet
 * sonst Seitenwechsel - eine Zustandsaenderung dieser Seite ist dieselbe Sorte
 * Nachricht. Leeren und verzoegert setzen ist sein eigenes Muster: derselbe Text
 * zweimal hintereinander waere sonst keine Aenderung. */
let announceTimer: number | null = null;
export function announceDashboard(message: string) {
  const region = typeof document === 'undefined' ? null : document.getElementById('route-announcer');
  if (!region || !message) return;
  clearTimeout(announceTimer as number);
  region.textContent = '';
  announceTimer = setTimeout(() => { region.textContent = message; }, 50);
}

/* DIE KACHELN GLEITEN, STATT ZU SPRINGEN (FLIP, Critique 2026-09-26).
 *
 * Eine Anpassen-Geste aendert die Lage von Kacheln; bis hierher sprang das
 * Raster dabei in einem Frame auf den neuen Stand - wer eine Kachel eine Stelle
 * hoch schob oder breiter machte, musste sie danach suchen. Jetzt: vor der
 * Aenderung die Lage jeder Kachel merken (First), danach die neue messen (Last),
 * die Kachel per transform auf die alte Stelle zuruecksetzen (Invert) und per
 * Web Animations nach Hause laufen lassen (Play). Die Identitaet traegt die
 * Widget-Id; seit DW-P2-1 ueberleben die Knoten die Geste ohnehin
 * (patchCustomize), aber ein Neuaufbau ersetzt sie weiter.
 *
 * Eine Kachel, die waechst, deckt ihre neue Flaeche per clip-path von der alten
 * Groesse aus auf; eine, die schrumpft, kann nicht ueber ihren Rand hinaus
 * zeigen und blendet ihren umgebrochenen Inhalt kurz auf. Eine wieder
 * eingeblendete Kachel kommt ohne Vorlage und blendet ein.
 *
 * DIE KURVE IST `--ease-out`, NICHT DIE GLASFEDER (DW-P2-2). Die Kachel lief
 * auf `--ease-glass` und schoss dabei 9 % ueber ihr Ziel (gemessen 35 px beim
 * Verschieben, 53 px beim Aus-/Einblenden) - eine Feder gehoert dem Glas, das
 * man greift (Blatt-Eintritt, Schalter), nicht dem Inhalt, der sich ordnet.
 * Dauer `--duration-lg` wie das Raster beim Betreten (playGridShift).
 *
 * UNTER REDUZIERTER BEWEGUNG BLENDET, WAS SICH BEWEGT HAETTE (DW-P3-9): kein
 * Weg, aber auch kein stummer Sprung - 0,4 -> 1 in `--duration-sm`, das Muster
 * von swapContent. So sieht man, WELCHE Kacheln die Geste getroffen hat.
 *
 * Gemessen wird in Viewport-Koordinaten: scrollt der Fokus-Nachfolger die Seite
 * mit, ist genau das der Weg, den das Auge gesehen hat. Laeuft noch eine
 * Animation, liefert die Vorher-Messung ihre momentane Lage - die naechste
 * Geste setzt dort an, wo die Kachel gerade IST; die laufende wird vor der
 * Nachher-Messung beendet, sonst laege ihr Versatz im Ziel. Erst alles lesen,
 * dann alles schreiben: eine Auslegung fuer das ganze Raster. */
const DASHBOARD_TILE_SELECTOR = '#dashboard-widget-grid > .widget-wrapper[data-widget-id]';

export function captureTileRects(root: ParentNode) {
  const rects = new Map();
  root.querySelectorAll<HTMLElement>(DASHBOARD_TILE_SELECTOR).forEach((tile) => {
    rects.set(tile.dataset.widgetId, tile.getBoundingClientRect());
  });
  return rects;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Das Raster gleitet von seiner alten Oberkante an die neue - beim Betreten und
 * Verlassen des Anpassen-Modus. Nur `transform`, Dauer und Kurve aus den Tokens,
 * ohne Feder (ein Versatz ueber hunderte Pixel wuerfe sie sichtbar ueber das
 * Ziel); unter reduzierter Bewegung und ohne messbaren Versatz geschieht nichts.
 * Der Endzustand steht vor dem Aufruf: die Animation hat kein `fill`.
 */
export function playGridShift(root: ParentNode, topBefore: number | null | undefined, options: { reduced?: boolean } = {}) {
  const reduced = options.reduced ?? prefersReducedMotion();
  if (topBefore == null || reduced) return null;
  const grid = root.querySelector('#dashboard-widget-grid');
  if (!grid || typeof grid.animate !== 'function') return null;
  const dy = topBefore - grid.getBoundingClientRect().top;
  if (Math.abs(dy) < 1) return null;
  return grid.animate([
    { transform: `translateY(${dy}px)` },
    { transform: 'none' },
  ], { duration: durationToken('--duration-lg', 250), easing: easingToken('--ease-out', 'ease-out') });
}

// Die laufende Gleitbewegung je Kachel - die naechste Geste beendet sie.
const tileFlips = new WeakMap();

export function playTileFlip(root: ParentNode, before: Map<string | undefined, DOMRect> | null | undefined, options: { reduced?: boolean } = {}) {
  return startTileFlip(measureTileFlip(root, before, options));
}

/**
 * Der lesende Teil des Gleitens: alte gegen neue Lage je Kachel. Getrennt vom
 * Abspielen, damit ein Aufrufer (patchCustomize) weitere Lesungen an DIESELBE
 * Auslegung haengen kann, bevor die Animationen den Stil wieder anfassen.
 */
export function measureTileFlip(root: ParentNode, before: Map<string | undefined, DOMRect> | null | undefined, options: { reduced?: boolean } = {}) {
  const reduced = options.reduced ?? prefersReducedMotion();
  if (!before) return null;
  const tiles = [...root.querySelectorAll<HTMLElement>(DASHBOARD_TILE_SELECTOR)].filter((tile) => typeof tile.animate === 'function');
  // Nur eine LAUFENDE beenden: ein cancel() auf einer fertigen verlangte
  // trotzdem eine neue Stilrechnung, bevor gemessen werden kann.
  for (const tile of tiles) {
    const running = tileFlips.get(tile);
    if (running && running.playState !== 'finished' && running.playState !== 'idle') running.cancel?.();
  }
  const plans: TilePlan[] = [];
  for (const tile of tiles) {
    const from = before.get(tile.dataset.widgetId);
    if (!from) {
      plans.push({ tile, enter: true });
      continue;
    }
    const to = tile.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const dw = to.width - from.width;
    const dh = to.height - from.height;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(dw) < 1 && Math.abs(dh) < 1) continue;
    const radius = !reduced && (dw >= 1 || dh >= 1) && typeof getComputedStyle === 'function'
      ? getComputedStyle(tile).borderTopLeftRadius || '0px' : '0px';
    plans.push({ tile, dx, dy, dw, dh, radius });
  }
  return { reduced, plans };
}

/** Der schreibende Teil: jede Kachel laeuft von der gemessenen Lage nach Hause. */
export function startTileFlip(measured: { reduced: boolean; plans: TilePlan[] } | null | undefined): Animation[] {
  if (!measured) return [];
  const { reduced, plans } = measured;
  const timing = {
    duration: reduced ? durationToken('--duration-sm', 150) : durationToken('--duration-lg', 250),
    easing: easingToken('--ease-out', 'ease-out'),
  };
  return plans.map(({ tile, enter, dx, dy, dw, dh, radius }) => {
    let keyframes: Keyframe[];
    if (reduced) {
      keyframes = [{ opacity: SWAP_FROM_OPACITY }, { opacity: 1 }];
    } else if (enter) {
      keyframes = [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }];
    } else {
      const first: Keyframe = { transform: `translate(${dx}px, ${dy}px)` };
      const last: Keyframe = { transform: 'none' };
      if (dw >= 1 || dh >= 1) {
        first.clipPath = `inset(0px ${Math.max(0, dw)}px ${Math.max(0, dh)}px 0px round ${radius})`;
        last.clipPath = `inset(0px 0px 0px 0px round ${radius})`;
      } else if (dw <= -1 || dh <= -1) {
        first.opacity = 0.6;
        last.opacity = 1;
      }
      keyframes = [first, last];
    }
    const anim = tile.animate(keyframes, timing);
    tileFlips.set(tile, anim);
    return anim;
  });
}

/* EINE GESTE HAENGT KNOTEN UM, STATT SIE NEU ZU BAUEN (DW-P2-1).
 *
 * `moveBefore()` verschiebt einen Knoten, ohne ihn aus dem Baum zu nehmen:
 * Fokus, laufende Animationen und offene Popover bleiben. Ohne die Methode
 * (Safari) bleibt das klassische Entfernen-und-Einfuegen - den Fokus holt
 * patchCustomize danach zurueck. Ein Knoten, der noch nicht im Dokument
 * haengt (eine neu eingeblendete Kachel), geht immer den klassischen Weg:
 * moveBefore nimmt ihn nicht an. */
export function placeBefore(parent: Element, node: Element, ref: Element | null) {
  if (node.isConnected && typeof parent.moveBefore === 'function') {
    try {
      parent.moveBefore(node, ref);
      return;
    } catch { /* anderer Wurzelbaum - dann der klassische Weg */ }
  }
  parent.insertBefore(node, ref);
}

/**
 * Bringt die Kinder von `parent` in die Folge `nodes`: was fehlt, geht; was
 * schon an seinem Platz steht, wird nicht angefasst. Ein Tausch zweier
 * Nachbarn ist so EINE Bewegung, keine zweiundzwanzig.
 */
export function arrangeChildren(parent: Element, nodes: Element[]) {
  const keep = new Set(nodes);
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  nodes.forEach((node, index) => {
    const at = parent.children[index] ?? null;
    if (at !== node) placeBefore(parent, node, at);
  });
}

/** Der erste bedienbare Kandidat (Selektoren in Reihenfolge) - nur gelesen, nicht fokussiert. */
export function focusTarget(root: ParentNode, candidates: Array<string | null | undefined> | null | undefined) {
  for (const selector of candidates ?? []) {
    const el = selector ? root.querySelector<HTMLButtonElement>(selector) : null;
    if (el && !el.disabled && el.getClientRects?.().length !== 0) return el;
  }
  return null;
}

/** Wie weit `scrollIntoView({ block: 'nearest' })` die Ansicht schoebe - ohne zu schieben. */
export function nearestScrollDelta(rect: { top: number; bottom: number }, view: { top: number; bottom: number }) {
  if (rect.top < view.top) return rect.top - view.top;
  if (rect.bottom > view.bottom) return Math.min(rect.bottom - view.bottom, rect.top - view.top);
  return 0;
}

/** Elemente aus Markup, im Dokument der Seite geparst (nicht im Dokument eines <template>). */
export function elementsFromHtml(html: string) {
  const holder = document.createElement('div');
  holder.insertAdjacentHTML('afterbegin', html);
  // Markup der Kacheln und Leisten ist HTML, kein SVG-Wurzelknoten.
  return [...holder.children] as HTMLElement[];
}

/** Was eine Kachel neu zeichnen laesst: Groesse und Optionen. */
export function tileDrawKey(w: WidgetConfig | null | undefined) {
  return `${w?.size}|${JSON.stringify(w?.options ?? null)}`;
}

/* EINE ERWEITERUNG ZEICHNET IHRE KACHEL SELBST (Review p11, B4). Ihr Koerper
 * ist bei jeder Groesse und jeder Option derselbe Platzhalter, den erst
 * mountExtensionWidgets mit { size, options } fuellt - der Vergleich des
 * Markups sah darum nie eine Aenderung, und die Kachel zeigte nach einer
 * Geste im Anpassen-Modus den alten Inhalt in der neuen Groesse. Gerufen nur,
 * wenn sich Groesse oder Optionen geaendert haben (`tileDrawKey`). */
export function tileBodyChanged(w: { id?: string } | null | undefined, body: string, drawn: string | undefined) {
  return body !== drawn || isExtensionWidget(w?.id);
}

/**
 * Was das Heute-Blatt und die Kennzahlreihe neu rechnen laesst: welche Kacheln
 * sichtbar sind, ihre Optionen und das Kopfband - nicht Reihenfolge oder
 * Groesse. Ein Verschieben rechnet so keines von beiden (Kein-Echo-Regel).
 */
export function visibilityKey(cfg: WidgetConfig[], glanceVisible: boolean | undefined) {
  return [...cfg].map((w) => `${w.id}:${w.visible ? 1 : 0}:${JSON.stringify(w.options ?? null)}`).sort().join('|') + `|${glanceVisible ? 1 : 0}`;
}

/**
 * Die Leiste einer Kachel folgt der Geste AN ORT UND STELLE: Hoch/Runter am
 * Rand gesperrt, die aktive Groesse gedrueckt. Neu gezeichnet waere der
 * Knopf, den man gerade gedrueckt hat, ein anderer - und der Fokus fort.
 * Nur das mobile Groessen-Menue wechselt ganz, wenn sich die Breite geaendert
 * hat (es bietet die Hoehen bei gleicher Breite an, renderWidgetSizeMenu) -
 * die Breite waehlt man am Desktop, wo dieses Menue nicht steht.
 * @returns {Element|null} das neu gezeichnete Menue (fuer seine Zeichen)
 */
export function syncCustomizeControls(wrapper: HTMLElement, w: WidgetConfig, index: number, total: number): HTMLElement | null {
  const controls = wrapper.querySelector(':scope > [data-widget-controls]');
  if (!controls) return null;
  const moves = [
    ...controls.querySelectorAll<HTMLButtonElement>('[data-widget-move]'),
    ...[...controls.querySelectorAll<HTMLTemplateElement>('.popover-menu > template')].flatMap((tpl) => [...tpl.content.querySelectorAll<HTMLButtonElement>('[data-widget-move]')]),
  ];
  for (const btn of moves) {
    const off = btn.dataset.widgetMove === 'up' ? index === 0 : index === total - 1;
    if (btn.disabled !== off) btn.disabled = off;
  }
  const active = nearestPreset(w.size);
  for (const btn of controls.querySelectorAll<HTMLElement>('.widget-edit-controls__size > [data-widget-size-preset]')) {
    const on = btn.dataset.widgetSizePreset === active;
    btn.classList.toggle('is-active', on);
    if (btn.getAttribute('aria-pressed') !== String(on)) btn.setAttribute('aria-pressed', String(on));
  }
  const menu = controls.querySelector<HTMLElement>('.widget-edit-controls__size-menu');
  if (!menu) return null;
  const items = [...menu.querySelectorAll<HTMLElement>('[data-widget-size-preset]')];
  if (!items.some((item) => item.dataset.widgetSizePreset === active)) {
    const [next] = elementsFromHtml(renderWidgetSizeMenu(w.id, active));
    menu.replaceWith(next);
    return next;
  }
  for (const item of items) {
    const on = item.dataset.widgetSizePreset === active;
    if (item.getAttribute('aria-checked') === String(on)) continue;
    item.setAttribute('aria-checked', String(on));
    item.querySelector('.popover-menu__item-check')?.classList.toggle('popover-menu__item-check--hidden', !on);
  }
  const mini = menu.querySelector<HTMLElement>('.widget-edit-controls__size-trigger > .widget-size-mini');
  if (mini && mini.dataset.size !== active) {
    mini.replaceChildren();
    mini.insertAdjacentHTML('afterbegin', renderSizeMiniGridCells(active));
    mini.dataset.size = active;
  }
  return null;
}
