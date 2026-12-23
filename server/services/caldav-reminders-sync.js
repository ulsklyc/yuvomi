/**
 * Modul: CalDAV Reminders Sync (Apple Reminders / VTODO)
 * Zweck: Multi-Account-CalDAV-VTODO-Synchronisation in die Module Tasks & Shopping.
 *        Reuses the existing caldav_accounts; Apple Reminders lists are CalDAV collections
 *        whose supported components include VTODO.
 *        Die Rückrichtung (lokale Änderung/Löschung → Server, #617) liegt in
 *        caldav-todo-outbound.js und läuft am Ende jedes Account-Durchlaufs mit.
 * Abhängigkeiten: tsdav, server/db.js, server/services/ics-parser.js
 */

import { createLogger } from '../logger.js';
const log = createLogger('CalDAV-Reminders');

/** Dieselbe Deckelung wie beim Termin-Sync (server/services/caldav-sync/run.js). */
const MAX_SYNC_ERROR_LENGTH = 500;

/**
 * Haelt fest, wie der letzte Reminders-Lauf fuer dieses Konto ausging - wie
 * beim Termin-Sync (#3530), in derselben Spalte: `last_sync` wird unten
 * (runSync) schon von beiden Richtungen geteilt, ihr Fehler ist damit dieselbe
 * Aussage ueber dasselbe Konto, nicht zwei getrennte.
 * @param {Connection} conn
 * @param {number} accountId
 * @param {Error|string|null} error
 */
function recordAccountOutcome(conn, accountId, error) {
  try {
    const message = error
      ? String(error instanceof Error ? error.message : error).slice(0, MAX_SYNC_ERROR_LENGTH)
      : null;
    conn.prepare('UPDATE caldav_accounts SET last_error = ?, last_error_at = ? WHERE id = ?')
      .run(message, message ? new Date().toISOString() : null, accountId);
  } catch (err) {
    log.error(`Failed to record sync outcome for account ${accountId}:`, /** @type {any} */ (err)?.message);
  }
}

import { withTx } from '../db/tx.ts';
import { parseVTODO } from './ics-parser.js';
import { createCalDAVClient, supportsComponent, writableColumn, writableFromColumn, collectionUrlOf, sameDavPath } from '../utils/caldav-client.js';
import { createdHere } from './calendar-prune.js';
import { householdTimeZone, utcToWall } from '../utils/timezone.js';
import { setItemTags, setTags } from '../utils/task-tags.js';
import { syncTaskCompletion, recordCompletion, revokeCompletion } from './task-completions.js';
import * as todoOutbound from './caldav-todo-outbound.js';
import { isOwnUidOfRow } from '../utils/own-uid.js';
import { createRefusalStop } from './calendar-outbound/policy.js';
import { runSerializedDb } from '../utils/sync-lock.js';
import { calendarDisplayName } from '../utils/calendar-meta.js';
import { readAllDefaultAssignees, readDefaultAssignees, writeDefaultAssignees } from './default-assignees.js';
import { REMINDER_LIST_TARGETS } from './calendar-fields.js';
import { HttpError } from '../utils/http-error.js';
import { accountGoneError, sameConnection } from '../utils/caldav-account-check.js';

/** @typedef {ReturnType<typeof import('../db.js').get>} Connection */

/** Standard-Personen fuer eine Liste, die nicht auf Aufgaben zeigt (#1221): die Route antwortet 400. */
export class ReminderListAssigneeError extends Error {}

// --------------------------------------------------------
// Pure Mapping Helpers
// --------------------------------------------------------

/**
 * Map an RFC-5545 VTODO PRIORITY (1–9, 0/undefined) to an Yuvomi task priority.
 * 1–4 → high, 5 → medium, 6–9 → low, else none.
 *
 * `current` ist die lokale Priorität, falls es die Aufgabe schon gibt. Yuvomi
 * kennt vier Stufen, RFC 5545 drei Bänder - `urgent` und `high` teilen sich das
 * obere. Meldet der Server dasselbe Band, in dem die Aufgabe lokal schon liegt,
 * bleibt die feinere lokale Angabe stehen; sonst käme jede hochgeschobene
 * dringende Aufgabe beim nächsten Lauf als „hoch" zurück (#617).
 */
function mapVtodoPriority(p, current = null) {
  const band = p == null ? 'none'
    : p >= 1 && p <= 4 ? 'high'
    : p === 5          ? 'medium'
    : p >= 6 && p <= 9 ? 'low'
    : 'none';

  if (band === 'high' && current === 'urgent') return 'urgent';
  return band;
}

// Lokale Zustände, die VTODO nicht ausdrückt und die ein „nicht erledigt" vom
// Server deshalb nicht zurücksetzen darf: `in_progress` schreibt kaum ein Client
// als IN-PROCESS heraus.
// Die Ablage steht seit #688 nicht mehr im Statusfeld, sondern in archived_at -
// der Sync fasst sie gar nicht mehr an und kann sie also auch nicht überschreiben.
const LOCAL_OPEN_STATES = new Set(['in_progress']);

/**
 * VTODO-Status → Yuvomi-Aufgabenstatus, unter Rücksicht auf den lokalen Stand:
 * ohne ihn käme eine begonnene oder abgelegte Aufgabe bei jedem Lauf als
 * „offen" zurück (#617).
 */
function mapVtodoStatus(todo, current = null) {
  if (todo.completed) return 'done';
  if (todo.status === 'in-process') return 'in_progress';
  return LOCAL_OPEN_STATES.has(current) ? current : 'open';
}

/**
 * Split a formatted DUE value (date or datetime) into { date, time }.
 * Date-only → time is null; datetime → HH:MM.
 *
 * Der Parser liefert eine Fälligkeit mit Uhrzeit als UTC-Instant: `DUE:…Z` bleibt
 * UTC, `DUE;TZID=…` wird dorthin umgerechnet. `due_date`/`due_time` einer Aufgabe
 * sind dagegen reine Wanduhr-Werte, die die Oberfläche unverändert anzeigt - der
 * Instant muss deshalb erst in die Zone des Haushalts (#617). Ohne diesen Schritt
 * stand eine um 14:30 fällige Aufgabe in Yuvomi um 12:30, verschoben um genau den
 * Zonenoffset. Eine Fälligkeit ohne Zonenangabe (floating) ist bereits Wanduhr
 * und bleibt unangetastet.
 */
function splitDue(due, tz = householdTimeZone(null)) {
  if (!due) return { date: null, time: null };
  if (due.length === 10) return { date: due, time: null };

  if (due.endsWith('Z')) {
    const wall = utcToWall(due, tz);
    if (wall) return { date: wall.date, time: wall.time.slice(0, 5) };
  }
  return { date: due.slice(0, 10), time: due.slice(11, 16) || null };
}

// --------------------------------------------------------
// Account Helpers (shared caldav_accounts)
// --------------------------------------------------------

/** @param {Connection} conn */
function getAccountById(conn, accountId) {
  return conn.prepare('SELECT * FROM caldav_accounts WHERE id = ?').get(accountId);
}

/** @param {Connection} conn */
function getAllAccounts(conn) {
  return conn.prepare('SELECT * FROM caldav_accounts').all();
}

function isReminderCollection(cal) {
  return supportsComponent(cal, 'VTODO');
}

/**
 * Ohne eigene Angabe filtert `fetchCalendarObjects` auf VEVENT (tsdav-Default).
 * Auf eine Aufgabenliste angewandt fragt der REPORT damit nach Terminen, die es
 * dort nicht gibt - ein regelkonformer Server (Nextcloud/SabreDAV, Radicale)
 * antwortet mit einer leeren Sammlung, der Inbound spiegelt nichts und das Modul
 * bleibt leer, obwohl die Liste in den Einstellungen auftaucht (#586). Der Abruf
 * muss also ausdrücklich nach VTODO fragen.
 */
const VTODO_FILTERS = [{
  'comp-filter': {
    _attributes: { name: 'VCALENDAR' },
    'comp-filter': { _attributes: { name: 'VTODO' } },
  },
}];

const createClient = createCalDAVClient;

// --------------------------------------------------------
// Reminder-List Discovery & Selection
// --------------------------------------------------------

/**
 * @param {Connection} conn
 * @param {number} accountId
 * @param {{ refresh?: boolean, createClient?: any, assertStillAllowed?: () => void }} [options]
 *   `assertStillAllowed` (#2947): the route's gates, asked in the write after the query.
 */
async function getReminderLists(conn, accountId, { refresh = false, createClient: makeClient, assertStillAllowed = () => {} } = {}) {
  const account = getAccountById(conn, accountId);
  if (!account) {
    throw new HttpError(404, 'CalDAV account not found.', { reason: 'caldav_account_not_found' });
  }

  // Ohne gelaufene Suche entdeckt ein frisch angelegtes Konto nur Kalender: die
  // Seite zeigte einen leeren Zustand, bis jemand "Aktualisieren" drückte, und wer
  // den Knopf nicht fand, hielt den Aufgaben-Abgleich für kaputt (#617). Deshalb
  // sucht der erste Aufruf selbst. Der Zeitstempel (v125) merkt sich, dass die
  // Suche lief, auch wenn sie nichts fand - sonst befragte ein Server ohne
  // VTODO-Sammlungen bei jedem Seitenaufruf erneut das Netz.
  if (!refresh && account.reminders_discovered_at) return storedReminderLists(conn, accountId);

  // Refresh from server, preserving existing enabled/target_module settings
  const client    = await (makeClient || createClient)(account);
  const calendars = await client.fetchCalendars();
  const lists     = calendars.filter(isReminderCollection);

  // NACH DEM AWAIT NOCH EINMAL (#2947): waehrend der Abfrage kann das Konto
  // geloescht oder auf einen anderen Server umgestellt worden sein. Geloescht:
  // dieselbe 404 wie vor der Abfrage. Umgestellt: die Listen stammen vom alten
  // Server und werden nicht gespeichert; es bleibt, was gespeichert ist.
  const result = withTx(conn, () => {
    // Die Gates der Route (Admin, Modul) gelten am Schreiben (#2947).
    assertStillAllowed();
    const current = getAccountById(conn, accountId);
    if (!current) throw accountGoneError(accountId);
    if (!sameConnection(current, account)) {
      log.info(`Account ${accountId} changed during discovery - the reminder lists of the old server are not stored.`);
      return null;
    }
    const stored = [];
    for (const cal of lists) {
      const name     = calendarDisplayName(cal.displayName, 'Reminders');
      const existing = conn.prepare(
        'SELECT id, target_module, enabled FROM caldav_reminder_selection WHERE account_id = ? AND list_url = ?'
      ).get(accountId, cal.url);

      const targetModule = existing ? existing.target_module : 'tasks';
      const enabled      = existing ? existing.enabled : 0;

      conn.prepare(`
        INSERT INTO caldav_reminder_selection (account_id, list_url, list_name, target_module, enabled, writable)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id, list_url) DO UPDATE SET list_name = excluded.list_name,
                                                       writable  = excluded.writable
      `).run(accountId, cal.url, name, targetModule, enabled, writableColumn(cal));

      stored.push({
        listUrl: cal.url, listName: name, targetModule, enabled: enabled === 1,
        defaultAssigneeUserIds: existing ? readDefaultAssignees(conn, 'reminderList', existing.id) : [],
        writable: writableFromColumn(writableColumn(cal)),
      });
    }

    conn.prepare(`
      UPDATE caldav_accounts
         SET reminders_discovered_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
       WHERE id = ?
    `).run(accountId);
    return stored;
  });
  if (!result) return storedReminderLists(conn, accountId);

  log.info(`Discovered ${result.length} reminder list(s) for account ${accountId}.`);
  return result;
}

/**
 * Die gespeicherten Listen eines Kontos, ohne den Server zu fragen.
 * @param {Connection} conn
 * @param {number} accountId
 */
function storedReminderLists(conn, accountId) {
  const rows = conn.prepare(`
    SELECT id, list_url, list_name, target_module, enabled, writable
    FROM caldav_reminder_selection
    WHERE account_id = ?
    ORDER BY list_name
  `).all(accountId);
  const sets = readAllDefaultAssignees(conn, 'reminderList');

  return rows.map(r => ({
    listUrl:      r.list_url,
    listName:     r.list_name,
    targetModule: r.target_module,
    enabled:      r.enabled === 1,
    // Standard-Personen neuer Aufgaben aus dieser Liste (#1221).
    defaultAssigneeUserIds: sets.get(Number(r.id)) ?? [],
    // Nimmt die Liste neue Einträge an (#1840)? null: der Server sagt es
    // nicht. Dazu, was auf den Upload hierher wartet.
    writable:       writableFromColumn(r.writable),
    waitingUploads: todoOutbound.countWaitingTodoUploads(conn, accountId, r.list_url),
  }));
}

/**
 * Die Schreibrechte aus einer Auflistung in die Auswahl übernehmen (#1840),
 * wie `rememberCalendarWritability` bei den Terminen. Eine Liste, die die
 * Auflistung nicht nennt, bleibt, wie sie war.
 * @param {Connection} conn
 */
function rememberListWritability(conn, accountId, serverCals) {
  const update = conn.prepare(`
    UPDATE caldav_reminder_selection SET writable = ?
    WHERE account_id = ? AND list_url = ?
  `);
  for (const cal of serverCals || []) {
    if (!cal?.url) continue;
    update.run(writableColumn(cal), accountId, cal.url);
  }
}

/** @param {Connection} conn */
function ensureShoppingList(conn, sel) {
  if (sel.target_list_id) {
    const existing = conn.prepare('SELECT id FROM shopping_lists WHERE id = ?').get(sel.target_list_id);
    if (existing) return sel.target_list_id;
  }
  const owner     = conn.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get();
  const createdBy = owner ? owner.id : 1;
  const row       = conn.prepare('INSERT INTO shopping_lists (name, created_by) VALUES (?, ?)').run(sel.list_name, createdBy);
  const id        = row.lastInsertRowid;
  conn.prepare('UPDATE caldav_reminder_selection SET target_list_id = ? WHERE id = ?').run(id, sel.id);
  sel.target_list_id = id;
  return id;
}

/**
 * @param {Connection} conn
 * @param {number} accountId
 * @param {string} listUrl
 * @param {{ enabled?: boolean, targetModule?: string, defaultAssigneeUserIds?: number[] }} [changes]
 *   `defaultAssigneeUserIds` (#1221): von der Route geprueft; nur fuer eine
 *   Liste, die auf Aufgaben zeigt - fuer eine Einkaufsliste wirft der Aufruf.
 */
function updateReminderSelection(conn, accountId, listUrl, { enabled, targetModule, defaultAssigneeUserIds } = {}) {
  const account = getAccountById(conn, accountId);
  if (!account) {
    throw new HttpError(404, 'CalDAV account not found.', { reason: 'caldav_account_not_found' });
  }

  const sel = conn.prepare(
    'SELECT * FROM caldav_reminder_selection WHERE account_id = ? AND list_url = ?'
  ).get(accountId, listUrl);
  if (!sel) {
    throw new HttpError(404, 'Reminder list not found for this account.', { reason: 'caldav_reminder_list_not_found' });
  }

  const newModule = targetModule || sel.target_module;
  if (!REMINDER_LIST_TARGETS.includes(newModule)) {
    throw new HttpError(400, 'Invalid target module (expected "tasks" or "shopping").');
  }
  const newEnabled = enabled === undefined ? sel.enabled : (enabled ? 1 : 0);
  // Ein Einkaufseintrag hat keine Person (#1221).
  if (defaultAssigneeUserIds !== undefined && defaultAssigneeUserIds.length && newModule !== 'tasks') {
    throw new ReminderListAssigneeError('Default assignees can only be set for a list mapped to Tasks.');
  }

  let targetListId = sel.target_list_id;
  if (newModule === 'shopping' && newEnabled === 1) {
    targetListId = ensureShoppingList(conn, sel);
  }

  conn.prepare(`
    UPDATE caldav_reminder_selection
    SET enabled = ?, target_module = ?, target_list_id = ?
    WHERE account_id = ? AND list_url = ?
  `).run(newEnabled, newModule, targetListId, accountId, listUrl);
  if (defaultAssigneeUserIds !== undefined) {
    writeDefaultAssignees(conn, 'reminderList', sel.id, defaultAssigneeUserIds);
  }

  log.info(`Reminder selection updated: account ${accountId}, list ${listUrl}, module=${newModule}, enabled=${newEnabled}`);
  return { success: true };
}

// --------------------------------------------------------
// Upsert Helpers (Inbound: Server → Yuvomi)
// --------------------------------------------------------

/**
 * Standard-Personen einer Erinnerungsliste (#1221) an eine NEU eingelesene
 * Aufgabe - dieselben zwei Stellen wie jede Zuweisung einer Aufgabe
 * (`tasks.assigned_to` fuer die erste, `task_assignments` fuer alle). Nur
 * beim ersten Einlesen: was danach an der Aufgabe zugewiesen oder von Hand
 * entfernt wird, fasst der Sync nicht mehr an, wie bei Kalendern (#459). Ein
 * VTODO traegt keine Person, also geht nichts zurueck zum Server.
 * Verwaiste Personen fallen heraus (readDefaultAssignees liest ueber users).
 */
function assignListDefault(d, taskId, userIds) {
  if (!taskId || !userIds?.length) return;
  d.prepare('UPDATE tasks SET assigned_to = ? WHERE id = ? AND assigned_to IS NULL').run(userIds[0], taskId);
  const ins = d.prepare('INSERT OR IGNORE INTO task_assignments (task_id, user_id) VALUES (?, ?)');
  for (const userId of userIds) ins.run(taskId, userId);
}

/**
 * Die Zeile, die zu dieser UID gehört - über ALLE Konten (#1906, wie
 * `rowForUid` bei Terminen, #1879). Dieselbe UID aus zwei Konten ist EINE
 * Zeile, und das Konto, das sie zuerst geliefert hat, besitzt sie:
 *   - eigene Zeile: wird aktualisiert;
 *   - Zeile eines anderen Kontos: bleibt unberührt, und es entsteht keine
 *     zweite (`{ foreign: true }`);
 *   - Zeile ohne Konto (ihr Konto wurde gelöscht, #1885): wird übernommen.
 * @returns {{row: object|null, foreign: boolean}}
 */
function rowForTodoUid(d, table, columns, uid, accountId) {
  const rows = d.prepare(
    `SELECT id, external_account_id, ${columns} FROM ${table}
      WHERE external_uid = ? AND external_source = 'caldav' ORDER BY id`
  ).all(uid);
  const own = rows.find((r) => r.external_account_id === accountId);
  if (own) return { row: own, foreign: false };
  if (rows.some((r) => r.external_account_id != null)) return { row: null, foreign: true };
  const free = rows[0];
  if (!free) return { row: null, foreign: false };
  d.prepare(`UPDATE ${table} SET external_account_id = ? WHERE id = ? AND external_account_id IS NULL`).run(accountId, free.id);
  return { row: free, foreign: false };
}

/**
 * Die Wiederholung, die eine fremde Regel in der Zeile setzt (#2506, #2515) -
 * oder null, wenn der Abruf sie nicht anfasst.
 *
 * Abbildbar (`mappableForeignRule`), ohne einzeln ausgenommene oder
 * hinzugefuegte Tage und mit passender Faelligkeit (`foreignRuleFitsDue`):
 * eine Serie mit der
 * Regel in Yuvomis Teilmenge, abhakbar wie in der besitzenden App. Sonst KEINE
 * Serie hier: Yuvomi rechnete sie falsch weiter, das Abhaken bleibt dort
 * (`task_foreign_series`) - und eine Regel, die jemand hier gesetzt hatte,
 * gilt nicht mehr, sobald die andere App ihre eigene schreibt. Nimmt die
 * andere App die Wiederholung einer Serie weg, die von ihr kam
 * (`ruleRemoved`), ist es wieder eine einfache Aufgabe.
 *
 * Ohne fremde Regel (keine RRULE, Yuvomis eigene Marke, ein hier angelegtes
 * Objekt) bleibt die Wiederholung, wie Yuvomi sie fuehrt (#2350).
 *
 * @returns {{isRecurring: 0|1, rule: string|null}|null}
 */
function foreignRecurrence(externalRrule, dueDate, dueTime, {
  ruleRemoved = false, exceptions = false, foreignZone = false, startShifted = false,
} = {}) {
  if (!externalRrule) return ruleRemoved ? { isRecurring: 0, rule: null } : null;
  // Mit EXDATE, RDATE oder geaenderten Einzelvorkommen beschreibt die Regel die
  // Serie nicht allein (Review auf #2543): Yuvomi rueckte sonst auf einen Tag,
  // den die andere App ausgenommen hat. Ebenso mit einem DTSTART an einem
  // anderen Tag als DUE (der Rechner kennt nur DUE) und mit einer Uhrzeit in
  // einer anderen Zone als der des Haushalts.
  const unsure = exceptions || foreignZone || startShifted;
  const mapped = unsure ? null : todoOutbound.mappableForeignRule(externalRrule);
  return mapped && todoOutbound.foreignRuleFitsDue(mapped, dueDate, dueTime)
    ? { isRecurring: 1, rule: mapped }
    : { isRecurring: 0, rule: null };
}

// Die Objekt-URL (obj.url des Abrufs) wandert bei jedem Upsert mit: ohne sie ist
// ein gespiegelter Eintrag für spätere Änderungen und Löschungen unerreichbar
// (#617). COALESCE, weil ein Abruf ohne URL den gespeicherten Wert nicht
// entwerten darf.
/** @param {Connection} d */
function upsertTask(d, todo, accountId, createdBy, objectUrl = null, { completions = null, defaultAssignees = [] } = {}) {
  const { date, time } = splitDue(todo.due, householdTimeZone(d));

  // Zeile und Tags in einer Transaktion. Der STATUS einer schon gespiegelten
  // Zeile gehört nicht dazu: er wird zusammen mit seinem Erledigungseintrag in
  // applySyncedCompletions geschrieben (#1836, siehe unten).
  return withTx(d, () => {
    const { row: existing, foreign } = rowForTodoUid(d, 'tasks', 'priority, status, external_rrule', todo.uid, accountId);
    // Ein anderes Konto führt die Aufgabe schon (#1906): nichts anlegen, nichts ändern.
    if (foreign) return null;

    const priority = mapVtodoPriority(todo.priority, existing?.priority);
    const status   = mapVtodoStatus(todo, existing?.status);
    // DIE FREMDE SERIENREGEL (#2506), bei jedem Abruf neu: NULL ohne Regel, bei
    // Yuvomis eigener Marke und an einem Objekt, das Yuvomi selbst angelegt hat
    // (das fuehrt Yuvomi ganz, #2350). Solange sie steht, sperren die Routen das
    // Abhaken - die besitzende App rueckt die Serie weiter, nicht Yuvomi.
    const ownObject = existing && isOwnUidOfRow(todo.uid, 'task', existing.id);
    const externalRrule = ownObject
      ? null
      : todoOutbound.foreignRecurrenceRule(todo.rrule ?? null, todo.yuvomiRrule ?? null);
    const recurrence = foreignRecurrence(externalRrule, date, time, {
      ruleRemoved: !ownObject && !todo.rrule && Boolean(existing?.external_rrule),
      exceptions: Boolean(todo.seriesExceptions),
      // Die Regel rechnet in der Zone ihres Ankers. Mit Uhrzeit liest Yuvomi DUE
      // in die Zone des Haushalts um; weicht die ab, kippt ein BYDAY auf den
      // Nachbartag (Review auf #2543). Nur schwebend oder in derselben Zone.
      foreignZone: Boolean(time && todo.dueZone && todo.dueZone !== householdTimeZone(d)),
      startShifted: Boolean(todo.startShifted),
    });

    let taskId;
    if (existing) {
      d.prepare(`
        UPDATE tasks
        SET title = ?, description = ?, priority = ?, due_date = ?, due_time = ?,
            external_object_url = COALESCE(?, external_object_url), external_rrule = ?,
            is_recurring = COALESCE(?, is_recurring),
            recurrence_rule = CASE WHEN ? IS NULL THEN recurrence_rule ELSE ? END
        WHERE id = ?
      `).run(todo.summary, todo.description, priority, date, time, objectUrl, externalRrule,
        recurrence?.isRecurring ?? null, recurrence ? 1 : null, recurrence?.rule ?? null, existing.id);
      taskId = existing.id;
    } else {
      // category bleibt beim Spalten-Default 'misc' (v114) - VTODO kennt keine
      // Entsprechung, und CATEGORIES ist die Tag-Liste, nicht die Schublade.
      const row = d.prepare(`
        INSERT INTO tasks
          (title, description, priority, status, due_date, due_time, created_by, external_uid, external_source, external_account_id, external_object_url, external_rrule,
           is_recurring, recurrence_rule)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'caldav', ?, ?, ?, ?, ?)
      `).run(todo.summary, todo.description, priority, status, date, time, createdBy, todo.uid, accountId, objectUrl, externalRrule,
        recurrence?.isRecurring ?? 0, recurrence?.rule ?? null);
      taskId = row.lastInsertRowid;
      assignListDefault(d, Number(taskId), defaultAssignees);
    }

    // Derselbe Erledigungseintrag wie beim Abhaken in Yuvomi (#1836): ohne ihn
    // fehlte eine auf dem Telefon abgehakte Aufgabe im Verlauf und an der Wand
    // ("heute erledigt"), und eine dort wieder geöffnete behielte ihren Eintrag.
    // Keine Person - der Sync weiss nicht, wer abgehakt hat (Begründung an
    // syncTaskCompletion).
    //
    // NUR FÜR EINE SCHON GESPIEGELTE ZEILE. Eine neu eingelesene, bereits
    // erledigte Aufgabe ist kein Übergang, den hier jemand erlebt hat: der erste
    // Abruf einer Liste brächte sonst jede je abgehakte Erinnerung auf einmal in
    // den Verlauf - genau der Nachtrag, den #1836 ausschliesst.
    //
    // IM LAUF ERST NACH DER HIERARCHIE, UND MIT IHM DER STATUS (Review zu
    // #1836). Ob die Zeile eine Teilaufgabe ist - und damit keinen Eintrag
    // bekommt -, entscheidet erst applyTaskRelations nach allen Listen. Wer
    // `completions` mitgibt (sync()), bekommt den Übergang dort hinein und
    // spielt ihn mit applySyncedCompletions nach; ohne gilt er sofort. Der
    // Status wartet mit, damit Status und Eintrag nur gemeinsam entstehen:
    // stürbe der Lauf zwischen beiden, sähe der nächste "unverändert", und der
    // Eintrag fehlte für immer. Bis zum Abschluss liest im Lauf nichts den
    // neuen Status (Hierarchie, dann Übergänge, erst danach Prune und Push).
    //
    // JE AUFGABE EIN ÜBERGANG, DER LETZTE GEWINNT. Dieselbe UID darf in
    // mehreren Listen stehen, und wie Titel und Tags bestimmt das zuletzt
    // gelesene Objekt auch den Status. Jeder Upsert liest dabei den noch
    // ungeschriebenen Status aus der Zeile: ein späteres Objekt, das ihn
    // bestätigt, nimmt einen früher vorgemerkten Wechsel deshalb zurück.
    //
    // AUCH OHNE WECHSEL STEHT DIE ZEILE IN DER WARTESCHLANGE (#2078). Ändert
    // der Lauf nur RELATED-TO, entscheidet die Hierarchie trotzdem über den
    // Eintrag, und eine herausgelöste erledigte Aufgabe braucht dafür das
    // COMPLETED genau dieses Objekts. Ein Eintrag mit gleichem alten und neuen
    // Status ist kein Übergang; applySyncedCompletions gleicht ihn nur ab,
    // wenn sich der Elternteil geändert hat.
    if (existing) {
      const id = Number(taskId);
      const seen = { taskId: id, oldStatus: existing.status, newStatus: status, completedAt: pastOrNull(todo.completedAt) };
      if (completions) completions.set(id, seen);
      else if (existing.status !== status) applySyncedCompletions(d, [seen]);
    }

    // CATEGORIES → Tags (#586). Der Server führt sie, also gewinnt er auch: eine
    // lokale Bearbeitung, die noch aussteht, kommt hier gar nicht an - der
    // Aufrufer überspringt dirty markierte Einträge (#617).
    setTags(d, taskId, todo.tags);
    return taskId;
  });
}

/**
 * Die Statuswechsel eines Laufs schreiben: Status UND Erledigungseintrag in
 * einer Transaktion (#1836), nachdem die Hierarchie steht - recordCompletion
 * fragt `parent_task_id`.
 *
 * Nur, wo die Zeile noch auf dem Status steht, den der Upsert gesehen hat, und
 * keine lokale Bearbeitung auf ihren Push wartet: zwischen Upsert und hier
 * liegen die Abrufe der übrigen Listen. Wer die Aufgabe in der Zeit in Yuvomi
 * umgeschaltet oder bearbeitet hat, gewinnt wie sonst im Inbound (#617), und
 * ihren Eintrag hat die Route schon richtig gestellt.
 *
 * NUR DIE HIERARCHIE GEÄNDERT (#2078). Für die Aufgaben in `reparented`
 * (applyTaskRelations), deren Status der Lauf NICHT ändert, gilt dieselbe
 * Regel wie beim Abhaken: Teilaufgaben stehen nie im Verlauf, also verliert
 * eine untergeordnete ihren Eintrag. Eine herausgelöste erledigte Aufgabe
 * bekommt ihn mit dem COMPLETED der Erinnerung; fehlt es oder ist es
 * unbrauchbar, bleibt sie ohne - ein Eintrag mit der Laufzeit wäre ein
 * Nachtrag, den #1836 schon beim ersten Abruf ausschliesst. Dieselben
 * Schutzregeln wie für den Status: nur auf dem gesehenen Status, ohne
 * wartenden Push.
 *
 * @param {Map|Array} pending       je Aufgabe der gesehene Stand aus upsertTask
 * @param {Set<number>} [reparented] Aufgaben, deren parent_task_id der Lauf geändert hat
 */
function applySyncedCompletions(d, pending, reparented = null) {
  // Der Lauf führt eine Map je Aufgabe, der Einzelaufruf eine Liste.
  const entries = pending instanceof Map ? [...pending.values()] : pending;
  if (!entries.length) return;
  const write = d.prepare(`
    UPDATE tasks SET status = ?
     WHERE id = ? AND status = ? AND COALESCE(outbound_dirty, 0) = 0
  `);
  const untouched = d.prepare(`
    SELECT parent_task_id FROM tasks
     WHERE id = ? AND status = ? AND COALESCE(outbound_dirty, 0) = 0
  `);
  withTx(d, () => {
    for (const { taskId, oldStatus, newStatus, completedAt } of entries) {
      if (oldStatus === newStatus) {
        if (!reparented?.has(taskId)) continue;
        const row = untouched.get(taskId, oldStatus);
        if (!row) continue;
        if (row.parent_task_id != null) revokeCompletion(d, taskId);
        else if (newStatus === 'done' && completedAt) {
          recordCompletion(d, taskId, null, null, { source: 'caldav', completedAt });
        }
        continue;
      }
      if (write.run(newStatus, taskId, oldStatus).changes === 0) continue;
      syncTaskCompletion(d, taskId, oldStatus, newStatus, null, null, { source: 'caldav', completedAt });
    }
  });
}

/**
 * Ein COMPLETED aus der Zukunft (Uhr des Telefons vorgestellt) wäre ein Haken,
 * der erst noch passiert; dann gilt der Zeitpunkt des Laufs.
 */
function pastOrNull(iso) {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) && at <= Date.now() ? iso : null;
}

/**
 * Löst RELATED-TO in `tasks.parent_task_id` auf (#671).
 *
 * Läuft als zweite Phase, nachdem alle Listen eines Kontos verarbeitet sind:
 * ein VTODO kann seinen Elternteil vor sich selbst im Objektstrom haben oder
 * danach, und über Listengrenzen hinweg ohnehin. Erst wenn alle UIDs eine
 * lokale ID haben, ist die Zuordnung entscheidbar.
 *
 * Yuvomi kennt genau eine Ebene (die POST-Route weist ein Enkelkind ab), CalDAV
 * kennt beliebig tiefe Ketten. Ein Enkel wird deshalb an den obersten Vorfahren
 * gehängt statt fallen gelassen - flach unter dem falschen Kopf ist immer noch
 * eine Hierarchie, gar keine wäre der gemeldete Zustand.
 *
 * Liefert die Aufgaben, deren `parent_task_id` sich dabei geändert hat: für
 * sie stimmt der Erledigungseintrag womöglich nicht mehr (#2078,
 * applySyncedCompletions). Der Lauf ruft das in einer eigenen Transaktion,
 * damit ein Fehler mitten in der Schleife keine halbe Hierarchie hinterlässt,
 * zu der die gemeldete Menge nicht passt.
 *
 * @param {Connection} conn
 * @param {Map<string, {taskId: number, parentUid: string|null, childUids: string[]}>} seen
 * @returns {Set<number>}
 */
function applyTaskRelations(conn, seen) {
  const idByUid = new Map([...seen].map(([uid, entry]) => [uid, entry.taskId]));

  // Beide Richtungen auf dieselbe Aussage bringen: Kind -> Elternteil.
  const parentUidOf = new Map();
  for (const [uid, entry] of seen) {
    if (entry.parentUid && idByUid.has(entry.parentUid)) parentUidOf.set(uid, entry.parentUid);
  }
  for (const [uid, entry] of seen) {
    for (const childUid of entry.childUids || []) {
      // Ein am Kind gesetztes PARENT ist die genauere Angabe und bleibt stehen.
      if (idByUid.has(childUid) && !parentUidOf.has(childUid)) parentUidOf.set(childUid, uid);
    }
  }

  /** Oberster Vorfahre, oder null bei Zyklus/Selbstbezug. */
  const rootOf = (uid) => {
    const path = new Set([uid]);
    let current = parentUidOf.get(uid);
    while (current && parentUidOf.has(current)) {
      if (path.has(current)) return null;      // Zyklus: lieber flach als falsch
      path.add(current);
      current = parentUidOf.get(current);
    }
    return current && current !== uid ? current : null;
  };

  const update = conn.prepare('UPDATE tasks SET parent_task_id = ? WHERE id = ? AND parent_task_id IS NOT ?');
  const changed = new Set();
  for (const [uid, entry] of seen) {
    // Eine Aufgabe eines anderen Kontos (#1906) ist hier nur Elternteil.
    if (entry.foreign) continue;
    const rootUid = parentUidOf.has(uid) ? rootOf(uid) : null;
    const parentId = rootUid ? idByUid.get(rootUid) ?? null : null;
    // Auch der NULL-Fall muss geschrieben werden: wer auf dem Server aus der
    // Unterliste gezogen wurde, ist sonst in Yuvomi für immer ein Kind.
    if (update.run(parentId, entry.taskId, parentId).changes > 0) changed.add(Number(entry.taskId));
  }
  return changed;
}

/** @param {Connection} conn */
function upsertShoppingItem(conn, sel, todo, accountId, objectUrl = null) {
  const listId    = ensureShoppingList(conn, sel);
  const isChecked = todo.completed ? 1 : 0;

  // Über alle Konten (#1906): die Liste des Kontos, das den Artikel zuerst
  // geliefert hat, gilt - auch wenn ein zweites dieselbe Server-Liste einer
  // anderen lokalen Liste zuordnet.
  const { row: existing, foreign } = rowForTodoUid(conn, 'shopping_items', 'outbound_move', todo.uid, accountId);
  if (foreign) return;

  // DER ARTIKEL IST HIER UMGEZOGEN, SEIN OBJEKT NOCH NICHT (#1700). Der Abruf
  // liest es am alten Platz und stellte die Zeile sonst dorthin zurück - der
  // Server folgt hier der Zeile, nicht umgekehrt. Frisch an der Zeile gelesen,
  // nicht aus dem Stand vom Anfang des Laufs: der Umzug kann eintreffen,
  // während der Lauf noch den Server liest. Nur eine fehlende Adresse wird
  // nachgetragen, ohne sie ist das Original nicht lesbar.
  if (existing?.outbound_move) {
    if (objectUrl) {
      conn.prepare(
        'UPDATE shopping_items SET external_object_url = COALESCE(external_object_url, ?) WHERE id = ?'
      ).run(objectUrl, existing.id);
    }
    return;
  }

  let itemId;
  if (existing) {
    conn.prepare(`
      UPDATE shopping_items
      SET name = ?, is_checked = ?, list_id = ?, external_object_url = COALESCE(?, external_object_url)
      WHERE id = ?
    `).run(todo.summary, isChecked, listId, objectUrl, existing.id);
    itemId = existing.id;
  } else {
    // category bleibt beim Spalten-Default - die Kategorie ist hier der Gang im
    // Laden, eine verwaltete Liste. CATEGORIES landet in den Tags.
    const row = conn.prepare(`
      INSERT INTO shopping_items
        (list_id, name, is_checked, external_uid, external_source, external_account_id, external_object_url)
      VALUES (?, ?, ?, ?, 'caldav', ?, ?)
    `).run(listId, todo.summary, isChecked, todo.uid, accountId, objectUrl);
    itemId = row.lastInsertRowid;
  }

  // CATEGORIES → Tags (#586). Anders als bei Aufgaben ist das eine Einbahn-
  // straße: der Einkauf zeigt die Etiketten der Quellliste, verwaltet sie aber
  // nicht. Entsprechend nimmt icsFieldsForShoppingItem CATEGORIES nicht auf -
  // ein Push darf die Werte des Servers nicht anfassen.
  setItemTags(conn, itemId, todo.tags);
}

// Nur diese Tabellen dürfen geprunt werden. `table` wird interpoliert (SQLite
// erlaubt keine Bind-Parameter für Bezeichner), deshalb die harte Whitelist.
const PRUNABLE_TABLES = new Set(['tasks', 'shopping_items']);

/**
 * Markiert die Zeilen dieses Kontos, deren UID ein Abruf geliefert hat, als
 * gesehen (#1839). Unabhängig vom Prune: auch ein Lauf, der wegen einer nicht
 * abgerufenen Liste nicht prunt, hat die übrigen gesehen.
 */
export function markSeen(database, table, accountId, seenUids) {
  if (!PRUNABLE_TABLES.has(table)) {
    throw new Error(`markSeen: refusing to mark unknown table "${table}".`);
  }
  const seen = new Set(seenUids);
  if (!seen.size) return;
  const rows = database.prepare(
    `SELECT id, external_uid FROM ${table}
     WHERE external_source = 'caldav' AND external_account_id = ? AND seen_on_server = 0`
  ).all(accountId);
  const mark = database.prepare(`UPDATE ${table} SET seen_on_server = 1 WHERE id = ?`);
  for (const row of rows) if (seen.has(row.external_uid)) mark.run(row.id);
}

/**
 * Entfernt lokal die gespiegelten VTODO-Einträge, die der Server nicht mehr liefert.
 *
 * Leer-Guard (#508): eine leere UID-Liste bedeutet **nicht** "alles löschen". Ein
 * leeres Ergebnis ist weit häufiger ein stiller Server- oder Auth-Fehler als eine
 * tatsächlich geleerte Liste, und der Preis für die falsche Annahme wäre der
 * Totalverlust aller gespiegelten Aufgaben des Accounts - samt Unteraufgaben,
 * Zuweisungen und Dokument-Verknüpfungen, die per CASCADE mitgehen. Der Preis für
 * den Guard: eine wirklich geleerte Liste behält ihre lokalen Einträge, bis sie von
 * Hand entfernt werden.
 *
 * `tasks`/`shopping_items` tragen die Account-ID und die Objektadresse, nicht die
 * Listen-URL. Mit `listUrls` grenzt der Prune über die Objektadresse auf die
 * gelesenen Listen ein; jede davon muss dann erfolgreich abgerufen sein, sonst
 * fehlen ihre UIDs und ihre Einträge fielen.
 *
 * @param {string[]} [keepUids]  UIDs, die nicht fallen, ohne gesehen zu sein
 *        (ein wartender Umzug aus einer nicht abgerufenen Liste, #1700)
 * @param {string[] | null} [listUrls]  die Listen, die dieser Lauf gelesen hat.
 *        Gesetzt, fällt oder geht zurück auf lokal (#1839) nur eine Zeile, deren
 *        Objekt in einer davon liegt: eine abgewählte oder verschwundene Liste
 *        heisst "nicht mehr abgleichen", nicht "lokal leeren", auch wenn eine
 *        andere Liste des Moduls eingeschaltet bleibt. Eine Zeile ohne
 *        Objektadresse lässt sich keiner Liste zuordnen und bleibt im Prune wie
 *        bisher. Ohne `listUrls` prunt die Funktion je Konto.
 * @returns {number} Anzahl gelöschter Einträge.
 */
export function pruneRemoved(database, table, accountId, seenUids, keepUids = [], listUrls = null) {
  if (!PRUNABLE_TABLES.has(table)) {
    throw new Error(`pruneRemoved: refusing to prune unknown table "${table}".`);
  }

  const uids = [...new Set([...seenUids, ...keepUids])];

  if (uids.length === 0) {
    const remaining = database.prepare(
      `SELECT COUNT(*) AS count FROM ${table}
       WHERE external_source = 'caldav' AND external_account_id = ?`
    ).get(accountId).count;

    if (remaining > 0) {
      log.warn(
        `Account ${accountId}: server returned no reminders, but ${remaining} ${table} row(s) ` +
        `exist locally. Skipping deletion — assuming a fetch error rather than an emptied list.`
      );
    }
    return 0;
  }

  // Gesehen (#1839): was dieser Abruf liefert, ist ab jetzt belegt gespiegelt.
  markSeen(database, table, accountId, seenUids);
  const seen = new Set(uids);
  const rows = database.prepare(
    `SELECT id, external_uid, seen_on_server${listUrls ? ', external_object_url' : ''} FROM ${table}
     WHERE external_source = 'caldav' AND external_account_id = ?`
  ).all(accountId);
  // Auflistung und Abruf schreiben dieselbe Collection verschieden: mit oder
  // ohne Schlussstrich, `%40` oder `@` - verglichen wird der dekodierte Pfad.
  /** @param {string | null} objectUrl */
  const inReadList = (objectUrl) => {
    if (!listUrls || !objectUrl) return true;
    const list = collectionUrlOf(objectUrl);
    return list !== null && listUrls.some((url) => sameDavPath(url, list));
  };

  // NUR WAS GESEHEN WURDE, FÄLLT (#1839), wie beim Termin (`pruneDeletedEvents`):
  // eine nie gesehene, hier angelegte Zeile geht zurück auf lokal und erneut
  // hinauf, eine fremde bleibt stehen.
  const kind = table === 'tasks' ? 'task' : 'item';
  const del = database.prepare(`DELETE FROM ${table} WHERE id = ?`);
  let removed = 0;
  let restored = 0;
  for (const row of rows) {
    if (seen.has(row.external_uid)) continue;
    if (!inReadList(row.external_object_url)) continue;
    if (row.seen_on_server) {
      removed += Number(del.run(row.id).changes);
    } else if (createdHere(database, row.external_uid, kind, row.id)) {
      restored += todoBackToLocal(database, table, row, accountId);
    }
  }
  if (restored) {
    log.warn(`Account ${accountId}: ${restored} ${table} row(s) created here were never seen on the server; they are local again and are uploaded once more.`);
  }
  return removed;
}

/**
 * Macht eine nie gesehene, hier angelegte Aufgabe oder einen Einkaufsartikel
 * wieder lokal (#1839). Die Aufgabe bekommt ihr Ziel zurück - Konto und die
 * Liste, in der ihr Objekt liegen sollte -, der Artikel braucht keines: die
 * Zuordnung seiner Liste ist das Ziel. Der nächste Upload trägt dieselbe UID;
 * liegt das Objekt doch oben, übernimmt er es (412).
 * @returns {number} 1, wenn die Zeile zurückgesetzt wurde
 */
function todoBackToLocal(database, table, row, accountId) {
  const objectUrl = database.prepare(`SELECT external_object_url FROM ${table} WHERE id = ?`).get(row.id)?.external_object_url;
  const derived = collectionUrlOf(objectUrl || '') || null;
  // Das Ziel in der Schreibweise der Auswahl (Review): die Uploads suchen die
  // Liste mit genau dieser URL, und eine Liste ohne Schlussstrich fände sich
  // unter der abgeleiteten sonst nicht - die Aufgabe bliebe für immer lokal.
  const trim = (url) => String(url || '').replace(/\/+$/, '');
  const listUrl = derived && table === 'tasks'
    ? database.prepare(
      "SELECT list_url FROM caldav_reminder_selection WHERE account_id = ? AND target_module = 'tasks'"
    ).all(accountId).map((r) => r.list_url).find((url) => trim(url) === trim(derived)) ?? derived
    : derived;
  const target = table === 'tasks'
    ? `target_caldav_account_id = ${listUrl ? '?' : 'NULL'}, target_caldav_list_url = ${listUrl ? '?' : 'NULL'},`
    : 'outbound_move = 0, outbound_move_attempts = 0, outbound_move_since = NULL, outbound_move_by = NULL,';
  const args = table === 'tasks' && listUrl ? [accountId, listUrl] : [];
  return Number(database.prepare(`
    UPDATE ${table}
       SET external_source = 'local', external_uid = NULL, external_account_id = NULL,
           external_object_url = NULL, ${target}
           outbound_dirty = 0, outbound_attempts = 0, seen_on_server = 0
     WHERE id = ? AND external_source = 'caldav'
  `).run(...args, row.id).changes);
}

// --------------------------------------------------------
// Sync (inbound + Rückrichtung, #617)
// --------------------------------------------------------

/**
 * Ein Sync-Lauf, serialisiert gegen den Sofortversuch der VTODO-Rückrichtung und
 * gegen sich selbst (#593) - dieselbe Regel wie beim Kalender, eigener
 * Schlüssel: Aufgaben und Einkauf führen ihre Buchhaltung in eigenen Tabellen.
 */
async function sync(opts = {}) {
  return runSerializedDb('caldav-todo', 'sync', (conn) => runSync(conn, opts));
}

// Konto → Zahl der wartenden Aufträge, die zuletzt gemeldet wurde: im
// Standard-Log steht der Zustand, wenn er sich ändert, nicht bei jedem Lauf.
const reportedWaiting = new Map();

/**
 * Meldet, wie viele Löschaufträge dieses Kontos auf eine abgewählte Liste
 * warten (#1884).
 *
 * @param {Connection} conn
 */
function reportWaitingDeletions(conn, account) {
  const waiting = todoOutbound.deletionsWaitingForSelection(conn, account.id).length;
  const before = reportedWaiting.get(account.id) || 0;
  reportedWaiting.set(account.id, waiting);
  if (!waiting) return;
  const line = `Account ${account.id} ("${account.name}"): ${waiting} pending deletion(s) wait for a reminder list that is not selected. `
    + 'Nothing is deleted there while it is switched off; they are carried out once it is selected again and dropped if it no longer exists on the server.';
  if (waiting !== before) log.info(line);
  else log.debug(line);
}

/**
 * @typedef {any} ReminderAccountRow  Zeile aus caldav_accounts (getAllAccounts typt sie nicht)
 * @typedef {any} ReminderSelection  Zeile aus caldav_reminder_selection
 * @typedef {any} ServerList  Collection aus der Auflistung des Servers (tsdav)
 * @typedef {any} ListObject  Kalenderobjekt aus dem Abruf (tsdav: url, etag, data)
 * @typedef {any} ParsedTodo  Eintrag aus parseVTODO
 */

/**
 * Was für alle Konten eines Laufs gilt; `tally` zählt mit, auch über ein
 * Konto hinweg, dessen Durchlauf später scheitert.
 * @typedef {object} ReminderRun
 * @property {(account: ReminderAccountRow) => any} clientFactory
 * @property {(id: number) => Promise<any>} clientFor
 * @property {Map<number, any>} listAssignees
 * @property {{items: number, pushed: number}} tally
 */

/**
 * Was die Listen eines Kontos im Lauf zusammentragen.
 * @typedef {object} ReminderAccountState
 * @property {ReminderAccountRow} account
 * @property {number} createdBy
 * @property {{tasks: string[], shopping: string[]}} seenByModule
 * @property {Set<string>} incompleteModules
 * @property {{tasks: Map<string, any>, shopping: Map<string, any>}} objectsByModule
 * @property {any} taskRelations  Map UID → lokale Aufgabe (#671)
 * @property {any} completionTransitions  Map je Aufgabe (#1836)
 */

/**
 * Die Verbindung liest runSerializedDb einmal je Durchgang (Strang 4S): der
 * Lauf ist ein Job, der Restore wartet ihn ab.
 * @param {Connection} conn
 */
async function runSync(conn, { createClient: makeClient } = {}) {
  const accounts = getAllAccounts(conn);
  if (accounts.length === 0) {
    return { success: true, syncedAccounts: 0, syncedItems: 0, failedAccounts: [] };
  }

  // Client-Factory injizierbar (Tests), Default = echter tsdav-Client.
  const clientFactory = makeClient || createClient;
  // Die Quelle einer Mitnahme (#1700) kann ein anderes Konto sein.
  const clientFor = async (id) => {
    const other = getAccountById(conn, id);
    return other ? todoOutbound.createTodoClient(conn, other, clientFactory) : null;
  };

  /** @type {ReminderRun} */
  const run = {
    clientFactory, clientFor,
    // Standard-Personen je Liste (#1221), einmal je Lauf aufgeloest.
    listAssignees: new Map(),
    tally: { items: 0, pushed: 0 },
  };
  let successfulAccounts = 0;
  const failedAccounts = [];

  for (const account of accounts) {
    try {
      const enabledLists = conn.prepare(`
        SELECT * FROM caldav_reminder_selection WHERE account_id = ? AND enabled = 1
      `).all(account.id);

      // Ohne eingeschaltete Liste gibt es nichts abzurufen. Wartet aber ein
      // Löschauftrag auf eine abgewählte (#1884), fragt der Lauf trotzdem die
      // Auflistung ab: nur sie sagt, ob es die Liste noch gibt.
      // Dasselbe für einen Umzug in eine abgewählte Liste (#1700) und für einen
      // Umzug AUS einer Liste dieses Kontos (#1911): sein Warten endet hier.
      const waitsForSelection = todoOutbound.deletionsWaitingForSelection(conn, account.id).length > 0
        || todoOutbound.movesWaitingForSelection(conn, account.id) > 0
        || todoOutbound.movesFromAccount(conn, account.id) > 0;
      if (enabledLists.length === 0 && !waitsForSelection) continue;

      if (await syncReminderAccount(conn, account, enabledLists, run)) {
        successfulAccounts++;
        recordAccountOutcome(conn, account.id, null);
      }
    } catch (/** @type {any} */ err) {
      log.error(`Reminders sync failed for account ${account.id}:`, err.message);
      recordAccountOutcome(conn, account.id, err);
      failedAccounts.push({ id: account.id, name: account.name, reason: err.message });
    }
  }

  log.info(`CalDAV reminders sync complete: ${successfulAccounts}/${accounts.length} accounts, ${run.tally.items} items.`);
  return {
    success: true,
    syncedAccounts: successfulAccounts,
    syncedItems: run.tally.items,
    pushedItems: run.tally.pushed,
    failedAccounts,
  };
}

/**
 * Ein Konto in einem Lauf, dessen Auswahlzeilen schon gelesen sind: Auflistung,
 * Abruf der eingeschalteten Listen, Hierarchie, Prune, Rückrichtung, Uploads
 * und Mitnahmen. `false`, wenn der Lauf das Konto auslässt; es zählt dann
 * nicht als synchronisiert.
 *
 * @param {Connection} conn
 * @param {ReminderAccountRow} account
 * @param {any} enabledLists  Zeilen aus caldav_reminder_selection
 * @param {ReminderRun} run
 * @returns {Promise<boolean>}
 */
async function syncReminderAccount(conn, account, enabledLists, run) {
  const { clientFactory, clientFor } = run;
  // Gezielte Anfragen nur an den Server dieses Kontos (`createTodoClient`).
  const client     = await todoOutbound.createTodoClient(conn, account, clientFactory);
  const serverCals  = await client.fetchCalendars();

  if (enabledLists.length === 0) {
    settleAccountWithoutLists(conn, account, serverCals);
    return false;
  }
  // Der Server nennt KEINE Collection, obwohl Listen ausgewählt sind: das
  // ist eine unvollständige Antwort (ein Multistatus, der nur die
  // Home-Collection nennt oder jede Ressource mit 403 quittiert), kein
  // leeres Konto. Derselbe Leer-Guard wie beim Prune (#508) - sonst gälte
  // jede Liste als verschwunden und würde abgeschaltet.
  if (serverCals.length === 0) {
    log.warn(
      `Account ${account.id}: the server listed no collections, but ${enabledLists.length} reminder ` +
      `list(s) are selected. Skipping this run - assuming an incomplete answer rather than a deleted account.`
    );
    return false;
  }
  reconcileListedCollections(conn, account, serverCals);

  const owner       = conn.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get();
  const createdBy   = owner ? owner.id : 1;

  // Ein Umzug, dessen Zielliste gar keinen Platz auf einem Server mehr hat
  // (#1700), wird zum Löschen am Server - vor dem Lesen der Aufträge.
  todoOutbound.releaseStrandedShoppingMoves(conn, account.id);

  /** @type {ReminderAccountState} */
  const acc = {
    account, createdBy,
    seenByModule: { tasks: [], shopping: [] },
    // #508: Module, bei denen mindestens eine Liste nicht abgerufen werden konnte,
    // dürfen nicht geprunt werden. Der Prune grenzt über die Objektadresse auf die
    // eingeschalteten Listen ein, und eine nicht abgerufene steht darunter - er
    // träfe sonst die Einträge der Liste, die gerade nur wegen eines
    // Server-Fehlers leer aussieht.
    incompleteModules: new Set(),
    // UID → Kalenderobjekt dieses Laufs. Ausgehende Löschungen brauchen dessen
    // URL, Änderungen zusätzlich seinen Originalinhalt zum Patchen.
    objectsByModule: { tasks: new Map(), shopping: new Map() },
    // UID → lokale Aufgabe dieses Laufs, für die Hierarchie-Auflösung nach
    // allen Listen (#671). Nur Aufgaben: der Einkauf kennt keine Unterposten.
    taskRelations: new Map(),
    // Statuswechsel dieses Laufs je Aufgabe (#1836), erst nach der Hierarchie
    // geschrieben (applySyncedCompletions).
    completionTransitions: new Map(),
  };

  for (const sel of enabledLists) {
    const module = sel.target_module === 'shopping' ? 'shopping' : 'tasks';
    const serverCal = serverCals.find(c => c.url === sel.list_url);
    if (!serverCal) {
      log.warn(`Reminder list ${sel.list_url} not found on server, disabling.`);
      conn.prepare('UPDATE caldav_reminder_selection SET enabled = 0 WHERE id = ?').run(sel.id);
      acc.incompleteModules.add(module);
      continue;
    }

    let objects;
    try {
      objects = await client.fetchCalendarObjects({ calendar: serverCal, filters: VTODO_FILTERS });
    } catch (err) {
      log.error(`Failed to fetch VTODOs from "${sel.list_name}":`, err.message);
      acc.incompleteModules.add(module);
      continue;
    }

    // Ausstehende Rückrichtung (#617): eine lokal gelöschte Aufgabe darf
    // der Inbound nicht wieder anlegen, eine lokal bearbeitete nicht mit
    // dem alten Serverstand überschreiben. Gelesen NACH dem Abruf, je
    // Liste (#2941): was während des Abrufs bearbeitet oder gelöscht
    // wurde, zählt mit. Bis zum Schreiben unten liegt kein await mehr.
    const pending = {
      deleted: todoOutbound.pendingDeletionUids(conn, account.id, module),
      dirty:   todoOutbound.pendingUpdateUids(conn, account.id, module),
    };

    for (const obj of objects) {
      const todos = parseVTODO(obj.data || '');
      for (const todo of todos) applyInboundTodo(conn, run, acc, sel, module, pending, obj, todo);
    }
  }

  settleTaskHierarchy(conn, acc);

  pruneVanished(conn, acc, enabledLists);

  // Rückrichtung (#617). Nach dem Inbound, weil der Weg zum Objekt für
  // Bestandseinträge erst aus dessen Abruf bekannt wird; der Inbound
  // überspringt dafür alles, was hier noch aussteht.
  //
  // `complete` heißt: jede Liste dieses Moduls wurde abgerufen. Nur dann ist
  // ein Tombstone ohne auffindbares Objekt wirklich erledigt statt bloß
  // unerreichbar - dieselbe Vorsicht wie beim Prune (#508).
  // Ein Stoppsignal für jede schreibende Phase aller Module dieses Kontos
  // (#1863, #2135): Löschen, Ändern, Aufräumen, Uploads und Mitnahmen.
  const stop = createRefusalStop();
  for (const module of ['tasks', 'shopping']) {
    const complete = !acc.incompleteModules.has(module);
    try {
      const removed = await todoOutbound.processPendingDeletions(
        conn, client, account.id, module, acc.objectsByModule[module], complete, { stop }
      );
      const pushed = await todoOutbound.processPendingUpdates(
        conn, client, account.id, module, acc.objectsByModule[module], { stop }
      );
      run.tally.pushed += pushed;
      if (removed) log.info(`${removed} pending VTODO deletion(s) applied on the server.`);
      if (pushed)  log.info(`${pushed} local VTODO change(s) pushed to the server.`);
    } catch (err) {
      log.error(`Outbound VTODO changes failed for account ${account.id} (${module}):`, err.message);
    }
  }

  reportWaitingDeletions(conn, account);

  // Die Reste nie bestätigter Uploads entfernen (#1882). Nach dem Abruf,
  // der sie nicht importiert hat, und vor den Uploads: eine Zeile mit
  // neuem Ziel in diesem Konto geht so nicht neben ihren Rest.
  try {
    const cleared = await todoOutbound.releaseLeftoverTodoUploads(conn, client, account.id, { clientFor, stop });
    if (cleared) log.info(`${cleared} leftover(s) of unconfirmed uploads removed from the server.`);
  } catch (err) {
    log.error(`Removing leftovers of unconfirmed uploads failed for account ${account.id}:`, err.message);
  }

  // Hier angelegte Aufgaben hochladen (#695). Bewusst als LETZTER Schritt:
  // bis hierher ist der Prune gelaufen, und der sieht eine Aufgabe, die
  // gerade erst zum Spiegel geworden ist, in diesem Lauf noch nicht auf dem
  // Server - er würde sie also sofort wieder entfernen. Die Listen stammen
  // aus dem Abruf oben, es kommt kein zweiter hinzu.
  try {
    const taskLists = new Map(
      enabledLists
        .filter((s) => s.target_module !== 'shopping')
        .map((s) => [s.list_url, serverCals.find((c) => c.url === s.list_url)])
        .filter(([, cal]) => cal)
    );
    const created = await todoOutbound.processPendingCreations(
      conn, client, account.id, 'tasks', taskLists, { stop }
    );
    run.tally.pushed += created;
    if (created) log.info(`${created} locally created task(s) uploaded to the server.`);
  } catch (err) {
    log.error(`Uploading local tasks failed for account ${account.id}:`, err.message);
  }

  // Dasselbe für den Einkauf (#831). Ein Artikel trägt kein eigenes Ziel -
  // die Zuordnung Server-Liste ↔ Yuvomi-Liste ist die Zielangabe, also
  // reicht sie hier hinein.
  try {
    const shoppingSelections = enabledLists.filter((s) => s.target_module === 'shopping');
    const shoppingLists = new Map(
      shoppingSelections
        .map((s) => [s.list_url, serverCals.find((c) => c.url === s.list_url)])
        .filter(([, cal]) => cal)
    );
    const created = await todoOutbound.processPendingShoppingCreations(
      conn,
      client,
      account.id,
      shoppingSelections.map((s) => ({ listUrl: s.list_url, targetListId: s.target_list_id })),
      shoppingLists,
      { stop }
    );
    run.tally.pushed += created;
    if (created) log.info(`${created} locally created shopping item(s) uploaded to the server.`);
  } catch (err) {
    log.error(`Uploading local shopping items failed for account ${account.id}:`, err.message);
  }

  // Umgezogene Einkaufsartikel nehmen ihr Objekt mit (#1700). Ebenfalls
  // nach dem Prune: die Zeile zeigt danach auf ein Objekt, das dieser Lauf
  // in der neuen Liste noch nicht gelesen hat.
  try {
    const targets = conn.prepare(`
      SELECT list_url, target_list_id FROM caldav_reminder_selection
       WHERE account_id = ? AND enabled = 1 AND target_module = 'shopping' AND target_list_id IS NOT NULL
    `).all(account.id);
    const lists = new Map(
      targets.map((s) => [s.list_url, serverCals.find((c) => c.url === s.list_url)]).filter(([, cal]) => cal)
    );
    const carried = await todoOutbound.processPendingShoppingMoves(
      conn,
      client,
      account.id,
      targets.map((s) => ({ listUrl: s.list_url, targetListId: s.target_list_id })),
      lists,
      { clientFor, stop }
    );
    run.tally.pushed += carried;
    if (carried) log.info(`${carried} moved shopping item(s) carried to their new list on the server.`);
  } catch (err) {
    log.error(`Carrying moved shopping items failed for account ${account.id}:`, err.message);
  }

  conn.prepare('UPDATE caldav_accounts SET last_sync = ? WHERE id = ?')
    .run(new Date().toISOString(), account.id);
  return true;
}

/**
 * Ein Konto ohne eingeschaltete Liste, an dem ein Auftrag wartet: nur die
 * Auflistung zählt.
 *
 * @param {Connection} conn
 * @param {ReminderAccountRow} account
 * @param {ServerList[]} serverCals
 */
function settleAccountWithoutLists(conn, account, serverCals) {
  // Eine leere Auflistung sagt auch hier nichts.
  if (serverCals.length > 0) {
    todoOutbound.dropDeletionsOfMissingLists(conn, account.id, serverCals.map((c) => c.url));
    todoOutbound.returnMovesIntoMissingLists(conn, account.id, serverCals.map((c) => c.url));
  }
  // Umzüge aus den Listen dieses Kontos (#1911): auch ohne eingeschaltete
  // Liste fällt ein Umzug ohne Ziel, und ein wartender bekommt sein Ende.
  todoOutbound.releaseStrandedShoppingMoves(conn, account.id);
  todoOutbound.endWaitingShoppingMoves(conn, account.id, serverCals.map((c) => c.url));
  reportWaitingDeletions(conn, account);
}

/**
 * Was die Auflistung eines Kontos mit eingeschalteten Listen sofort klärt:
 * Schreibrechte, und Aufträge für Listen, die der Server nicht mehr nennt.
 *
 * @param {Connection} conn
 * @param {ReminderAccountRow} account
 * @param {ServerList[]} serverCals
 */
function reconcileListedCollections(conn, account, serverCals) {
  // Schreibrechte je Liste für die Zielauswahl der Formulare (#1840).
  rememberListWritability(conn, account.id, serverCals);
  // Löschaufträge für Listen, die der Server nicht mehr nennt, haben ihr
  // Ziel erreicht (#1884). Vor dem Lesen der Aufträge für den Abruf unten.
  todoOutbound.dropDeletionsOfMissingLists(conn, account.id, serverCals.map((c) => c.url));
  // Ein Umzug in eine Liste, die der Server nicht mehr nennt, geht zurück (#1700).
  todoOutbound.returnMovesIntoMissingLists(conn, account.id, serverCals.map((c) => c.url));
  // Ein Umzug aus einer Liste, die der Server nicht mehr nennt oder die zu
  // lange abgeschaltet ist, bekommt sein Ende (#1911).
  todoOutbound.endWaitingShoppingMoves(conn, account.id, serverCals.map((c) => c.url));
}

/**
 * Einen gelesenen Eintrag in den lokalen Stand übernehmen: übergehen,
 * übernehmen, aktualisieren oder anlegen. Synchron, kein await zwischen
 * Lesen und Schreiben.
 *
 * @param {Connection} conn
 * @param {ReminderRun} run
 * @param {ReminderAccountState} acc
 * @param {ReminderSelection} sel
 * @param {'tasks'|'shopping'} module
 * @param {{deleted: Set<string>, dirty: Set<string>}} pending
 * @param {ListObject} obj
 * @param {ParsedTodo} todo
 */
function applyInboundTodo(conn, run, acc, sel, module, pending, obj, todo) {
  const { listAssignees, tally } = run;
  const { account, createdBy, seenByModule, objectsByModule, taskRelations, completionTransitions } = acc;
  // Beides vor dem catch (#3181): eine unlesbare Notiz beendet den Lauf des
  // Kontos. Ein hier nur übersprungener Eintrag zählte nicht als gesehen.
  const unbooked = todoOutbound.isUnbookedOwnUpload(conn, module, todo.uid, sel.list_url);
  const holdsCarried = unbooked && todoOutbound.leftoverHoldsCarriedItem(conn, todo.uid, sel.list_url);
  try {
    // Für dieses Objekt steht die Notiz eines Uploads, der nie
    // gebucht wurde (#1882) - gleich über welches Konto er lief.
    // Dann ist es kein Eintrag wie jeder andere: wartet seine Zeile
    // genau hier, wird es übernommen; sonst wird es weder
    // importiert noch einer Zeile zugeordnet (gelöscht, anderes
    // Ziel, woanders gespiegelt, oder sie wartet über ein anderes
    // Konto), und es kommt auch nicht in den Index dieses Laufs -
    // dieselbe UID kann rechtmässig in einer anderen Liste des
    // Kontos liegen. Entfernt wird es von
    // `releaseLeftoverTodoUploads`. Frisch gefragt: die Zeile kann
    // gefallen sein, während dieser Lauf noch liest.
    // Der eigene Upload, dessen Antwort verloren ging: in die noch
    // lokale Zeile übernehmen statt eine zweite anzulegen; ihr
    // lokaler Stand geht mit dem Outbound dieses Laufs hinauf. Nur
    // für eine Zeile, die auf den Upload in GENAU diese Liste
    // wartet - die UID kommt vom Server und weist nichts aus.
    const adoptOwn = () => !!obj.url && todoOutbound.adoptOwnUpload(conn, module, todo.uid, account.id, obj.url, {
      listUrl: sel.list_url, targetListId: sel.target_list_id,
    });
    //
    // Ein übersprungener Rest zählt NICHT als gesehen (#1905): er
    // gehört zu keiner Zeile. Ist seine Zeile inzwischen in einer
    // anderen Liste des Kontos Spiegel derselben UID und wurde sie
    // dort auf dem Server gelöscht, hielte der Rest sie sonst fest -
    // einen Lauf lang, und so lange der Server sein Entfernen
    // ablehnt, bis zum Ende der Frist der Notiz.
    // Die eine Ausnahme ist der Einkaufsartikel, der anderswo
    // Spiegel derselben UID ist (#1700): fehlt seine Kopie dort,
    // ist dieses Objekt das letzte, und die Zeile geht nach dem
    // Prune zu ihm zurück (`confirmCarriedCopy`).
    if (unbooked && !adoptOwn()) {
      if (holdsCarried) {
        seenByModule.shopping.push(todo.uid);
      }
      return;
    }

    // Gesehen ist der Eintrag auch dann, wenn er weiter unten
    // übersprungen wird (lokal gelöscht, lokal bearbeitet) - sonst
    // würde der Prune ihn gleich wieder entfernen.
    seenByModule[module].push(todo.uid);

    if (obj.url) {
      objectsByModule[module].set(todo.uid, {
        url: obj.url, etag: obj.etag, data: obj.data,
      });
    }
    if (unbooked) {
      tally.items++;
      return;
    }

    // Lokal gelöscht und noch nicht auf dem Server: nicht wieder
    // anlegen, sonst kehrt der Eintrag bei jedem Sync zurück.
    if (pending.deleted.has(todo.uid)) return;
    // Lokale Bearbeitung wartet auf ihren Push: der alte Serverstand
    // darf sie nicht überschreiben.
    if (pending.dirty.has(todo.uid)) return;

    if (adoptOwn()) {
      tally.items++;
      return;
    }

    if (module === 'shopping') {
      upsertShoppingItem(conn, sel, todo, account.id, obj.url || null);
    } else {
      if (!listAssignees.has(sel.id)) listAssignees.set(sel.id, readDefaultAssignees(conn, 'reminderList', sel.id));
      const taskId = upsertTask(conn, todo, account.id, createdBy, obj.url || null, {
        completions: completionTransitions,
        defaultAssignees: listAssignees.get(sel.id),
      });
      // Die Aufgabe gehört einem anderen Konto (#1906): dessen
      // Abruf verdrahtet IHRE Hierarchie. Als Elternteil eigener
      // Kinder bleibt sie auffindbar (Review), geändert wird sie
      // hier nicht (`foreign`).
      if (taskId == null) {
        const owned = conn.prepare(
          "SELECT id FROM tasks WHERE external_uid = ? AND external_source = 'caldav' ORDER BY id LIMIT 1"
        ).get(todo.uid);
        if (owned) taskRelations.set(todo.uid, { taskId: owned.id, parentUid: null, childUids: todo.childUids || [], foreign: true });
        tally.items++;
        return;
      }
      taskRelations.set(todo.uid, {
        taskId,
        parentUid: todo.parentUid || null,
        childUids: todo.childUids || [],
      });
    }
    tally.items++;
  } catch (err) {
    log.error(`Failed to upsert VTODO ${todo.uid}:`, err.message);
  }
}

/**
 * Unteraufgaben und Erledigungen eines Kontos, nach allen seinen Listen.
 *
 * @param {Connection} conn
 * @param {ReminderAccountState} acc
 */
function settleTaskHierarchy(conn, { account, taskRelations, completionTransitions }) {
  // Unteraufgaben verdrahten, sobald alle Listen des Kontos gelesen sind
  // (#671) - vorher ist die UID des Elternteils womöglich noch keine ID.
  // Hierarchie und Erledigungen in EINER Transaktion (#2078): stürbe der
  // Lauf dazwischen, sähe der nächste den neuen Elternteil als
  // unverändert, und der Eintrag bliebe für immer falsch. Jede Hälfte
  // ist ein eigener Savepoint, ein Fehler in einer lässt die andere stehen.
  withTx(conn, () => {
    let reparented = new Set();
    if (taskRelations.size > 0) {
      try {
        reparented = withTx(conn, () => applyTaskRelations(conn, taskRelations));
      } catch (err) {
        log.error(`Failed to apply VTODO relations for account ${account.id}:`, err.message);
      }
    }
    try {
      applySyncedCompletions(conn, completionTransitions, reparented);
    } catch (err) {
      log.error(`Failed to record synced task completions for account ${account.id}:`, err.message);
    }
  });
}

/**
 * Die Listen eines Moduls, die dieser Lauf gelesen hat: ein Modul, das hier
 * prunt, hat jede eingeschaltete Liste abgerufen (sonst `incompleteModules`).
 *
 * @param {Array<{ target_module: string, list_url: string }>} enabledLists
 * @param {'tasks' | 'shopping'} module
 * @returns {string[]}
 */
function listUrlsOf(enabledLists, module) {
  return enabledLists.filter((s) => s.target_module === module).map((s) => s.list_url);
}

/**
 * Prune eines Kontos: was der Server nicht mehr liefert, fällt lokal weg.
 *
 * @param {Connection} conn
 * @param {ReminderAccountState} acc
 * @param {any} enabledLists  Zeilen aus caldav_reminder_selection
 */
function pruneVanished(conn, { account, seenByModule, incompleteModules }, enabledLists) {
  // Prune locally-stored caldav items that vanished remotely.
  // Module mit einer nicht abgerufenen Liste werden übersprungen (#508).
  const hasTasks    = enabledLists.some(s => s.target_module === 'tasks');
  const hasShopping = enabledLists.some(s => s.target_module === 'shopping');

  if (hasTasks) {
    if (incompleteModules.has('tasks')) {
      log.warn(`Account ${account.id}: a reminder list could not be fetched, skipping task deletion.`);
      markSeen(conn, 'tasks', account.id, seenByModule.tasks);
    } else {
      pruneRemoved(conn, 'tasks', account.id, seenByModule.tasks, [], listUrlsOf(enabledLists, 'tasks'));
    }
  }

  if (hasShopping) {
    if (incompleteModules.has('shopping')) {
      log.warn(`Account ${account.id}: a reminder list could not be fetched, skipping shopping deletion.`);
      markSeen(conn, 'shopping_items', account.id, seenByModule.shopping);
    } else {
      // Ein wartender Umzug, dessen Objekt in einer nicht abgerufenen
      // Liste liegt (#1700), ist nicht "auf dem Server gelöscht".
      //
      // NUR ZUSÄTZLICH zu dem, was der Server geliefert hat. Hat er nichts
      // geliefert, bleibt die Liste leer und der Leer-Guard von
      // `pruneRemoved` (#508) greift: eine einzige hier ergänzte UID
      // machte sonst aus "nichts gesehen" ein "alles andere ist fort", und
      // der Prune räumte jeden Einkaufsartikel des Kontos ab.
      // Scheitert das Lesen der wartenden Umzüge, geht der Fehler hoch und
      // dieser Lauf prunt gar nicht - es gibt hier keinen leeren Ersatzwert.
      // Gelesen heisst: als Einkaufsliste gelesen. Eine inzwischen den
      // Aufgaben zugeordnete Quelle liefert ihre UID nur an die Aufgaben
      // (#1911), für den Einkauf bleibt sie ungelesen.
      const shielded = seenByModule.shopping.length
        ? todoOutbound.uidsOfMovesFromUnfetchedLists(
          conn,
          account.id,
          enabledLists.filter((s) => s.target_module === 'shopping').map((s) => s.list_url),
        )
        : [];
      // `shielded` hält, ohne als gesehen zu gelten (#1839).
      pruneRemoved(conn, 'shopping_items', account.id, seenByModule.shopping, shielded, listUrlsOf(enabledLists, 'shopping'));
    }
  }
}

/** @param {Connection} conn */
function getStatus(conn) {
  const accounts = getAllAccounts(conn);

  const accountStatus = accounts.map(acc => {
    const enabledLists = conn.prepare(
      'SELECT COUNT(*) AS c FROM caldav_reminder_selection WHERE account_id = ? AND enabled = 1'
    ).get(acc.id).c;
    return {
      id:           acc.id,
      name:         acc.name,
      lastSync:     acc.last_sync,
      lastError:    acc.last_error ?? null,
      lastErrorAt:  acc.last_error_at ?? null,
      enabledLists,
    };
  });

  const totalEnabledLists = conn.prepare(
    'SELECT COUNT(*) AS c FROM caldav_reminder_selection WHERE enabled = 1'
  ).get().c;

  return {
    accounts: accountStatus,
    totalAccounts: accounts.length,
    totalEnabledLists,
  };
}

// --------------------------------------------------------
// Exports
// --------------------------------------------------------

export {
  mapVtodoPriority,
  mapVtodoStatus,
  upsertTask,
  applySyncedCompletions,
  splitDue,
  applyTaskRelations,
  getReminderLists,
  updateReminderSelection,
  sync,
  getStatus,
};
