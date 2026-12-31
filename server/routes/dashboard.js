/**
 * Modul: Dashboard
 * Zweck: Aggregierter Endpoint - liefert Daten aller Dashboard-Widgets in einem Request
 * Abhängigkeiten: express, server/db.js
 */

import { createLogger } from '../logger.js';
import express from 'express';
import { validateRequest } from '../api/validate-request.ts';
import * as db from '../db.js';
import { liveVersions } from '../services/live-versions.ts';
import { resolveCalendarSelection } from '../services/calendar-selection.js';
import { emptyTasksOverview, tasksOverviewSlice } from '../services/tasks-slices.ts';
import { emptyShoppingOverview, shoppingOverviewSlice } from '../services/shopping-slices.ts';
import { emptyMealsOverview, mealsOverviewSlice } from '../services/meals-slices.ts';
import { emptyNotesOverview, notesOverviewSlice } from '../services/notes-slices.ts';
import { birthdaysOverviewSlice, emptyBirthdaysOverview } from '../services/birthdays-slices.ts';
import { budgetMonthOf } from '../../public/shared/budget-period.ts';
import { budgetMonthStart } from '../services/budget-month-start.js';
import {
  budgetOverviewSlice, emptyBudgetOverview, emptySplitBalanceOverview, splitBalanceOverviewSlice,
} from '../services/budget-slices.ts';
import { emptyRewardsOverview, rewardsOverviewSlice } from '../services/rewards-slices.ts';
import { emptyHealthOverview, healthOverviewSlice } from '../services/health-slices.ts';
import { emptyHousekeepingOverview, housekeepingOverviewSlice } from '../services/housekeeping-slices.ts';
import { calendarOverviewSlice, emptyCalendarOverview, familyEventsOverviewSlice } from '../services/calendar-slices.ts';
import { countdownsOverviewSlice, emptyCountdownsOverview } from '../services/countdowns-slices.ts';
import { emptyScheduleOverview, scheduleOverviewSlice } from '../services/schedule-slices.ts';
import { emptyWasteOverview, wasteOverviewSlice } from '../services/waste-slices.ts';
import { emptyMembersOverview, membersOverviewSlice } from '../services/members-slices.ts';
import { familyStatusesOverviewSlice } from '../services/family-statuses-slices.ts';
import { redactOthersAvailabilityNotes } from '../services/family-statuses-visibility.ts';
import { sliceRunner } from '../services/slice-runner.ts';
import { COUNTDOWN_MODULES } from '../services/countdowns.js';
import { listQuickLinksFor } from './quick-links.js';
import {
  hiddenModulesFor,
  requestHasCapability,
  householdAudienceAnswer,
  householdAudienceShows,
  modulesOutsideHouseholdAudience,
  openDisplayWallModules,
  rowReader,
  wallFamilyStatuses,
  wallMeals,
  wallPantryExpiring,
} from '../authorize/index.ts';
import { birthdaysSwitchedOff, modulesLeftOut } from '../services/household-modules.js';
import { documentViewer } from '../services/document-links.js';
import { emptyPantryExpiring, pantryExpiringSlice } from '../services/pantry-expiring.js';
import { householdTimeZone, utcToWall } from '../utils/timezone.js';
import { serializeEvents } from './calendar/helpers.js';
import { isAdminRequest } from '../middleware/require-admin.js';
import { moneyReader } from '../services/reward-money.js';
import { overviewQueryOptions } from '../services/overview-query.ts';

const log = createLogger('Dashboard');

/**
 * Die eine Fehlerisolation der Ausschnitte (Phase 2, Abschnitt D): ein Block,
 * der wirft, loggt `<name> error:` und antwortet mit seinem Fehlerwert, der Rest
 * der Antwort laeuft weiter.
 */
const runSlice = sliceRunner(log);

/**
 * WAS EIN GESPERRTES MODUL LIEFERT — und warum das hier steht und nicht in
 * fünfzehn verstreuten Zweigen.
 *
 * Diese Route filterte jede Zeile über `visibilityWhere`, also über die
 * ZEILEN-Privatsphäre (all/assignees/private). Die zweite Achse fehlte: die
 * Modulrechte pro Rolle und Mitglied (#467). Ein Kind, dem der Kalender auf
 * `none` steht, bekam über /dashboard weiterhin Termintitel, Beschreibung, Ort
 * und Anhangsnamen geliefert — die App fiel nicht auf, weil der Browser die
 * Kachel über `canSeeWidget` ausblendet, aber die Daten lagen auf der Leitung,
 * im Netzwerk-Tab und im Service-Worker-Cache. Die SPEC sagt zu #467
 * „Enforcement is server-side"; für diesen Endpoint stimmte das nicht.
 *
 * DIE PFAD-MIDDLEWARE KANN ES NICHT ÜBERNEHMEN. Der Guard in server/index.js
 * schlägt den Pfad in scopes.js nach; /dashboard ergibt den Schlüssel
 * `dashboard`, und der ist kein Permissions-Modul. Der Guard lässt die Anfrage
 * also immer durch — er kennt keinen Endpunkt, der ein Dutzend Module auf
 * einmal ausliefert. Genau deshalb muss die Route selbst aussortieren.
 *
 * ALS TABELLE UND NICHT ALS FALLUNTERSCHEIDUNG JE ZWEIG: welcher Teil der
 * Antwort zu welchem Modul gehört, ist die eigentliche Aussage dieses Fixes,
 * und sie gehört an EINE Stelle, an der sie sich lesen und prüfen lässt. Wer
 * ein Feld hinzufügt, sieht hier, dass es eine Modulzuordnung braucht.
 *
 * Der Wert ist jeweils die LEERE Fassung, nicht das fehlende Feld: die Antwort
 * behält damit ihre Form (`/api/v1` ist zugesagte Oberfläche für Drittmodule),
 * und kein Client stolpert über ein undefined, wo er eine Liste erwartet. Es
 * ist dieselbe Fassung, die auch der Fehlerpfad jedes Blocks schreibt.
 */
const DENIED_PAYLOAD = Object.freeze({
  // Geburtstage gehören zum Kalender-Modul, nicht zu einem eigenen — dieselbe
  // Zuordnung wie in PERMISSION_MODULES (navIds) und im Client (NAV_TO_MODULE).
  calendar: () => ({ ...emptyCalendarOverview(), ...emptyBirthdaysOverview() }),
  tasks: () => emptyTasksOverview(),
  meals: () => emptyMealsOverview(),
  notes: () => emptyNotesOverview(),
  shopping: () => emptyShoppingOverview(),
  // Der Monat bleibt stehen: er ist keine Budgetzahl, sondern der Zeitraum, auf
  // den die Kachel beschriftet ist — und er steht ohnehin im Kalender.
  // Geteilte Ausgaben gehoeren zum Budget-Modul (server/scopes.js fuehrt
  // `split-expenses` als zweiten Praefix von `budget`).
  budget: ({ month }) => ({ ...emptyBudgetOverview(month), ...emptySplitBalanceOverview() }),
  rewards: () => emptyRewardsOverview(),
  health: () => emptyHealthOverview(),
  housekeeping: () => emptyHousekeepingOverview(),
  // Die zwei Felder des Heute-Blatts (Critique 23.09.2026, P1). Eigene Namen
  // statt `waste`/`schedule`: unter diesen Namen legt der Browser die Slices
  // der Kacheln ab (`ensureWasteSlice`, `ensureScheduleSlice`), und ein
  // gleichnamiges Feld hier liesse sie nie mehr laden.
  waste: () => emptyWasteOverview(),
  schedule: () => emptyScheduleOverview(),
  // Vorrat „läuft bald ab": Chargennamen sind Haushaltsdaten des Moduls pantry.
  pantry: () => ({ pantryExpiring: emptyPantryExpiring() }),
});

/**
 * Die leere Fassung der GANZEN Antwort: jedes Modul aus `DENIED_PAYLOAD`, dazu
 * die Schluessel, die keinem Modul gehoeren. Von ihr aus baut die
 * Haushaltsfassung (`householdAudienceAnswer`) - was die Wand nicht zeichnet,
 * bleibt in genau dieser Form stehen.
 *
 * `shoppingTile` fehlt hier, und das ist seine leere Fassung: das Feld gibt es
 * nur bei einer Listen-Auswahl, und ein Konto ohne den Einkauf bekommt es nie.
 */
function emptyAnswer(context) {
  const empty = { ...emptyMembersOverview(), ...emptyCountdownsOverview(), quicklinks: [], familyStatuses: [] };
  for (const build of Object.values(DENIED_PAYLOAD)) Object.assign(empty, build(context));
  return empty;
}

// Re-exported for the callers that import it from this route (test:dashboard-shopping-selection).
export { normalizeShoppingListFilter } from '../services/overview-query.ts';

/**
 * Der Kalendertag des Haushalts und sein Monat fuer die ganze Antwort.
 * @param {any} d
 * @param {Date} now
 * @returns {{ todayLocalKey: string, currentMonth: string }}
 */
function householdToday(d, now) {

  // Lokaler Datumsschlüssel: die Fälligkeit einer Dosis hängt am lokalen
  // Kalendertag (nicht UTC), sonst driftet die days_mask westlich von UTC um einen
  // Tag; den Wochentag leitet der Gesundheits-Ausschnitt aus diesem Schluessel ab.
  //
  // Dieser Schlüssel gilt für ALLES, was der Nutzer als Kalendertag eingegeben hat -
  // Mahlzeitendatum, Fälligkeiten, Budget-Monat. Bis 2026-08-18 zog sich die Route
  // daneben ein zweites `todayStr` aus `toISOString()`, also den UTC-Tag, und verglich
  // ihn mit lokal gespeicherten Werten. Östlich von UTC lieferte das Dashboard dadurch
  // in den frühen Morgenstunden die Mahlzeiten des VORTAGS (in CEST zwischen 00:00 und
  // 02:00), westlich davon am späten Abend die von morgen; am Monatsersten traf es
  // zusätzlich den Budget-Monat. Die CI läuft in UTC, wo beide Schlüssel gleich sind -
  // deshalb war der Fehler dort nie zu sehen (CLAUDE.md führt genau diese Falle).
  //
  // Seit #829 ist "lokal" nicht mehr die Zone des Containers, sondern die des
  // HAUSHALTS (sync_config `household_timezone`, Rueckfall `TZ`). Der Unterschied
  // zaehlt genau dann, wenn beide auseinanderfallen - und `TZ` ist auf Umbrel,
  // TrueNAS oder Unraid nichts, was ein Nutzer erreicht. Datum, Uhrzeit und
  // Wochentag kommen deshalb aus EINER Ablesung dieser einen Zone; drei getrennte
  // Ableitungen waeren drei Gelegenheiten, an einer Tagesgrenze auseinanderzulaufen.
  const householdWall = utcToWall(now.toISOString(), householdTimeZone(d));
  const todayLocalKey = householdWall?.date
    ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const currentMonth = budgetMonthOf(todayLocalKey, budgetMonthStart(d));
  return { todayLocalKey, currentMonth };
}

/**
 * Was diese Anfrage aus der Uebersicht lesen darf: Modulrechte, Token-Scopes,
 * Haushaltsschalter und Haushaltsfassung in EINEM Set. Fuer jedes Modul, das
 * nicht gelesen wird, schreibt sie die leere Fassung in `result`; die Form der
 * Antwort bleibt.
 * @param {any} d
 * @param {any} req
 * @param {boolean} householdAudience
 * @param {string} currentMonth
 * @param {Record<string, unknown>} result
 */
function overviewGates(d, req, householdAudience, currentMonth, result) {
  // Modulrechte des Betrachters (#467, siehe DENIED_PAYLOAD oben). Gelesen aus
  // dem, was die Auth-Schicht schon aufgelöst hat: null für Admins und für
  // unbeschränkte Mitglieder. Was gesperrt ist, steht vor der ersten Abfrage
  // fest und wird gar nicht erst geholt - ein nachgelagerter Filter hätte die
  // Daten erst gelesen und dann weggeworfen.
  //
  // Dazu die Scopes eines API-Tokens: `dashboard:read` öffnet die Übersicht,
  // nicht die Module darin. Eine Kachel, deren Modul das Token nicht lesen darf,
  // kommt in derselben leeren Fassung wie bei einer Rollensperre. Die Quellen der
  // Countdowns gehoeren dazu: Dokumente haben keine eigene Kachel in dieser Antwort.
  const denied = hiddenModulesFor(req, [...Object.keys(DENIED_PAYLOAD), ...COUNTDOWN_MODULES]);
  // The wall rules of this answer (authorize/rows/household.ts) ask who it is for.
  const wallAudience = { display: req.authMethod === 'display', household: householdAudience };
  // The display wall reads its today sheet sources without module access (#1903),
  // before modulesLeftOut so the household switch still applies.
  openDisplayWallModules(denied, wallAudience);
  // UND DER HAUSHALTSSCHALTER (#1660, docs/DECISIONS.md 11). Bis dahin fragte
  // diese Stelle nur nach Rechten und Scopes: ein haushaltsweit abgeschaltetes
  // Modul lieferte seine Termine, Aufgaben, Buchungen und Medikamente weiter
  // aus, und nur der Browser liess die Kachel weg. Abschalten ist keine Sperre -
  // die eigenen Routen des Moduls bleiben offen -, aber was der Server
  // ungefragt in eine gemischte Antwort legt, folgt dem Schalter. Beide Achsen
  // in EINEM Set, damit jede Abfrage unten dieselbe Frage stellt; die leere
  // Fassung ist dieselbe wie bei einer Sperre, die Form der Antwort bleibt.
  const leftOut = modulesLeftOut(d, denied);
  // The third axis (#1817): a module the household audience carries no key of is
  // not read at all, in the same set.
  const emptyModules = () => Object.fromEntries(
    Object.entries(DENIED_PAYLOAD).map(([key, build]) => [key, build({ month: currentMonth })]),
  );
  for (const key of modulesOutsideHouseholdAudience(wallAudience, emptyModules)) leftOut.add(key);
  for (const key of leftOut) Object.assign(result, DENIED_PAYLOAD[key]?.({ month: currentMonth }));
  const allows = (moduleKey) => !leftOut.has(moduleKey);
  // Dasselbe fuer die Schluessel, die keinem Modul gehoeren (Countdowns,
  // Schnellzugriffe, die Auswahl der Einkaufs-Kachel).
  const wants = (key) => !householdAudience || householdAudienceShows(key);
  // GEBURTSTAGE HABEN ZWEI WEGE. Als RECHT gehoeren sie zum Kalender (siehe
  // DENIED_PAYLOAD), als SCHALTER sind sie ein eigenes Modul - dieselbe
  // Unterscheidung wie bei den Erinnerungen (reminder-origins.js). Ein
  // abgeschalteter Kalender nimmt einem Haushalt mit eingeschalteten
  // Geburtstagen die Kachel deshalb nicht weg; die leere Fassung, die der
  // Kalender-Eintrag oben eben geschrieben hat, ueberschreibt der Block unten.
  const birthdaysLeftOut = denied.has('calendar') || birthdaysSwitchedOff(d);
  if (birthdaysLeftOut) Object.assign(result, emptyBirthdaysOverview());
  return { denied, wallAudience, allows, wants, birthdaysLeftOut };
}

const router = express.Router();

/**
 * GET /api/v1/dashboard/versions
 * The change number of each area (#2994), moved by the triggers of migration
 * 307, counting only rows the caller sees. The overview, tasks and calendar ask
 * every 10 seconds and load their own data when a number went up. Under /dashboard so that a paired wall display
 * reaches it with its dashboard:read scope. An area the caller may not read is
 * not listed.
 * Response: { data: [{ area: 'calendar'|'rewards'|'tasks', version }] }
 */
router.get('/versions', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  res.json({ data: liveVersions(db.get(), req) });
});

/**
 * GET /api/v1/dashboard
 * Liefert aggregierte Daten für alle Dashboard-Widgets.
 * Jedes Widget-Objekt hat ein eigenes `error`-Feld falls die Abfrage fehlschlägt -
 * so bricht ein fehlerhaftes Widget nicht das gesamte Dashboard.
 *
 * Response: {
 *   upcomingEvents: CalendarEvent[],   // Nächste 5 Termine (`events_limit`: 8 oder 12)
 *   familyEvents:   CalendarEvent[],   // Termine je Mitglied fuer die Familienkarte (#1449)
 *   weekEvents:     WeekEvent[],       // Termine, die die Woche ab heute berühren (schlank)
 *   urgentTasks:    Task[],            // Max. 5 offene, sichtbare, begonnene Aufgaben jeder Prioritaet: Ueberfaellige zuerst, dann nach Faelligkeit (ohne Datum zuletzt), dann Prioritaet (tasksOverviewSlice)
 *   todayMeals:     Meal[],            // Mahlzeiten für heute
 *   pinnedNotes:    Note[],            // Angepinnte Notizen (max. 3)
 *   users:          User[],            // Alle User (für Avatar-Farben)
 *   memberTodayTasks: {user_id, open_count}[], // Heute fällige/überfällige offene Aufgaben je Mitglied
 *   tasksDoneToday: number,            // Heute fällige, bereits erledigte Aufgaben
 *   wallTasks:      {user_id, open_count, done_count, open: {id,title,due_date}[], done: {id,title}[]}[], // Haushaltssichtbare Aufgaben von heute je Mitglied (#1817)
 *   countdowns:     Countdown[]        // Markierte Termine + Aufgaben, bald ablaufende Dokumente (#647, #1705)
 *   quicklinks:      QuickLink[]        // Haushaltslinks der Kachelreihe (#469)
 * }
 */
router.get('/', validateRequest(), (req, res) => {
  const d = db.get();
  const result = {};
  const userId = req.authUserId || req.session.userId;

  // The widget options of the query (services/overview-query.ts): read once, as a
  // pure function; the reasons for each one stand there with its code.
  const options = overviewQueryOptions(req.query, { userId, display: req.authMethod === 'display' });
  const {
    taskCategories, noteCategories, householdAudience, eventsAssignedTo, includeBirthdays, eventsLimit,
  } = options;
  // A paired display reads the task and event parts under the wall rule with or
  // without the parameter (rowReader): the personal answer of a display is the wall
  // too, and audience=household is the wall for every account. Only the task and
  // event parts follow it here; the other blocks keep their own rules.
  const rowsReader = rowReader(req, { household: householdAudience });
  // Die Kalender-Auswahl der Kachel (#2062): Achse und Pruefung bei resolveCalendarSelection().
  let eventCalendars = null;
  try {
    eventCalendars = resolveCalendarSelection(d, options.eventsCalendar, userId);
  } catch (err) {
    log.error('calendar selection error:', err.message);
  }

  const now = new Date();
  const { todayLocalKey, currentMonth } = householdToday(d, now);

  const { denied, wallAudience, allows, wants, birthdaysLeftOut } = overviewGates(d, req, householdAudience, currentMonth, result);

  // EIN TAG, EINE ZONE, EIN JETZT fuer jeden Ausschnitt der Uebersicht.
  const overviewCtx = { today: todayLocalKey, zone: householdTimeZone(d), now };

  // serializeEvents() (routes/calendar/helpers.js) an diese Anfrage gebunden:
  // Dokumentrechte des Betrachters. Bleibt in der Route - ein Dienst,
  // der eine Route importiert, ist der Schichtbruch, den die Lint-Baseline zaehlt.
  const serializeForViewer = (events) => serializeEvents(events, {
    database: d, viewer: documentViewer(req), actorId: userId,
  });

  // Termine der Kachel und Woche des Streifens (services/calendar-slices.ts); die
  // Familienkarte steht weiter unten, hinter den Mitgliedern, die sie liest.
  if (allows('calendar')) {
    Object.assign(result, calendarOverviewSlice(d, rowsReader, overviewCtx, {
      userId, limit: eventsLimit, assignedTo: eventsAssignedTo, includeBirthdays,
      household: householdAudience, calendars: eventCalendars, serialize: serializeForViewer,
    }, runSlice));
  }

  // Aufgaben (services/tasks-slices.ts): drei Schluessel hier, drei weiter unten,
  // an ihren alten Stellen der Antwort.
  const tasks = allows('tasks')
    ? tasksOverviewSlice(d, rowsReader, overviewCtx, { categories: taskCategories }, runSlice)
    : null;
  if (tasks) {
    result.urgentTasks = tasks.urgentTasks;
    result.openTaskCount = tasks.openTaskCount;
    result.overdueTaskCount = tasks.overdueTaskCount;
  }

  // DIE EINKAUFS-BLOECKE (services/shopping-slices.ts): die Auswahl der Kachel
  // (#1818, gilt nur ihr, Begruendung beim Ausschnitt), die offene Zahl, die Listen
  // mit Vorschau und die Kachel-Fassung. Die zwei Zahlen stehen hier, Listen und
  // Kachel weiter unten, an ihren alten Stellen der Antwort.
  const shopping = allows('shopping')
    ? shoppingOverviewSlice(d, rowsReader, overviewCtx, {
      listSelection: options.shoppingListSelection,
      withTile: wants('shoppingTile'),
    }, runSlice)
    : null;
  if (shopping) {
    result.shoppingOpenCount = shopping.shoppingOpenCount;
    result.shoppingOpenLists = shopping.shoppingOpenLists;
  }

  // Heutiges Essen (services/meals-slices.ts).
  if (allows('meals')) {
    result.todayMeals = mealsOverviewSlice(d, rowsReader, overviewCtx, {}, runSlice).todayMeals;
  }
  // The display wall gets the fields of the wall line only (#1903).
  Object.assign(result, { todayMeals: wallMeals(result.todayMeals, wallAudience) });

  // Neueste Notizen (services/notes-slices.ts).
  if (allows('notes')) {
    Object.assign(result, notesOverviewSlice(d, rowsReader, overviewCtx, { categories: noteCategories }, runSlice));
  }

  // Einkaufslisten mit offenen Artikeln und die Fassung der Kachel (#1818), aus
  // dem Einkaufs-Ausschnitt oben. Scheitert die Kachel, fehlt das Feld, und die
  // Kachel zeigt alle Listen.
  if (shopping) {
    result.shoppingLists = shopping.shoppingLists;
    if (shopping.shoppingTile) result.shoppingTile = shopping.shoppingTile;
  }

  // Die Haushaltsmitglieder (services/members-slices.ts), auch fuer die Familienkarte.
  const membersSlice = membersOverviewSlice(d, rowsReader, overviewCtx, {}, runSlice);
  Object.assign(result, membersSlice);

  // Die Familienkarte (#1449): ohne „nur meine" und ohne die Kalender-Auswahl.
  if (allows('calendar')) {
    Object.assign(result, familyEventsOverviewSlice(d, rowsReader, overviewCtx, {
      userId, members: result.users, includeBirthdays, household: householdAudience, serialize: serializeForViewer,
    }, runSlice));
  }

  // Die Geburtstags-Kachel (services/birthdays-slices.ts), siehe overviewGates().
  if (!birthdaysLeftOut) {
    Object.assign(result, birthdaysOverviewSlice(d, rowsReader, overviewCtx, {}, runSlice));
  }

  // Countdowns (#647, #1705) gehoeren mehreren Modulen: ihre Sperre ist `denied`
  // als Argument, keine Zeile in DENIED_PAYLOAD.
  if (wants('countdowns')) {
    Object.assign(result, countdownsOverviewSlice(d, rowsReader, overviewCtx, {
      userId, hiddenModules: denied,
    }, runSlice));
  }

  // Schnellzugriffe (#469): gehoeren keinem Modul, also keine Zeile in
  // DENIED_PAYLOAD; geteilt gegen privat setzt listQuickLinksFor() je Person durch.
  // Kein Ausschnitt, weil ein Dienst keine Route importieren darf (Lint-Baseline).
  if (wants('quicklinks')) {
    result.quicklinks = runSlice('quick links', () => listQuickLinksFor(userId, isAdminRequest(req)), []);
  }

  // Budget des Monats und offene geteilte Ausgaben (services/budget-slices.ts).
  if (allows('budget')) {
    Object.assign(result, budgetOverviewSlice(d, rowsReader, overviewCtx, { month: currentMonth }, runSlice));
  }

  if (allows('budget')) {
    Object.assign(result, splitBalanceOverviewSlice(d, rowsReader, overviewCtx, { userId }, runSlice));
  }

  // Belohnungen (services/rewards-slices.ts): Freigeber und Geld-Leser kennt nur die Anfrage.
  if (allows('rewards')) {
    Object.assign(result, rewardsOverviewSlice(d, rowsReader, overviewCtx, {
      approver: isAdminRequest(req), moneyReader: moneyReader(req),
    }, runSlice));
  }

  // Gesundheit (services/health-slices.ts): die EIGENEN Dosen, Fasten, Naehrwerte.
  if (allows('health')) {
    Object.assign(result, healthOverviewSlice(d, rowsReader, overviewCtx, { members: membersSlice.users }, runSlice));
  }

  // Haushaltshilfe (services/housekeeping-slices.ts): ob Betraege sichtbar sind, weiss nur die Anfrage.
  if (allows('housekeeping')) {
    Object.assign(result, housekeepingOverviewSlice(d, rowsReader, overviewCtx, {
      viewsAmounts: () => requestHasCapability(d, req, 'housekeeping_view_amounts'),
    }, runSlice));
  }
  // Abfuhr heute und morgen (services/waste-slices.ts).
  if (allows('waste')) {
    Object.assign(result, wasteOverviewSlice(d, rowsReader, overviewCtx, {}, runSlice));
  }

  // Die EIGENE Schicht von heute (services/schedule-slices.ts).
  if (allows('schedule')) {
    Object.assign(result, scheduleOverviewSlice(d, rowsReader, overviewCtx, { userId }, runSlice));
  }

  // Vorrat „läuft bald ab", haushaltsweit. Ein Fehler setzt `null`: die Kachel sagt
  // „erneut versuchen" statt einer leeren Liste, die „nichts laeuft ab" behauptete.
  if (allows('pantry')) {
    result.pantryExpiring = runSlice('pantryExpiring', () => pantryExpiringSlice(d, todayLocalKey), null);
  }
  // The display wall gets the name of an expiring item only (#1903).
  Object.assign(result, { pantryExpiring: wallPantryExpiring(result.pantryExpiring, wallAudience) });

  // Die zweite Haelfte der Aufgaben-Bloecke, an der Stelle, die diese Schluessel
  // in der Antwort immer hatten (die Reihenfolge haelt der Golden Master fest).
  if (tasks) {
    result.memberTodayTasks = tasks.memberTodayTasks;
    result.wallTasks = tasks.wallTasks;
    result.tasksDoneToday = tasks.tasksDoneToday;
  }

  // Verfuegbarkeitsstatus je Mitglied fuer die Familien-Kachel (#1591). Kein
  // Modul-Gate: der Status gehoert der Person, nicht dem Family-Modul.
  const statusSlice = familyStatusesOverviewSlice(d, rowsReader, overviewCtx, {
    includeScheduleAbsences: allows('schedule'),
  }, runSlice);
  // Die Notiz eines ANDEREN Mitglieds sieht nur, wer das Modul `family` lesen
  // darf (#3071): dieselbe Frage wie auf GET /api/v1/availability, jetzt auch
  // hier - vorher sah ein gescoptes Token ohne `family:read` die Notiz ueber
  // die Uebersicht, obwohl die eigene Route es abwies.
  const visibleStatuses = redactOthersAvailabilityNotes(statusSlice.familyStatuses, req);
  // Die Wand zeigt den Status nur lesend und ohne Notiz (#1591, Review): eine
  // Notiz ist Freitext und die Wand steht in einem gemeinsamen Raum.
  Object.assign(result, { familyStatuses: wallFamilyStatuses(visibleStatuses, wallAudience) });

  // DIE HAUSHALTSFASSUNG (#1817): von der leeren Fassung aus, nur was die Wand
  // zeichnet. Hier, hinter jeder Abfrage - ein Block, den jemand oben ergaenzt,
  // erreicht die Wand erst ueber die Allowlist.
  res.json(householdAudience ? householdAudienceAnswer(result, emptyAnswer({ month: currentMonth })) : result);
});

export default router;
