/**
 * Module: Tasks (core)
 * Purpose: helpers that two or more parts use: path ids, the CalDAV push, task
 *          loading and decoration, assignments, locks and input checks.
 */

import { createLogger } from '../../logger.js';
import { visibleWhere } from '../../authorize/index.ts';
import * as db from '../../db.js';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { flushOutbound, continuesForeignSeries } from '../../services/caldav-todo-outbound.js';
import { taskVisibleWhere } from '../../authorize/index.ts';
import type { TaskReader } from '../../authorize/index.ts';
import { isAdminRequest } from '../../middleware/require-admin.js';
import { todayKey } from '../../utils/timezone.js';
import { ARCHIVE_STATUS, TASK_MAX_POINTS as MAX_POINTS } from '../../services/task-fields.js';
import {
  categoryParam,
  normalizeCategoryFilter,
  taskCategoryWhere,
  taskScopeNeedsToday,
  taskScopeWhere,
} from '../../services/task-scope.js';
import { taskIdsFromLists } from '../../services/task-synced-list.ts';
import { normalizeTags, tagKey } from '../../utils/task-tags.js';

export const log = createLogger('Tasks');

/**
 * Ausgehende Arbeit an einem CalDAV-Spiegel anstoßen (#617). Bewusst nach der
 * Antwort und ohne await: der Server-Aufruf darf die Antwort weder verzögern
 * noch scheitern lassen. Schlägt er fehl, bleibt die Vormerkung liegen und der
 * nächste Sync-Lauf holt sie nach.
 */
export function pushToCalDAV(what: string) {
  flushOutbound().catch((err) => log.warn(`${what} vorgemerkt, Sofortversuch fehlgeschlagen:`, err.message));
}

/**
 * Die Kennung im Pfad (`id` der Aufgabe, `commentId` des Kommentars): das
 * Schema laesst nur Dezimalziffern durch, mit Vorzeichen und ohne Untergrenze
 * (`idParam()`, #2810). `0`, `-1` und `-0` erreichen deshalb den Handler und
 * finden keine Zeile (404), eine fuehrende Null liest sich als dieselbe Zahl.
 * @param {any} req
 * @param {string} [name]
 */
export function pathId(req: any, name: string = 'id') {
  return Number(req.params[name]);
}

/** Zeitstempel im Format der übrigen Spalten (UTC, sekundengenau). */
export function nowStamp() {
  return new Date().toISOString().slice(0, 19) + 'Z';
}

/**
 * Eine Aufgabe ablegen oder zurückholen (#688). Rührt den Status nicht an: was
 * erledigt war, bleibt erledigt, was offen war, bleibt offen.
 * Rückgabe: der neue archived_at-Wert (null = zurückgeholt).
 */
export function setArchived(taskId: number | bigint, archived: boolean) {
  const value = archived ? nowStamp() : null;
  db.get().prepare('UPDATE tasks SET archived_at = ? WHERE id = ?').run(value, taskId);
  return value;
}

/** Verwaltbare Kategorien aus der DB (nach sort_order). */
export function loadTaskCategories() {
  return db.get().prepare(
    'SELECT key, name, label_key, sort_order FROM task_categories ORDER BY sort_order ASC, key ASC'
  ).all();
}

/**
 * Der heutige Tag in der Zone des Haushalts (YYYY-MM-DD).
 *
 * Wichtig für die Serienrechnung (#658): "an dem Tag, an dem ich sie erledigt
 * habe" ist eine Wanduhr-Aussage. Wer um 00:30 in Berlin abhakt, hat es am
 * neuen Tag getan, auch wenn in UTC noch der Vortag läuft - eine wöchentliche
 * Aufgabe wäre sonst sechs statt sieben Tage später fällig. Dieselbe Zone
 * begrenzt auch das Aufholen der fälligkeitsverankerten Serien, damit die
 * Folgeinstanz nicht in einem Zeitzonen-Saum als überfällig entsteht;
 * `due_date` ist ohnehin ein reiner Wanduhr-Wert (siehe utils/timezone.js).
 */
export function todayInHouseholdZone() {
  return todayKey(db.get());
}

/**
 * The WHERE clause of GET /api/v1/tasks (alias `t`), without `WHERE`. The list
 * and the statistics counts (#1753) both read it, so they cannot drift apart.
 * The positional `params` go first, then `{ me: reader.userId }`.
 */
export function taskListWhere(reader: TaskReader, query: any) {
  const { status, priority, assigned_to, category, tag, synced_list, include_future, archived } = query;
  let sql = taskScopeWhere('t', { includeFuture: !!include_future, indexParent: false });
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

  // The reminder list a task comes from (#3800), several values OR-ed. The match runs
  // before this query (services/task-synced-list.ts): it compares addresses, SQL cannot.
  const listIds = asList(synced_list).map(Number).filter(Number.isInteger);
  if (listIds.length) {
    const fromLists = sqlInList(taskIdsFromLists(db.get(), reader, listIds));
    sql += ` AND t.id IN (${fromLists.sql})`;
    params.push(fromLists.param);
  }

  // Sichtbarkeit (#474): eigene + für alle sichtbare + zugewiesene-sichtbare;
  // for a paired display only what the whole household sees (the wall rule).
  sql += ` AND ${taskVisibleWhere(reader, 't')}`;
  return { sql, params };
}

/** Punktewert einer Aufgabe auf eine nichtnegative Ganzzahl normalisieren. */
export function clampPoints(val: any) {
  const n = Math.trunc(Number(val));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, MAX_POINTS);
}

/**
 * Haushaltweiter Standard-Punktwert für neue Aufgaben (#578). 0 = kein Standard.
 * Liegt in sync_config, damit die Einstellung im selben Speicher wie die
 * übrigen Haushalt-Präferenzen liegt (siehe server/routes/preferences.js).
 */
export function defaultTaskPoints() {
  const row = db.get().prepare("SELECT value FROM sync_config WHERE key = 'tasks_default_points'").get();
  return clampPoints(row?.value);
}

export function setAssignments(d: ReturnType<typeof db.get>, taskId: number | bigint, userIds: any[]) {
  // Unchanged people keep their rows, so that no other page reloads (#3981). In a
  // new order all are written again: the readers sort by rowid (#2569).
  const before = (d.prepare('SELECT user_id FROM task_assignments WHERE task_id = ? ORDER BY rowid').all(taskId) as { user_id: number }[])
    .map((row) => row.user_id);
  const wanted = [...new Set(userIds.map(Number))];
  if (before.length === wanted.length && before.every((id, i) => id === wanted[i])) return;
  d.prepare('DELETE FROM task_assignments WHERE task_id = ?').run(taskId);
  const ins = d.prepare('INSERT OR IGNORE INTO task_assignments (task_id, user_id) VALUES (?, ?)');
  for (const uid of wanted) ins.run(taskId, uid);
}

export function syncHousekeepingPaymentStatus(d: ReturnType<typeof db.get>, taskId: number | bigint, status: string) {
  const table = d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'housekeeping_work_sessions'").get();
  if (!table) return;
  d.prepare(`
    UPDATE housekeeping_work_sessions
    SET paid_at = CASE
      WHEN ? = 'done' THEN COALESCE(paid_at, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      ELSE NULL
    END
    WHERE payment_task_id = ?
  `).run(status, taskId);
}

// Ein bezahlter Besuch der Haushaltshilfe ist abgerechnet: aendern, loeschen
// oder erneut bezahlen darf ihn nur ein Admin (GHSA-4p5w-5346-8598,
// `assertMayTouchSettled` in routes/housekeeping/visits.ts). Die Zahlungsaufgabe ist
// ein zweiter Weg an dieselbe Zeile: verlaesst sie 'done', setzt
// syncHousekeepingPaymentStatus den Besuch auf unbezahlt, und danach sind
// Aendern und Loeschen wieder Mitgliedssache. Deshalb gilt hier dieselbe Grenze.
export function reopensSettledVisit(d: ReturnType<typeof db.get>, taskId: number | bigint, fromStatus: string, toStatus: string) {
  if (fromStatus !== 'done' || toStatus === 'done') return false;
  const table = d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'housekeeping_work_sessions'").get();
  if (!table) return false;
  return !!d.prepare(
    'SELECT 1 FROM housekeeping_work_sessions WHERE payment_task_id = ? AND paid_at IS NOT NULL'
  ).get(taskId);
}

/**
 * A connected AI app (#4197) never gets the module housekeeping, whatever its
 * person may do. The payment task of a visit is a way there: writing its status
 * marks the visit as paid or as open again (syncHousekeepingPaymentStatus), and
 * the app has no tool to take that back. So it may not write a status that
 * would move the payment. Refused also when the status stays and only the visit
 * would follow it. Asked before anything is written; members and API tokens keep
 * their way.
 */
export const VISIT_PAYMENT_ERROR = {
  error: 'This task pays a visit of the household help. A connected app cannot change its status; do it in Yuvomi.',
  code: 403,
  reason: 'cross_module_access',
};

export function movesVisitPayment(d: ReturnType<typeof db.get>, req: any, taskId: number | bigint, fromStatus: string, toStatus: string) {
  if (!req.authConnection) return false;
  return !!d.prepare(`
    SELECT 1 FROM housekeeping_work_sessions
     WHERE payment_task_id = ? AND (? = 1 OR (paid_at IS NOT NULL) <> ?)
  `).get(taskId, fromStatus === toStatus ? 0 : 1, toStatus === 'done' ? 1 : 0);
}

/** Alle Subtasks einer Aufgabe laden (eine Ebene tief). */
// Who may see a task is asked of server/authorize: rowVisible(db, 'tasks', row, me)
// for a loaded row, the same rule every read query applies. The write routes below
// ask it before they act (#748/#769: PUT and DELETE used to load the row by id and
// work on it - a foreign private task could be changed or deleted by its id). The
// reasoning stands at rowVisible's rule, authorize/rows/assignees.ts.

/**
 * Die Aufgabe, deren Sperre hier gilt - sie selbst, ihre Elternaufgabe, oder
 * null, wenn nichts gesperrt ist (#830).
 *
 * Eine Unteraufgabe erbt die Sperre ihrer Elternaufgabe. Sie ist ein
 * Checklistenpunkt und damit Teil derselben Anweisung: waeren die Punkte frei
 * aenderbar, waere die Sperre der Elternaufgabe wertlos, weil sich "vor dem
 * Abendessen" einfach eine Ebene tiefer umschreiben liesse.
 */
function lockingTask(task: any) {
  if (!task) return null;
  if (task.locked) return task;
  if (!task.parent_task_id) return null;
  const parent = db.get().prepare('SELECT id, locked, created_by FROM tasks WHERE id = ?')
    .get(task.parent_task_id);
  return parent && parent.locked ? parent : null;
}

/**
 * Darf diese Person die DEFINITION der Aufgabe aendern oder sie loeschen? (#830)
 *
 * Gesperrt heisst nicht unsichtbar und nicht unantastbar: Ansehen, Abhaken,
 * Kommentieren, die eigene Erinnerung und die eigene Zuweisung bleiben fuer
 * alle offen. Zu ist nur, was die Aufgabe zu dem macht, was sie ist.
 *
 * Berechtigt sind Ersteller:in und Admins - bewusst NICHT abgeleitet aus
 * `family_role`: die Rolle sagt, wer jemand ist, nicht was er darf, und
 * "Elternteil" ist dort kein einzelner Wert. Siehe Migration v155.
 */
export function mayEditTaskDefinition(task: any, req: any) {
  const lock = lockingTask(task);
  if (!lock) return true;
  if (isAdminRequest(req)) return true;
  return lock.created_by === (req.authUserId || req.session?.userId);
}

export const LOCKED_ERROR = { error: 'This task is locked; only its creator and administrators can change it.', code: 403, reason: 'task_locked' };

/**
 * Abhaken einer Serie, deren Regel eine andere App fuehrt (#2506, #2515).
 *
 * iOS Erinnerungen und Tasks.org beenden eine Serie, sobald ihr Master
 * COMPLETED traegt - sie selbst ruecken beim Abhaken nur das naechste
 * Vorkommen nach. Eine Regel, die Yuvomi abbilden kann, liest der Inbound als
 * Serie ein, und das Abhaken folgt dann der besitzenden App
 * (`handOverForeignSeries`). Gesperrt bleibt nur, was Yuvomi nicht
 * weiterfuehrt (`continuesForeignSeries`): eine Regel ausserhalb der
 * Teilmenge, eine hier abgeschaltete Wiederholung, eine Serie ohne
 * Faelligkeit. 409 statt 403: es fehlt kein Recht, die Aufgabe steht nur
 * woanders unter Verwaltung. Gilt fuer jeden Uebergang nach 'done', auch am
 * Wandtablett; alles andere (in Arbeit, Ablage, Bearbeiten) bleibt erlaubt.
 */
export const FOREIGN_SERIES_ERROR = {
  error: 'This task repeats in another app; tick it off there so the series continues.',
  code: 409,
  reason: 'task_foreign_series',
};

export function completesForeignSeries(task: any, nextStatus: string) {
  return nextStatus === 'done' && task.status !== 'done' && Boolean(task.external_rrule)
    && !continuesForeignSeries(task);
}

/**
 * Aufgaben-IDs, deren Definition diese Person anfassen darf - fuer die
 * Sammeloperationen, die nicht eine Aufgabe meinen, sondern viele (#830).
 *
 * Eine gesperrte Aufgabe wird dort UEBERSPRUNGEN statt den ganzen Aufruf
 * abzuweisen: ein Tag ueber 40 Aufgaben umzubenennen, von denen eine gesperrt
 * ist, soll die anderen 39 nicht blockieren. Was wegfiel, steht in der Antwort.
 */
export function editableTaskIds(ids: any[], req: any) {
  if (!ids.length) return ids;
  const idList = sqlInList(ids);
  const rows = db.get().prepare(
    `SELECT id, locked, created_by, parent_task_id FROM tasks WHERE id IN (${idList.sql})`
  ).all(idList.param);
  const byId = new Map(rows.map((r: any) => [r.id, r]));
  return ids.filter((id) => {
    const row = byId.get(id);
    return row ? mayEditTaskDefinition(row, req) : true;
  });
}

/** Aus einer Liste von IDs die, die `me` sehen darf. */
export function visibleTaskIds(ids: any[], me: number) {
  if (!ids.length) return [];
  const idList = sqlInList(ids);
  return db.get().prepare(`
    SELECT t.id AS id FROM tasks t
    WHERE t.id IN (${idList.sql})
      AND ${visibleWhere('tasks', 't', '@me')}
  `).all(idList.param, { me }).map((r: any) => r.id);
}

// --------------------------------------------------------
// Verknüpfte Dokumente (#503)
// Dokumente aus dem Dokumente-Modul können optional mit einer Aufgabe
// verbunden werden. Die Sichtbarkeit spiegelt documents.js: sichtbar ist ein
// Dokument nur für Ersteller:in, bei visibility='family' oder über einen
// expliziten Freigabe-Eintrag (family_document_access).
// --------------------------------------------------------

// Sichtbarkeits-Fragment für ein Dokument (Alias `d`, benannter Bind @me).
export const DOC_VISIBLE_SQL = visibleWhere('documents', 'd', '@me');

/**
 * Die Aufgabe, wenn dieser Leser sie sieht (taskReader: a paired display under the
 * wall rule, people under the task row rule), sonst undefined.
 * @param {unknown} id @param {import('../../authorize/index.ts').TaskReader} reader
 */
export function findReadableTask(id: number, reader: TaskReader) {
  return db.get().prepare(`
    SELECT t.id, t.locked, t.created_by, t.parent_task_id FROM tasks t
    WHERE t.id = ? AND ${taskVisibleWhere(reader, 't')}
  `).get(id, { me: reader.userId });
}

/** Aufgabe nur zurückgeben, wenn sie für die betrachtende Person sichtbar ist. */
export function findVisibleTask(id: number, me: number) {
  return findReadableTask(id, { userId: me, wall: false });
}

/**
 * Für die Person sichtbare, mit der Aufgabe verknüpfte Dokumente. Ohne
 * Leserecht auf das Dokumente-Modul `null` (#1358): die Aufgabe sagt dann
 * weder Namen noch IDs noch, wie viele es sind.
 */
export function loadTaskDocuments(taskId: number, viewer: any) {
  if (!viewer?.readsDocuments) return null;
  const me = viewer.userId;
  return db.get().prepare(`
    SELECT d.id, d.name, d.category, d.original_name, d.mime_type, d.file_size,
           d.storage_backend, td.created_at AS linked_at
    FROM task_documents td
    JOIN family_documents d ON d.id = td.document_id
    WHERE td.task_id = @taskId AND d.status != 'archived' AND ${DOC_VISIBLE_SQL}
    ORDER BY d.name COLLATE NOCASE ASC
  `).all({ taskId, me });
}
