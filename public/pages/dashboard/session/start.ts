/** The build of the overview in order: each phase returns STOP where the build ends early. */
import { STOP } from './types.ts';
import type { ConfirmModal, MountFirstSteps, OverviewSession } from './types.ts';
import { overviewState } from '../state.ts';
import { startLiveRefresh } from '/utils/live-refresh.ts';
import { createPageController } from '/utils/page-lifecycle.ts';
import { REPLAY_TOUR_MARK } from '/utils/account-storage.ts';
import { isWallActive, syncWallMode } from '/utils/wall-mode.ts';
import { overviewMemoKey, overviewSignature, staleOnReturn, usableOverviewMemo, watchOverviewWrites } from '../overview-memo.ts';
import { todayKey as householdToday } from '/shared/date.ts';
import { headHint, layoutHintQuery, rememberLayoutHint } from '/utils/dashboard-layout-hint.ts';
import { applyRowFill, drawnSpanOf, onPhoneStage, viewportKey } from '../tile-grid.ts';
import { setCountdownAvailability, setWeatherAvailability, weatherAvailable } from '../widgets.ts';
import { draw } from '../markup.ts';
import { getLocale, t } from '/i18n.js';
import { releaseWallMarker, renderWallSurface, wireWallExit } from '../wall/surface.ts';
import { renderDashboardSkeleton } from '../layout.ts';
import { initFab, renderFab, wireNewMenu } from '../fab.ts';
import { childDefaultFor, createPendingIcons, measurePhoneProgram } from '../today/program.ts';
import { mountZonePrompt } from '/utils/household-zone-hint.ts';
import { api } from '/api.js';
import { errorSentence } from '/utils/friendly-error.ts';
import { mountFirstSteps, startFirstSteps } from '/utils/first-steps.ts';
import { wireWallTimer } from '/components/wall-timer.ts';
import { announceDashboard } from '../rebuild.ts';
import { buildDefaultWidgetConfig, normalizeDashboardConfigWithExtensions } from '/utils/extension-widgets.ts';
import { dashboardQuery, dashboardQueryFiltersCounts, dashboardRequest } from '/utils/dashboard-widgets.ts';
import { loadPendingReminders, todayFingerprint } from './helpers.ts';
import { MEAL_ORDER, greeting, greetingPeriod, mastheadDateLabel, normalizeVisibleMealTypes } from '../format.ts';
import { primeMealTypeNames } from '/utils/meal-types.ts';
import { localizeEventLists } from '../events.ts';
import { mergePhoneDisplayCfg } from '../customize/controls.ts';
import { confirmModal } from '/components/modal/index.ts';
import { customizeHasChanges, customizeLeaveAllowed } from '../customize/overview.ts';
import { setLeaveGuard } from '/utils/leave-guard.ts';
import { createWallFit } from '../wall/program.ts';
import { findPageFab } from '/utils/fab.ts';
import { primeModuleCountsFrom } from '/shell/modules.ts';
import { navigate, replacePageFab, takeStartPreferences } from '/shell/navigation.ts';
import { showToast } from '/utils/toast-show.ts';
import { WALL_HEAL_MS, startClockTicker, updateClockWidget } from '../clock.ts';
import { updateTodayTimelineNow } from '../today/timeline.ts';
import { maybeUpdateAutoLocation } from '../weather.ts';
import { ONBOARDING_KEY, maybeHintCustomize, showOnboarding } from '../onboarding.ts';
import { createPhoneProgramFit } from '../today/cockpit.ts';
import { loadWallPeople } from '../wall/tick-off.ts';
import { html, nothing } from 'lit-html';

export function phase1(ses: OverviewSession): typeof STOP | void {
  overviewState.fabController?.abort();
  // Zwei Achsen, ein Controller (#976/#977): das Router-Signal faellt beim
  // Verlassen der Seite, der eigene Controller beim naechsten eigenen Aufbau.
  // Alles, was dieser Aufbau verdrahtet, haengt an `signal` - nicht am
  // Modul-Feld, sonst registrierte ein ueberholter Aufbau seine Timer am
  // Controller des neueren. Ein verspaeteter Neuaufbau nach dem Verlassen
  // zeichnet gar nichts mehr.
  if (ses.routeSignal?.aborted) return STOP;
  ses.controller = createPageController(ses.routeSignal);
  overviewState.fabController = ses.controller;
  ({ signal: ses.signal } = ses.controller);
  overviewState.viewer = ses.user ?? null;

  // Der Wand-Modus ist ein Zustand DIESER Seite, kein zweiter Ort: die Route,
  // die Daten, der stille Refresh und die Echo-Regel bleiben dieselben - nur
  // Massstab, Dichte und Bedienbarkeit aendern sich. Ob er laeuft, hat der
  // Router bereits an der Wurzel vermerkt (utils/wall-mode.ts).
  ses.wallMode = isWallActive();
  ses.wallPeople = [];
  // An admin can open customize mode directly for a paired display (#1833).
  const rawDisplayTarget = new URLSearchParams(globalThis.location?.search ?? '').get('display-overview');
  ses.displayTargetId = ses.user?.role === 'admin' && ses.user?.access_scope !== 'display' && !ses.wallMode
    && rawDisplayTarget && /^\d+$/.test(rawDisplayTarget)
    ? Number(rawDisplayTarget)
    : null;
  ses.displayTarget = null;

  // Ein frischer Stand von eben zeichnet sofort (`_overviewMemo`, oben) - dann
  // gibt es kein Skelett: der Inhalt steht, bevor der Browser ein Bild malt.
  watchOverviewWrites();
  ses.memo = ses.wallMode || ses.displayTargetId !== null ? null : usableOverviewMemo(overviewState.overviewMemo, {
    key: overviewMemoKey(ses.user),
    now: new Date(),
    today: householdToday(),
  });

  // Die zuletzt gezeichnete Hoehe des Kopfbands bei dieser Fenstergroesse.
  ses.head = ses.wallMode || ses.memo ? null : headHint(viewportKey());
  draw(ses.container, html`
    <div class="dashboard app-page app-page--dashboard${ses.wallMode ? ' dashboard--wall' : ''}" data-composition="dashboard">
      <h1 class="sr-only">${t('dashboard.title')}</h1>
      <div class="dashboard-shell" id="dashboard-shell">
        ${ses.wallMode ? renderWallSurface(null, null, { loading: true }) : ses.memo ? nothing : renderDashboardSkeleton(ses.user, { head: ses.head })}
      </div>
    </div>
    ${ses.wallMode ? nothing : renderFab()}
  `);
  if (!ses.wallMode && !ses.memo && globalThis.window?.matchMedia?.('(min-width: 768px)').matches) {
    // Das Skelett-Raster packt wie das echte (applyRowFill): gleiche Spalten,
    // gleiche Spannen. Erst ab zwei Spalten - einspaltig gibt es nichts zu
    // fuellen, und das Lesen kostete am Telefon ein Layout der ganzen Shell
    // vor dem ersten Bild (gemessen rund 50 ms bei 4x CPU).
    const skeletonGrid = ses.container.querySelector<HTMLElement>('#dashboard-shell > .dashboard__grid');
    if (skeletonGrid) applyRowFill(skeletonGrid);
  }
  // Das Plus des Speed-Dials steht im ERSTEN Bild, nicht erst mit den Daten
  // (DW-P2-5: eine violette Scheibe ohne Zeichen, solange das Skelett stand).
  createPendingIcons(ses.container.querySelector('#fab-group'));

  // Der Zonen-Hinweis fuer Bestandshaushalte (#1607): ein Admin, dessen Browser
  // in einer anderen Zone steht, als der Haushalt ohne eigene Einstellung
  // rechnet, wird hier einmal gefragt. HIER und nicht nach den Daten: der Stand
  // dazu liegt seit dem Anmelden vor (shell/router/session-sync.ts), die Zeile steht also schon
  // neben dem Skelett. Sie haengt neben `.dashboard-shell`, nicht darin - die
  // Shell wird mit den Daten neu gefuellt.
  mountZonePrompt(ses.container.querySelector('.dashboard'), {
    user: ses.user, t, api, wall: ses.wallMode,
    before: ses.container.querySelector('#dashboard-shell'),
    toast: (message, type) => showToast(message, type),
    sentence: (error) => errorSentence(error, 'settings.preferenceSaveFailed'),
  });
  // ERSTE SCHRITTE (R23 D14): nach dem Rundgang drei Wege - Familie, Module,
  // Region - an derselben Stelle wie der Zonen-Hinweis, vom ersten Bild an
  // (utils/first-steps.ts). Den Haken der Mitglieder setzt das Laden.
  ses.mountSteps = () => (mountFirstSteps as MountFirstSteps)(ses.container.querySelector('.dashboard'), {
    user: ses.user, t, wall: ses.wallMode,
    before: ses.container.querySelector('#dashboard-shell'),
    navigate: (path: string) => navigate(path),
  });
  ses.firstSteps = ses.mountSteps();

  // Ein Neuaufbau AUS DER SEITE HERAUS laeuft nicht durch renderPage() im
  // Router, und damit an dessen FAB-Wechsel vorbei (#634): den alten Knopf aus
  // der Shell-Ebene raeumen, den neuen aus dem Container dorthin heben. Der
  // synchrone Teil von render() hat den Speed-Dial schon gelegt - oder, auf der
  // Wand, keinen. Ohne diesen Schritt stand beim Betreten der alte Knopf auf der
  // Wand und nach dem Verlassen der neue ohne Plus im Scrollport (#1588).
  ses.rerender = () => {
    const done = ses.render(ses.container, { user: ses.user, signal: ses.routeSignal });
    replacePageFab();
    return done;
  };
  // Steht keine Wand mehr (Ausstieg, Einstellungen), gehoert der Marker nicht
  // mehr ihr - sonst kostete die naechste Zurueck-Geste einen Tipp ins Leere.
  if (!ses.wallMode) releaseWallMarker();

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
  if (ses.wallMode) {
    wireWallTimer(ses.container.querySelector<HTMLElement>('.wall')!, ses.rerender, ses.signal, { announce: announceDashboard });
    // Der Ausstieg gehoert zur selben Sorte: er haengt an nichts, was geladen
    // wird. Einmal verdrahtet, ueber den Container - er ueberlebt das zweite
    // Rendern und braucht keinen zweiten Aufruf.
    wireWallExit(ses.container, ses.rerender, ses.signal);
  }

  ses.data = { upcomingEvents: [], urgentTasks: [], todayMeals: [], pinnedNotes: [], shoppingLists: [], birthdays: [], countdowns: [], users: [], budget: {}, rewards: {}, health: {}, housekeeping: {} };
  // Ein Stand von vorhin darf keine Kachel versprechen: erst nach dem Laden
  // wieder wahr (siehe die Notiz an `countdownAvailable`).
  setCountdownAvailability([]);
  setWeatherAvailability(null, null);
  ses.weather = null;
  ses.weatherPrefs = null;
  ses.weatherAutoLocate = false;
  ses.widgetConfig = buildDefaultWidgetConfig();
  ses.savedWidgetConfig = buildDefaultWidgetConfig();
  // Das Kopfband „Heute auf einen Blick" ist kein Rasterkachel, folgt aber
  // derselben Anpassen-Grammatik wie die Widgets: ausblenden am Block, zurueck
  // ueber die Chip-Leiste, und es faehrt in denselben Speicher-, Abbruch- und
  // Ruecknahme-Zyklus mit (#740). Persoenlich wie `dashboard_widgets` (#585):
  // beide liegen im selben PUT, und ein haushaltweites Kopfband neben einer
  // persoenlichen Anordnung hiesse, dass ein Ausblenden je nach Element mal
  // mich und mal alle traefe.
  ses.glanceVisible = true;
  ses.savedGlanceVisible = true;
  // Folge ich der Vorgabe des Haushalts, habe ich nichts Eigenes gespeichert -
  // dann gibt es auch nichts zurueckzusetzen (#827).
  ses.followsDefault = true;
  // Telefonansicht (#2109): eigene Reihenfolge, null heisst "wie Desktop".
  // desktopWidgetConfig ist nur waehrend des Telefon-Anpassens gesetzt.
  ses.phoneWidgetConfig = null;
  ses.savedPhoneWidgetConfig = null;
  ses.desktopWidgetConfig = null;
  ses.followsPhoneDefault = true;
  // Blieb `/preferences` aus, steht die Vorgabe da, ohne dass jemand sie gewaehlt
  // hat: sie darf weder gespeichert noch fuer den Rueckweg gemerkt werden (#3599).
  ses.arrangementUnknown = false;
  ses.takeArrangement = (prefs) => {
    ses.followsDefault = prefs?.dashboard_follows_default !== false;
    ses.widgetConfig = childDefaultFor(
      normalizeDashboardConfigWithExtensions(prefs?.dashboard_widgets ?? buildDefaultWidgetConfig()),
      ses.user,
      ses.followsDefault,
    );
    ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
    ses.glanceVisible = prefs?.dashboard_today_glance !== false;
    ses.savedGlanceVisible = ses.glanceVisible;
    // Telefonansicht (#2109): eigene Anordnung laden, null bleibt null ("folgt Desktop").
    if (Array.isArray(prefs?.dashboard_widgets_phone)) {
      ses.phoneWidgetConfig = normalizeDashboardConfigWithExtensions(prefs.dashboard_widgets_phone);
      ses.savedPhoneWidgetConfig = ses.phoneWidgetConfig.map((w) => ({ ...w }));
      ses.followsPhoneDefault = false;
    }
  };
  ses.canPublish = ses.user?.role === 'admin';
  // Die Wand fragt die Haushaltsfassung der Uebersicht ab (#1817,
  // `dashboardRequest`). JEDER Abruf dieser Seite geht hier durch - auch der
  // stille Refresh, sonst stuende nach einer Viertelstunde wieder die
  // persoenliche Fassung an der Wand. Die faelligen Erinnerungen ebenso
  // (`loadPendingReminders`): sie sind die zweite Antwort, die davon abhaengt,
  // wer fragt.
  ses.overviewRequest = (query) => dashboardRequest(query, { wall: ses.wallMode });
  ses.isCustomizing = false;

  // What another device changes (#2994), on the wall too. Waits until the
  // surface stands (phase3 sets `refreshInFlight`).
  startLiveRefresh({
    areas: ['tasks', 'calendar', 'rewards'],
    signal: ses.signal,
    isBusy: () => ses.refreshInFlight === undefined || ses.isCustomizing,
    refresh: (interrupted) => ses.refreshDashboardData({ onlyIfChanged: true, interrupted }),
  });
}

export async function phase2(ses: OverviewSession): Promise<typeof STOP | void> {
  ses.screensaverEnabled = false;
  ses.currency = 'EUR';
  ses.visibleMealTypes = MEAL_ORDER;
  ses.loadFailed = false;
  ses.loadErrorStatus = null;
  // Zeitpunkt des letzten geglueckten Datenstands - der Anker im Masthead (A8).
  // Bleibt `null`, solange nichts geladen wurde: eine Uhrzeit ohne Daten
  // dahinter waere die falscheste aller Angaben.
  ses.lastLoadedAt = null;
  // Zeit und Haushaltstag des letzten VOLLEN Stands - die Rueckkehr in den
  // Tab vergleicht sie. Gemerkt wird der Tag VOR der Anfrage: der Server legt
  // ihn beim Eingang fest, und eine Antwort, die erst nach Mitternacht
  // ankommt, zeigt noch den alten Tag. Ein Teilstand (`partial`, der
  // Filterwechsel) reicht Erinnerungen und Dienstplan vom alten Stand weiter
  // und zaehlt deshalb nicht als frisch.
  ses.freshAt = null;
  ses.freshDay = null;
  ses.markLoaded = (day, { partial = false } = {}) => { ses.lastLoadedAt = new Date(); if (!partial) { ses.freshAt = ses.lastLoadedAt; ses.freshDay = day; } };
  try {
    const requestDay = householdToday();
    // Aus dem gemerkten Stand dieselben vier Antworten - samt der Slices, die
    // er schon traegt (die ensure*-Aufrufe unten fragen dann nichts; die
    // stille Nachfrage danach holt sie neu, siehe refreshDashboardData).
    const [dashRes, weatherRes, prefsRes, remindersRes, wallPeople, displayTargetRes] = ses.memo
      ? [ses.memo.data, ses.memo.weatherRes, { data: ses.memo.prefs }, ses.memo.data.pendingReminders, null, null]
      : await Promise.all([
        api.get(ses.overviewRequest(layoutHintQuery('/dashboard'))),
        api.get(`/weather?lang=${encodeURIComponent(getLocale())}`).catch(() => ({ data: null })),
        // Beim Start hat der Router dieselbe Antwort schon unterwegs und reicht
        // sie herein (utils/start-handoff.ts) - sonst zwei `/preferences` je
        // Kaltstart. Danach gibt es nichts mehr abzuholen, und die Seite fragt selbst.
        (takeStartPreferences() ?? api.get('/preferences')).catch(() => { ses.arrangementUnknown = true; return { data: {} }; }),
        loadPendingReminders(ses.overviewRequest),
        ses.wallMode ? loadWallPeople(ses.user) : null,
        ses.displayTargetId !== null
          ? api.get(`/displays/${ses.displayTargetId}/overview`).catch((err) => ({ error: err }))
          : null,
      ]);
    // Ueberholt oder verlassen, waehrend die Antworten unterwegs waren (#977):
    // dieser Aufbau gehoert niemandem mehr und faesst die Flaeche nicht an.
    if (ses.signal.aborted) return STOP;
    // Der Offline-Abzug des Service Workers (sw.js) kennt nicht jedes Feld, die
    // Telefon-Anordnung fehlt ihm: er zeigt, aber er gilt nicht als gelesen.
    if (prefsRes?.offlineSnapshot) ses.arrangementUnknown = true;
    primeMealTypeNames(prefsRes?.data);
    ses.data         = dashRes;
    ses.wallPeople   = wallPeople ?? [];
    ses.firstSteps.update(Array.isArray(ses.data?.users) ? ses.data.users.length : null);
    /* Die Zahlen an den Nav-Zielen und Modulkacheln kommen aus derselben
     * Antwort (#868). Sie hier hereinzureichen spart die zweite Aggregation,
     * die der Shell-Aufbau sonst beim Anmelden anstiess - `layoutHintQuery`
     * schraenkt sie allerdings ein, und eine eingeschraenkte Zahl ist eine
     * andere Zahl, also nimmt der Speicher sie nur ungefiltert an. Die Stufe
     * der Kalender-Kachel (`events_limit`, #1680) ist kein Filter: sie aendert
     * keine Zahl, und mit ihr als „gefiltert" holte der Router die Antwort bei
     * jedem Kaltstart ein zweites Mal (`dashboardQueryFiltersCounts`). */
    if (!ses.memo) primeModuleCountsFrom(dashRes, {
      filtered: dashboardQueryFiltersCounts(ses.overviewRequest(layoutHintQuery('/dashboard'))),
    });
    // Geburtstags-Termine tragen serverseitig einen sprachneutralen Titel
    // („Birthday: <Name>"); anhand von birthday_name in die aktive Sprache
    // übersetzen (Issue #524). Ein gemerkter Stand ist schon uebersetzt.
    if (!ses.memo) localizeEventLists(ses.data);
    setCountdownAvailability(ses.data?.countdowns);
    ses.weather      = weatherRes.data ?? null;
    ses.weatherPrefs = prefsRes.data ?? null;
    setWeatherAvailability(weatherRes, ses.weatherPrefs);
    ses.weatherAutoLocate = Boolean(prefsRes.data?.weather_user?.auto_locate ?? prefsRes.data?.weather_auto_locate);
    if (displayTargetRes && 'data' in displayTargetRes && displayTargetRes.data) {
      const target = displayTargetRes.data;
      ses.displayTarget = { id: target.id, name: target.display_name, permissions: target.permissions };
      ses.followsDefault = target.dashboard_follows_default !== false;
      // "Assigned to me" has no meaning on a display (nobody is assigned to it), and here it
      // would narrow the preview to the admin's own appointments.
      ses.widgetConfig = normalizeDashboardConfigWithExtensions(target.dashboard_widgets ?? buildDefaultWidgetConfig())
        .map((w) => {
          if (w.id !== 'calendar' || w.options?.scope !== 'mine') return w;
          const { scope: _scope, ...options } = w.options;
          return { ...w, options };
        });
      ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
      ses.glanceVisible = target.dashboard_today_glance !== false;
      ses.savedGlanceVisible = ses.glanceVisible;
      ses.canPublish = false;
    } else {
      if (displayTargetRes && 'error' in displayTargetRes) {
        showToast(errorSentence(displayTargetRes.error), 'danger');
        ses.displayTargetId = null;
        globalThis.history?.replaceState?.(null, '', '/');
      }
      ses.takeArrangement(prefsRes.data);
    }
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
    if (!ses.memo && dashboardQuery(ses.widgetConfig) !== layoutHintQuery('/dashboard')) {
      try {
        const filtered = await api.get(ses.overviewRequest(dashboardQuery(ses.widgetConfig)));
        if (ses.signal.aborted) return STOP;
        localizeEventLists(filtered);
        ses.data = filtered;
        setCountdownAvailability(ses.data?.countdowns);
      } catch { /* die ungefilterte Antwort steht bereits - lieber mehr als nichts */ }
    }
    ses.data.pendingReminders = remindersRes;
    // Das Skelett des NAECHSTEN Aufrufs lernt hier seine Kachelform.
    // Auf dem Telefon mit eigener Anordnung die Telefon-Kacheln merken (#2109),
    // damit das Skelett den Phone-Aufriss voraussagt statt den Desktop-Aufriss.
    if (!ses.displayTarget) {
      if (ses.phoneWidgetConfig !== null && onPhoneStage()) {
        rememberLayoutHint(
          mergePhoneDisplayCfg(ses.widgetConfig, ses.phoneWidgetConfig),
          dashboardQuery(ses.widgetConfig),
          drawnSpanOf,
        );
      } else {
        rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
      }
    }
    ses.screensaverEnabled = Boolean(prefsRes.data?.screensaver_enabled);
    ses.currency     = prefsRes.data?.currency ?? 'EUR';
    ses.visibleMealTypes = normalizeVisibleMealTypes(prefsRes.data?.visible_meal_types);
    // Ein gemerkter Stand behaelt seine Zeit: er ist nicht frischer, weil er
    // noch einmal gezeichnet wird.
    if (ses.memo) {
      ses.lastLoadedAt = ses.memo.lastLoadedAt;
      ses.freshAt = ses.memo.at;
      ses.freshDay = ses.memo.day;
    } else {
      ses.markLoaded(requestDay);
    }
  } catch (err) {
    console.error('[Dashboard] Ladefehler:', err, 'Status:', (err as { status?: number }).status ?? 'network');
    ses.loadFailed = true;
    ses.loadErrorStatus = Number.isFinite((err as { status?: number } | undefined)?.status) ? (err as { status: number }).status : null;
  }

  // Nur wenn die opt-in-Kachel sichtbar ist — die Mehrheit ohne aktivierte Kachel
  // löst keinen Request aus. Auf dem Telefon zählt die eigene Anordnung (#2109).
  ses.phoneVisibleIds = new Set((ses.phoneWidgetConfig ?? []).filter((w) => w.visible).map((w) => w.id));
  if (!ses.loadFailed && (ses.widgetConfig.some((w) => w.id === 'cycle' && w.visible) || ses.phoneVisibleIds.has('cycle'))) {
    await ses.ensureCycleSlice();
  }
  if (!ses.loadFailed && (ses.widgetConfig.some((w) => w.id === 'schedule' && w.visible) || ses.phoneVisibleIds.has('schedule'))) {
    await ses.ensureScheduleSlice();
  }
  if (!ses.loadFailed && (ses.widgetConfig.some((w) => w.id === 'waste' && w.visible) || ses.phoneVisibleIds.has('waste'))) {
    await ses.ensureWasteSlice();
  }
  // Auch die Nachlade-Runden koennen von einem Verlassen oder Neuaufbau
  // ueberholt worden sein (#977).
  if (ses.signal.aborted) return STOP;

  // Den vollen Stand fuer den Rueckweg merken (`_overviewMemo`, oben): mit den
  // Slices, damit ein Aufbau daraus nichts mehr fragen muss.
  ses.rememberOverview = () => {
    // A page that was left writes nothing: a late answer would replace what was remembered since (#3701).
    if (ses.signal.aborted || ses.wallMode || ses.displayTarget || ses.loadFailed || ses.arrangementUnknown || !ses.freshAt) return;
    overviewState.overviewMemo = {
      key: overviewMemoKey(ses.user),
      at: ses.freshAt,
      day: ses.freshDay!,
      lastLoadedAt: ses.lastLoadedAt,
      data: ses.data,
      weatherRes: { data: ses.weather },
      prefs: ses.weatherPrefs,
    };
  };
  ses.rememberOverview();
}

export function phase3(ses: OverviewSession): typeof STOP | void {

  /* ABBRECHEN FRAGT, SOBALD ES ETWAS ZU VERLIEREN GIBT (Re-Critique
   * 2026-09-27, A7 P2-5). Ein Fehlgriff neben „Speichern" warf die ganze
   * Anordnung wortlos weg. Ohne Aenderung bleibt der Ausgang ein Tipp - eine
   * Rueckfrage ohne Folge waere nur Reibung. Nach dem Verwerfen steht der Fokus
   * wieder auf „Anpassen", wie nach jedem Moduswechsel. */
  // Die eine Rueckfrage fuer Abbrechen UND Verlassen.
  ses.confirmDiscardCustomize = () => (confirmModal as ConfirmModal)(t('modal.unsavedChanges'), {
    danger: true,
    confirmLabel: t('modal.discardChanges'),
    detail: t('dashboard.customizeDiscardDetail'),
  });

  // Verlassen-Schutz, solange angepasst wird (siehe customizeLeaveAllowed).
  // Beim Verlassen wird nicht neu gezeichnet - die Seite geht ohnehin; nur der
  // Modus endet, damit ein spaeter Neuaufbau nicht im Anpassen landet.
  ses.releaseLeaveGuard = null;
  ses.syncLeaveGuard = () => {
    if (ses.isCustomizing && !ses.releaseLeaveGuard) {
      ses.releaseLeaveGuard = setLeaveGuard(() => customizeLeaveAllowed({
        customizing: () => ses.isCustomizing,
        changed: () => customizeHasChanges({ widgetConfig: ses.widgetConfig, savedWidgetConfig: ses.savedWidgetConfig, glanceVisible: ses.glanceVisible, savedGlanceVisible: ses.savedGlanceVisible }),
        askDiscard: ses.confirmDiscardCustomize,
        discard: () => {
          ses.widgetConfig = ses.savedWidgetConfig.map((w) => ({ ...w }));
          ses.glanceVisible = ses.savedGlanceVisible;
          ses.isCustomizing = false;
          ses.syncLeaveGuard();
        },
      }));
    } else if (!ses.isCustomizing && ses.releaseLeaveGuard) {
      ses.releaseLeaveGuard();
      ses.releaseLeaveGuard = null;
    }
  };
  ses.signal.addEventListener('abort', () => { ses.releaseLeaveGuard?.(); ses.releaseLeaveGuard = null; }, { once: true });

  // Beobachtet im Bearbeiten-Modus die Spaltenzahl des Rasters: ein Loch, das
  // bei drei Spalten bleibt, gibt es bei zwei vielleicht nicht - und umgekehrt.
  ses.gridHintObserver = null;
  ses.signal.addEventListener('abort', () => ses.gridHintObserver?.disconnect(), { once: true });
  // Und im Normalmodus dieselbe Beobachtung fuer das Wachstum in den
  // Zeilenrest: Spaltenzahl und Kachelzahl (Erweiterungs-Widgets haengen sich
  // spaeter ein) entscheiden, wer waechst. Die Hoehe allein nicht - sonst
  // loeste das eigene Wachstum die naechste Runde aus.
  ses.rowFillObserver = null;
  ses.signal.addEventListener('abort', () => ses.rowFillObserver?.disconnect(), { once: true });

  ses.tileSizeObserver = null;
  ses.headSizeObserver = null;
  ses.signal.addEventListener('abort', () => { ses.tileSizeObserver?.disconnect(); ses.headSizeObserver?.disconnect(); }, { once: true });

  // Der juengste nachgereichte Hinweis gewinnt - eine schnelle zweite Geste
  // ueberholt den der ersten.
  ses.pendingHint = 0;

  // Die Verdrahtung des Anpassen-Modus haengt an Raster und Flaeche, die eine
  // Geste ueberleben (patchCustomize): einmal je Aufbau, nicht je Knopf.
  ses.editWiring = null;
  ses.signal.addEventListener('abort', () => ses.editWiring?.abort(), { once: true });

  ses.disposeNoteCategories = () => {};
  ses.disposeFastingClock = () => {};
  // Fokus-Nachfolger, den eine Geste fuer den naechsten Neuaufbau vormerkt
  // (Selektoren, der erste Treffer gewinnt), und der Modus des letzten Aufbaus -
  // null, solange noch keiner lief.
  ses.focusAfterRebuild = null;
  ses.renderedCustomizing = null;
  ses.signal.addEventListener('abort', () => ses.disposeFastingClock(), { once: true });
  ses.signal.addEventListener('abort', () => ses.disposeNoteCategories(), { once: true });
  // Das Einpassen der Wand auf Aufbau und Fenstergroesse (#1817).
  ses.wallFit = createWallFit(window, ses.signal);
  // Das Heute-Blatt folgt Drehung und Fensterhoehe (createPhoneProgramFit).
  createPhoneProgramFit(window, ses.signal, (crossed) => {
    if (ses.signal.aborted || ses.wallMode || ses.loadFailed || ses.isCustomizing) return;
    if (crossed || measurePhoneProgram(ses.container.querySelector('#dashboard-shell'))) ses.rebuildDashboard(ses.widgetConfig);
  });
  ses.refreshAfterSheet = async () => { await ses.refreshDashboardData(); };
  // Die Lage vor dem Ausklappen gehender Zeilen, fuer den naechsten Aufbau.
  ses.quietScrollTop = null;
  /** Das Markup der Flaeche aus dem aktuellen Stand - fuer den Aufbau und fuer
   *  den Blick voraus, welche Zeilen der stille Abgleich mitnimmt. */
  // Die Kacheln des letzten Aufbaus, so wie sie im Raster stehen.
  ses.drawnTiles = [];
  // Und ihr Markup samt dem des Heute-Blatts: was eine Anpassen-Geste davon
  // unveraendert laesst, zeichnet sie nicht neu (patchCustomize).
  ses.drawnBodies = new Map();
  ses.drawnCockpit = nothing;
  ses.drawnVisibility = '';

  if (ses.displayTarget && !ses.loadFailed) ses.isCustomizing = true;
  ses.rebuildDashboard(ses.widgetConfig);

  if (ses.wallMode || ses.loadFailed) {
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
    initFab(ses.signal, { user: ses.user, refresh: ses.refreshAfterSheet });
    wireNewMenu(ses.container, ses.signal, { user: ses.user, refresh: ses.refreshAfterSheet });
  }

  // SELBSTHEILUNG STATT RETRY-KNOPF. Am Wandtablet drueckt niemand auf
  // „erneut versuchen" - die Flaeche muss sich selbst wieder einfangen. Der
  // Takt ist kuerzer als der stille Refresh: 15 Minuten Fehlerbild waeren an
  // der Wand eine Viertelstunde Falschauskunft.
  if (ses.wallMode && ses.loadFailed) {
    const healTimerId = setTimeout(ses.rerender, WALL_HEAL_MS);
    ses.signal.addEventListener('abort', () => clearTimeout(healTimerId));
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
  ses.refreshInFlight = null;
  ses.refreshAgain = false;
}

export function phase4(ses: OverviewSession): typeof STOP | void {
  ses.refreshTimerId = setInterval(() => {
    if (!document.hidden) ses.refreshDashboardData();
  }, 15 * 60 * 1000);
  ses.signal.addEventListener('abort', () => clearInterval(ses.refreshTimerId));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    const titleEl = ses.container.querySelector('.dashboard-overview__title');
    if (titleEl) {
      titleEl.textContent = greeting(ses.user!.display_name);
      // Gradient-Periode mit-resyncen: sonst aktualisieren sich über Mittag/18 Uhr
      // die Worte, aber der Tageszeit-Gradient bliebe auf dem alten Fenster stehen.
      titleEl.classList.remove(
        'dashboard-overview__title--morning',
        'dashboard-overview__title--day',
        'dashboard-overview__title--evening',
      );
      titleEl.classList.add(`dashboard-overview__title--${greetingPeriod()}`);
    }
    const dateEl  = ses.container.querySelector('.dashboard-overview__date');
    if (dateEl)  dateEl.textContent = mastheadDateLabel();
    // Hintergrund-Tabs bekommen gedrosselte Timer: die Uhr könnte beim
    // Zurückkehren Minuten nachhängen und muss sofort nachziehen (#651).
    updateClockWidget(ses.container);
    // Inhalte ziehen nach, nicht nur Gruß/Datum/Uhr (Paket 2) - aber nur ein
    // alter Stand (staleOnReturn, oben).
    if (staleOnReturn({ loadedAt: ses.freshAt, loadedDay: ses.freshDay }, { now: new Date(), today: householdToday() })) ses.refreshDashboardData();
  }, { signal: ses.signal });

  // Aus dem gemerkten Stand gezeichnet: still nachfragen, und nur neu bauen,
  // wenn sich etwas geaendert hat (ein anderes Geraet, ein anderes Mitglied).
  if (ses.memo) ses.refreshDashboardData({ onlyIfChanged: true });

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
  ses.dayFingerprint = todayFingerprint(ses.data, ses.widgetConfig);
  ses.followDayBoundaries = () => {
    if (ses.loadFailed || ses.isCustomizing) return;
    const next = todayFingerprint(ses.data, ses.widgetConfig);
    if (next === ses.dayFingerprint) return;
    ses.dayFingerprint = next;
    ses.rebuildDashboard(ses.widgetConfig);
  };
  startClockTicker(ses.container, ses.signal, () => {
    if (ses.wallMode) syncWallMode(location.pathname);
    ses.followDayBoundaries();
    updateTodayTimelineNow(ses.container);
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
          autoLocateEnabled: ses.weatherAutoLocate,
          geolocation: navigator.geolocation,
          putPreferences: (body) => api.put('/preferences', body),
        });
        const res = await api.get(`/weather?lang=${encodeURIComponent(getLocale())}`).catch(() => ({ data: null }));
        if (ses.signal.aborted) return;
        // GLEICHE ANTWORT, KEIN NEUAUFBAU (DW-P3-13): der Takt baute alle 30
        // Minuten die ganze Flaeche neu, auch wenn der Anbieter dasselbe
        // sagte - anders als der stille Abgleich mit `onlyIfChanged`. Der Tag
        // gehoert zum Abdruck: um Mitternacht rueckt die Heute-Marke der Vorschau.
        const shown = overviewSignature({ weather: ses.weather, available: weatherAvailable, day: householdToday() });
        ses.weather = res.data ?? null;
        setWeatherAvailability(res, ses.weatherPrefs);
        if (overviewSignature({ weather: ses.weather, available: weatherAvailable, day: householdToday() }) === shown) return;
        ses.rebuildDashboard(ses.widgetConfig);
      } catch { /* Hintergrund-Timer: bewusst still — der Nutzer hat nichts
                   angestoßen, ein Toast alle 30 Min wäre reiner Lärm. */ }
    };
    const timerId = setInterval(doAutoRefresh, 30 * 60 * 1000);
    ses.signal.addEventListener('abort', () => clearInterval(timerId));
    if (ses.weatherAutoLocate) doAutoRefresh();
  }

  // Weder Onboarding noch Anpassen-Hinweis im Wand-Modus: beide sprechen auf
  // Arm-Laenge ueber Bedienung, die es dort nicht gibt. Der Onboarding-Merker
  // bleibt bewusst ungesetzt - wer die Wand wieder verlaesst, bekommt seine
  // Einfuehrung dann, wenn sie ihm etwas nuetzt.
  if (ses.wallMode || ses.displayTarget) return STOP;

  // Das Konto entscheidet (onboarding_pending aus /auth/me), nicht mehr allein
  // das Geraet - sonst zeigt ein neues Geraet oder ein privates Fenster den
  // Rundgang erneut, obwohl das Konto ihn schon gesehen hat. Der lokale
  // Schluessel bleibt eine ZUSAETZLICHE Bedingung statt zu entfallen: er ist
  // der Weg, mit dem Test-Faelle (document-guards-harness.js) den Dialog
  // gezielt unterdruecken, ohne einen Testnutzer am Server zu markieren.
  // Aus der Hilfe gewuenscht (shell/router/shortcuts.ts, "Rundgang ansehen", R23 S10): einmal,
  // unabhaengig vom Merker am Konto.
  ses.replayTour = false;
  try { ses.replayTour = sessionStorage.getItem(REPLAY_TOUR_MARK) === '1'; sessionStorage.removeItem(REPLAY_TOUR_MARK); } catch { /* ohne Speicher kein Rundgang */ }
  if (ses.replayTour || (ses.user?.onboarding_pending && !localStorage.getItem(ONBOARDING_KEY))) {
    setTimeout(() => showOnboarding(ses.container, () => {
      // Nach dem Rundgang keine Sackgasse (R23 D14): die Karte beginnt jetzt -
      // nicht nach einer Wiederholung aus der Hilfe (der Haushalt laeuft schon).
      if (!ses.replayTour) startFirstSteps();
      ses.firstSteps = ses.mountSteps();
      ses.firstSteps.update(Array.isArray(ses.data?.users) ? ses.data.users.length : null);
      maybeHintCustomize(ses.container);
    }), 400);
  } else {
    maybeHintCustomize(ses.container);
  }
}
