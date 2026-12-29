/**
 * The toolbar: period navigation, view menu, tools, and its fit to one row.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { openDetailView, leaveDetailTo } from '/components/detail-view/index.ts';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { periodStepperHtml } from '/utils/period-stepper.ts';
import { swapRegion } from '/utils/content-swap.ts';
import { wireTablist } from '/utils/tablist.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { filterButtonHtml, syncFilterButton } from '/utils/filter-sheet.ts';
import { attachSegmentIndicator, afterGlideStart } from '/utils/segment-indicator.ts';
import { afterNextPaint } from '/utils/row-fill.ts';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { dateText } from '/utils/date-format.ts';
import { moduleAccess } from '/permissions.ts';
import { calState, state } from './state.ts';
import type { CalendarScheduleWarning, CalendarView } from './state.ts';
import { VIEW_LABELS } from './constants.ts';
import { currentPeriodStep, offeredViews, periodArrowLabels, setSavedCalendarView } from './dates.ts';
import { activeFilterCount, scheduleEnabled } from './filters-model.ts';
import { scheduleOwnerName } from './overlays.ts';
import { reloadForView } from './data.ts';
import { openLocalCalendarsModal } from './local-calendars.ts';
import { openCalendarFilters } from './filters-sheet.ts';
import { ONE_ROW_MEDIA, updateLabel, viewMenuLabel, widestPeriodTitle } from './period-title.ts';
import { closeCalendarSearch, onCalendarSearchInput } from './search.ts';
import { goToday, navigate } from './navigation.ts';
import { renderView, viewSwapDirection } from './views/dispatch.ts';

// --------------------------------------------------------
// Toolbar
// --------------------------------------------------------

/**
 * Der Zeitraum-Kopf: zurueck, Wert, vor - und DAHINTER der Reset. „Heute" ist
 * ein Reset, kein Navigationsschritt: hinter dem Stepper statt vor den
 * Pfeilen. Das ist die Regel, die budget.js an „Aktuell" festhaelt, und seit
 * #1164 gilt sie fuer alle drei Zeitraum-Koepfe (Kalender, Wochenplan,
 * Budget). Als eigener Baustein, damit der Verhaltenstest die GERENDERTE
 * Reihenfolge prueft (test-calendar.js), statt Quelltext zu lesen.
 */
export function periodNavHtml() {
  const keys = periodArrowKeys();
  const labels = periodArrowLabels(currentPeriodStep());
  // Markup und Reihenfolge kommen aus dem EINEN Baustein (utils/period-stepper.ts).
  return periodStepperHtml({
    // `data-collapse-fold`: eingeklappt (mobil) weichen die Pfeile ins
    // Ansichtsmenue (R20 6c, calendar.css; die Stellvertreter baut utils/dock-fold.ts).
    prev: { id: 'cal-prev', label: labels.prev, title: true, keys: `${CAL_SHORTCUT_KEYS.prev} ${keys.prev}`, attrs: { 'data-collapse-fold': true } },
    // `page-toolbar__period-title`: die Titelrolle der Shell-Variante (#1797).
    value: { id: 'cal-label', className: 'cal-toolbar__label page-toolbar__period-title' },
    next: { id: 'cal-next', label: labels.next, title: true, keys: `${CAL_SHORTCUT_KEYS.next} ${keys.next}`, attrs: { 'data-collapse-fold': true } },
    // "Heute" liegt mobil auf dem Wert und deckt eingeklappt das ganze Label;
    // im laufenden Zeitraum ist er inert und kommt auch im Menue nicht vor.
    reset: {
      id: 'cal-today', className: 'cal-toolbar__today', label: t('calendar.today'), keys: CAL_SHORTCUT_KEYS.today,
      attrs: { 'data-collapse-fold': true, 'data-fold-icon': 'CalendarCheck' },
    },
  });
}

/**
 * DIE KUERZEL DES KALENDERS (Critique 2026-09-24, P1, Persona Alex).
 *
 * Die Tasten folgen Google Kalender, der verbreitetsten Tastaturschule fuer
 * genau diese Handgriffe: t heute, k zurueck, j vor, m/w/d/a die Ansicht. Sie
 * stehen hier, weil die Knoepfe sie per `aria-keyshortcuts` ansagen; AUSGELOEST
 * werden sie im EINEN Tastatur-Dispatcher der Shell (shell/router/shortcuts.ts, SHORTCUTS mit
 * `route: '/calendar'`). Ein zweiter keydown-Listener hier saehe den Akkord
 * „g d" nicht und schaltete beim „d" auf den Tag, waehrend die Shell zum
 * Dashboard geht.
 */
export const CAL_SHORTCUT_KEYS = {
  today: 't', prev: 'k', next: 'j',
  views: { month: 'm', week: 'w', blocks: 'b', people: 'p', day: 'd', agenda: 'a' },
};

/**
 * Welche Pfeiltaste zurueck und welche vor heisst: die, die auf den Knopf
 * zeigt. In einer RTL-Locale steht „zurueck" rechts.
 */
export function periodArrowKeys(rtl = typeof document !== 'undefined' && document.documentElement?.dir === 'rtl') {
  return rtl ? { prev: 'ArrowRight', next: 'ArrowLeft' } : { prev: 'ArrowLeft', next: 'ArrowRight' };
}

/**
 * Das Markup des Kalenderkopfs - als eigener Baustein, damit der Verhaltenstest
 * die GERENDERTE Anordnung prueft (test-calendar.js), nicht den Quelltext.
 *
 * FILTER UND SUCHE STEHEN IN DER BAR-ZEILE, hinter dem Ansichts-Segment
 * (Critique 2026-09-24, P1). Im Aktions-Slot bildeten sie mobil eine EIGENE
 * Kopfzeile: gemessen 56px fuer zwei 48px-Knoepfe, 100 von 343px belegt, und
 * je nach Kollaps-Zustand standen sie links (ausgeklappt, Monat) oder rechts
 * (eingeklappt, Woche/Tag/Agenda). Die Bar-Zeile hat daneben ~98px frei und
 * steht in jeder Ansicht und jedem Zustand gleich - also stehen sie dort, an
 * ihrem Ende, auf jeder Breite an derselben Stelle.
 *
 * DIE UEBERLAPPUNGSWARNUNG STEHT IM STATUS-SLOT DER TITELZEILE (#1462). Im
 * Aktions-Slot baute sie unter 1024px eine eigene Kopfzeile (der Slot ist dort
 * sonst leer und ausgeblendet). Der Slot folgt dem Zeitraum: mobil steht er in
 * Zeile 1 vor Lupe und Filter, eingeklappt hinter dem Zeitraum, am Desktop
 * zwischen Zeitraum und Ansichtswahl (`scheduleStatusHtml`).
 */
export function toolbarHtml({ filterCount = 0, statusHtml = '', searchValue = '' } = {}) {
  // DER KOPF-WERKZEUG-SLOT (D1, Critique 2026-10-16). Am Desktop EINE Zeile:
  // Titel, Zeitraum, dahinter das Ansichts-Segment, dann Suchfeld und Filter,
  // zuletzt Verwalten und die angedockte Pille. Bis dahin stand das Segment in
  // einer eigenen zweiten Zeile (125px Kopf, ~540px Leerraum neben dem
  // Stepper), und gesucht wurde ueber einen eigenen Knopf, der erst eine
  // Leiste unter dem Kopf aufdeckte - als einziges Modul ohne das Feld im Kopf.
  //
  // Mobil (unter 640px) loest sich die Bar-Zeile auf (calendar.css): Lupe und
  // Filter stehen am Ende der Titelzeile, die Ansichtswahl als Pop-up-Knopf
  // mit dem NAMEN der Ansicht am Ende der Zeitraum-Zeile (`viewMenuHtml`).
  return `
    <h1 class="page-toolbar__title">${t('calendar.title')}</h1>
    <div class="page-toolbar__center cal-toolbar__month">
      ${/* Der Ort im angedockten Kopf (R22, D20): eingeklappt geht der Titel
            aus dem Bild, und das Telefon nennt „Kalender" klein ueber dem
            Zeitraum. Dekor fuer Sehende - das <h1> bleibt der Seitentitel. */ ''}
      <div class="cal-toolbar__stepper"><span class="cal-toolbar__place" aria-hidden="true">${esc(t('calendar.title'))}</span>${periodNavHtml()}</div>
      ${viewMenuHtml()}
    </div>
    ${statusHtml}
    ${/* Der Aktions-Slot traegt "Kalender verwalten"
          und - am Zeigergeraet - den angedockten FAB (#fab-new-event,
          dockFabIntoToolbar in shell/router/fab-dock.ts). renderToolbar() haengt den
          angedockten FAB beim Neubau des Kopfs wieder ein. */ ''}
    <div class="page-toolbar__actions">
      ${/* Verwalten ist ein Werkzeug, kein Datum: eigenes Zeichen (Kalender mit
            Zahnrad) und dieselbe Kopf-Icon-Haut wie Lupe und Filter. Das nackte
            `calendar-days` daneben las sich wie ein zweiter "Heute"-Knopf. */ ''}
      ${moduleAccess('calendar') === 'write' ? `<button class="btn btn--secondary btn--icon cal-toolbar__calendars-btn" id="cal-calendars"
        aria-label="${t('calendar.manageCalendars')}" title="${t('calendar.manageCalendars')}" aria-haspopup="dialog">
        <i data-lucide="calendar-cog" class="icon-md" aria-hidden="true"></i>
      </button>` : ''}
    </div>
    <div class="page-toolbar__bar cal-toolbar__bar">
      <!-- „Ansicht", nicht „Kalender": die Tablist hiess wie die H1 darueber, und
           ein Screenreader kuendigte zweimal hintereinander „Kalender" an.
           Die Optik ist das Kanon-Segment (.segmented, panel.css) mit der
           gleitenden Kapsel (attachSegmentIndicator) - kein eigenes Well mehr. -->
      <div class="segmented cal-toolbar__views" role="tablist" aria-label="${t('calendar.viewSwitcher')}">
        ${offeredViews().map((v) => `
          <button class="segmented__item cal-toolbar__view-btn${v === state.view ? ' is-active' : ''}"
                  role="tab" id="cal-view-tab-${v}" data-tab-id="${v}"
                  aria-keyshortcuts="${CAL_SHORTCUT_KEYS.views[v]}"
                  aria-selected="${v === state.view ? 'true' : 'false'}"
                  ${v === state.view ? 'aria-controls="cal-body"' : ''}
                  tabindex="${v === state.view ? '0' : '-1'}">${VIEW_LABELS()[v]}</button>
        `).join('')}
      </div>
      <div class="page-toolbar__tools cal-toolbar__tools" role="search">
        ${/* DIE SUCHE IST DAS EINE FELD (renderPageSearch), wie in jedem Modul:
              am Desktop ein Feld, unter 768px die Icon-Form der Shell, die zum
              Feld aufgeht - an ERSTER Stelle der Werkzeuggruppe. Sie bleibt eine
              Volltextsuche am Server, deren Treffer die Ansicht ersetzen: ab dem
              ersten Zeichen, und mit dem leeren Feld kommt die Ansicht zurueck. */ ''}
        ${renderPageSearch({
          id: 'cal-search-input',
          label: t('calendar.searchOpen'),
          // Kurz, weil das Feld in der einen Kopfzeile schmal werden darf; der
          // Name des Felds ("Termine suchen") steht im Label.
          placeholder: t('search.placeholder'),
          value: searchValue,
          clearLabel: t('common.searchClear'),
          className: 'cal-toolbar__search',
        } as Parameters<typeof renderPageSearch>[0])}
        ${/* DER GETEILTE FILTERKNOPF (R17 Z1, A1 P2-3): Zahl als Badge wie in
              jedem Modul (utils/filter-sheet.ts), der Name nennt sie. */ ''}
        ${filterButtonHtml({
          id: 'cal-filters',
          count: filterCount,
          labels: filterButtonLabels(),
          className: 'cal-toolbar__filter-btn',
        })}
        <span id="cal-search-live" class="sr-only" role="status" aria-live="polite"></span>
      </div>
    </div>
  `;
}

/**
 * MOBIL STEHT DIE ANSICHTSWAHL IN EINEM POP-UP-KNOPF (R9 M5, A8 P2-3; D1).
 *
 * Vier Ansichten passen bei 390px nicht als Segment neben den Zeitraum. Wie in
 * Apples Kalender waehlt man sie unter 640px aus einem Menue (calendar.css
 * blendet dort das Segment aus und diesen Knopf ein); darueber bleibt das
 * Segment, und der Knopf ist unsichtbar. Beide steuern dieselbe Tablist
 * (`viewTabs.setActive`), der Speicher und die Kuerzel m/w/d/a laufen
 * unveraendert ueber deren `onChange`.
 *
 * `menuitemradio`, weil genau eine Ansicht gilt - die geteilte
 * Popover-Mechanik setzt den Fokus beim Oeffnen auf den gewaehlten Eintrag
 * (utils/popover-menu.ts: Einfachauswahl). Der Haken hinten ist dieselbe
 * Marke wie in jedem Werkzeugmenue.
 */
const VIEW_ICONS = { month: 'calendar-days', week: 'calendar-range', blocks: 'layout-grid', people: 'users', day: 'calendar-1', agenda: 'list' };

/* DER KNOPF IST SO BREIT WIE SEIN LAENGSTES WORT (Critique R21, a3: der
 * Weiter-Pfeil sprang mobil 26px zwischen den Ansichten). Das Label davor
 * nimmt den Rest der Zeile (`flex: 1 1 0`), und der Rest hing an der Breite
 * DIESES Worts: „Tag" 66px, „Agenda" 92px. Unter dem sichtbaren Wort liegen
 * deshalb alle vier Woerter unsichtbar in derselben Rasterzelle - sie geben
 * die Breite vor, das sichtbare Wort wechselt nur seinen Text
 * (syncViewMenu), und die Pfeile stehen in jeder Ansicht und jeder Sprache
 * an derselben Stelle. */
export function viewMenuHtml(current = state.view) {
  const label = viewMenuLabel(current);
  return `
        <button type="button" class="btn btn--secondary cal-toolbar__view-menu popover-menu__trigger" id="cal-views-menu"
                popovertarget="cal-views-menu-panel" aria-haspopup="menu" aria-expanded="false" data-collapse-fold-menu
                data-view="${esc(current)}" aria-label="${esc(label)}" title="${esc(label)}">
          <span class="cal-toolbar__view-menu-words" aria-hidden="true">
            <span class="cal-toolbar__view-menu-label">${esc(VIEW_LABELS()[current] ?? '')}</span>
            ${offeredViews().map((v) => `<span class="cal-toolbar__view-menu-sizer">${esc(VIEW_LABELS()[v] ?? '')}</span>`).join('')}
          </span>
          <i data-lucide="chevrons-up-down" class="icon-sm" aria-hidden="true"></i>
        </button>
        <div class="popover-menu" id="cal-views-menu-panel" popover role="menu">
          ${offeredViews().map((v) => `
          <button type="button" role="menuitemradio" aria-checked="${v === current}"
                  class="popover-menu__item" data-cal-view="${v}"
                  aria-keyshortcuts="${CAL_SHORTCUT_KEYS.views[v]}">
            <i data-lucide="${VIEW_ICONS[v]}" class="icon-md" aria-hidden="true"></i>
            <span>${esc(VIEW_LABELS()[v])}</span>
            <i data-lucide="check" class="icon-md popover-menu__item-trail popover-menu__item-check${v === current ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i>
          </button>`).join('')}
        </div>`;
}

/** Der volle Satz einer Ueberlappung (Name des Zeichens, Zeile im Blatt). */
function overlapSentence(warning: CalendarScheduleWarning) {
  return t('schedule.overlapWarning', { date: dateText(warning.date_key), user: scheduleOwnerName(warning) });
}

/**
 * DAS STATUS-ZEICHEN DER UEBERLAPPUNG (#1462, Shell-Slot `.page-toolbar__status`).
 *
 * Ein Knopf, kein stummer Hinweis: unter 1024px steht nur das Zeichen (eine
 * Zeile mehr kostete den Raster 48px), sein Name ist der volle Satz, und ein
 * Tipp oeffnet ihn mit dem Weg zum Schichtplan (`openScheduleWarnings`). Ab
 * 1024px steht der kurze Text daneben, wie bisher. Der kurze Text ist Teil des
 * vollen Satzes - der sichtbare Name steckt im zugaenglichen (WCAG 2.5.3).
 * Ohne Ueberlappung gibt es keinen Slot, also auch keine Breite.
 */
export function scheduleStatusHtml(warnings: CalendarScheduleWarning[] = []) {
  if (!warnings.length) return '';
  const sentence = overlapSentence(warnings[0]);
  return `<div class="page-toolbar__status" role="status">
      <button type="button" class="btn btn--ghost page-toolbar__status-btn cal-toolbar__schedule-warning" id="cal-overlap"
              aria-haspopup="dialog" aria-label="${esc(sentence)}" title="${esc(sentence)}">
        <i data-lucide="triangle-alert" class="icon-md" aria-hidden="true"></i>
        <span class="page-toolbar__status-text">${esc(t('schedule.overlapWarningShort'))}</span>
      </button>
    </div>`;
}

/** Alle Ueberlappungen als Blatt (mobil) oder Popover am Zeichen (ab 768px). */
export function openScheduleWarnings(anchor: HTMLElement | undefined) {
  const warnings = state.scheduleWarnings ?? [];
  if (!warnings.length) return;
  openDetailView({
    title: t('schedule.overlapWarningShort'),
    anchor,
    size: 'sm',
    sections: warnings.map((w) => ({ icon: 'triangle-alert', value: overlapSentence(w), multiline: true })),
    actions: moduleAccess('schedule') === 'none' ? [] : [{
      id: 'cal-overlap-schedule',
      label: t('calendar.overlapOpenSchedule'),
      variant: 'primary',
      icon: 'calendar-clock',
      onClick: () => leaveDetailTo('/schedule'),
    }],
  });
}

/** Welches Markup ein Kopf zuletzt bekam (renderToolbar baut Gleiches nicht neu). */
const builtToolbars = new WeakMap();

const filterButtonLabels = () => ({
  title: t('calendar.filters'),
  open: t('calendar.filtersOpen'),
  active: (count: number) => t('calendar.filtersActive', { count }),
});

/** The count on the filter button alone; the next renderToolbar() builds the head anew. */
export function syncFilterCount() {
  const bar = calState._container?.querySelector<HTMLElement>('#cal-toolbar');
  if (!bar) return;
  syncFilterButton(bar.querySelector<HTMLElement>('#cal-filters'), activeFilterCount(), filterButtonLabels());
  builtToolbars.delete(bar);
}

export function renderToolbar() {
  const bar = calState._container!.querySelector<HTMLElement>('#cal-toolbar');
  if (!bar) return;

  // DIE EBENEN WOHNEN IM BLATT, NICHT IM KOPF (2026-08-28).
  //
  // Hier standen bis zu fuenf Chips plus den „Mir zugewiesen"-Schalter und
  // belegten damit eine eigene Kopfzeile - gemessen 56px auf 390px, also
  // 6,6% der Viewporthoehe, fuer Bedienelemente, die unter 640px ihr Label
  // verloren und deren An/Aus-Zustand eine Flaeche von 1,085:1 war. Was hier
  // bleibt, ist ein Knopf mit der ZAHL der aktiven Filter: er beantwortet die
  // einzige Frage, die der Kopf beantworten muss („nehme ich gerade etwas
  // weg?"), und der Rest steht beschriftet im Blatt (openCalendarFilters).
  const filterCount = activeFilterCount();

  // DIE UEBERLAPPUNGSWARNUNG BLEIBT IM KOPF. Sie ist eine Meldung, kein
  // Filter - im Filterblatt waere sie hinter einem Klick versteckt, und eine
  // Warnung, die man erst suchen muss, ist keine. Seit #1462 im Status-Slot.
  const statusHtml = scheduleEnabled() ? scheduleStatusHtml(state.scheduleWarnings) : '';

  // DER ANGEDOCKTE FAB UEBERLEBT DEN NEUBAU. Die Shell hat ihn nach dem
  // ersten Aufbau in `.page-toolbar__actions` gehaengt (dockFabIntoToolbar);
  // `replaceChildren()` nahm ihn bei jedem Filterwechsel mit, und der Kopf
  // stand danach ohne Primaeraktion da. Umgehaengt wird der Knoten selbst -
  // seine Verdrahtung (findPageFab unten in render) haengt an ihm.
  const dockedFab = bar.querySelector('.page-fab');
  // DAS SUCHFELD UEBERLEBT DEN NEUBAU: Wert und Fokus gehen sonst bei jedem
  // Filterwechsel verloren, waehrend die Treffer noch stehen.
  const searchHadFocus = bar.querySelector('#cal-search-input') === document.activeElement;
  // DERSELBE KOPF WIRD NICHT ZWEIMAL GEBAUT (R22-F, F1 Punkt 5). render()
  // baut ihn vor den Daten und danach noch einmal - meist mit demselben
  // Markup (keine Filter, keine Warnung). Der zweite Neubau kostete beim
  // Seitenwechsel Icons, Beobachter, Segment-Kapsel und zwei erzwungene
  // Layouts im selben Frame. Steht schon genau dieser Kopf da, wird nur der
  // Zeitraum nachgefuehrt: er haengt am Wochenstart aus den Praeferenzen.
  const html = toolbarHtml({ filterCount, statusHtml, searchValue: calState.searchActive ? calState.searchQuery : '' });
  if (builtToolbars.get(bar) === html && bar.querySelector('#cal-label')) {
    updateLabel();
    return;
  }
  builtToolbars.delete(bar);
  bar.replaceChildren();
  bar.insertAdjacentHTML('beforeend', html);
  if (dockedFab) bar.querySelector('.page-toolbar__actions')?.appendChild(dockedFab);

  if (window.lucide) lucide.createIcons({ el: bar });

  updateLabel();

  bar.querySelector('#cal-prev')!.addEventListener('click', () => navigate(-1));
  bar.querySelector('#cal-next')!.addEventListener('click', () => navigate(1));
  bar.querySelector('#cal-calendars')?.addEventListener('click', openLocalCalendarsModal);
  bar.querySelector('#cal-today')!.addEventListener('click', goToday);
  bar.querySelector<HTMLElement>('#cal-overlap')?.addEventListener('click', (e) => openScheduleWarnings(e.currentTarget as HTMLElement));
  wireCalendarSearch(bar, { focus: searchHadFocus });
  // Der Filter faltet seit R20 (6c) nicht mehr: der kompakte Kopf zeigt ihn.
  bar.querySelector('#cal-filters')!.addEventListener('click', openCalendarFilters);
  installPopoverMenus(bar);
  bar.querySelector('#cal-views-menu-panel')?.addEventListener('click', (e) => {
    const item = (e.target as Element).closest?.<HTMLElement>('[data-cal-view]');
    if (!item) return;
    // Die Mechanik schliesst das Menue selbst; der Fokus geht an den
    // Ausloeser zurueck, nicht in einen versteckten Eintrag.
    bar.querySelector<HTMLElement>('#cal-views-menu')?.focus();
    if (item.dataset.calView !== state.view) calState.viewTabs?.setActive(item.dataset.calView);
  });

  // EIN wireScrollFade auf diesem Element, nicht zwei.
  //
  // Es stand hier oben UND unten am Tablist-Block - beide Male auf
  // `.cal-toolbar__views`, beide Rueckgabewerte verworfen. Der Helfer ist
  // nicht idempotent (utils/scroll-fade.ts): jeder Aufruf haengt einen Scroll-Listener,
  // einen ResizeObserver und einen MutationObserver mit `subtree: true` an.
  // `renderToolbar()` laeuft bei jedem Filterwechsel erneut, also wuchs die
  // Zahl der Beobachter mit der Benutzung. Der Aufruf gehoert an den Ort, an
  // dem auch die Tablist verdrahtet wird - dort steht er jetzt, einmal.
  wireScrollFade(bar.querySelector<HTMLElement>('.cal-toolbar__views')!);
  calState.viewTabs = wireTablist(bar.querySelector<HTMLElement>('.cal-toolbar__views')!, {
    activeId: state.view,
    activeClass: 'is-active',
    onChange: async (view: CalendarView) => {
      if (calState.searchActive) closeCalendarSearch({ restoreView: false });
      const direction = viewSwapDirection(state.view, view);
      state.view = view;
      setSavedCalendarView(view);
      // ERST GLEITET DIE KAPSEL, DANN BAUT DIE ANSICHT (Critique 2026-10-16,
      // A5). Der Wochenaufbau belegt den Hauptthread bis zu 350ms; faellt der
      // Start der Gleitbewegung in denselben Frame, sprang die Kapsel. Ein
      // Frame Vorlauf, danach laeuft sie im Compositor weiter.
      await afterGlideStart();
      await reloadForView();
      // One part per frame (#2358): the title, then the view, then what stands
      // beside it (renderView `staged`). Together they held the old picture.
      updateLabel();
      const { cursor } = state;
      await afterNextPaint();
      // Another view or another period was chosen meanwhile: that change draws.
      if (state.view !== view || state.cursor !== cursor) return;
      await swapRegion(calState._container!.querySelector<HTMLElement>('#cal-body'), () => renderView({ staged: true }), { direction });
    },
  } as Parameters<typeof wireTablist>[1]);
  // Die Ansichtswahl gleitet wie jede Segment-Leiste (D8). Der Kopf wird bei
  // jedem Filterwechsel NEU gebaut - der Schluessel laesst die neue Kapsel
  // dort ansetzen, wo die alte stand, statt aufzuspringen.
  attachSegmentIndicator(bar.querySelector<HTMLElement>('.cal-toolbar__views')!, { key: 'calendar-views' });
  watchToolbarFit(bar);
  watchLabelFit(bar.querySelector<HTMLElement>('#cal-label'));
  builtToolbars.set(bar, html);
}

// Das schmalste Suchfeld, das in der einen Zeile noch eins ist (Lupe, Polster,
// "Suchen…" lesbar). Schmaler waere es ein Feld, das man nicht lesen kann.
// 152 statt 160 seit R19: der Zeitraum ist als Titel gewichtet und 12px
// breiter, und bei 1440 fehlten damit 9px zur einen Zeile. „Suchen…" steht
// auch in 152px mit Lupe und Polster ganz da.
const SEARCH_MIN_PX = 152;
const ROUNDING_PX = 4;

/* DIE KOMPAKTE EINE ZEILE (Critique R21, D9: "Kalenderkopf bei 1280 einzeilig,
 * Suche als Icon-Knopf"). Bei 1280 fehlten der einen Zeile 153px (de): sie
 * brach in zwei Zeilen, 113px Kopf mit ~410px Leerraum in Zeile 1. Passt die
 * volle Zeile nicht, versucht der Waechter die kompakte: die Suche in der
 * Icon-Form der Shell (sie geht beim Tippen auf und nimmt dann den Platz der
 * Ansichtswahl - die Treffer ersetzen die Ansicht ohnehin), und "Kalender
 * verwalten" nur noch im Filterblatt, wo der Eintrag auf jeder Breite steht
 * (calendarFilterParts) und wo er unter 1024px schon allein wohnt. Passt
 * auch das nicht (uk, neben der Seitenleiste), bleiben es zwei Zeilen. */
export function syncToolbarFit(bar: HTMLElement) {
  if (!bar?.isConnected) return;
  const wide = window.matchMedia?.(ONE_ROW_MEDIA).matches;
  const period = bar.querySelector<HTMLElement>('.page-toolbar__center');
  period?.style?.removeProperty('--period-room'); // measured is the need, not the room it was given
  if (!wide) {
    bar.classList.remove('cal-toolbar--one-row', 'cal-toolbar--compact', 'page-toolbar--status-icon');
    return;
  }
  const cs = getComputedStyle(bar);
  const inner = bar.clientWidth - parseFloat(cs.paddingInlineStart || '0') - parseFloat(cs.paddingInlineEnd || '0');
  const gap = parseFloat(cs.columnGap) || 0;
  const row = [...bar.children].filter((c) => !c.classList.contains('page-toolbar__bar')
    && getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().width > 0);
  const views = bar.querySelector('.cal-toolbar__views');
  const filter = bar.querySelector('#cal-filters');
  const manage = bar.querySelector('#cal-calendars');
  const actionsGap = parseFloat(getComputedStyle(bar.querySelector(':scope > .page-toolbar__actions') ?? bar).columnGap) || 0;
  if (manage && manage.getBoundingClientRect().width > 0) calState.calendarsBtnWidth = manage.getBoundingClientRect().width;
  // Kompakt steht der Knopf nicht da; die volle Rechnung zaehlt ihn trotzdem.
  const manageFold = manage && bar.classList.contains('cal-toolbar--compact') ? calState.calendarsBtnWidth + actionsGap : 0;
  const manageFree = manage ? calState.calendarsBtnWidth + actionsGap : 0;
  const toolsGap = parseFloat(getComputedStyle(bar.querySelector('.cal-toolbar__tools') ?? bar).columnGap) || 0;
  const barGap = parseFloat(getComputedStyle(bar.querySelector('.page-toolbar__bar') ?? bar).columnGap) || 0;
  const barRest = (views?.scrollWidth ?? 0) + barGap + toolsGap + (filter?.getBoundingClientRect().width ?? 0);
  // DER STATUS GIBT SEIN WORT ZUERST AB (#1462, Sonde 19): gerechnet wird mit
  // dem Wort; steht gerade nur das Zeichen, kommt die Differenz dazu.
  const status = bar.querySelector('.page-toolbar__status-btn');
  const iconWidth = statusIconWidth(bar);
  const statusIcon = Boolean(status) && bar.classList.contains('page-toolbar--status-icon');
  if (status && !statusIcon) calState.statusTextWidth = status.getBoundingClientRect().width;
  const statusSave = status ? Math.max(0, calState.statusTextWidth - iconWidth) : 0;
  const rowNeed = row.reduce((sum, c) => sum + c.getBoundingClientRect().width, 0) + gap * row.length + manageFold
    + (statusIcon ? statusSave : 0);
  const full = rowNeed + barRest + SEARCH_MIN_PX <= inner;
  const compact = !full && rowNeed - manageFree + barRest + searchIconWidth(bar) <= inner;
  const compactIcon = !full && !compact && statusSave > 0
    && rowNeed - statusSave - manageFree + barRest + searchIconWidth(bar) <= inner;
  bar.classList.toggle('cal-toolbar--one-row', full || compact || compactIcon);
  bar.classList.toggle('cal-toolbar--compact', compact || compactIcon);
  bar.classList.toggle('page-toolbar--status-icon', compactIcon || (statusSave > 0 && !full && !compact && rowNeed > inner));
  if (full) keepPeriodRoom(bar, period, inner - rowNeed - barRest - SEARCH_MIN_PX);
  else if (compact) keepPeriodRoom(bar, period, inner - rowNeed + manageFree - barRest - searchIconWidth(bar));
}

/**
 * WHAT STANDS BEHIND THE PERIOD STANDS STILL ACROSS THE VIEWS TOO (#2358). The titles
 * differ in width, and each change of view moved the view tabs from under the pointer.
 * The period slot keeps room for the widest title, as far as the one row has it to
 * spare: it never costs the row, and the search field keeps its smallest width.
 */
function keepPeriodRoom(bar: HTMLElement, period: HTMLElement | null, spare: number) {
  const lbl = bar.querySelector<HTMLElement>('#cal-label');
  if (!period?.style || !lbl) return;
  // The widths behind `spare` are rounded and leave out the border of the tabs: a room
  // set to the last pixel would break the compact row, where nothing can shrink.
  const more = Math.min(spare - ROUNDING_PX, widestPeriodTitle(lbl) - lbl.getBoundingClientRect().width);
  period.style.setProperty('--period-room', `${Math.floor(period.getBoundingClientRect().width + Math.max(0, more))}px`);
}

/** Breite der Zeichen-Form des Status (Zielgroesse am Zeiger, --target-md). */
function statusIconWidth(bar: HTMLElement) {
  return parseFloat(getComputedStyle(bar).getPropertyValue?.('--target-md')) || 40;
}

/** Breite der Such-Icon-Form (die Zielgroesse der Shell, --target-base). */
function searchIconWidth(bar: HTMLElement) {
  return parseFloat(getComputedStyle(bar).getPropertyValue?.('--target-base')) || 44;
}

function watchToolbarFit(bar: HTMLElement) {
  syncToolbarFit(bar);
  if (typeof ResizeObserver !== 'function') return;
  // EIN Beobachter je Kopf: renderToolbar() laeuft bei jedem Filterwechsel,
  // der Kopf-Knoten bleibt derselbe.
  if (calState.toolbarFitObserver?.target === bar) return;
  calState.toolbarFitObserver?.observer.disconnect();
  // Aendert sich die Breite des Kopfs, misst auch das Label neu (fitPeriodLabel):
  // mobil ist seine Breite der Rest der Zeile.
  let lastWidth = 0;
  const observer = new ResizeObserver(() => {
    syncToolbarFit(bar);
    const width = bar.clientWidth;
    if (width !== lastWidth) {
      if (lastWidth) updateLabel();
      lastWidth = width;
    }
  });
  observer.observe(bar);
  calState.toolbarFitObserver = { target: bar, observer };
}

function watchLabelFit(lbl: HTMLElement | null) {
  if (!lbl || typeof ResizeObserver !== 'function') return;
  if (calState.labelFitObserver?.target === lbl) return;
  calState.labelFitObserver?.observer.disconnect();
  let lastWidth = 0;
  const observer = new ResizeObserver(() => {
    const width = Math.round(lbl.clientWidth);
    if (width === lastWidth) return;
    if (lastWidth) updateLabel();
    lastWidth = width;
  });
  observer.observe(lbl);
  calState.labelFitObserver = { target: lbl, observer };
}

/**
 * DIE SUCHE IST DAS FELD IM KOPF (D1, Critique 2026-10-16).
 *
 * Bis dahin deckte ein eigener Knopf eine Suchleiste UNTER dem Kopf auf, mit
 * eigenem Schliessen-Knopf - das einzige Modul ohne das Feld im Kopf. Jetzt
 * steht `renderPageSearch` im Werkzeug-Slot: am Desktop als Feld, unter 768px
 * in der Icon-Form der Shell. Was bleibt, ist das Verhalten einer
 * Volltextsuche am Server: ab dem ersten Zeichen ersetzen Hinweis, Treffer
 * oder Leermeldung die Ansicht; das leere Feld (Loeschen-Knopf, Esc oder
 * Zuruecktippen) gibt sie zurueck. Esc im leeren Feld laesst den Fokus los.
 */
function wireCalendarSearch(bar: HTMLElement, { focus = false }: { focus?: boolean } = {}) {
  const handle = wirePageSearch(bar, { id: 'cal-search-input', onQuery: onCalendarSearchInput, delay: 220 });
  const input = handle?.input;
  if (!input) return;
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    if (input.value) {
      handle.clear();
      closeCalendarSearch();
    } else {
      input.blur();
    }
  });
  if (focus) input.focus();
}
