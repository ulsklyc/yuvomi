import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { todayKey } from '/shared/date.ts';
import { createPageFab } from '/utils/fab.ts';
import { mountLoadError } from '/utils/empty-state.ts';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { scheduleViewFromPath, scheduleRouteForView } from '/utils/schedule-tabs.ts';
import { scheduleMod, scheduleHooks } from './state.ts';
import { monthKey } from './model.ts';
import { readOnly } from './access.ts';
import { visibleQuickstartTemplates } from './presets.ts';
import { load, refreshOverview } from './data.ts';
import { shiftTypeListHtml, emptyShiftTypesState, customFieldsSection } from './views/shift-types.ts';
import { planningNeedsShiftTypes, planningPanel } from './views/planning.ts';
import { renderStatistics } from './views/statistics.ts';
import { renderOverview, renderOverviewNav, wireOverviewScroll, alignOverviewToNow } from './views/overview.ts';
import { renderTodayCard, updateScheduleFab, scheduleHeadHtml, navigateToView, renderShell, activateView } from './views/shell.ts';
import { action } from './actions.ts';
import type { ScheduleModuleState } from './types.ts';

/**
 * Der Reiter "Schichtarten": die Liste, der leise Schnellstart darunter und
 * die eigenen Felder.
 */
function shiftsPanel(locked: boolean): Markup {
  // Der Quickstart bleibt erreichbar, auch nachdem der erste Typ existiert -
  // ein Haushalt kann durchaus "Arbeit" fuer ein Mitglied und spaeter
  // "Schule" fuer ein anderes brauchen, nicht nur beim allerersten Typ.
  // DER TITEL WIEDERHOLTE DEN REITER (Critique R21, a3): unter "Schichtarten"
  // stand "Schichtarten". Er bleibt die Ueberschrift des Abschnitts im Baum
  // (neben "Eigene Felder"), sichtbar sagt es der aktive Reiter.
  // App-weite UX-Durchsicht 2026-09-12 (Batch 4): `.segmented` bildet eine
  // Auswahl aus sich GEGENSEITIG AUSSCHLIESSENDEN Zustaenden ab (Statistik-
  // Zeitraum, Woche/Tag im Uebersicht-Tab, Muster/Ersetzen/Extra im
  // Anlege-Formular) - hier stand es fuer drei EINMALIGE AKTIONEN
  // (Vorlage anlegen), die sich weder gegenseitig ausschliessen noch
  // einen "aktiven" Zustand kennen (keins traegt je `is-active`/
  // `aria-pressed`, es gab nie einen zu markierenden Ist-Zustand). Plain
  // Buttons wie in emptyShiftTypesState() (derselbe Sparkles-Weg im
  // Leerzustand) statt des Umschalter-Aussehens; die Haushalts-Vorlagen-
  // Filterung (visibleQuickstartTemplates()) bleibt unveraendert.
  //
  // R20 (Re-Critique 2026-10-17 a3 P3): DER SCHNELLSTART STEHT UNTER DER
  // LISTE, NICHT IM KOPF. Neben dem Titel waren die drei Knoepfe das
  // Lauteste der Seite, auch wenn der Haushalt laengst seine Schichtarten
  // hat. Im Leerzustand bleiben sie die Hauptaktion; danach stehen sie als
  // leise Zeile "Schnellstart: Arbeit · Schule · Universitaet" am Ende -
  // erreichbar fuer die zweite Vorlage, ohne den Blick zu ziehen.
  // R24 (Critique G1-Schichtplan-P3-2): der Schnellstart SAGT, was er tut -
  // „Typische Schichtarten anlegen:" vor den Vorlagen -, und die Vorlagen
  // sind kleine Sekundaerknoepfe wie die Vorlagen der Entsorgung, nicht
  // Funkel-Geisterlinks, die mobil mit 56px Luecke umbrachen.
  const quickstart = !locked && scheduleMod.state.types.length && visibleQuickstartTemplates().length
    ? html`<div class="schedule-quickstart-actions schedule-quickstart-actions--more" role="group" aria-labelledby="schedule-quickstart-label"><span class="schedule-quickstart-actions__label u-meta" id="schedule-quickstart-label">${t('schedule.quickStartShiftTypes')}</span>${visibleQuickstartTemplates().map(([template, key]) => html`<button type="button" class="btn btn--secondary btn--sm" data-action="quick-start-shifts" data-template="${template}"><i data-lucide="sparkles" aria-hidden="true"></i>${t(key)}</button>`)}</div>`
    : nothing;
  return html`<section class="schedule-library schedule-library--shifts"><div class="schedule-library__head"><h2 class="u-section-title sr-only">${t('schedule.shiftTypes')}</h2></div>${scheduleMod.state.types.length ? shiftTypeListHtml() : emptyShiftTypesState()}${quickstart}</section>${customFieldsSection()}`;
}

function renderPage() {
  // JEDER REITER SCROLLT IN SEINEM EIGENEN PORT (R24 S7b, Bauart der
  // Kalender-Woche): die Seite ist gedeckelt, `.schedule-content` bzw. das
  // Raster der Uebersicht tragen die Rolle `.page-scrollport`. Ein Neubau
  // ersetzt den Port, und der Fokus faellt dabei auf <body> - derselbe Reiter
  // neu gezeichnet (Statistik-Felder, Blaettern, Personenwahl) behaelt deshalb
  // seinen Stand, senkrecht und waagerecht. Ein ANDERER Reiter beginnt oben
  // (R23, Critique G1 P2); die Uebersicht stellt sich danach selbst auf die
  // laufende Stunde. Der Kopf klappt dabei nicht um: ein Reiterwechsel ist
  // keine Geste (die Kopf-Mechanik der Shell urteilt nur ueber Nutzer-Scrolls).
  const sameView = scheduleMod.renderedView === scheduleMod.activeView;
  scheduleMod.renderedView = scheduleMod.activeView;
  const oldPort = scheduleMod.root?.querySelector('.schedule-body .page-scrollport');
  const keep = sameView && oldPort ? { top: oldPort.scrollTop, left: oldPort.scrollLeft } : null;
  // Repaint statt Neubau: wireTablist() haelt Klasse/aria-selected/tabindex der
  // schon bestehenden Knoepfe selbst nach (sync() loest dabei bewusst KEIN
  // erneutes onChange aus - activeView aendert sich hier ueber Wege, die die
  // Leiste selbst nie angeklickt haben, z. B. den FAB oder "Heute" im
  // Uebersicht-Tab).
  scheduleMod.scheduleTablist?.sync(scheduleMod.activeView);
  // KEIN LEERER REITER VORN (Critique R21, a3): ohne Schichtart gibt es nichts
  // zu ueberblicken, und der Start liegt auf "Schichtarten" (render()). Die
  // Uebersicht erscheint, sobald etwas angelegt ist - und bleibt sichtbar,
  // solange sie selbst gewaehlt ist (eine Adresse /schedule/overview).
  const overviewTab = scheduleMod.root!.querySelector<HTMLElement>('#schedule-tab-overview');
  if (overviewTab) overviewTab.hidden = planningNeedsShiftTypes() && scheduleMod.activeView !== 'overview';
  const locked = readOnly();
  const panel = scheduleMod.activeView === 'shifts'
    ? shiftsPanel(locked)
    : scheduleMod.activeView === 'patterns'
      ? planningPanel()
      : scheduleMod.activeView === 'overview'
        ? renderOverview()
        : renderStatistics();
  const body = scheduleMod.root!.querySelector('.schedule-body') as HTMLElement;
  // Das Raster der Uebersicht bringt seinen Port selbst mit (renderOverview);
  // jeder andere Inhalt - auch Leer-, Start- und Fehlerzustand der
  // Uebersicht - scrollt im Inhaltsport. Welcher Port, entscheidet der
  // gezeichnete Inhalt: der Rahmen entsteht leer, der Inhalt kommt hinein,
  // und erst dann bekommt der Rahmen seine Rolle.
  const content = body.ownerDocument.createElement('div');
  draw(content, panel);
  const grid = scheduleMod.activeView === 'overview' && Boolean(content.querySelector('.schedule-overview--grid'));
  if (grid) content.className = 'schedule-content schedule-content--grid';
  else {
    content.className = 'schedule-content page-scrollport';
    content.dataset.scrollPort = 'schedule';
  }
  body.replaceChildren(content);
  renderOverviewNav();
  renderTodayCard();
  updateScheduleFab();
  if (grid) {
    wireScrollFade(body.querySelector<HTMLElement>('.schedule-overview__scroll'));
    wireOverviewScroll(body);
  }
  // Der Statistik-Zeitraum entsteht mit jedem renderPage() neu: der Schluessel
  // laesst die neue Kapsel von der Stelle der alten gleiten.
  const statRange = body.querySelector<HTMLElement>('.schedule-stat-range__choices');
  if (statRange) attachSegmentIndicator(statRange, { key: 'schedule-stat-range' });
  const port = body.querySelector('.page-scrollport');
  if (port && keep) {
    port.scrollTop = keep.top;
    port.scrollLeft = keep.left;
    const head = body.querySelector('.schedule-overview__head');
    if (head) head.scrollLeft = port.scrollLeft;
  }
  // Beim Oeffnen der Uebersicht (und bei "Heute") steht das Raster auf der
  // laufenden Stunde; Blaettern und Personenwahl behalten den Scrollstand.
  if (grid && scheduleMod.overviewAlignPending) {
    alignOverviewToNow();
    if (!scheduleMod.overview.loading) scheduleMod.overviewAlignPending = false;
  }
}

/**
 * Neu laden nach einem Schreibvorgang. Steht der Vergleich offen, kommt seine
 * Woche mit: er ist seit R17 der Startreiter, und eine dort angelegte
 * Schichtart oder ein dort angelegter Plan muss im Raster stehen, ohne dass
 * jemand erst den Reiter wechselt. Der Aufrufer zeichnet danach (renderPage()).
 */
async function reloadAfterWrite() {
  await load();
  if (scheduleMod.activeView !== 'overview') return;
  const requestId = ++scheduleMod.overviewRequestId;
  try { await refreshOverview(); }
  catch (error) {
    if (requestId === scheduleMod.overviewRequestId) scheduleMod.overview = { ...scheduleMod.overview, loading: false, error };
  }
}

export async function render(container: HTMLElement, { user, signal }: { user?: { id?: number | null; role?: string } | null; signal?: AbortSignal } = {}) {
  scheduleMod.root = container;
  scheduleMod.currentUserId = user?.id ?? null;
  scheduleMod.canManageOthers = user?.role === 'admin';
  // EIN LADEFEHLER IST EIN ZUSTAND DER SEITE (R19, Critique 2026-10-16).
  // load() warf bis hierher durch render() in den Fehlerbildschirm des
  // Routers - unter 429 (Rate-Limit hinter einem Proxy) stand der Schichtplan
  // als "Seite konnte nicht geladen werden" da. Jetzt zeigt die Seite selbst
  // den geteilten Ladefehler (Ursache aus dem Fehler, Status in den Details)
  // mit "Erneut versuchen", wie Haushaltshilfe und Abos.
  //
  // DER KOPF BLEIBT STEHEN (Re-Kritik 2026-10-17): unter 1024px sind die
  // Reiter der Titel - ein Fehler, der die ganze Seite ersetzte, liess auf
  // dem Telefon nur "Etwas ist schiefgelaufen" ohne jeden Hinweis, wo man
  // ist. Der Fehler steht jetzt im Inhalt unter Titel und Reitern. Ein Reiter
  // laedt neu (update() gibt nach einem Ladefehler false zurueck, der Router
  // rendert die Seite also ganz).
  scheduleMod.loadFailed = false;
  try {
    await load();
  } catch (error) {
    // Left while it waited: the router empties this page only with the swap, so an error drawn
    // now would stand under the address of the next one until that has loaded.
    if (scheduleMod.root !== container || signal?.aborted) return;
    scheduleMod.loadFailed = true;
    const shownView = scheduleViewFromPath(window.location?.pathname ?? '') ?? scheduleMod.activeView;
    draw(container, html`<div class="schedule-page app-page app-page--full" data-composition="full">
    ${scheduleHeadHtml(shownView)}
    <div class="schedule-body" id="schedule-body" role="tabpanel" tabindex="0"></div>
  </div>`);
    const tabsEl = container.querySelector<HTMLElement>('.schedule-tabs');
    scheduleMod.scheduleTablist = wireTablist(tabsEl, {
      activeId: shownView,
      manualActivation: true,
      onChange: (id) => navigateToView(id),
    }) as NonNullable<ScheduleModuleState['scheduleTablist']>;
    attachSegmentIndicator(tabsEl as HTMLElement);
    mountLoadError(container.querySelector<HTMLElement>('.schedule-body') as HTMLElement, {
      title: t('common.errorOccurred'),
      error,
      retryLabel: t('common.retry'),
      onRetry: () => render(container, { user, signal }),
    });
    return;
  }
  // Left while it waited: `location` already names the next page, which says nothing about
  // the tab to open here, and there is no page left to fill.
  if (signal?.aborted) return;
  // S-10: ein ausdruecklicher Tab-Deep-Link (Dashboard-Kachel, Erinnerung,
  // ein gemerkter Browser-Verlaufseintrag) gewinnt IMMER - er ist eine
  // explizite Anfrage, keine geerbte Sitzungsvorgabe. Nur die nackte Wurzel
  // '/schedule' faellt auf die S-07-Datenlage-Vorgabe zurueck (oder, nach dem
  // allerersten Laden, auf die eigene Tab-Wahl der Person - siehe naechster
  // Kommentar).
  const requestedView = scheduleViewFromPath(window.location.pathname);
  if (requestedView) {
    scheduleMod.activeView = requestedView;
    scheduleMod.initialViewDecided = true;
  } else if (!scheduleMod.initialViewDecided) {
    // DER STARTREITER IST DER PLAN (Entscheidung R17, E1): "Vergleich" mit der
    // eigenen Person vorgewaehlt (load()). Bis R17 entschied hier die Datenlage
    // zwischen "Planung" und "Schichtarten" (S-07), weil die Planung ohne
    // Schichtart eine Sackgasse war - der Vergleich ist keine: ohne Schichtart
    // zeigt er den Leerzustand, der sie anlegt (renderOverview()). Nur beim
    // allerersten Laden entschieden (initialViewDecided), niemals danach - ein
    // spaeterer Besuch soll die eigene Tab-Wahl der Person nicht
    // ueberschreiben (siehe Kommentar an `activeView` oben).
    //
    // LEER STARTET ER AUF „SCHICHTARTEN" (Critique 2026-10-16, D3/D5): ohne
    // eine einzige Schichtart und ohne Geplantes landete ein Erstnutzer auf
    // „Vergleich" - einer Leseansicht ohne FAB, mit vier gleichrangigen
    // Knoepfen im Leerzustand. Auf „Schichtarten" ist der FAB „+ Schichtart"
    // der eine Anlege-Weg, die Vorlagen stehen leiser darunter.
    scheduleMod.activeView = planningNeedsShiftTypes() ? 'shifts' : 'overview';
    scheduleMod.initialViewDecided = true;
  }
  // `statistics`/`overview`/`activeView` sind Modul-globaler Zustand, der eine
  // Client-Route ueberlebt (SPA, kein Reload zwischen zwei Seitenbesuchen) -
  // ein blosses Zuruecksetzen von userId/from/to reichte nicht: `entries`/
  // `bounds`/`holidays` blieben sonst vom LETZTEN Besuch stehen und erschienen
  // unter den frisch zurueckgesetzten Filterwerten, so als gehoerten sie dazu
  // (M-5, z.B. ein anderer Nutzer in der Statistik-Auswahl). `weekCursor`
  // stammte bisher aus `todayKey()` beim MODUL-LADEN (einmalig) statt bei
  // jedem Seitenbesuch - nach Mitternacht zeigte "Heute" so noch den Vortag,
  // bis irgendjemand aktiv auf "Heute" klickte.
  scheduleMod.statistics = { ...scheduleMod.statistics, userId: scheduleMod.currentUserId, monthFrom: monthKey(), monthTo: monthKey(), from: todayKey(), to: todayKey(), entries: [], bounds: null, error: false };
  scheduleMod.overview = { ...scheduleMod.overview, weekCursor: todayKey(), entries: [], holidays: [], error: false };
  renderShell();
  scheduleMod.scheduleFab = createPageFab({ id: 'schedule-fab', dockLabel: t('newLabel.scheduleShiftType') });
  scheduleMod.root!.querySelector('.schedule-page')?.appendChild(scheduleMod.scheduleFab);
  // Nur der FAB: createPageFab() baut sein Symbol als Platzhalter, alles
  // andere der Seite kam aus draw() und traegt seine Symbole schon. Sofort
  // nach dem Einhaengen, nicht erst nach activateView(): der FAB steht
  // waehrend des Ladens schon da und waere so lange ein leerer Knopf.
  window.lucide?.createIcons({ el: scheduleMod.scheduleFab });
  // activateView() statt eines blossen renderPage(): fuer 'statistics'/
  // 'overview' raeumt sie den obigen Reset ins Bild UND laedt frisch nach
  // (genau das, was ein Tab-Wechsel ohnehin tut); fuer 'shifts'/'patterns'
  // entspricht sie unveraendert einem einzelnen renderPage().
  await activateView(scheduleMod.activeView);
  // S-10: die Adresse auf die konkrete Tab-Route normalisieren - ein Besuch
  // ueber die nackte Wurzel (Seitenleiste, alter Bookmark) zeigt danach genau
  // den Tab, auf dem die Person tatsaechlich steht (Neuladen/Zurueck landen
  // dann direkt dort, statt wieder auf der Wurzel zu entscheiden).
  // Only an address of the shift plan is ours to write: the tab waited for its answers, and by
  // now it may be that of the next page. The signal does not say so yet after a retry - its
  // navigation is over, so it ends with the page, and the address changes before that.
  if (!/^\/schedule(?:\/|$)/.test(window.location.pathname)) return;
  const resolvedRoute = scheduleRouteForView(scheduleMod.activeView);
  if (window.location.pathname !== resolvedRoute) {
    history.replaceState({ path: resolvedRoute }, '', resolvedRoute);
  }
}

/**
 * S-10: Soft-Navigation zwischen Schedule-Tabs (vom Router aufgerufen, wenn
 * dieses Modul bereits gerendert ist - siehe shell/router/routes.ts' SCHEDULE_PAGE_ROUTES).
 * Tauscht nur `.schedule-body` aus (ueber activateView(), dieselbe Funktion
 * wie ein Tab-Klick), kein Full-Reload. Rueckgabe false erzwingt volles
 * Rendern (hier nur, wenn der Container bereits verschwunden ist).
 */
export async function update({ path }: { path?: string } = {}) {
  if (!scheduleMod.root?.isConnected || scheduleMod.loadFailed) return false;
  const requestedView = scheduleViewFromPath(path || window.location.pathname);
  const nextView = requestedView ?? scheduleMod.activeView;
  const resolvedRoute = scheduleRouteForView(nextView);
  if (window.location.pathname !== resolvedRoute) {
    history.replaceState({ path: resolvedRoute }, '', resolvedRoute);
  }
  if (nextView !== scheduleMod.activeView) {
    await activateView(nextView);
    // Den Stand des neuen Reiters hat renderPage() in dessen eigenem Port
    // gesetzt (oben, die Uebersicht auf der laufenden Stunde) - der Router
    // fasst den Seitenport nicht noch einmal an (utils/router-navigate.ts).
    return 'own-scroll';
  }
  return true;
}

// The calls from a lower part up into a higher one (state.ts, scheduleHooks).
scheduleHooks.renderPage = renderPage;
scheduleHooks.reloadAfterWrite = reloadAfterWrite;
scheduleHooks.action = action;

export { __test } from './test-hooks.ts';
