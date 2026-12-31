/**
 * Module: Tasks (recurrence)
 * Purpose: the follow-up of a recurring task: find, discard and spawn it,
 *          and carry subtasks and reminders over.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { nextDueAfterCompletion } from '../../services/recurrence.js';
import { seriesOfTask } from '../../services/rewards.js';
import { pickRotationTarget, carryRotation } from '../../services/task-rotation.js';
import { syncTaskCompletion } from '../../services/task-completions.js';
import {
  queueTodoDeletion,
  recurrenceFollowupTarget,
  handOverForeignSeries,
  holdsForeignMaster,
  takeBackForeignSeries,
} from '../../services/caldav-todo-outbound.js';
import { taskReader, taskRowVisible } from '../../authorize/index.ts';
import { daysBetweenDateKeys, householdTimeZone, todayKey } from '../../utils/timezone.js';
import { countsFromCompletion, currentTurn, shiftRemindAt } from '../../services/routines.ts';
import { loadTags, setTags } from '../../utils/task-tags.js';
import {
  todayInHouseholdZone,
  setAssignments,
} from './core.ts';

/**
 * Die Folgeinstanz, die beim Erledigen dieser Aufgabe entstanden ist (#650) -
 * oder null. Es gibt höchstens eine: der Spawn legt nur an, wenn hier nichts
 * steht.
 *
 * `parent_task_id IS NULL` ist keine Beschleunigung, sondern die Bedingung
 * selbst: `recurrence_origin_id` trägt seit #742 zwei Bedeutungen. An einer
 * Wurzelaufgabe heißt es "ich bin der nächste Durchlauf von X", an einer
 * Unteraufgabe nur "ich bin die Kopie von Y in diesem Durchlauf". Ohne die
 * Einschränkung fand das Enthaken einer Unteraufgabe der erledigten Instanz
 * deren Kopie im neuen Durchlauf, hielt sie für die Folgeinstanz und löschte
 * sie - die nächste Instanz verlor lautlos eine Unteraufgabe (#924). Nur die
 * erste Bedeutung ist eine Folgeinstanz.
 */
function recurrenceFollowupOf(taskId: any) {
  return db.get().prepare(
    `SELECT * FROM tasks
      WHERE recurrence_origin_id = ? AND parent_task_id IS NULL
      ORDER BY id LIMIT 1`
  ).get(taskId) ?? null;
}

/**
 * Das naechste Vorkommen hinter einer Aufgabe, das NOCH ANSTEHT, oder null
 * (#1603).
 *
 * DIE SERIE IST EINE KETTE, KEIN STERN: `recurrence_origin_id` zeigt auf den
 * direkten Vorgaenger (A <- B <- C), nicht auf eine Stammzeile. Das direkte
 * Kind allein beantwortet die Frage deshalb nicht. Wer A wieder oeffnet,
 * nachdem B schon erledigt wurde, behaelt B (discardRecurrenceFollowup wirft
 * erledigte Arbeit nicht weg) - und beim erneuten Abhaken von A ist das
 * naechste Mal C. Erledigte und abgelegte Glieder werden uebersprungen, das
 * erste, das noch ansteht, zaehlt.
 *
 * „STEHT NOCH AN" HEISST NICHT ERLEDIGT UND NICHT ABGELEGT - nicht: Status
 * genau 'open'. Gefragt wird ueber die eine Definition von erledigt, die auch
 * Spawn, Punkte und Verlauf benutzen (`status === 'done'`), statt ueber eine
 * zweite Liste der Status, die als offen gelten: eine begonnene Folgeinstanz
 * ('in_progress') ist das naechste Mal, und ein Status, der spaeter zu
 * REAL_STATUSES dazukommt, faellt hier nicht still durch.
 *
 * DIE SUCHE ENDET IMMER. Der Server baut keinen Kreis, eine wiederhergestellte
 * oder von Hand bearbeitete Datenbank kann einen tragen, und der Treiber ist
 * synchron: eine Schleife ohne Ende stuende fuer den ganzen Prozess. Dafuer
 * reicht die besuchte Menge - jede Zeile wird hoechstens einmal gelesen, die
 * Kette ist also so lang wie die Serie und nie laenger als die Tabelle. Eine
 * feste Obergrenze stand hier frueher zusaetzlich und schnitt eine taegliche
 * Serie nach 500 erledigten Gliedern ab, kurz vor dem offenen.
 *
 * `mayRead` IST DIE SICHTBARKEIT DES AUFRUFERS. Eine Folgeinstanz erbt ihre
 * Sichtbarkeit, laesst sich danach aber einzeln umstellen. Wer das fruehere
 * Vorkommen abhakt, darf das Datum eines spaeteren, das er nicht sieht, nicht
 * ueber diese Antwort erfahren - dann gibt es fuer ihn kein „naechstes Mal".
 *
 * @param {number|string} taskId
 * @param {(task: any) => boolean} [mayRead]
 */
function nextPendingOccurrenceOf(taskId: number | string, mayRead: (task: any) => boolean = () => true) {
  const seen = new Set([Number(taskId)]);
  let current = recurrenceFollowupOf(taskId);
  while (current) {
    if (seen.has(current.id)) return null;
    seen.add(current.id);
    if (current.status !== 'done' && !current.archived_at) return mayRead(current) ? current : null;
    current = recurrenceFollowupOf(current.id);
  }
  return null;
}

/**
 * `next_due_date` der Antwort auf einen Statuswechsel (#1603, #1620): die
 * Faelligkeit des naechsten Vorkommens, das noch ansteht - oder null.
 *
 * DIE REGEL STEHT NUR HIER. Abgehakt wird ueber zwei Wege, die Checkbox
 * (PATCH /:id/status) und das Status-Feld im Bearbeiten-Formular (PUT /:id),
 * und beide legen dieselbe Folgeinstanz an. Die Regel wurde im Review zu
 * #1615 viermal nachgeschaerft (Kette, begonnen, abgelegt, Sichtbarkeit) -
 * eine zweite Ausformulierung in der anderen Route haette jede dieser Runden
 * verfehlt. Wer sie aendert, aendert sie fuer beide.
 *
 * NUR BEIM UEBERGANG NACH 'done'. Ohne Uebergang gibt es keine Quittung: ein
 * zweiter Tipp auf eine erledigte Aufgabe oder eine Titelkorrektur an ihr
 * wiederholte den Hinweis sonst jedes Mal, obwohl nichts erledigt wurde.
 *
 * NACH DEM SPAWN RUFEN, in derselben Transaktion: die Folgeinstanz entsteht
 * erst in dieser Anfrage. Gelesen wird die Kette und nicht der Rueckgabewert
 * des Spawns - der sagt nur, ob ein Upload ansteht. Gefragt ist, was nach
 * diesem Haken als Naechstes ansteht, und das ist auch die Folgeinstanz, die
 * ein frueheres Abhaken angelegt hat und die das Zuruecknehmen stehen liess
 * (discardRecurrenceFollowup), oder das Vorkommen HINTER ihr.
 *
 * SICHTBARKEIT DES AUFRUFERS: ein Display sieht nur, was alle sehen (dieselbe
 * Regel wie fuer die Aufgabe selbst, #1209: the wall rule), ein Mensch, was
 * die Zeilenregel ihm zeigt - both through taskRowVisible (taskReader).
 *
 * @param {import('express').Request} req
 * @param {number|string} taskId
 * @param {string} prevStatus Status vor dieser Anfrage
 * @param {string} status     Status nach dieser Anfrage
 * @returns {string|null} YYYY-MM-DD oder null
 */
export function nextDueDateAfter(req: any, taskId: number | string, prevStatus: string, status: string) {
  if (status !== 'done' || prevStatus === 'done') return null;
  const reader = taskReader(req);
  return nextPendingOccurrenceOf(taskId, (task) => taskRowVisible(db.get(), reader, task))?.due_date ?? null;
}

/**
 * Prüft, ob Unteraufgaben einer Folgeinstanz durch den Benutzer verändert wurden
 * (editiert, erledigt, hinzugefügt oder gelöscht).
 */
function isFollowupSubtasksTouched(followup: any) {
  const originTaskId = followup.recurrence_origin_id;
  // Mit dem Master einer fremden Serie weitergezogene Unteraufgaben und ihre
  // Abbilder an der Vorgaengerin (#2506) sind kein Eingriff: sie stehen beim
  // Zuruecknehmen fuer sich (returnMirroredSubtasks), was die andere App an
  // ihnen geaendert hat, gehoert ihr.
  const carried = originTaskId ? carriedMirroredSubtasks(originTaskId, followup.id) : [];
  const skip = new Set(carried.flatMap((pair: any) => [pair.mirror_id, pair.copy_id]));
  const originSubtasks = originTaskId
    ? db.get().prepare('SELECT * FROM tasks WHERE parent_task_id = ?').all(originTaskId)
      .filter((sub: any) => !skip.has(sub.id))
    : [];
  const currentSubtasks = db.get()
    .prepare('SELECT * FROM tasks WHERE parent_task_id = ?')
    .all(followup.id)
    .filter((sub: any) => !skip.has(sub.id));

  if (currentSubtasks.length !== originSubtasks.length) return true;

  const originDueDate = originTaskId
    ? db.get().prepare('SELECT due_date FROM tasks WHERE id = ?').get(originTaskId)?.due_date
    : null;

  for (const sub of currentSubtasks) {
    if (sub.status !== 'open' || !sub.recurrence_origin_id) return true;
    const origin = originSubtasks.find((o: any) => o.id === sub.recurrence_origin_id);
    if (!origin) return true;

    if (
      sub.title !== origin.title ||
      (sub.description || '') !== (origin.description || '') ||
      sub.category !== origin.category ||
      sub.priority !== origin.priority ||
      sub.assigned_to !== origin.assigned_to ||
      sub.points !== origin.points ||
      sub.visibility !== origin.visibility ||
      sub.due_time !== origin.due_time
    ) {
      return true;
    }

    const subAnchorDate = originDueDate || origin.due_date;
    const expectedStart = followup.due_date
      ? (shiftedStartDate(origin.start_date, subAnchorDate, followup.due_date) ?? origin.start_date)
      : null;
    const expectedDue = followup.due_date && origin.due_date
      ? (shiftedStartDate(origin.due_date, subAnchorDate, followup.due_date) ?? followup.due_date)
      : null;

    if (sub.start_date !== expectedStart || sub.due_date !== expectedDue) {
      return true;
    }
  }

  return false;
}

/** What spawnRecurrenceFollowup() copies as it is: a difference is somebody's edit. */
const HOUSEHOLD_FIELDS = ['category', 'points', 'visibility', 'countdown', 'locked', 'is_routine'];
/** Copied as well, but the app that leads a foreign series writes these too. */
const CONTENT_FIELDS = ['title', 'description', 'priority', 'due_time', 'is_recurring', 'recurrence_rule',
  'recurrence_from_completion', 'rotation_mode'];

/**
 * The task a follow-up was copied from, with what the follow-up got from it. Taken
 * before the request changes the task: the edit form saves and reopens in one go.
 */
export function followupSource(task: any) {
  const rotation = pickRotationTarget(db.get(), task);
  return { ...task, people: rotation ? [rotation.userId] : assignedTo(task.id), tags: loadTags(db.get(), task.id) };
}

const assignedTo = (taskId: any): number[] => db.get()
  .prepare('SELECT user_id FROM task_assignments WHERE task_id = ?').all(taskId).map((row: any) => row.user_id);
const sameSet = (a: any[], b: any[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/**
 * The days the follow-up was created with; the day of completion is the day it was created.
 * A routine whose turn has passed since has moved on by itself (#1713), which is nobody's edit.
 * An interval-less routine clears any one-off due date, start date and time (#4156).
 */
function hasOwnDates(followup: any, source: any) {
  if (source.is_routine && (!source.is_recurring || !source.recurrence_rule)) {
    return followup.due_date !== null || followup.start_date !== null || followup.due_time !== null;
  }
  const first = nextDueAfterCompletion({
    anchorDate: source.due_date,
    rule: source.recurrence_rule,
    completedOn: todayKey(db.get(), followup.created_at),
    fromCompletion: countsFromCompletion(source),
  });
  const due = source.is_routine && first ? currentTurn(first, source.recurrence_rule, todayKey(db.get())) : first;
  return followup.due_date !== due || followup.start_date !== shiftedStartDate(source.start_date, source.due_date, due);
}

/**
 * Did somebody work on the follow-up? Whether the caller sees it is no question
 * here: a rotation hands an untouched one to somebody else as well.
 */
function isFollowupEdited(followup: any, source: any) {
  const manualRoutine = Boolean(source.is_routine && (!source.is_recurring || !source.recurrence_rule));
  const differs = (field: string) => {
    if (manualRoutine && field === 'due_time') return false;
    return (followup[field] || null) !== (source[field] || null);
  };
  if (HOUSEHOLD_FIELDS.some(differs) || !sameSet(assignedTo(followup.id), source.people)) return true;
  if (['task_comments', 'task_documents'].some((table) =>
    db.get().prepare(`SELECT 1 FROM ${table} WHERE task_id = ? LIMIT 1`).get(followup.id))) return true;
  // The object of the other app goes back with what it carries (takeBackForeignSeries).
  if (holdsForeignMaster(db.get(), followup)) return false;
  return CONTENT_FIELDS.some(differs) || hasOwnDates(followup, source)
    || !sameSet(loadTags(db.get(), followup.id), source.tags);
}

/**
 * Nimmt die Folgeinstanz zurück, wenn ein Abhaken rückgängig gemacht wird (#650).
 * Nur unangetastete Instanzen verschwinden: hat jemand sie selbst erledigt (und
 * damit die Serie weitergeschrieben) oder ihr Unteraufgaben gegeben/erledigt/bearbeitet, steckt dort
 * Arbeit, die ein Klick auf die Vorgängerin nicht wegwerfen darf.
 * Dasselbe gilt fuer eine, die jemand umgeschrieben, gesperrt oder fuer andere
 * geschlossen hat (`isFollowupEdited`).
 * `source`: die Vorgaengerin vor dieser Anfrage (`followupSource`).
 * Rückgabe: Anzahl vorgemerkter CalDAV-Löschungen.
 */
export function discardRecurrenceFollowup(taskId: any, source: any) {
  const followup = recurrenceFollowupOf(taskId);
  if (!followup || followup.status !== 'open') return 0;

  if (isFollowupSubtasksTouched(followup) || recurrenceFollowupOf(followup.id)) return 0;
  if (isFollowupEdited(followup, source)) return 0;

  // Haelt die Folgeinstanz den Master einer fremden Serie (#2506), geht er an
  // die wieder geoeffnete Zeile zurueck, statt geloescht zu werden: er ist das
  // Objekt der anderen App, nicht eins, das Yuvomi angelegt hat.
  const origin = db.get().prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (takeBackForeignSeries(origin, followup)) {
    // Vor dem DELETE: die Folgeinstanz nimmt ihre Unteraufgaben mit (CASCADE).
    returnMirroredSubtasks(origin.id, followup.id);
    db.get().prepare('DELETE FROM tasks WHERE id = ?').run(followup.id);
    return 1;
  }

  // Vor dem DELETE vormerken, wie in DELETE /:id: danach sind UID und Objekt-URL
  // weg. Eine noch nicht hochgeladene Folgeinstanz ist kein Spiegel - auch nicht
  // mit geerbtem Ziel (#1515), das verschwindet mit der Zeile -, dann ist das ein
  // No-op. Ist sie schon oben, geht die Löschung wie jede andere hinaus.
  const queued = queueTodoDeletion('tasks', followup) ? 1 : 0;
  db.get().prepare('DELETE FROM tasks WHERE id = ?').run(followup.id);
  return queued;
}

/**
 * Eine gespiegelte Unteraufgabe geht mit dem Master einer fremden Serie an die
 * Folgeinstanz (#2506, Review auf #2543). Ihr VTODO zeigt per RELATED-TO auf
 * den Master, und den haelt ab jetzt die Folgeinstanz.
 *
 * Die erledigte Zeile behaelt ein Abbild: eine lokale Unteraufgabe mit Titel,
 * Status und Zuweisung, die nie hochgeht (Unteraufgaben gehen nie als eigenes
 * VTODO hinaus) und keine Punkte traegt - gutgeschrieben ist an der
 * gespiegelten Zeile, die weiterzieht. `recurrence_origin_id` des Abbilds
 * nennt die gespiegelte Zeile ("Kopie von Y", wie jede Teilaufgabenkopie), so
 * findet das Zuruecknehmen beide wieder (`returnMirroredSubtasks`).
 */
function carryMirroredSubtask(sub: any, doneId: any, followupId: any) {
  const d = db.get();
  const copy = d.prepare(`
    INSERT INTO tasks (title, description, category, priority, status,
      start_date, due_date, due_time, assigned_to, created_by, parent_task_id,
      is_recurring, recurrence_rule, points, visibility, locked, recurrence_origin_id,
      recurrence_series_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, ?, ?, ?, ?)
  `).run(
    sub.title, sub.description, sub.category, sub.priority, sub.status,
    sub.start_date, sub.due_date, sub.due_time, sub.assigned_to, sub.created_by, doneId,
    sub.visibility, sub.locked ? 1 : 0, sub.id, seriesOfTask(d, sub),
  );
  // Der Status kommt mit; durch dieselbe Stelle wie jeder Schreiber (#1836).
  // Eine Teilaufgabe steht nie im Verlauf, der Aufruf bucht hier also nichts.
  syncTaskCompletion(d, Number(copy.lastInsertRowid), 'open', sub.status, null);
  setAssignments(d, copy.lastInsertRowid, d.prepare('SELECT user_id FROM task_assignments WHERE task_id = ?')
    .all(sub.id).map((r: any) => r.user_id));
  setTags(d, copy.lastInsertRowid, loadTags(d, sub.id));
  d.prepare('UPDATE tasks SET parent_task_id = ? WHERE id = ?').run(followupId, sub.id);
}

/**
 * Die gespiegelten Unteraufgaben, die `carryMirroredSubtask` an die
 * Folgeinstanz gegeben hat - je mit ihrem Abbild an der Vorgaengerin.
 * @returns {{mirror: object, copy: object}[]}
 */
function carriedMirroredSubtasks(originId: any, followupId: any) {
  return db.get().prepare(`
    SELECT m.id AS mirror_id, c.id AS copy_id
      FROM tasks m JOIN tasks c ON c.recurrence_origin_id = m.id AND c.parent_task_id = ?
     WHERE m.parent_task_id = ? AND m.external_source = 'caldav'
  `).all(originId, followupId);
}

/** Der Rueckweg dazu: gespiegelte zurueck an `originId`, Abbilder fort. */
function returnMirroredSubtasks(originId: any, followupId: any) {
  for (const { mirror_id: mirrorId, copy_id: copyId } of carriedMirroredSubtasks(originId, followupId)) {
    db.get().prepare('UPDATE tasks SET parent_task_id = ? WHERE id = ?').run(originId, mirrorId);
    db.get().prepare('DELETE FROM tasks WHERE id = ?').run(copyId);
  }
}

/**
 * Der Vorlauf gehört zum Durchlauf, nicht zum Kalender: beginnt eine Aufgabe
 * drei Tage vor ihrer Fälligkeit, tut sie das auch beim nächsten Mal.
 *
 * Ohne Start- oder Fälligkeitsdatum gibt es nichts zu verschieben (NULL). Der
 * zweite Fall ist erreichbar: eine erledigungsverankerte Serie (#658) läuft
 * auch ohne Fälligkeitsdatum weiter, und dann fehlt der Bezugspunkt, an dem ein
 * Vorlauf gemessen wäre.
 */
function shiftedStartDate(startDate: string | null, dueDate: string | null, nextDue: string | null) {
  if (!startDate || !dueDate || !nextDue) return null;
  const lead = Date.parse(`${dueDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`);
  if (!Number.isFinite(lead)) return null;
  return new Date(Date.parse(`${nextDue}T00:00:00Z`) - lead).toISOString().slice(0, 10);
}

/**
 * Die Erinnerungen einer Serie wandern mit der Folgeinstanz. `remind_at` ist
 * ein absoluter Zeitpunkt (naiv-UTC); ohne das Mitnehmen stand die naechste
 * Instanz ohne Erinnerung da, und "15 Minuten vorher" musste nach jedem
 * Abhaken neu gesetzt werden. Verschoben wird die Wanduhr in der
 * Haushaltszone um genau so viele Tage, wie die Faelligkeit springt: der
 * Abstand zur Faelligkeit bleibt derselbe, auch ueber eine Zeitumstellung.
 * Geerbte Zeilen (`assigned_from`) bleiben ihrem eigenen Pfad ueberlassen.
 * @param {number|bigint} fromId  die erledigte Instanz
 * @param {number|bigint} toId    die Folgeinstanz
 * @param {string} fromDue        YYYY-MM-DD
 * @param {string} toDue          YYYY-MM-DD
 */
function carryTaskReminders(fromId: number | bigint, toId: number | bigint, fromDue: string, toDue: string) {
  const days = daysBetweenDateKeys(fromDue, toDue);
  if (days === null) return;
  const rows = db.get().prepare(`
    SELECT remind_at, created_by FROM reminders
     WHERE entity_type = 'task' AND entity_id = ? AND assigned_from IS NULL
     ORDER BY id
  `).all(fromId);
  if (!rows.length) return;
  const tz = householdTimeZone(db.get());
  const insert = db.get().prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('task', ?, ?, ?)
  `);
  for (const row of rows) {
    const at = shiftRemindAt(String(row.remind_at), days, tz);
    if (at) insert.run(toId, at, row.created_by);
  }
}

/**
 * Schreibt die Serie weiter: nächste Instanz anlegen, wenn eine wiederkehrende
 * Aufgabe erledigt wurde. Erwartet die bereits auf 'done' gesetzte Zeile.
 *
 * Beide Wege zum Haken müssen hier durch - die Checkbox (PATCH /:id/status) und
 * das Status-Dropdown im Bearbeiten-Dialog (PUT /:id). Lag der Spawn nur im
 * einen, beendete der andere die Serie lautlos.
 *
 * Die Folgeinstanz entsteht ohne external_uid/external_source: sie ist auf dem
 * Server ein neuer Eintrag, keine Kopie der Vorgängerin - mit deren UID
 * überschriebe der Upload das eben erledigte Vorkommen. Das Sync-Ziel dagegen
 * erbt sie (#1515): eine in eine Erinnerungsliste geschickte Serie blieb sonst
 * ab dem zweiten Vorkommen lokal. Die Ausnahme ist eine Serie, deren Regel
 * eine andere App fuehrt (#2506): dort uebernimmt die Folgeinstanz den Master,
 * und die erledigte Zeile geht als eigene Kopie hinauf (handOverForeignSeries). Rückgabe: true, wenn die Folgeinstanz damit
 * auf ihren Upload wartet und der Aufrufer den Sofortversuch anstoßen soll.
 *
 * Beide Aufrufer halten bereits eine Transaktion, die eigene läuft darin als
 * Savepoint. Sie bleibt trotzdem stehen: sie hält Aufgabe, Zuweisungen und Tags
 * auch dann zusammen, wenn später jemand von außerhalb einer Transaktion ruft.
 */
export function spawnRecurrenceFollowup(task: any) {
  const repeats = Boolean(task?.is_recurring && task.recurrence_rule);
  const manualRoutine = Boolean(task?.is_routine && !repeats);
  if ((!repeats && !manualRoutine) || task.parent_task_id) return false;
  // Höchstens eine Folgeinstanz je Erledigung - sonst legt doppeltes Abhaken nach.
  if (recurrenceFollowupOf(task.id)) return false;

  // Zwei Verankerungen, die Aufgabe entscheidet (#658): ab Fälligkeit
  // (Vorgabe, holt übersprungene Vorkommen auf, damit die nächste Instanz
  // nicht selbst überfällig entsteht) oder ab dem Tag des Abhakens.
  // An interval-less routine (#4156) keeps no next due date.
  const completedOn = todayInHouseholdZone();
  const nextDate = repeats
    ? nextDueAfterCompletion({
      anchorDate: task.due_date,
      rule: task.recurrence_rule,
      completedOn,
      fromCompletion: countsFromCompletion(task),
    })
    : null;
  if (repeats && !nextDate) return false;

  const existingAssignments = db.get()
    .prepare('SELECT user_id FROM task_assignments WHERE task_id = ?')
    .all(task.id).map((r: any) => r.user_id);
  // Die Tags gehören zur Aufgabe, nicht zum einzelnen Durchlauf (#586).
  // Ohne das Mitnehmen verlöre eine wöchentliche Aufgabe ihre Etiketten
  // beim ersten Abhaken - und zwar lautlos, weil die Folgeinstanz sonst
  // vollständig aussieht.
  const existingTags = loadTags(db.get(), task.id);
  // Unteraufgaben gehören ebenfalls zur Aufgabenstruktur (#742).
  // Beim Folgedurchlauf werden sie mit zurückgesetztem Status ('open') kopiert.
  const existingSubtasks = db.get()
    .prepare('SELECT * FROM tasks WHERE parent_task_id = ? ORDER BY id ASC')
    .all(task.id);
  // Das Ziel erbt nur die Aufgabe selbst. Unteraufgaben gehen nie als eigenes
  // VTODO hinaus (pendingCreations), ihre Kopien unten nehmen keines mit.
  const syncTarget = recurrenceFollowupTarget(task);
  // Rotation (migration 277): eine Serie mit Pool verteilt die naechste
  // Instanz an das naechste Mitglied, statt dieselbe Person auf Dauer zu
  // belasten. Der Zeiger ist eine Position im Pool und ueberlebt Abgaenge
  // (task-rotation.js); deaktivierten Koepfen faellt nichts zu (#1381). Ohne
  // Modus ist das null und alles bleibt exakt beim heutigen Verhalten -
  // Assignment-Kopie wie zuvor. Wer abhakt, zaehlt nicht: der Zeiger folgt der
  // Serie.
  const rotation = pickRotationTarget(db.get(), task);
  let handedOver = false;

  withTx(db.get(), () => {
    const newTask = db.get().prepare(`
      INSERT INTO tasks (title, description, category, priority, status,
        start_date, due_date, due_time, assigned_to, created_by, is_recurring, recurrence_rule,
        points, visibility, recurrence_from_completion, countdown, locked, recurrence_origin_id,
        target_caldav_account_id, target_caldav_list_url, recurrence_series_id, sort_order, is_routine)
      VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      task.title, task.description, task.category, task.priority,
      repeats ? shiftedStartDate(task.start_date, task.due_date, nextDate) : null,
      nextDate, repeats ? task.due_time : null, rotation ? rotation.userId : task.assigned_to, task.created_by,
      repeats ? 1 : 0, repeats ? task.recurrence_rule : null, task.points, task.visibility,
      // Ohne das Mitnehmen fiele die Serie ab der zweiten Instanz auf die
      // Fälligkeitsrechnung zurück - lautlos, weil die Folgeinstanz sonst
      // vollständig aussieht (wie bei den Tags oben).
      task.recurrence_from_completion ? 1 : 0,
      // Und aus demselben Grund die Countdown-Markierung (#647). Sie ist bei
      // dieser Sorte Aufgabe sogar der Anlass: „immer wieder N Jahre" (Führer-
      // schein) oder „N Tage ab Reinigung" (Luftfilter) ist eine Serie, die ab
      // Erledigung rechnet - der Countdown, der genau davon lebt, dürfte beim
      // ersten Zurücksetzen nicht verschwinden.
      task.countdown ? 1 : 0,
      // Und die Sperre (#1488). Sie ist an einer Serie gerade der Zweck: das
      // Kind hakt das erste Vorkommen ab, und genau dieses Abhaken legt das
      // zweite an. Fiel sie hier weg, war die Serie ab dem zweiten Vorkommen
      // wieder frei umschreib- und loeschbar - von der Person, fuer die sie
      // gesperrt wurde. created_by wandert oben mit, also bleiben Ersteller:in
      // und Admins auch an der Folgeinstanz berechtigt.
      task.locked ? 1 : 0,
      task.id,
      syncTarget?.accountId ?? null, syncTarget?.listUrl ?? null,
      // Die Serie reist als WERT mit, nicht als Verweis (#1603).
      // `recurrence_origin_id` daneben ist ON DELETE SET NULL: wird das eben
      // erledigte Vorkommen geloescht, weiss die Folgeinstanz nicht mehr, woher
      // sie kommt - und der Punkte-Deckel je Serie saehe in ihr eine neue
      // Aufgabe. Die Kennung ist die ID des ersten Vorkommens und ueberlebt es.
      seriesOfTask(db.get(), task),
      // Die Folgeinstanz nimmt den Platz ihrer Vorgaengerin ein (Review an
      // #1646): sonst fiele eine Aufgabe, die jemand an eine Stelle der Liste
      // gesetzt hat, bei jedem Abhaken ans Ende. Gerade die wiederkehrenden
      // Aufgaben sind die, die man ordnet.
      task.sort_order ?? null,
      // A routine stays one from turn to turn (#1713).
      task.is_routine ? 1 : 0
    );
    // Rotation: das neue Vorkommen traegt genau den einen Empfaenger, nicht die
    // kopierte Alt-Zuordnung - und der Zeiger wandert mit, damit round_robin
    // beim naechsten Abhaken an der richtigen Position weiterschaltet. Der
    // Pool reist samt seiner Positionen (carryRotation): der Zeiger zeigt auf
    // eine davon. Ohne Rotation: wie heute.
    setAssignments(db.get(), newTask.lastInsertRowid, rotation ? [rotation.userId] : existingAssignments);
    carryRotation(db.get(), task, newTask.lastInsertRowid);
    if (rotation !== null) {
      db.get().prepare('UPDATE tasks SET rotation_last_user = ?, rotation_last_position = ? WHERE id = ?')
        .run(rotation.userId, rotation.position, newTask.lastInsertRowid);
    }
    setTags(db.get(), newTask.lastInsertRowid, existingTags);
    if (repeats && task.due_date && nextDate) carryTaskReminders(task.id, newTask.lastInsertRowid, task.due_date, nextDate);
    // Eine fremde Serie (#2506): die Folgeinstanz uebernimmt den Master, die
    // erledigte Zeile geht als eigene Kopie hinauf.
    handedOver = handOverForeignSeries(task, Number(newTask.lastInsertRowid));

    for (const sub of existingSubtasks) {
      // Eine gespiegelte Unteraufgabe einer fremden Serie haengt per RELATED-TO
      // am Master (Review auf #2543). Sie geht mit ihm, statt kopiert zu werden:
      // der naechste Abruf haengte sie ohnehin dorthin, und neben der Kopie
      // stuende sie doppelt. Die erledigte Zeile behaelt ein lokales Abbild.
      if (handedOver && sub.external_source === 'caldav') {
        carryMirroredSubtask(sub, task.id, Number(newTask.lastInsertRowid));
        continue;
      }
      const subAssignments = db.get()
        .prepare('SELECT user_id FROM task_assignments WHERE task_id = ?')
        .all(sub.id).map((r: any) => r.user_id);
      const subTags = loadTags(db.get(), sub.id);

      const subAnchorDate = task.due_date || sub.due_date;

      const newSub = db.get().prepare(`
        INSERT INTO tasks (title, description, category, priority, status,
          start_date, due_date, due_time, assigned_to, created_by, parent_task_id,
          is_recurring, recurrence_rule, points, visibility, locked, recurrence_origin_id,
          recurrence_series_id)
        VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?)
      `).run(
        sub.title, sub.description, sub.category, sub.priority,
        repeats ? (shiftedStartDate(sub.start_date, subAnchorDate, nextDate) ?? sub.start_date) : null,
        repeats && sub.due_date ? (shiftedStartDate(sub.due_date, subAnchorDate, nextDate) ?? nextDate) : null,
        sub.due_time, sub.assigned_to, sub.created_by, newTask.lastInsertRowid,
        // Eine Unteraufgabe kann eine eigene Sperre tragen (POST nimmt `locked`
        // auch dort an) - die geerbte der Elternaufgabe kommt ueber
        // lockingTask(), die eigene muss mitkopiert werden (#1488).
        sub.points, sub.visibility, sub.locked ? 1 : 0, sub.id,
        // Auch die Teilaufgabe traegt ihre eigene Serie (#1603): sie hat
        // eigene Punkte, entsteht mit jeder Folgeinstanz neu und steht nicht im
        // Verlauf - ohne Kennung zahlte dieselbe Checklistenzeile mit jeder
        // Kopie am selben Tag noch einmal.
        seriesOfTask(db.get(), sub)
      );
      setAssignments(db.get(), newSub.lastInsertRowid, subAssignments);
      setTags(db.get(), newSub.lastInsertRowid, subTags);
    }
  });
  return !!syncTarget || handedOver;
}
