/**
 * The filter sheet: layers, people, calendars, and their stored state.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { closeModal } from '/components/modal.js';
import { t } from '/i18n.js';
import { openFilterSheet, filtersAsPopover, personChipsHtml } from '/utils/filter-sheet.js';
// See the note on this import in ./reminders.ts.
import { toggleRowHtml } from '/components/toggle-row.ts';
import { moduleAccess } from '/permissions.js';
import { calHooks, calState, state } from './state.ts';
import type { CalendarUser, CalendarViewer } from './state.ts';
import { ASSIGNED_TO_ME_KEY, HIDDEN_SOURCES_KEY, HOLIDAY_PUBLIC_FALLBACK, HOLIDAY_SCHOOL_FALLBACK, LAYER_BIRTHDAYS_KEY, LAYER_HOLIDAYS_KEY, LAYER_SCHEDULE_KEY, LAYER_SCHOOL_KEY, LAYER_WASTE_KEY, MOBILE_FULL_WEEK_KEY, MOBILE_MEDIA_QUERY, PEOPLE_FILTER_KEY, SCHEDULE_DISPLAY_KEY, UNASSIGNED, WASTE_VISIBLE_TYPES_KEY } from './constants.ts';
import { calendarSources, railCarriesFilters, scheduleEnabled, wasteEnabled } from './filters-model.ts';
import { persistWasteTypeFilter, scheduleLegendHtml, wasteTypeOptions } from './overlays.ts';
import { openLocalCalendarsModal } from './local-calendars.ts';
import { reloadForView } from './data.ts';

// --------------------------------------------------------
// Termin-Suche (#471)
// Datumsunabhängiges Finden über den FTS-Index (Titel/Beschreibung/Ort).
// Eine Leiste unter der Toolbar; der Body zeigt eine chronologische Trefferliste
// (Vergangenheit + Zukunft) mit „Heute"-Anker. Klick öffnet den Termin im Kontext.
// --------------------------------------------------------

// --------------------------------------------------------
// Filter-Blatt
//
// DER ORT, AN DEM DIE EBENEN WOHNEN - und der Grund, warum sie umgezogen sind.
//
// Bis 2026-08-28 standen bis zu fuenf Ebenen-Schalter als Chips im Modulkopf.
// Gemessen kostete das eine eigene Kopfzeile (56px = 6,6% der Viewporthoehe
// auf 390px), und unter 640px verloren die Chips ihr Label: uebrig blieben
// 48px-Kreise, von denen einer nur einen 8px-Punkt enthielt. Ihr An/Aus-
// Zustand war eine Flaeche von 1,085:1 in Light - die `--active`-Regel, die
// ihn tragen sollte, setzte dieselbe Kante wie der Ruhezustand und war damit
// ein No-op. Vier der fuenf hatten kein `aria-pressed`; fuer einen
// Screenreader war die Ebene zustandslos.
//
// Ein Blatt loest alle drei Befunde mit einem Bauteil: die Schalter bekommen
// ihre Beschriftung zurueck, ihr Zustand ist eine echte Checkbox statt einer
// Waschung, und der Kopf gibt eine Zeile her.
//
// WAS ES NICHT IST: eine FARBLEGENDE. Die Farbe eines Termins kommt aus drei
// Quellen in Rangfolge (`resolveEventColor`, utils/event-color.js) - eigene
// Farbe, primaere zugewiesene Person, Kalender. Eine Legende „diese Farbe =
// jener Kalender" waere bei jedem Termin falsch, der eine der ersten beiden
// Quellen nutzt. Die Person ist die einzige Achse, die eindeutig ist, und in
// einem Familienplaner ist sie auch die gefragte.
// --------------------------------------------------------

/** Die Ebenen, die es im aktuellen Zustand ueberhaupt gibt. */
export function availableLayers() {
  const hp = state.holidayPrefs ?? {};
  const rows = [];
  if (hp.holiday_show_public) {
    rows.push({
      key: 'holidays', label: t('calendar.toggleHolidays'),
      checked: state.layerHolidays, color: hp.holiday_public_color ?? HOLIDAY_PUBLIC_FALLBACK,
    });
  }
  if (hp.holiday_show_school) {
    rows.push({
      key: 'school', label: t('calendar.toggleSchool'),
      checked: state.layerSchool, color: hp.holiday_school_color ?? HOLIDAY_SCHOOL_FALLBACK,
    });
  }
  if (scheduleEnabled()) {
    rows.push({
      key: 'schedule', label: t('schedule.overlay'),
      checked: state.layerSchedule, color: null,
    });
  }
  if (wasteEnabled()) {
    rows.push({
      key: 'waste', label: t('waste.overlay'),
      checked: state.layerWaste, color: null,
    });
  }
  // Der Geburtstags-Schalter braucht hier keine „gibt es welche?"-Bedingung
  // mehr: im Blatt kostet eine Zeile keine Kopfzeile, und ein Schalter, der
  // je nach Datenlage verschwindet, ist im Blatt schwerer zu finden als eine
  // Zeile, die immer an derselben Stelle steht.
  rows.push({
    key: 'birthdays', label: t('calendar.toggleBirthdays'),
    checked: state.layerBirthdays, color: null,
  });
  return rows;
}

/** One row of the layer sheet as availableLayers() builds it. */
type LayerRow = ReturnType<typeof availableLayers>[number];

/**
 * Die Personen des Filterblatts als CHIPS (D2, utils/filter-sheet.js): je
 * Person ein Chip mit ihrer Scheibe, dahinter „Nicht zugewiesen" (#1064).
 *
 * Leeres Set heisst ALLE - dann ist KEIN Chip an, wie im Aufgabenblatt. Bis
 * zum geteilten Baustein standen hier Haken, die bei „alle" samt und sonders
 * an waren; das erste Abwaehlen waehlte die uebrigen aus. Ein Chip sagt das
 * Gegenteil und ist damit lesbarer: an ist, wonach gefiltert wird.
 */
export function personFilterChipsHtml(people: CalendarUser[]) {
  // EINE PERSONENZEILE (personChipsHtml, utils/filter-sheet.js; Critique R24
  // G2-Quer-P2-1): Scheibe + Vorname, der geteilte Nachname nur im
  // zugaenglichen Namen (Re-Kritik 2026-10-17: in der Seitenleiste ab 1600px
  // stand jeder volle Name auf einer eigenen Zeile).
  return personChipsHtml({
    filter: 'person',
    label: t('calendar.filtersPeople'),
    people,
    isActive: (u) => state.people.has(u.id),
    after: people.length ? [{ value: UNASSIGNED, label: t('calendar.filterUnassigned'), active: state.people.has(UNASSIGNED) }] : [],
  });
}

/**
 * Rows für das Ebenen-Blatt. Die Waste-Zeile bekommt, solange ihre Ebene AN
 * ist, eine eingerueckte Unterliste ihrer eigenen Typen direkt darunter - die
 * einzige Stelle in diesem Blatt mit echter Verschachtelung (sonst stehen
 * Ebenen/Personen als flache Geschwisterzeilen nebeneinander). Eigene
 * Funktion statt Inline-Map, weil dieselbe Regeneration nach dem Ein-/
 * Ausschalten der Waste-Ebene noch einmal gebraucht wird (siehe unten).
 */
export function buildLayerRowsHtml(layers: LayerRow[]) {
  return layers.map((row) => {
    const rowHtml = toggleRowHtml({
      label: row.label,
      checked: row.checked,
      swatchColor: row.color,
      control: 'switch',
      attrs: { 'data-filter-layer': row.key },
    });
    if (row.key !== 'waste' || !state.layerWaste) return rowHtml;
    const typeRows = wasteTypeOptions().map((wt) => toggleRowHtml({
      label: wt.name ?? '',
      checked: state.wasteVisibleTypeIds.size === 0 || state.wasteVisibleTypeIds.has(wt.id),
      swatchColor: wt.color,
      control: 'switch',
      attrs: { 'data-filter-waste-type': String(wt.id) },
    })).join('');
    return typeRows ? `${rowHtml}<div class="cal-filters__nested">${typeRows}</div>` : rowHtml;
  }).join('');
}

/**
 * Das Filterblatt des Kalenders - der EINE Baustein (utils/filter-sheet.js,
 * D2) wie in den Aufgaben: Personen als Chips mit „Mir zugewiesen" als erstem
 * Schalter darueber, Kalender und Ebenen als Schalter, die Darstellung
 * abgesetzt am Ende, „Filter zuruecksetzen" in der Fusszeile. Am Desktop
 * haengt es als Popover am Knopf (`anchor`), schmaler ist es das Blatt.
 *
 * Bis zu diesem Umbau baute der Kalender Blatt und Popover selbst (Haken
 * statt Chips, eigene Popover-Klasse, eigener Reset-Text) - das Vorbild, von
 * dem der Baustein abgeschrieben war, lief daneben weiter.
 */
/**
 * Personen und Kalender als Bedienelemente - EINE QUELLE fuer das Filterblatt
 * und die Seitenleiste ab ca. 1600px (Critique R19). Beide zeigen dieselben
 * Daten und denselben Zustand (`state.people`, `state.assignedToMe`,
 * `state.hiddenSources`); was eine Seite umlegt, steht danach auch auf der
 * anderen so.
 */
export function calendarFilterParts({ people = state.users ?? [], sources = calendarSources() }: { people?: CalendarUser[]; sources?: ReturnType<typeof calendarSources> } = {}) {
  // PERSONEN ZUERST, „Mir zugewiesen" als erster Schalter darin - dieselbe
  // Stelle wie im Aufgabenblatt. Am Wandtablett nicht: „mir" waere das
  // Display-Konto, dem nie ein Termin zugewiesen ist.
  const meRow = (people.length > 1 && state.currentUserId != null && !isDisplayUser(state.user))
    ? toggleRowHtml({
      label: t('calendar.assignedToMe'),
      icon: 'user',
      checked: state.assignedToMe,
      control: 'switch',
      attrs: { 'data-filter-mine': 'true' },
    })
    : '';
  // Je Kalender und Abo ein Schalter (#1064), mit der Farbe, die seine Termine
  // tragen. Neben den Ebenen, nicht in ihnen: eine Ebene ist eine Sorte Eintrag,
  // eine Quelle ist, woher ein gewoehnlicher Termin kommt.
  const sourceRows = sources.map((s) => toggleRowHtml({
    label: s.name || t('calendar.detailCalendar'),
    checked: !state.hiddenSources.has(s.key),
    swatchColor: s.color,
    control: 'switch',
    attrs: { 'data-filter-source': s.key },
  })).join('');
  // „KALENDER VERWALTEN" STEHT UNTER DER LISTE, die es verwaltet (Re-Critique
  // 2026-10-16, A2). Der Kopfknopf #cal-calendars wohnt im Aktions-Slot, und
  // den blendet calendar.css unter 1024px aus - Tablet und Telefon kamen an
  // Anlegen, Umfaerben und Sortieren nicht heran. Der Eintrag steht auf jeder
  // Breite, damit das Blatt ueberall gleich ist, und auch ohne Quelle: dann
  // legt man hier den ersten Kalender an.
  const manageRow = moduleAccess('calendar') === 'write'
    ? `<button type="button" class="filter-sheet__action" data-filter-manage-calendars aria-haspopup="dialog">
        <i data-lucide="calendar-cog" class="icon-md" aria-hidden="true"></i>
        <span>${t('calendar.manageCalendars')}</span>
      </button>`
    : '';
  return {
    meRow,
    peopleChips: people.length ? personFilterChipsHtml(people) : '',
    sourceRows,
    manageRow,
  };
}

/** The state field each toggleable layer writes (LAYER_STATE). */
type LayerField = 'layerHolidays' | 'layerSchool' | 'layerSchedule' | 'layerWaste' | 'layerBirthdays';

const LAYER_STATE: Record<string, [LayerField, string]> = {
  holidays:  ['layerHolidays',  LAYER_HOLIDAYS_KEY],
  school:    ['layerSchool',    LAYER_SCHOOL_KEY],
  schedule:  ['layerSchedule',  LAYER_SCHEDULE_KEY],
  waste:     ['layerWaste',     LAYER_WASTE_KEY],
  birthdays: ['layerBirthdays', LAYER_BIRTHDAYS_KEY],
};

/**
 * Ein umgelegter Schalter aus Filterblatt ODER Seitenleiste in den Zustand.
 * @returns {boolean} ob der Schalter einer der Filter war
 */
export function applyCalendarFilterInput(input: EventTarget | null, panel?: ParentNode | null, sources = calendarSources()) {
  if (!(input instanceof HTMLInputElement)) return false;
  const layerKey = input.dataset.filterLayer;
  if (layerKey && LAYER_STATE[layerKey]) {
    const [field, storageKey] = LAYER_STATE[layerKey];
    state[field] = input.checked;
    try { localStorage.setItem(storageKey, input.checked ? 'true' : 'false'); } catch {}
    // Die Typ-Unterliste haengt an state.layerWaste (buildLayerRowsHtml) -
    // sie muss beim Ein-/Ausschalten der Ebene live erscheinen/verschwinden,
    // nicht erst beim naechsten Oeffnen des Blatts.
    if (layerKey === 'waste') {
      const host = panel?.querySelector<HTMLElement>('#cal-filters-layers');
      if (host) {
        host.replaceChildren();
        host.insertAdjacentHTML('beforeend', buildLayerRowsHtml(availableLayers()));
        window.lucide?.createIcons({ el: host });
      }
    }
  } else if (input.dataset.filterWasteType) {
    const id = Number(input.dataset.filterWasteType);
    const options = wasteTypeOptions();
    // Der Sprung aus „alle" heraus: das erste Abwaehlen macht aus dem leeren
    // Set die Menge der uebrigen.
    if (state.wasteVisibleTypeIds.size === 0) {
      for (const wt of options) state.wasteVisibleTypeIds.add(wt.id);
    }
    if (input.checked) state.wasteVisibleTypeIds.add(id);
    else state.wasteVisibleTypeIds.delete(id);
    if (state.wasteVisibleTypeIds.size === options.length) state.wasteVisibleTypeIds.clear();
    persistWasteTypeFilter();
  } else if (input.dataset.filterScheduleDisplay) {
    state.scheduleDisplay = input.checked ? 'blocks' : 'compact';
    try { localStorage.setItem(SCHEDULE_DISPLAY_KEY, state.scheduleDisplay); } catch {}
  } else if (input.dataset.filterMobileFullWeek) {
    state.mobileFullWeek = input.checked;
    try { localStorage.setItem(MOBILE_FULL_WEEK_KEY, String(input.checked)); } catch {}
    // Zurueck aufs 3-Tage-Fenster kann das Fenster ueber die geladene Woche
    // hinausragen (Cursor am Sonntag, getWeekRange): nachladen, dann neu zeichnen.
    void reloadForView().then(() => calHooks.renderView!());
  } else if (input.dataset.filterMine) {
    state.assignedToMe = input.checked;
    try { localStorage.setItem(ASSIGNED_TO_ME_KEY, input.checked ? '1' : '0'); } catch {}
  } else if (input.dataset.filterSource) {
    const key = input.dataset.filterSource;
    if (input.checked) {
      state.hiddenSources.delete(key);
    } else {
      const quelle = sources.find((s) => s.key === key);
      state.hiddenSources.set(key, { name: quelle?.name ?? '', color: quelle?.color ?? null });
    }
    persistHiddenSources();
  } else {
    return false;
  }
  return true;
}

/**
 * PERSONEN-CHIPS: Klick statt `change`. Leeres Set heisst alle; wer wieder
 * ALLE waehlt, hat keinen Filter mehr - sonst bliebe einer aktiv, der nichts
 * wegnimmt, und der Zaehler am Knopf loege.
 * @returns {boolean} ob der Klick ein Personen-Chip war
 */
export function toggleCalendarPersonChip(chip: HTMLElement | null | undefined, root: HTMLElement, people: CalendarUser[] = state.users ?? []) {
  if (!chip) return false;
  const raw = chip.dataset.value;
  const id = raw === UNASSIGNED ? UNASSIGNED : Number(raw);
  if (state.people.has(id)) state.people.delete(id);
  else state.people.add(id);
  if (state.people.size === people.length + 1) state.people.clear();
  persistPeopleFilter();
  root.querySelectorAll<HTMLElement>('[data-filter="person"]').forEach((el) => {
    const v = el.dataset.value === UNASSIGNED ? UNASSIGNED : Number(el.dataset.value);
    const on = state.people.has(v);
    el.classList.toggle('filter-chip--active', on);
    el.setAttribute('aria-pressed', String(on));
  });
  return true;
}

export function openCalendarFilters() {
  const layers = availableLayers();
  const people = state.users ?? [];
  const sources = calendarSources();
  const asPopover = filtersAsPopover();
  const { meRow, peopleChips, sourceRows, manageRow } = calendarFilterParts({ people, sources });

  const groups = [];
  // Neben der Seitenleiste stehen Personen und Kalender dort - nicht ein
  // zweites Mal hier (railCarriesFilters).
  const rail = railCarriesFilters();
  if (!rail && (meRow || peopleChips)) groups.push({ heading: t('calendar.filtersPeople'), html: meRow + peopleChips });
  if (!rail && (sourceRows || manageRow)) groups.push({ heading: t('calendar.filtersSources'), html: sourceRows + manageRow });

  const layerRows = buildLayerRowsHtml(layers);
  if (layerRows) groups.push({ heading: t('calendar.filtersLayers'), html: `<div id="cal-filters-layers">${layerRows}</div>` });

  // Der Anzeigemodus des Schichtplans ist KEIN Filter - er nimmt nichts weg,
  // er zeigt dasselbe anders. Deshalb abgesetzt am Ende (`variant: 'view'`),
  // wie „Gruppieren nach" im Aufgabenblatt. S-16: die Beschriftung nennt die
  // WIRKUNG, die Hinweiszeile darunter den AUS-Zustand (Vorgabe).
  // Die volle Telefonwoche gehoert in dieselbe Gruppe: auch sie nimmt nichts
  // weg. Nur am Telefon - am Desktop zeigt die Woche ohnehin sieben Tage.
  let displayHtml = '';
  if (window.matchMedia?.(MOBILE_MEDIA_QUERY).matches) {
    displayHtml += toggleRowHtml({
      label: t('calendar.mobileFullWeek'),
      checked: state.mobileFullWeek,
      control: 'switch',
      attrs: { 'data-filter-mobile-full-week': 'true' },
    }) + `<p class="form-hint">${t('calendar.mobileFullWeekHint')}</p>`;
  }
  if (scheduleEnabled()) {
    displayHtml += toggleRowHtml({
      label: t('schedule.fullBlocks'),
      checked: state.scheduleDisplay === 'blocks',
      control: 'switch',
      attrs: { 'data-filter-schedule-display': 'true' },
    }) + `<p class="form-hint">${t('schedule.fullBlocksHint')}</p>` + scheduleLegendHtml();
  }
  if (displayHtml) {
    groups.push({ heading: t('calendar.filtersDisplay'), variant: 'view', html: displayHtml });
  }

  // Nach jeder Wahl: Kopf (Zaehler) und Ansicht neu. Der Kopf baut seinen
  // Knopf neu - offen bleibt das Popover trotzdem, es sucht ihn per `anchor`.
  // renderView() zeichnet die Seitenleiste mit (dieselben Schalter).
  const afterChange = () => {
    calHooks.renderToolbar!();
    if (asPopover) calState._container?.querySelector('#cal-filters')?.setAttribute('aria-expanded', 'true');
    calHooks.renderView!();
  };

  const onChange = (input: EventTarget | null, panel: HTMLElement) => {
    if (applyCalendarFilterInput(input, panel, sources)) afterChange();
  };

  const onReset = () => {
    state.layerHolidays = true;
    state.layerSchool = true;
    state.layerSchedule = true;
    // Reset heisst "auf die Vorgabe zurueck", nicht "alles an" - und Waste'
    // eigene Vorgabe ist AUS (siehe state.layerWaste weiter oben).
    state.layerWaste = false;
    state.wasteVisibleTypeIds.clear();
    state.layerBirthdays = true;
    // Zurueckgesetzt wird, was das Blatt zeigt: neben der Seitenleiste
    // gehoeren Personen und Kalender ihr und bleiben stehen.
    if (!rail) {
      state.assignedToMe = false;
      state.people.clear();
      state.hiddenSources.clear();
      persistHiddenSources();
    }
    try {
      localStorage.setItem(LAYER_HOLIDAYS_KEY, 'true');
      localStorage.setItem(LAYER_SCHOOL_KEY, 'true');
      localStorage.setItem(LAYER_SCHEDULE_KEY, 'true');
      localStorage.setItem(LAYER_WASTE_KEY, 'false');
      localStorage.removeItem(WASTE_VISIBLE_TYPES_KEY);
      localStorage.setItem(LAYER_BIRTHDAYS_KEY, 'true');
      if (!rail) localStorage.setItem(ASSIGNED_TO_ME_KEY, '0');
    } catch {}
    if (!rail) persistPeopleFilter();
    calHooks.renderToolbar!();
    calHooks.renderView!();
  };

  // `dirtyGuard: false` setzt der Baustein: ein ANSICHTSBLATT, jeder Schalter
  // wirkt beim Umlegen sofort, es gibt nichts zu verwerfen.
  const panel = openFilterSheet({
    title: t('calendar.filters'),
    groups,
    onChange,
    onReset,
    anchor: () => calState._container?.querySelector('#cal-filters') ?? null,
  });
  if (!panel) return;

  // Erst das Blatt zu, dann der Dialog: so merkt sich der Dialog den
  // Filterknopf als Rueckkehrziel und nicht einen Knopf im geschlossenen Blatt.
  panel.querySelector('[data-filter-manage-calendars]')?.addEventListener('click', () => {
    if (panel.matches('[popover]')) panel.hidePopover?.();
    else closeModal({ force: true });
    openLocalCalendarsModal();
  });

  panel.addEventListener('click', (e) => {
    if (toggleCalendarPersonChip((e.target as Element).closest?.<HTMLElement>('[data-filter="person"]'), panel, people)) afterChange();
  });
}

/**
 * Der gespeicherte Personenfilter, GEGEN DEN HAUSHALT GEPRUEFT.
 *
 * Eine gespeicherte ID, die es nicht mehr gibt (Mitglied entfernt), waere ein
 * Filter, den kein Haekchen im Blatt mehr zurueckstellen kann: der Kalender
 * bliebe leer, das Blatt zeigte lauter aktive Haekchen, und der Zaehler am
 * Knopf naennte einen Filter ohne sichtbare Ursache. Deshalb faellt jede
 * unbekannte ID beim Laden weg - und wenn danach alle oder keine uebrig sind,
 * ist es wieder „alle", also gar kein Filter.
 */
/**
 * Ist dieses Konto ein gekoppeltes Wandtablett? Dieselbe Frage wie
 * `actingAsDisplay()` der Aufgabenseite und `onDisplay` der Uebersicht.
 */
function isDisplayUser(user: CalendarViewer | null | undefined) {
  return user?.access_scope === 'display';
}

/**
 * Stellt die Ebenen-Schalter aus dem Speicher des Geraets wieder her. Alle
 * Ebenen sind Opt-out, die Muellabfuhr ist Opt-in (siehe state.layerWaste).
 */
export function restoreLayers() {
  state.layerHolidays = localStorage.getItem(LAYER_HOLIDAYS_KEY) !== 'false';
  state.layerSchool   = localStorage.getItem(LAYER_SCHOOL_KEY)   !== 'false';
  state.layerBirthdays = localStorage.getItem(LAYER_BIRTHDAYS_KEY) !== 'false';
  state.layerSchedule = localStorage.getItem(LAYER_SCHEDULE_KEY) !== 'false';
  // Opt-in statt Opt-out (siehe state.layerWaste): AN nur, wenn der Haushalt
  // die Ebene selbst schon einmal eingeschaltet hat.
  state.layerWaste     = localStorage.getItem(LAYER_WASTE_KEY)     === 'true';
}

/**
 * „Mir zugewiesen" aus dem Geraetespeicher lesen (#1808).
 *
 * EIN DISPLAY HAT KEIN „MIR": dem Display-Konto weist nie jemand einen Termin
 * zu (#1207), der Filter liesse den Kalender dort leer. Der Schluessel liegt
 * aber im Browser und nicht am Konto - wer am selben Geraet vorher als Mensch
 * angemeldet war, hinterlaesst ihn, und das Koppeln raeumt ihn nicht weg. Er
 * wird deshalb HIER uebergangen statt geloescht: meldet sich am Geraet wieder
 * ein Mensch an, gilt seine Wahl weiter.
 */
export function restoreAssignedToMe(user: CalendarViewer | null | undefined) {
  if (isDisplayUser(user)) return false;
  try { return localStorage.getItem(ASSIGNED_TO_ME_KEY) === '1'; } catch { return false; }
}

export function restorePeopleFilter(users: CalendarUser[] | null | undefined) {
  const known = new Set<number | string>((users ?? []).map((u) => u.id));
  // „Nicht zugewiesen" gehoert zur Achse (#1064) - ohne diesen Eintrag fiele er
  // beim Laden als unbekannte ID weg.
  known.add(UNASSIGNED);
  let stored;
  try { stored = JSON.parse(localStorage.getItem(PEOPLE_FILTER_KEY) ?? '[]'); } catch { stored = []; }
  if (!Array.isArray(stored)) return new Set();
  const valid = stored.map((id) => (id === UNASSIGNED ? id : Number(id))).filter((id) => known.has(id));
  if (valid.length === 0 || valid.length === known.size) return new Set();
  return new Set(valid);
}

function persistPeopleFilter() {
  try {
    if (state.people.size === 0) localStorage.removeItem(PEOPLE_FILTER_KEY);
    else localStorage.setItem(PEOPLE_FILTER_KEY, JSON.stringify([...state.people]));
  } catch {}
}

/** Der Speicherschluessel je Nutzer; ohne angemeldeten Nutzer wird nichts gemerkt. */
function hiddenSourcesKey(userId: number | null | undefined) {
  return userId == null ? null : `${HIDDEN_SOURCES_KEY}:${userId}`;
}

/**
 * Die ausgeblendeten Quellen dieses Nutzers aus dem Geraet (#1064).
 *
 * Anders als beim Personenfilter gibt es hier keine Liste, gegen die sich
 * pruefen liesse: die Quellen kennt die Seite nur ueber die geladenen Termine.
 * Eine inzwischen geloeschte Quelle bleibt deshalb unter ihrem gemerkten Namen
 * im Blatt stehen, bis jemand sie wieder einschaltet oder alle Filter aufhebt -
 * sichtbar und mit Rueckweg, statt still weiter zu filtern.
 */
export function restoreHiddenSources(userId: number | null | undefined) {
  const quellen = new Map();
  const schluessel = hiddenSourcesKey(userId);
  if (!schluessel) return quellen;
  let stored;
  try { stored = JSON.parse(localStorage.getItem(schluessel) ?? '[]'); } catch { stored = []; }
  if (!Array.isArray(stored)) return quellen;
  for (const eintrag of stored) {
    if (!eintrag || !/^(?:cal|sub|local):\d+$/.test(String(eintrag.key))) continue;
    // Die Farbe landet als Scheibe im Blatt; aus dem Speicher nur, was eine Farbe ist.
    const color = /^#[0-9a-f]{3,8}$/i.test(String(eintrag.color ?? '')) ? eintrag.color : null;
    quellen.set(eintrag.key, { name: String(eintrag.name ?? ''), color });
  }
  return quellen;
}

export function persistHiddenSources() {
  const schluessel = hiddenSourcesKey(state.user?.id);
  if (!schluessel) return;
  try {
    if (state.hiddenSources.size === 0) localStorage.removeItem(schluessel);
    else localStorage.setItem(schluessel, JSON.stringify([...state.hiddenSources].map(([key, merk]) => ({ key, ...merk }))));
  } catch {}
}
