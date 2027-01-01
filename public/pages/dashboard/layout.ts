import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { moduleApp } from '/shell/module-app.ts';
import { getExtensionWidgetMeta, isExtensionWidget, buildDefaultWidgetConfig } from '/utils/extension-widgets.ts';
import { layoutHintTiles } from '/utils/dashboard-layout-hint.ts';
import { emptyHintHTML } from '/utils/empty-state.ts';
import { renderClockWidget } from './clock.ts';
import { renderHiddenWidgetsTray, renderWidgetCustomizeControls } from './customize/controls.ts';
import { widgetSizeClass } from './customize/options-data.ts';
import { onDesktopStage } from './fab.ts';
import { MEAL_ORDER, greeting, mastheadDateLabel } from './format.ts';
import { drawnSpanRows, emptySpan, onPhoneStage, tileSpanOf } from './tile-grid.ts';
import { draw, foreign, isEmptyMarkup } from './markup.ts';
import type { Markup } from './markup.ts';
import { skeletonWidget, widgetEmpty, widgetHeader } from './tile-parts.ts';
import { renderBudgetWidget } from './tiles/budget.ts';
import { renderCalendarWidget } from './tiles/calendar.ts';
import { renderCountdowns, renderUpcomingBirthdays } from './tiles/dates.ts';
import { renderFamilyWidget } from './tiles/family.ts';
import { renderCycleWidget, renderFastingWidget, renderHealthWidget, renderNutritionWidget } from './tiles/health.ts';
import { renderHousekeepingWidget } from './tiles/housekeeping.ts';
import { renderTodayMeals } from './tiles/meals.ts';
import { renderMetricTiles } from './tiles/metrics.ts';
import { renderPinnedNotes } from './tiles/notes.ts';
import { renderPantryWidget } from './tiles/pantry.ts';
import { renderQuickLinks } from './tiles/quick-links.ts';
import { renderRewardsWidget } from './tiles/rewards.ts';
import { renderScheduleWidget } from './tiles/schedule.ts';
import { renderShoppingTile } from './tiles/shopping.ts';
import { renderUrgentTasks } from './tiles/tasks.ts';
import { renderWasteWidget } from './tiles/waste.ts';
import { todaySheetSpeaks } from './today/cockpit-model.ts';
import { PROGRAM_ROW_CAP } from './today/program.ts';
import { renderWeatherUnavailable, renderWeatherWidget } from './weather.ts';
import { MODULE_FOR_WIDGET, isWidgetModuleEnabled, widgetLabel } from './widgets.ts';
import type { DashboardUser, WidgetConfig, WidgetOptions } from './widgets.ts';
import type { PermissionPayload } from '/permissions.ts';
import type { OverviewData, OverviewEvent } from './state.ts';
import type { WeatherData } from './weather.ts';
import type { Task } from './tiles/tasks.ts';
import type { Birthday, Countdown } from './tiles/dates.ts';
import type { BudgetData } from './tiles/budget.ts';
import type { RewardsData } from './tiles/rewards.ts';
import type { CycleData, FastingData, NutritionData } from './tiles/health.ts';
import type { MealEntry } from './tiles/meals.ts';
import type { Note } from './tiles/notes.ts';
import type { PantryData } from './tiles/pantry.ts';
import type { QuickLink } from './tiles/quick-links.ts';
import type { ScheduleData } from './tiles/schedule.ts';
import type { ShoppingList } from './tiles/shopping.ts';
import type { MetricsHealthBlock, MetricsHousekeepingBlock, SplitBalance } from './tiles/metrics.ts';
import type { AvailabilityRow } from './tiles/family.ts';
import type { WasteData } from './tiles/waste.ts';

/**
 * The `/dashboard` payload as the tile renderers read it: the shared fields of the today parts
 * (OverviewData) plus every block a tile draws. Each block is typed with the shape its renderer
 * takes; a block read by two renderers is typed so that both accept it.
 */
export interface DashboardData extends OverviewData {
  urgentTasks?: Task[];
  openTaskCount?: number | null;
  overdueTaskCount?: number | null;
  memberTodayTasks?: { user_id: number; open_count?: number | string | null }[];
  familyStatuses?: AvailabilityRow[];
  todayMeals?: MealEntry[];
  weekEvents?: OverviewEvent[];
  shoppingLists?: ShoppingList[];
  shoppingTile?: { lists?: ShoppingList[]; openCount?: number | null; listCount?: number | null } | null;
  shoppingOpenLists?: number | null;
  splitBalance?: SplitBalance | null;
  birthdays?: Birthday[];
  birthdayTotal?: number | null;
  countdowns?: Countdown[];
  countdownTotal?: number | null;
  budget?: BudgetData;
  rewards?: RewardsData;
  health?: MetricsHealthBlock;
  cycle?: CycleData | null;
  fasting?: FastingData | null;
  nutrition?: NutritionData;
  housekeeping?: MetricsHousekeepingBlock;
  schedule?: ScheduleData | null;
  waste?: WasteData | null;
  pantryExpiring?: PantryData;
  pinnedNotes?: Note[];
  pinnedNotesCount?: number | null;
  notesTotal?: number | null;
  quicklinks?: QuickLink[];
}

/** Ein Renderer je Kachel-Id: Koerper der Kachel bei dieser Groesse und diesen Optionen. */
type TileRenderers = Record<string, (size: string, options?: WidgetOptions) => Markup>;

/** Der Kopf-Zustand des Skeletts: Blatt sichtbar oder nicht, und seine Hoehe in px. */
interface SkeletonHead {
  sheet: boolean;
  px: number;
}

/* DIE KACHELN EINZELN ZEICHENBAR (DW-P2-1). Das Raster zeichnet sie alle, eine
 * Anpassen-Geste nur die, die sie aendert (patchCustomize in render()) - aus
 * DENSELBEN drei Teilen, damit Geste und Aufbau nie zwei Fassungen einer Kachel
 * zeichnen: die Renderer je Widget, der Koerper einer Kachel, ihr Rahmen. */
export function dashboardTileRenderers(cfg: WidgetConfig[], data: DashboardData, weather: WeatherData | null, currency: string, { visibleMealTypes = MEAL_ORDER, glanceHidden = false, familyManage = null, now, targetPermissions = null }: { visibleMealTypes?: readonly string[]; glanceHidden?: boolean; familyManage?: string | null; now?: Date; targetPermissions?: PermissionPayload | null } = {}): TileRenderers {
  const healthOptions = cfg.find((w) => w.id === 'health')?.options;
  return {
    tasks: (size) => renderUrgentTasks(data.urgentTasks ?? [], data.openTaskCount as null, size),
    calendar: (size, options) => renderCalendarWidget(data, size, options),
    birthdays: (size) => renderUpcomingBirthdays(data.birthdays ?? [], size, data.birthdayTotal as null),
    countdown: (size) => renderCountdowns(data.countdowns ?? [], size, data.countdownTotal as null),
    budget: (size) => renderBudgetWidget(data.budget ?? {}, currency, size),
    rewards: (size) => renderRewardsWidget(data.rewards ?? {}, size),
    health: (size, options) => renderHealthWidget(data.health ?? {}, size, options),
    cycle: (size) => renderCycleWidget(data.cycle, size),
    fasting: (size) => renderFastingWidget(data.fasting, size),
    nutrition: (size) => renderNutritionWidget(data.nutrition, size),
    housekeeping: (size) => renderHousekeepingWidget(data.housekeeping ?? {}, currency, size),
    schedule: (size) => renderScheduleWidget(data.schedule, data.users ?? [], size),
    waste: (size) => renderWasteWidget(data.waste, size),
    pantry: (size) => renderPantryWidget(data.pantryExpiring, size),
    family: (size) => renderFamilyWidget(data.users ?? [], data, { manageHref: familyManage as null, size }),
    meals: (size) => renderTodayMeals(data.todayMeals ?? [], visibleMealTypes, data.users as never[], size),
    notes: (size) => renderPinnedNotes(data.pinnedNotes ?? [], size, data.notesTotal as null),
    shopping: (size) => renderShoppingTile(data, size),
    // Hier ankommen heisst eingerichtet (`isWidgetModuleEnabled`); fehlt das
    // Wetter trotzdem, sagt die Kachel es, statt zu verschwinden.
    weather: (size) => (weather ? renderWeatherWidget(weather, size) : renderWeatherUnavailable(size)),
    clock: (size) => renderClockWidget({ size, now }),
    quicklinks: (size) => renderQuickLinks(data.quicklinks ?? [], size),
    // Die Kachelreihe braucht als einziges Widget zu wissen, wer sonst noch
    // dasteht - sie ist die einzige, die fremde Zahlen zeigt. Gerechnet aus
    // DERSELBEN Bedingung, nach der die Kacheln gleich gefiltert werden, damit
    // die beiden nicht auseinanderlaufen; `metrics` selbst ist ausgenommen, es
    // waere sonst sein eigener Grund zu schweigen.
    // Dazu, welche Zahl das Heute-Blatt schon nennt (offene Freigaben): die
    // Kein-Echo-Regel gilt auch zwischen Blatt und Kachel. Ein ausgeblendetes
    // Blatt nennt nichts.
    metrics: (size) => renderMetricTiles(data, currency, new Set(
      cfg.filter((w) => w.visible && w.id !== 'metrics' && isWidgetModuleEnabled(w.id, targetPermissions)).map((w) => w.id),
    ), glanceHidden ? new Set() : todaySheetSpeaks(data, cfg), size, healthOptions, targetPermissions),
  };
}

/** Steht die Kachel im Raster? (Sichtbar, Modul an, ein Renderer da.) */
export function dashboardTileListed(w: WidgetConfig, renderers: TileRenderers, targetPermissions: PermissionPayload | null = null) {
  return Boolean(w.visible && isWidgetModuleEnabled(w.id, targetPermissions) && (renderers[w.id] || isExtensionWidget(w.id)));
}

/** Der Koerper einer Kachel; leer heisst: keine Kachel (der Renderer hat nichts). */
export function renderWidgetBody(w: WidgetConfig, renderers: TileRenderers): Markup {
  try {
    if (isExtensionWidget(w.id)) {
      return html`<div class="widget extension-widget-mount" data-extension-widget-mount="1">
            ${widgetEmpty(t('common.loading'))}
          </div>`;
    }
    return renderers[w.id](w.size, w.options);
  } catch (err) {
    console.error(`[dashboard] Widget "${w.id}" konnte nicht gerendert werden`, err);
    return renderWidgetError(w.id);
  }
}

/** Der Rahmen um den Koerper: Groesse, Id, im Anpassen-Modus die Leiste.
 *  Kein `draggable="true"` (DW-P2-3): gezogen wird ueber SortableJS am Griff,
 *  und das DOM-Attribut schaltete natives Ziehen ein, das ihm die Geste nimmt. */
export function renderWidgetWrapper(w: WidgetConfig, body: Markup, { editing = false, index = 0, total = 1, phoneCustomize = false }: { editing?: boolean; index?: number; total?: number; phoneCustomize?: boolean } = {}) {
  // Die Spanne des Koerpers hebt der Rahmen an sich (tile-grid.ts, U1 b).
  const span = tileSpanOf(body);
  return html`<div class="widget-wrapper ${widgetSizeClass(w.size)} ${editing ? 'widget-wrapper--editing' : ''}"
                   data-widget-id="${w.id}" data-span-rows=${span ? span.rows : nothing} data-span-sizes=${span ? span.sizes : nothing} data-fill-steps=${span?.steps ? span.steps : nothing} style=${span ? `--tile-rows: ${span.rows}` : nothing}>
        ${editing ? renderWidgetCustomizeControls(w, index, total, { phoneCustomize }) : nothing}
        ${body}
      </div>`;
}

export function renderDashboardLayout(cfg: WidgetConfig[], data: DashboardData, weather: WeatherData | null, currency: string, { editing = false, visibleMealTypes = MEAL_ORDER, glanceHidden = false, familyManage = null, drawn = null, bodies = null, phoneCustomize = false, targetPermissions = null }: { editing?: boolean; visibleMealTypes?: readonly string[]; glanceHidden?: boolean; familyManage?: string | null; drawn?: WidgetConfig[] | null; bodies?: Map<string, Markup> | null; phoneCustomize?: boolean; targetPermissions?: PermissionPayload | null } = {}) {
  const widgetById = dashboardTileRenderers(cfg, data, weather, currency, { visibleMealTypes, glanceHidden, familyManage, targetPermissions });

  const tiles = cfg
    .filter((w) => dashboardTileListed(w, widgetById, targetPermissions))
    .map((w, index, arr) => {
      const body = renderWidgetBody(w, widgetById);
      if (isEmptyMarkup(body)) return nothing;
      // Was wirklich im Raster steht - die Vorhersage des Skeletts (rememberGridHint),
      // samt der Hoehe aus den Daten (U1 b).
      drawn?.push(w);
      drawnSpanRows.set(w.id, tileSpanOf(body)?.rows ?? 0);
      // Und was die naechste Geste nicht neu zeichnen muss (patchCustomize).
      bodies?.set(w.id, body);
      return renderWidgetWrapper(w, body, { editing, index, total: arr.length, phoneCustomize });
    });

  // Alle Widgets ausgeblendet: kein toter Screen, sondern ein Hinweis zurück
  // in die Anpassung (das Cockpit oben bleibt als Orientierung erhalten).
  const gridInner = tiles.some((tile) => tile !== nothing)
    ? tiles
    : foreign(emptyHintHTML(t('dashboard.allWidgetsHidden'), { icon: 'layout-dashboard' }));
  // Dicht gepackt in jedem Zustand (dashboard.css, `.dashboard__grid`): die
  // Reihenfolge ist die Rangfolge, kein Schalter mehr fuer umsortierte Layouts.
  /* DAS RASTER HAT SEINE EIGENE UEBERSCHRIFT (Critique 2026-09-23). Ohne sie
   * hingen alle Widget-h3 unter der h2 „Heute wichtig" - wer per Ueberschriften
   * navigiert, hielt Budget, Wetter und Notizen fuer Teile des Kopfbands, und
   * wer das Kopfband ausblendet, hatte gar keine h2 mehr ueber ihnen. Sichtbar
   * waere sie ein drittes Etikett ueber Kacheln, die ihre eigenen Koepfe tragen;
   * gebraucht wird sie nur als Gliederungsebene. Das Wort ist dasselbe, das die
   * Anpassen-Leiste benutzt („Widgets anpassen", „Ausgeblendete Widgets"). */
  const heading = html`<h2 class="sr-only" id="dashboard-widgets-title">${t('dashboard.widgetsHeading')}</h2>`;
  // Fuer welche Buehne die Kacheln gezeichnet sind (createPhoneProgramFit):
  // am Telefon ohne Spannen und mit kurzen Listen, breit mit beidem.
  const grid = html`<div class="dashboard__grid ${editing ? 'dashboard__grid--editing' : ''}" id="dashboard-widget-grid"
                    data-tile-stage="${onPhoneStage() ? 'phone' : 'wide'}"
                    role="region" aria-labelledby="dashboard-widgets-title">${gridInner}</div>`;
  // Im Bearbeiten-Modus steht die Wieder-Einblenden-Leiste UEBER dem Raster
  // (R14, A7 P2-2), wie die Widget-Galerie in iOS: mobil lag der Vorrat mit 14
  // Chips unter 3924px Raster, und wer eine Kachel zurueckholen wollte, musste
  // an allen anderen vorbei. Sie bleibt der Ausweg aus der Sackgasse
  // „ausgeblendet", nur jetzt am Anfang des Wegs.
  return html`${heading}${editing ? html`${renderHiddenWidgetsTray(cfg, glanceHidden, { targetPermissions })}${grid}` : grid}`;
}

/* DAS SKELETT VERSPRICHT DAS LAYOUT, DAS GLEICH KOMMT (Critique R1, A10).
 * Es zeichnete das Standard-Raster, waehrend die eigene Anordnung erst mit
 * `/preferences` eintrifft - wer sein Dashboard umgebaut hatte, sah beim Laden
 * jedes Mal fremde Kacheln aufblitzen und dann umspringen. Ein Ladezustand,
 * der etwas anderes zeigt als das Ergebnis, ist kein Platzhalter, sondern ein
 * kurzer falscher Bildschirm.
 *
 * Der Cache ist bewusst duenn: nur Sichtbarkeit und Groesse, also genau das,
 * was die Kachelform bestimmt. Er ist eine VORHERSAGE, keine Quelle - die
 * Wahrheit bleibt die Serverantwort, und ein veralteter oder kaputter Eintrag
 * faellt still auf den Standard zurueck.
 *
 * Er liegt in utils/dashboard-layout-hint.ts, weil er seit #585 auch beim
 * Abmelden verworfen werden muss - die Begruendung steht dort. */

export function renderDashboardSkeleton(user: DashboardUser | null = null, { head = null }: { head?: SkeletonHead | null } = {}) {
  // Mit den Hoehen aus den Daten (U1 b): jede Kachel steht schon im Skelett so
  // hoch, wie sie beim letzten Zeichnen war - auch die Kalenderliste mit acht
  // oder zwoelf Terminen (#2087).
  const defaults = buildDefaultWidgetConfig().filter((w) => w.visible && isWidgetModuleEnabled(w.id));
  const hint = layoutHintTiles(defaults.map((w) => w.size));
  const tiles = hint.sizes
    .map((size, i) => html`<div class="widget-wrapper ${widgetSizeClass(size)}" style=${hint.spans[i] ? `--tile-rows: ${hint.spans[i]}` : nothing}>${skeletonWidget(3)}</div>`);
  return html`
    ${renderMastheadSkeleton(user, head)}
    <div class="dashboard__grid">${tiles}</div>
  `;
}

/* DAS SKELETT HAT DIE FORM DER SEITE, NICHT NUR DIE DER KACHELN (DW-P2-5,
 * R22 D4 "Skelette in Zielform"). Es zeichnete zwei Balken und darunter
 * gleich das Raster: kein Gruss, kein Heute-Blatt. Am Telefon stand das
 * Raster bei y 80 und der Inhalt bei y 720, am Desktop 72 gegen 572 - die
 * ganze Seite sprang beim Laden um, und die Rangordnung (Blatt, dann
 * Kacheln) stand im Skelett auf dem Kopf.
 *
 * Jetzt traegt es dieselben Klassen wie der echte Kopf: Datumszeile,
 * Gruss und Werkzeuge in ihren Zeilenboxen (Platzhaltertext in
 * `.skeleton-text`, die Hoehe kommt aus Schrift und Zeilenhoehe), darunter
 * das Blatt mit Kopf und Zeilen - so viele, wie zuletzt in den ersten Schirm
 * passten. Wie hoch das Band zuletzt WIRKLICH war (das Blatt haengt am Tag),
 * weiss `headHint` je Fenstergroesse; mit dem Wert steht das Raster dort, wo
 * es gleich steht. Ohne Wert gilt die Form allein. */
function renderMastheadSkeleton(user: DashboardUser | null, head: SkeletonHead | null) {
  // Platzhaltertext; der Gruss kommt aus greeting() als Text.
  const bar = (text: unknown) => html`<span class="skeleton skeleton-text">${text}</span>`;
  const sheet = head ? head.sheet : true;
  // Am Telefon so viele Zeilen, wie das Blatt hoechstens zeigt: das Band
  // endet an der gemerkten Hoehe bzw. am Falz (dashboard.css), und was
  // darueber hinausgeht, schneidet die Karte ab - wie das echte Blatt fuellt
  // es den ersten Schirm. Breit: Kopf, Zeitleiste und die naechsten Zeilen,
  // gemessen im Seed etwa fuenf Zeilenhoehen.
  const rows = onPhoneStage() ? PROGRAM_ROW_CAP + 2 : 5;
  const row = () => html`
        <div class="today-cockpit-card today-cockpit-card--skeleton">
          <span class="module-seal today-cockpit-card__icon skeleton"></span>
          <span class="today-cockpit-card__body">
            <strong class="today-cockpit-card__value">${bar(t('dashboard.todayTitle'))}</strong>
            <span class="today-cockpit-card__sub">${bar(t('common.loading'))}</span>
          </span>
        </div>`;
  const sheetHtml = sheet ? html`
      <div class="today-cockpit today-cockpit--skeleton">
        <div class="today-cockpit__grid">
          <div class="today-cockpit__header">
            <span class="module-seal today-cockpit__seal skeleton"></span>
            <div class="today-cockpit__heading"><h2>${bar(t('dashboard.todayTitle'))}</h2></div>
          </div>
          <div class="today-cockpit__rows">${Array.from({ length: Math.max(1, rows) }, row)}</div>
        </div>
      </div>` : nothing;
  return html`
    <section class="dashboard-masthead dashboard-masthead--skeleton${sheet ? '' : ' dashboard-masthead--slim'}" aria-hidden="true" style=${head ? `--skeleton-head-size: ${head.px}px` : nothing}>
      <div class="dashboard-overview">
        <div class="dashboard-overview__header">
          <span class="dashboard-overview__date">${bar(mastheadDateLabel())}</span>
          <div class="dashboard-overview__title">${bar(greeting(user?.display_name ?? ''))}</div>
          <div class="dashboard-overview__tools">
            <span class="skeleton dashboard-skeleton-tool"></span>
            <span class="skeleton dashboard-skeleton-tool"></span>
            <span class="skeleton dashboard-skeleton-tool dashboard-skeleton-tool--wide"></span>
            ${onDesktopStage() ? html`<span class="skeleton dashboard-skeleton-tool dashboard-skeleton-tool--pill"></span>` : nothing}
          </div>
        </div>
      </div>${sheetHtml}
    </section>`;
}

// Distinkter Fehlerzustand: verhindert, dass ein Ladefehler wie ein ruhiger,
// leerer Tag aussieht (falsch beruhigend). Bietet einen Retry, der neu lädt.
// Die Meldung unterscheidet Sitzungsablauf (401/403) und Serverfehler (5xx)
// von einem generischen Verbindungsproblem — Retry hilft nicht überall gleich.
export function renderDashboardError(status: number | null = null) {
  const messageKey = status === 401 || status === 403
    ? 'dashboard.loadErrorSession'
    : (typeof status === 'number' && status >= 500)
      ? 'dashboard.loadErrorServer'
      : 'dashboard.loadError';
  return html`
    <div class="dashboard-error" role="alert">
      <i data-lucide="cloud-off" class="dashboard-error__icon" aria-hidden="true"></i>
      <p class="dashboard-error__text">${t(messageKey)}</p>
      <button type="button" class="btn btn--secondary" id="dashboard-retry">
        <i data-lucide="refresh-cw" aria-hidden="true"></i>
        ${t('common.retry')}
      </button>
    </div>
  `;
}

/* DIE FEHLERKACHEL SPRICHT DEN KOPF DER ANDEREN (DW-P3-2). Sie baute ihren
 * eigenen: ein `<span>` als Titel und eine nackte Glyphe - kein Siegel, keine
 * Ueberschrift. Der dritte Kopf-Dialekt der Uebersicht, und am Screenreader
 * fehlte genau diese Kachel in der Ueberschriften-Navigation. Jetzt derselbe
 * `widgetHeader` (h3, Vollton-Siegel ihres Moduls, ohne Link: wohin sie
 * fuehrt, weiss sie im Fehlerfall nicht sicher), darunter die ruhige Zeile mit
 * dem Wiederholen am Ende. Der Rand in Danger-Toenung bleibt das Zeichen
 * "kaputt, nicht leer" (siehe Fehler-Isolation in renderDashboardLayout). */
function widgetErrorSeal(id: string) {
  return MODULE_FOR_WIDGET[id] ?? (id === 'family' ? 'contacts' : 'dashboard');
}

export function renderWidgetError(id: string) {
  return html`<div class="widget widget--error" role="alert" ${emptySpan('1x1')}>
    ${widgetHeader(id, widgetLabel(id), null, null, null, widgetErrorSeal(id))}
    ${widgetEmpty(t('dashboard.widgetError'), { label: t('common.retry'), icon: 'refresh-cw', attrs: { 'data-widget-retry': id } }, id)}
  </div>`;
}


const _extensionWidgetModules = new Map();

export async function mountExtensionWidgets(shell: Element, cfg: WidgetConfig[], user: DashboardUser | null) {
  const mounts = shell.querySelectorAll('[data-extension-widget-mount]');
  // Before the first import: the toast belongs to the overview (shell/module-app.ts).
  const app = moduleApp();
  await Promise.all([...mounts].map(async (mount) => {
    const wrapper = mount.closest<HTMLElement>('[data-widget-id]');
    const id = wrapper?.dataset?.widgetId;
    if (!id) return;
    const w = cfg.find((item) => item.id === id);
    const meta = getExtensionWidgetMeta(id);
    if (!meta?.entry) return;
    try {
      let mod = _extensionWidgetModules.get(meta.entry);
      if (!mod) {
        mod = await import(/* @vite-ignore */ meta.entry);
        _extensionWidgetModules.set(meta.entry, mod);
      }
      mount.replaceChildren();
      if (typeof mod.renderWidget !== 'function') {
        throw new Error('renderWidget export missing');
      }
      await mod.renderWidget(mount, {
        size: w?.size,
        options: w?.options ?? {},
        user,
        app,
      });
      if (window.lucide) window.lucide.createIcons({ el: mount });
    } catch (err) {
      console.error(`[dashboard] Extension widget "${id}" konnte nicht gerendert werden`, err);
      draw(mount, renderWidgetError(id));
    }
  }));
}
