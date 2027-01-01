import { t } from '/i18n.js';
import { WIDGET_SIZE_PRESETS, contentSpanRows, dashboardQuery, suggestGridHoleFill, fillGridSpans, fillRowCount } from '/utils/dashboard-widgets.ts';
import { clampEventLimit } from '/shared/dashboard-event-limit.ts';
import { rememberLayoutHint, rememberHeadHint } from '/utils/dashboard-layout-hint.ts';
import { widgetSizeClass } from './customize/options-data.ts';
import { widgetLabel } from './widgets.ts';
import type { WidgetConfig } from './widgets.ts';
import { html, nothing } from 'lit-html';
import { directive } from 'lit-html/directive.js';
import { ElementAttributes } from './markup.ts';
import type { Markup } from './markup.ts';

export function onPhoneStage() {
  try {
    return Boolean(globalThis.window?.matchMedia?.(PHONE_STAGE_QUERY)?.matches);
  } catch {
    return false;
  }
}

export function isTallSize(size?: string | null) {
  return Number(String(size ?? '1x1').split('x')[1]) >= 2;
}

export function listRowCap(size?: string | null) {
  if (onPhoneStage()) return LIST_ROWS_SHORT;
  return isTallSize(size) ? LIST_ROWS_TALL : LIST_ROWS_SHORT;
}

/* Die Zeilen der Kalenderliste: hoch die Stufe aus den Optionen (#1680), sonst
 * die der Groesse. Auf der Telefon-Buehne bleibt es fuer die hohe Fassung bei
 * der Stufe: dort steht die Kachel unter, nicht neben einer Nachbarin, und
 * #1676 hat zugesagt, dass eine laengere Liste eine hoehere Kachel ist. */
export function calendarRowCap(size: string | null | undefined, limit: unknown) {
  return isTallSize(size ?? '1x2') ? clampEventLimit(limit) : listRowCap(size);
}

/* DIE KACHEL SAGT AUS IHREN DATEN, WIE HOCH SIE IST (DW-P1-3, U1 b).
 *
 * Jeder Renderer beschreibt seinen Inhalt als Funktion der Groesse
 * (`model(size)` -> `contentSpanRows`, utils/dashboard-widgets.ts): so viele
 * Zeilen, wie die Daten hergeben und die Groesse erlaubt, oder die Hoehe seines
 * festen Aufbaus. Daraus wird die Zahl der Rasterspuren, die er belegt -
 * `data-span-rows` an seiner Wurzel, beim Zeichnen ausgerechnet, bevor das
 * Raster ausgelegt wird. Fuer die anderen drei Groessen steht die Zahl gleich
 * daneben (`data-span-sizes`): der Lueckenhinweis probiert Groessen aus und
 * muss wissen, wie hoch die Kachel in jeder waere, ohne sie neu zu zeichnen.
 *
 * Der Rahmen (`renderWidgetWrapper`) hebt beides an sich und setzt
 * `--tile-rows`; dashboard.css macht daraus die Spanne. Die Stufe der
 * Kalenderliste (#2087, 5/8/12 Termine) war bis hierher ein eigenes Attribut
 * mit eigenen Spannen - jetzt ist sie, was sie immer war: die Obergrenze einer
 * Liste, deren Hoehe aus ihren Zeilen kommt. */
const SPAN_SIZES = WIDGET_SIZE_PRESETS.map((p) => p.value);

/* FESTE TEILE EINZELNER KACHELN in px, ab 768px (dashboard.css; gemessen
 * 2026-10-27 bei 768, 1024, 1440 und 1920px, Grundschrift 16px). Was eine
 * Liste aus Zeilen ist, rechnet TILE_GEOMETRY; hier steht, was eine Kachel
 * ausser Zeilen traegt. Aendert sich eine dieser Regeln, aendert sich hier die
 * Zahl - `test:dashboard` haelt die Liste vollstaendig. */
export const TILE_PARTS = Object.freeze({
  // Kalender 2x1, der Wochenstreifen: Kopf- und Punktzeile, je Band eine Spur.
  weekBase: 100.4,
  weekLane: 10,
  weekEmpty: 27,
  // Die Faltzeile "N frueher" ueber der Terminliste (Footnote + 4px).
  earlier: 23,
  wasteWarning: 40,
  // Koerper (unter dem Kopf) der Kacheln mit eigenem Aufbau, je Groesse.
  weather: { '1x1': 102, '1x2': 234, '2x1': 125, '2x2': 142 },
  clock: { '1x1': 109, '1x2': 133, '2x1': 111, '2x2': 135 },
  // Koerper- plus Innenpolster der Kacheln Gesundheit, Zyklus, Haushaltshilfe.
  statusPad: 60,
  healthProgress: 26.5,
  statusLine: 35.5,
  statusChip: 46,
  healthNone: 23.5,
  healthCareRow: 44,
  healthCareGap: 8,
  cycleRing: 60,
  cycleInfo: 44.6,
  cycleDate: 21.1,
  housekeepingStatus: 44.6,
  // Fasten: Ring neben Satz und Knoepfen; schmal stehen die Knoepfe untereinander.
  fasting: { wide: 148, narrow: 166.2 },
  fastingActive: { wide: 243.9, narrow: 335.9 },
  nutritionPad: 60,
  nutritionRow: 22,
  nutritionGap: 8,
  nutritionCount: 31.1,
  budgetPad: 32,
  budgetHeadline: 68,
  budgetSavings: 53,
  budgetSavingsBare: 37,
  budgetGoal: 52,
  budgetFlow: 48.2,
  // Two caption lines and the gap above them (#3785).
  budgetConversion: 48,
  budgetTopOne: 34,
  budgetTopList: 46.2,
  budgetTopRow: 25,
  mealsPad: 28,
  mealSlot: 69.2,
  mealSlotTwoLines: 91.2,
  mealGap: 8,
  familyPad: 24,
  familyMore: 27.1,
  familyFooter: 28.7,
  rewardsMember: 77.4,
  rewardsMemberCompact: 54.5,
  rewardsTilesRow: 12,
  rewardsGap: 12,
  rewardsFooter: 52,
  rewardsMore: 19.1,
  rewardsSelfPad: 28,
  rewardsSelfGoal: 67.5,
  rewardsRecentTitle: 30,
  rewardsRecentRow: 28,
  notesPad: 28,
  notesGap: 12,
  noteCard: 24,
  noteTitle: 24.1,
  noteContent: 41.5,
  noteCategories: 26,
  notesMore: 31.1,
  shoppingList: 58,
  shoppingItem: 19.5,
  shoppingItemGap: 4,
  shoppingMore: 31.1,
  shoppingNothing: 23.5,
  metricCard: 119,
  metricGap: 20,
  // Value and note of a figure: a row of cards with care rows only has neither.
  metricFigure: 53,
  // The fourth grid row of a card (frame-and-grid.css): its gap, and the margin above the care rows.
  metricCareGap: 4,
  quickLinksPad: 12,
  quickLinkTile: 100.3,
  quickLinkGap: 8,
});

/** Die Spalten, die eine Groesse ab 768px belegt: 1 oder 2 (3x/4x auch 2+). */
export function tileColumns(size?: string | null) {
  return Number(String(size ?? '1x1').split('x')[0]) >= 2 ? 2 : 1;
}

/* `fill` (U14): so viele Zeilen hat die Kachel ueber das hinaus geladen, was
 * ihre Groesse zeigt. `model(size, k)` beschreibt sie dann mit k Zusatzzeilen,
 * und `data-fill-steps` sagt fuer k = 1 ... fill die Spuren, die sie dafuer
 * braeuchte (`fillRowCount`, applyRowFill). Die Spanne selbst bleibt die ohne
 * Zusatzzeilen - die Packung sieht sie nie. */
/** Die Spanne einer Kachel als Zahlen: Spuren, Spuren je Groesse, Spuren je Zusatzzeile. Am Telefon keine. */
function tileSpanParts(model: (size: string, k?: number) => unknown, size: string, fill = 0) {
  // Am Telefon steht jede Kachel in ihrer eigenen Hoehe untereinander (eine
  // Spalte, kein Raster aus Spuren): dort wird nichts gerechnet. Ein Wechsel
  // zur breiten Buehne baut die Uebersicht neu (createPhoneProgramFit).
  if (onPhoneStage()) return null;
  const rowsAt = (s: string, k = 0) => contentSpanRows(model(s, k) ?? {}).rows;
  const sizes = [...new Set([...SPAN_SIZES, size].filter(Boolean))];
  const steps = Array.from({ length: Math.max(0, fill | 0) }, (_, i) => rowsAt(size, i + 1));
  return { rows: rowsAt(size), sizes: sizes.map((s) => `${s}:${rowsAt(s)}`).join(','), steps: steps.join(',') };
}

/* DIE SPANNE IN DER VORLAGE (2c). Was frueher `tileSpanAttrs` als Attributfolge in den
 * String schrieb, setzt `tileSpan` als Direktive auf das Wurzelelement der
 * Kachel (`<div class="widget" ${tileSpan(...)}>`). `tileSpanOf` liest sie aus
 * der Vorlage zurueck, so wie es die erste `data-span-rows` im String las. */
class TileSpanAttributes extends ElementAttributes {
  override render(_rows: number, _sizes: string, _steps: string): unknown {
    return nothing;
  }

  protected attributes([rows, sizes, steps]: unknown[]) {
    return { 'data-span-rows': String(rows), 'data-span-sizes': String(sizes), 'data-fill-steps': steps ? String(steps) : null };
  }
}
const spanAttributes = directive(TileSpanAttributes);

/** Die Spanne einer Kachel als Element-Bindung: an das Wurzelelement der Kachel binden. */
export function tileSpan(model: (size: string, k?: number) => unknown, size: string, fill = 0) {
  const span = tileSpanParts(model, size, fill);
  return span ? spanAttributes(span.rows, span.sizes, span.steps) : nothing;
}

/** Eine Kachel ohne Eintrag als Vorlage: Kopf und genau die Leerzeile. */
export function emptySpan(size?: string | null) {
  return tileSpan(() => ({ items: 0 }), size ?? '1x1');
}

type SpanFound = { rows: number; sizes: string; steps: string } | null;

/** Die erste Spanne in einer Vorlage, in der Reihenfolge, in der sie gezeichnet wird. */
function spanInTemplate(value: unknown): SpanFound {
  if (Array.isArray(value)) {
    for (const item of value) {
      const span = spanInTemplate(item);
      if (span) return span;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const v = value as { _$litType$?: unknown; _$litDirective$?: unknown; values?: unknown[] };
  if (v._$litDirective$ === TileSpanAttributes) {
    const [rows, sizes, steps] = v.values ?? [];
    return { rows: Number(rows), sizes: String(sizes ?? ''), steps: String(steps ?? '') };
  }
  return v._$litType$ !== undefined ? spanInTemplate(v.values) : null;
}

/** Die Spanne aus dem Markup eines Renderers (erstes `data-span-rows`, im
 *  String wie in der Vorlage). Ohne Spanne (die Huelle einer Erweiterung) null. */
export function tileSpanOf(html: Markup | null | undefined): SpanFound {
  if (typeof html !== 'string') return html ? spanInTemplate(html) : null;
  const rows = /\sdata-span-rows="(\d+)"/.exec(html)?.[1];
  const sizes = /\sdata-span-sizes="([0-9x:,]*)"/.exec(html)?.[1];
  const steps = /\sdata-fill-steps="([0-9,]*)"/.exec(html)?.[1];
  return rows ? { rows: Number(rows), sizes: sizes ?? '', steps: steps ?? '' } : null;
}

/* DIE ZUSATZZEILEN (U14): wie viele Zeilen eine Liste ueber ihre Groesse hinaus
 * mitbringt - die geladenen, die sie nicht zeigt, hoechstens sechs (die
 * groesste gemessene Streckung, Familie bei zwei Spalten 359px, traegt keine
 * sieben Zeilen; Entsorgung und Schichtplan liefern ungedeckelt). Am Telefon
 * keine: dort wird nicht gestreckt. */
const FILL_ROWS_MAX = 6;
export function fillRows(loaded: unknown, shown: unknown) {
  return onPhoneStage() ? 0 : Math.min(FILL_ROWS_MAX, Math.max(0, (Number(loaded) || 0) - (Number(shown) || 0)));
}

/* "+N weitere" kennt seine Zusatzzeilen: applyRowFill zaehlt herunter
 * (`data-more-key`, `data-more-rest`) und nimmt die Zeile weg, wenn alles
 * steht - oder setzt dann `data-more-done` (der Kalender behaelt seine
 * Faltzeile). */
class FillMoreAttributes extends ElementAttributes {
  override render(_rest: number, _key: string, _done: string): unknown {
    return nothing;
  }

  protected attributes([rest, key, done]: unknown[]) {
    return { 'data-fill-more': '', 'data-more-rest': String(rest), 'data-more-key': key ? String(key) : null, 'data-more-done': done ? String(done) : null };
  }
}
const fillMoreAttributes = directive(FillMoreAttributes);

/** Die Zusatzzeilen-Marken als Element-Bindung: an die Zeile „+N weitere" binden. */
export function fillMore(fill: number, rest: number, key = '', done = '') {
  return fill > 0 ? fillMoreAttributes(rest, key, done) : nothing;
}

/* Die zuletzt gezeichnete Spanne je Kachel - fuer den Layout-Hinweis, der dem
 * Skelett beim naechsten Laden dieselben Hoehen vorhersagt (DW-P2-5, U1 b). */
export const drawnSpanRows = new Map();
export function drawnSpanOf(w: { id?: string } | null | undefined) {
  return drawnSpanRows.get(w?.id) ?? null;
}

/** Ein neu gezeichneter Koerper bringt seine Spanne an den vorhandenen Rahmen (Geste, U1 b). */
export function setTileSpan(el: HTMLElement, html: Markup) {
  const span = tileSpanOf(html);
  if (el.dataset?.widgetId) drawnSpanRows.set(el.dataset.widgetId, span?.rows ?? 0);
  // Der neue Koerper zeigt noch keine Zusatzzeile (U14); applyRowFill setzt sie.
  delete el.dataset.fillShown;
  if (!span?.steps) delete el.dataset.fillSteps;
  else el.dataset.fillSteps = span.steps;
  if (!span) {
    el.removeAttribute('data-span-rows');
    el.removeAttribute('data-span-sizes');
    el.style.removeProperty('--tile-rows');
    return;
  }
  el.dataset.spanRows = String(span.rows);
  el.dataset.spanSizes = span.sizes;
  el.style.setProperty('--tile-rows', String(span.rows));
}

/** Spuren einer Kachel in einer anderen Groesse (aus `data-span-sizes`), sonst null. */
function spanRowsForSize(el: HTMLElement, size: string) {
  const entry = String(el?.dataset?.spanSizes ?? '').split(',').find((part) => part.startsWith(`${size}:`));
  const rows = Number(entry?.slice(size.length + 1));
  return Number.isInteger(rows) && rows > 0 ? rows : null;
}

/*
 * DIE BADGE ZAEHLT DIE SACHE, NICHT DIE ZEILEN (Critique 2026-09-23).
 *
 * Bis hierher trugen Notizen, Geburtstage, Aufgaben und Einkauf die Laenge der
 * GEZEIGTEN Liste im Kopf: „Notizen 3" bei fuenf angehefteten, „Geburtstage 5"
 * bei acht, „Aufgaben 5" bei zwoelf offenen - eine Zahl, die genau bis zur
 * Obergrenze der Liste stimmt und darueber still luegt. Die Kennzahlkacheln
 * hatten dieselbe Lehre schon gezogen (`openTaskCount` statt `urgentTasks`);
 * die Kachelkoepfe daneben nicht.
 *
 * Die Gesamtzahl kommt vom Server, neben der Liste (`notesTotal`,
 * `birthdayTotal`, `openTaskCount`, `shoppingOpenCount`) - wie `countdownTotal`
 * beim Countdown. Fehlt sie (aelterer Server, Fehlerpfad), faellt die Badge auf
 * die geladene Laenge zurueck; nie unter die gezeigten Zeilen, denn eine Badge
 * kleiner als die Liste darunter waere derselbe Widerspruch andersherum.
 *
 * Was nicht in die Kachel passt, wird genannt: eine ruhige Fusszeile „+N
 * weitere", dieselbe Form wie beim Countdown und bei der Entsorgung.
 */
export function listTotal(total: unknown, loaded: number) {
  const n = total === null || total === undefined || total === '' ? NaN : Number(total);
  return Number.isFinite(n) ? Math.max(n, loaded) : loaded;
}

export function listMoreLine(key: string, rest: number, fill = 0) {
  return rest > 0 ? html`<p class="widget-list-more" ${fillMore(fill, rest, key)}>${t(key, { count: rest })}</p>` : nothing;
}

/* DATUM UND ABSTAND IN EINER ZEILE (#1454). Das Datum folgt der Stufung der
 * Uebersicht (`relativeDateLabel`: Wochentag bis sechs Tage voraus, dann Tag
 * und Monat, das Jahr nur, wenn es ein anderes ist) - hier stand `formatDate`
 * mit Jahr, drei Tage voraus („26.09.2026 · 3 Tage"), neben einem Termin, der
 * „Sa." sagte. Heute und morgen sagen beide Haelften dasselbe Wort; dann steht
 * es einmal da. */
export function dateAndCount(dateLabel: string | null | undefined, countLabel: string) {
  if (!dateLabel || dateLabel === countLabel) return countLabel;
  return `${dateLabel} · ${countLabel}`;
}

/* DIE HOEHE JEDER KACHEL AUS DEM LETZTEN BILD (DW-P2-4, PLAN H9). Kacheln
 * ausser Sicht rechnet der Browser erst, wenn sie kommen (`content-visibility`,
 * dashboard.css), und bis dahin steht ihr Platzhalter. `auto` merkt sich die
 * echte Hoehe nur am selben Knoten - jeder Neuaufbau zeichnet neue. Darum
 * merkt sich die Seite die Hoehen selbst (je Fensterbreite und Kachel) und
 * gibt sie dem naechsten Aufbau mit, bevor er zum ersten Mal ausgelegt wird.
 * Gelesen wird nur, was der ResizeObserver nach dem Layout ohnehin meldet. */
const tileBlockSizes = new Map();
// Die Fensterbreite wird gelesen, solange das Layout sauber ist (vor dem
// Zeichnen bzw. im Rueckruf nach dem Layout) - `innerWidth` mitten im Aufbau
// verlangte ein Layout der halbfertigen Flaeche.
const tileSizeKey = (width: number, id: string | undefined) => `${width}:${id}`;

/**
 * DAS SKELETT SAGT DAS RASTER VORAUS, DAS GEZEICHNET WURDE (DW-P2-5). Gemerkt
 * wurden die sichtbaren Kacheln der Anordnung - auch die, die das Raster gar
 * nicht zeichnet (Modul abgeschaltet oder ohne Recht, Renderer ohne Inhalt).
 * Jede davon stand im Skelett als Kachel und verschob beim Laden alles
 * dahinter. Jetzt lernt der Hinweis aus derselben Liste, die das Raster
 * gezeichnet hat (`drawn` in renderDashboardLayout).
 */
export function rememberGridHint(drawn: WidgetConfig[], cfg: WidgetConfig[]) {
  rememberLayoutHint(drawn, dashboardQuery(cfg), drawnSpanOf);
}

/** Der Schluessel der Kopfhoehe (headHint): die Fenstergroesse. */
export function viewportKey() {
  const win = globalThis.window;
  return win ? `${win.innerWidth}x${win.innerHeight}` : '';
}

/** Merkt die gezeichnete Hoehe des Kopfbands fuer das naechste Skelett. */
export function watchHeadSize(shell: Element | null | undefined) {
  const band = shell?.querySelector?.(':scope > .dashboard-masthead');
  if (!band || typeof ResizeObserver !== 'function') return null;
  const observer = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    const px = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect?.height ?? 0;
    if (px > 0 && band.isConnected) rememberHeadHint(viewportKey(), px, Boolean(band.querySelector('.today-cockpit')));
  });
  observer.observe(band);
  return observer;
}

export function carryTileSizes(shell: ParentNode, width: number) {
  for (const el of shell.querySelectorAll<HTMLElement>('#dashboard-widget-grid > .widget-wrapper[data-widget-id]')) {
    const px = tileBlockSizes.get(tileSizeKey(width, el.dataset.widgetId));
    if (px) el.style.setProperty('--tile-block-size', `${px}px`);
  }
}

export function watchTileSizes(grid: HTMLElement | null | undefined) {
  if (!grid || typeof ResizeObserver !== 'function') return null;
  const observer = new ResizeObserver((entries) => {
    const width = globalThis.window?.innerWidth ?? 0;
    for (const entry of entries) {
      const id = (entry.target as HTMLElement).dataset?.widgetId;
      const px = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect?.height ?? 0);
      if (id && px > 0 && entry.target.isConnected) tileBlockSizes.set(tileSizeKey(width, id), px);
    }
  });
  for (const el of grid.querySelectorAll(':scope > .widget-wrapper[data-widget-id]')) observer.observe(el);
  return observer;
}

export function reorderWidgetConfig(config: WidgetConfig[], fromId: string, toId: string, placement = 'before'): WidgetConfig[] {
  const fromIdx = config.findIndex((w) => w.id === fromId);
  let toIdx = config.findIndex((w) => w.id === toId);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return config;
  const next = config.map((w) => ({ ...w }));
  const [moved] = next.splice(fromIdx, 1);
  if (fromIdx < toIdx) toIdx -= 1;
  if (placement === 'after') toIdx += 1;
  next.splice(toIdx, 0, moved);
  return next.map((w, i) => ({ ...w, order: i }));
}

/* DER LOCH-HINWEIS IM BEARBEITEN-MODUS (Critique 2026-09-23).
 *
 * Das Raster packt immer dicht; was dann noch leer bleibt, liegt an den
 * GROESSEN - drei Breitkacheln in drei Spalten lassen rechts je eine Zelle
 * frei, weil keine spaetere Kachel hineinpasst. Das loest keine Reihenfolge,
 * nur eine andere Groesse, und die schlaegt der Bearbeiten-Modus vor: EINE
 * Aenderung, nach der kein Loch bleibt und das Raster nicht hoeher wird. Gibt
 * es keine, schweigt er - ein Hinweis ohne Ausweg waere Laerm.
 *
 * Die Spans kommen aus dem Stylesheet, nicht aus einer zweiten Tabelle: welche
 * Groesse in welcher Breite wie viele Spalten und Zeilen belegt, steht nur in
 * dashboard.css. Fuer eine Kandidaten-Groesse wird die Klasse kurz getauscht
 * und der berechnete Stil gelesen - ein Stil-Recalc, kein Layout, und der
 * Tausch ist zurueckgenommen, bevor der Browser das naechste Bild malt. */
function gridSpans(el: HTMLElement) {
  const cs = getComputedStyle(el);
  const span = (start: string, end: string) => Number(/span (\d+)/.exec(`${start} ${end}`)?.[1] || 1);
  return { cols: span(cs.gridColumnStart, cs.gridColumnEnd), rows: span(cs.gridRowStart, cs.gridRowEnd) };
}

/* Die Spuren einer Groesse: die Breite aus dem Stylesheet (Klasse kurz
 * tauschen, lesen, zurueck), die Hoehe aus den Daten der Kachel
 * (`data-span-sizes`, U1 b) - plus der Abstand, den der Rahmen traegt
 * (`--tile-gap-rows`, steckt in der gelesenen Spanne).
 *
 * GELESEN WIRD DIE GEWAEHLTE SPANNE, NICHT DIE GEFUELLTE. Seit der
 * Anpassen-Modus fuellt wie die Ansicht (DW-P2-9), traegt eine Kachel dort
 * schon die Spanne, mit der sie ein Loch schliesst (`data-col-fill`,
 * `data-row-fill`, `data-col-lock`). Gelesen mit ihr, sah der Hinweis das Loch
 * nie, das er beseitigen soll: gemessen 1440px, die Uhr zwischen Geburtstagen
 * und Aufgaben stand mit 202px Geist ueber den Notizen, und kein Hinweis. Die
 * Fuellung geht fuer die Probe mit der Klasse weg und kommt mit ihr zurueck. */
const FILL_ATTRIBUTES = ['data-col-fill', 'data-row-fill', 'data-col-lock'];

function spansForSize(el: HTMLElement, size: string) {
  const current = [...el.classList].find((c) => c.startsWith('widget-size--'));
  const probe = widgetSizeClass(size);
  const own = Number(el.dataset?.spanRows);
  const content = spanRowsForSize(el, size);
  const withContent = (spans: { cols: number; rows: number }) => (content && own ? { ...spans, rows: spans.rows - own + content } : spans);
  const fills = FILL_ATTRIBUTES.filter((name) => el.hasAttribute(name));
  const swap = current && current !== probe;
  if (!swap && !fills.length) return withContent(gridSpans(el));
  for (const name of fills) el.removeAttribute(name);
  if (swap) el.classList.replace(current as string, probe);
  try {
    return withContent(gridSpans(el));
  } finally {
    if (swap) el.classList.replace(probe, current as string);
    for (const name of fills) el.setAttribute(name, '');
  }
}

export function gridColumnCount(grid: HTMLElement) {
  return getComputedStyle(grid).gridTemplateColumns.split(' ').filter((v) => v && v !== 'none').length;
}

/* DIE SPANNEN EINER GROESSE STEHEN IM STYLESHEET, NICHT IN DER KACHEL (DW-P2-1).
 * Um zu wissen, welche Groesse ein Loch schliesst, probiert der Hinweis jede
 * Groesse an jeder Kachel aus (spansForSize: Klasse tauschen, lesen, zurueck) -
 * bei 22 Kacheln 66 Proben, und jede legte das Raster zur Auslegung frei: nach
 * jeder Anpassen-Geste ein zweites volles Layout (gemessen 4x CPU ~25 ms).
 * Was eine Probe misst, haengt nur an der Groessenklasse, den Spuren, die die
 * Kachel in jeder Groesse belegt (`data-span-sizes`, U1 b), und den Spuren des
 * Rasters - darum gilt sie je Spurbild, und nach der ersten Runde misst eine
 * Geste nichts mehr nach. */
const tileSpanMemo = new Map();
function memoSpans(el: HTMLElement, size: string, tracks: string) {
  const key = `${tracks}|${size}|${el.dataset?.spanRows ?? ''}|${el.dataset?.spanSizes ?? ''}`;
  let spans = tileSpanMemo.get(key);
  if (!spans) {
    spans = spansForSize(el, size);
    if (tileSpanMemo.size > 200) tileSpanMemo.clear();
    tileSpanMemo.set(key, spans);
  }
  return spans;
}

export function gridHoleSuggestion(grid: HTMLElement) {
  const tracks = getComputedStyle(grid).gridTemplateColumns;
  const columns = tracks.split(' ').filter((v) => v && v !== 'none').length;
  if (columns < 2) return null;
  const items = [...grid.querySelectorAll<HTMLElement>(':scope > .widget-wrapper[data-widget-id]')].map((el) => {
    const size = [...el.classList].find((c) => c.startsWith('widget-size--'))?.slice('widget-size--'.length) ?? '1x1';
    return { id: el.dataset.widgetId, el, size, ...memoSpans(el, size, tracks) };
  });
  return suggestGridHoleFill(items, columns,
    (item) => WIDGET_SIZE_PRESETS.map((p) => ({ size: p.value, ...memoSpans((item as { el: HTMLElement }).el, p.value, tracks) })));
}

/* WAS BREITE IN INHALT UMSETZT (DW-P2-6, U1 b): das Wetter zeigt in der
 * Breite mehr Tage (4 ab 640px Kachelbreite, 5 ab 860px), in derselben Hoehe.
 * Jede andere Kachel zeigte breiter nur dasselbe groesser. */
const FILL_WIDE_WIDGETS = new Set(['weather']);

/**
 * DAS RASTER HAT KEIN LOCH - UND KEINE KACHEL HOEHE OHNE INHALT (R10 L9,
 * R21 D5, neu gefasst mit U1 b). Nach der dichten Packung sind die Kacheln so
 * hoch wie ihre Daten (`--tile-rows`); was dann noch frei ist:
 *   - rechts neben dem Wetter waechst das Wetter hinein (`rowFillSpans`,
 *     nur `wide`) und zeigt dort mehr Tage;
 *   - ein Loch, unter dem noch eine Kachel steht, fuellt die Kachel darueber
 *     (`columnFillSpans`);
 *   - ein Spaltenende, laenger als ein Kachelabstand, ist auch ein Loch (F9):
 *     eine Kachel daneben waechst in die Breite, sonst die letzte der Spalte
 *     in die Hoehe. Ein kuerzeres laeuft ruhig aus.
 * Beides ist Darstellung (`data-row-fill`/`data-col-fill`), gespeichert bleibt
 * die gewaehlte Groesse.
 *
 * DER ANPASSEN-MODUS ZEIGT DASSELBE RASTER (DW-P2-9, WYSIWYG): er fuellte nicht,
 * und der Lueckenhinweis schlug dann eine Korrektur fuer eine Luecke vor, die
 * ausserhalb nie stand. Jetzt fuellt er wie der Normalmodus; die Hoehe, die
 * eine Kachel nur zum Fuellen bekommt, steht dort als Geist
 * (`--tile-ghost-rows`, dashboard.css) - man sieht, was Inhalt ist und was
 * Platz.
 *
 * Gemessen wird mit abgenommenem Wachstum - die Spans kommen aus Groessenklasse
 * und Daten, nicht aus der letzten Runde dieser Funktion.
 */
export const seenGridColumns = new WeakMap();

export function applyRowFill(grid: HTMLElement, { editing = false, columns: knownColumns = null }: { editing?: boolean; columns?: number | null } = {}) {
  // Nur, was im Raster steht: ein verborgenes Kind belegt keine Zelle.
  const tiles = [...grid.children].filter((el) => getComputedStyle(el).display !== 'none') as HTMLElement[];
  /* ERST LESEN, DANN SCHREIBEN (DW-P2-4). Die Kacheln sind Container
   * (`container: dashboard-widget`); ein `getComputedStyle` nach dem ersten
   * gesetzten Fuell-Attribut verlangte darum Stil UND Layout der ganzen
   * Flaeche noch einmal - gemessen 8 ms bei 4x CPU, mitten im Seitenwechsel.
   * Ein frisch gezeichnetes Raster traegt noch keine Fuellung: dort wird
   * alles vorab gelesen. Nur ein Raster, das schon gefuellt war (neue
   * Spaltenzahl, eine Geste), muss erst zuruecksetzen, damit die Spannen die
   * gewaehlten sind und nicht die gefuellten. */
  const filled = tiles.some((el) => 'rowFill' in el.dataset || 'colFill' in el.dataset);
  const read = () => {
    const columns = knownColumns ?? gridColumnCount(grid);
    seenGridColumns.set(grid, columns);
    if (columns < 2) return { columns, items: [] };
    return {
      columns,
      items: tiles.map((el, index) => {
        const spans = gridSpans(el);
        return {
          id: el.dataset.widgetId || `#${index}`,
          el,
          ...spans,
          wide: FILL_WIDE_WIDGETS.has(el.dataset.widgetId as string) && spans.cols >= 2,
          // Die Kennzahlreihe waechst nicht (so hoch wie ihre Kacheln, `align-self: start`).
          grow: !el.querySelector(':scope > .metric-tiles'),
        };
      }),
    };
  };
  const early = filled ? null : read();
  for (const el of grid.children as HTMLCollectionOf<HTMLElement>) {
    if ('colLock' in el.dataset) {
      delete el.dataset.colLock;
      el.style.removeProperty('--tile-col');
      el.style.removeProperty('--tile-span-cols');
    }
    if ('rowFill' in el.dataset) {
      delete el.dataset.rowFill;
      el.style.removeProperty('--widget-fill-span');
    }
    if ('colFill' in el.dataset) {
      delete el.dataset.colFill;
      el.style.removeProperty('--widget-fill-rows');
      el.style.removeProperty('--tile-ghost-rows');
      delete el.dataset.ghostBlock;
    }
  }
  const { columns, items: read0 } = early ?? read();
  if (columns < 2) {
    // Einspaltig wird nichts gestreckt, also steht auch keine Zusatzzeile (U14).
    for (const el of grid.children as HTMLCollectionOf<HTMLElement>) if (el.dataset?.fillShown) showFillRows(el, 0);
    return;
  }
  // Packen und Fuellen: eine reine Rechnung (fillGridSpans, utils/dashboard-widgets.ts).
  const items = read0;
  const spans = fillGridSpans(items, columns) as Array<(typeof items)[number] & { col?: number }>; // fillGridSpans keeps each item's `el` and `col`; its JSDoc type leaves them out
  // Die Spalte breiter und gewachsener Kacheln steht fest: gleich frueh,
  // weniger Loch (packGrid), und wer nach links waechst, beginnt dort (F9).
  spans.forEach((item, i) => {
    if (item.col === undefined) return;
    items[i].el.dataset.colLock = '';
    items[i].el.style.setProperty('--tile-col', String(item.col + 1));
    items[i].el.style.setProperty('--tile-span-cols', String(Math.min(items[i].cols, columns)));
  });
  spans.forEach((item, i) => {
    const own = items[i];
    if (item.cols !== own.cols) {
      item.el.dataset.rowFill = '';
      item.el.style.setProperty('--widget-fill-span', String(item.cols));
      // Kein Geist fuer Breite (F9): der Inhalt laeuft ueber die ganze Breite,
      // ein Schlitz am Rand laege ueber ihm.
    }
    // HOEHE WIRD INHALT (U14): was die Packung einer Liste an Hoehe zuteilt,
    // fuellen ihre geladenen Zeilen, soweit sie ganz hineinpassen. Gelesen
    // wird nur, was der Renderer ausgerechnet hat (`data-fill-steps`).
    const base = Number(item.el.dataset?.spanRows) || 0;
    const steps = String(item.el.dataset?.fillSteps ?? '').split(',').map(Number).filter((n) => n > 0);
    const extra = steps.length && base ? fillRowCount(steps, base + item.rows - own.rows) : 0;
    if (steps.length || item.el.dataset?.fillShown) showFillRows(item.el, extra);
    if (item.rows !== own.rows) {
      item.el.dataset.colFill = '';
      item.el.style.setProperty('--widget-fill-rows', String(item.rows));
      // Im Anpassen-Modus steht als Geist nur, was danach noch Platz ist.
      const ghost = item.rows - own.rows - (extra ? steps[extra - 1] - base : 0);
      if (editing && ghost > 0) {
        item.el.dataset.ghostBlock = '';
        item.el.style.setProperty('--tile-ghost-rows', String(ghost));
      }
    }
  });
}

/* Zeigt die ersten `k` Zusatzzeilen einer Kachel (U14) und zaehlt "+N weitere"
 * herunter. Schreibt nur, was sich aendert; liest kein Layout.
 * Die ersten sind die in Dokumentreihenfolge, ausser eine Zeile nennt ihren
 * Platz (`data-fill-place="2"`, neben `data-fill-row`); in einem `data-fill-scope` zaehlt "+N weitere"
 * nur dessen Zeilen (Schulkachel: eine Zahl je Person). */
export function showFillRows(el: HTMLElement, k: number) {
  if ((Number(el.dataset.fillShown) || 0) === k) return;
  if (k) el.dataset.fillShown = String(k);
  else delete el.dataset.fillShown;
  el.querySelectorAll('[data-fill-row]').forEach((row, i) => row.toggleAttribute('data-fill-on', i < k));
  el.querySelectorAll<HTMLElement>('[data-fill-place]').forEach((row) => row.toggleAttribute('data-fill-on', Number(row.dataset.fillPlace) < k));
  el.querySelectorAll('[data-fill-group]').forEach((group) => group.toggleAttribute('data-fill-on', k > 0));
  for (const more of el.querySelectorAll<HTMLElement>('[data-fill-more]')) {
    more.dataset.moreBase ??= more.textContent as string;
    const scope = more.closest?.('[data-fill-scope]');
    const rest = (Number(more.dataset.moreRest) || 0) - (scope ? scope.querySelectorAll('[data-fill-row][data-fill-on]').length : k);
    const done = rest <= 0 ? more.dataset.moreDone ?? '' : '';
    more.toggleAttribute('data-fill-gone', rest <= 0 && !done);
    more.textContent = done || (rest > 0 && more.dataset.moreKey ? t(more.dataset.moreKey, { count: rest }) : more.dataset.moreBase);
  }
}

export function renderGridHint(suggestion: { id: string; size: string }) {
  const preset = WIDGET_SIZE_PRESETS.find((p) => p.value === suggestion.size);
  const text = t('dashboard.gridHoleHint', {
    widget: widgetLabel(suggestion.id),
    size: preset ? t(preset.labelKey) : suggestion.size,
  });
  return html`
    <div class="dashboard-grid-hint" role="status">
      <p class="dashboard-grid-hint__text">${text}</p>
      <button type="button" class="btn btn--ghost" data-grid-hint-apply
              data-widget-id=${suggestion.id} data-size=${suggestion.size}>${t('dashboard.gridHoleApply')}</button>
    </div>`;
}

export function updateWidgetConfig(config: WidgetConfig[], id: string, patch: Partial<WidgetConfig>) {
  return config.map((w) => w.id === id ? { ...w, ...patch } : w)
    .map((w, i) => ({ ...w, order: i }));
}


/**
 * WIE VIELE ZEILEN EINE LISTENKACHEL ZEIGT, STEHT IN IHRER HOEHE.
 *
 * Bis hierher war jede Zeilenzahl eine Konstante irgendwo zwischen Server und
 * Renderer - und damit dieselbe fuer eine Kachel, die eine Rasterzeile hoch ist,
 * und fuer eine, die zwei belegt. Die hohe Fassung lief deshalb unten leer, und
 * das war kein Layoutfehler, sondern fehlender Nachschub.
 *
 * Die Regel steht HIER und nicht an den Aufrufstellen, damit die naechste
 * Listenkachel sie erbt statt eine eigene Zahl zu erfinden. Sie liest den
 * Zeilen-Span der Groessenklasse (`<spalten>x<zeilen>`), nicht die Pixelhoehe:
 * die kennt erst der Browser, und eine Zeilenzahl, die vom Messzeitpunkt
 * abhaengt, springt beim Laden.
 *
 * DIE REGEL GILT AUCH FUER KALENDER UND AUFGABEN (#2087, D#2038). Beide waren
 * Ausnahmen: der Kalender zeigte seine Stufe (5/8/12) plus zwei beendete in
 * jeder Groesse, die Aufgaben bekamen gar keine Groesse und zeigten immer
 * fuenf. Eine 1x1-Kachel wurde so hoeher als eine Rasterzeile, und weil die
 * Zeile mit ihrer hoechsten Kachel waechst (`grid-auto-rows: minmax(132px,
 * auto)`), stand bei den Nachbarn „+N weitere" ueber leerem Raum. Jetzt:
 *   - 1x1 zeigt drei Zeilen, auch Kalender und Aufgaben, plus Fusszeile.
 *   - Hoch zeigt fuenf; beim Kalender die Stufe aus seinen Optionen. Eine
 *     laengere Liste ist eine hoehere Kachel, nicht eine hoehere Zeile der
 *     Nachbarn. Seit U1 b (DW-P1-3) ist das die Regel fuer JEDE Liste: die
 *     Zahl hier ist die Obergrenze, die Hoehe kommt aus den gezeigten Zeilen
 *     (`tileSpan` -> `contentSpanRows`). Darstellung, keine gespeicherte
 *     Groesse.
 *   - Beendete Termine zaehlen innerhalb der Zeilen, nach dem Kommenden
 *     (`ENDED_EVENTS_SHOWN`).
 *   - Die Wand hat ihren eigenen Deckel (`WALL_ROW_CAP`) und liest weder
 *     Groesse noch Stufe.
 * NICHT geloest ist die Pixelvarianz zwischen Kacheltypen: eine Notizzeile ist
 * hoeher als eine Geburtstagszeile, drei Zeilen sind also nicht ueberall
 * gleich hoch.
 */
const LIST_ROWS_SHORT = 3;
export const LIST_ROWS_TALL = 5;

/* DIE TELEFON-BUEHNE (R14, A7 P2-2). Unter 640px ist das Raster eine Spalte
 * und die Uebersicht ein Scroll von 3,8 Bildschirmen (gemessen 3192px bei
 * 390x844); jede hohe Kachel trug dort fuenf Zeilen, obwohl ihre Hoehe nicht
 * neben einer Nachbarin stand, sondern unter ihr. Dieselbe Grenze wie der
 * Anpassen-Kopf (dashboard.css, 639px), damit beide dieselbe Frage gleich
 * beantworten. Ohne `matchMedia` (Node-Tests, alte Umgebungen) ist es die
 * breite Buehne - dort aendert sich nichts. */
const PHONE_STAGE_QUERY = '(max-width: 639px)';
