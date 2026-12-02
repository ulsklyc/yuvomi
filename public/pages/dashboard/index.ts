/**
 * Modul: Dashboard
 * Zweck: Startseite mit Begrüßung, Terminen, Aufgaben, Essen, Notizen und FAB
 * Abhängigkeiten: /api.js
 */

import { api } from '/api.js';
import { createPageController } from '/utils/page-lifecycle.js';
import { t, getLocale, getNumberFormat } from '/i18n.js';
import { relativeDateLabel } from '/utils/day-label.js';
import { errorSentence } from '/utils/friendly-error.js';
import { todayKey as householdToday } from '/shared/date.js';
import { findPageFab } from '/utils/fab.js';
import { setLeaveGuard } from '/utils/leave-guard.js';
import { confirmModal } from '/components/modal.js';
import { expandIn } from '/utils/ux.js';
import { swapContent } from '/utils/content-swap.js';
import { dashboardRequest, dashboardQueryFiltersCounts, dashboardQuery, sameWidgetConfig, WIDGET_SIZE_OPTIONS, WIDGET_SIZE_PRESETS, fetchPendingReminders } from '/utils/dashboard-widgets.js';
import { buildDefaultWidgetConfig, normalizeDashboardConfigWithExtensions, isExtensionWidget } from '/utils/extension-widgets.js';
import { isWallActive, enterWallMode, syncWallMode } from '/utils/wall-mode.js';
import { mountZonePrompt } from '/utils/household-zone-hint.js';
import { mountFirstSteps, startFirstSteps } from '/utils/first-steps.js';
import { wireWallTimer } from '/components/wall-timer.js';
import { headHint, layoutHintQuery, rememberLayoutHint } from '/utils/dashboard-layout-hint.js';
import { emptyHintHTML } from '/utils/empty-state.js';
import { fitMetricLeads } from '/utils/metric-card.js';
import { primeMealTypeNames } from '/utils/meal-types.js';
import { wireRecipeThumbs } from '/utils/recipe-thumb.js';
import { wireNoteCategoryOverflow } from '/utils/note-category-overflow.js';
import { installPopoverMenus } from '/utils/popover-menu.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { WALL_HEAL_MS, WALL_ROW_CAP, startClockTicker, updateClockWidget } from './clock.ts';
import { attachSizeIndicators, mergePhoneDisplayCfg, renderHiddenWidgetsTray, renderWidgetCustomizeControls, renderWidgetSizeMenu, renderWidgetTileMenu } from './customize/controls.ts';
import { loadCalendarSources, loadShoppingLists, widgetSizeClass } from './customize/options-data.ts';
import { customizeHasChanges, customizeLeaveAllowed, renderCustomizeFootnote, renderDashboardOverview } from './customize/overview.ts';
import { openWidgetOptions } from './dialogs/widget-options.ts';
import { calendarEventRoute, eventHasEnded, eventOccurrenceDateKey, eventStartDate, householdNowStamp, localizeEventLists } from './events.ts';
import { FAB_NEW_BTN, NEW_SHEETS, initFab, openNewTarget, renderFab, renderNewPill, setCustomizeFabHidden, wireNewMenu } from './fab.ts';
import { MEAL_ORDER, formatDueDate, greeting, greetingPeriod, mastheadDateLabel, normalizeVisibleMealTypes } from './format.ts';
import { dashboardTileListed, dashboardTileRenderers, renderDashboardError, renderDashboardLayout, renderDashboardSkeleton, renderWidgetBody, renderWidgetError, renderWidgetWrapper } from './layout.ts';
import { wireLinks } from './links.ts';
import { ONBOARDING_KEY, maybeHintCustomize, onboardingCardPlacement, showOnboarding } from './onboarding.ts';
import { overviewMemoKey, overviewSignature, staleOnReturn, usableOverviewMemo, watchOverviewWrites } from './overview-memo.ts';
import { announceDashboard, arrangeChildren, captureRebuildFocus, captureTileRects, elementsFromHtml, focusKeyOf, focusTarget, measureTileFlip, nearestScrollDelta, placeBefore, playGridShift, playTileFlip, restoreFocusAfterRebuild, rowsArriving, rowsLeaving, shownRowKeys, startTileFlip, syncCustomizeControls, tileBodyChanged, tileDrawKey, todayFocusFallbacks, visibilityKey } from './rebuild.ts';
import { overviewState } from './state.ts';
import { applyRowFill, calendarRowCap, carryTileSizes, drawnSpanOf, gridColumnCount, gridHoleSuggestion, listRowCap, onPhoneStage, rememberGridHint, renderGridHint, reorderWidgetConfig, seenGridColumns, setTileSpan, tileSpanOf, updateWidgetConfig, viewportKey, watchHeadSize, watchTileSizes } from './tile-grid.ts';
import { widgetHeader } from './tile-parts.ts';
import { METRIC_TILE_ORDER, renderBudgetWidget } from './tiles/budget.ts';
import { calendarTileModel, renderCalendarWidget, renderUpcomingEvents } from './tiles/calendar.ts';
import { renderCountdowns } from './tiles/dates.ts';
import { familyManageHref, renderFamilyWidget } from './tiles/family.ts';
import { renderCycleWidget, renderFastingWidget, renderNutritionWidget, wireFastingWidget } from './tiles/health.ts';
import { renderHousekeepingWidget } from './tiles/housekeeping.ts';
import { renderTodayMeals } from './tiles/meals.ts';
import { renderMetricTiles, selectMetricTiles, shoppingSoleListRoute } from './tiles/metrics.ts';
import { renderPinnedNotes } from './tiles/notes.ts';
import { renderPantryWidget } from './tiles/pantry.ts';
import { renderQuickLinks } from './tiles/quick-links.ts';
import { renderRewardsWidget } from './tiles/rewards.ts';
import { renderScheduleWidget } from './tiles/schedule.ts';
import { renderShoppingLists, renderShoppingTile } from './tiles/shopping.ts';
import { renderUrgentTasks } from './tiles/tasks.ts';
import { renderWasteWidget } from './tiles/waste.ts';
import { buildTodayCockpitModel, todayMoreRoute, wireTodayMore, wireTodayOverdue } from './today/cockpit-model.ts';
import { renderTodayCockpit } from './today/cockpit.ts';
import { PROGRAM_ROW_CAP, PROGRAM_ROW_CAP_PHONE, buildTodayHighlights, buildTodayProgram, childDefaultFor, createPendingIcons, createPhoneProgramFit, measurePhoneProgram, programRowsThatFit, refitTodayStage, replaceProgramSheet, taskForOthersOnly } from './today/program.ts';
import { buildTodayTimeline, placeTodayTimelineFlag, renderTodayMiniTimeline, renderTodayPeek, revealTodayPeekTarget, todayPeekTarget, updateTodayTimelineNow, wireTodayTimeline } from './today/timeline.ts';
import { WALL_WHO_LADDER, createWallFit, fitWallWho, planWallWhoLines, renderWallWho, shedWallProgram } from './wall/program.ts';
import { FAB_ACTIONS, rebuildWall, releaseWallMarker, renderWallSurface, renderWallWeather, takeWallFocusIntent, wireWallExit } from './wall/surface.ts';
import { maybeUpdateAutoLocation, renderWeatherUnavailable, renderWeatherWidget, weatherDayLabel, weatherMotionAttr, weatherSpanModel, weatherTempBand, weatherTodayRange, weatherToneKey, wireWeatherRefresh } from './weather.ts';
import { isWidgetModuleEnabled, mountExtensionWidgets, setCountdownAvailability, setHtml, setWeatherAvailability, weatherAvailable, weatherAvailableFrom, widgetLabel } from './widgets.ts';

// Hält den AbortController des aktuellen FAB-Listeners - wird bei jedem render() erneuert.
let _fabController = null;

export async function render(container, { user, signal: routeSignal = null } = {}) {
  _fabController?.abort();
  // Zwei Achsen, ein Controller (#976/#977): das Router-Signal faellt beim
  // Verlassen der Seite, der eigene Controller beim naechsten eigenen Aufbau.
  // Alles, was dieser Aufbau verdrahtet, haengt an `signal` - nicht am
  // Modul-Feld, sonst registrierte ein ueberholter Aufbau seine Timer am
  // Controller des neueren. Ein verspaeteter Neuaufbau nach dem Verlassen
  // zeichnet gar nichts mehr.
  if (routeSignal?.aborted) return;
  const controller = createPageController(routeSignal);
  _fabController = controller;
  const { signal } = controller;
  overviewState.viewer = user ?? null;

  // Der Wand-Modus ist ein Zustand DIESER Seite, kein zweiter Ort: die Route,
  // die Daten, der stille Refresh und die Echo-Regel bleiben dieselben - nur
  // Massstab, Dichte und Bedienbarkeit aendern sich. Ob er laeuft, hat der
  // Router bereits an der Wurzel vermerkt (utils/wall-mode.js).
  const wallMode = isWallActive();

  // Ein frischer Stand von eben zeichnet sofort (`_overviewMemo`, oben) - dann
  // gibt es kein Skelett: der Inhalt steht, bevor der Browser ein Bild malt.
  watchOverviewWrites();
  const memo = wallMode ? null : usableOverviewMemo(overviewState.overviewMemo, {
    key: overviewMemoKey(user),
    now: new Date(),
    today: householdToday(),
  });

  // Die zuletzt gezeichnete Hoehe des Kopfbands bei dieser Fenstergroesse.
  const head = wallMode || memo ? null : headHint(viewportKey());
  setHtml(container, `
    <div class="dashboard app-page app-page--dashboard${wallMode ? ' dashboard--wall' : ''}" data-composition="dashboard">
      <h1 class="sr-only">${t('dashboard.title')}</h1>
      <div class="dashboard-shell" id="dashboard-shell">
        ${wallMode ? renderWallSurface(null, null, { loading: true }) : memo ? '' : renderDashboardSkeleton(user, { head })}
      </div>
    </div>
    ${wallMode ? '' : renderFab()}
  `);
  if (!wallMode && !memo && globalThis.window?.matchMedia?.('(min-width: 768px)').matches) {
    // Das Skelett-Raster packt wie das echte (applyRowFill): gleiche Spalten,
    // gleiche Spannen. Erst ab zwei Spalten - einspaltig gibt es nichts zu
    // fuellen, und das Lesen kostete am Telefon ein Layout der ganzen Shell
    // vor dem ersten Bild (gemessen rund 50 ms bei 4x CPU).
    const skeletonGrid = container.querySelector('#dashboard-shell > .dashboard__grid');
    if (skeletonGrid) applyRowFill(skeletonGrid);
  }
  // Das Plus des Speed-Dials steht im ERSTEN Bild, nicht erst mit den Daten
  // (DW-P2-5: eine violette Scheibe ohne Zeichen, solange das Skelett stand).
  createPendingIcons(container.querySelector('#fab-group'));

  // Der Zonen-Hinweis fuer Bestandshaushalte (#1607): ein Admin, dessen Browser
  // in einer anderen Zone steht, als der Haushalt ohne eigene Einstellung
  // rechnet, wird hier einmal gefragt. HIER und nicht nach den Daten: der Stand
  // dazu liegt seit dem Anmelden vor (router.js), die Zeile steht also schon
  // neben dem Skelett. Sie haengt neben `.dashboard-shell`, nicht darin - die
  // Shell wird mit den Daten neu gefuellt.
  mountZonePrompt(container.querySelector('.dashboard'), {
    user, t, api, wall: wallMode,
    before: container.querySelector('#dashboard-shell'),
    toast: (message, type) => window.yuvomi?.showToast(message, type),
    sentence: (error) => errorSentence(error, 'settings.preferenceSaveFailed'),
  });
  // ERSTE SCHRITTE (R23 D14): nach dem Rundgang drei Wege - Familie, Module,
  // Region - an derselben Stelle wie der Zonen-Hinweis, vom ersten Bild an
  // (utils/first-steps.js). Den Haken der Mitglieder setzt das Laden.
  const mountSteps = () => mountFirstSteps(container.querySelector('.dashboard'), {
    user, t, wall: wallMode,
    before: container.querySelector('#dashboard-shell'),
    navigate: (path) => window.yuvomi?.navigate(path),
  });
  let firstSteps = mountSteps();

  // Ein Neuaufbau AUS DER SEITE HERAUS laeuft nicht durch renderPage() im
  // Router, und damit an dessen FAB-Wechsel vorbei (#634): den alten Knopf aus
  // der Shell-Ebene raeumen, den neuen aus dem Container dorthin heben. Der
  // synchrone Teil von render() hat den Speed-Dial schon gelegt - oder, auf der
  // Wand, keinen. Ohne diesen Schritt stand beim Betreten der alte Knopf auf der
  // Wand und nach dem Verlassen der neue ohne Plus im Scrollport (#1588).
  const rerender = () => {
    const done = render(container, { user, signal: routeSignal });
    window.yuvomi?.replacePageFab?.();
    return done;
  };
  // Steht keine Wand mehr (Ausstieg, Einstellungen), gehoert der Marker nicht
  // mehr ihr - sonst kostete die naechste Zurueck-Geste einen Tipp ins Leere.
  if (!wallMode) releaseWallMarker();

  // DER TIMER HAENGT NICHT AN DEN DATEN (Review zu #844). Die Wandflaeche wird
  // erst verdrahtet, wenn das Dashboard geladen hat - der Timer aber ist von
  // diesen Daten unabhaengig, und ein Neuzeichnen bricht den vorigen Controller
  // sofort ab. Startete jemand einen Timer, waehrend die Anfrage haengt, waeren
  // Takt und `data-wall-timer` weg, bis die Antwort kommt: die Anzeige stuende
  // still, es laeutete nicht, und der Screensaver duerfte sich darueberlegen.
  //
  // Er wird deshalb verdrahtet, sobald die Flaeche im DOM steht. Der Aufruf
  // nach dem Laden bleibt und ersetzt diesen hier - `wireWallTimer` raeumt
  // seinen vorigen Takt selbst ab.
  if (wallMode) {
    wireWallTimer(container.querySelector('.wall'), rerender, signal, { announce: announceDashboard });
    // Der Ausstieg gehoert zur selben Sorte: er haengt an nichts, was geladen
    // wird. Einmal verdrahtet, ueber den Container - er ueberlebt das zweite
    // Rendern und braucht keinen zweiten Aufruf.
    wireWallExit(container, rerender, signal);
  }

  let data         = { upcomingEvents: [], urgentTasks: [], todayMeals: [], pinnedNotes: [], shoppingLists: [], birthdays: [], countdowns: [], users: [], budget: {}, rewards: {}, health: {}, housekeeping: {} };
  // Ein Stand von vorhin darf keine Kachel versprechen: erst nach dem Laden
  // wieder wahr (siehe die Notiz an `countdownAvailable`).
  setCountdownAvailability([]);
  setWeatherAvailability(null, null);
  let weather      = null;
  let weatherPrefs = null;
  let weatherAutoLocate = false;
  let widgetConfig = buildDefaultWidgetConfig();
  let savedWidgetConfig = buildDefaultWidgetConfig();
  // Das Kopfband „Heute auf einen Blick" ist kein Rasterkachel, folgt aber
  // derselben Anpassen-Grammatik wie die Widgets: ausblenden am Block, zurueck
  // ueber die Chip-Leiste, und es faehrt in denselben Speicher-, Abbruch- und
  // Ruecknahme-Zyklus mit (#740). Persoenlich wie `dashboard_widgets` (#585):
  // beide liegen im selben PUT, und ein haushaltweites Kopfband neben einer
  // persoenlichen Anordnung hiesse, dass ein Ausblenden je nach Element mal
  // mich und mal alle traefe.
  let glanceVisible = true;
  let savedGlanceVisible = true;
  // Folge ich der Vorgabe des Haushalts, habe ich nichts Eigenes gespeichert -
  // dann gibt es auch nichts zurueckzusetzen (#827).
  let followsDefault = true;
  // Telefonansicht (#2109): eigene Reihenfolge, null heisst "wie Desktop".
  // desktopWidgetConfig ist nur waehrend des Telefon-Anpassens gesetzt.
  let phoneWidgetConfig = null;
  let savedPhoneWidgetConfig = null;
  let desktopWidgetConfig = null;
  let followsPhoneDefault = true;
  const canPublish = user?.role === 'admin';
  // Die Wand fragt die Haushaltsfassung der Uebersicht ab (#1817,
  // `dashboardRequest`). JEDER Abruf dieser Seite geht hier durch - auch der
  // stille Refresh, sonst stuende nach einer Viertelstunde wieder die
  // persoenliche Fassung an der Wand. Die faelligen Erinnerungen ebenso
  // (`loadPendingReminders`): sie sind die zweite Antwort, die davon abhaengt,
  // wer fragt.
  const overviewRequest = (query) => dashboardRequest(query, { wall: wallMode });
  let isCustomizing = false;
  let screensaverEnabled = false;
  let currency     = 'EUR';
  let visibleMealTypes = MEAL_ORDER;
  let loadFailed   = false;
  let loadErrorStatus = null;
  // Zeitpunkt des letzten geglueckten Datenstands - der Anker im Masthead (A8).
  // Bleibt `null`, solange nichts geladen wurde: eine Uhrzeit ohne Daten
  // dahinter waere die falscheste aller Angaben.
  let lastLoadedAt = null;
  // Zeit und Haushaltstag des letzten VOLLEN Stands - die Rueckkehr in den
  // Tab vergleicht sie. Gemerkt wird der Tag VOR der Anfrage: der Server legt
  // ihn beim Eingang fest, und eine Antwort, die erst nach Mitternacht
  // ankommt, zeigt noch den alten Tag. Ein Teilstand (`partial`, der
  // Filterwechsel) reicht Erinnerungen und Dienstplan vom alten Stand weiter
  // und zaehlt deshalb nicht als frisch.
  let freshAt = null;
  let freshDay = null;
  const markLoaded = (day, { partial = false } = {}) => { lastLoadedAt = new Date(); if (!partial) { freshAt = lastLoadedAt; freshDay = day; } };
  try {
    const requestDay = householdToday();
    // Aus dem gemerkten Stand dieselben vier Antworten - samt der Slices, die
    // er schon traegt (die ensure*-Aufrufe unten fragen dann nichts; die
    // stille Nachfrage danach holt sie neu, siehe refreshDashboardData).
    const [dashRes, weatherRes, prefsRes, remindersRes] = memo
      ? [memo.data, memo.weatherRes, { data: memo.prefs }, memo.data.pendingReminders]
      : await Promise.all([
        api.get(overviewRequest(layoutHintQuery('/dashboard'))),
        api.get(`/weather?lang=${encodeURIComponent(getLocale())}`).catch(() => ({ data: null })),
        // Beim Start hat der Router dieselbe Antwort schon unterwegs und reicht
        // sie herein (utils/start-handoff.js) - sonst zwei `/preferences` je
        // Kaltstart. Danach gibt es nichts mehr abzuholen, und die Seite fragt selbst.
        (window.yuvomi?.takeStartPreferences?.() ?? api.get('/preferences')).catch(() => ({ data: {} })),
        loadPendingReminders(overviewRequest),
      ]);
    // Ueberholt oder verlassen, waehrend die Antworten unterwegs waren (#977):
    // dieser Aufbau gehoert niemandem mehr und faesst die Flaeche nicht an.
    if (signal.aborted) return;
    primeMealTypeNames(prefsRes?.data);
    data         = dashRes;
    firstSteps.update(Array.isArray(data?.users) ? data.users.length : null);
    /* Die Zahlen an den Nav-Zielen und Modulkacheln kommen aus derselben
     * Antwort (#868). Sie hier hereinzureichen spart die zweite Aggregation,
     * die der Shell-Aufbau sonst beim Anmelden anstiess - `layoutHintQuery`
     * schraenkt sie allerdings ein, und eine eingeschraenkte Zahl ist eine
     * andere Zahl, also nimmt der Speicher sie nur ungefiltert an. Die Stufe
     * der Kalender-Kachel (`events_limit`, #1680) ist kein Filter: sie aendert
     * keine Zahl, und mit ihr als „gefiltert" holte der Router die Antwort bei
     * jedem Kaltstart ein zweites Mal (`dashboardQueryFiltersCounts`). */
    if (!memo) window.yuvomi?.primeModuleCountsFrom?.(dashRes, {
      filtered: dashboardQueryFiltersCounts(overviewRequest(layoutHintQuery('/dashboard'))),
    });
    // Geburtstags-Termine tragen serverseitig einen sprachneutralen Titel
    // („Birthday: <Name>"); anhand von birthday_name in die aktive Sprache
    // übersetzen (Issue #524). Ein gemerkter Stand ist schon uebersetzt.
    if (!memo) localizeEventLists(data);
    setCountdownAvailability(data?.countdowns);
    weather      = weatherRes.data ?? null;
    weatherPrefs = prefsRes.data ?? null;
    setWeatherAvailability(weatherRes, weatherPrefs);
    weatherAutoLocate = Boolean(prefsRes.data?.weather_user?.auto_locate ?? prefsRes.data?.weather_auto_locate);
    widgetConfig = childDefaultFor(
      normalizeDashboardConfigWithExtensions(prefsRes.data?.dashboard_widgets ?? buildDefaultWidgetConfig()),
      user,
      prefsRes.data?.dashboard_follows_default !== false,
    );
    savedWidgetConfig = widgetConfig.map((w) => ({ ...w }));
    /* WIDGET-OPTIONEN KOMMEN EINEN SCHRITT ZU SPAET (#814): die Uebersicht und
     * die Praeferenzen laufen absichtlich parallel los, aber welche Filter
     * gelten, steht erst in der Antwort der zweiten. Die erste Abfrage nimmt
     * deshalb den Pfad, den dieses Geraet zuletzt gebraucht hat
     * (`layoutHintQuery`, dieselbe Vorhersage wie beim Skelett) - im
     * Regelfall stimmt er, und es bleibt bei einer Abfrage.
     *
     * Stimmt er nicht, wird nachgeholt, und zwar VOR dem ersten Zeichnen: sonst
     * saehe man kurz Termine, die man ausgeblendet hat. Die Alternative - erst
     * Praeferenzen, dann Uebersicht - kostete JEDEN Aufruf eine Rundreise, auch
     * die ohne Optionen. */
    if (!memo && dashboardQuery(widgetConfig) !== layoutHintQuery('/dashboard')) {
      try {
        const filtered = await api.get(overviewRequest(dashboardQuery(widgetConfig)));
        if (signal.aborted) return;
        localizeEventLists(filtered);
        data = filtered;
        setCountdownAvailability(data?.countdowns);
      } catch { /* die ungefilterte Antwort steht bereits - lieber mehr als nichts */ }
    }
    data.pendingReminders = remindersRes;
    glanceVisible = prefsRes.data?.dashboard_today_glance !== false;
    savedGlanceVisible = glanceVisible;
    followsDefault = prefsRes.data?.dashboard_follows_default !== false;
    // Telefonansicht (#2109): eigene Anordnung laden, null bleibt null ("folgt Desktop").
    const ownPhoneWidgets = prefsRes.data?.dashboard_widgets_phone;
    if (Array.isArray(ownPhoneWidgets)) {
      phoneWidgetConfig = normalizeDashboardConfigWithExtensions(ownPhoneWidgets);
      savedPhoneWidgetConfig = phoneWidgetConfig.map((w) => ({ ...w }));
      followsPhoneDefault = false;
    }
    // Das Skelett des NAECHSTEN Aufrufs lernt hier seine Kachelform.
    // Auf dem Telefon mit eigener Anordnung die Telefon-Kacheln merken (#2109),
    // damit das Skelett den Phone-Aufriss voraussagt statt den Desktop-Aufriss.
    if (phoneWidgetConfig !== null && onPhoneStage()) {
      rememberLayoutHint(
        mergePhoneDisplayCfg(widgetConfig, phoneWidgetConfig),
        dashboardQuery(widgetConfig),
        drawnSpanOf,
      );
    } else {
      rememberLayoutHint(widgetConfig, dashboardQuery(widgetConfig), drawnSpanOf);
    }
    screensaverEnabled = Boolean(prefsRes.data?.screensaver_enabled);
    currency     = prefsRes.data?.currency ?? 'EUR';
    visibleMealTypes = normalizeVisibleMealTypes(prefsRes.data?.visible_meal_types);
    // Ein gemerkter Stand behaelt seine Zeit: er ist nicht frischer, weil er
    // noch einmal gezeichnet wird.
    if (memo) {
      lastLoadedAt = memo.lastLoadedAt;
      freshAt = memo.at;
      freshDay = memo.day;
    } else {
      markLoaded(requestDay);
    }
  } catch (err) {
    console.error('[Dashboard] Ladefehler:', err, 'Status:', err.status ?? 'network');
    loadFailed = true;
    loadErrorStatus = Number.isFinite(err?.status) ? err.status : null;
  }

  // Zyklus-Slice strikt owner-only nachladen: Zyklusdaten sind privat und dürfen
  // nicht in den familienweiten /dashboard-Payload. Einmal je Stand (data.cycle
  // bleibt sonst undefined = „noch nie geladen"; der stille Refresh setzt ihn
  // zurueck und holt neu). Ein Fehler lässt die Kachel auf ihren
  // Onboarding-Empty fallen, statt das Dashboard zu kippen.
  async function ensureCycleSlice() {
    if (data.cycle !== undefined) return;
    if (window.yuvomi?.isModuleDisabled('health')) return;
    try {
      const [periodsRes, settingsRes] = await Promise.all([
        api.get('/health/cycle/periods'),
        api.get('/health/cycle/settings').catch(() => ({ data: {} })),
      ]);
      data.cycle = { periods: periodsRes.data || [], settings: settingsRes.data || {} };
    } catch (err) {
      console.error('[Dashboard] Zyklus-Slice Ladefehler:', err);
      data.cycle = null;
    }
  }

  // Eigener Slice wie Zyklus, aber aus einem anderen Grund: nicht Privatsphaere,
  // sondern weil /dashboard das Modul schlicht nicht mitfuehrt. `/schedule/entries`
  // ohne user_id liefert schon den ganzen Haushalt (dieselbe Abfrage, die die
  // Schedule-Seite fuer ihre eigene „Heute"-Karte nutzt); die Typenliste daneben
  // unterscheidet „niemand hat heute Dienst" von „das Modul ist noch leer".
  async function ensureScheduleSlice() {
    if (data.schedule !== undefined) return;
    if (window.yuvomi?.isModuleDisabled('schedule')) return;
    try {
      data.schedule = await loadScheduleSlice(householdToday());
    } catch (err) {
      console.error('[Dashboard] Schedule-Slice Ladefehler:', err);
      data.schedule = null;
    }
  }

  // Eigener Slice aus demselben Grund wie Schedule: /dashboard fuehrt Waste
  // nicht mit. Zwei parallele Aufrufe wie beim Schedule-Slice (Entries + Typen) -
  // hier "naechste Abholung je Typ" UND die Quellen-Liste, weil "braucht
  // Auffrischung" (invariant #6) ein Source-Feld ist, kein Feld der Occurrence
  // selbst (siehe Kommentar an renderWasteWidget).
  async function ensureWasteSlice() {
    if (data.waste !== undefined) return;
    if (window.yuvomi?.isModuleDisabled('waste')) return;
    try {
      const [nextRes, sourcesRes] = await Promise.all([
        api.get('/waste/occurrences/next'),
        api.get('/waste/sources'),
      ]);
      // Per-type widget option (#1063 Phase 10), same shape as tasks' own
      // category filter: no selection (or every type selected) means "all" -
      // an empty picked list would otherwise be an empty widget for anyone
      // who only ever opened the options dialog.
      const selectedTypes = widgetConfig.find((w) => w.id === 'waste')?.options?.types;
      const items = nextRes.data ?? [];
      data.waste = {
        items: (selectedTypes?.length ? items.filter((i) => selectedTypes.includes(i.type.id)) : items),
        needsRefresh: (sourcesRes.data ?? []).some((s) => s.needs_refresh),
      };
    } catch (err) {
      console.error('[Dashboard] Waste-Slice Ladefehler:', err);
      data.waste = null;
    }
  }

  // Nur wenn die opt-in-Kachel sichtbar ist — die Mehrheit ohne aktivierte Kachel
  // löst keinen Request aus. Auf dem Telefon zählt die eigene Anordnung (#2109).
  const phoneVisibleIds = new Set((phoneWidgetConfig ?? []).filter((w) => w.visible).map((w) => w.id));
  if (!loadFailed && (widgetConfig.some((w) => w.id === 'cycle' && w.visible) || phoneVisibleIds.has('cycle'))) {
    await ensureCycleSlice();
  }
  if (!loadFailed && (widgetConfig.some((w) => w.id === 'schedule' && w.visible) || phoneVisibleIds.has('schedule'))) {
    await ensureScheduleSlice();
  }
  if (!loadFailed && (widgetConfig.some((w) => w.id === 'waste' && w.visible) || phoneVisibleIds.has('waste'))) {
    await ensureWasteSlice();
  }
  // Auch die Nachlade-Runden koennen von einem Verlassen oder Neuaufbau
  // ueberholt worden sein (#977).
  if (signal.aborted) return;

  // Den vollen Stand fuer den Rueckweg merken (`_overviewMemo`, oben): mit den
  // Slices, damit ein Aufbau daraus nichts mehr fragen muss.
  const rememberOverview = () => {
    if (wallMode || loadFailed || !freshAt) return;
    overviewState.overviewMemo = {
      key: overviewMemoKey(user),
      at: freshAt,
      day: freshDay,
      lastLoadedAt,
      data,
      weatherRes: { data: weather },
      prefs: weatherPrefs,
    };
  };
  rememberOverview();


  // Einziger Persist-Pfad für Inline- UND Modal-Speichern. Legt vor dem Schreiben
  // einen Schnappschuss an und bietet — wenn sich etwas geändert hat — im Toast ein
  // „Rückgängig" an, das den vorherigen Stand wiederherstellt (inkl. Server).
  /** Die Uebersicht neu holen, wenn sich die Filter geaendert haben (#814). */
  async function reloadIfQueryChanged(previousQuery) {
    if (dashboardQuery(widgetConfig) === previousQuery) return;
    try {
      const requestDay = householdToday();
      const fresh = await api.get(overviewRequest(dashboardQuery(widgetConfig)));
      localizeEventLists(fresh);
      fresh.cycle = data.cycle;
      fresh.schedule = data.schedule;
      fresh.waste = data.waste;
      fresh.pendingReminders = data.pendingReminders;
      data = fresh;
      setCountdownAvailability(data?.countdowns);
      markLoaded(requestDay, { partial: true });
    } catch { /* der alte Stand bleibt stehen, statt die Seite zu leeren */ }
  }

  async function persistWidgetConfig(nextConfig) {
    const previousConfig = savedWidgetConfig.map((w) => ({ ...w }));
    const previousQuery = dashboardQuery(savedWidgetConfig);
    widgetConfig = nextConfig.map((w) => ({ ...w }));
    const previousGlance = savedGlanceVisible;

    // Telefon-Anpassen-Modus (#2109): phone arrangement speichern und Desktop-
    // Config wiederherstellen. Kein layoutHint (Query haengt vom Desktop ab).
    // Kacheln, die nur auf dem Telefon sichtbar sind, benoetigen ihren Slice.
    if (desktopWidgetConfig !== null) {
      const phoneSlim = widgetConfig.map(({ id, visible, order }) => ({ id, visible, order }));
      await api.put('/preferences', { dashboard_widgets_phone: phoneSlim, dashboard_today_glance: glanceVisible });
      phoneWidgetConfig = normalizeDashboardConfigWithExtensions(phoneSlim);
      savedPhoneWidgetConfig = phoneWidgetConfig.map((w) => ({ ...w }));
      followsPhoneDefault = false;
      widgetConfig = desktopWidgetConfig.map((w) => ({ ...w }));
      savedWidgetConfig = widgetConfig.map((w) => ({ ...w }));
      desktopWidgetConfig = null;
      isCustomizing = false;
      // Slices fuer Kacheln nachladen, die auf dem Telefon sichtbar sind, aber
      // auf dem Desktop nicht - sonst zeigen sie dauerhaft den Leer-Zustand.
      const phoneSaved = new Set(phoneWidgetConfig.filter((w) => w.visible).map((w) => w.id));
      const desktopVisible = new Set(widgetConfig.filter((w) => w.visible).map((w) => w.id));
      if (phoneSaved.has('cycle') && !desktopVisible.has('cycle')) await ensureCycleSlice();
      if (phoneSaved.has('schedule') && !desktopVisible.has('schedule')) await ensureScheduleSlice();
      if (phoneSaved.has('waste') && !desktopVisible.has('waste')) await ensureWasteSlice();
      // Skelett-Vorhersage fuer den naechsten Kaltstart (#2109).
      if (onPhoneStage()) {
        rememberLayoutHint(
          mergePhoneDisplayCfg(widgetConfig, phoneWidgetConfig),
          dashboardQuery(widgetConfig),
          drawnSpanOf,
        );
      }
      rebuildDashboard(widgetConfig);
      window.yuvomi?.showToast(t('dashboard.customizeSaved'), 'success', 1500, null);
      return;
    }

    await api.put('/preferences', { dashboard_widgets: widgetConfig, dashboard_today_glance: glanceVisible });
    savedWidgetConfig = widgetConfig.map((w) => ({ ...w }));
    savedGlanceVisible = glanceVisible;
    // Ab jetzt liegt ein eigener Stand vor - die Vorgabe des Haushalts erreicht
    // mich erst wieder, wenn ich ihn loesche.
    followsDefault = false;
    rememberLayoutHint(widgetConfig, dashboardQuery(widgetConfig), drawnSpanOf);
    isCustomizing = false;
    // Wird die Zyklus-Kachel gerade erst eingeblendet, ihren owner-only Slice
    // nachladen — sonst zeigte sie fälschlich den Empty-State bis zum Reload.
    if (widgetConfig.some((w) => w.id === 'cycle' && w.visible)) await ensureCycleSlice();
    if (widgetConfig.some((w) => w.id === 'schedule' && w.visible)) await ensureScheduleSlice();
    // Waste's Typ-Option (#1063 Phase 10) reist nicht in dashboardQuery() mit
    // (der Slice ist ein eigenstaendiger Client-Fetch, siehe ensureWasteSlice) -
    // reloadIfQueryChanged() wuerde den alten, ungefilterten Stand also
    // stillschweigend behalten. Ein geaenderter Typ-Filter verwirft ihn
    // deshalb hier gezielt, statt bis zum naechsten vollen Seitenaufbau zu
    // warten (dieselbe Sofort-Zusage wie bei Kalender/Aufgaben-Optionen).
    const wasteOptionsChanged = JSON.stringify(previousConfig.find((w) => w.id === 'waste')?.options ?? null)
      !== JSON.stringify(widgetConfig.find((w) => w.id === 'waste')?.options ?? null);
    if (wasteOptionsChanged) data.waste = undefined;
    if (widgetConfig.some((w) => w.id === 'waste' && w.visible)) await ensureWasteSlice();
    await reloadIfQueryChanged(previousQuery);
    rebuildDashboard(widgetConfig);

    const changed = !sameWidgetConfig(previousConfig, widgetConfig) || previousGlance !== glanceVisible;
    const onUndo = changed
      ? async () => {
          const queryBeforeUndo = dashboardQuery(widgetConfig);
          const wasteOptionsBeforeUndo = JSON.stringify(widgetConfig.find((w) => w.id === 'waste')?.options ?? null);
          try {
            widgetConfig = previousConfig.map((w) => ({ ...w }));
            glanceVisible = previousGlance;
            await api.put('/preferences', { dashboard_widgets: widgetConfig, dashboard_today_glance: glanceVisible });
            savedWidgetConfig = widgetConfig.map((w) => ({ ...w }));
            savedGlanceVisible = glanceVisible;
            rememberLayoutHint(widgetConfig, dashboardQuery(widgetConfig), drawnSpanOf);
            if (wasteOptionsBeforeUndo !== JSON.stringify(widgetConfig.find((w) => w.id === 'waste')?.options ?? null)) data.waste = undefined;
            if (widgetConfig.some((w) => w.id === 'waste' && w.visible)) await ensureWasteSlice();
            await reloadAfterSave(() => reloadIfQueryChanged(queryBeforeUndo));
          } catch {
            window.yuvomi?.showToast(t('common.errorGeneric'), 'danger');
          }
          isCustomizing = false;
          rebuildDashboard(widgetConfig);
        }
      : null;
    window.yuvomi?.showToast(t('dashboard.customizeSaved'), 'success', onUndo ? 6000 : 1500, onUndo);
  }

  async function saveDashboardConfig() {
    try {
      await persistWidgetConfig(widgetConfig);
    } catch {
      window.yuvomi?.showToast(t('common.errorGeneric'), 'danger');
    }
  }

  function cancelDashboardConfig() {
    glanceVisible = savedGlanceVisible;
    if (desktopWidgetConfig !== null) {
      // Telefon-Anpassen-Modus: Desktop-Config wiederherstellen.
      widgetConfig = desktopWidgetConfig.map((w) => ({ ...w }));
      savedWidgetConfig = widgetConfig.map((w) => ({ ...w }));
      desktopWidgetConfig = null;
    } else {
      widgetConfig = savedWidgetConfig.map((w) => ({ ...w }));
    }
    isCustomizing = false;
    rebuildDashboard(widgetConfig);
  }

  // Telefon-Arrangement zuruecksetzen auf "wie Desktop" (#2109).
  async function resetPhoneConfig() {
    const confirmed = await confirmModal(t('dashboard.customizePhoneResetConfirm'), {
      confirmLabel: t('dashboard.customizePhoneReset'),
    });
    if (!confirmed) return;
    try {
      await api.put('/preferences', { dashboard_widgets_phone: null, dashboard_today_glance: glanceVisible });
    } catch {
      window.yuvomi?.showToast(t('common.errorGeneric'), 'danger');
      return;
    }
    phoneWidgetConfig = null;
    savedPhoneWidgetConfig = null;
    followsPhoneDefault = true;
    if (desktopWidgetConfig !== null) {
      widgetConfig = desktopWidgetConfig.map((w) => ({ ...w }));
      savedWidgetConfig = widgetConfig.map((w) => ({ ...w }));
      desktopWidgetConfig = null;
    }
    // Skelett-Vorhersage zurueck auf Desktop (#2109).
    if (onPhoneStage()) rememberLayoutHint(widgetConfig, dashboardQuery(widgetConfig), drawnSpanOf);
    isCustomizing = false;
    focusAfterRebuild = ['#dashboard-customize-btn'];
    rebuildDashboard(widgetConfig);
    window.yuvomi?.showToast(t('dashboard.customizePhoneResetDone'), 'success', 1500, null);
  }

  /* ABBRECHEN FRAGT, SOBALD ES ETWAS ZU VERLIEREN GIBT (Re-Critique
   * 2026-09-27, A7 P2-5). Ein Fehlgriff neben „Speichern" warf die ganze
   * Anordnung wortlos weg. Ohne Aenderung bleibt der Ausgang ein Tipp - eine
   * Rueckfrage ohne Folge waere nur Reibung. Nach dem Verwerfen steht der Fokus
   * wieder auf „Anpassen", wie nach jedem Moduswechsel. */
  // Die eine Rueckfrage fuer Abbrechen UND Verlassen.
  const confirmDiscardCustomize = () => confirmModal(t('modal.unsavedChanges'), {
    danger: true,
    confirmLabel: t('modal.discardChanges'),
    detail: t('dashboard.customizeDiscardDetail'),
  });

  async function requestCancelDashboardConfig() {
    if (customizeHasChanges({ widgetConfig, savedWidgetConfig, glanceVisible, savedGlanceVisible })) {
      const confirmed = await confirmDiscardCustomize();
      if (!confirmed || !isCustomizing) return;
    }
    focusAfterRebuild = ['#dashboard-customize-btn'];
    cancelDashboardConfig();
  }

  // Verlassen-Schutz, solange angepasst wird (siehe customizeLeaveAllowed).
  // Beim Verlassen wird nicht neu gezeichnet - die Seite geht ohnehin; nur der
  // Modus endet, damit ein spaeter Neuaufbau nicht im Anpassen landet.
  let releaseLeaveGuard = null;
  const syncLeaveGuard = () => {
    if (isCustomizing && !releaseLeaveGuard) {
      releaseLeaveGuard = setLeaveGuard(() => customizeLeaveAllowed({
        customizing: () => isCustomizing,
        changed: () => customizeHasChanges({ widgetConfig, savedWidgetConfig, glanceVisible, savedGlanceVisible }),
        askDiscard: confirmDiscardCustomize,
        discard: () => {
          widgetConfig = savedWidgetConfig.map((w) => ({ ...w }));
          glanceVisible = savedGlanceVisible;
          isCustomizing = false;
          syncLeaveGuard();
        },
      }));
    } else if (!isCustomizing && releaseLeaveGuard) {
      releaseLeaveGuard();
      releaseLeaveGuard = null;
    }
  };
  signal.addEventListener('abort', () => { releaseLeaveGuard?.(); releaseLeaveGuard = null; }, { once: true });

  /* „ZURÜCKSETZEN" HATTE SEIT #585 ZWEI PLAUSIBLE BEDEUTUNGEN und lieferte eine
   * dritte (Critique 2026-08-16). Solange die Anordnung dem Haushalt gehörte,
   * war „auf Standard" eindeutig. Seit sie der Person gehört, kann der Satz auch
   * „zurück zu dem, was die Familie hatte" oder „zurück zu meinem letzten Stand"
   * heißen - und keine der beiden trifft zu.
   *
   * SEIT #827 IST ES DER RÜCKWEG ZUR VORGABE, und zwar durch LÖSCHEN des
   * eigenen Standes, nicht durch Hineinladen der Vorgabe in den Editor. Der
   * Unterschied zeigt sich erst später: ein hineingeladenes und gespeichertes
   * Layout friert die heutige Vorgabe auf dem Konto ein, und die nächste
   * Änderung des Admins erreicht mich nie wieder. Deshalb schreibt diese
   * Funktion `null` und wartet nicht auf „Speichern" - sie IST das Speichern. */
  async function resetDashboardConfig() {
    const confirmed = await confirmModal(t('dashboard.customizeResetConfirm'), {
      confirmLabel: t('dashboard.customizeReset'),
      detail: t('dashboard.customizeResetDetail'),
    });
    if (!confirmed) return;
    const previousConfig = savedWidgetConfig.map((w) => ({ ...w }));
    const previousGlance = savedGlanceVisible;
    const previousQuery = dashboardQuery(savedWidgetConfig);
    try {
      const res = await api.put('/preferences', { dashboard_widgets: null, dashboard_today_glance: null });
      widgetConfig = childDefaultFor(
        normalizeDashboardConfigWithExtensions(res.data?.dashboard_widgets ?? buildDefaultWidgetConfig()),
        user,
        true,
      );
      glanceVisible = res.data?.dashboard_today_glance !== false;
    } catch {
      window.yuvomi?.showToast(t('common.errorGeneric'), 'danger');
      return;
    }
    savedWidgetConfig = widgetConfig.map((w) => ({ ...w }));
    savedGlanceVisible = glanceVisible;
    followsDefault = true;
    rememberLayoutHint(widgetConfig, dashboardQuery(widgetConfig), drawnSpanOf);
    isCustomizing = false;
    if (widgetConfig.some((w) => w.id === 'cycle' && w.visible)) await ensureCycleSlice();
    if (widgetConfig.some((w) => w.id === 'schedule' && w.visible)) await ensureScheduleSlice();
    // Siehe die Notiz an derselben Zeile in persistWidgetConfig() - der Reset
    // kann eine eigene Typ-Auswahl verwerfen, und dashboardQuery() traegt sie
    // nicht mit.
    const wasteOptionsChanged = JSON.stringify(previousConfig.find((w) => w.id === 'waste')?.options ?? null)
      !== JSON.stringify(widgetConfig.find((w) => w.id === 'waste')?.options ?? null);
    if (wasteOptionsChanged) data.waste = undefined;
    if (widgetConfig.some((w) => w.id === 'waste' && w.visible)) await ensureWasteSlice();
    // Die Vorgabe kann andere Filter tragen als mein geloeschter Stand (#814).
    await reloadIfQueryChanged(previousQuery);
    rebuildDashboard(widgetConfig);
    // Ein Zurücksetzen ist so umkehrbar wie jedes andere Speichern (#821):
    // der vorherige eigene Stand wird zurückgeschrieben, nicht nachgebaut.
    window.yuvomi?.showToast(t('dashboard.customizeResetDone'), 'success', 6000, async () => {
      // Der Stand, fuer den die aktuell angezeigten Daten geholt wurden.
      const queryBeforeUndo = dashboardQuery(widgetConfig);
      const wasteOptionsBeforeUndo = JSON.stringify(widgetConfig.find((w) => w.id === 'waste')?.options ?? null);
      try {
        widgetConfig = previousConfig.map((w) => ({ ...w }));
        glanceVisible = previousGlance;
        await api.put('/preferences', { dashboard_widgets: widgetConfig, dashboard_today_glance: glanceVisible });
        savedWidgetConfig = widgetConfig.map((w) => ({ ...w }));
        savedGlanceVisible = glanceVisible;
        followsDefault = false;
        rememberLayoutHint(widgetConfig, dashboardQuery(widgetConfig), drawnSpanOf);
        if (wasteOptionsBeforeUndo !== JSON.stringify(widgetConfig.find((w) => w.id === 'waste')?.options ?? null)) data.waste = undefined;
        if (widgetConfig.some((w) => w.id === 'waste' && w.visible)) await ensureWasteSlice();
        await reloadAfterSave(() => reloadIfQueryChanged(queryBeforeUndo));
      } catch {
        window.yuvomi?.showToast(t('common.errorGeneric'), 'danger');
      }
      isCustomizing = false;
      rebuildDashboard(widgetConfig);
    });
  }

  /* DIE VORGABE DES HAUSHALTS (#827) entsteht dort, wo man eine Übersicht
   * ohnehin einrichtet - im Anpassen-Modus. Ein zweites Arrangier-Werkzeug in
   * den Einstellungen wäre eine zweite Fassung derselben Oberfläche, und die
   * beiden liefen auseinander.
   *
   * WER DER VORGABE FOLGT, HÄNGT SICH MIT DEM VERÖFFENTLICHEN NICHT AB: für ihn
   * wird nichts Persönliches geschrieben. Ein Admin, der die Vorgabe setzt und
   * damit stillschweigend einen eigenen Stand bekäme, verlöre jede spätere
   * Änderung eines zweiten Admins - und würde es nicht merken. */
  async function publishHouseholdDefault() {
    const confirmed = await confirmModal(t('dashboard.customizeSetDefaultConfirm'), {
      confirmLabel: t('dashboard.customizeSetDefault'),
      detail: t('dashboard.customizeSetDefaultDetail'),
    });
    if (!confirmed) return;
    const previousQuery = dashboardQuery(savedWidgetConfig);
    const payload = {
      dashboard_widgets_default: widgetConfig,
      dashboard_today_glance_default: glanceVisible,
    };
    if (!followsDefault) {
      payload.dashboard_widgets = widgetConfig;
      payload.dashboard_today_glance = glanceVisible;
    }
    try {
      await api.put('/preferences', payload);
    } catch {
      window.yuvomi?.showToast(t('common.errorGeneric'), 'danger');
      return;
    }
    savedWidgetConfig = widgetConfig.map((w) => ({ ...w }));
    savedGlanceVisible = glanceVisible;
    rememberLayoutHint(widgetConfig, dashboardQuery(widgetConfig), drawnSpanOf);
    isCustomizing = false;
    // Wie beim Speichern: haben sich mit den Optionen die Parameter der Abfrage
    // geaendert, steht noch die alte Antwort da. Ohne den Abruf zeigte die
    // Kachel nach „Als Vorgabe fuer alle" weiter fuenf Termine, obwohl gerade
    // zwoelf veroeffentlicht wurden (#1680) - und „nur meine" weiter alle.
    await reloadIfQueryChanged(previousQuery);
    rebuildDashboard(widgetConfig);
    window.yuvomi?.showToast(t('dashboard.customizeSetDefaultDone'), 'success');
  }

  // Beobachtet im Bearbeiten-Modus die Spaltenzahl des Rasters: ein Loch, das
  // bei drei Spalten bleibt, gibt es bei zwei vielleicht nicht - und umgekehrt.
  let gridHintObserver = null;
  signal.addEventListener('abort', () => gridHintObserver?.disconnect(), { once: true });
  // Und im Normalmodus dieselbe Beobachtung fuer das Wachstum in den
  // Zeilenrest: Spaltenzahl und Kachelzahl (Erweiterungs-Widgets haengen sich
  // spaeter ein) entscheiden, wer waechst. Die Hoehe allein nicht - sonst
  // loeste das eigene Wachstum die naechste Runde aus.
  let rowFillObserver = null;
  signal.addEventListener('abort', () => rowFillObserver?.disconnect(), { once: true });

  let tileSizeObserver = null;
  let headSizeObserver = null;
  signal.addEventListener('abort', () => { tileSizeObserver?.disconnect(); headSizeObserver?.disconnect(); }, { once: true });

  function wireRowFill() {
    rowFillObserver?.disconnect();
    rowFillObserver = null;
    tileSizeObserver?.disconnect();
    tileSizeObserver = null;
    headSizeObserver?.disconnect();
    headSizeObserver = null;
    const grid = container.querySelector('#dashboard-widget-grid');
    if (!grid) return;
    if (!isCustomizing) {
      rememberGridHint(drawnTiles, widgetConfig);
      tileSizeObserver = watchTileSizes(grid);
      headSizeObserver = watchHeadSize(container.querySelector('#dashboard-shell'));
    }
    applyRowFill(grid, { editing: isCustomizing });
    // Nach der Packung stehen die Breiten fest: eine Kennzahlkachel, deren Wert
    // auch auf der Stufe ihrer Reihe nicht passt, tritt eine Stufe zurueck
    // (DW-P2-7). Der ResizeObserver darin misst bei jeder Breitenaenderung neu.
    fitMetricLeads(grid);
    if (typeof ResizeObserver !== 'function') return;
    let shape = `${gridColumnCount(grid)}:${grid.childElementCount}`;
    rowFillObserver = new ResizeObserver(() => {
      const next = `${gridColumnCount(grid)}:${grid.childElementCount}`;
      if (next === shape) return;
      shape = next;
      applyRowFill(grid, { editing: isCustomizing });
    });
    rowFillObserver.observe(grid);
  }

  /* DER LUECKENHINWEIS IN ZWEI SCHRITTEN (DW-P2-1): erst lesen, ob sich der
   * Vorschlag aendert (planGridHint - liest nur, was das Gleiten ohnehin
   * auslegen liess), dann schreiben (applyGridHint). Eine Geste schreibt ihn
   * erst nach dem naechsten Bild: ein neuer oder anderer Hinweis veraendert
   * die Hoehe ueber dem Raster, und im selben Task kostete das eine zweite
   * Auslegung der ganzen Flaeche (gemessen 4x CPU ~20 ms je Geste). Das
   * Raster gleitet dann an seine neue Oberkante (playGridShift). */
  function planGridHint(grid) {
    const suggestion = gridHoleSuggestion(grid);
    const apply = container.querySelector('.dashboard-grid-hint [data-grid-hint-apply]');
    if (!suggestion) return apply ? { suggestion: null } : null;
    if (apply?.dataset.widgetId === suggestion.id && apply.dataset.size === suggestion.size) return null;
    return { suggestion };
  }

  function applyGridHint(grid, plan) {
    if (!plan) return;
    const { suggestion } = plan;
    const shown = container.querySelector('.dashboard-grid-hint');
    if (!suggestion) {
      shown?.remove();
      return;
    }
    const apply = shown?.querySelector('[data-grid-hint-apply]');
    if (apply) {
      // Ein anderer Vorschlag wechselt nur seine Worte im selben Knoten.
      const [next] = elementsFromHtml(renderGridHint(suggestion));
      const text = shown.querySelector('.dashboard-grid-hint__text');
      if (text) text.textContent = next.querySelector('.dashboard-grid-hint__text')?.textContent ?? '';
      apply.dataset.widgetId = suggestion.id;
      apply.dataset.size = suggestion.size;
      return;
    }
    // VOR dem Raster, nicht dahinter: das Loch steht oft oben, und ein Hinweis
    // unter zwanzig Kacheln waere einer, den man erst nach dem Scrollen findet.
    grid.insertAdjacentHTML('beforebegin', renderGridHint(suggestion));
    container.querySelector('.dashboard-grid-hint [data-grid-hint-apply]')?.addEventListener('click', (event) => {
      // Der Vorschlag steht am Knopf: er wechselt mit den Gesten (oben).
      const { widgetId: id, size } = event.currentTarget.dataset;
      widgetConfig = updateWidgetConfig(widgetConfig, id, { size });
      patchCustomize();
      // Der Hinweis geht nach dem naechsten Bild; der Fokus geht schon jetzt
      // zur Groesse, die er gesetzt hat.
      const tile = `.widget-wrapper[data-widget-id="${CSS.escape(id)}"]`;
      restoreFocusAfterRebuild(container, [`${tile} [data-widget-size-preset="${CSS.escape(size)}"]`, `${tile} [data-widget-hide]`]);
    });
  }

  function syncGridHint(grid) {
    applyGridHint(grid, planGridHint(grid));
  }

  // Der juengste nachgereichte Hinweis gewinnt - eine schnelle zweite Geste
  // ueberholt den der ersten.
  let pendingHint = 0;
  function applyGridHintAfterPaint(grid, plan) {
    const token = ++pendingHint;
    if (!plan) return;
    requestAnimationFrame(() => setTimeout(() => {
      if (token !== pendingHint || signal.aborted || !isCustomizing || !grid.isConnected) return;
      const shell = container.querySelector('#dashboard-shell');
      const top = grid.getBoundingClientRect().top;
      // Der Vorschlag kann inzwischen ein anderer sein (Spalten, Fenster).
      applyGridHint(grid, planGridHint(grid));
      if (shell) playGridShift(shell, top);
    }, 0));
  }

  /* DIE GESTE AENDERT, WAS SIE AENDERT (DW-P2-1).
   *
   * Bis hierher baute jede Anpassen-Geste die ganze Uebersicht neu: Kopf,
   * Heute-Blatt, zweiundzwanzig Kacheln, alle Zeichen, alle Messungen - fuer
   * EINE geaenderte Kachel. Gemessen bei 4x CPU 120-240 ms je Tipp, davon bis
   * 170 ms erzwungenes Layout. Jetzt folgt die Flaeche dem neuen Stand an Ort
   * und Stelle:
   *   - Verschieben haengt die vorhandenen Kacheln um (arrangeChildren,
   *     `moveBefore` wo vorhanden - der gedrueckte Knopf behaelt den Fokus);
   *   - Groesse und Optionen tauschen die Klasse und zeichnen nur den Koerper
   *     dieser einen Kachel, wenn sein Markup sich ueberhaupt aendert;
   *   - Aus nimmt die Kachel heraus, Ein setzt sie an ihren Platz, und die
   *     Ablage bekommt bzw. verliert genau ihren Chip;
   *   - was von der Sichtbarkeit abhaengt, faellt mit: die Kennzahlreihe
   *     (sie schweigt fuer sichtbare Domaenen), das Heute-Blatt (Kein-Echo) und
   *     die Wetterzeile im Kopf - jeweils nur, wenn das neue Markup ein anderes ist.
   * Die Leisten folgen per syncCustomizeControls, die Nachbarn gleiten
   * (playTileFlip). Im Anpassen-Modus waechst nichts in den Zeilenrest
   * (applyRowFill), und der Layout-Hinweis lernt erst beim Speichern - dort
   * baut die Seite ohnehin neu, im Normalmodus.
   * `focus`: wohin der Fokus geht, wenn sein Knopf mit der Geste gegangen ist. */
  function patchCustomize({ focus = [] } = {}) {
    if (signal.aborted || !isCustomizing || wallMode || loadFailed) return;
    const shell = container.querySelector('#dashboard-shell');
    const grid = shell?.querySelector('#dashboard-widget-grid');
    if (!grid) return;
    const before = captureTileRects(shell);
    // Geht der gedrueckte Knopf mit der Geste (Aus, Ein), wechselt der Fokus
    // VOR dem Umbau zum Nachfolger, wenn es ihn schon gibt (der Nachbar): ein
    // fokussiertes Element zu entfernen zwang den Browser mitten im Umbau zu
    // einer Stilrechnung der ganzen Flaeche (gemessen 4x CPU ~24 ms). Der
    // Nachbar ruecht an den Platz des gegangenen - die Ansicht bleibt stehen.
    const early = focus.length ? focusTarget(container, focus) : null;
    if (early && early !== document.activeElement) early.focus({ preventScroll: true });
    const active = document.activeElement;
    // Im Telefon-Anpassen-Modus: dieselbe merged cfg wie der erste Aufbau (#1115
    // Blocker: tileDrawKey sah sonst bei jeder Geste eine Aenderung weil
    // patchCustomize die bare phone-cfg las, der Aufbau aber die merged cfg).
    const phoneCustomize = desktopWidgetConfig !== null;
    const cfg = phoneCustomize ? mergePhoneDisplayCfg(desktopWidgetConfig, widgetConfig) : widgetConfig;
    // Kein Echo: das Heute-Blatt spricht fuer die Domaenen ohne Kachel - und
    // nur eine geaenderte Sichtbarkeit (oder Option) aendert, was es sagt.
    // Gezeichnet VOR dem ersten Schreiben: es liest die Breite seiner Buehne
    // (todayStage), und mitten im Umbau verlangte das eine Auslegung der
    // halbfertigen Flaeche.
    const visibility = visibilityKey(cfg, glanceVisible);
    const visibilityChanged = visibility !== drawnVisibility;
    drawnVisibility = visibility;
    const cockpitHtml = visibilityChanged ? renderTodayCockpit(data, cfg, true) : drawnCockpit;
    const renderers = dashboardTileRenderers(cfg, data, weather, currency, {
      visibleMealTypes, glanceHidden: !glanceVisible, familyManage: familyManageHref(user),
    });
    const previous = new Map(drawnTiles.map((w) => [w.id, w]));
    const present = new Map([...grid.querySelectorAll(':scope > .widget-wrapper[data-widget-id]')]
      .map((el) => [el.dataset.widgetId, el]));
    const listed = [];
    const nodes = [];
    // Was neues Markup bekam - es braucht Zeichen und seine Verdrahtung.
    const fresh = [];
    for (const w of cfg) {
      if (!dashboardTileListed(w, renderers)) continue;
      const old = present.get(w.id);
      // Die Kennzahlreihe liest die Sichtbarkeit der anderen (renderMetricTiles).
      const redraw = !old || tileDrawKey(previous.get(w.id)) !== tileDrawKey(w) || (w.id === 'metrics' && visibilityChanged);
      const body = redraw ? renderWidgetBody(w, renderers) : drawnBodies.get(w.id);
      if (!body) continue;
      listed.push(w);
      if (!old) {
        const [el] = elementsFromHtml(renderWidgetWrapper(w, body, { editing: true, phoneCustomize }));
        nodes.push(el);
        fresh.push(el);
      } else {
        if (redraw) {
          old.classList.remove(...[...old.classList].filter((name) => name.startsWith('widget-size--')));
          old.classList.add(widgetSizeClass(w.size));
          if (tileBodyChanged(w, body, drawnBodies.get(w.id))) {
            // Der Koerper bringt seine Hoehe mit (U1 b): andere Groesse, andere Zeilenzahl.
            setTileSpan(old, body);
            for (const child of [...old.children]) if (!child.matches('[data-widget-controls]')) child.remove();
            old.append(...elementsFromHtml(body));
            fresh.push(old);
          }
        }
        nodes.push(old);
      }
      drawnBodies.set(w.id, body);
    }
    drawnTiles = listed;
    arrangeChildren(grid, nodes);
    if (!nodes.length) grid.insertAdjacentHTML('afterbegin', emptyHintHTML(t('dashboard.allWidgetsHidden'), { icon: 'layout-dashboard' }));
    nodes.forEach((el, index) => {
      const menu = syncCustomizeControls(el, listed[index], index, nodes.length);
      if (menu) fresh.push(menu);
    });

    // Die Ablage: genau der Chip, der kommt oder geht.
    const trayHtml = renderHiddenWidgetsTray(cfg, !glanceVisible);
    const tray = shell.querySelector('.widget-restore');
    if (!trayHtml) {
      tray?.remove();
    } else if (!tray) {
      const [el] = elementsFromHtml(trayHtml);
      grid.before(el);
      fresh.push(el);
    } else {
      const chipKey = (el) => (el.matches('[data-glance-show]') ? '' : el.querySelector(':scope > [data-widget-show]')?.dataset.widgetShow);
      const list = tray.querySelector('.widget-restore__chips');
      const have = new Map([...list.children].map((el) => [chipKey(el), el]));
      const [next] = elementsFromHtml(trayHtml);
      arrangeChildren(list, [...next.querySelector('.widget-restore__chips').children].map((el) => {
        const kept = have.get(chipKey(el));
        if (kept) return kept;
        fresh.push(el);
        return el;
      }));
    }

    // Ohne Nachmessen: die Buehne las das Blatt oben am sauberen Layout, und
    // eine Kachel aendert sie nicht; die Zeilenzahl am Telefon (measurePhoneProgram)
    // zaehlt im Anpassen-Modus nicht - dort ist das Blatt auf seinen Kopf
    // zusammengeklappt. Das Speichern baut ohnehin neu und misst.
    let sheet = null;
    if (cockpitHtml !== drawnCockpit) {
      drawnCockpit = cockpitHtml;
      replaceProgramSheet(shell, cockpitHtml);
      sheet = shell.querySelector('.today-cockpit');
      createPendingIcons(sheet);
    }
    // Die Wetterzeile im Kopf schweigt, solange die Karte im Raster steht.
    const weatherCardShown = cfg.some((w) => w.id === 'weather' && w.visible) && isWidgetModuleEnabled('weather');
    shell.querySelector('.dashboard-overview__weather')?.classList.toggle('dashboard-overview__weather--card', weatherCardShown);

    for (const el of fresh) createPendingIcons(el);
    wireFreshTiles(shell, fresh.filter((el) => el.matches('.widget-wrapper')));
    // DASSELBE RASTER WIE AUSSERHALB (DW-P2-9, WYSIWYG): neu gefuellt nach den
    // Spannen, die die Geste gesetzt hat - ohne Neuaufbau, und ohne Auslegung:
    // die Spaltenzahl ist die der letzten (sie aendert keine Geste).
    applyRowFill(grid, { editing: true, columns: seenGridColumns.get(grid) });
    // Ab hier wird gelesen, alles an EINER Auslegung des neuen Stands, und erst
    // danach geschrieben. Jede Animation und jeder Fokuswechsel vor einer
    // Lesung verlangte eine neue Stilrechnung der ganzen Flaeche (gemessen
    // 4x CPU 15-18 ms je Runde, bis zu drei Runden je Geste).
    // Das neue Blatt zuerst: seine Zeitleiste setzt ihre Fahne nach gemessener
    // Lage (placeTodayTimelineFlag) und schreibt nur an der Fahne.
    if (sheet) wireLinks(sheet, refreshAfterSheet, { editing: true, user, signal });
    // Ging der Knopf mit der Geste, geht der Fokus zum Nachfolger (`focus`).
    const successor = active?.isConnected ? null : focusTarget(container, focus);
    const flip = measureTileFlip(shell, before);
    // Der Lueckenhinweis wird hier nur gelesen; geschrieben nach dem naechsten Bild.
    const hintPlan = planGridHint(grid);
    // Der Nachfolger steht meist daneben: nur so weit scrollen, wie er es
    // braucht (wie `block: 'nearest'`) - `focus()` allein holte ihn in die
    // Mitte, und die ganze Seite sprang unter dem Finger weg.
    const scroller = successor ? shell.closest('.app-content') : null;
    const scrollBy = scroller ? nearestScrollDelta(successor.getBoundingClientRect(), scroller.getBoundingClientRect()) : 0;
    // Schreiben. Blieb der Knopf, bleibt der Fokus dort (ohne moveBefore nahm
    // das Umhaengen ihn mit).
    if (active?.isConnected) {
      if (document.activeElement !== active && active !== document.body) active.focus({ preventScroll: true });
    } else {
      successor?.focus({ preventScroll: true });
      if (scrollBy) scroller.scrollTop += scrollBy;
    }
    startTileFlip(flip);
    applyGridHintAfterPaint(grid, hintPlan);
  }

  /** Was eine neu gezeichnete Kachel ausser Markup braucht (wie im Neuaufbau). */
  function wireFreshTiles(shell, wrappers) {
    if (!wrappers.length) return;
    const ids = new Set(wrappers.map((el) => el.dataset.widgetId));
    if (isCustomizing) attachSizeIndicators(shell.querySelector('#dashboard-widget-grid'), editWiring?.signal);
    for (const el of wrappers) {
      wireRecipeThumbs(el);
      fitMetricLeads(el);
      if (isExtensionWidget(el.dataset.widgetId)) void mountExtensionWidgets(el, widgetConfig, user);
    }
    if (ids.has('fasting')) {
      disposeFastingClock();
      disposeFastingClock = wireFastingWidget(container, refreshAfterSheet, data.fasting, signal, { editing: isCustomizing });
    }
    if (ids.has('notes')) {
      disposeNoteCategories();
      disposeNoteCategories = wireNoteCategoryOverflow(
        shell,
        (count) => getNumberFormat().format(count),
        (count) => t('noteCategories.moreAction', { count }),
      );
    }
    if (ids.has('weather')) {
      wireWeatherRefresh(container, (updatedWeather) => {
        weather = updatedWeather;
        rebuildDashboard(widgetConfig);
      }, signal);
    }
  }

  // Die Verdrahtung des Anpassen-Modus haengt an Raster und Flaeche, die eine
  // Geste ueberleben (patchCustomize): einmal je Aufbau, nicht je Knopf.
  let editWiring = null;
  signal.addEventListener('abort', () => editWiring?.abort(), { once: true });

  function wireDashboardEditMode() {
    gridHintObserver?.disconnect();
    gridHintObserver = null;
    editWiring?.abort();
    editWiring = null;
    if (!isCustomizing) return;
    const shell = container.querySelector('#dashboard-shell');
    const grid = container.querySelector('#dashboard-widget-grid');
    if (!shell || !grid) return;
    editWiring = new AbortController();
    const wired = { signal: editWiring.signal };
    // Groessen-Menue (R9 M7): Position, Pfeiltasten, Schliessen - einmal an der
    // stabilen Seitenwurzel, idempotent ueber sein data-Attribut.
    installPopoverMenus(container);

    syncGridHint(grid);
    attachSizeIndicators(grid, editWiring.signal);
    if (typeof ResizeObserver === 'function') {
      let columns = gridColumnCount(grid);
      gridHintObserver = new ResizeObserver(() => {
        const next = gridColumnCount(grid);
        if (next === columns) return;
        columns = next;
        syncGridHint(grid);
      });
      gridHintObserver.observe(grid);
    }

    const resize = (btn) => {
      const size = btn.dataset.widgetSizePreset;
      if (!WIDGET_SIZE_OPTIONS.includes(size)) return;
      // Aus dem Groessen-Menue (R9 M7): der Fokus gehoert danach dem Knopf,
      // der das Menue oeffnete - der Eintrag steht in einem geschlossenen
      // Panel und naehme ihn nicht an.
      const menu = btn.closest('.popover-menu');
      if (menu) {
        menu.hidePopover?.();
        grid.querySelector(`[popovertarget="${CSS.escape(menu.id)}"]`)?.focus();
      }
      widgetConfig = updateWidgetConfig(widgetConfig, btn.dataset.widgetId, { size });
      // Der Fokus bleibt auf demselben Knopf (die Leiste wird nicht neu
      // gezeichnet), und der traegt jetzt aria-pressed - gesagt wird trotzdem,
      // was sich geaendert hat: die Kachel ist gewachsen, nicht der Knopf.
      patchCustomize();
      const preset = WIDGET_SIZE_PRESETS.find((p) => p.value === size);
      announceDashboard(t('dashboard.customizeSizeDone', {
        widget: widgetLabel(btn.dataset.widgetId),
        size: preset ? t(preset.labelKey) : size,
      }));
    };

    const editOptions = async (btn) => {
      const id = btn.dataset.widgetOptions;
      // Aus einem Menue (Kachel, Chip der Ablage): der Dialog gibt den Fokus
      // dem zurueck, der ihn beim Oeffnen hielt - das soll der Ausloeser sein,
      // nicht der Eintrag im geschlossenen Menue.
      const menu = btn.closest('.popover-menu');
      if (menu) {
        menu.hidePopover?.();
        shell.querySelector(`[popovertarget="${CSS.escape(menu.id)}"]`)?.focus({ preventScroll: true });
      }
      const current = widgetConfig.find((w) => w.id === id)?.options ?? {};
      const next = await openWidgetOptions(id, current);
      if (next === null || signal.aborted || !isCustomizing) return;
      // Ein leeres Optionsobjekt wird zu „keine Optionen": so bleibt der
      // gespeicherte Stand identisch mit dem eines Layouts, das den Dialog
      // nie gesehen hat.
      widgetConfig = updateWidgetConfig(widgetConfig, id,
        Object.keys(next).length ? { options: next } : { options: undefined });
      patchCustomize();
    };

    /* WER AUSBLENDET, VERLIERT SEINEN KNOPF - UND DARF DESHALB NICHT DEN FOKUS
     * VERLIEREN. Die Kachel geht samt Knopf, und der Fokus fiel bis hierher auf
     * <body> zurueck: wer per Tastatur drei Kacheln ausblenden wollte, stand
     * nach der ersten wieder am Seitenanfang. Er geht deshalb zum gleichen
     * Knopf der Nachbarkachel (so laesst sich eine Reihe nacheinander
     * abraeumen), und wo es keine gibt, zum Chip, der sie zurueckholt. Beim
     * Einblenden spiegelbildlich. */
    const neighbourIds = (el, selector, attr) => {
      const next = el?.nextElementSibling?.closest(selector) ? el.nextElementSibling : null;
      const prev = el?.previousElementSibling?.closest(selector) ? el.previousElementSibling : null;
      return [next, prev].map((n) => n?.getAttribute(attr) ?? n?.querySelector(`[${attr}]`)?.getAttribute(attr))
        .filter(Boolean);
    };

    const hide = (btn) => {
      const id = btn.dataset.widgetHide;
      const wrapper = btn.closest('.widget-wrapper');
      const focus = [
        ...neighbourIds(wrapper, '.widget-wrapper', 'data-widget-id')
          .map((n) => `.widget-wrapper[data-widget-id="${CSS.escape(n)}"] [data-widget-hide]`),
        `[data-widget-show="${CSS.escape(id)}"]`,
      ];
      widgetConfig = updateWidgetConfig(widgetConfig, id, { visible: false });
      patchCustomize({ focus });
      announceDashboard(t('dashboard.customizeHiddenDone', { widget: widgetLabel(id) }));
    };

    // Wieder-Einblenden aus der Ablage (ausserhalb des Rasters): der Gegenpart
    // zum Ausblenden, macht den Inline-Editor komplett.
    const show = (btn) => {
      const id = btn.dataset.widgetShow;
      const focus = [
        ...neighbourIds(btn.closest('.widget-restore-chip-group') ?? btn, '.widget-restore-chip-group, [data-glance-show]', 'data-widget-show')
          .map((n) => `[data-widget-show="${CSS.escape(n)}"]`),
        `.widget-wrapper[data-widget-id="${CSS.escape(id)}"] [data-widget-hide]`,
      ];
      widgetConfig = updateWidgetConfig(widgetConfig, id, { visible: true });
      patchCustomize({ focus });
      announceDashboard(t('dashboard.customizeShownDone', { widget: widgetLabel(id) }));
    };

    // Kopfband: beide Knoepfe sitzen ausserhalb des Rasters (der eine im
    // Heute-Blatt, der andere in der Ablage).
    const glance = (visible) => {
      glanceVisible = visible;
      patchCustomize({ focus: [visible ? '[data-glance-hide]' : '[data-glance-show]'] });
      announceDashboard(t(visible ? 'dashboard.customizeShownDone' : 'dashboard.customizeHiddenDone', { widget: t('dashboard.todayTitle') }));
    };

    /* EIN WEG FUER JEDES UMORDNEN. Hoch/Runter (Finger, Screenreader), die
     * Pfeiltasten am Griff und das Ziehen (SortableJS, unten) legen eine Kachel
     * neben eine andere - ueber dasselbe reorderWidgetConfig und denselben
     * Patch (patchCustomize), nie ueber einen Neuaufbau. Gesagt wird der neue
     * Platz: wohin sie gerutscht ist, sieht nur, wer hinsieht. */
    const placeWidget = (id, targetId, placement) => {
      widgetConfig = reorderWidgetConfig(widgetConfig, id, targetId, placement);
      patchCustomize();
      const order = [...grid.querySelectorAll(':scope > .widget-wrapper[data-widget-id]')]
        .map((w) => w.dataset.widgetId);
      announceDashboard(t('dashboard.customizeMovedTo', {
        widget: widgetLabel(id), position: order.indexOf(id) + 1, total: order.length,
      }));
    };

    const moveWidget = (id, dir) => {
      const wrapper = grid.querySelector(`.widget-wrapper[data-widget-id="${CSS.escape(id)}"]`);
      const sibling = dir === 'up' ? wrapper?.previousElementSibling : wrapper?.nextElementSibling;
      const siblingId = sibling?.dataset?.widgetId;
      if (!id || !siblingId) return false;
      placeWidget(id, siblingId, dir === 'up' ? 'before' : 'after');
      return true;
    };

    // Nach dem Ablegen steht die Kachel schon an ihrem Platz (SortableJS haengt
    // sie selbst um); der Stand folgt dem Platz, den sie im Raster hat.
    const dropWidget = (item) => {
      const id = item?.dataset?.widgetId;
      const nextId = item?.nextElementSibling?.dataset?.widgetId;
      const prevId = item?.previousElementSibling?.dataset?.widgetId;
      if (!id || !(nextId || prevId)) return;
      placeWidget(id, nextId || prevId, nextId ? 'before' : 'after');
    };

    const move = (btn) => {
      const id = btn.dataset.widgetId;
      const dir = btn.dataset.widgetMove;
      if (!moveWidget(id, dir)) return;
      // Am Rand ist der gedrueckte Knopf jetzt gesperrt: der Fokus geht zur
      // Gegenrichtung derselben Kachel (Tastatur-Kontinuitaet).
      if (!btn.disabled && document.activeElement === btn) return;
      const movedWrapper = grid.querySelector(`.widget-wrapper[data-widget-id="${CSS.escape(id)}"]`);
      const sameDir = movedWrapper?.querySelector(`[data-widget-move="${dir}"]:not([disabled])`);
      const anyMove = movedWrapper?.querySelector('[data-widget-move]:not([disabled])');
      (sameDir ?? anyMove)?.focus();
    };

    // AUS DEM MENUE DER KACHEL (U7): das Menue schliesst, der Fokus bleibt an
    // seinem Ausloeser - der wandert mit der Kachel (arrangeChildren haengt
    // sie um und gibt den Fokus zurueck), wie der Griff bei den Pfeiltasten.
    // Gesagt wird der neue Platz wie bei Hoch/Runter (placeWidget).
    const moveFromMenu = (item) => {
      const menu = item.closest('.popover-menu');
      menu?.hidePopover?.();
      const trigger = menu ? shell.querySelector(`[popovertarget="${CSS.escape(menu.id)}"]`) : null;
      trigger?.focus({ preventScroll: true });
      if (moveWidget(item.dataset.widgetId, item.dataset.widgetMove) && trigger && document.activeElement !== trigger) {
        trigger.focus({ preventScroll: true });
      }
    };

    // EIN Zuhoerer fuer alle Knoepfe der Leisten und der Ablage: die Knoepfe
    // kommen und gehen mit den Gesten, die Flaeche bleibt.
    shell.addEventListener('click', (event) => {
      const btn = event.target?.closest?.('[data-widget-move], [data-widget-size-preset], [data-widget-options], [data-widget-hide], [data-widget-show], [data-glance-hide], [data-glance-show]');
      if (!btn || !shell.contains(btn) || btn.disabled) return;
      if (btn.matches('.popover-menu [data-widget-move]')) moveFromMenu(btn);
      else if (btn.matches('[data-widget-move]')) move(btn);
      else if (btn.matches('[data-widget-size-preset]')) resize(btn);
      else if (btn.matches('[data-widget-options]')) void editOptions(btn);
      else if (btn.matches('[data-widget-hide]')) hide(btn);
      else if (btn.matches('[data-widget-show]')) show(btn);
      else glance(btn.matches('[data-glance-show]'));
    }, wired);

    // Tastatur: der Griff ist ein fokussierbarer Button - Pfeil hoch/runter
    // ordnet um. Schliesst die Inline-Reorder-Luecke fuer Tastatur-Nutzer, ohne die
    // schmale Edit-Leiste mit zusaetzlichen Buttons zu ueberladen.
    grid.addEventListener('keydown', (event) => {
      const handle = event.target?.closest?.('[data-widget-drag-handle]');
      if (!handle) return;
      const dir = event.key === 'ArrowUp' ? 'up' : event.key === 'ArrowDown' ? 'down' : null;
      if (!dir) return;
      event.preventDefault();
      const id = handle.closest('.widget-wrapper[data-widget-id]')?.dataset.widgetId;
      if (moveWidget(id, dir) && document.activeElement !== handle) handle.focus({ preventScroll: true });
    }, wired);

    /* ZIEHEN NACH N3 (DW-P2-3). Bis hier zog die Uebersicht als einzige Stelle
     * der App per HTML5-Drag-and-Drop: die Quelle blieb als 45-%-Abbild stehen,
     * der Browser malte sein eigenes durchscheinendes Ziehbild, das Ziel war
     * eine 4-px-Linie, die Nachbarn standen still bis zum Loslassen - und per
     * Finger ging es gar nicht. Jetzt derselbe Baustein wie jede Liste
     * (utils/sortable.js): Ziehen am Griff, per Maus und per Finger (Halten
     * 120 ms), der Platz ist der leere Schlitz `.sortable-ghost`, das Ziehbild
     * die Kachel selbst, deckend, und die Nachbarn weichen in --duration-sm.
     * Geladen erst hier: der Anpassen-Modus ist selten, der Startgraph der
     * Uebersicht bleibt ohne sortable.js. Scheitert das Laden, bleiben Hoch,
     * Runter und die Pfeiltasten. */
    const ownWiring = editWiring;
    void import('/utils/sortable.js')
      .then(({ makeSortable }) => (ownWiring.signal.aborted ? null : makeSortable(grid, {
        handle: '[data-widget-drag-handle]',
        draggable: '.widget-wrapper[data-widget-id]',
        onEnd: (evt) => dropWidget(evt.item),
      })))
      .then((sortable) => {
        if (!sortable) return;
        if (ownWiring.signal.aborted || !grid.isConnected) { sortable.destroy(); return; }
        ownWiring.signal.addEventListener('abort', () => sortable.destroy(), { once: true });
      })
      .catch(() => { /* ohne SortableJS bleiben Hoch/Runter und die Pfeiltasten */ });
  }

  let disposeNoteCategories = () => {};
  let disposeFastingClock = () => {};
  // Fokus-Nachfolger, den eine Geste fuer den naechsten Neuaufbau vormerkt
  // (Selektoren, der erste Treffer gewinnt), und der Modus des letzten Aufbaus -
  // null, solange noch keiner lief.
  let focusAfterRebuild = null;
  let renderedCustomizing = null;
  signal.addEventListener('abort', () => disposeFastingClock(), { once: true });
  signal.addEventListener('abort', () => disposeNoteCategories(), { once: true });
  // Das Einpassen der Wand auf Aufbau und Fenstergroesse (#1817).
  const wallFit = createWallFit(window, signal);
  // Das Heute-Blatt folgt Drehung und Fensterhoehe (createPhoneProgramFit).
  createPhoneProgramFit(window, signal, (crossed) => {
    if (signal.aborted || wallMode || loadFailed || isCustomizing) return;
    if (crossed || measurePhoneProgram(container.querySelector('#dashboard-shell'))) rebuildDashboard(widgetConfig);
  });
  const refreshAfterSheet = () => refreshDashboardData();
  // Die Lage vor dem Ausklappen gehender Zeilen, fuer den naechsten Aufbau.
  let quietScrollTop = null;
  /** Das Markup der Flaeche aus dem aktuellen Stand - fuer den Aufbau und fuer
   *  den Blick voraus, welche Zeilen der stille Abgleich mitnimmt. */
  // Die Kacheln des letzten Aufbaus, so wie sie im Raster stehen.
  let drawnTiles = [];
  // Und ihr Markup samt dem des Heute-Blatts: was eine Anpassen-Geste davon
  // unveraendert laesst, zeichnet sie nicht neu (patchCustomize).
  let drawnBodies = new Map();
  let drawnCockpit = '';
  let drawnVisibility = '';
  function dashboardShellHtml(displayCfg, { phoneCustomize = false, followsPhoneDefault = true } = {}) {
    // Signature-„Heute"-Masthead: Begrüßung und Glance-Cockpit teilen sich EIN
    // erhöhtes Material-Band (statt zweier gestapelter gerahmter Kästen). Die
    // inneren Sections sind entrahmt; das Band trägt Rahmen/Schatten/Tönung.
    // Fehlt das Cockpit (alle Domänen als Widgets sichtbar → kein Glance-Inhalt),
    // kollabiert das Band per --slim auf eine schlanke Gruß-Leiste statt ein
    // großes leeres Rechteck zu zeigen (Critique R3 P1).
    const cockpitHtml = (glanceVisible || isCustomizing) ? renderTodayCockpit(data, displayCfg, isCustomizing) : '';
    drawnCockpit = cockpitHtml;
    drawnVisibility = visibilityKey(displayCfg, glanceVisible);
    const mastheadSlim = cockpitHtml ? '' : ' dashboard-masthead--slim';
    // Kein Wetter-Echo: die Masthead-Zeile spricht nur, wenn die Wetter-Karte
    // nicht ohnehin im Raster sichtbar ist (Opt-in fürs Wandtablet).
    // Eine nicht verfuegbare Karte steht nicht im Raster, spricht auch auch
    // nicht fuer die Zeile.
    const weatherCardShown = displayCfg.some((w) => w.id === 'weather' && w.visible) && isWidgetModuleEnabled('weather');
    return `
      <section class="dashboard-masthead dashboard-masthead--${greetingPeriod()}${mastheadSlim}">
        ${renderDashboardOverview(user, isCustomizing, weather, { followsDefault, canPublish, weatherCard: weatherCardShown, phoneCustomize })}
        ${cockpitHtml}
      </section>
      ${renderDashboardLayout(displayCfg, data, weather, currency, { editing: isCustomizing, visibleMealTypes, glanceHidden: !glanceVisible, familyManage: familyManageHref(user), drawn: (drawnTiles = []), bodies: (drawnBodies = new Map()), phoneCustomize })}
      ${isCustomizing ? renderCustomizeFootnote({ followsDefault, canPublish, phoneCustomize, followsPhoneDefault }) : ''}
    `;
  }
  function rebuildDashboard(cfg) {
    // Der eine Engpass fuer jeden verspaeteten Neuaufbau (#977): eine Antwort,
    // die nach dem Verlassen der Seite oder nach dem naechsten render()
    // eintrifft, darf die Flaeche nicht mehr anfassen - sonst ueberschreibt der
    // aeltere Stand den neueren.
    if (signal.aborted) return;
    disposeNoteCategories();
    disposeFastingClock();
    const shell = container.querySelector('#dashboard-shell');
    if (!shell) return;
    if (wallMode) {
      rebuildWall(container, shell, {
        data, weather, failed: loadFailed, updatedAt: lastLoadedAt, rerender, signal, fit: wallFit, screensaverEnabled,
        isDisplay: user?.access_scope === 'display',
      });
      return;
    }
    if (loadFailed) {
      setHtml(shell, `
        ${renderDashboardOverview(user, false, null, { offerNew: false })}
        ${renderDashboardError(loadErrorStatus)}
      `);
      if (window.lucide) window.lucide.createIcons({ el: shell });
      container.querySelector('#dashboard-retry')?.addEventListener('click', rerender, { signal: signal });
      return;
    }
    const phoneCustomize = desktopWidgetConfig !== null;
    // Im Telefon-Anpassen-Modus: Desktop-Optionen mit Phone-Anordnung zeigen,
    // damit Filter, Kalender-Limit usw. waehrend des Anpassens sichtbar sind.
    // Im Display-Modus auf dem Telefon: eigene Phone-Anordnung (#2109).
    const displayCfg = phoneCustomize
      ? mergePhoneDisplayCfg(desktopWidgetConfig, cfg)
      : (!isCustomizing && onPhoneStage() && phoneWidgetConfig !== null)
        ? mergePhoneDisplayCfg(cfg, phoneWidgetConfig)
        : cfg;
    const html = dashboardShellHtml(displayCfg, { phoneCustomize, followsPhoneDefault });
    // Vor dem Zeichnen, solange nichts Neues auszulegen ist (carryTileSizes).
    const viewportWidth = window.innerWidth;    // Wer hatte den Fokus? Nach dem setHtml gibt es sein Element nicht mehr    // (captureRebuildFocus / restoreFocusAfterRebuild).
    const { key: keepFocus, had: hadFocus } = captureRebuildFocus(shell, document.activeElement, document.body);
    const todayFallback = hadFocus ? todayFocusFallbacks(document.activeElement) : [];
    const modeChanged = renderedCustomizing !== null && renderedCustomizing !== isCustomizing;
    // Nur ein Neuaufbau IM Anpassen-Modus gleitet (playTileFlip; die Gesten
    // selbst patchen, patchCustomize): beim Betreten und Verlassen wachsen und
    // schwinden die Bearbeiten-Leisten aller Kacheln, da waere jede Bewegung
    // nur Unruhe.
    /* UND EIN STILLER ABGLEICH GLEITET (U1 b): seit die Kachel so hoch ist wie
     * ihre Daten, aendert ein Erledigen, ein neuer Termin oder ein neuer
     * Wetterbericht ihre Spanne - und alles darunter rueckte von einem Bild
     * aufs naechste. Jetzt gleiten die Kacheln von ihrer alten Lage an die
     * neue (FLIP, `--ease-out`, unter reduzierter Bewegung blenden sie). Nicht
     * aus dem Skelett und nicht beim ersten Bild einer Rueckkehr (dort steht
     * noch keine Kachel). */
    const quietRebuild = !isCustomizing && !modeChanged && !shell.querySelector('.widget-skeleton');
    const tileRectsBefore = (isCustomizing && renderedCustomizing === true) || quietRebuild ? captureTileRects(shell) : null;
    // BETRETEN UND VERLASSEN: das Raster gleitet ALS GANZES an seine neue Lage
    // (R16, Bewegung). Der Gruss bricht um, die Ablage schiebt sich davor - das
    // Raster sprang beim Betreten um mehrere hundert Pixel (gemessen 486 ->
    // 868). Die Kacheln selbst bleiben ruhig (Satz oben): EIN Versatz fuer das
    // Raster, keine zweiundzwanzig einzelnen.
    const gridTopBefore = modeChanged
      ? shell.querySelector('#dashboard-widget-grid')?.getBoundingClientRect?.().top ?? null
      : null;
    renderedCustomizing = isCustomizing;
    syncLeaveGuard();
    // Im Anpassen-Modus ist die Seite ein Editor: der Speed-Dial ("Neue
    // Aufgabe", "Neuer Termin" ...) fuehrte mitten aus der Anordnung hinaus
    // und stand ueber den Bearbeiten-Leisten der unteren Kacheln (A7 P2-1).
    setCustomizeFabHidden(isCustomizing);
    // VOM SKELETT ZUM INHALT BLENDET ES (Critique R19): vorher ein harter
    // Schnitt, die Kacheln standen von einem Frame auf den anderen da. Nur
    // dieser eine Uebergang - ein Neuaufbau ueber vorhandenem Inhalt bleibt
    // still, und unter der Seitenblende ist die Blende schon das Einblenden.
    const fromSkeleton = Boolean(shell.querySelector('.widget-skeleton'))
      && !document.documentElement.classList.contains('page-swapping');
    // DER SCROLL BLEIBT (DW-P1-2). Ein stiller Neuaufbau tauscht die ganze
    // Flaeche, und die Scroll-Verankerung des Browsers hat danach keinen
    // Anker mehr: gemessen 390x844 nach dem Erledigen 400 -> 384 (die Zeile,
    // die oberhalb der Sicht ausklappt, zog die Lage mit). Gemerkt wird die
    // Lage vor dem Ausklappen (`quietScrollTop`, refreshDashboardData) bzw. hier,
    // und am Ende des Aufbaus - nach Icons und Messungen - wiederhergestellt.
    // Nicht beim Anpassen (dort gleitet das Raster selbst, playGridShift) und
    // nicht nach dem Skelett, das keine Lage hatte.
    const scroller = fromSkeleton || isCustomizing || modeChanged ? null : shell.closest?.('.app-content') ?? null;
    const keptScroll = scroller ? (quietScrollTop ?? scroller.scrollTop) : 0;
    quietScrollTop = null;
    swapContent(shell, () => {
      setHtml(shell, html);
      carryTileSizes(shell, viewportWidth);
      // DIE ZEICHEN VOR DEM ERSTEN MESSEN (DW-P2-4): kamen sie erst nach den
      // Messungen, legte der Browser die Flaeche zweimal aus - einmal ohne,
      // einmal mit rund 600 Zeichen-Knoten (gemessen 19 ms bei 4x CPU im
      // Seitenwechsel). Und das Blatt misst so die Zeilen, die man sieht.
      createPendingIcons(shell);      // Telefon: das Blatt fuellt den ersten Schirm (D5). Gemessen im selben
      // Task wie das Zeichnen, also bevor der Browser ein Bild davon malt.
      const fitted = measurePhoneProgram(shell);
      if (fitted) {
        replaceProgramSheet(shell, renderTodayCockpit(data, displayCfg, isCustomizing, { cap: fitted }));
        createPendingIcons(shell);
        // Zweiter Blick, nur nach unten: der Rest unter den Zeilen hat gewechselt.
        const tighter = measurePhoneProgram(shell, { shrinkOnly: true });
        if (tighter) replaceProgramSheet(shell, renderTodayCockpit(data, displayCfg, isCustomizing, { cap: tighter }));
      }
      refitTodayStage(shell, () => renderTodayCockpit(data, displayCfg, isCustomizing));
    }, { animate: fromSkeleton });
    // Die Packung liest, solange das Layout vom Zeichnen noch sauber ist -
    // nach den Verdrahtungen darunter (Kategorie-Ueberlauf der Notizen)
    // verlangte ihr Lesen ein zweites Layout des Rasters (DW-P2-4).
    wireRowFill();
    // Was ein Blatt UEBER der Uebersicht aendert (Erledigen, Bearbeiten,
    // Loeschen, Fasten), gleicht still ab: kein Skelett, Scroll und Fokus
    // bleiben (refreshDashboardData). Das volle render() gehoert dem Aufbau.
    // Ohne Argumente: was ein Blatt seinem `onChanged` mitgibt, ist keine Option.
    wireLinks(container, refreshAfterSheet, { editing: isCustomizing, user, signal });
    disposeFastingClock = wireFastingWidget(container, refreshAfterSheet, data.fasting, signal, { editing: isCustomizing });
    // Retry einer isolierten Widget-Fehlerkachel: da /dashboard aggregiert lädt,
    // ist „erneut versuchen" ein voller Neuaufbau (wie der Page-Level-Retry).
    container.querySelectorAll('[data-widget-retry]').forEach((btn) =>
      btn.addEventListener('click', rerender, { signal: signal }));
    // Nur, was seit dem Zeichnen neu ist (ein neu gezeichnetes Blatt).
    createPendingIcons(shell);
    // Vorschaubilder der Mahlzeitenkachel: Ruecksturz auf den Platzhalter per
    // Listener, weil ein `onerror` im Markup gegen die CSP liefe (#1059).
    wireRecipeThumbs(shell);
    disposeNoteCategories = wireNoteCategoryOverflow(
      shell,
      (count) => getNumberFormat().format(count),
      (count) => t('noteCategories.moreAction', { count }),
    );
    wireWeatherRefresh(container, (updatedWeather) => {
      weather = updatedWeather;
      rebuildDashboard(cfg);
    }, signal);
    container.querySelector('#dashboard-search')?.addEventListener('click', () => {
      window.yuvomi?.openSearch?.();
    }, { signal: signal });
    container.querySelector('#dashboard-wall-enter')?.addEventListener('click', () => {
      enterWallMode();
      overviewState.wallFocusIntent = 'enter';
      // EIN KNOPF OHNE WORT SCHALTET DIE GANZE SHELL AB (#1559, D#1494): wer
      // ihn aus Neugier antippt, steht ohne Seitenleiste und Tab-Leiste da.
      // Eine Zeile sagt, was das ist und wie man herauskommt - der Name des
      // Ausstiegs kommt aus dessen Schluessel, wie beim Gegenstueck
      // `wallExited`, damit die Wegbeschreibung nicht vom Knopf wegdriftet.
      window.yuvomi?.showToast(t('dashboard.wallEntered', {
        action: t('dashboard.wallExit'),
      }), 'default', 8000);
      rerender();
    }, { signal: signal });
    container.querySelector('#dashboard-customize-btn')?.addEventListener('click', () => {
      // Nur noch der Einstieg: im Anpassen-Modus gibt es diesen Knopf nicht.
      // Der Fokus geht in die Leiste, die ihn abloest.
      isCustomizing = true;
      if (onPhoneStage()) {
        // Auf dem Telefon: eigene Phone-Anordnung bearbeiten (#2109).
        // Desktop-Config sichern, Phone-Config (oder Desktop als Startpunkt) laden.
        desktopWidgetConfig = widgetConfig.map((w) => ({ ...w }));
        widgetConfig = (phoneWidgetConfig ?? desktopWidgetConfig).map((w) => ({ ...w }));
        savedWidgetConfig = widgetConfig.map((w) => ({ ...w }));
      }
      focusAfterRebuild = ['#dashboard-customize-cancel'];
      rebuildDashboard(widgetConfig);
    }, { signal: signal });
    // Die Eintraege des mobilen Anpassen-Menues loesen die Knoepfe aus, die sie
    // dort ersetzen - derselbe Weg, dieselbe Rueckmeldung.
    container.querySelector('#dashboard-tools-menu')?.addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      if (action === 'dashboard-customize') container.querySelector('#dashboard-customize-btn')?.click();
      if (action === 'dashboard-wall') container.querySelector('#dashboard-wall-enter')?.click();
    }, { signal: signal });
    container.querySelector('#dashboard-customize-save')?.addEventListener('click', saveDashboardConfig, { signal: signal });
    container.querySelector('#dashboard-customize-cancel')?.addEventListener('click', requestCancelDashboardConfig, { signal: signal });
    // ESC BEENDET DAS ANPASSEN (R20, Re-Critique 2026-10-17 A1 P3), wie
    // "Abbrechen": mit Rueckfrage, wenn etwas geaendert ist. Nicht, solange
    // ein Dialog oder Menue offen ist - deren Esc gehoert ihnen.
    if (isCustomizing) {
      document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !isCustomizing) return;
        if (document.querySelector('dialog[open], .modal-overlay, [popover].is-open, .popover-menu.is-open')) return;
        try { if (document.querySelector(':popover-open')) return; } catch { /* ohne Popover-API gibt es keins */ }
        event.preventDefault();
        requestCancelDashboardConfig();
      }, { signal: signal });
    }
    // Zwei Orte je Knopf (Leiste breit, Fussnote schmal), ein Handler.
    container.querySelectorAll('[data-customize-reset]').forEach((btn) => btn.addEventListener('click', resetDashboardConfig, { signal: signal }));
    container.querySelectorAll('[data-customize-publish]').forEach((btn) => btn.addEventListener('click', publishHouseholdDefault, { signal: signal }));
    // Telefon-Arrangement zuruecksetzen ("Wie Desktop") (#2109).
    container.querySelectorAll('[data-customize-phone-reset]').forEach((btn) => btn.addEventListener('click', resetPhoneConfig, { signal: signal }));
    wireDashboardEditMode();
    void mountExtensionWidgets(shell, displayCfg, user);

    /* DER FOKUS UEBERLEBT DEN NEUAUFBAU. Ein Moduswechsel baut die Flaeche neu
     * (die Gesten darin patchen seit DW-P2-1 und behalten ihre Knoten) - und
     * bis hierher fiel der Fokus danach auf <body>: wer per Tastatur
     * „Anpassen" drueckte oder speicherte, stand wieder am Seitenanfang. Reihenfolge der Kandidaten: dasselbe Element
     * (gleiche Id bzw. gleiches data-Attribut), dann das, was die Geste selbst
     * als Nachfolger nennt (Ausblenden -> Nachbarkachel), und wenn die Geste den
     * Modus gewechselt hat (Speichern, Abbrechen), der Anpassen-Knopf, der ihn
     * wieder oeffnet. */
    restoreFocusAfterRebuild(container, [
      keepFocus,
      ...(focusAfterRebuild ?? []),
      ...(hadFocus && modeChanged ? ['#dashboard-customize-btn', '.dashboard-tools-btn'] : []),
      ...(takeWallFocusIntent('leave') ? ['#dashboard-wall-enter', '.dashboard-tools-btn'] : []),
      ...todayFallback,
    ]);
    focusAfterRebuild = null;
    // Erst die Lage zurueck, dann gleiten: sonst stuende der Scroll-Versatz der
    // Verankerung mit in der Bewegung.
    if (scroller && scroller.scrollTop !== keptScroll) scroller.scrollTop = keptScroll;
    if (tileRectsBefore?.size) playTileFlip(shell, tileRectsBefore);
    playGridShift(shell, gridTopBefore);
  }

  rebuildDashboard(widgetConfig);

  if (wallMode || loadFailed) {
    // Kein FAB im Fehler-Zustand: seine Schnellaktionen würden in Module
    // navigieren, deren Daten gerade nicht geladen werden konnten — das würde
    // dem Fehler-Banner widersprechen. Retry stellt bei Erfolg alles her.
    // Dokumentweit, nicht im Container: die Gruppe kann zu diesem Zeitpunkt
    // schon in der Shell-Layer hängen (adoptPageFab, #634). Das Backdrop reist
    // als ihr Kind mit und braucht keine zweite Zeile.
    //
    // Und keiner im Wand-Modus: eine Anlege-Affordance in einer reinen Anzeige
    // waere ein Versprechen, das die Flaeche nicht einloest. Er wird dort gar
    // nicht erst gerendert; diese Zeile raeumt nur einen mit, den die Vorseite
    // in der Shell-Layer zurueckgelassen haben koennte. Bewusst hier und nicht
    // per CSS: eine Regel, die `.page-fab` auf `opacity: 0` oder
    // `pointer-events: none` setzt, ist seit #634 verboten (Guard in
    // test-frontend-audit.js).
    findPageFab('fab-main')?.closest('.page-fab-group')?.remove();
  } else {
    // "+ Neu" legt ueber der Uebersicht an und gleicht danach still ab (U2).
    initFab(signal, { user, refresh: refreshAfterSheet });
    wireNewMenu(container, signal, { user, refresh: refreshAfterSheet });
  }

  // SELBSTHEILUNG STATT RETRY-KNOPF. Am Wandtablet drueckt niemand auf
  // „erneut versuchen" - die Flaeche muss sich selbst wieder einfangen. Der
  // Takt ist kuerzer als der stille Refresh: 15 Minuten Fehlerbild waeren an
  // der Wand eine Viertelstunde Falschauskunft.
  if (wallMode && loadFailed) {
    const healTimerId = setTimeout(rerender, WALL_HEAL_MS);
    signal.addEventListener('abort', () => clearTimeout(healTimerId));
  }

  // Stiller Daten-Refresh (Paket 2, Critique P4): Inhaltsdaten veralteten sonst
  // in offenen Tabs - PRODUCT.md nennt Wandtablet und PWA-Dauernutzung als
  // Kernszene, dort zeigte „Heute wichtig" abends noch den Morgenstand. EIN
  // Pfad für beide Auslöser (Tab-Reaktivierung + 15-Min-Takt im sichtbaren
  // Tab), bewusst ohne Skeleton (das gehört dem Erstaufbau) und still bei
  // Fehlern, wie der Wetter-Timer. Während „Anpassen" wird nicht neu gebaut -
  // ein Rebuild würde den Bearbeitungszustand wegwerfen.
  //
  // SEIT DW-P1-2 (Critique 26.10.) auch der Weg nach einer Aktion in einem
  // Blatt ueber der Uebersicht. Dort stand `render()`: Skelett ueber dem
  // Inhalt, die Seite schrumpfte auf Bildschirmhoehe und der Scroll fiel auf
  // 0 (gemessen 1596 -> 900 px, 400 -> 0, 120-250 ms Skelett) - genau dort,
  // wo das Blatt versprach, die Uebersicht bleibe stehen (R22 D3). Die
  // Zeile, die mit dem neuen Stand geht, schliesst vorher sichtbar
  // (closeLeavingRows).
  //
  // Laeuft schon eine Nachfrage, kann ihre Antwort aelter sein als der
  // Schreibvorgang, der die naechste ausloest: dann faehrt sie danach ein
  // zweites Mal, statt den Aufruf zu verschlucken.
  let refreshInFlight = null;
  let refreshAgain = false;
  // Was der neue Stand nicht mehr nennt, klappt aus, bevor die Flaeche ohne
  // es neu entsteht (utils/list-motion.js: collapseRow VOR dem Neuzeichnen).
  // Nachgeladen, nicht im Startgraphen: gebraucht wird es erst nach einem
  // Schreibvorgang (test:startup-preload).
  async function closeLeavingRows(cfg) {
    const shell = container.querySelector('#dashboard-shell');
    if (!shell || wallMode) return;
    const leaving = rowsLeaving(shell, dashboardShellHtml(cfg));
    if (!leaving.length) return;
    const { collapseRow } = await import('/utils/list-motion.js');
    await Promise.all(leaving.map((row) => collapseRow(row)));
  }
  // `onlyIfChanged`: die stille Nachfrage nach einem Aufbau aus dem gemerkten
  // Stand (`_overviewMemo`) - gleiche Antwort, kein Neuaufbau.
  async function refreshDashboardData({ onlyIfChanged = false } = {}) {
    if (isCustomizing || loadFailed) return;
    if (refreshInFlight) { refreshAgain = true; return refreshInFlight; }
    let settled;
    refreshInFlight = new Promise((resolve) => { settled = resolve; });
    const before = onlyIfChanged ? overviewSignature(data) : null;
    try {
      const requestDay = householdToday();
      // Die Erinnerungen haengen an nichts davon: sie laufen neben der
      // Uebersicht, nicht danach - nach einer Blatt-Aktion wartet die Flaeche
      // sonst eine Runde laenger auf ihren neuen Stand.
      const [fresh, pendingReminders] = await Promise.all([
        api.get(overviewRequest(dashboardQuery(widgetConfig))),
        loadPendingReminders(overviewRequest),
      ]);
      if (signal.aborted) return;
      localizeEventLists(fresh);
      // DIE EIGENEN SLICES WERDEN NEU GEHOLT, NICHT WEITERGEREICHT. /dashboard
      // liefert Zyklus (owner-only), Dienstplan und Abfuhr nie mit, und ein
      // Refresh darf sie nicht auf „nie geladen" zurueckwerfen - nur
      // mitschleppen darf er sie auch nicht: "wer heute Dienst hat" blieb sonst
      // bis zu 15 Minuten stehen und ueberlebte sogar einen Mitternachts-
      // Wechsel auf dem Wandtablet (M-6a). Seit dem gemerkten Stand (R21,
      // `_overviewMemo`) fragt ein Aufbau daraus die Slices gar nicht, und
      // diese Nachfrage stempelt ihn neu - ein Weiterreichen hielte einen alten
      // Abholtermin oder einen auf einem anderen Geraet geaenderten Zyklus
      // unbegrenzt, solange man unter einer Minute wiederkommt (Review zu
      // R21). Also vor der Uebernahme zuruecksetzen und neu laden - derselbe
      // Weg, den ein frisch eingeblendetes Widget in persistWidgetConfig()
      // schon nimmt. Das heilt nebenbei auch einen zuvor gescheiterten Slice
      // (M-6b) beim naechsten stillen Takt, statt auf den Retry-Knopf zu warten.
      const refreshPhoneIds = new Set((phoneWidgetConfig ?? []).filter((w) => w.visible).map((w) => w.id));
      if (widgetConfig.some((w) => w.id === 'cycle' && w.visible) || refreshPhoneIds.has('cycle')) {
        data.cycle = undefined;
        await ensureCycleSlice();
        if (signal.aborted) return;
      }
      fresh.cycle = data.cycle;
      if (widgetConfig.some((w) => w.id === 'schedule' && w.visible) || refreshPhoneIds.has('schedule')) {
        data.schedule = undefined;
        await ensureScheduleSlice();
        if (signal.aborted) return;
      }
      fresh.schedule = data.schedule;
      if (widgetConfig.some((w) => w.id === 'waste' && w.visible) || refreshPhoneIds.has('waste')) {
        data.waste = undefined;
        await ensureWasteSlice();
        if (signal.aborted) return;
      }
      fresh.waste = data.waste;
      fresh.pendingReminders = pendingReminders;
      const unchanged = before !== null && overviewSignature(fresh) === before;
      data = fresh;
      // Wie der Aufbau: ob die Countdown-Kachel steht, sagt der neue Stand -
      // ein im Blatt angelegter Countdown bringt sie mit (Review zu #2314).
      setCountdownAvailability(data?.countdowns);
      markLoaded(requestDay);
      rememberOverview();
      if (unchanged) return;
      const scrollTop = container.querySelector('#dashboard-shell')?.closest?.('.app-content')?.scrollTop ?? null;
      await closeLeavingRows(widgetConfig);
      // Waehrenddessen verlassen oder ins Anpassen gewechselt: dort hat der
      // eigene Aufbau den neuen Stand schon gezeichnet.
      if (signal.aborted || isCustomizing) return;
      quietScrollTop = scrollTop;
      const known = shownRowKeys(container.querySelector('#dashboard-shell'));
      rebuildDashboard(widgetConfig);
      rowsArriving(container.querySelector('#dashboard-shell'), known).forEach((row) => expandIn(row));
    } catch { /* Hintergrund-Refresh: bewusst still */ }
    finally {
      refreshInFlight = null;
      // Wer waehrenddessen fragte, wartet auf den Nachlauf mit.
      if (refreshAgain && !signal.aborted) {
        refreshAgain = false;
        await refreshDashboardData();
      }
      settled();
    }
  }
  const refreshTimerId = setInterval(() => {
    if (!document.hidden) refreshDashboardData();
  }, 15 * 60 * 1000);
  signal.addEventListener('abort', () => clearInterval(refreshTimerId));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    const titleEl = container.querySelector('.dashboard-overview__title');
    if (titleEl) {
      titleEl.replaceChildren();
      titleEl.insertAdjacentHTML('afterbegin', greeting(user.display_name));
      // Gradient-Periode mit-resyncen: sonst aktualisieren sich über Mittag/18 Uhr
      // die Worte, aber der Tageszeit-Gradient bliebe auf dem alten Fenster stehen.
      titleEl.classList.remove(
        'dashboard-overview__title--morning',
        'dashboard-overview__title--day',
        'dashboard-overview__title--evening',
      );
      titleEl.classList.add(`dashboard-overview__title--${greetingPeriod()}`);
    }
    const dateEl  = container.querySelector('.dashboard-overview__date');
    if (dateEl)  dateEl.textContent = mastheadDateLabel();
    // Hintergrund-Tabs bekommen gedrosselte Timer: die Uhr könnte beim
    // Zurückkehren Minuten nachhängen und muss sofort nachziehen (#651).
    updateClockWidget(container);
    // Inhalte ziehen nach, nicht nur Gruß/Datum/Uhr (Paket 2) - aber nur ein
    // alter Stand (staleOnReturn, oben).
    if (staleOnReturn({ loadedAt: freshAt, loadedDay: freshDay }, { now: new Date(), today: householdToday() })) refreshDashboardData();
  }, { signal: signal });

  // Aus dem gemerkten Stand gezeichnet: still nachfragen, und nur neu bauen,
  // wenn sich etwas geaendert hat (ein anderes Geraet, ein anderes Mitglied).
  if (memo) refreshDashboardData({ onlyIfChanged: true });

  // Der Minutentakt der Uhr traegt die Nachtabsenkung mit: um 22:00 und um
  // 06:00 muss die Flaeche umschalten, wenn es so weit ist - nicht erst beim
  // naechsten Laden. Ein zweiter Timer nur dafuer waere ein zweiter Takt fuer
  // dieselbe Minute.
  //
  // Derselbe Takt traegt die Grenzen des Tages (#1449): endet ein Termin, wird
  // eine Dosis faellig oder ist die Tonne mittags abgeholt, aendert sich das
  // Blatt - ohne Neuladen, denn das unberuehrte Wandtablet wartet sonst bis zum
  // stillen Refresh. Gebaut wird nur, wenn sich der Stand WIRKLICH geaendert
  // hat: der Fingerabdruck ist billig, ein Neuaufbau je Minute waere es nicht.
  let dayFingerprint = todayFingerprint(data, widgetConfig);
  const followDayBoundaries = () => {
    if (loadFailed || isCustomizing) return;
    const next = todayFingerprint(data, widgetConfig);
    if (next === dayFingerprint) return;
    dayFingerprint = next;
    rebuildDashboard(widgetConfig);
  };
  startClockTicker(container, signal, () => {
    if (wallMode) syncWallMode(location.pathname);
    followDayBoundaries();
    updateTodayTimelineNow(container);
  });

  // 30-Minuten Auto-Refresh für Wetter (inkl. optionaler Standort-Aktualisierung).
  // Anker ist der Datensatz, nicht der Karten-Button: seit dem Masthead-Umzug
  // kann Wetter sichtbar sein (Zeile), ohne dass die Karte samt Refresh-Button
  // im Raster steht - auch die Zeile darf nicht den ganzen Tag alt werden.
  // Eingerichtet reicht: eine Kachel, die gerade kein Wetter hat, soll es
  // nachholen, sobald der Anbieter wieder antwortet.
  if (weatherAvailable) {
    const doAutoRefresh = async () => {
      try {
        await maybeUpdateAutoLocation({
          autoLocateEnabled: weatherAutoLocate,
          geolocation: navigator.geolocation,
          putPreferences: (body) => api.put('/preferences', body),
        });
        const res = await api.get(`/weather?lang=${encodeURIComponent(getLocale())}`).catch(() => ({ data: null }));
        if (signal.aborted) return;
        // GLEICHE ANTWORT, KEIN NEUAUFBAU (DW-P3-13): der Takt baute alle 30
        // Minuten die ganze Flaeche neu, auch wenn der Anbieter dasselbe
        // sagte - anders als der stille Abgleich mit `onlyIfChanged`. Der Tag
        // gehoert zum Abdruck: um Mitternacht rueckt die Heute-Marke der Vorschau.
        const shown = overviewSignature({ weather, available: weatherAvailable, day: householdToday() });
        weather = res.data ?? null;
        setWeatherAvailability(res, weatherPrefs);
        if (overviewSignature({ weather, available: weatherAvailable, day: householdToday() }) === shown) return;
        rebuildDashboard(widgetConfig);
      } catch { /* Hintergrund-Timer: bewusst still — der Nutzer hat nichts
                   angestoßen, ein Toast alle 30 Min wäre reiner Lärm. */ }
    };
    const timerId = setInterval(doAutoRefresh, 30 * 60 * 1000);
    signal.addEventListener('abort', () => clearInterval(timerId));
    if (weatherAutoLocate) doAutoRefresh();
  }

  // Weder Onboarding noch Anpassen-Hinweis im Wand-Modus: beide sprechen auf
  // Arm-Laenge ueber Bedienung, die es dort nicht gibt. Der Onboarding-Merker
  // bleibt bewusst ungesetzt - wer die Wand wieder verlaesst, bekommt seine
  // Einfuehrung dann, wenn sie ihm etwas nuetzt.
  if (wallMode) return;

  // Das Konto entscheidet (onboarding_pending aus /auth/me), nicht mehr allein
  // das Geraet - sonst zeigt ein neues Geraet oder ein privates Fenster den
  // Rundgang erneut, obwohl das Konto ihn schon gesehen hat. Der lokale
  // Schluessel bleibt eine ZUSAETZLICHE Bedingung statt zu entfallen: er ist
  // der Weg, mit dem Test-Faelle (document-guards-harness.js) den Dialog
  // gezielt unterdruecken, ohne einen Testnutzer am Server zu markieren.
  // Aus der Hilfe gewuenscht (router.js, "Rundgang ansehen", R23 S10): einmal,
  // unabhaengig vom Merker am Konto.
  let replayTour = false;
  try { replayTour = sessionStorage.getItem('yuvomi-replay-tour') === '1'; sessionStorage.removeItem('yuvomi-replay-tour'); } catch { /* ohne Speicher kein Rundgang */ }
  if (replayTour || (user?.onboarding_pending && !localStorage.getItem(ONBOARDING_KEY))) {
    setTimeout(() => showOnboarding(container, () => {
      // Nach dem Rundgang keine Sackgasse (R23 D14): die Karte beginnt jetzt -
      // nicht nach einer Wiederholung aus der Hilfe (der Haushalt laeuft schon).
      if (!replayTour) startFirstSteps();
      firstSteps = mountSteps();
      firstSteps.update(Array.isArray(data?.users) ? data.users.length : null);
      maybeHintCustomize(container);
    }), 400);
  } else {
    maybeHintCustomize(container);
  }
}

/**
 * Was sich am Tag allein durch die Uhr aendert: welche Zeilen im Blatt stehen
 * (samt offen/ueberfaellig) und welche Termine vorbei sind. Ein Stempel, kein
 * Markup - verglichen wird nur, ob ein Neuaufbau etwas anderes zeigen wuerde.
 */
function todayFingerprint(data, cfg, now = new Date()) {
  if (!data) return '';
  const model = buildTodayCockpitModel(data, cfg, { now });
  const nowStamp = householdNowStamp(now);
  // Beide Terminlisten: auch die Familienkarte wechselt am Ende eines Termins
  // auf den naechsten oder auf „fuer heute durch" (#1449).
  const ended = ['upcomingEvents', 'familyEvents']
    .flatMap((key) => (Array.isArray(data[key]) ? data[key] : []))
    .filter((event) => eventHasEnded(event, nowStamp))
    .map((event) => `${event.id}@${event.start_datetime}`);
  // Und die Mahlzeit, deren Zeit da war - sie loest die vorige ab (#2393) -, und
  // die beendete eigene Schicht: unter der breiten Buehne verlassen sie die
  // Zeilen (timelineSheetRows), ohne dass ein Termin endet.
  const timeline = buildTodayTimeline(data, { now, includeMeals: true, includeShifts: true });
  const items = (timeline?.lanes ?? []).flatMap((lane) => lane.items);
  const passed = items
    .filter((item) => item.kind !== 'event' && item.state === 'past')
    .map((item) => item.key);
  // UND WAS BEGONNEN HAT (Critique 2026-10-26, Lauf 2): breit stehen die
  // Termine in keiner Zeile, und ein Beginn aenderte nichts am Stempel - der
  // Block hiess weiter „als Naechstes", seine Fahne zaehlte ins Leere, und der
  // naechste kam erst dran, wenn irgendwo etwas endete.
  const running = items.filter((item) => item.state === 'now').map((item) => item.key);
  return JSON.stringify([
    model.rows.map((row) => [row.kind, row.objectId ?? row.members?.map((m) => m.objectId), row.title, row.open, Boolean(row.overdue)]),
    model.overflow, Boolean(model.coda), Boolean(model.state), ended, [...new Set(passed)],
    timeline?.nextKey ?? null, [...new Set(running)],
    // DAS KNIE DER ACHSE (D7): es springt zur vollen Stunde, und mit ihm jede
    // Lage der Leiste - dann baut die Uebersicht neu; dazwischen wandert nur
    // der Strich (updateTodayTimelineNow).
    timeline?.knee ?? null,
  ]);
}

/**
 * Die faelligen Erinnerungen fuer das Heute-Blatt (utils/today-sheet.js).
 *
 * Derselbe Endpunkt, den die Glocke pollt - er filtert Herkuenfte schon nach
 * Modulrecht und Token-Scope (`mayTouchOrigin`), das Blatt waehlt daraus nur
 * noch, welche Herkunft eine Zeile ist. Ein Fehler kostet die Zeilen, nicht
 * die Uebersicht: die Erinnerung spricht weiter ueber Toast und Glocke.
 *
 * `request` IST DIE EINE REGEL DER SEITE (`overviewRequest`): die Wand fragt
 * auch hier die Haushaltsfassung ab, und die ist leer - eine Erinnerung gilt
 * der Person, die um sie gebeten hat, nicht der Kueche (#1817).
 */
async function loadPendingReminders(request = (path) => path, get = (path) => fetchPendingReminders(path, { get: (p) => api.get(p) })) {
  try {
    const res = await get(request('/reminders/pending'));
    return Array.isArray(res?.data) ? res.data : [];
  } catch {
    return [];
  }
}

/**
 * Der Schichtplan eines Tages fuer die Kachel: Eintraege, ob es ueberhaupt
 * Typen gibt, und die Namen der Plan-Besitzer. data.users kommt aus der
 * Mitgliederliste (#1207); auch Hauspersonal kann einen Plan haben, und seine
 * Zeile traegt wie auf der Dienstplan- und der Kalenderseite einen Namen.
 * Faellt nur das Verzeichnis aus, bleibt die Kachel stehen und nennt die
 * Mitglieder wie zuvor.
 */
async function loadScheduleSlice(day) {
  const [entriesRes, typesRes, peopleRes] = await Promise.all([
    api.get(`/schedule/entries?from=${day}&to=${day}`),
    api.get('/schedule/shift-types'),
    api.get('/auth/users').catch(() => ({ data: [] })),
  ]);
  return {
    entries: entriesRes.data?.entries ?? [],
    hasTypes: (typesRes.data ?? []).length > 0,
    people: peopleRes.data ?? [],
  };
}

export const __test = {
mergePhoneDisplayCfg, onboardingCardPlacement,
  usableOverviewMemo, overviewMemoKey, overviewSignature, watchOverviewWrites,  getOverviewMemo: () => overviewState.overviewMemo,
  setOverviewMemo: (memo) => { overviewState.overviewMemo = memo; },
  childDefaultFor, taskForOthersOnly, customizeLeaveAllowed, setCustomizeFabHidden, renderCalendarWidget, renderRewardsWidget, loadScheduleSlice, renderUrgentTasks, renderUpcomingEvents, buildTodayHighlights, buildTodayProgram, buildTodayCockpitModel, renderTodayCockpit, renderPinnedNotes, renderScheduleWidget, renderWasteWidget, renderPantryWidget, renderFamilyWidget, formatDueDate, normalizeVisibleMealTypes, renderTodayMeals, calendarEventRoute, eventOccurrenceDateKey, eventStartDate, renderWallSurface, renderWallWho, planWallWhoLines, fitWallWho, createWallFit, rebuildWall, shedWallProgram, WALL_WHO_LADDER, renderDashboardOverview, selectMetricTiles, METRIC_TILE_ORDER, PROGRAM_ROW_CAP, WALL_ROW_CAP, weatherToneKey, weatherMotionAttr, weatherTempBand, weatherSpanModel, weatherDayLabel, weatherTodayRange, renderWeatherWidget, renderWeatherUnavailable, weatherAvailableFrom, renderWallWeather, relativeDateLabel, listRowCap, calendarRowCap, calendarTileModel, tileSpanOf, renderDashboardSkeleton, rememberGridHint, carryTileSizes, watchTileSizes, createPendingIcons, openWidgetOptions, renderFab, widgetHeader, renderDashboardLayout, renderMetricTiles, renderGridHint, captureTileRects, playTileFlip, measureTileFlip, startTileFlip, playGridShift, arrangeChildren, placeBefore, focusTarget, nearestScrollDelta, tileDrawKey, dashboardTileRenderers, dashboardTileListed, renderWidgetBody, renderWidgetWrapper, familyManageHref, customizeHasChanges, focusKeyOf, captureRebuildFocus, restoreFocusAfterRebuild, shoppingSoleListRoute, todayMoreRoute, wireTodayMore, wireTodayOverdue, renderWidgetSizeMenu, renderNewPill, FAB_ACTIONS, FAB_NEW_BTN, NEW_SHEETS, wireNewMenu, initFab, rowsArriving, shownRowKeys, renderCustomizeFootnote, applyRowFill, gridHoleSuggestion, programRowsThatFit, PROGRAM_ROW_CAP_PHONE, createPhoneProgramFit, renderWidgetError, renderWidgetCustomizeControls, renderWidgetTileMenu, syncCustomizeControls, wireLinks, renderFastingWidget, renderNutritionWidget, renderWasteWidget, renderQuickLinks, renderShoppingLists };

// HIER STAND `wireFabAutoHide()` - der Speed-Dial wich beim Runterscrollen nach
// unten aus, damit er die „Alle"-Header-Links der Widgets nicht überdeckte
// (Critique P2). Diese Begründung ist entfallen, bevor der Mechanismus fiel:
// `--fab-safe-zone` verkürzt den Scrollport, sodass bei JEDEM Scrollstand nichts
// Bedienbares mehr unter dem FAB liegt - und seit der Speed-Dial ein `.page-fab`
// ist, gilt das auch hier.
//
// Übrig blieb dieselbe Mechanik, die `.page-fab--retracted` schon einmal gekostet
// hat (#634): ein Zustand an einer Klasse, den nur ein weiteres Scroll-Ereignis
// wieder abnahm. Ein einziges Abwärts-Delta ohne Nutzergeste - die iOS-
// Adressleiste, Scroll-Anchoring beim Nachladen eines Widgets - machte die
// Primäraktion unerreichbar.
//
// Die CSS-Seite davon hält test-frontend-audit.js als Regel fest: keine Regel,
// die `.page-fab` trifft, darf `opacity: 0` oder `pointer-events: none`
// schreiben - und seit der Dial eine `.page-fab-group` ist, trifft das auch ihn.

// Test-Tor fuer die Klarheits-Runde (test/test-dashboard-clarity.js): eigene
// Zeile statt Verlaengerung der langen `__test`-Liste oben, damit parallele
// Aenderungen an beiden nicht in derselben Zeile kollidieren.
Object.assign(__test, { renderUpcomingEvents, renderShoppingLists, renderShoppingTile, loadShoppingLists, loadPendingReminders, renderDashboardLayout, wireLinks });

// Test-Tor fuer die Uebersichts-Bugs vom 2026-09-29 (#1449, #1451-#1457).
Object.assign(__test, { renderBudgetWidget });
// Review p11: der Weg zum Anlegen-Blatt, wenn die Seite waehrenddessen geht.
Object.assign(__test, { openNewTarget });
// Review p11 (B4): wann eine Kachel im Anpassen-Modus neu gezeichnet und verdrahtet wird.
Object.assign(__test, { tileBodyChanged });
// Review p11 (B5): die Fasten-Kachel im Anpassen-Modus.
Object.assign(__test, { wireFastingWidget });

// Test-Tor fuer die Kalender-Auswahl der Kalender-Kachel (#2062).
Object.assign(__test, { loadCalendarSources });
Object.assign(__test, { renderCountdowns, renderHousekeepingWidget, renderCycleWidget, todayFingerprint });

// Test-Tor fuer die Zeitleiste (Critique 2026-10-26, Lauf 2): Verdrahtung,
// Minutentakt, Fahne und der Fokus ueber den Buehnenwechsel.
Object.assign(__test, { wireTodayTimeline, updateTodayTimelineNow, placeTodayTimelineFlag, todayFocusFallbacks });
// D3 (Lauf 2): das Bild als Tippziel auf dem Telefon.
Object.assign(__test, { renderTodayMiniTimeline, renderTodayPeek, todayPeekTarget, revealTodayPeekTarget });
// D6 (Lauf 2): die Gliederung unter der breiten Buehne gegen das Modell der Leiste.
Object.assign(__test, { buildTodayTimeline });
export { renderUpcomingBirthdays } from './tiles/dates.ts';
export { eventLinkOf, eventRowRemovedBy } from './links.ts';
export { maybeUpdateAutoLocation } from './weather.ts';
