/**
 * Module: Tasks (meta)
 * Purpose: GET /sync-targets, GET /synced-lists, GET /completions, GET /:id/completions,
 *          GET /meta/options and the two /points routes.
 */

import { mayWriteModule } from '../../authorize/index.ts';
import * as db from '../../db.js';
import { completionFeed, seriesHistory } from '../../services/task-completions.js';
import { taskReader, taskRowVisible } from '../../authorize/index.ts';
import { requireAdmin } from '../../middleware/require-admin.js';
import { householdMemberSql, memberOrderSql, memberPositionSql } from '../../services/household-members.js';
import { allTags } from '../../utils/task-tags.js';
import { completionsPerDay } from '../../services/task-stats.js';
import { syncedListsFor } from '../../services/task-synced-list.ts';
import { householdTimeZone } from '../../utils/timezone.js';
import { validateRequest } from '../../api/validate-request.ts';
import {
  TASK_PRIORITIES as VALID_PRIORITIES,
  TASK_STATUSES as VALID_STATUSES,
} from '../../services/task-fields.js';
import {
  pathId,
  loadTaskCategories,
  defaultTaskPoints,
  taskListWhere,
} from './core.ts';

// Erledigte Aufgaben dürfen nicht umbepunktet werden: genau für 'done' hält der
// reward_ledger eine earn-Buchung über den damaligen Punktwert
// (awardForCompletion in server/services/rewards.js); ein nachträglicher Wechsel
// ließe Aufgabenwert und Gutschrift auseinanderlaufen.
// Alle übrigen Status sind buchungsfrei. Sie mitzuziehen verhindert, dass eine
// später reaktivierte Aufgabe einen veralteten Wert auszahlt.
// Das Archiv spielt hier bewusst keine Rolle: es sagt nichts über eine Buchung
// aus. Eine abgelegte erledigte Aufgabe steht auf 'done' und ist damit ohnehin
// ausgenommen; eine abgelegte offene ist buchungsfrei wie jede andere offene.
const REBASE_EXCLUDED_STATUS = 'done';

/** Nicht erledigte Hauptaufgaben, die exakt auf einem Punktwert stehen. */
function countRebasableTasks(points: number) {
  return db.get().prepare(`
    SELECT COUNT(*) AS n FROM tasks
    WHERE points = ? AND parent_task_id IS NULL AND status != ?
  `).get(points, REBASE_EXCLUDED_STATUS).n;
}

export function registerFeedRoutes(router: any) {
  // GET /api/v1/tasks/synced-lists (#3800): the lists the caller sees a task from, for
  // the filter `synced_list`. Names only, so reading tasks is enough; the addresses
  // stay with /sync-targets below. Before the /:id routes.
  router.get('/synced-lists', validateRequest(), (req: any, res: any) => {
    res.json({ data: syncedListsFor(db.get(), taskReader(req)) });
  });

  // --------------------------------------------------------
  // GET /api/v1/tasks/sync-targets (#695)
  // → { data: { caldav: [{ accountId, accountName, listUrl, listName }] } }
  //
  // Die Auswahlliste des "Sync-Ziel"-Feldes im Aufgaben-Dialog, nach dem Vorbild
  // von /calendar/sync-targets (#618): für ALLE angemeldeten Nutzer, und nur das,
  // was das Dropdown braucht. Keine Server-URLs, keine Zugangsdaten - die
  // Kontenverwaltung bleibt admin-only.
  //
  // Angeboten wird ausschließlich, was der Haushalt für Aufgaben freigegeben hat
  // und was neue Einträge annimmt (#1840: eine nur lesbar geteilte Liste wiese
  // jeden Upload ab; `writable` NULL heisst, der Server sagt es nicht).
  // Eine Liste, die auf den Einkauf zeigt, gehört nicht in dieses Feld: eine
  // Aufgabe dorthin zu schieben hieße, sie als Einkaufsposten zurückzubekommen.
  // Muss wie /categories vor den /:id-Routen stehen, sonst matcht „sync-targets" als :id.
  // --------------------------------------------------------
  router.get('/sync-targets', validateRequest(), (req: any, res: any) => {
    // NUR FUER DEN, DER AUCH SPEICHERN DARF. Die Liste fuellt ein Feld im
    // Aufgabendialog, und sie traegt Kontonamen samt Sammlungs-URL der
    // angebundenen CalDAV-Konten. Der Kommentar darueber sagt "keine
    // Server-URLs" - `listUrl` ist eine. Wer nicht schreiben darf, sieht den
    // Dialog nie; ein Wandtablett mit `tasks:read` hatte die Liste trotzdem.
    if (!mayWriteModule(req, 'tasks')) {
      return res.status(403).json({ error: 'Write access to tasks is required.', code: 403, reason: 'cross_module_access' });
    }
    const caldav = db.get().prepare(`
    SELECT s.account_id AS accountId, a.name AS accountName,
           s.list_url   AS listUrl,   s.list_name AS listName
      FROM caldav_reminder_selection s
      JOIN caldav_accounts a ON a.id = s.account_id
     WHERE s.enabled = 1 AND s.target_module = 'tasks'
       AND (s.writable IS NULL OR s.writable = 1)
     ORDER BY a.name, s.list_name
  `).all();
    res.json({ data: { caldav } });
  });

  // --------------------------------------------------------
  // GET /api/v1/tasks/completions
  // Der Verlauf der erledigten Aufgaben, neueste zuerst (#791).
  // Query: limit? (1..200, Default 50), user_id?, before_at? + before_id? (Cursor)
  // Response: { data: [Eintrag], has_more, next_cursor }
  //
  // Muss wie /categories und /tags vor den /:id-Routen stehen, sonst matcht
  // „completions" als :id.
  //
  // Kein Datumsbereich in der Abfrage: welcher Kalendertag ein Zeitpunkt ist,
  // entscheidet die Anzeigezone (public/shared/timezone.ts), und die liest die
  // Oberfläche. Der Server liefert Zeitpunkte und blättert über einen Cursor;
  // gruppiert wird dort, wo die Uhr steht.
  // --------------------------------------------------------
  router.get('/completions', validateRequest(), (req: any, res: any) => {
    // A paired display reads the feed under the wall rule (taskReader).
    const { entries, hasMore } = completionFeed(db.get(), {
      reader: taskReader(req),
      limit: req.query.limit,
      userId: (req.query.user_id ? Number(req.query.user_id) : null) as any,
      beforeAt: req.query.before_at || null,
      beforeId: req.query.before_id || null,
    });
    const last = entries[entries.length - 1];
    res.json({
      data: entries,
      has_more: hasMore,
      // Der Cursor kommt vom Server, damit die Oberfläche nicht wissen muss,
      // woraus er sich zusammensetzt - er ist ein Paar, kein Zeitstempel.
      next_cursor: hasMore && last ? { before_at: last.completed_at, before_id: last.id } : null,
    });
  });
}

export function registerStatsRoute(router: any) {
  // GET /api/v1/tasks/stats (#1753), before the /:id routes.
  // Query: days? (7|30|90, default 30), created_by?, plus the filters of GET /.
  // Response: { data: { counts: { open, in_progress, done }, days: [{ date, count }] } }
  router.get('/stats', validateRequest(), (req: any, res: any) => {
    const reader = taskReader(req);
    // Status and archive are not filters here: every status is counted, and the
    // archive stays out, as in the list.
    const filter = taskListWhere(reader, { ...req.query, status: undefined, archived: undefined });
    // Routines (#1713) have their own tab: the list leaves them out in the browser,
    // and every finished turn would add one to `done`.
    const counts: Record<string, number> = { open: 0, in_progress: 0, done: 0 };
    // The list filters by creator in the browser; a count has to do it here.
    const creator = req.query.created_by ? ' AND t.created_by = ?' : '';
    const rows = db.get().prepare(`SELECT t.status, COUNT(*) AS n FROM tasks t WHERE ${filter.sql} AND t.is_routine = 0${creator} GROUP BY t.status`)
      .all(...filter.params, ...(creator ? [Number(req.query.created_by)] : []), { me: reader.userId });
    for (const row of rows) counts[row.status as string] = Number(row.n);
    res.json({
      data: {
        counts,
        days: completionsPerDay(db.get(), {
          reader,
          days: Number(req.query.days ?? 30),
          zone: householdTimeZone(db.get()),
        }),
      },
    });
  });
}

export function registerTaskCompletionsRoute(router: any) {
  // --------------------------------------------------------
  // GET /api/v1/tasks/:id/completions
  // Wann diese Aufgabe zuletzt erledigt wurde - über die ganze Wiederholungskette
  // hinweg, nicht nur für die Instanz, die gerade offen daliegt (#791).
  // Query: limit? (1..100, Default 20)
  // Response: { data: [Eintrag] }
  //
  // Erst die Aufgabe selbst prüfen, dann ihre Serie: die Einträge tragen den
  // Titel der Aufgabe, und eine geratene ID darf darüber nichts verraten - 404
  // statt 403, weil die bloße Existenz schon eine Auskunft ist (Muster aus #769).
  //
  // A paired display reads the history under the wall rule (taskReader), the same
  // rule PATCH /:id/status, nextDueDateAfter and every other task read apply to it:
  // the wall shows only what the whole household sees, even for a task that names the
  // display, and seriesHistory applies the same rule to every earlier instance.
  // --------------------------------------------------------
  router.get('/:id/completions', validateRequest(), (req: any, res: any) => {
    const reader = taskReader(req);
    const task = db.get().prepare('SELECT * FROM tasks WHERE id = ?').get(pathId(req));
    if (!taskRowVisible(db.get(), reader, task)) {
      return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    }
    res.json({ data: seriesHistory(db.get(), { reader, taskId: pathId(req), limit: req.query.limit }) });
  });
}

export function registerMetaRoutes(router: any) {
  // --------------------------------------------------------
  // GET /api/v1/tasks/meta/options
  // Liefert Filteroptionen: alle User + gültige Werte für Dropdowns.
  // Response: { users, priorities, statuses, categories, tags }
  // --------------------------------------------------------
  router.get('/meta/options', validateRequest(), (req: any, res: any) => {
    const users = db.get().prepare(
      `SELECT u.id, u.display_name, u.avatar_color, ${memberPositionSql('u')} AS sort_order FROM users u
     WHERE ${householdMemberSql('u')}
     ORDER BY ${memberOrderSql('u')}`
    ).all();
    res.json({
      users,
      priorities: VALID_PRIORITIES,
      statuses: VALID_STATUSES,
      categories: loadTaskCategories(),
      // Sichtbare Tags für Filterleiste und Vorschläge - beim Seitenaufbau
      // mitgeliefert, damit dafür kein zweiter Aufruf nötig ist (#586).
      // A paired display gets them under the wall rule (taskReader), like GET /tags.
      tags: allTags(db.get(), null, { reader: taskReader(req) }),
      default_points: defaultTaskPoints(),
    });
  });

  // --------------------------------------------------------
  // Standard-Punkte nachziehen (#578)
  // Zweisegmentige Pfade — kollidieren nicht mit der /:id-Route.
  // --------------------------------------------------------

  // GET /api/v1/tasks/points/affected?points=N
  // Wie viele nicht erledigte Hauptaufgaben stehen exakt auf diesem Punktwert?
  // Vorschau für die Einstellungsseite, bevor sie den Wechsel anbietet — deshalb
  // dasselbe Admin-Gate wie beim Setzen des Standards und beim Nachziehen.
  // `points` ist Pflicht und eine Ganzzahl von 0 bis TASK_MAX_POINTS, in Ziffern
  // geschrieben: das prueft das Schema der Operation (#2810), bevor der Handler
  // laeuft.
  router.get('/points/affected', requireAdmin, validateRequest(), (req: any, res: any) => {
    const points = Number(req.query.points);
    res.json({ data: { count: countRebasableTasks(points) } });
  });

  // POST /api/v1/tasks/points/rebase  Body: { from, to } → { data: { updated } }
  // Hebt alle nicht erledigten Hauptaufgaben, die auf dem alten Standard stehen,
  // auf den neuen. „Steht noch auf dem Standard" wird bewusst über den Zahlenwert
  // bestimmt statt über ein verstecktes Flag: eine Aufgabe, der jemand von Hand
  // exakt den alten Standardwert gegeben hat, wandert deshalb mit. Die Anzahl
  // steht vorab im Bestätigungsdialog, der Wechsel ist also nie verdeckt.
  //
  // `from` und `to` sind Pflicht und Ganzzahlen bis TASK_MAX_POINTS, `from` ab 1:
  // 0 als Quelle würde jede punktelose Aufgabe erfassen - das ist kein „nutzt
  // noch den Standard", sondern schlicht „hat keine Punkte". Beides prueft das
  // Schema der Operation (#2810, TaskPointsRebaseInput), bevor der Handler laeuft.
  router.post('/points/rebase', requireAdmin, validateRequest(), (req: any, res: any) => {
    const from = Number(req.body.from);
    const to   = Number(req.body.to);
    if (from === to) return res.json({ data: { updated: 0 } });

    const result = db.get().prepare(`
    UPDATE tasks SET points = ?
    WHERE points = ? AND parent_task_id IS NULL AND status != ?
  `).run(to, from, REBASE_EXCLUDED_STATUS);

    res.json({ data: { updated: result.changes } });
  });
}
