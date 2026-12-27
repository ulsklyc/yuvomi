/**
 * Module: Tasks (crud)
 * Purpose: GET /, GET /:id, POST /, PUT /:id and DELETE /:id.
 */

import { normalizeVisibility } from '../../authorize/index.ts';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { documentViewer } from '../../services/document-links.js';
import { syncTaskRewards } from '../../services/rewards.js';
import {
  nextRotationEntry,
  setRotation,
  rotationPoolRows,
  mergeRotationPool,
} from '../../services/task-rotation.js';
import { activeAccountSql } from '../../services/account-state.js';
import { syncTaskCompletion } from '../../services/task-completions.js';
import {
  categoryParam,
  normalizeCategoryFilter,
  taskCategoryWhere,
  taskScopeNeedsToday,
  taskScopeWhere,
} from '../../services/task-scope.js';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { markTodoOutbound, queueTodoDeletion } from '../../services/caldav-todo-outbound.js';
import { parseSyncTargetValue } from '../../../public/shared/sync-target.ts';
import { rowVisible, taskReader, taskVisibleWhere } from '../../authorize/index.ts';
import { isAdminRequest, refuseAdmin } from '../../middleware/require-admin.js';
import { newNonMembers, nonMemberMessage } from '../../services/household-members.js';
import { loadTags, loadTagsFor, normalizeTags, setTags, tagKey, tagsKey } from '../../utils/task-tags.js';
import * as v from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { ARCHIVE_STATUS, MAX_ROTATION_POOL } from '../../services/task-fields.js';
import { personAvatarUrlSql } from '../../services/person-avatar.js';
import { ownReminderIds } from '../../services/reminder-flags.js';
import {
  pushToCalDAV,
  pathId,
  setArchived,
  loadTaskCategories,
  todayInHouseholdZone,
  clampPoints,
  defaultTaskPoints,
  setAssignments,
  syncHousekeepingPaymentStatus,
  reopensSettledVisit,
  mayEditTaskDefinition,
  LOCKED_ERROR,
  FOREIGN_SERIES_ERROR,
  completesForeignSeries,
  DOC_VISIBLE_SQL,
  loadTaskDocuments,
} from './core.ts';
import { moveRoutinesOn, routineFields, savedTurn } from '../../services/routines.ts';
import { seriesHistory } from '../../services/task-completions.js';
import { detachSubtasks, subtasksOf } from './detach.ts';
import {
  nextDueDateAfter,
  discardRecurrenceFollowup,
  followupSource,
  spawnRecurrenceFollowup,
} from './recurrence.ts';

/**
 * Prüft ein gewünschtes Sync-Ziel gegen die tatsächlich freigegebenen Listen (#695).
 *
 * Geprüft wird gegen die Auswahltabelle und nicht nur gegen das Format: sonst
 * ließe sich eine Aufgabe auf eine abgewählte oder gar dem Einkauf zugeordnete
 * Liste richten, und sie bliebe für immer im Wartezustand, ohne dass irgendwo
 * stünde warum.
 *
 * @returns {{ok: true, target: {accountId: number, listUrl: string}|null}
 *          |{ok: false, error: string}} target === null heißt "nur lokal".
 */
function resolveTaskSyncTarget(value: any, current: any = null) {
  const parsed = parseSyncTargetValue(value);
  if (parsed === null) {
    return { ok: false, error: 'sync_target must be "caldav:<accountId>|<url>" or empty.' };
  }
  if (parsed.kind === 'local') return { ok: true, target: null };
  if (parsed.kind !== 'caldav') {
    // Aufgaben kennen kein Google-Ziel: der VTODO-Abgleich läuft ausschließlich
    // über CalDAV, ein "google:"-Wert wäre also eine stille Nullaktion.
    return { ok: false, error: 'sync_target: tasks sync only with a CalDAV reminder list.' };
  }

  const allowed = db.get().prepare(`
    SELECT writable FROM caldav_reminder_selection
     WHERE account_id = ? AND list_url = ? AND enabled = 1 AND target_module = 'tasks'
  `).get(parsed.accountId, parsed.calendarUrl);
  if (!allowed) {
    return { ok: false, error: 'sync_target: this reminder list is not enabled for tasks.' };
  }
  // Eine nur lesbare Liste nimmt keine neuen Aufgaben an (#1840): als NEUES
  // Ziel abgewiesen. Ein schon gespeichertes kommt unverändert durch, damit
  // es nicht jede Bearbeitung der Aufgabe verhindert; die Aufgabe wartet dann
  // weiter, und die Einstellungen nennen sie.
  const unchanged = current
    && current.target_caldav_account_id === parsed.accountId
    && current.target_caldav_list_url === parsed.calendarUrl;
  if (allowed.writable === 0 && !unchanged) {
    return { ok: false, error: 'sync_target: this list does not accept new entries.' };
  }
  return { ok: true, target: { accountId: parsed.accountId, listUrl: parsed.calendarUrl } };
}

// --------------------------------------------------------
// Konstanten
// --------------------------------------------------------

// Prioritaeten, Status (die drei echten Zustaende plus `archived`, seit #688
// eine eigene Achse, als Eingabe weiter "ablegen" bzw. "das Archiv zeigen"),
// die Punktgrenze und die Obergrenzen der Sammelaktionen stehen in
// server/services/task-fields.js: dieselben Listen liest das OpenAPI-Dokument,
// gegen das validateRequest() jede Anfrage vor dem Handler prueft (#2810).
const FALLBACK_CATEGORY = 'misc';

/** Nur die Keys — für die dynamische category-Validierung. */
function validTaskCategoryKeys() {
  return loadTaskCategories().map((c: any) => c.key);
}

// --------------------------------------------------------
// Hilfsfunktionen
// --------------------------------------------------------

// Primaerperson (`assigned_to`) zuerst, dann in Eintragungsreihenfolge: so
// sagt es der API-Vertrag (#2569). Dieselbe Form steht in dashboard.js.
const ASSIGNED_USERS_SQL = `(
  SELECT json_group_array(json_object(
    'id', u.id, 'display_name', u.display_name, 'color', u.avatar_color,
    'avatar_data', ${personAvatarUrlSql('u')}
  ) ORDER BY ta.user_id IS NOT t.assigned_to, ta.rowid)
  FROM task_assignments ta JOIN users u ON u.id = ta.user_id
  WHERE ta.task_id = t.id
) AS assigned_users_json`;

function addAssignedUsers(task: any) {
  task.assigned_users = task.assigned_users_json ? JSON.parse(task.assigned_users_json) : [];
  delete task.assigned_users_json;
  return task;
}

/**
 * Hängt jedem Task die Anzahl der für die Person sichtbaren, verknüpften
 * Dokumente an (document_count, #503). Eine einzige gruppierte Abfrage statt
 * pro-Task, damit die Listen-Route günstig bleibt.
 *
 * Auch die ZAHL gehoert dem Dokumente-Modul (#1358): ohne dessen Leserecht
 * (Mitgliedsrecht UND Token-Scope, `documentViewer(req)`) ist sie `null` -
 * "nicht gesagt", nicht 0 ("keine").
 */
function attachDocumentCounts(tasks: any[], viewer: any) {
  if (!tasks.length) return tasks;
  if (!viewer?.readsDocuments) {
    for (const task of tasks) task.document_count = null;
    return tasks;
  }
  const counts = db.get().prepare(`
    SELECT td.task_id AS id, COUNT(*) AS n
    FROM task_documents td
    JOIN family_documents d ON d.id = td.document_id
    WHERE d.status != 'archived' AND ${DOC_VISIBLE_SQL}
    GROUP BY td.task_id
  `).all({ me: viewer.userId });
  const map = new Map(counts.map((r: any) => [r.id, r.n]));
  for (const task of tasks) task.document_count = map.get(task.id) ?? 0;
  return tasks;
}

/**
 * Die Glocke in der Liste: `has_reminder`, wenn sich an der Aufgabe eine eigene,
 * nicht verworfene Erinnerung des Betrachters meldet (services/reminder-flags.js).
 * Eine Abfrage für die ganze Liste, aus demselben Grund wie attachDocumentCounts.
 *
 * NICHT AN ERLEDIGTEN UND ABGELEGTEN AUFGABEN (#2687): sie sollen nicht mehr
 * erinnern, also verspricht die Liste es auch nicht. Die Zeile bleibt stehen,
 * und Wiederöffnen bringt die Glocke zurück - dieselbe Bedingung wie
 * OPEN_TASK_REMINDER_SQL in routes/reminders.js.
 * @param userId Wer liest (`taskReader(req).userId`); der Wandmodus hat niemanden.
 */
function attachReminderFlags(tasks: any[], userId: unknown) {
  if (!tasks.length) return tasks;
  const viewer = typeof userId === 'number' ? userId : null;
  const ids = ownReminderIds(db.get(), 'task', tasks.map((t: any) => t.id), viewer);
  for (const task of tasks) {
    task.has_reminder = task.status !== 'done' && task.archived_at == null && ids.has(Number(task.id));
  }
  return tasks;
}

/**
 * Hängt jeder Aufgabe ihre Tags an (#586). Eine Abfrage für die ganze Liste,
 * aus demselben Grund wie attachDocumentCounts.
 */
function attachTags(tasks: any[]) {
  if (!tasks.length) return tasks;
  const map = loadTagsFor(db.get(), tasks.map((t: any) => t.id));
  for (const task of tasks) task.tags = map.get(task.id) ?? [];
  return tasks;
}

/**
 * Rotation-Pool anhaengen: Modus und die beiden Zeiger-Felder stehen als
 * Spalten schon an jeder Zeile (t.*), nur der Pool braucht eine Abfrage - eine
 * fuer die ganze Liste, aus demselben Grund wie attachTags. Null, wenn keine
 * Rotation laeuft: "nicht gesagt" statt leerer Liste. `rotation_next_user` ist
 * dieselbe Rechnung wie pickRotationTarget (task-rotation.js) - der Server
 * loest sie auf, damit die Leseansicht den naechsten Kopf nennt, ohne eine
 * zweite Quelle der Wahrheit zu besitzen.
 */
function attachRotation(tasks: any[]) {
  if (!tasks.length) return tasks;
  const idList = sqlInList(tasks.map((t: any) => t.id));
  const rows = db.get().prepare(`
    SELECT p.task_id, p.user_id, p.position, ${activeAccountSql('u')} AS active
    FROM task_rotation_pool p
    JOIN users u ON u.id = p.user_id
    WHERE p.task_id IN (${idList.sql})
    ORDER BY p.task_id, p.position ASC
  `).all(idList.param);
  const byTask = new Map();
  for (const r of rows) {
    if (!byTask.has(r.task_id)) byTask.set(r.task_id, []);
    byTask.get(r.task_id).push(r);
  }
  for (const task of tasks) {
    const pool = byTask.get(task.id) ?? [];
    task.rotation_pool = pool.length ? pool.map((r: any) => r.user_id) : null;
    const entry = task.rotation_mode
      ? nextRotationEntry(pool, {
        pointer: task.rotation_last_position ?? null,
        assignee: task.assigned_to ?? null,
        lastUser: task.rotation_last_user ?? null,
      })
      : null;
    task.rotation_next_user = entry ? entry.user_id : null;
  }
  return tasks;
}

function parseAssignedTo(val: any): number[] {
  if (Array.isArray(val)) return val.map(Number).filter(Boolean);
  if (val !== null && val !== undefined && val !== '') return [Number(val)].filter(Boolean);
  return [];
}

/**
 * Wer neu zugewiesen werden soll, aber keine Person des Haushalts ist: ein
 * Konto, das es gibt und das kein Mitglied ist (newNonMembers), und - seit
 * #2810 - eine id ohne Konto. newNonMembers meldet die bewusst nicht (jede
 * Route hat dafuer ihre eigene Antwort); hier lief sie bis dahin in den
 * Fremdschluessel von `task_assignments` und endete als 500. Jetzt nennt sie
 * dieselbe 400 wie ein Nicht-Mitglied, wie bei den Dokumenten.
 * `stored` sind die schon gespeicherten Zuweisungen.
 */
function assigneeStrangers(database: ReturnType<typeof db.get>, userIds: number[], stored: number[] = []): number[] {
  const exists = database.prepare('SELECT 1 FROM users WHERE id = ?');
  const unknown = userIds.filter((id) => !exists.get(id));
  return [...new Set([...unknown, ...newNonMembers(database, userIds, { stored })])];
}

/**
 * Rotation aus dem Request-Body lesen. Rotation ist an eine Serie gebunden:
 * ohne Regel macht ein Pool keinen Sinn (kein zweites Vorkommen, das verteilt
 * wuerde) - also 400 statt stillschweigendem Verwerfen, damit der Dialog den
 * Fehler zeigen kann.
 *
 * `existingRows` (PUT): die Pool-Zeilen des Bestands. Der Dialog sendet den
 * Pool bei jedem Speichern mit, aber er zeigt nur die aktiven Koepfe - also
 * fuehrt mergeRotationPool Request und Bestand zusammen: die Reihenfolge des
 * Requests ist ausdruecklich gemeint (Hoch/Runter), ein abgewaehlter aktiver
 * Kopf geht raus, ein deaktivierter bleibt an seinem Rang (er ist im Dialog
 * nicht zu sehen, seine Abwahl ist keine Aussage). Ein normaler Save
 * (nur Titel) kommt deshalb unveraendert als Bestand zurueck.
 * `database` ist die Verbindung des Aufrufers.
 * Zurueck: { ok, mode, pool } | { ok: false, error }.
 */
function parseRotationInput(database: ReturnType<typeof db.get>, body: any, { isRecurring, assignedUserIds = [], existingRows = null }: { isRecurring: boolean; assignedUserIds?: number[]; existingRows?: any[] | null }) {
  const modePresent = body.rotation_mode !== undefined;
  const poolPresent = body.rotation_pool !== undefined;
  if (!modePresent && !poolPresent) return { ok: true, mode: undefined, pool: undefined };
  // Modus und Form des Pools (Liste von ids >= 1, hoechstens MAX_ROTATION_POOL)
  // prueft das Schema der Operation vorher (#2810). Die Listenpruefung bleibt:
  // dahinter laufen `.map()` und `new Set()` auf dem Rohwert (Senke, nicht Route).
  const mode = body.rotation_mode ?? null;
  let pool = null;
  if (poolPresent) {
    if (!Array.isArray(body.rotation_pool)) {
      return { ok: false, error: 'rotation_pool must be an array of user ids.' };
    }
    const requested = [...new Set(body.rotation_pool.map(Number))];
    pool = existingRows ? mergeRotationPool(existingRows, requested) : requested;
    if (pool.length > MAX_ROTATION_POOL) return { ok: false, error: `rotation_pool allows at most ${MAX_ROTATION_POOL} members.` };
  }
  // Ein Modus braucht einen Pool mit mindestens zwei Koepfen - sonst waere
  // "Rotation" die alte Zuordnung in anderem Kostuem.
  if (mode !== null) {
    if (!isRecurring) return { ok: false, error: 'rotation_mode requires a recurring task.' };
    if (!pool || pool.length < 2) return { ok: false, error: 'rotation_mode requires a pool of at least 2 members.' };
  }
  // Zuweisen darf der Rotation nur, was auch einer Aufgabe zuweisbar waere
  // (#1207): Haushaltsmitglieder. newNonMembers meldet fehlende Konten bewusst
  // nicht (eigene 404-Wege der Routes) - der Pool hat keinen, also prueft der
  // Bestand hier selbst: sonst landete eine unbekannte id als FK-500.
  if (pool) {
    const exists = database.prepare('SELECT 1 FROM users WHERE id = ?');
    const missing = pool.filter((id) => !exists.get(id));
    if (missing.length) return { ok: false, error: `Unknown user in rotation_pool: ${missing.join(', ')}.` };
    // "Schon gespeichert" ist hier der Pool-Bestand, nicht die Zuweisung: ein
    // Client, der ein GET (rotation_pool inklusive deaktiviertem Mitglied)
    // unveraendert zurueckschickt, darf nicht an der Deaktivierung des
    // Mitglieds scheitern - der Bestand wird behalten, nicht neu gewaehlt.
    const strangers = newNonMembers(database, pool, {
      stored: [...assignedUserIds, ...(existingRows ?? []).map((r) => r.user_id)],
    });
    if (strangers.length) return { ok: false, error: nonMemberMessage(strangers) };
  }
  return { ok: true, mode: modePresent ? mode : undefined, pool: poolPresent ? pool : undefined };
}

/** Wertevergleich fuer den Definitionsabgleich: NULL, '' und 0 bleiben unterscheidbar. */
function sameFieldValue(a: any, b: any) {
  return String(a ?? '') === String(b ?? '');
}

function loadSubtasks(taskId: number, reader: ReturnType<typeof taskReader>) {
  // Eine Unteraufgabe trägt eine eigene Sichtbarkeit (POST nimmt das Feld
  // entgegen). Sie hing hier noch nie an der Regel: unter einer geteilten
  // Elternaufgabe wurde eine private Unteraufgabe samt Titel ausgeliefert.
  // Mit den Tags käme deren Freitext dazu.
  const rows = db.get().prepare(`
    SELECT t.*, u.display_name AS assigned_name, u.avatar_color AS assigned_color,
      ${personAvatarUrlSql('u')} AS assigned_avatar, ${ASSIGNED_USERS_SQL},
      cu.display_name AS created_by_name, cu.avatar_color AS created_by_color,
      ${personAvatarUrlSql('cu')} AS created_by_avatar
    FROM tasks t
    LEFT JOIN users u ON t.assigned_to = u.id
    LEFT JOIN users cu ON t.created_by = cu.id
    WHERE t.parent_task_id = ?
      AND ${taskVisibleWhere(reader, 't')}
    ORDER BY t.created_at ASC
  `).all(taskId, { me: reader.userId }).map(addAssignedUsers);
  // Unteraufgaben sind Aufgaben und können Tags tragen - über den CalDAV-Spiegel
  // bekommen sie welche, ohne dass jemand sie hier vergibt. Ohne das Anhängen
  // wären sie in der Antwort einfach nicht da, und ein PUT auf Basis dieser
  // Zeile schriebe sie still weg.
  return attachRotation(attachTags(rows));
}

/**
 * Leere Strings lesen, bevor validiert und geschrieben wird - die eine Stelle
 * fuer POST und PUT. Die Validatoren lassen '' durch (`v.oneOf` definiert es
 * ausdruecklich als "nicht angegeben"), und danach trug die Zeile den Wert roh.
 *
 * - Tagesfelder: '' heisst "kein Wert" und wird NULL - sonst stand '' in der
 *   Zeile, gegen `format: date` in der Spec und gegen jede Abfrage auf `IS NULL`.
 * - Kategorie und Prioritaet: '' heisst "nicht angegeben", wie bei `v.oneOf`.
 *   Das Feld faellt weg, damit dieselbe Vorgabe greift wie beim Weglassen:
 *   beim Anlegen `misc`/`none`, beim Aktualisieren der Bestand. Vorher trug die
 *   Zeile den Kategorie-Key '' (die Waisen, die Migration v114 geputzt hat),
 *   und '' als Prioritaet lief in den CHECK und kam als 500 zurueck. Die App
 *   schickt '' fuer die Kategorie, wenn ihre Kategorienliste leer geladen ist.
 * - Beschreibung: getrimmt, leer oder nur Leerzeichen wird NULL - wie im
 *   Kalender, der den Wert aus `v.str` schreibt. Vorher stand der rohe Wert in
 *   der Zeile. Beim PUT ist '' damit ein gewolltes Leeren.
 *
 * Nur Strings werden angefasst: eine falsche Form bleibt, wie sie ist, und
 * das Schema der Operation weist sie vorher ab (#2810).
 */
function normalizeBlankTaskFields(body: any) {
  if (!body || typeof body !== 'object') return;
  for (const field of ['start_date', 'due_date', 'due_time']) {
    if (body[field] === '') body[field] = null;
  }
  for (const field of ['category', 'priority']) {
    if (body[field] === '') delete body[field];
  }
  if (typeof body.description === 'string') body.description = body.description.trim() || null;
}

/**
 * Eingabe-Validierung für Task-Felder, soweit das Schema sie nicht schon haelt.
 *
 * Form, Laenge und Wertelisten prueft seit #2810 (Gruppe 11a) das Schema der
 * Operation, bevor der Handler laeuft (`validateRequest()`: TaskCreateInput,
 * TaskUpdateInput) - Typ und Laenge der Beschreibung, Prioritaet, Status, das
 * Uhrzeitmuster, die Form der Punkte und der Tags (normalizeTags liest jede
 * andere Form ohnehin als leere Liste). Hier bleibt, was das Schema nicht auf
 * jeder Eingabe sagt:
 * - der Typ des Titels: dahinter laeuft `title.trim()` auf dem Rohwert (Senke,
 *   nicht Route), und ein Titel, der nach dem Trimmen leer ist;
 * - die Kategorie gegen die Kategorien des Haushalts (eine Tabelle, keine
 *   Liste im Dokument);
 * - die Tagesfelder: `format: date` nimmt auch die Jahre 0000-0099 an, die
 *   `v.date` als Kalendertag abweist (sein UTC-Rundweg liest sie als 19xx);
 * - die Wiederholungsregel (das Schema kennt nur ihre Laenge).
 *
 * `currentRule` ist die gespeicherte Wiederholungsregel beim Aktualisieren. Kommt
 * sie unverändert zurück, entfällt ihre Prüfung: Sie steht bereits so in der
 * Datenbank, und der Validator kennt nur das Vokabular dieser Oberfläche. Eine
 * per CalDAV eingelesene Aufgabe (#617) trägt regelmäßig mehr - Präfix, WKST,
 * BYMONTHDAY - und ohne die Ausnahme scheiterte jede Änderung an einem anderen
 * Feld an einer Regel, die niemand angefasst hat (#756, Kalender-Gegenstück).
 */
function validateTaskInput(body: any, isCreate: boolean = true, currentRule: any = undefined) {
  const ruleUnchanged = !isCreate
    && body.recurrence_rule !== undefined
    && body.recurrence_rule === currentRule;
  // Die Form vor dem Inhalt: Eine Zahl als Titel lief sonst in `.trim()` auf
  // einen 500. Ein mitgeschickter Titel darf auch beim Aktualisieren nicht leer
  // sein; fehlt er, bleibt der alte.
  return v.collectErrors([
    v.textShape(body.title,       'title'),
    v.str(body.title,       'title',       { required: isCreate || typeof body.title === 'string' }),
    v.oneOf(body.category,  validTaskCategoryKeys(), 'category'),
    v.date(body.start_date, 'start_date'),
    v.date(body.due_date,   'due_date'),
    ruleUnchanged ? {} as { error: null } : v.rrule(body.recurrence_rule, 'recurrence_rule'),
  ]);
}

/**
 * When a routine was last done, and by whom (#1713): the newest entry of its
 * series that the reader may see. One lookup per routine; a household has few.
 * The turns already done or filed away are no routines to act on, and there is
 * one more of them each time: in the list they go without.
 */
function attachLastCompletion(rows: any[], reader: ReturnType<typeof taskReader>) {
  for (const row of rows) {
    if (!row.is_routine) continue;
    const [entry] = seriesHistory(db.get(), { reader, taskId: row.id, limit: 1 }) as any[];
    row.last_completion = entry
      ? { completed_at: entry.completed_at, person_name: entry.person_name, source: entry.source }
      : null;
  }
}

export function registerTaskReadRoutes(router: any) {
  // --------------------------------------------------------
  // GET /api/v1/tasks
  // Listet Top-Level-Aufgaben mit optionalen Filtern.
  // Query-Parameter: status, priority, assigned_to, category, archived
  // Response: { data: Task[] }  (jede Task enthält subtask_progress)
  // --------------------------------------------------------
  router.get('/', validateRequest(), (req: any, res: any) => {
    const { status, priority, assigned_to, category, tag, include_future, archived } = req.query;
    // A paired display reads the list under the wall rule (taskReader), the parent
    // rows and the three subtask subqueries alike; people under the task row rule.
    const reader = taskReader(req);

    let sql = `
    SELECT
      t.*,
      u.display_name AS assigned_name,
      u.avatar_color AS assigned_color,
      ${personAvatarUrlSql('u')} AS assigned_avatar,
      ${ASSIGNED_USERS_SQL},
      cu.display_name AS created_by_name,
      cu.avatar_color AS created_by_color,
      ${personAvatarUrlSql('cu')} AS created_by_avatar,
      -- Unteraufgaben tragen eine EIGENE Sichtbarkeit, und diese Liste hing nie
      -- an ihr: unter einer geteilten Elternaufgabe lief eine private
      -- Unteraufgabe samt Titel mit, und Zähler wie Fortschrittsbalken zählten
      -- sie mit. loadSubtasks() (Detailansicht) filtert seit jeher richtig -
      -- dieselbe Regel fehlte hier. Ohne den Filter zeigt die Zeile fremde
      -- private Titel und bietet Aktionen darauf an.
      (SELECT COUNT(*) FROM tasks s WHERE s.parent_task_id = t.id
         AND ${taskVisibleWhere(reader, 's')})                           AS subtask_total,
      (SELECT COUNT(*) FROM tasks s WHERE s.parent_task_id = t.id AND s.status = 'done'
         AND ${taskVisibleWhere(reader, 's')})                           AS subtask_done,
      (SELECT json_group_array(json_object('id', s.id, 'title', s.title, 'status', s.status))
         FROM (SELECT s.id, s.title, s.status FROM tasks s WHERE s.parent_task_id = t.id
                 AND ${taskVisibleWhere(reader, 's')}
               ORDER BY s.created_at ASC) s) AS subtasks
    FROM tasks t
    LEFT JOIN users u ON t.assigned_to = u.id
    LEFT JOIN users cu ON t.created_by = cu.id
    WHERE ${taskScopeWhere('t', { includeFuture: !!include_future, indexParent: false })}
  `;
    const params = [];

    // DER TAGESSCHLÜSSEL MUSS ALS ERSTER PARAMETER STEHEN: das Scope-Fragment
    // sitzt am Anfang der WHERE-Klausel, also vor jedem Filter unten. The viewer
    // binds by name (@me, the trailing bind object), so it takes no position here.
    if (taskScopeNeedsToday({ includeFuture: !!include_future })) params.push(todayInHouseholdZone());

    // Status, Priorität und Person nehmen mehrere Werte entgegen und verknüpfen
    // sie ODER (#671). Anders als bei den Tags unten ist das keine Geschmacks-
    // frage: eine Aufgabe trägt genau EINE Priorität, ein UND über zwei Werte
    // wäre also garantiert leer. Gemeldet wurde genau das - "medium und high
    // zugleich" ging nicht, weil jede Reihe nur einen Wert zuließ.
    // Zwischen den Gruppen bleibt es UND: jede Reihe engt weiter ein.
    // Ein einzelner Wert kommt weiterhin als String an (API-Token, Bookmarks).
    const asList = (v: any) => (v === undefined ? [] : [v].flat().filter((x) => x !== ''));

    // Archiv (#688): eine eigene Achse, kein Status. Ohne Zutun bleibt es
    // ausgeblendet - eine abgelegte Aufgabe soll sich wie gelöscht anfühlen und
    // nicht mit ihrem Status („offen") durch jede Liste wandern.
    //   ?archived=1     - zusätzlich zeigen (Kanban: die Ablage ist dort eine Spalte)
    //   ?archived=only  - nur das Archiv
    //   ?status=archived - für Bestandsclients und den Filterchip: das Archiv ist
    //                      dort ein Wert neben den Status. Es bleibt deshalb auch
    //                      ODER-verknüpft wie jeder andere Wert dieser Achse -
    //                      „offen und archiviert" muss beides zeigen, nicht den
    //                      Schnitt aus beidem.
    const rawStatuses  = asList(status);
    const statuses     = rawStatuses.filter((s) => s !== ARCHIVE_STATUS);
    const statusArchiv = rawStatuses.includes(ARCHIVE_STATUS);
    const archiveQuery = archived === 'only' ? 'only'
      : (archived === '1' || archived === 'true' ? 'include' : null);

    if (statuses.length && statusArchiv) {
      const statusList = sqlInList(statuses);
      sql += ` AND (t.status IN (${statusList.sql}) OR t.archived_at IS NOT NULL)`;
      params.push(statusList.param);
    } else {
      if (statuses.length) {
        const statusList = sqlInList(statuses);
        sql += ` AND t.status IN (${statusList.sql})`;
        params.push(statusList.param);
      }
      if (statusArchiv || archiveQuery === 'only') sql += ' AND t.archived_at IS NOT NULL';
      else if (!archiveQuery)                      sql += ' AND t.archived_at IS NULL';
    }

    const priorities = asList(priority);
    if (priorities.length) {
      const priorityList = sqlInList(priorities);
      sql += ` AND t.priority IN (${priorityList.sql})`;
      params.push(priorityList.param);
    }

    const assignees = asList(assigned_to).map(Number).filter(Number.isInteger);
    if (assignees.length) {
      const assigneeList = sqlInList(assignees);
      sql += ` AND EXISTS (SELECT 1 FROM task_assignments ta WHERE ta.task_id = t.id
                           AND ta.user_id IN (${assigneeList.sql}))`;
      params.push(assigneeList.param);
    }
    // MEHRERE KATEGORIEN, ODER-verknüpft - dieselbe Regel wie bei Status,
    // Priorität und Person (#671), und seit #814 dasselbe Fragment wie in der
    // Übersicht. Vorher band `?category=a&category=b` das Array von Express in
    // einen einzigen Platzhalter: der zweite Wert war nicht etwa unwirksam,
    // die Abfrage kam gar nicht mehr durch.
    const categories = normalizeCategoryFilter(category);
    const categoryFragment = taskCategoryWhere('t', categories);
    if (categoryFragment) { sql += ` AND ${categoryFragment}`; params.push(categoryParam(categories)); }
    // Tag-Filter ohne Rücksicht auf Groß-/Kleinschreibung: die Werte kommen von
    // fremden Servern, dort ist „Garten" und „garten" dasselbe Etikett.
    //
    // Mehrere Tags verbinden sich mit UND, nicht mit ODER: jeder weitere Filter
    // in dieser Leiste engt ein (Status UND Priorität UND Person), und ein Tag,
    // der die Liste plötzlich wachsen ließe, wäre in derselben Reihe ein Bruch.
    // Jedes `tag`-Vorkommen ist genau EIN Tag, nie eine kommaseparierte Liste.
    // Der frühere CSV-Komfort war ein Fehler: Express liefert bei einem einzigen
    // `?tag=` einen String statt eines Arrays, und "Haus, Hof" - ein Tag, den
    // CATEGORIES ausdrücklich erlaubt - zerfiel dabei in zwei, sodass die Suche
    // nach ihm garantiert leer ausging.
    const tagFilters = normalizeTags(tag === undefined ? [] : [tag].flat());
    for (const value of tagFilters) {
      sql += ' AND EXISTS (SELECT 1 FROM task_tags tt WHERE tt.task_id = t.id AND tt.tag_key = ?)';
      params.push(tagKey(value));
    }

    // Sichtbarkeit (#474): eigene + für alle sichtbare + zugewiesene-sichtbare;
    // for a paired display only what the whole household sees (the wall rule).
    sql += ` AND ${taskVisibleWhere(reader, 't')}`;

    sql += `
    ORDER BY
      CASE t.status WHEN 'done' THEN 1 ELSE 0 END,
      CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1
                      WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
      t.due_date ASC NULLS LAST,
      t.created_at DESC,
      -- Ties stand in creation order, whichever index the filters pick.
      t.id ASC
  `;

    const rows = db.get().prepare(sql).all(...params, { me: reader.userId }).map((task: any) => ({ ...task, subtasks: JSON.parse(task.subtasks || '[]') })).map(addAssignedUsers);
    attachLastCompletion(rows.filter((row: any) => row.status !== 'done' && !row.archived_at), reader);
    res.json({ data: attachReminderFlags(attachRotation(attachTags(attachDocumentCounts(rows, documentViewer(req)))), reader.userId) });
  });

  // --------------------------------------------------------
  // GET /api/v1/tasks/:id
  // Einzelne Aufgabe mit Subtasks.
  // Response: { data: Task & { subtasks: Task[] } }
  // --------------------------------------------------------
  router.get('/:id', validateRequest(), (req: any, res: any) => {
    // A paired display reads the task and its subtasks under the wall rule.
    const reader = taskReader(req);
    const task = db.get().prepare(`
    SELECT t.*, u.display_name AS assigned_name, u.avatar_color AS assigned_color,
      ${personAvatarUrlSql('u')} AS assigned_avatar, ${ASSIGNED_USERS_SQL},
      cu.display_name AS created_by_name, cu.avatar_color AS created_by_color,
      ${personAvatarUrlSql('cu')} AS created_by_avatar
    FROM tasks t
    LEFT JOIN users u ON t.assigned_to = u.id
    LEFT JOIN users cu ON t.created_by = cu.id
    WHERE t.id = ? AND t.parent_task_id IS NULL
      AND ${taskVisibleWhere(reader, 't')}
  `).get(pathId(req), { me: reader.userId });

    if (!task) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });

    addAssignedUsers(task);
    task.subtasks = loadSubtasks(task.id, reader);
    const viewer = documentViewer(req);
    attachDocumentCounts([task], viewer);
    // Die verknüpften Dokumente beim Namen, nicht nur gezählt (#733). Die
    // Detailansicht zeigte hier seit jeher eine Zeile „Dokumente" an, las dafür
    // aber ein Feld, das die API nie gefüllt hat - die Zeile war deshalb immer
    // leer, egal wie viele Dokumente an der Aufgabe hingen. Die Liste kommt aus
    // derselben Funktion wie GET /:id/documents, also mit derselben
    // Sichtbarkeitsprüfung - und ohne Dokumentenrecht `null` (#1358).
    task.documents = loadTaskDocuments(task.id, viewer);
    attachTags([task]);
    attachRotation([task]);
    attachLastCompletion([task], reader);
    res.json({ data: task });
  });
}

export function registerTaskCreateRoute(router: any) {
  // --------------------------------------------------------
  // POST /api/v1/tasks
  // Neue Aufgabe erstellen.
  // Body: { title, description?, category?, tags?, priority?, due_date?, due_time?,
  //         assigned_to?, parent_task_id? }
  // Response: { data: Task }
  // --------------------------------------------------------
  router.post('/', validateRequest(), (req: any, res: any) => {
    normalizeBlankTaskFields(req.body);
    const errors = validateTaskInput(req.body, true);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

    let {
      title,
      description     = null,
      category        = FALLBACK_CATEGORY,
      priority        = 'none',
      start_date      = null,
      due_date        = null,
      due_time        = null,
      parent_task_id  = null,
      is_recurring    = 0,
      recurrence_rule = null,
      recurrence_from_completion = 0,
      countdown       = 0,
    } = req.body;
    // A routine (#1713) fixes a few fields by itself.
    const isRoutine = !!req.body.is_routine;
    if (isRoutine) {
      const routine = routineFields({ parent_task_id, is_recurring, recurrence_rule, due_date }, todayInHouseholdZone());
      if (!routine.ok) return res.status(400).json(routine.refusal);
      ({ due_date, start_date } = savedTurn(routine.due_date, start_date, recurrence_rule, todayInHouseholdZone()));
    }
    // Ohne expliziten Wert greift der Haushalt-Standard (#578) — aber nur für
    // Hauptaufgaben: Subtasks sind Checklisten-Punkte der Elternaufgabe und
    // würden den Punktewert sonst vervielfachen. Eine ausdrückliche 0 bleibt 0.
    const points = req.body.points === undefined && !parent_task_id
      ? defaultTaskPoints()
      : clampPoints(req.body.points);
    const visibility = normalizeVisibility(req.body.visibility);

    // Status beim Anlegen (#807). Das Feld stand im Dialog nur im
    // Bearbeiten-Zweig, und hier lag der zweite Halt: validiert wurde ein
    // mitgeschickter Status schon immer, geschrieben nie - er fiel still weg.
    // Wer etwas notiert, das er laengst angefangen hat, brauchte deshalb zwei
    // Schritte.
    //
    // 'archived' faellt auf den Anfangsstatus zurueck, statt abzulegen: das
    // Archiv ist seit #688 eine eigene Achse (archived_at), und eine Aufgabe
    // anzulegen, um sie im selben Zug wegzuraeumen, ist kein Anlegen. PUT deutet
    // den Wert fuer Bestandsclients als "ablegen"; beim Anlegen gibt es nichts,
    // was abzulegen waere.
    //
    // `!req.body.status` statt `=== undefined`: das Schema (TaskCreateInput)
    // laesst `null` als "nicht angegeben" durch (`''` weist es seit #2810 ab).
    // Ein Client, der ein leeres Auswahlfeld mitschickt, haette den Wert damit
    // bis ins INSERT getragen - gegen eine NOT-NULL-Spalte mit CHECK, also als
    // 500 auf eine Eingabe, die die Pruefung eben noch akzeptiert hat.
    const status = (!req.body.status || req.body.status === ARCHIVE_STATUS)
      ? 'open'
      : req.body.status;

    // HIER STEHT ABSICHTLICH KEIN "LEERE SERIE"-GUARD, anders als im Kalender
    // (#960). Die Regel beschreibt bei einer Aufgabe nur den NACHFOLGER: die
    // Liste liest `due_date` direkt, und `spawnRecurrenceFollowup()` fragt die
    // Regel erst beim Abhaken. Eine Aufgabe am 15. mit "am Monatsletzten, endet
    // am 20." ist deshalb kein Fehlzustand, sondern eine gueltige endliche
    // Aufgabe, deren einziges Vorkommen sie selbst ist - der Guard wies genau
    // die ab. Im Kalender ist es umgekehrt: dort zeigt allein die Expansion,
    // eine leere Serie waere unsichtbar. Dieselbe Regel, zwei Bedeutungen.
    //
    // DAS FAELLIGKEITSDATUM SELBST BLEIBT STEHEN. Es auf das erste Vorkommen zu
    // ziehen war der Versuch, das DTSTART im CalDAV-Push eindeutig zu machen -
    // aber `due_date` haengt an Vorlauf, Erinnerung und Folgeinstanz, und jede
    // dieser Stellen rechnete danach auf einem Datum, das der Server hinterher
    // geaendert hat. Welcher Tag der erste ist, beantwortet die Expansion.
    const userIds  = parseAssignedTo(req.body.assigned_to);
    const firstUid = userIds[0] ?? null;
    // Zuweisen nur an Haushaltsmitglieder (#1207) - dieselbe Liste, die
    // `meta/options` anbietet. Eine neue Aufgabe hat noch keinen Stand.
    const strangers = assigneeStrangers(db.get(), userIds);
    if (strangers.length) return res.status(400).json({ error: nonMemberMessage(strangers), code: 400 });

    // Rotation (migration 277). Erst nach der Mitgliederpruefung der regulaeren
    // Zuweisung: fuer den Pool gilt dieselbe Liste, und der Fehler soll den
    // selben Weg nehmen wie bei assigned_to.
    const rotationIn = parseRotationInput(db.get(), req.body, {
      isRecurring: !!is_recurring, assignedUserIds: userIds,
    });
    if (!rotationIn.ok) return res.status(400).json({ error: rotationIn.error, code: 400 });

    // Sync-Ziel (#695). Unteraufgaben bekommen keines: sie gehören zu ihrer
    // Elternaufgabe, und als eigenständiges VTODO stünden sie gleichrangig
    // daneben. Ein mitgeschicktes Ziel wird dort still verworfen statt
    // abgewiesen - der Dialog bietet es gar nicht erst an, und ein 400 mitten im
    // Anlegen einer Checkliste wäre für den Aufrufer nicht nachvollziehbar.
    let syncTarget = null;
    // A routine is never sent out: a to-do with a due date would show in the
    // other app's calendar and turn overdue there (#1713).
    if (req.body.sync_target !== undefined && !parent_task_id && !isRoutine) {
      const resolved = resolveTaskSyncTarget(req.body.sync_target);
      if (!resolved.ok) return res.status(400).json({ error: resolved.error, code: 400 });
      syncTarget = resolved.target;
    }

    // Tiefe begrenzen: Subtasks dürfen keine eigenen Subtasks haben (max. 2 Ebenen)
    if (parent_task_id) {
      const parent = db.get().prepare('SELECT id, parent_task_id, locked, created_by, visibility FROM tasks WHERE id = ?')
        .get(parent_task_id);
      // Unsichtbar heisst hier dasselbe wie nicht vorhanden: sonst verriete 201
      // gegen 404 die Kennung, und der Punkt stuende in einer fremden Checkliste.
      // Der Grund (#1909): die Aufgabe, an die der Teilschritt sollte, wurde
      // inzwischen geloescht oder privat gestellt - die Leseansicht sagt das.
      if (!parent || !rowVisible(db.get(), 'tasks', parent, req.authUserId || req.session.userId))
        return res.status(404).json({ error: 'Parent task not found.', code: 404, reason: 'tasks_parent_not_found' });
      if (parent.parent_task_id)
        return res.status(400).json({ error: 'At most 2 levels of nesting are allowed.', code: 400 });
      // Einen Punkt an eine gesperrte Checkliste zu haengen aendert, was die
      // Aufgabe verlangt - der offensichtlichste Weg um die Sperre herum (#830).
      if (!mayEditTaskDefinition(parent, req)) return res.status(403).json(LOCKED_ERROR);
    }

    const taskId = withTx(db.get(), () => {
      const result = db.get().prepare(`
      INSERT INTO tasks
        (title, description, category, priority, status, start_date, due_date, due_time,
         assigned_to, created_by, parent_task_id, is_recurring, recurrence_rule,
         recurrence_from_completion, points, visibility, countdown, locked, is_routine)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        title.trim(), description, category, priority, status,
        start_date, due_date, due_time, firstUid, req.authUserId || req.session.userId, parent_task_id,
        is_recurring ? 1 : 0, recurrence_rule, recurrence_from_completion ? 1 : 0, points, visibility,
        countdown ? 1 : 0, req.body.locked ? 1 : 0, isRoutine ? 1 : 0
      );
      setAssignments(db.get(), result.lastInsertRowid, userIds);
      if (rotationIn.mode !== undefined || rotationIn.pool !== undefined) {
        setRotation(db.get(), result.lastInsertRowid, { mode: rotationIn.mode ?? null, pool: (rotationIn.pool ?? null) as any });
      }
      if (req.body.tags !== undefined) setTags(db.get(), result.lastInsertRowid, req.body.tags);
      if (syncTarget) {
        db.get().prepare(
          'UPDATE tasks SET target_caldav_account_id = ?, target_caldav_list_url = ? WHERE id = ?'
        ).run(syncTarget.accountId, syncTarget.listUrl, result.lastInsertRowid);
      }
      // EIN ANLEGEN MIT STATUS IST EIN STATUSWECHSEL - er faengt nur bei 'open'
      // an statt bei einem gespeicherten Wert. Er laeuft deshalb durch dieselben
      // Uebergangsfunktionen wie PUT und PATCH. Wuerde hier nur die Spalte
      // gefuellt, haetten Punktekonto und Verlauf zwei Buchhaltungen: dieselbe
      // erledigte Aufgabe zaehlte, je nachdem ob sie erledigt angelegt oder
      // erledigt abgehakt wurde.
      //
      // syncHousekeepingPaymentStatus steht bewusst nicht dabei: es aktualisiert
      // eine Zahlungszeile, die eine gerade erst angelegte Aufgabe noch nicht hat.
      if (status !== 'open') {
        const actingUserId = req.authUserId || req.session.userId;
        const newId = Number(result.lastInsertRowid);
        syncTaskRewards(db.get(), newId, 'open', status, actingUserId);
        syncTaskCompletion(db.get(), newId, 'open', status, actingUserId);
        // Erledigt angelegte Serie: die naechste Instanz gehoert dazu, genau wie
        // beim Abhaken. Ohne sie endete eine Serie in dem Moment, in dem sie
        // entsteht. Erbt sie ein Ziel (#1515), dann dasselbe, das `syncTarget`
        // unten ohnehin zum Sofortversuch macht.
        if (status === 'done') {
          spawnRecurrenceFollowup(db.get().prepare('SELECT * FROM tasks WHERE id = ?').get(newId));
        }
      }
      return result.lastInsertRowid;
    });

    const task = db.get().prepare(`
    SELECT t.*, u.display_name AS assigned_name, u.avatar_color AS assigned_color,
      ${personAvatarUrlSql('u')} AS assigned_avatar, ${ASSIGNED_USERS_SQL},
      cu.display_name AS created_by_name, cu.avatar_color AS created_by_color,
      ${personAvatarUrlSql('cu')} AS created_by_avatar
    FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id
    LEFT JOIN users cu ON t.created_by = cu.id
    WHERE t.id = ?
  `).get(taskId);

    addAssignedUsers(task);
    attachTags([task]);
    attachRotation([task]);
    res.status(201).json({ data: task });
    if (syncTarget) pushToCalDAV('Neue Aufgabe');
  });
}

/**
 * The dates an edited routine (#1713) is stored with. Another day than the
 * stored one becomes the turn it stands on today, and a start date sent with it
 * moves along. The stored day itself moves on after the write, with its
 * reminders and checklist; a done or archived turn is history and keeps its day.
 */
function resavedTurn(task: any, due: string, start: string | null, rule: string | null, startSent: boolean) {
  if (due === task.due_date || task.status === 'done' || task.archived_at) return { due_date: due, start_date: start };
  const turn = savedTurn(due, start, rule, todayInHouseholdZone());
  return startSent ? turn : { ...turn, start_date: start };
}

export function registerTaskUpdateRoute(router: any) {
  // --------------------------------------------------------
  // PUT /api/v1/tasks/:id
  // Aufgabe vollständig aktualisieren.
  // Body: { title, description?, category?, tags?, priority?, status?,
  //         due_date?, due_time?, assigned_to? }
  // Response: { data: Task & { next_due_date } }
  // tags fehlt → bleiben unangetastet; tags: [] → alle entfernt.
  // `next_due_date` (#1620) folgt derselben Regel wie in PATCH /:id/status
  // (nextDueDateAfter): gesetzt nur, wenn dieses Speichern eine Serie erledigt
  // hat und ein Vorkommen ansteht, das der Aufrufer sieht - sonst null.
  // --------------------------------------------------------
  router.put('/:id', validateRequest(), (req: any, res: any) => {
    const task = db.get().prepare('SELECT * FROM tasks WHERE id = ?').get(pathId(req));
    if (!task) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    // 404 statt 403: ob es die Aufgabe gibt, ist selbst schon eine Auskunft.
    if (!rowVisible(db.get(), 'tasks', task, req.authUserId || req.session.userId)) {
      return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    }

    normalizeBlankTaskFields(req.body);
    const errors = validateTaskInput(req.body, false, task.recurrence_rule);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

    let {
      title           = task.title,
      description     = task.description,
      category        = task.category,
      priority        = task.priority,
      start_date      = task.start_date,
      due_date        = task.due_date,
      due_time        = task.due_time,
      is_recurring    = task.is_recurring,
      recurrence_rule = task.recurrence_rule,
      recurrence_from_completion = task.recurrence_from_completion,
      // Nicht mitgeschickt heisst „nicht angefasst" (#647): ein PATCH aus einer
      // Liste oder ein Modul, das das Feld nicht kennt, darf eine gesetzte
      // Markierung nicht stillschweigend löschen.
      countdown       = task.countdown,
    } = req.body;

    const points = req.body.points !== undefined ? clampPoints(req.body.points) : task.points;
    const visibility = req.body.visibility !== undefined
      ? normalizeVisibility(req.body.visibility, task.visibility)
      : task.visibility;

    // A routine (#1713): the choice stays as stored when it is not sent, and
    // ends by itself when the repetition is taken away without naming it.
    const isRoutine = req.body.is_routine !== undefined
      ? !!req.body.is_routine
      : !!(task.is_routine && is_recurring && recurrence_rule);
    if (isRoutine) {
      const routine = routineFields({
        parent_task_id: task.parent_task_id, is_recurring, recurrence_rule, due_date,
        external_source: task.external_source,
      }, todayInHouseholdZone());
      if (!routine.ok) return res.status(400).json(routine.refusal);
      ({ due_date, start_date } = resavedTurn(task, routine.due_date, start_date, recurrence_rule, req.body.start_date !== undefined));
    }

    // `status: 'archived'` aus einem Bestandsclient legt ab, statt den Status zu
    // überschreiben (#688). Das Statusfeld selbst kennt den Wert nicht mehr.
    const archiveRequested = req.body.status === ARCHIVE_STATUS;
    const status = (req.body.status === undefined || archiveRequested)
      ? task.status
      : req.body.status;
    // Gegen den Stand NACH dieser Anfrage: wer im selben Zug die Wiederholung
    // abschaltet, fuehrt die Serie hier nicht mehr weiter.
    if (completesForeignSeries({ ...task, is_recurring, recurrence_rule, due_date, due_time }, status)) {
      return res.status(409).json(FOREIGN_SERIES_ERROR);
    }
    if (reopensSettledVisit(db.get(), task.id, task.status, status) && !isAdminRequest(req)) {
      return refuseAdmin(req, res);
    }

    // Primaerperson zuerst, dann in Eintragungsreihenfolge (#2569). Ohne
    // ORDER BY liefert der Primaerschluessel (task_id, user_id) nach user_id,
    // und ein PUT ohne `assigned_to` machte so die niedrigste ID zur
    // Primaerperson. Nicht mitgeschickt heisst nicht angefasst, wie bei Terminen.
    const assignedBefore: number[] = db.get().prepare(`
    SELECT user_id FROM task_assignments WHERE task_id = ?
    ORDER BY user_id IS NOT ?, rowid
  `).all(task.id, task.assigned_to).map((r: any) => r.user_id);
    const userIds  = req.body.assigned_to !== undefined
      ? parseAssignedTo(req.body.assigned_to)
      : assignedBefore;
    const firstUid = userIds[0] ?? null;
    // Neu nur Haushaltsmitglieder (#1207). Wer schon zugewiesen ist, bleibt
    // es - auch eine Haushaltskraft an einer aelteren Aufgabe.
    const strangers = assigneeStrangers(db.get(), userIds, assignedBefore);
    if (strangers.length) return res.status(400).json({ error: nonMemberMessage(strangers), code: 400 });

    // Rotation (migration 277). Der Pool darf nur, was auch die Aufgabe selbst duerfte
    // (#1207) - dieselbe Pruefung, dieselbe Fehlermeldung. Der Pool-Bestand
    // reist als existingRows mit: der Merge haelt Positionen und deaktivierte
    // Mitglieder durch Saves durch, die den Pool nicht anfassen (#1763).
    const rotationRows = rotationPoolRows(db.get(), task.id);
    const rotationIn = parseRotationInput(db.get(), req.body, {
      isRecurring: !!is_recurring, assignedUserIds: userIds, existingRows: rotationRows,
    });
    if (!rotationIn.ok) return res.status(400).json({ error: rotationIn.error, code: 400 });

    // Sperre der Aufgabe (#830). Nicht mitgeschickt heisst "nicht angefasst".
    const lockedRequested = req.body.locked !== undefined ? (req.body.locked ? 1 : 0) : null;
    const locked = lockedRequested ?? task.locked;

    // Vor dem Update festhalten: die Rückrichtung vergleicht damit, ob sich die
    // Tags wirklich geändert haben (#586).
    const tagsBefore = loadTags(db.get(), task.id);

    // Sync-Ziel nachträglich setzen oder zurücknehmen (#695). Nur solange die
    // Aufgabe noch lokal ist: ist sie erst hochgeladen, wäre das ein Umzug
    // zwischen Listen, und den gibt es bewusst nicht. Das Feld wird dann still
    // ignoriert statt abgewiesen - der Dialog zeigt es in diesem Zustand als
    // festen Wert, ein 400 träfe also niemanden, der es geändert hätte.
    let syncTarget: any;
    const targetEditable = task.external_source !== 'caldav';
    if (isRoutine) {
      // Turning a task into a routine drops a target it was still waiting for.
      if (task.target_caldav_account_id || task.target_caldav_list_url) syncTarget = null;
    } else if (req.body.sync_target !== undefined && targetEditable && !task.parent_task_id) {
      const resolved = resolveTaskSyncTarget(req.body.sync_target, task);
      if (!resolved.ok) return res.status(400).json({ error: resolved.error, code: 400 });
      syncTarget = resolved.target;
    }

    // GESPERRTE AUFGABE (#830): die Definition ist zu, die Interaktion nicht.
    //
    // Verglichen wird das AUFGELOESTE Ergebnis gegen den Bestand, nicht die
    // blosse Anwesenheit eines Feldes im Rumpf. Der Dialog schickt die ganze
    // Aufgabe zurueck, und "Feld mitgeschickt = Aenderungsversuch" wuerde
    // deshalb genau das abweisen, was offen bleiben soll: das Abhaken aus dem
    // Bearbeiten-Formular schickt Titel und Termin unveraendert mit.
    if (!mayEditTaskDefinition(task, req)) {
      const wanted = {
        title: title.trim(), description, category, priority,
        start_date, due_date, due_time,
        is_recurring: is_recurring ? 1 : 0, recurrence_rule,
        recurrence_from_completion: recurrence_from_completion ? 1 : 0,
        countdown: countdown ? 1 : 0, points, visibility,
        is_routine: isRoutine ? 1 : 0,
      };
      // Die Beschreibung auf BEIDEN Seiten so gelesen, wie normalizeBlankTaskFields
      // die gesendete liest (getrimmt, leer -> NULL). Ein alter Schreibweg liess
      // sie ungetrimmt in der Zeile; wer sie unveraendert zurueckschickt, aendert
      // nichts an der Definition und bekam bisher 200, nicht 403.
      const descriptionKey = (value: any) =>
        (typeof value === 'string' ? (value.trim() || null) : value);
      let touchesDefinition = Object.keys(wanted).some((k) => (k === 'description'
        ? !sameFieldValue(descriptionKey((wanted as any)[k]), descriptionKey(task[k]))
        : !sameFieldValue((wanted as any)[k], task[k])));

      if (req.body.tags !== undefined
          && tagsKey(normalizeTags(req.body.tags)) !== tagsKey(tagsBefore)) touchesDefinition = true;

      if (syncTarget !== undefined
          && (!sameFieldValue(syncTarget?.accountId ?? null, task.target_caldav_account_id)
           || !sameFieldValue(syncTarget?.listUrl   ?? null, task.target_caldav_list_url))) touchesDefinition = true;

      // Ablegen nimmt die Aufgabe allen aus der Ansicht - das ist eine
      // Aenderung an ihr, kein Umgang mit ihr.
      if (archiveRequested && !task.archived_at) touchesDefinition = true;

      // Die Sperre selbst zu loesen ist der erste Zug, den jemand versuchen
      // wuerde, der sie umgehen will.
      if (lockedRequested !== null && lockedRequested !== task.locked) touchesDefinition = true;

      // Rotation ist Definition (#830): Modus und Ablieferungsreihenfolge sind
      // genau das, was ein Kind sonst ueber die Sperre hebt - dieselbe
      // Vergleichsart wie bei Punkten und Faelligkeit: das aufgeloeste
      // Ergebnis gegen den Bestand, nicht die blosse Anwesenheit des Feldes.
      // Der gemergte Pool zaehlt: ein Dialog, der den Pool nur mitschickt,
      // bleibt mit dem Bestand identisch und toucht nichts.
      const modeAfter = rotationIn.mode !== undefined ? rotationIn.mode : task.rotation_mode;
      const storedPool = rotationRows.map((r: any) => r.user_id).join(',');
      const poolAfter = rotationIn.pool !== undefined ? rotationIn.pool!.join(',') : storedPool;
      if (modeAfter !== task.rotation_mode) touchesDefinition = true;
      if (poolAfter !== storedPool) touchesDefinition = true;

      // Die EIGENE Zuweisung ist Interaktion - eine offene Aufgabe an sich zu
      // nehmen oder wieder abzugeben. Die FREMDE ist Definition: sonst schoebe
      // ein Kind die Aufgabe einfach seinem Geschwister zu, und die Sperre
      // haette den Fall nicht gehalten, um den es hier geht.
      const me = req.authUserId || req.session.userId;
      const othersBefore = assignedBefore.filter((id) => id !== me);
      const othersAfter  = userIds.filter((id) => id !== me);
      if (othersBefore.length !== othersAfter.length
          || othersBefore.some((id) => !othersAfter.includes(id))) touchesDefinition = true;

      if (touchesDefinition) return res.status(403).json(LOCKED_ERROR);
    }

    // Wie in PATCH umfasst die Transaktion auch die Serien-Bewegung: eine
    // gespeicherte Aufgabe ohne die Folgeinstanz, die zu ihr gehört, wäre
    // derselbe stille Serienabbruch, den dieser Weg gerade erst verloren hat.
    let pending = false;
    let undone  = 0;
    let spawned = false;
    let nextDueDate = null;
    let remindersRemovedOthers = 0;
    let remindersRemovedOwn: Array<{ remind_at: string; sent: boolean }> = [];
    let updated: any;
    withTx(db.get(), () => {
      const source = followupSource(task);
      // DAS DATUM GEHT, DIE ERINNERUNGEN GEHEN MIT (#2705, Trigger
      // trg_reminders_tasks_due_cleared, Migration 292). Gezaehlt wird vorher,
      // wie viele davon ANDEREN gehoeren: „Rueckgaengig" kann nur die eigene
      // zurueckholen, und die Oberflaeche sagt es, wenn mehr gegangen ist.
      // Nur sichtbare zaehlen (`dismissed = 0`, wie `GET /reminders` fuer die
      // eigene Seite): eine weggeklickte Erinnerung hat niemand vermisst.
      if (task.due_date && !due_date) {
        remindersRemovedOthers = db.get().prepare(`
          SELECT COUNT(*) AS n FROM reminders
          WHERE entity_type = 'task' AND entity_id = ? AND created_by != ? AND dismissed = 0
        `).get(task.id, req.authUserId || req.session.userId).n;
        // Die EIGENEN nennt die Antwort einzeln, mit dem Stand JETZT: die
        // Leseansicht kennt nur eine (GET /reminders liefert die juengste),
        // PUT /reminders legt bis zu fuenf an. „Rueckgaengig" holt so die ganze
        // Menge zurueck, und eine schon gemeldete meldet sich nicht noch einmal.
        remindersRemovedOwn = db.get().prepare(`
          SELECT remind_at, pushed_at FROM reminders
          WHERE entity_type = 'task' AND entity_id = ? AND created_by = ? AND dismissed = 0
          ORDER BY remind_at, id
        `).all(task.id, req.authUserId || req.session.userId)
          .map((r: any) => ({ remind_at: r.remind_at, sent: r.pushed_at != null }));
      }
      db.get().prepare(`
      UPDATE tasks SET
        title = ?, description = ?, category = ?, priority = ?,
        status = ?, start_date = ?, due_date = ?, due_time = ?, assigned_to = ?,
        is_recurring = ?, recurrence_rule = ?, recurrence_from_completion = ?,
        points = ?, visibility = ?, countdown = ?, locked = ?, is_routine = ?,
        sort_order = CASE WHEN category = ? THEN sort_order ELSE NULL END
      WHERE id = ?
    `).run(title.trim(), description, category, priority,
             status, start_date, due_date, due_time, firstUid,
             is_recurring ? 1 : 0, recurrence_rule, recurrence_from_completion ? 1 : 0,
             points, visibility, countdown ? 1 : 0, locked, isRoutine ? 1 : 0,
             // Der Rang gilt in der alten Nachbarschaft, nicht in der neuen: die
             // Aufgabe landete sonst an einem beliebigen Platz einer Liste, die
             // jemand anderes geordnet hat, meist gleichauf mit der, die diese
             // Zahl schon traegt. Auf NULL zurueck steht sie dort, wo jede neue
             // Aufgabe steht (wie im Einkauf, shopping.js).
             category,
             pathId(req));
      setAssignments(db.get(), task.id, userIds);
      // Rotation nur bei ausdruecklichem Feld schreiben (#647: nicht
      // mitgeschickt heisst nicht angefasst); null loescht Modus und Pool.
      if (rotationIn.mode !== undefined || rotationIn.pool !== undefined) {
        // Nicht mitgeschicktes Feld heisst "behalten" (#647): ein Dialog, der
        // nur den Pool tauscht, darf den Modus nicht loeschen - und ein
        // Moduswechsel beginnt die Runde neu (beide Zeiger-Felder auf null).
        // Ein reiner Pool-Tausch laesst die Zeiger dagegen stehen: die
        // Positionen werden neu zugeteilt und der Zeiger laeuft auf der
        // Position weiter, auf der er steht (#1763, offene Frage zwei).
        const mode = rotationIn.mode !== undefined ? rotationIn.mode : task.rotation_mode;
        const sameMode = mode === task.rotation_mode;
        setRotation(db.get(), task.id, {
          mode,
          pool: (rotationIn.pool ?? null) as any,
          lastUser: sameMode ? task.rotation_last_user : null,
          lastPosition: sameMode ? task.rotation_last_position : null,
        });
      }
      if (req.body.tags !== undefined) setTags(db.get(), task.id, req.body.tags);
      if (syncTarget !== undefined) {
        db.get().prepare(
          'UPDATE tasks SET target_caldav_account_id = ?, target_caldav_list_url = ? WHERE id = ?'
        ).run(syncTarget?.accountId ?? null, syncTarget?.listUrl ?? null, task.id);
      }
      if (archiveRequested && !task.archived_at) setArchived(task.id, true);
      syncHousekeepingPaymentStatus(db.get(), pathId(req), status);
      // Punkte erst nach setAssignments: die Zuständigen werden daraus abgeleitet.
      syncTaskRewards(db.get(), task.id, task.status, status, req.authUserId || req.session.userId);
      // Derselbe Übergang, ein zweiter Vorgang: der Verlauf hält fest, DASS
      // abgehakt wurde (#791). Bewusst neben der Punktevergabe statt in ihr -
      // Punkte gehen an die Zuständigen und nur bei eingeschaltetem Modul, ein
      // Verlaufseintrag gilt für jede Aufgabe und nennt die handelnde Person.
      syncTaskCompletion(db.get(), task.id, task.status, status, req.authUserId || req.session.userId);

      // Auch über das Bearbeiten-Formular lässt sich ein Abhaken zurücknehmen -
      // die Folgeinstanz muss dann genauso verschwinden wie beim Klick auf die
      // Checkbox (#650).
      if (task.status === 'done' && status !== 'done') {
        undone = discardRecurrenceFollowup(task.id, source);
      }

      if (isRoutine) moveRoutinesOn(db.get(), todayInHouseholdZone(), new Date(), task.id);

      // Nur was die Schreibarbeit unten braucht, liegt in der Transaktion: die
      // frische Zeile und ihre Tags (der Feldvergleich kennt tags_key). Das
      // Ausschmücken für die Antwort wartet draußen, damit die Schreibsperre
      // nicht über Lesearbeit gehalten wird.
      updated = db.get().prepare(`
      SELECT t.*, u.display_name AS assigned_name, u.avatar_color AS assigned_color,
        ${personAvatarUrlSql('u')} AS assigned_avatar, ${ASSIGNED_USERS_SQL},
        cu.display_name AS created_by_name, cu.avatar_color AS created_by_color,
        ${personAvatarUrlSql('cu')} AS created_by_avatar
      FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id
      LEFT JOIN users cu ON t.created_by = cu.id
      WHERE t.id = ?
    `).get(pathId(req));
      attachTags([updated]);
      attachRotation([updated]);

      // Änderung an einer gespiegelten Aufgabe auf dem CalDAV-Server nachziehen (#617).
      // Die Tags reisen als kanonischer Schlüssel mit, weil sie in einer eigenen
      // Tabelle liegen und der Feldvergleich nur die Zeile selbst sieht (#586).
      pending = markTodoOutbound(
        'tasks',
        { ...task,    tags_key: tagsKey(tagsBefore) },
        { ...updated, tags_key: tagsKey(updated.tags) },
      );

      // Das Status-Dropdown im Bearbeiten-Formular hakt genauso ab wie die Checkbox -
      // also muss es die Serie genauso weiterschreiben. Grundlage ist die frisch
      // gelesene Zeile, damit im selben Zug geänderte Regel/Fälligkeit schon zählen.
      if (status === 'done' && task.status !== 'done') spawned = spawnRecurrenceFollowup(updated);
      // Und es sagt genauso, wann es weitergeht (#1620): dieselbe Regel wie in
      // PATCH /:id/status, ueber denselben Helfer.
      nextDueDate = nextDueDateAfter(req, task.id, task.status, status);
    });

    addAssignedUsers(updated);
    updated.subtasks = loadSubtasks(updated.id, taskReader(req));
    updated.next_due_date = nextDueDate;
    updated.reminders_removed_others = remindersRemovedOthers;
    updated.reminders_removed_own = remindersRemovedOwn;

    res.json({ data: updated });

    if (pending || undone || syncTarget || spawned) pushToCalDAV('Änderung');
  });
}

export function registerTaskDeleteRoute(router: any) {
  // --------------------------------------------------------
  // DELETE /api/v1/tasks/:id
  // Aufgabe löschen (Subtasks werden per CASCADE mitgelöscht).
  // Response: { ok: true }
  // --------------------------------------------------------
  router.delete('/:id', validateRequest(), (req: any, res: any) => {
    // Vor dem DELETE vormerken (#617): danach sind UID und Objekt-URL weg. Die
    // per CASCADE mitgelöschten Unteraufgaben gehören dazu - eine gespiegelte
    // Aufgabe kann lokal welche bekommen haben, und die stammen dann selbst aus
    // keiner Liste, aber der Fall kostet nichts.
    const victim = db.get().prepare('SELECT * FROM tasks WHERE id = ?').get(pathId(req));
    if (!victim) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    // 404 statt 403: ob es die Aufgabe gibt, ist selbst schon eine Auskunft.
    if (!rowVisible(db.get(), 'tasks', victim, req.authUserId || req.session.userId)) {
      return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    }
    // Loeschen ist der endgueltigste Eingriff in die Definition (#830).
    if (!mayEditTaskDefinition(victim, req)) return res.status(403).json(LOCKED_ERROR);
    // Unteraufgaben gehen mit (CASCADE): eine, die diese Person einzeln nicht
    // loeschen darf, haelt auch die Hauptaufgabe. Eine verborgene haelt sie
    // nicht, die Absage verriete sie: sie bleibt als eigene Aufgabe stehen.
    const { seen, hidden } = subtasksOf(db.get(), victim, req.authUserId || req.session.userId);
    if (seen.some((sub: any) => !mayEditTaskDefinition(sub, req))) return res.status(403).json(LOCKED_ERROR);

    const queued = withTx(db.get(), () => {
      detachSubtasks(db.get(), victim, hidden);
      const doomed = [victim, ...seen].filter((row: any) => row.external_source === 'caldav');
      const count = doomed.reduce((n: number, row: any) => n + (queueTodoDeletion('tasks', row) ? 1 : 0), 0);
      db.get().prepare('DELETE FROM tasks WHERE id = ?').run(victim.id);
      return count;
    });
    res.json({ ok: true });

    if (queued) pushToCalDAV('Löschung');
  });
}
