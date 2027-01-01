/**
 * Modul: Erinnerungen (Reminders)
 * Zweck: REST-API für Erinnerungen an Aufgaben und Kalender-Events
 * Abhängigkeiten: express, server/db.js
 */

import { createLogger } from '../logger.js';
import express from 'express';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import * as v from '../api/formats.ts';
import { validateRequest } from '../api/validate-request.ts';
import { syncAllBirthdayReminders, withYearlyDayCounts } from '../services/birthdays.js';
import { fanOutEventReminders, eventAuthorId } from '../services/event-reminder-fanout.js';
import {
  deniedModules,
  reminderTargetVisible,
  asksHouseholdAudience,
  visibleWhere,
} from '../authorize/index.ts';
import { tokenAllows } from '../scopes.js';
import { ORIGIN_MODULE, withoutSwitchedOffModules } from '../services/reminder-origins.js';
import { withoutGoneEvents } from '../services/reminder-deleted-occurrence.js';
import { openTaskReminderSql, remindAtCompareKey, remindAtUtcSql } from '../utils/reminder-schedule.js';
import { moveNoticeFields } from '../services/shopping-move-notices.js';
import { syncTaskDefaultReminders, optOutOfDefaultReminder } from '../services/task-default-reminders.ts';
import { sqlInList } from '../utils/sql-in-list.ts';

const log    = createLogger('Reminders');
const router = express.Router();

// Exportiert fuer den Guard in test/test-disabled-module-reminders.js: jeder
// Wert muss in ORIGIN_MODULE stehen, sonst faellt er still aus `/pending`.
export const VALID_ENTITY_TYPES = ['task', 'event', 'subscription', 'inventory_item', 'inventory_tracked_date', 'pantry_item', 'cycle_period', 'cycle_log_nudge', 'schedule_entry', 'schedule_extra_entry', 'waste_pickup', 'document_expiry', 'health_prevention_due', 'fasting_goal', 'fasting_next_start', 'shopping_move_returned', 'meal'];

/**
 * Nach jedem Schreibvorgang an den Erinnerungen eines Termins: die Zugewiesenen
 * nachziehen (#921).
 *
 * EINE ZEILE HINTER JEDEM DER VIER WEGE, weil die Regel dieselbe ist. Setzen,
 * Ersetzen, einzeln Loeschen und Alles-Loeschen enden alle hier, und
 * `fanOutEventReminders` liest die Vorlage jedes Mal frisch: nach einem
 * Loeschen ist sie leer, und dann raeumt derselbe Aufruf die geerbten Zeilen
 * ab, statt Meldungen stehen zu lassen, die der Ersteller gerade abgeschafft
 * hat. Verteilt wird nur, wenn der Aufrufer den Termin ANGELEGT hat - wer sich
 * sonst eine Erinnerung setzt, setzt sie fuer sich.
 */
function syncEventFanout(entityType, entityId, userId) {
  if (entityType !== 'event') return;
  try {
    if (eventAuthorId(db.get(), entityId) !== userId) return;
    fanOutEventReminders(db.get(), entityId, userId);
  } catch (err) {
    // Bewusst nicht durchgereicht: die eigene Erinnerung des Aufrufers steht
    // bereits, und sie darf nicht daran scheitern, dass das Nachziehen fuer
    // jemand anderen schiefging. Stumm bleibt es trotzdem nicht (#... siehe
    // das stille catch, das monatelang einen ReferenceError verdeckt hat).
    log.error('Error fanning out event reminders:', err.message);
  }
}

/**
 * HERKÜNFTE, DIE EIN LAUF LAUFEND HERSTELLT und die deshalb keine Handeingabe
 * annehmen: `pantry_item` stellt server/services/pantry-reminders.js in JEDEM
 * Benachrichtigungsdurchgang wieder her. Ein von Hand gesetzter Termin ist dort
 * binnen einer Minute weg, und zwar spurlos - ihn anzunehmen wäre eine Zusage,
 * die niemand hält. Ein ehrliches 400 sagt es sofort.
 *
 * `schedule_entry` gehört aus demselben Grund dazu:
 * server/services/schedule-reminders.js stellt seine Zeile bei jedem Lauf neu
 * her, und `entity_id` zeigt zudem auf einen Anker
 * (`schedule_reminder_entries`), den ein Aufrufer von aussen gar nicht bilden
 * könnte.
 *
 * `schedule_extra_entry` ebenso: derselbe periodische Sync stellt sie her,
 * auch wenn `entity_id` hier direkt auf eine echte `schedule_extra_shifts`-
 * Zeile zeigt statt auf einen Anker - der Vorlauf selbst
 * (`reminder_offset_minutes`) ist nur ueber die Extra-Routen aenderbar, nicht
 * ueber diesen generischen Router.
 *
 * WARUM NICHT AUCH `subscription`, `inventory_item`, `inventory_tracked_date`.
 * Auch sie werden abgeleitet, aber nur beim SCHREIBEN ihres Objekts: dort hält
 * ein handgesetzter Termin bis zur nächsten Änderung des Abos oder Geräts, und
 * das ist eine Halbwertszeit, mit der man arbeiten kann. Sie mitzusperren wäre
 * die geradere Regel und ein rückwirkender Bruch an einer zugesagten
 * `/api/v1`-Oberfläche, für den es keinen Anlass gibt. Die Unterscheidung ist
 * nicht Bequemlichkeit, sondern der Unterschied zwischen "hält bis du es
 * änderst" und "ist in sechzig Sekunden weg" (Entscheidung 2026-08-26).
 *
 * `cycle_period` und `cycle_log_nudge` gehören aus einem verwandten, aber
 * eigenen Grund dazu: server/services/cycle-reminders.js stellt ihre Zeile bei
 * jedem Lauf neu her, und `entity_id` zeigt auf einen Anker
 * (`cycle_reminder_anchors`), den ein Aufrufer von außen gar nicht bilden
 * könnte - ein vorhergesagter Periodenbeginn und "heute noch nicht geloggt"
 * sind beide keine gespeicherte Zeile, an die man von Hand eine Erinnerung
 * hängen könnte.
 *
 * `document_expiry` gehört dazu, obwohl `subscription`/`inventory_item`/
 * `inventory_tracked_date` es nicht tun: dort haelt ein handgesetzter Termin
 * bis zur naechsten Aenderung des Objekts, hier nicht.
 * documents.js#syncDocumentExpiryReminder loescht bei JEDEM Speichern ALLE
 * Zeilen der Entitaet, nicht nur die eigenen - ein Schreibweg, der das
 * respektiert, haette also nie eine Halbwertszeit, mit der man arbeiten kann.
 * Zusaetzlich haette ein settable `document_expiry` keine Sichtbarkeitspruefung
 * auf das einzelne Dokument (nur `mayTouchOrigin()` auf das Modul): ein
 * Mitglied koennte `entity_id`s fremder, privater Dokumente erraten und ihre
 * Namen ueber `GET /reminders/pending` zurücklesen.
 *
 * `health_prevention_due` gehört ebenfalls dazu: server/services/prevention-reminders.js
 * stellt sie bei jedem periodischen Lauf, nach jedem Schreiben eines Eintrags
 * und nach jeder Betreuungs-Änderung neu her - ein von Hand gesetzter Termin
 * wäre binnen einer Minute weg, wie bei `pantry_item`.
 *
 * Die LESEWEGE (GET) kennen alle Typen weiter: der Erinnerungs-Toast muss eine
 * abgeleitete Meldung anzeigen und wegwischen können.
 */
const DERIVED_ENTITY_TYPES = ['pantry_item', 'cycle_period', 'cycle_log_nudge', 'schedule_entry', 'schedule_extra_entry', 'waste_pickup', 'document_expiry', 'health_prevention_due', 'fasting_goal', 'fasting_next_start', 'shopping_move_returned'];

/* DIESER ROUTER IST EINE MISCHSTELLE, UND SEIN PFAD SAGT DAS NICHT.
 *
 * `/api/v1/reminders` löst über `moduleForPath()` auf `calendar` auf - der
 * Router teilt sich das Scope-Modul mit Kalender und Geburtstagen (scopes.js).
 * Die Zeilen, die er ausliefert, stammen aber aus SECHS Modulen: er nennt
 * Aufgabentitel, Abo-Namen, Inventar-Gegenstände und seit #811 auch
 * Vorratsartikel.
 *
 * Damit reichte ein Token mit `calendar:read`, um über `/reminders/pending` den
 * Namen eines Vorratsartikels zu lesen, und `calendar:write`, um die Meldung zu
 * verwerfen - ohne je einen `pantry`- oder `budget`-Scope zu besitzen. Dasselbe
 * gilt für ein Mitglied, dem ein Modul per `access_permissions` entzogen ist:
 * der Pfad-Guard in server/index.js fragt nach `calendar` und lässt es durch.
 *
 * Genau die Lage, für die es `deniedModules()` gibt (siehe dessen Kommentarkopf
 * zu /dashboard): wo ein Endpunkt Inhalte aus mehreren Modulen trägt, muss das
 * Aussortieren in der Route passieren. Eine Rechteregel darf nicht in einer
 * Middleware wohnen.
 *
 * Der Befund kam aus der PR-Review zu #811 und ist älter als dieses Feature -
 * er betraf fünf Herkünfte, bevor die sechste dazukam. Deshalb gibt es eine
 * Karte über alle und keine Ausnahme für die neue. Sie steht seit #1279 in
 * server/services/reminder-origins.js, weil auch die Zustellung sie braucht.
 */

/**
 * Darf dieser Aufrufer eine Erinnerung dieser Herkunft sehen bzw. anfassen?
 * Beide Achsen, wie überall: Token-Scopes (Allowlist) und Mitgliedsrechte
 * (Denylist).
 */
function mayTouchOrigin(req, entityType, access = 'read') {
  const moduleKey = ORIGIN_MODULE[entityType];
  // Eine unbekannte Herkunft ist keine, die dieser Router ausliefern soll.
  if (!moduleKey) return false;
  if (deniedModules(req.sessionModuleAccess).has(moduleKey)) return false;
  return tokenAllows(req.authScopes, moduleKey, access);
}

/** Die Herkünfte, die dieser Aufrufer lesen darf - als SQL-taugliche Liste. */
function readableOrigins(req) {
  return Object.keys(ORIGIN_MODULE).filter((type) => mayTouchOrigin(req, type, 'read'));
}

/**
 * Anzeigename des Zyklus-Eigentümers zu einer 'partner_period'-Zeile (siehe
 * server/services/cycle-reminders.js#syncPartnerReminder). Ein eigener
 * kleiner Nachschlag statt eines JOINs in der Sammelabfrage unten - die gilt
 * für sechs Herkünfte, und `users.display_name` braucht nur die seltene
 * Partner-Zeile. Gleiche Begründung und gleiche Form wie
 * notifications.js#cycleOwnerName - keine zweite Wahrheit.
 */
function cycleOwnerName(anchorId) {
  return db.get().prepare(`
    SELECT u.display_name AS name FROM cycle_reminder_anchors a
    JOIN users u ON u.id = a.user_id WHERE a.id = ?
  `).get(anchorId)?.name || null;
}

/** Herkünfte, die ein Schreibweg annehmen darf: alle ausser den abgeleiteten. */
export const SETTABLE_ENTITY_TYPES = VALID_ENTITY_TYPES.filter((t) => !DERIVED_ENTITY_TYPES.includes(t));

/** Fehlertext, wenn ein Schreibweg eine abgeleitete Herkunft von Hand setzen will. */
function derivedTypeError(entityType) {
  return `Reminders for ${entityType} are derived from the item itself and cannot be set here.`;
}

/*
 * DAS MODULRECHT IST NICHT DIE ZEILE. `mayTouchOrigin()` sagt, ob der Aufrufer
 * Aufgaben, Termine oder Abos ueberhaupt anfassen darf - nicht, ob er DIESE
 * Aufgabe sieht. Bis hierher fragte das kein Schreibweg: eine Erinnerung liess
 * sich auf eine geratene Kennung setzen, auch auf eine, die es nicht gibt, und
 * `/pending` nannte danach den Titel. Die Regel selbst steht in
 * authorize/rows/reminders.ts und ist die des jeweiligen Moduls.
 *
 * 404 FUER BEIDES, "gibt es nicht" und "siehst du nicht": der Unterschied
 * zwischen den Antworten waere die Auskunft, die die Sichtbarkeit verweigert.
 *
 * NUR AN POST UND PUT. Lesen, Verwerfen und Loeschen treffen ausschliesslich
 * Zeilen mit `created_by = <Aufrufer>` und nennen keinen Titel; wer eine eigene
 * Erinnerung aufraeumen will, deren Ziel er nicht mehr sieht, soll das koennen.
 */
const TARGET_NOT_FOUND = { error: 'Entity not found.', code: 404 };

// Obergrenze für mehrere Erinnerungen je Entität (z. B. Kalender-Termin, #436).
const MAX_REMINDERS_PER_ENTITY = 5;

// `remind_at` als Zeitpunkt, nie als Text der Spalte (#1364).
const REMIND_AT_KEY = remindAtUtcSql('r.remind_at');

// Eine erledigte oder abgelegte Aufgabe erinnert nicht mehr: nicht im Toast und in
// der Glocke (`/pending`), nicht in der lokal geplanten Benachrichtigung, die auch
// feuert, wenn niemand mehr nachfragt (`/upcoming`), und nicht in der Zustellung.
// Uebersprungen, nicht geloescht: wird die Aufgabe VOR der Faelligkeit wieder
// geoeffnet, kommt die Erinnerung zurueck. Eine, die faellig wurde, waehrend die
// Aufgabe zu war, gilt als verpasst (services/notifications.js raeumt sie ab).
const OPEN_TASK_REMINDER_SQL = `
      AND ${openTaskReminderSql('r')}`;

/**
 * Die Erinnerungen des Aufrufers in einem Zeitraum: EINE Abfrage fuer `/pending`
 * und `/upcoming`, damit die Riegel keine zweite Fassung bekommen. Herkunft,
 * Sichtbarkeit, Waisen, abgeschaltete Module, Titel und Haushaltsansicht stehen
 * nur hier; die Routen sagen nur noch, welchen Zeitraum sie wollen.
 *
 * `limit` greift NACH `withoutSwitchedOffModules()`, also nicht als SQL-`LIMIT`:
 * der Haushaltsschalter filtert in JavaScript, und eine Zeile eines abgeschalteten
 * Moduls duerfte sonst einen Platz wegnehmen, den der Aufrufer nie zu sehen bekommt.
 *
 * @param {object} req
 * @param {object} query
 * @param {{ sql: string, params: string[] }} query.window  Zeit-Bedingung mit ihren Werten
 * @param {Set<string>|null} [query.types]  Herkuenfte einengen, nie erweitern
 * @param {string} [query.columns]  Weitere Spalten, mit fuehrendem Komma
 * @param {string} [query.orderBy]  Sortierung als SQL - nie Nutzereingabe
 * @param {number} [query.limit]
 * @returns {object[]}
 */
function callerReminders(req, {
  window, types = null, columns = '', orderBy = 'r.remind_at ASC', limit = Infinity,
}) {
  if (asksHouseholdAudience(req.query)) return [];
  const userId = req.authUserId || req.session.userId;
  syncAllBirthdayReminders(db.get(), userId, new Date());
  syncTaskDefaultReminders(db.get(), new Date(), userId);

  // Nur die Herkünfte, die dieser Aufrufer sehen darf - der Pfad-Guard fragt
  // für den ganzen Router nach `calendar` und deckt die anderen fünf nicht.
  const origins = readableOrigins(req).filter((type) => !types || types.has(type));
  if (!origins.length) return [];
  const originList = sqlInList(origins);

  const found = db.get().prepare(`
    SELECT
      r.*,
      CASE r.entity_type
        WHEN 'task'  THEN (SELECT title FROM tasks           WHERE id = r.entity_id)
        WHEN 'event' THEN (SELECT title FROM calendar_events WHERE id = r.entity_id)
        WHEN 'subscription' THEN (SELECT name FROM budget_subscriptions WHERE id = r.entity_id)
        WHEN 'inventory_item' THEN (SELECT name FROM inventory_items WHERE id = r.entity_id)
        WHEN 'inventory_tracked_date' THEN (
          SELECT ii.name || ' · ' || d.label
          FROM inventory_item_dates d JOIN inventory_items ii ON ii.id = d.item_id
          WHERE d.id = r.entity_id
        )
        WHEN 'pantry_item' THEN (SELECT name FROM pantry_items WHERE id = r.entity_id)
        WHEN 'cycle_period' THEN (SELECT anchor_date FROM cycle_reminder_anchors WHERE id = r.entity_id)
        WHEN 'cycle_log_nudge' THEN (SELECT anchor_date FROM cycle_reminder_anchors WHERE id = r.entity_id)
        WHEN 'schedule_entry' THEN (
          SELECT t.name FROM schedule_reminder_entries e JOIN schedule_shift_types t ON t.id = e.shift_type_id
          WHERE e.id = r.entity_id
        )
        WHEN 'schedule_extra_entry' THEN (
          SELECT t.name FROM schedule_extra_shifts e JOIN schedule_shift_types t ON t.id = e.shift_type_id
          WHERE e.id = r.entity_id
        )
        WHEN 'waste_pickup' THEN (
          SELECT t.name FROM waste_reminder_entries e JOIN waste_types t ON t.id = e.type_id
          WHERE e.id = r.entity_id
        )
        WHEN 'document_expiry' THEN (SELECT name FROM family_documents WHERE id = r.entity_id)
        WHEN 'health_prevention_due' THEN (
          SELECT COALESCE(t.name, pr.name) FROM health_prevention_records pr
          LEFT JOIN health_prevention_types t ON t.id = pr.type_id
          WHERE pr.id = r.entity_id
        )
        WHEN 'meal' THEN (SELECT title FROM meals WHERE id = r.entity_id)
      END AS entity_title,
      -- Unterscheidet die eigene Perioden-Erinnerung von einer an eine
      -- Partnerperson weitergereichten (gleicher entity_type 'cycle_period',
      -- siehe cycle-reminders.js#syncPartnerReminder) - ohne das läse der
      -- Partner-Toast "Nächste Periode - <Datum>" als wäre es die eigene.
      -- cycle_owner_name wird bewusst NICHT hier mitgeholt (kein JOIN auf
      -- users in dieser Sammelabfrage für sieben Herkünfte), sondern weiter
      -- unten verzögert und nur für tatsächliche 'partner_period'-Zeilen
      -- geholt - gleiche Form wie notifications.js.
      CASE WHEN r.entity_type = 'cycle_period'
        THEN (SELECT kind FROM cycle_reminder_anchors WHERE id = r.entity_id) END AS cycle_anchor_kind
      ${columns}
    FROM reminders r
    WHERE r.created_by  = ?
      AND r.dismissed   = 0
      AND ${window.sql}
      AND r.entity_type IN (${originList.sql})
      -- Der Titel wird nur fuer eine Zeile aufgeloest, die der Aufrufer
      -- sieht (authorize/rows/reminders.ts). Das Modulrecht darueber sagt
      -- nichts ueber die einzelne Aufgabe, und die Sichtbarkeit aendert sich
      -- nach dem Anlegen. Uebersprungen, nicht geloescht.
      AND ${visibleWhere('reminders', 'r', 'r.created_by', { database: db.get() })}
      -- Eine 'cycle_period'/'cycle_log_nudge'-Zeile, deren Anker bereits
      -- geloescht wurde (Eigentuemer geloescht, Einstellung geaendert, o.ae.),
      -- aber deren periodischer Sync noch nicht wieder gelaufen ist, darf
      -- hier nicht auftauchen - ohne Anker fehlt cycle_anchor_kind, und die
      -- Zeile faellt im Client auf die eigene "naechste Periode"-Darstellung
      -- zurueck (Falschzuordnung an eine Partnerperson, schlimmer als vorher).
      -- Lieber kurz gar nicht zeigen, bis der Sync sie ohnehin loescht.
      AND (
        r.entity_type NOT IN ('cycle_period', 'cycle_log_nudge')
        OR EXISTS (SELECT 1 FROM cycle_reminder_anchors WHERE id = r.entity_id)
      )
      -- Dasselbe fuer Aufgaben und Termine, aus einem anderen Grund: seit
      -- Migration v217 raeumen zwei AFTER-DELETE-Trigger die Erinnerungen
      -- einer geloeschten Aufgabe/eines geloeschten Termins mit ab, es sollte
      -- hier also gar keine verwaiste Zeile mehr geben. Der Verweis bleibt
      -- aber ein WEICHER (kein Fremdschluessel auf tasks/calendar_events),
      -- und was ohne Fremdschluessel haelt, haelt nur, solange niemand einen
      -- Weg daran vorbei baut - ein Tabellen-Rebuild, der den Trigger nicht
      -- wieder anlegt, reicht schon. Was hier durchkaeme, waere eine Zeile
      -- ohne entity_title: im Toast eine leere Zeile, in der
      -- Push-Benachrichtigung ein leerer Text (services/notifications.js
      -- traegt denselben Riegel). Nichts zu zeigen ist besser.
      AND (
        r.entity_type != 'task'
        OR EXISTS (SELECT 1 FROM tasks WHERE id = r.entity_id)
      )
      AND (
        r.entity_type != 'event'
        OR EXISTS (SELECT 1 FROM calendar_events WHERE id = r.entity_id)
      )
      AND (
        r.entity_type != 'meal'
        OR EXISTS (SELECT 1 FROM meals WHERE id = r.entity_id)
      )
      ${OPEN_TASK_REMINDER_SQL}
    ORDER BY ${orderBy}
  `).all(userId, ...window.params, originList.param);

  // Die dritte Achse neben Token-Scopes und Mitgliedsrechten: ein Modul, das
  // der Haushalt abgeschaltet hat, gibt es hier nicht - auch nicht als
  // Toast (#1279). Übersprungen, nicht gelöscht: siehe
  // withoutSwitchedOffModules() für den Grund.
  //
  // Ein geloeschtes erstes Vorkommen einer Serie meldet sich ebenfalls nicht
  // (#2470, services/reminder-deleted-occurrence.js) - vor dem Limit, damit
  // eine solche Zeile keine sichtbare aus `/upcoming` verdraengt.
  const rows = withoutGoneEvents(
    db.get(),
    withoutSwitchedOffModules(db.get(), found),
  ).slice(0, limit);
  withYearlyDayCounts(db.get(), rows);

  // Nur für die tatsächlichen Partner-Zeilen geholt (rar) - siehe Kommentar
  // an cycle_anchor_kind oben. Bleibt bei jeder anderen Zeile `undefined`
  // und damit aus der JSON-Antwort draußen, statt als `null` zu erscheinen.
  for (const row of rows) {
    if (row.cycle_anchor_kind === 'partner_period') {
      row.cycle_owner_name = cycleOwnerName(row.entity_id);
    }
    // Gleiche Lage wie oben, fuer D6: nur die geerbte Zeile (assigned_from
    // gesetzt) nennt die betreute Person - server/services/notifications.js
    // #preventionDueBody haelt denselben Riegel fuer die Push-Benachrichtigung,
    // hier fuer den In-App-Toast (Review #1256: die eine Stelle folgte der
    // anderen nicht).
    // Die Meldung "Umzug zurueckgenommen" (#1912) traegt ihre Namen selbst:
    // verzoegert geholt wie oben, nur fuer ihre Zeilen.
    if (row.entity_type === 'shopping_move_returned') {
      const notice = moveNoticeFields(db.get(), row.entity_id);
      if (notice) {
        row.entity_title = notice.item_name;
        row.move_notice = notice;
        if (notice.back_list_id) row.target_url = `/shopping?list=${notice.back_list_id}`;
      }
    }
    if (row.entity_type === 'meal') {
      const meal = db.get().prepare('SELECT date FROM meals WHERE id = ?').get(row.entity_id);
      row.target_url = `/meals?open=${row.entity_id}&date=${meal.date}`;
    }
    if (row.entity_type === 'health_prevention_due' && row.assigned_from != null) {
      row.prevention_subject_name = db.get().prepare(`
        SELECT u.display_name FROM health_prevention_records pr
        JOIN users u ON u.id = pr.user_id
        WHERE pr.id = ?
      `).get(row.entity_id)?.display_name;
    }
  }

  return rows;
}

// Ein unerwarteter Fehler geht an den zentralen Fehlerhandler (#2810): 500 mit
// festem Satz, geloggt mit Methode und Routenmuster. Die Routen fangen nichts
// selbst ab; was das Schema der Operation schon prueft (validateRequest()),
// prueft der Handler nicht noch einmal.

// --------------------------------------------------------
// GET /api/v1/reminders/pending
// Gibt alle fälligen, nicht-verworfenen Erinnerungen des aktuellen Nutzers zurück.
// "Fällig" = remind_at <= jetzt, als Zeitpunkt verglichen (#1364)
// Response: { data: Reminder[] }
//
// `audience=household` (#1817): die Fassung fuer eine geteilte Flaeche. Eine
// Erinnerung gilt immer der Person, die um sie gebeten hat - es gibt keine, die
// dem Haushalt gehoert. Die Wand fragt mit dem Parameter und bekommt nichts,
// auch aus der Sitzung dieser Person. Dieselbe Erkennung wie in GET /dashboard
// (`asksHouseholdAudience`); Glocke und Toast fragen ohne ihn.
// --------------------------------------------------------
router.get('/pending', validateRequest(), (req, res) => {
  const now = remindAtCompareKey(new Date().toISOString());
  res.json({ data: callerReminders(req, { window: { sql: `${REMIND_AT_KEY} <= ?`, params: [now] } }) });
});

const UPCOMING_MAX_DAYS = 14;
const UPCOMING_MAX_ROWS = 200;

/**
 * Ein Fensterrand als Zeitpunkt. Ohne Zone ist er UTC, wie die Spalte: `v.datetime`
 * bringt ihn in dieselbe Form wie einen geschriebenen `remind_at`-Wert, das `Z`
 * hier verhindert, dass `Date` ihn als Ortszeit des Servers liest.
 *
 * Der Vergleich mit der Rueckrichtung faengt, was das Format durchlaesst und
 * `Date` still weiterzaehlt: der 31. Februar waere sonst der 3. Maerz.
 */
function windowEdge(value, field) {
  const checked = v.datetime(value, field, true, { to: 'utc' });
  if (checked.error) return checked;
  const ms = Date.parse(`${checked.value}Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== checked.value) {
    return { value: null, error: `${field} must be a valid date and time.` };
  }
  return { value: remindAtCompareKey(ms), ms, error: null };
}

/**
 * `types=task,event` als Menge; ohne Parameter `null`, also keine Einengung.
 * Bleibt neben dem Schema: ein wiederholter Parameter (`types=a&types=b`)
 * kommt als Liste an, und die liest dieser Weg nicht.
 */
function originFilter(value) {
  if (value === undefined) return { value: null, error: null };
  const types = typeof value === 'string' ? value.split(',') : [];
  if (!types.length || !types.every((type) => VALID_ENTITY_TYPES.includes(type))) {
    return { value: null, error: `types must be a comma-separated list of: ${VALID_ENTITY_TYPES.join(', ')}.` };
  }
  return { value: new Set(types), error: null };
}

// --------------------------------------------------------
// GET /api/v1/reminders/upcoming?from=<iso>&to=<iso>&types=task,event
// Die noch nicht faelligen Erinnerungen des aktuellen Nutzers in einem Fenster,
// fuer einen Client, der sie lokal einplant. Beide Raender zaehlen. Das Fenster
// schliesst an `/pending` an: dort `<= jetzt`, hier `> jetzt`, auch wenn `from`
// in der Vergangenheit liegt.
// Sortierung und Fenster lesen den Zeitpunkt, nicht den Text: eine alte Zeile mit
// Offset stuende sonst an der falschen Stelle und fiele am Limit falsch heraus.
// `fires_at` kommt nur hier dazu, `/pending` bleibt, wie es war.
// Response: { data: UpcomingReminder[] }
// --------------------------------------------------------
router.get('/upcoming', validateRequest(), (req, res) => {
  const from  = windowEdge(req.query.from, 'from');
  const to    = windowEdge(req.query.to, 'to');
  const types = originFilter(req.query.types);
  const errors = v.collectErrors([from, to, types]);
  if (!errors.length && to.ms < from.ms) {
    errors.push('to must not be before from.');
  }
  if (!errors.length && to.ms - from.ms > UPCOMING_MAX_DAYS * 24 * 60 * 60 * 1000) {
    errors.push(`The window may span at most ${UPCOMING_MAX_DAYS} days.`);
  }
  if (errors.length) {
    return res.status(400).json({ error: errors.join(' '), code: 400 });
  }

  const now = remindAtCompareKey(new Date());
  res.json({
    data: callerReminders(req, {
      window: {
        sql: `${REMIND_AT_KEY} > ? AND ${REMIND_AT_KEY} >= ? AND ${REMIND_AT_KEY} <= ?`,
        params: [now, from.value, to.value],
      },
      types: types.value,
      // Sekunden mit `Z` wie `created_at` und Co.: `.iso8601` in Swift liest
      // keine Sekundenbruchteile.
      columns: `, substr(${REMIND_AT_KEY}, 1, 19) || 'Z' AS fires_at`,
      orderBy: `${REMIND_AT_KEY} ASC, r.id ASC`,
      limit: UPCOMING_MAX_ROWS,
    }),
  });
});

// Die vier Wege mit `entity_type`/`entity_id` in der Query: Typ, Liste und
// Pflicht prueft das Schema. Ihre Absage `entity_type and entity_id are
// required.` bleibt fuer `entity_id=0`, das das Schema als ganze Zahl
// durchlaesst.

// --------------------------------------------------------
// GET /api/v1/reminders/all?entity_type=event&entity_id=5
// Gibt ALLE nicht-verworfenen Erinnerungen einer Entität zurück (#436).
// Kalender-Termine unterstützen mehrere Erinnerungen; Tasks/Subscriptions
// nutzen weiterhin den Single-Endpoint (GET /).
// Response: { data: Reminder[] }
// --------------------------------------------------------
router.get('/all', validateRequest(), (req, res) => {
  const userId     = req.authUserId || req.session.userId;
  const entityType = req.query.entity_type;
  const entityId   = parseInt(req.query.entity_id, 10);

  if (!VALID_ENTITY_TYPES.includes(entityType) || !entityId) {
    return res.status(400).json({ error: 'entity_type and entity_id are required.', code: 400 });
  }
  if (!mayTouchOrigin(req, entityType)) {
    return res.status(403).json({ error: 'You do not have access to this module.', code: 403, reason: 'module_access_denied' });
  }

  syncTaskDefaultReminders(db.get(), new Date(), userId);
  const rows = db.get().prepare(`
    SELECT r.* FROM reminders r
    WHERE r.entity_type = ? AND r.entity_id = ? AND r.created_by = ? AND r.dismissed = 0
      AND ${visibleWhere('reminders', 'r', 'r.created_by', { database: db.get() })}
    ORDER BY r.remind_at ASC
  `).all(entityType, entityId, userId);

  res.json({ data: rows });
});

// --------------------------------------------------------
// GET /api/v1/reminders?entity_type=task&entity_id=5
// Gibt die Erinnerung für eine spezifische Entität zurück (oder null).
// Response: { data: Reminder | null }
// --------------------------------------------------------
router.get('/', validateRequest(), (req, res) => {
  const userId      = req.authUserId || req.session.userId;
  const entityType  = req.query.entity_type;
  const entityId    = parseInt(req.query.entity_id, 10);

  if (!VALID_ENTITY_TYPES.includes(entityType) || !entityId) {
    return res.status(400).json({ error: 'entity_type and entity_id are required.', code: 400 });
  }
  if (!mayTouchOrigin(req, entityType)) {
    return res.status(403).json({ error: 'You do not have access to this module.', code: 403, reason: 'module_access_denied' });
  }

  syncTaskDefaultReminders(db.get(), new Date(), userId);
  const row = db.get().prepare(`
    SELECT r.* FROM reminders r
    WHERE r.entity_type = ? AND r.entity_id = ? AND r.created_by = ? AND r.dismissed = 0
      AND ${visibleWhere('reminders', 'r', 'r.created_by', { database: db.get() })}
    ORDER BY r.created_at DESC LIMIT 1
  `).get(entityType, entityId, userId);

  res.json({ data: row || null });
});

// --------------------------------------------------------
// POST /api/v1/reminders
// Erstellt oder ersetzt die Erinnerung für eine Entität.
// Body: { entity_type, entity_id, remind_at }
// Response: { data: Reminder }
// --------------------------------------------------------
router.post('/', validateRequest(), (req, res) => {
  const userId = req.authUserId || req.session.userId;
  const { entity_type, entity_id, remind_at, note } = req.body;
  // `remind_at` ist naiv-UTC. Ein `Z` oder Offset wird dorthin umgerechnet
  // und der GEPRUEFTE Wert gespeichert (#1364): roh gespeichert verglich der
  // Scheduler `18:00:00+02:00` als Text gegen die UTC-Zeit und meldete sich
  // zwei Stunden zu spaet.
  const vRemindAt = v.datetime(remind_at, 'remind_at', true, { to: 'utc' });
  const vNote     = v.str(note, 'note', { max: v.MAX_TITLE, required: false });

  const errors = v.collectErrors([
    v.id(entity_id,          'entity_id'),
    vRemindAt,
    vNote,
  ]);

  // `entity_type` ist laut Schema Pflicht und einer der Typen aus
  // VALID_ENTITY_TYPES; ein anderer Wert kommt hier nicht an (#2810). Die
  // abgeleiteten Herkuenfte bleiben die Absage dieses Handlers, mit ihrem
  // eigenen Satz.
  if (DERIVED_ENTITY_TYPES.includes(entity_type)) {
    errors.push(derivedTypeError(entity_type));
  }

  if (errors.length) {
    return res.status(400).json({ error: errors.join(' '), code: 400 });
  }
  if (!mayTouchOrigin(req, entity_type, 'write')) {
    return res.status(403).json({ error: 'You do not have access to this module.', code: 403, reason: 'module_access_denied' });
  }

  const entityId = parseInt(entity_id, 10);
  if (!reminderTargetVisible(db.get(), entity_type, entityId, userId)) {
    return res.status(404).json(TARGET_NOT_FOUND);
  }

  // Bestehende nicht-verworfene Erinnerungen für diese Entität löschen
  db.get().prepare(`
    DELETE FROM reminders
    WHERE entity_type = ? AND entity_id = ? AND created_by = ?
  `).run(entity_type, entityId, userId);

  const result = db.get().prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, note)
    VALUES (?, ?, ?, ?, ?)
  `).run(entity_type, entityId, vRemindAt.value, userId, entity_type === 'meal' ? vNote.value : null);

  syncEventFanout(entity_type, entityId, userId);

  const row = db.get().prepare('SELECT * FROM reminders WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ data: row });
});

// --------------------------------------------------------
// PUT /api/v1/reminders?entity_type=event&entity_id=5
// Ersetzt die komplette Erinnerungs-Menge einer Entität (#436).
// Body: { remind_ats: string[], already_sent?: string[] } (dedupliziert, max.
// MAX_REMINDERS_PER_ENTITY). `already_sent` nennt Zeitpunkte aus `remind_ats`,
// die schon gemeldet waren: die NEU geschriebene Zeile bekommt dafuer
// `pushed_at` und meldet sich nicht noch einmal (#2705, „Rueckgaengig").
// Response: { data: Reminder[] }
// --------------------------------------------------------
router.put('/', validateRequest(), (req, res) => {
  const userId     = req.authUserId || req.session.userId;
  const entityType = req.query.entity_type;
  const entityId   = parseInt(req.query.entity_id, 10);
  // Eine Liste von Texten, laut Schema Pflicht (#2810).
  const remindAts  = req.body.remind_ats;

  if (!VALID_ENTITY_TYPES.includes(entityType) || !entityId) {
    return res.status(400).json({ error: 'entity_type and entity_id are required.', code: 400 });
  }
  // DERSELBE RIEGEL WIE IN POST. Er fehlte hier zunächst, und das war der
  // teurere Weg: PUT ersetzt die ganze Menge und darf bis zu fünf Termine
  // schreiben. Für eine abgeleitete Herkunft zieht der Modul-Sync sie
  // anschliessend alle auf denselben Zeitpunkt - fünf identische Meldungen
  // für einen Artikel, statt einer.
  if (DERIVED_ENTITY_TYPES.includes(entityType)) {
    return res.status(400).json({ error: derivedTypeError(entityType), code: 400 });
  }
  if (!mayTouchOrigin(req, entityType, 'write')) {
    return res.status(403).json({ error: 'You do not have access to this module.', code: 403, reason: 'module_access_denied' });
  }
  if (!reminderTargetVisible(db.get(), entityType, entityId, userId)) {
    return res.status(404).json(TARGET_NOT_FOUND);
  }

  // Jeden Eintrag validieren und nach naiv-UTC bringen (#1364), DANACH
  // Duplikate entfernen und den Cap anwenden: `16:00:00` und
  // `18:00:00+02:00` sind derselbe Zeitpunkt und damit eine Erinnerung.
  const checked = [...new Set(remindAts)]
    .map((value, i) => v.datetime(value, `remind_ats[${i}]`, true, { to: 'utc' }));
  const errors = v.collectErrors(checked);
  if (errors.length) {
    return res.status(400).json({ error: errors.join(' '), code: 400 });
  }
  const unique = [...new Set(checked.map((result) => result.value))];
  if (unique.length > MAX_REMINDERS_PER_ENTITY) {
    return res.status(400).json({ error: `At most ${MAX_REMINDERS_PER_ENTITY} reminders per entity.`, code: 400 });
  }

  // NEU GESCHRIEBEN HEISST NICHT NEU GEMELDET (#2705). Wer eine Erinnerung
  // zurueckholt, die schon gegangen war (die Loeschung durch den Trigger beim
  // Entfernen der Faelligkeit nimmt sie samt `pushed_at` mit), sagt es hier;
  // sonst meldete der naechste Lauf eine vergangene Zeit ein zweites Mal. Es
  // wirkt nur auf die eigenen Zeilen dieser Menge und nur in Richtung Ruhe.
  // Eine Liste von Zeitpunkten, laut Schema optional.
  const sentChecked = (req.body.already_sent ?? [])
    .map((/** @type {unknown} */ value, /** @type {number} */ i) => v.datetime(value, `already_sent[${i}]`, true, { to: 'utc' }));
  const sentErrors = v.collectErrors(sentChecked);
  if (sentErrors.length) {
    return res.status(400).json({ error: sentErrors.join(' '), code: 400 });
  }
  const sentSet = new Set(sentChecked.map((/** @type {{value?: unknown}} */ result) => result.value));

  // Ersetzen heisst nicht Neuanlegen: eine eigene Zeile, deren Zeitpunkt in
  // der neuen Menge wieder vorkommt, bleibt samt ID, `dismissed` und
  // `pushed_at` stehen. Vorher wurde alles geloescht und neu geschrieben,
  // und eine gelesene, vergangene Erinnerung meldete sich nach jedem
  // Speichern derselben Menge erneut. Geerbte Zeilen (`assigned_from`)
  // weichen wie bisher der eigenen Menge.
  const replace = (values) => withTx(db.get(), () => {
    const existing = db.get().prepare(`
      SELECT id, remind_at, assigned_from FROM reminders
      WHERE entity_type = ? AND entity_id = ? AND created_by = ?
    `).all(entityType, entityId, userId);

    const kept = new Set();
    const drop = db.get().prepare('DELETE FROM reminders WHERE id = ?');
    const own = db.get().prepare('UPDATE reminders SET from_default = 0 WHERE id = ?');
    if (!values.length && existing.length && entityType === 'task') optOutOfDefaultReminder(db.get(), entityId, userId);
    for (const row of existing) {
      if (row.assigned_from === null && values.includes(row.remind_at) && !kept.has(row.remind_at)) {
        kept.add(row.remind_at);
        own.run(row.id);
      } else {
        drop.run(row.id);
      }
    }

    const insert = db.get().prepare(`
      INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, pushed_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const sentAt = new Date().toISOString();
    for (const remindAt of values) {
      if (!kept.has(remindAt)) {
        insert.run(entityType, entityId, remindAt, userId, sentSet.has(remindAt) ? sentAt : null);
      }
    }
  });
  replace(unique);
  syncEventFanout(entityType, entityId, userId);

  const rows = db.get().prepare(`
    SELECT * FROM reminders
    WHERE entity_type = ? AND entity_id = ? AND created_by = ? AND dismissed = 0
    ORDER BY remind_at ASC
  `).all(entityType, entityId, userId);

  res.json({ data: rows });
});

// --------------------------------------------------------
// PATCH /api/v1/reminders/:id/dismiss
// Markiert eine Erinnerung als verworfen.
// Response: { data: { id } }
// --------------------------------------------------------
router.patch('/:id/dismiss', validateRequest(), (req, res) => {
  const userId     = req.authUserId || req.session.userId;
  const reminderId = parseInt(req.params.id, 10);

  // Das Schema laesst `0` als ganze Zahl durch.
  if (!reminderId) {
    return res.status(400).json({ error: 'Invalid reminder ID.', code: 400 });
  }

  const reminder = db.get().prepare(
    'SELECT * FROM reminders WHERE id = ? AND created_by = ?'
  ).get(reminderId, userId);

  if (!reminder) {
    return res.status(404).json({ error: 'Reminder not found.', code: 404 });
  }
  // Verwerfen ist ein Schreibvorgang am fremden Modul: ein Token mit
  // `calendar:write` durfte hier bis zur Review von #811 eine Vorrats- oder
  // Abo-Meldung wegwischen, ohne den Scope dieses Moduls zu besitzen.
  if (!mayTouchOrigin(req, reminder.entity_type, 'write')) {
    return res.status(403).json({ error: 'You do not have access to this module.', code: 403, reason: 'module_access_denied' });
  }

  db.get().prepare('UPDATE reminders SET dismissed = 1 WHERE id = ?').run(reminderId);
  res.json({ data: { id: reminderId } });
});

// --------------------------------------------------------
// DELETE /api/v1/reminders/:id
// Löscht eine Erinnerung dauerhaft.
// Response: 204 No Content
// --------------------------------------------------------
router.delete('/:id', validateRequest(), (req, res) => {
  const userId     = req.authUserId || req.session.userId;
  const reminderId = parseInt(req.params.id, 10);

  // Das Schema laesst `0` als ganze Zahl durch.
  if (!reminderId) {
    return res.status(400).json({ error: 'Invalid reminder ID.', code: 400 });
  }

  const reminder = db.get().prepare(
    'SELECT id, entity_type, entity_id FROM reminders WHERE id = ? AND created_by = ?'
  ).get(reminderId, userId);

  if (!reminder) {
    return res.status(404).json({ error: 'Reminder not found.', code: 404 });
  }
  if (!mayTouchOrigin(req, reminder.entity_type, 'write')) {
    return res.status(403).json({ error: 'You do not have access to this module.', code: 403, reason: 'module_access_denied' });
  }
  // Dieselbe Sperre wie beim Filter-Weg daneben: ohne sie bliebe eine
  // Hintertuer mit exakt derselben folgenlosen Wirkung.
  if (DERIVED_ENTITY_TYPES.includes(reminder.entity_type)) {
    return res.status(400).json({ error: derivedTypeError(reminder.entity_type), code: 400 });
  }

  db.get().prepare('DELETE FROM reminders WHERE id = ?').run(reminderId);
  if (reminder.entity_type === 'task') optOutOfDefaultReminder(db.get(), reminder.entity_id, userId);
  syncEventFanout(reminder.entity_type, reminder.entity_id, userId);
  res.status(204).end();
});

// --------------------------------------------------------
// DELETE /api/v1/reminders?entity_type=task&entity_id=5
// Löscht alle Erinnerungen für eine Entität (z.B. bei Task-Löschung).
// Response: 204 No Content
// --------------------------------------------------------
router.delete('/', validateRequest(), (req, res) => {
  const userId     = req.authUserId || req.session.userId;
  const entityType = req.query.entity_type;
  const entityId   = parseInt(req.query.entity_id, 10);

  if (!VALID_ENTITY_TYPES.includes(entityType) || !entityId) {
    return res.status(400).json({ error: 'entity_type and entity_id are required.', code: 400 });
  }
  if (!mayTouchOrigin(req, entityType, 'write')) {
    return res.status(403).json({ error: 'You do not have access to this module.', code: 403, reason: 'module_access_denied' });
  }
  // AUCH HIER, aus demselben Grund wie bei POST und PUT - und mit derselben
  // Wirkungslosigkeit: die geloeschte Zeile legt der naechste Modul-Sync
  // wieder an, beim Vorrat binnen einer Minute und mit zurueckgesetztem
  // `pushed_at`, also als frische Meldung. Wer eine abgeleitete Erinnerung
  // loswerden will, verwirft sie (PATCH /:id/dismiss): das haelt, weil die
  // Zeile bestehen bleibt.
  if (DERIVED_ENTITY_TYPES.includes(entityType)) {
    return res.status(400).json({ error: derivedTypeError(entityType), code: 400 });
  }

  const { changes } = db.get().prepare(`
    DELETE FROM reminders
    WHERE entity_type = ? AND entity_id = ? AND created_by = ?
  `).run(entityType, entityId, userId);
  // Only a removal counts: a client that deletes where nothing is says nothing.
  if (changes && entityType === 'task') optOutOfDefaultReminder(db.get(), entityId, userId);
  syncEventFanout(entityType, entityId, userId);

  res.status(204).end();
});

export default router;
