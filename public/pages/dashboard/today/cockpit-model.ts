import { todaySheetContext, speakingSourceIds, collectSourceRows, composeTodaySheet, codaAllowed } from '/utils/today-sheet.ts';
import { t, formatTime } from '/i18n.js';
import { relativeDateLabel } from '/utils/day-label.ts';
import { html, nothing } from 'lit-html';
import { addLocalDays } from '/shared/date.ts';
import { zonedDateKey, zonedTimeKey } from '/shared/timezone.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { isSoloHousehold } from '/utils/household.ts';
import { toggleRegion } from '/utils/collapse.ts';
import { moduleIconHTML } from '/nav-icons.ts';
import { firstStepsActive } from '/utils/first-steps.ts';
import { isModuleDisabled } from '/shell/modules.ts';
import { calendarEventRoute, eventOccurrenceDateKey, eventStartDate } from '../events.ts';
import { formatDateTime } from '../format.ts';
import { foreign } from '../markup.ts';
import { overviewState } from '../state.ts';
import type { OverviewData, OverviewMember } from '../state.ts';
import { onPhoneStage } from '../tile-grid.ts';
import { shoppingSoleListRoute } from '../tiles/metrics.ts';
import { OVERDUE_GROUP_MIN, PROGRAM_ROW_CAP, buildTodayProgram, phoneProgramCap, renderTodayRow } from './program.ts';
import type { TodayRow } from './program.ts';
import { TIMELINE_PROGRAM_KINDS, buildTodayTimeline, revealTodayPeekTarget, timelineRowKeys, timelineSheetRows } from './timeline.ts';
import type { TodayTimeline } from './timeline.ts';

/** One widget of the dashboard layout, as the today parts read it: its id and whether it shows. */
export interface WidgetEntry {
  id: string;
  visible?: boolean;
  options?: { scope?: string };
}

/** The window as the shell exposes it to this module (only the call made here). */

/** What composeTodaySheet returns: the shown rows, all rows, the overflow, and the lead's shown count. */
interface ComposedSheet {
  rows: TodayRow[];
  allRows: TodayRow[];
  overflow: number;
  openCount: number;
  leadShown: number;
}

function groupOverdueRows(rows: TodayRow[]): TodayRow[] {
  // Fremde Aufgaben eines Kindes (`othersOnly`) gehen nicht in die Gruppe, die
  // oben steht - sie bleiben einzeln am Ende des Blatts.
  const overdue = rows.filter((row) => row.kind === 'task' && row.overdue && !row.othersOnly);
  if (overdue.length < OVERDUE_GROUP_MIN) return rows;
  const seen = new Set();
  const people: OverviewMember[] = [];
  for (const row of overdue) {
    // JEDE zugewiesene Person, nicht nur das eine Gesicht der Zeile (#1828):
    // eine Aufgabe fuer zwei geht beide an.
    const assigned = (Array.isArray(row.people) && row.people.length ? row.people : [row.who]) as OverviewMember[];
    for (const person of assigned) {
      const id = person?.id;
      if (id == null || seen.has(id)) continue;
      seen.add(id);
      // renderAvatarStack liest `color`, die Zeilen tragen `avatar_color`.
      people.push({ ...person, color: person.color ?? person.avatar_color } as OverviewMember);
    }
  }
  const group: TodayRow = {
    kind: 'overdue',
    objectId: null,
    members: overdue,
    people,
    sortKey: '00:00',
    timeLabel: '',
    overdue: true,
    title: t('dashboard.todayOverdueCount', { count: overdue.length }),
    sub: t('nav.tasks'),
    icon: 'check-square',
    tone: 'task',
    route: '/tasks?due=today',
    who: null,
    priority: 10,
    open: true,
  };
  return [group, ...rows.filter((row) => !overdue.includes(row))];
}

/**
 * DAS TAGESPROGRAMM ALS MODELL, EINMAL FUER ZWEI FLAECHEN.
 *
 * Es gibt zwei Darstellungen desselben Tages: das Cockpit im normalen
 * Dashboard (Arm-Laenge, bedienbar) und die Wand (zwei Meter, reine Anzeige).
 * Was auf beiden STEHT, ist dieselbe Frage - Deckel, Ausblick, Einkaufszeile,
 * Coda. Zwei Renderer, die diese Regeln je eigenstaendig noch einmal
 * formulieren, waeren die zweite Wahrheit, gegen die der Wand-Modus als
 * Zustand statt als Route gebaut ist. Deshalb steht die Antwort hier und die
 * Form dort.
 *
 * @returns {{rows: object[], overflow: number, state: object|null,
 *            shopping: object|null, coda: string|null}}
 */
/** Der Blatt-Kontext - Cockpit, Wand und Kennzahlreihe fragen denselben. */
function todaySheetContextFor(cfg: WidgetEntry[], now: Date, existing: TodayRow[] = [], { isDisplay = false }: { isDisplay?: boolean } = {}) {
  const todayKey = zonedDateKey(now);
  const healthScope = cfg.find((w) => w.id === 'health')?.options?.scope ?? null;
  return todaySheetContext({
    todayKey,
    tomorrowKey: addLocalDays(todayKey, 1),
    nowTime: zonedTimeKey(now),
    cfg,
    isModuleDisabled: (module: string) => Boolean(isModuleDisabled(module)),
    existing,
    isDisplay,
    healthScope,
  });
}

/** Die Quellen, die im Heute-Blatt gerade eine Zeile tragen (siehe speakingSourceIds). */
export function todaySheetSpeaks(data: OverviewData | null | undefined, cfg: WidgetEntry[], now: Date = new Date()) {
  return speakingSourceIds(data, todaySheetContextFor(cfg, now));
}

/**
 * Spricht eine Domaene im Heute-Blatt? Kein Echo: ist das Modul-Widget einer
 * Domaene sichtbar, entfallen ihre Programm-Zeilen - jede Domaene hat genau
 * eine Repraesentation (Cockpit ODER Widget), statt dieselbe Aufgabe/Termin
 * doppelt zu zeigen. Die Zeitleiste fragt dieselbe Regel, bevor es das Modell
 * gibt.
 */
export function todayDomainSpeaks(cfg: WidgetEntry[] | null | undefined, module: string) {
  const widgetShown = Array.isArray(cfg) && cfg.some((w) => w.id === module && w.visible);
  return !isModuleDisabled(module) && !widgetShown;
}

/**
 * DIE WAND RECHNET WIE DAS COCKPIT UNTER DER BREITEN BUEHNE (R24, Uebergabe
 * aus S1 zu Critique G1-Uebersicht-P2-1). Ohne Leiste deckelte die Wand
 * „offen zuerst": dieselben Daten zeigten bei 1440 das Sportfest, bei 1024
 * nicht - offene Aufgaben drueckten es hinter „+N weitere", und Filmabend
 * fehlte in beiden. Jetzt fuehren die Eintraege der Zeitleiste (Termine und
 * Mahlzeiten; Ganztaegiges vorn, dann chronologisch), der Rest folgt - der
 * Deckel kuerzt zuerst den Rest. Dieselben Riegel wie im Cockpit, nur ohne
 * Kachel-Konfiguration. Eine eigene Schicht kennt die Wand nicht: sie fragt
 * die Haushaltsfassung der Daten, ein Wandtablet ist keine Person.
 */
export function wallTimelineOptions(data: OverviewData | null | undefined, now: Date = new Date()) {
  if (!todayDomainSpeaks([], 'calendar')) return {};
  return {
    timeline: buildTodayTimeline(data, { now, includeMeals: todayDomainSpeaks([], 'meals'), includeShifts: todayDomainSpeaks([], 'schedule') }),
    timelineRows: true,
  };
}

export function buildTodayCockpitModel(data: OverviewData | null | undefined, cfg: WidgetEntry[] = [], {
  cap = onPhoneStage() ? phoneProgramCap() : PROGRAM_ROW_CAP,
  now = new Date(),
  groupOverdue = onPhoneStage(),
  isDisplay = false,
  timeline = null,
  // Breit (false) verlassen die Eintraege der Leiste die Liste; darunter
  // (true) SIND ihre kommenden Eintraege die Zeilen (timelineSheetRows).
  timelineRows = false,
  viewer = overviewState.viewer,
}: {
  cap?: number;
  now?: Date;
  groupOverdue?: boolean;
  isDisplay?: boolean;
  timeline?: TodayTimeline | null;
  timelineRows?: boolean;
  viewer?: OverviewMember | null;
} = {}) {
  const widgetShown = (id: string) => Array.isArray(cfg) && cfg.some((w) => w.id === id && w.visible);
  const domainInCockpit = (module: string) => todayDomainSpeaks(cfg, module);

  const includeTasks = domainInCockpit('tasks');
  const includeCalendar = domainInCockpit('calendar');
  const includeMeals = domainInCockpit('meals');
  const includeShopping = domainInCockpit('shopping');

  const program = buildTodayProgram(data, { includeTasks, includeCalendar, includeMeals, now, viewer });
  // Unter der breiten Buehne kommen Termine, Mahlzeiten und die eigene
  // Schicht aus der Leiste (timelineSheetRows), nicht aus `upcomingEvents`
  // und der einen Mahlzeit des Programms. Ohne Kalender im Blatt gibt es
  // keine Leiste und keinen Tausch.
  const rowsFromTimeline = timelineRows && includeCalendar;
  if (rowsFromTimeline) {
    program.rows = [
      ...program.rows.filter((row) => !TIMELINE_PROGRAM_KINDS.has(row.kind)),
      ...timelineSheetRows(data, timeline, now),
    ];
  }

  // Die uebrigen Quellen des Blatts (Dosen, Freigaben, Abfuhr, Geburtstag,
  // Schicht, Erinnerungen, Haushaltshilfe) sprechen ueber den Beitrags-Vertrag
  // in utils/today-sheet.ts - mit denselben drei Riegeln wie oben
  // (Modulschalter, Recht, Kein-Echo) und derselben Zeilenform. Cockpit und
  // Wand fragen beide hier; die Wand reicht nur keine Kachel-Konfiguration mit.
  const sheetContext = todaySheetContextFor(cfg, now, program.rows, { isDisplay });
  const contributed = collectSourceRows(data, sheetContext);
  // DER TERMIN STEHT EINMAL (Ulas, 2026-10-26). Traegt die Zeitleiste einen
  // Termin als Block, verlaesst seine Zeile die Liste: der Block klappt sie
  // unter der Leiste auf (renderTodayTimeline). Ganztaegiges hat keinen Block
  // und bleibt. `existing` oben sieht weiter alle Zeilen - eine Erinnerung an
  // einen Termin der Leiste bleibt so dessen Echo und keine eigene Zeile.
  // Seit der Critique (Befund 3) gilt das fuer alles, was die Leiste traegt:
  // Termin, ganztaegiger Termin, Mahlzeit, die eigene Schicht.
  // Unter der breiten Buehne stehen die Eintraege der Leiste schon in
  // `program.rows`; die Beitraege verlieren nur ihre Doppel (die Schicht).
  const inTimeline = timelineRowKeys(timeline);
  const notInTimeline = (row: TodayRow) => !inTimeline.has(`${row.kind}:${row.objectId}`);
  const listed = inTimeline.size && !rowsFromTimeline ? program.rows.filter(notInTimeline) : program.rows;
  // ZWEI TEILE (D6, composeTodaySheet): unter der breiten Buehne fuehren die
  // Eintraege der Leiste, der Rest steht unter „Ausserdem heute". Der erste
  // Eintrag mit Uhrzeit - was gerade laeuft, sonst das Naechste - bleibt
  // unter jedem Deckel sichtbar, auch wenn Ganztaegiges ihn fuellt.
  const lead = rowsFromTimeline ? listed.filter((row) => row.timelineKey) : null;
  const own = lead ? listed.filter((row) => !row.timelineKey) : listed;
  const programRows = groupOverdue ? groupOverdueRows(own) : own;
  const anchor = (lead ?? []).reduce<TodayRow | null>((best, row) => (/^\d{2}:\d{2}$/.test(String(row.sortKey))
    && row.sortKey > '00:02'
    && (!best || row.sortKey < best.sortKey) ? row : best), null);
  const sheet = composeTodaySheet([...programRows, ...(inTimeline.size ? contributed.rows.filter(notInTimeline) : contributed.rows)], { cap, lead: lead as null, anchor: anchor as null }) as ComposedSheet;
  const visibleRows = sheet.rows;
  const overflow = sheet.overflow;

  // Ausblick über heute hinaus: das chronologisch Nächste aus Termin UND
  // fälliger Aufgabe - die Beruhigung darf nicht um Mitternacht enden
  // (Critique P3: „nichts mehr" bei morgen früh fälligem Zettel wäre eine
  // falsche Entwarnung). Jede Quelle spricht nur, wenn ihre Domäne im
  // Cockpit spricht.
  const outlookEvent = includeCalendar ? program.nextUpcoming : null;
  const outlookTask = includeTasks ? program.nextDueTask : null;
  let outlook: { sub: string; route: string | null } | null = null;
  if (outlookEvent || outlookTask) {
    const eventStart = outlookEvent ? eventStartDate(outlookEvent) : null;
    const eventTimed = outlookEvent && !outlookEvent.all_day && eventStart && String(outlookEvent.start_datetime).length > 10;
    // Die Uhrzeit ueber die Anzeigezone, nicht ueber die Browser-Getter des
    // Dates: in `start_datetime` liegen zonenlose Wanduhrzeit und echte Instants
    // in einer Spalte, und fuer die zweite Sorte kippte der Vergleich mit
    // `taskKey` um den Zonenoffset (#851).
    const eventKey = outlookEvent
      ? `${eventOccurrenceDateKey(outlookEvent)}T${eventTimed ? zonedTimeKey(outlookEvent.start_datetime) : '00:00'}`
      : null;
    const taskKey = outlookTask
      ? `${outlookTask.due_date}T${outlookTask.due_time ? String(outlookTask.due_time).slice(0, 5) : '23:59'}`
      : null;
    if (eventKey && (!taskKey || eventKey <= taskKey)) {
      const when = eventTimed
        ? formatDateTime(outlookEvent.start_datetime)
        : relativeDateLabel(eventOccurrenceDateKey(outlookEvent));
      outlook = {
        sub: t('dashboard.todayNextUp', { event: `${when} · ${outlookEvent!.title}` }),
        route: calendarEventRoute(outlookEvent),
      };
    } else {
      // Faelligkeit ist zonenlose Wanduhrzeit: Key und Stempel, kein Date.
      const dueDay = String(outlookTask!.due_date).slice(0, 10);
      const dueTime = outlookTask!.due_time ? String(outlookTask!.due_time).slice(0, 5) : null;
      const when = dueTime
        ? `${relativeDateLabel(dueDay)}, ${formatTime(`${dueDay}T${dueTime}`)}`
        : relativeDateLabel(dueDay);
      outlook = {
        sub: t('dashboard.todayNextUp', { event: `${when} · ${outlookTask!.title}` }),
        route: '/tasks',
      };
    }
  }

  // Ein leerer Tag spricht, statt zu verschwinden (Critique P2): „Alles
  // erledigt", wenn heute Fälliges bereits geschafft ist, sonst „Heute frei" -
  // mit dem Ausblick als beruhigendem Untertitel. Beides nur, wenn die
  // tragende Domäne überhaupt im Cockpit spricht: neben einem sichtbaren
  // Kalender-Widget wäre „Heute frei" eine fremde Behauptung.
  //
  // S-18 (UX-Audit): dieselbe Regel gilt fuer eine sichtbare Schichtplan-
  // Kachel. "Heute frei"/"Fuer heute alles erledigt" pruefte bisher nur
  // Aufgaben/Kalender - eine Person mit einer echten Schicht heute sah
  // trotzdem eine dieser Behauptungen direkt neben der eigenen Kachel, die
  // etwas anderes zeigte. Beide Zweige (nicht nur "frei") entfallen deshalb,
  // sobald die Kachel selbst fuer Schichtplan spricht - kein neuer Programm-
  // Zeilen-Import noetig, das widerspraeche dem "genau eine Repraesentation
  // je Domaene" oben.
  // isModuleDisabled() zusaetzlich zu widgetShown() (Review zu #1099, wie
  // domainInCockpit() oben): eine abgeschaltete Schedule-Kachel kann in einem
  // stehengebliebenen Layout weiterhin `visible: true` tragen, obwohl sie
  // nichts mehr zeigt - ohne den Modul-Check wuerde das "Heute frei"/"Fuer
  // heute alles erledigt" faelschlich unterdrueckt, obwohl gar keine
  // Schichtplan-Kachel mehr etwas behauptet.
  const scheduleWidgetVisible = !isModuleDisabled('schedule') && widgetShown('schedule');
  let state: { title: string; sub: string; icon: string; route: string | null } | null = null;
  // Steht in der Leiste noch etwas aus, ist der Tag weder frei noch durch.
  const timelineAhead = (timeline?.lanes ?? []).some((lane) => lane.items.some((item) => item.state !== 'past'));
  if (!sheet.allRows.length && !scheduleWidgetVisible && !timelineAhead) {
    // „Alles erledigt" sagt auch eine Quelle, deren Offenes heute geschafft
    // ist (alle Dosen genommen) - sonst hiesse derselbe Tag „Heute frei".
    const sayAllDone = (includeTasks && program.tasksDoneToday > 0) || contributed.settled;
    // EIN NEUER HAUSHALT IST NICHT FREI, SONDERN LEER (R24, Critique G6 P2-2).
    // Nach der Einrichtung stand "Heute frei" ueber einer Uebersicht ohne einen
    // einzigen Eintrag. Solange die Erste-Schritte-Karte laeuft und nichts
    // kommt, sagt die Zeile das: noch nichts geplant, und was hier erscheint.
    const fresh = !sayAllDone && !outlook && firstStepsActive();
    if (sayAllDone || includeCalendar) {
      state = {
        title: sayAllDone ? t('dashboard.todayAllDone') : t(fresh ? 'dashboard.todayNothingPlanned' : 'dashboard.todayFree'),
        sub: fresh ? t('dashboard.todayNothingPlannedSub') : (outlook?.sub ?? ''),
        icon: sayAllDone ? 'check-circle' : fresh ? 'calendar-plus' : 'sparkles',
        route: outlook?.route ?? null,
      };
    }
  }

  // Einkauf bleibt die zeitlose Schlusszeile - nur wenn etwas offen ist.
  const shopping = includeShopping && program.openShoppingCount > 0
    ? {
        kind: 'shopping',
        objectId: null,
        timeLabel: '',
        title: t('dashboard.todayShoppingCount', { count: program.openShoppingCount }),
        sub: t('dashboard.todayShopping'),
        icon: 'shopping-cart',
        tone: 'shopping',
        route: shoppingSoleListRoute(data),
        who: null,
      } as TodayRow
    : null;

  // Abschluss-Zeile (Peak-End): das beruhigende „danach nichts mehr" - aber nur,
  // wenn das Programm wirklich vollständig ist. Neben „+N weitere" wäre sie
  // gelogen, und unter der Zustands-Zeile wäre sie eine Doppelung. Ist MORGEN
  // eine Aufgabe fällig, sagt die Coda es dazu - sonst wäre „nichts mehr" um
  // 21 Uhr eine falsche Entwarnung (Critique P3). Nur morgen, nicht später:
  // eine Frist in drei Tagen ist keine Falle.
  //
  // Seit dem Beitrags-Vertrag ausserdem nur, wenn keine Zeile mehr OFFEN ist
  // (`codaAllowed`): unter einer offenen Dosis, einer wartenden Freigabe oder
  // der Tonne am Morgen ist „nichts mehr" keine Entwarnung, sondern ein
  // Widerspruch zur Zeile darueber.
  // Die Coda schliesst auch eine Leiste ab, deren Termine noch ausstehen und
  // deren Zeilen deshalb nicht in der Liste stehen - sonst fiele unter einem
  // Tag nur aus Terminen die Warnung vor der Morgen-Frist weg (Critique P3).
  let coda: string | null = null;
  if (codaAllowed(sheet) || (timelineAhead && !sheet.allRows.length)) {
    const tomorrowKey = sheetContext.tomorrowKey;
    const tomorrowTask = includeTasks && program.nextDueTask?.due_date === tomorrowKey ? program.nextDueTask : null;
    coda = tomorrowTask
      ? t('dashboard.todayNothingElseTomorrow', { title: tomorrowTask.title })
      : t('dashboard.todayNothingElse');
  }

  // `allRows` ist NICHT dasselbe wie `rows`: der Deckel entscheidet, was zu
  // SEHEN ist, nicht, was heute ansteht. „Wer heute dran ist" zaehlt ueber den
  // ganzen Tag - sonst verschwaende jemand aus der Antwort, nur weil seine
  // Zeilen hinter dem Deckel liegen.
  const hidden = sheet.allRows.filter((row) => !visibleRows.includes(row));
  const moreRoute = overflow > 0 ? todayMoreRoute(hidden, sheetContext.todayKey!) : null;
  // `lead`: wie viele Zeilen der Leiste es gibt und wie viele davon stehen
  // (D6) - die verdeckten folgen in `hiddenRows` derselben Gliederung.
  const leadPart = lead ? { shown: sheet.leadShown, total: lead.length } : null;
  return { rows: visibleRows, allRows: sheet.allRows, hiddenRows: hidden, overflow, moreRoute, state, shopping, coda, includeCalendar, includeTasks, lead: leadPart };
}

/* „+N WEITERE HEUTE" FUEHRT DORTHIN, WO DIE VERSTECKTEN ZEILEN STEHEN
 * (Re-Critique 2026-09-27, A7 P2-9). Die Fusszeile war ein `<div>`: sie sagte,
 * dass es mehr gibt, und liess keinen Weg dorthin.
 *
 * EIN LINK NUR, WENN DIE ZIELANSICHT ALLE VERDECKTEN ZEILEN ZEIGT (Codex an
 * #1485). Die erste Fassung waehlte bei gemischten Quellen „das Naechstbeste":
 * Aufgabe plus Dosis fuehrte in die Aufgabenliste, Termin plus Abfuhr an den
 * Kalendertag - der Link versprach „+2 weitere" und zeigte eine davon. Jetzt:
 *   - nur Aufgaben: die Aufgabenliste mit `?due=today` (offen und bis heute
 *     faellig, Ueberfaelliges eingeschlossen - genau die Zeilen dieses Blatts),
 *   - Termine und heute faellige Aufgaben: der Kalendertag, der beides zeigt
 *     (eine UEBERFAELLIGE Aufgabe steht dort nicht),
 *   - ein anderes Modul allein, alle Zeilen mit demselben Ziel: dieses Ziel
 *     samt Filter,
 *   - sonst `null`: die Fusszeile wird ein Knopf, der die verdeckten Zeilen an
 *     Ort und Stelle aufklappt (renderTodayCockpit, wireTodayMore).
 * Ein Termin nennt in seiner Zeile genau EIN Vorkommen (`open=`); fuer mehrere
 * ist der Tag das ehrliche Ziel. */
export function todayMoreRoute(hiddenRows: TodayRow[], todayKey: string) {
  if (!hiddenRows.length || hiddenRows.some((row) => !row?.route)) return null;
  const routes = hiddenRows.map((row) => String(row.route));
  const base = (route: string) => route.split('?')[0];
  const bases = new Set(routes.map(base));
  if (bases.size === 1 && bases.has('/tasks')) return '/tasks?due=today';
  const calendarShowsAll = [...bases].every((b) => b === '/calendar' || b === '/tasks')
    && hiddenRows.every((row) => base(String(row.route)) !== '/tasks' || !row.overdue);
  if (calendarShowsAll) return `/calendar?date=${encodeURIComponent(todayKey)}`;
  return new Set(routes).size === 1 ? routes[0] : null;
}

/** Aufgeklappt bleibt aufgeklappt, auch wenn ein Refresh das Blatt neu zeichnet. */
export let todayMoreOpen = false;
export let todayOverdueOpen = false;

/**
 * Die Sammelzeile der Ueberfaelligen (groupOverdueRows): dieselbe Anatomie wie
 * jede Heute-Zeile - Siegel, Titel, Untertitel, Detail am Ende -, aber ein
 * Aufklapp-Knopf statt eines Wegs. Das Detail am Ende ist, wen es angeht
 * (gestapelte Avatare, im Solo-Haushalt nichts), und ein Chevron, das sich
 * wie beim „+N weitere"-Knopf dreht. Die aufgeklappten Zeilen tragen kein
 * zweites „Ueberfaellig": die Sammelzeile hat es einmal gesagt.
 */
export function renderTodayOverdueGroup(row: TodayRow, open: boolean) {
  const who: OverviewMember[] = isSoloHousehold() ? [] : (row.people ?? []);
  // Avatarstapel und Siegelzeichen bauen user-multi-select.ts und nav-icons.js als String.
  const people = who.length ? foreign(renderAvatarStack(who, { size: 24, maxVisible: 3 })) : nothing;
  // Die Avatare sind Bild; wen die Zeile angeht, spricht der Name dahinter.
  const names = who.length ? html`<span class="sr-only">, ${who.map((p) => p.display_name ?? '').join(', ')}</span>` : nothing;
  const button = html`<button type="button" class="today-cockpit-card today-cockpit-card--${row.tone} today-cockpit-card--group" data-today-overdue
          aria-expanded=${open ? 'true' : 'false'} aria-controls="today-cockpit-overdue">
      <span class="module-seal today-cockpit-card__icon">${foreign(moduleIconHTML(row.icon))}</span>
      <span class="today-cockpit-card__body">
        <strong class="today-cockpit-card__value">${row.title}</strong>
        <span class="today-cockpit-card__sub">${row.sub}</span>${names}
      </span>
      <span class="today-cockpit-card__trail" aria-hidden="true">${people}<i data-lucide="chevron-down" class="icon-sm today-cockpit__more-icon"></i></span>
    </button>`;
  const members = (row.members ?? []).map((member) => renderTodayRow({ ...member, timeLabel: '' }));
  return html`${button}<div class="today-cockpit__rows today-cockpit__rows--more today-cockpit__rows--group" id="today-cockpit-overdue" ?hidden=${!open}>${members}</div>`;
}

/** Die Sammelzeile klappt an Ort und Stelle, wie der „+N weitere"-Knopf. */
export function wireTodayOverdue(root: ParentNode) {
  root.querySelectorAll<HTMLElement>('[data-today-overdue]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const open = btn.getAttribute('aria-expanded') !== 'true';
      const region = root.querySelector<HTMLElement>(`#${btn.getAttribute('aria-controls')}`);
      toggleRegion(region, open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      todayOverdueOpen = open;
    });
  });
}

/**
 * Der Aufklapp-Knopf des Ueberlaufs: schaltet die verdeckten Zeilen an Ort und
 * Stelle, ohne das Blatt neu zu zeichnen - so bleibt der Fokus auf dem Knopf,
 * und ein zweiter Tipp klappt wieder zu.
 *
 * Unter der breiten Buehne steuert auch das Bild ueber den Zeilen dieselbe
 * Region (renderTodayPeek, `data-today-peek`): beide Knoepfe sagen
 * denselben Zustand, und nur der Tipp aufs Bild fuehrt danach zur ersten
 * kommenden Zeile. `+N weitere` behaelt den Fokus: das Aufgeklappte steht
 * direkt an ihm (schmal darueber, breit darunter), das Bild dagegen liegt
 * ueber allen Zeilen.
 */
export function wireTodayMore(root: ParentNode) {
  const toggles = [...root.querySelectorAll<HTMLElement>('[data-today-more]')];
  toggles.forEach((btn) => {
    btn.addEventListener('click', () => {
      const open = btn.getAttribute('aria-expanded') !== 'true';
      const controls = btn.getAttribute('aria-controls');
      const region = root.querySelector<HTMLElement>(`#${controls}`);
      const shown = toggleRegion(region, open);
      for (const toggle of toggles) {
        if (toggle !== btn && toggle.getAttribute('aria-controls') !== controls) continue;
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (!toggle.dataset.lessLabel) continue;
        const text = (open ? toggle.dataset.lessLabel : toggle.dataset.moreLabel) as string;
        const label = toggle.querySelector('span');
        // Das Bild traegt keinen Text, nur seinen Namen.
        if (label) label.textContent = text;
        else toggle.setAttribute('aria-label', text);
      }
      todayMoreOpen = open;
      if (open && btn.dataset.todayPeek != null) revealTodayPeekTarget(region, btn.dataset.peekTarget, shown);
    });
  });
}
