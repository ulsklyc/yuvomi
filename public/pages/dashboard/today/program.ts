import { t, formatTime } from '/i18n.js';
import { hasEventIcon, eventIconHtml } from '/utils/event-icon.js';
import { esc } from '/utils/html.js';
import { todayKey as householdToday } from '/shared/date.js';
import { nowFields, zonedTimeKey, zonedDateKey } from '/shared/timezone.js';
import { childDefaultWidgetConfig } from '/utils/dashboard-widgets.js';
import { whoMark } from '/utils/seal-pair.js';
import { moduleIconHTML } from '/nav-icons.js';
import { calendarEventRoute, eventCalendarName, eventHasEnded, eventOccurrenceDateKey, householdNowStamp, overviewEventSpan, overviewEventTime, wallEventEnd } from '../events.ts';
import type { EventSpan } from '../events.ts';
import { MEAL_ICONS, MEAL_LABELS } from '../format.ts';
import { overviewState } from '../state.ts';
import type { MealType, OverviewData, OverviewEvent, OverviewMeal, OverviewMember, OverviewTask } from '../state.ts';
import { onPhoneStage } from '../tile-grid.ts';
import { todayStage } from './cockpit.ts';

/**
 * One row of the today sheet: an event, a task, a meal, a shift, the shopping line, the
 * overdue group, or a row a source contributes. Every consumer (list, timeline, wall)
 * reads these fields.
 */
export interface TodayRow {
  kind: string;
  objectId?: number | string | null;
  sortKey: string;
  timeLabel: string;
  title: string;
  sub: string;
  icon: string;
  tone: string;
  route: string;
  who: OverviewMember | null;
  people?: OverviewMember[];
  priority: number;
  open: boolean;
  overdue?: boolean;
  soon?: boolean;
  chevron?: boolean;
  othersOnly?: boolean;
  wallTimeEnd?: string;
  eventIcon?: string | null;
  namesInSub?: boolean;
  members?: TodayRow[];
  timelineKey?: string;
}

/** The global the Lucide script sets on `window`; only the part this module calls. */
type LucideGlobal = { createIcons: (options: { el: Element }) => void };

export function buildTodayHighlights(data: OverviewData | null | undefined) {
  const tasks = Array.isArray(data?.tasks)
    ? data.tasks
    : Array.isArray(data?.urgentTasks)
      ? data.urgentTasks
      : [];
  const events = Array.isArray(data?.events)
    ? data.events
    : Array.isArray(data?.upcomingEvents)
      ? data.upcomingEvents
      : [];
  const shoppingItems = Array.isArray(data?.shopping?.items) ? data.shopping.items : [];
  const shoppingLists = Array.isArray(data?.shoppingLists) ? data.shoppingLists : [];
  const meals = data?.meals ?? data?.todayMeals ?? null;

  const urgentTask = tasks.find((task) => task.priority === 'urgent') ?? tasks[0] ?? null;

  const today = householdToday();
  const todayEvents = events.filter((e) => {
    if (!e.start_datetime) return true;
    const dayKey = overviewEventSpan(e, today).day;
    return dayKey ? dayKey === today : true;
  });
  const nextEvent = todayEvents[0] ?? null;

  // DIE ZAHL DES SERVERS, wo es sie gibt (#1818): `shoppingLists` traegt
  // hoechstens drei Listen, die Summe ihrer `open_count` war bei vier Listen
  // schon zu klein (gemessen 13 gegen 14). `shoppingOpenCount` zaehlt ueber
  // alle Listen; ohne ihn (aelterer Server, Abfrage gescheitert: `null`)
  // bleibt die Summe der geladenen Listen.
  const serverOpenCount = data?.shoppingOpenCount;
  const openShoppingCount = shoppingItems.length
    ? shoppingItems.filter((item) => !item.is_checked).length
    : typeof serverOpenCount === 'number' && Number.isFinite(serverOpenCount)
    ? serverOpenCount
    : shoppingLists.reduce((sum, list) => {
        if (Number.isFinite(Number(list.open_count))) return sum + Number(list.open_count);
        if (Number.isFinite(Number(list.openCount))) return sum + Number(list.openCount);
        const items = Array.isArray(list.items) ? list.items : [];
        return sum + items.filter((item) => !item.is_checked).length;
      }, 0);
  const { meal, mealType } = selectTodayMeal(meals);

  return {
    urgentTask,
    nextEvent,
    openShoppingCount,
    meal,
    mealType,
    taskCount: tasks.length,
    eventCount: todayEvents.length,
  };
}

// Nominale Slot-Zeiten der Mahlzeiten: Mahlzeiten tragen keine Uhrzeit, brauchen
// im chronologischen Tagesprogramm aber einen Platz. Die Werte ordnen nur ein,
// sie behaupten keine Essenszeit - deshalb erscheinen sie nie als Label.
export const MEAL_SORT_TIME = { breakfast: '08:00', lunch: '12:30', snack: '15:30', dinner: '18:30' };

// Die Slots im Tagesverlauf, aus denselben nominalen Zeiten: der Snack (15:30)
// liegt zwischen Mittag und Abend.
const MEAL_DAY_ORDER: readonly MealType[] = Object.freeze(
  (Object.keys(MEAL_SORT_TIME) as MealType[]).sort((a, b) => MEAL_SORT_TIME[a].localeCompare(MEAL_SORT_TIME[b])),
);

// Pick the meal relevant to the current time of day (matches greeting thresholds:
// morning → breakfast, afternoon → lunch, evening → dinner). If the target meal
// is not planned, fall back to the next planned meal later today - in day order,
// snack included (#2206): seit 2.79.0 traegt `todayMeals` ihn mit an die Wand.
function selectTodayMeal(meals: OverviewMeal[] | Partial<Record<MealType, OverviewMeal | null>> | null | undefined) {
  const order = MEAL_DAY_ORDER;
  const list: OverviewMeal[] = Array.isArray(meals)
    ? meals
    : meals && typeof meals === 'object'
      ? order.map((type) => (meals[type] ? { ...meals[type], meal_type: type } : null)).filter(Boolean) as OverviewMeal[]
      : [];

  const h = nowFields().hour;
  const targetType: MealType = h < 12 ? 'breakfast' : h < 18 ? 'lunch' : 'dinner';

  for (let i = order.indexOf(targetType); i < order.length; i++) {
    const found = list.find((m) => m.meal_type === order[i]);
    if (found) return { meal: found, mealType: order[i] };
  }
  return { meal: null, mealType: targetType };
}

/**
 * Tagesprogramm (Seele-Paket): heutige Termine, fällige Aufgaben und die nächste
 * Mahlzeit als EINE chronologische Erzählung statt drei Modul-Aggregaten.
 * Sortiert wird über einen HH:MM-Schlüssel; Zeitloses ordnet sich bewusst ein:
 * Überfälliges zuerst (00:00, es ist schon zu spät), dann Ganztägiges (00:01),
 * dann heute Fälliges ohne Uhrzeit (00:02). upcomingEvents liefert nur „ab
 * jetzt" - Vergangenes verschwindet also von selbst aus dem Programm.
 */
/**
 * Der Koch einer Mahlzeit als Person (#1679) - oder null. `todayMeals` traegt
 * ihn flach neben der Mahlzeit (`cook_user_id`, `cook_name`, `cook_color`);
 * Avatar-Stapel und Ueberlappungszeichen lesen eine Person mit `display_name`,
 * `color` und `avatar_data`.
 *
 * DAS BILD KOMMT AUS `users` DER DASHBOARD-ANTWORT, nicht aus der Mahlzeit:
 * dieselbe Liste, aus der "Wer heute dran ist" seine Gesichter nimmt - sie
 * geht mit jeder Antwort von `/dashboard` mit, auch an ein Wandtablett. Ein
 * Koch, der kein Mitglied (mehr) ist, steht dort nicht und zeigt Initialen.
 */
export function mealCookPerson(meal: OverviewMeal | null | undefined, users: OverviewMember[] | null | undefined): OverviewMember | null {
  if (!meal?.cook_user_id) return null;
  return {
    id: meal.cook_user_id,
    display_name: meal.cook_name ?? '',
    color: meal.cook_color ?? null,
    avatar_data: (Array.isArray(users) ? users : []).find((user) => user.id === meal.cook_user_id)?.avatar_data ?? null,
  };
}

/* WER SCHAUT (R20, Kinder-Standards). Die Seite setzt das in `render()`; die
 * Programmzeilen fragen es, damit ein Kind seine Aufgaben zuerst sieht. */


/** Ein Kinderkonto, das der Vorgabe folgt, bekommt die Kinder-Vorgabe der Kacheln. */
export function childDefaultFor(config: unknown, user: OverviewMember | null | undefined, followsDefault: boolean) {
  return followsDefault && user?.family_role === 'child' ? childDefaultWidgetConfig(config) : config;
}

/* Gehoert eine Aufgabe NUR anderen? Fuer ein Kind ruecken solche Zeilen ans
 * Ende des Blatts (und fallen zuerst unter „+N weitere"): eigene und
 * niemandem zugewiesene Aufgaben zuerst. Erwachsene sehen das Blatt wie
 * bisher - ihre Rolle ist es, den Ueberblick ueber alle zu haben. Nichts
 * verschwindet, die Aufgabenliste zeigt weiter alles. */
export function taskForOthersOnly(task: OverviewTask | null | undefined, viewer: OverviewMember | null | undefined) {
  if (viewer?.family_role !== 'child' || viewer?.id == null) return false;
  const people = Array.isArray(task?.assigned_users) ? task.assigned_users : [];
  return people.length > 0 && !people.some((person) => person?.id === viewer.id);
}

/**
 * Die Zeile eines Termins im Heute-Blatt - in der Liste und als aufgeklappte
 * Zeile unter der Zeitleiste (renderTodayTimeline), damit beide dieselbe
 * Anatomie tragen.
 */
export function todayEventRow(event: OverviewEvent, span: EventSpan): TodayRow {
  // Der Platz im Tag nach der Wanduhr des HAUSHALTS: hier stand
  // `getHours()` eines Date, also die Zone des Geraets (#1457). Was schon
  // vor heute begann, steht oben bei den ganztaegigen.
  const time = !span.allDay && !span.carried ? zonedTimeKey(event.start_datetime) : '';
  return {
    kind: 'event',
    objectId: event.id,
    sortKey: time || '00:01',
    timeLabel: overviewEventTime(event, span),
    title: event.title,
    // Die Herkunft statt des Wortes „Termin" (#1698): der Name des
    // Kalenders, im Heute-Blatt wie an der Wand. „Frueh" ist erst mit
    // „Niklas Arbeitskalender" darunter eine Auskunft. Ein Termin, der nur
    // in Yuvomi lebt, hat keinen Kalendernamen - er behaelt das Wort.
    sub: eventCalendarName(event) || t('dashboard.todayEvent'),
    // Das ENDE bleibt der Wand vorbehalten (entschieden in #1698): es reist
    // neben `timeLabel` mit, und nur `renderWallRow` schreibt es dahinter.
    // Das Blatt nennt weiter den Beginn allein.
    wallTimeEnd: wallEventEnd(event, span),
    icon: 'calendar',
    tone: 'event',
    route: calendarEventRoute(event),
    who: event.assigned_users?.[0] ?? null,
    // ALLE Zugewiesenen, nicht nur das eine Gesicht der Zeile (#1828): die
    // Wand zaehlt den Termin bei jeder Person (rowPeopleIds).
    people: event.assigned_users ?? [],
    // Das am Termin gewaehlte Icon (#1829). `icon` bleibt das Zeichen des
    // Moduls; wer das eigene zeigt, fragt hasEventIcon().
    eventIcon: event.icon ?? null,
    // Beitrags-Vertrag (utils/today-sheet.js): ein Termin ist ein Rahmen
    // des Tages, kein Auftrag - er haelt die Coda nicht auf.
    priority: 40,
    open: false,
  };
}

export function buildTodayProgram(data: OverviewData | null | undefined, { includeTasks = true, includeCalendar = true, includeMeals = true, now = new Date(), viewer = overviewState.viewer }: { includeTasks?: boolean; includeCalendar?: boolean; includeMeals?: boolean; now?: Date; viewer?: OverviewMember | null } = {}) {
  const highlights = buildTodayHighlights(data);
  const todayKey = zonedDateKey(now);
  const nowStamp = householdNowStamp(now);
  const events = Array.isArray(data?.upcomingEvents) ? data.upcomingEvents : [];
  const rows: TodayRow[] = [];

  if (includeCalendar) {
    for (const event of events) {
      const span = overviewEventSpan(event, todayKey);
      if (span.day !== todayKey) continue;
      // Das Blatt verspricht, was heute NOCH ansteht (#1449): ein beendeter
      // Termin verlaesst es. Die Termin-Kachel behaelt ihn zurueckgetreten.
      if (eventHasEnded(event, nowStamp)) continue;
      rows.push(todayEventRow(event, span));
    }
  }

  if (includeTasks) {
    const tasks = Array.isArray(data?.urgentTasks) ? data.urgentTasks : Array.isArray(data?.tasks) ? data.tasks : [];
    for (const task of tasks) {
      if (!task.due_date || task.due_date > todayKey) continue;
      const overdue = task.due_date < todayKey;
      // Faelligkeit ist zonenlose Wanduhrzeit des Haushalts: Stempel, kein Date
      // (#1534). `new Date(stempel)` las die Ziffern in der Zone des GERAETS,
      // und `formatTime` rechnete den Zeitpunkt danach in die Haushaltszone -
      // auf einem Geraet in New York stand an „bis 18:00" in Berlin „bis 00:00".
      const dueTime = !overdue && task.due_time ? String(task.due_time).slice(0, 5) : null;
      const dueValid = dueTime && /^\d{2}:\d{2}$/.test(dueTime);
      const othersOnly = taskForOthersOnly(task, viewer);
      const baseKey = overdue ? '00:00' : dueValid ? dueTime : '00:02';
      rows.push({
        kind: 'task',
        objectId: task.id,
        // '~' sortiert hinter jede Uhrzeit: fremde Aufgaben eines Kindes am Ende.
        sortKey: othersOnly ? `~${baseKey}` : baseKey,
        othersOnly,
        timeLabel: overdue ? t('dashboard.overdue') : dueValid ? t('dashboard.todayUntil', { time: formatTime(`${task.due_date}T${dueTime}`) }) : '',
        overdue,
        title: task.title,
        // Begonnenes sagt es in der Unterzeile, nicht mit einem weiteren Zeichen
        // (#1251): die Zeile ist auf dem Telefon schon voll, und als Wort liest
        // es auch ein Screenreader mit.
        sub: t(task.status === 'in_progress' ? 'dashboard.todayTaskStarted' : 'dashboard.todayTask'),
        icon: 'check-square',
        tone: 'task',
        route: '/tasks',
        who: task.assigned_users?.[0] ?? null,
        people: task.assigned_users ?? [],
        priority: othersOnly ? 90 : overdue ? 10 : 30,
        open: true,
      });
    }
  }

  if (includeMeals && highlights.meal) {
    rows.push({
      kind: 'meal',
      objectId: highlights.meal.id ?? null,
      sortKey: MEAL_SORT_TIME[highlights.mealType] ?? MEAL_SORT_TIME.dinner,
      timeLabel: '',
      title: highlights.meal.title,
      sub: MEAL_LABELS()[highlights.mealType] ?? t('dashboard.todayDinner'),
      icon: MEAL_ICONS[highlights.mealType] ?? 'utensils',
      tone: 'dinner',
      // Die Mahlzeit selbst, nicht die Wurzel des Plans (R22, D3): der
      // Essensplan holt ihre Karte ins Bild und oeffnet ihr Blatt.
      route: highlights.meal.id != null ? `/meals?open=${encodeURIComponent(String(highlights.meal.id))}` : '/meals',
      // Wer kocht (#1679): dasselbe Ueberlappungszeichen wie bei Termin und
      // Aufgabe - "wen geht es an" ist bei einer Mahlzeit der Koch. Ohne Koch
      // bleibt die Zeile, wie sie war.
      who: mealCookPerson(highlights.meal, data?.users),
      priority: 80,
      open: false,
    });
  }

  rows.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));

  // Der nächste kommende Termin über heute hinaus - der beruhigende Ausblick
  // der „Heute frei"-Zeile. upcomingEvents ist „ab jetzt" sortiert, der erste
  // Eintrag eines späteren Tages ist also genau er.
  const nextUpcoming = events.find((event) => eventOccurrenceDateKey(event) > todayKey) ?? null;

  // Und die nächste fällige Aufgabe über heute hinaus: die Beruhigung darf
  // nicht um Mitternacht enden (Critique P3). urgentTasks ist nach Fälligkeit
  // sortiert - der erste Eintrag eines späteren Tages ist die nächste Frist.
  // Ohne sie verspräche die Fläche abends „nichts mehr", während der
  // Schulausflug-Zettel morgen früh abgegeben werden muss.
  const allTasks = Array.isArray(data?.urgentTasks) ? data.urgentTasks : Array.isArray(data?.tasks) ? data.tasks : [];
  const laterTasks = allTasks.filter((task) => task.due_date && task.due_date > todayKey);
  const nextDueTask = laterTasks.find((task) => !taskForOthersOnly(task, viewer)) ?? laterTasks[0] ?? null;

  return {
    rows,
    nextUpcoming,
    nextDueTask,
    openShoppingCount: highlights.openShoppingCount,
    tasksDoneToday: Number(data?.tasksDoneToday) || 0,
  };
}

/**
 * Wen eine Programmzeile angeht - JEDE zugewiesene Person, einmal (#1828).
 * Die Zeile selbst zeigt ein Gesicht (`who`); gezaehlt hat die Wand deshalb
 * nur dieses eine, und ein Termin fuer zwei stand bei einer Person. Zeilen
 * ohne Liste (das Kochen, Beitraege anderer Module) bleiben bei `who`.
 */
export function rowPeopleIds(row: TodayRow) {
  const ids = (Array.isArray(row.people) ? row.people : [])
    .map((person) => person?.id)
    .filter((id) => id != null);
  if (ids.length) return [...new Set(ids)];
  return row.who?.id != null ? [row.who.id] : [];
}

/**
 * Das Zeichen im Siegel einer Programmzeile - fuer "Heute wichtig" und fuer die
 * Wand, die dieselben Zeilen lesen. Ein Termin zeigt das Icon, das jemand fuer
 * ihn gewaehlt hat (#1829) - auf demselben Weg wie der Kalender
 * (utils/event-icon.js): dieselbe Liste, derselbe Rueckfall. Ohne eigene Wahl
 * und fuer jeden unbekannten Namen bleibt das Zeichen des Moduls, sonst stuende
 * dort ein leeres Siegel. Die Herkunft traegt weiter die Farbe des Siegels.
 * `module-glyph` ist die Marke aus nav-icons.js, an der die Strichstaerke haengt.
 * Sammelzeile und Zustandszeile sprechen fuer kein einzelnes Objekt und fragen
 * hier nicht.
 */
export function programRowGlyph(row: TodayRow) {
  return row.kind === 'event' && hasEventIcon(row.eventIcon)
    ? eventIconHtml(row.eventIcon, 'module-glyph')
    : moduleIconHTML(row.icon);
}

/* DAS UEBERLAPPUNGSZEICHEN (Block-2-Brief, utils/seal-pair.js): „Heute
 * wichtig" ist die Mischstelle des Dashboards - hier stehen Aufgabe, Termin,
 * Einkauf und Essen nebeneinander, und das Siegel sagt bereits, aus welchem
 * Raum jede Zeile kommt. Traegt die Zeile ausserdem eine Person, sagt der
 * ueberlappende Avatar, wen sie angeht.
 *
 * Es erscheint NUR dann - nicht am Einkauf, nicht am Essen, und im
 * Solo-Haushalt an keiner Zeile (`whoMark` entscheidet das selbst). Ein
 * Zeichen, das immer da ist, sagt nichts. */
export function renderTodayRow(row: TodayRow, extraClass = '') {
  const mark = whoMark(row.who as { display_name?: string; avatar_color?: string; avatar_data?: string } | null);
  // Trailing-Detail ist die ZEIT, kein Zähler mehr: die Programm-Zeile
  // beantwortet „wann", und dieselbe Badge-Form für drei Bedeutungen
  // (Anzahl/offen/Alter) war ein Critique-Befund (H6).
  // „in 25 Min" spricht im Ton seines Moduls (Entwurf „Heute wichtig"), alles
  // Spaetere sekundaer; die Einkaufszeile hat keine Zeit und zeigt ihren Weg.
  const time = row.timeLabel
    ? `<span class="today-cockpit-card__time${row.overdue ? ' today-cockpit-card__time--overdue' : ''}${row.soon ? ' today-cockpit-card__time--soon' : ''}">${esc(row.timeLabel)}</span>`
    : row.chevron ? '<i data-lucide="chevron-right" class="icon-sm today-cockpit-card__chevron" aria-hidden="true"></i>' : '';
  // Objekt-Anker für die Objekt-Deep-Links (Paket 2): die Zeile weiß bereits,
  // WOVON sie spricht - nur das Ziel bleibt vorerst die Modul-Route.
  const objectAttrs = row.objectId != null
    ? ` data-object-kind="${esc(row.kind)}" data-object-id="${esc(String(row.objectId))}"`
    : '';
  // DAS ELEMENT SAGT, WAS ES TUT (Re-Critique A5). Eine Zeile, die an einen Ort
  // fuehrt, ist ein `<a href>` - dann oeffnen Cmd- und Mittelklick sie in einem
  // neuen Tab, und „Link kopieren" gibt einen Link her, so wie es die
  // Widget-Kopf-Links laengst tun. Die AUFGABEN-Zeile bleibt ein `<button>`:
  // sie navigiert nicht, sie oeffnet das Quick-Action-Modal auf ihrem Objekt.
  // Ein href waere dort ein Versprechen, das der Handler bricht - Cmd-Klick
  // landete in der Aufgabenliste statt bei der Aufgabe.
  //
  // Die Bedingung ist dieselbe, die `wireLinks` liest (Objektart „task" plus
  // Objekt-Id), und sie steht bewusst als eine Zeile hier: laufen Markup und
  // Verdrahtung auseinander, bekommt eine Zeile einen href und trotzdem das
  // Modal.
  const opensModal = row.kind === 'task' && row.objectId != null;
  // Inset-Grouped-Zeile (Apple-Systemapp-Muster): das Markensiegel traegt
  // die Modulzugehoerigkeit (Herkunfts-Regel, Block 2), der Inhalt steht als
  // Titel in Textfarbe, das Modul-Label lebt als ruhiger Untertitel weiter
  // (nie versal, nie ueber dem Titel).
  // DER TITEL ZUERST, DANN DIE PERSON (Re-Critique 2026-09-27, A7 Sam). Das
  // Zeichen steht vor dem Text, und sein Name sprach deshalb als Erstes: „Linda
  // Johnson Einverstaendnis fuer ...". Das Paar ist hier nur Bild; der Name
  // folgt als eigener Text hinter Titel und Modul - dieselbe Auskunft, in der
  // Reihenfolge, in der man eine Zeile liest.
  const whoName = mark && !row.namesInSub ? `<span class="sr-only">, ${esc(row.who?.display_name ?? '')}</span>` : '';
  const inner = `
      <span class="${mark ? 'seal-pair' : ''}"${mark ? ' aria-hidden="true"' : ''}><span class="module-seal today-cockpit-card__icon">${programRowGlyph(row)}</span>${mark}</span>
      <span class="today-cockpit-card__body">
        <strong class="today-cockpit-card__value">${esc(row.title)}</strong>
        <span class="today-cockpit-card__sub">${esc(row.sub)}</span>${whoName}
      </span>
      ${time}
  `;
  const attrs = `class="today-cockpit-card today-cockpit-card--${esc(row.tone)}${extraClass}" data-route="${esc(row.route)}"${objectAttrs}`;
  return opensModal
    ? `<button type="button" ${attrs}>${inner}</button>`
    : `<a href="${esc(row.route)}" ${attrs}>${inner}</a>`;
}

// Zustands-Zeile des Tagesprogramms: „Heute frei" / „Alles für heute erledigt".
// Gleiche Zeilen-Anatomie wie das Programm; mit Ausblick (nächster Termin) ist
// sie ein Link dorthin, ohne bleibt sie ein ruhiges <div> ohne Interaktion.
export function renderTodayStateRow({ title, sub, icon, route }: { title: string; sub?: string | null; icon: string; route?: string | null }) {
  const inner = `
      <span class="module-seal today-cockpit-card__icon">${moduleIconHTML(icon)}</span>
      <span class="today-cockpit-card__body">
        <strong class="today-cockpit-card__value">${esc(title)}</strong>
        ${sub ? `<span class="today-cockpit-card__sub">${esc(sub)}</span>` : ''}
      </span>
  `;
  if (route) {
    return `<a href="${esc(route)}" class="today-cockpit-card today-cockpit-card--state" data-route="${esc(route)}">${inner}</a>`;
  }
  return `<div class="today-cockpit-card today-cockpit-card--state">${inner}</div>`;
}

// Deckel des Tagesprogramms: mehr Zeilen wären keine Orientierung mehr,
// sondern eine zweite Aufgabenliste. Der Überlauf spricht als stille Fußzeile.
export const PROGRAM_ROW_CAP = 6;

/* AUF DEM TELEFON SO VIELE ZEILEN, WIE IN DEN ERSTEN SCHIRM PASSEN (R21,
 * Critique 2026-10-21, D5 "Uebersicht als Briefing").
 *
 * Hier stand ein fester Deckel von ZWEI Zeilen (R14, A7 P2-2): sechs Zeilen
 * plus Einkauf schoben damals das erste Widget hinter die Kapsel, und das
 * Widget galt als das, was man sehen muss. Die Critique hat die Rangfolge
 * umgedreht: die Uebersicht ist ein Briefing, das Programm des Tages ist ihr
 * Inhalt, die Kacheln stehen darunter. Gemessen bei 390x844 zeigte das Blatt
 * 2 von 9 Punkten, darunter 370px Familie und Budget im ersten Schirm.
 *
 * Wie viele Zeilen passen, weiss erst das Layout: Gruss und Wetterzeile
 * brechen je nach Sprache und Name um. Der erste Aufbau rechnet deshalb mit
 * dem letzten gemessenen Wert (sonst mit dem Mindestwert), `fitPhoneProgram`
 * misst danach im selben Task - vor dem naechsten Bild - und zeichnet nur das
 * Blatt neu, wenn die Zahl nicht stimmt. Der Rest steht wie bisher hinter
 * "+N weitere" (mit der Einkaufszeile); zuerst bleibt, was offen ist
 * (composeTodaySheet), und die Sammelzeile der Ueberfaelligen ist EINE Zeile.
 * Zwei Zeilen bleiben die Untergrenze, auch auf einem sehr kleinen Schirm. */
export const PROGRAM_ROW_CAP_PHONE = 2;

/** Zuletzt gemessene Zeilenzahl je Fensterhoehe (fitPhoneProgram). */
let phoneProgramFit: { height: number | undefined; cap: number; ceiling?: number } | null = null;
/** Zuletzt gemessene Hoehe der Ueberschrift „Ausserdem heute" (D6). */
let phoneDividerHeight: number | null = null;

export function phoneProgramCap() {
  const height = globalThis.window?.innerHeight;
  return phoneProgramFit && phoneProgramFit.height === height ? phoneProgramFit.cap : PROGRAM_ROW_CAP_PHONE;
}

/**
 * Wie viele Programmzeilen in den ersten Schirm passen - rein, ohne DOM.
 * @param {{ fold: number, rowsTop: number, rowHeight: number, trailing: number, total: number }} geometry
 *   fold      Oberkante dessen, was den Schirm unten abdeckt (Kapsel), in Inhaltskoordinaten
 *   rowsTop   Oberkante der ersten Zeile, in denselben Koordinaten
 *   rowHeight Hoehe einer Zeile
 *   trailing  was unter den Zeilen steht, solange es einen Ueberlauf gibt ("+N weitere")
 *   total     Zeilen des ganzen Tages (nach der Sammelzeile)
 *   rest      was unter den Zeilen steht, wenn ALLE stehen (Einkaufszeile, Coda)
 * @returns {number}
 */
/* ALLES PASST NUR, WENN AUCH DER REST PASST (R21 S7, Handoff 5). Die Rechnung
 * verglich nur die Zeilen mit dem Platz: bei 390x844 passten alle acht (Unterkante
 * 744 von 764), und die Einkaufszeile darunter stand bei 744-809 halb hinter der
 * Kapsel. Was ohne Ueberlauf unter den Zeilen bleibt, zaehlt jetzt mit; passt es
 * nicht, faltet die Einkaufszeile mit der letzten Zeile in "+N weitere". */
/* DIE UEBERSCHRIFT ZWISCHEN DEN TEILEN ZAEHLT MIT (D6). Steht nach den `lead`
 * Zeilen der Leiste noch eine des Rests, traegt die Liste „Ausserdem heute"
 * (`divider` hoch) - die Rechnung nimmt sie nur dann mit, wenn der Deckel
 * ueber `lead` hinausreicht. */
export function programRowsThatFit({ fold, rowsTop, rowHeight, trailing, total, rest = 0, lead = 0, divider = 0 }: { fold: number; rowsTop: number; rowHeight: number; trailing: number; total: number; rest?: number; lead?: number; divider?: number }) {
  if (!(rowHeight > 0) || !(total > 0)) return PROGRAM_ROW_CAP_PHONE;
  const room = fold - rowsTop;
  const dividerFor = (cap: number) => (lead > 0 && cap > lead ? divider : 0);
  if (total * rowHeight + dividerFor(total) + rest <= room) return total;
  let fit = Math.floor((room - trailing) / rowHeight);
  if (dividerFor(fit)) fit = Math.max(lead, Math.floor((room - trailing - divider) / rowHeight));
  return Math.max(PROGRAM_ROW_CAP_PHONE, Math.min(total - 1, fit));
}

/**
 * Misst das gezeichnete Blatt auf dem Telefon und meldet die passende
 * Zeilenzahl, wenn sie von der gezeichneten abweicht - sonst `null`.
 * `shrinkOnly`: der zweite Blick nach einem Neuzeichnen meldet nur ein
 * Weniger. Der Rest unter den Zeilen wechselt mit dem Deckel (Einkaufszeile
 * gegen "+N weitere"); ein Mehr an dieser Stelle hiesse Pendeln.
 * @param {Element} shell
 * @param {{ shrinkOnly?: boolean }} [opts]
 * @returns {number|null}
 */
export function measurePhoneProgram(shell: ParentNode | null | undefined, { shrinkOnly = false }: { shrinkOnly?: boolean } = {}) {
  const section = shell?.querySelector?.<HTMLElement>('.today-cockpit[data-program-cap]');
  if (!section || !onPhoneStage()) return null;
  const rows = section.querySelector('.today-cockpit__rows:not(.today-cockpit__rows--more)');
  const first = rows?.querySelector(':scope > .today-cockpit-card');
  if (!rows || !first) return null;
  const scroller = section.closest<HTMLElement>('.app-content');
  const scrollTop = scroller?.scrollTop ?? 0;
  const capsule = document.querySelector('.nav-bottom__items');
  const capsuleTop = capsule?.getBoundingClientRect().top as number;
  // Ohne sichtbare Kapsel (Anzeige, Querformat ohne Leiste) ist der Falz die Fensterkante.
  const foldViewport = capsuleTop > 0 ? capsuleTop : window.innerHeight;
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--space-2')) || 8;
  const rowsRect = rows.getBoundingClientRect();
  const sectionRect = section.getBoundingClientRect();
  const rowHeight = first.getBoundingClientRect().height;
  const trailing = Math.max(0, sectionRect.bottom - rowsRect.bottom);
  const shown = Number(section.dataset.programCap) || 0;
  const total = Number(section.dataset.programTotal) || 0;
  // Was unter den Zeilen bleibt, wenn alle stehen: gezeichnet ohne Ueberlauf
  // ist es gemessen, sonst steckt die Einkaufszeile im Ueberlauf und zaehlt
  // als eine Zeile (gleiche Karte), die Coda mit ihrer Hoehe.
  const coda = section.querySelector('.today-cockpit__coda')?.getBoundingClientRect().height ?? 0;
  // Die Ueberschrift „Ausserdem heute" (D6): gezeichnet ist sie gemessen,
  // sonst gilt der zuletzt gemessene Wert, beim ersten Mal eine halbe Zeile.
  const lead = Number(section.dataset.programLead) || 0;
  const drawnAlso = section.querySelector('.today-cockpit__also--row:not(.today-cockpit__rows--more *)');
  if (drawnAlso) phoneDividerHeight = drawnAlso.getBoundingClientRect().height;
  const divider = lead ? phoneDividerHeight ?? rowHeight / 2 : 0;
  // Bildet die Einkaufszeile den Rest allein, steht die Ueberschrift vor ihr.
  const shoppingDivider = section.dataset.programShopping === '1' && lead >= total ? divider : 0;
  const rest = shown >= total
    ? trailing
    : (section.dataset.programShopping === '1' ? rowHeight + shoppingDivider : 0) + coda;
  const geometry = {
    fold: foldViewport + scrollTop - gap,
    rowsTop: rowsRect.top + scrollTop,
    rowHeight,
    trailing,
    total,
    rest,
    lead,
    divider,
  };
  // Ein leerer Tag hat eine Zustandszeile und nichts zu deckeln.
  if (!geometry.total) return null;
  const height = window.innerHeight;
  const fit = programRowsThatFit(geometry);
  // Musste der zweite Blick zuruecknehmen (mit einer Zeile weniger im Ueberlauf
  // fuehrt "+N weitere" in eine Ansicht, und die Einkaufszeile bleibt stehen),
  // gilt das als Decke fuer diese Fensterhoehe - sonst zeichnete jeder
  // Neuaufbau erst die hoehere Zahl und nahm sie dann zurueck.
  if (shrinkOnly) {
    if (fit >= shown) return null;
    phoneProgramFit = { height, cap: fit, ceiling: fit };
    return fit;
  }
  const ceiling = phoneProgramFit?.height === height ? phoneProgramFit.ceiling ?? Infinity : Infinity;
  const cap = Math.min(fit, ceiling);
  phoneProgramFit = { height, cap, ceiling };
  return cap === shown ? null : cap;
}

/**
 * Die erste Schaetzung der Buehne (todayStage) kannte das Blatt noch nicht:
 * jetzt steht es, und ist es schmaler oder breiter als geschaetzt, zeichnet es
 * sich im selben Task neu - bevor der Browser ein Bild davon malt.
 */
export function refitTodayStage(shell: HTMLElement, render: () => string) {
  const drawn = shell?.querySelector?.<HTMLElement>('.today-cockpit')?.dataset.todayStage;
  if (drawn && drawn !== todayStage()) replaceProgramSheet(shell, render());
}

/**
 * Ersetzt nur die Zeichen, die noch Platzhalter sind. `createIcons` auf der
 * ganzen Flaeche ersetzte jedes fertige SVG ein zweites Mal - `data-lucide`
 * bleibt am SVG (lucide-scope.js) -, und jeder Ersatz legte die Flaeche neu
 * aus (DW-P2-4).
 */
export function createPendingIcons(root: Element | null | undefined) {
  const lucide = (globalThis.window as (Window & { lucide?: LucideGlobal }) | undefined)?.lucide;
  if (!lucide || !root?.querySelectorAll) return;
  // Frisch gezeichnet (noch kein fertiges Zeichen darin): ein Lauf ueber alles.
  if (!root.querySelector('svg[data-lucide]')) {
    lucide.createIcons({ el: root });
    return;
  }
  for (const node of root.querySelectorAll('[data-lucide]:not(svg)')) lucide.createIcons({ el: node });
}

/** Tauscht das Heute-Blatt gegen eine neu gezeichnete Fassung (gleicher Platz). */
export function replaceProgramSheet(shell: HTMLElement, html: string) {
  shell.querySelector('.today-cockpit')?.insertAdjacentHTML('afterend', html);
  shell.querySelector('.today-cockpit')?.remove();
}

/* DAS BLATT PASST SICH DEM SCHIRM AN, NICHT NUR DEM AUFBAU (R21 S7, Handoff 5).
 * `measurePhoneProgram` lief nur beim Neuaufbau: nach einer Drehung oder wenn
 * die Browserleiste die Fensterhoehe aendert, blieb die Zeilenzahl der alten
 * Hoehe stehen - gemessen 390x844 -> 390x664: acht Zeilen, die letzten fuenf
 * hinter der Kapsel. Hier wird bei jeder Groessenaenderung (ein Bild spaeter,
 * gebuendelt) nachgemessen, und nur wenn die Zahl nicht mehr stimmt oder die
 * Buehne zwischen Telefon und breit wechselt, baut die Uebersicht neu. */
export function createPhoneProgramFit(win: Window, signal: AbortSignal, rebuild: (force: boolean) => void) {
  let frame = 0;
  win.addEventListener('resize', () => {
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      // Die Buehne, fuer die das Blatt gezeichnet ist, gegen die gemessene:
      // Telefon, schmal oder breit (todayStage).
      const drawn = win.document?.querySelector?.<HTMLElement>('.today-cockpit')?.dataset?.todayStage;
      /* UND DIE DER KACHELN, OHNE DAS BLATT (Review p11, B6). Das Blatt ist
       * abwaehlbar; ohne es sah das Drehen vom Telefon zur breiten Buehne
       * keinen Wechsel, und die Kacheln blieben ohne Spannen (tileSpanAttrs
       * rechnet am Telefon nichts) - gemessen 390 -> 800px: Notizen 1x2
       * 546px hoch, nach Daten 612, und die Listen kurz wie am Telefon. */
      const tiles = win.document?.querySelector?.<HTMLElement>('#dashboard-widget-grid')?.dataset?.tileStage;
      const tilesCrossed = Boolean(tiles) && tiles !== (onPhoneStage() ? 'phone' : 'wide');
      rebuild((Boolean(drawn) && drawn !== todayStage()) || tilesCrossed);
    });
  }, { signal, passive: true });
  signal.addEventListener('abort', () => win.cancelAnimationFrame(frame), { once: true });
}

/* AB ZWEI UEBERFAELLIGEN EINE SAMMELZEILE (R14, A7 P2-2). Fuenfmal rotes
 * „Ueberfaellig" untereinander ist am Morgen kein Programm, sondern ein
 * Vorwurf - und es schob alles andere unter den Deckel. Die Sammelzeile sagt
 * die Zahl einmal, zeigt mit gestapelten Avataren, wen es angeht, und klappt
 * die Zeilen an Ort und Stelle auf. Nur auf dem Telefon: breit stehen die
 * Zeilen in zwei Spalten neben dem Rest des Tages und kosten keinen Scroll. */
export const OVERDUE_GROUP_MIN = 2;
