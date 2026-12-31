/**
 * Module: Tasks (status)
 * Purpose: POST /archive, PATCH /:id/status, PATCH /:id/archive and
 *          PATCH /:id/check.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { syncTaskRewards } from '../../services/rewards.js';
import { syncTaskCompletion } from '../../services/task-completions.js';
import { markTodoOutbound } from '../../services/caldav-todo-outbound.js';
import { toggleChecklistLine } from '../../../public/shared/markdown-checklist.ts';
import { householdTaskVisible, rowVisible } from '../../authorize/index.ts';
import { isAdminRequest, refuseAdmin } from '../../middleware/require-admin.js';
import { isHouseholdMember, nonMemberMessage } from '../../services/household-members.js';
import { displayActingPerson, isDisplayRequest } from '../../services/display-acting.js';
import { validateRequest } from '../../api/validate-request.ts';
import { ARCHIVE_STATUS } from '../../services/task-fields.js';
import {
  pushToCalDAV,
  pathId,
  nowStamp,
  setArchived,
  syncHousekeepingPaymentStatus,
  reopensSettledVisit,
  movesVisitPayment,
  VISIT_PAYMENT_ERROR,
  mayEditTaskDefinition,
  LOCKED_ERROR,
  FOREIGN_SERIES_ERROR,
  completesForeignSeries,
  editableTaskIds,
  visibleTaskIds,
} from './core.ts';
import {
  nextDueDateAfter,
  discardRecurrenceFollowup,
  followupSource,
  spawnRecurrenceFollowup,
} from './recurrence.ts';

export function registerBulkArchiveRoute(router: any) {
  // POST /api/v1/tasks/archive  Body: { ids }
  // Legt mehrere Aufgaben auf einmal ab (#1250). Vorbild ist /tags/apply: der
  // Client schickt die IDs, die er zeigt, und nicht "alles Erledigte" - was
  // jemand anderes erledigt hat, nachdem die Liste gezeichnet war, soll nicht
  // ungesehen mit ins Archiv wandern. Vorher lief die Mehrfachauswahl als eine
  // Anfrage je Aufgabe; die Schleife brach am ersten Fehler (Sperre,
  // Ratenlimit) ab und lud dann nicht neu, obwohl der Rest schon abgelegt war.
  //
  // Dieselben Regeln wie PATCH /:id/archive, je ID geprueft: Unsichtbares faellt
  // still heraus (die Existenz ist selbst eine Auskunft, siehe #769), gesperrte
  // Aufgaben ohne Recht an der Definition werden uebersprungen und als
  // `skipped` gezaehlt (#830). Die Modul-Schreibrechte haelt das Gate in
  // server/index.js, wie fuer jeden schreibenden Aufruf unter /tasks.
  // Schon Abgelegtes bleibt, wie es ist: sein archived_at ist der Zeitpunkt des
  // ersten Ablegens, und den ueberschreibt eine Sammelaktion nicht.
  router.post('/archive', validateRequest(), (req: any, res: any) => {
    const ids = Array.isArray(req.body.ids)
      ? [...new Set(req.body.ids.map(Number).filter(Number.isInteger))]
      : [];

    const me = req.authUserId || req.session.userId;
    const targets = visibleTaskIds(ids, me);
    const allowed = editableTaskIds(targets, req);
    const stamp = nowStamp();
    const update = db.get().prepare('UPDATE tasks SET archived_at = ? WHERE id = ? AND archived_at IS NULL');
    const archived = withTx(db.get(), () =>
      allowed.reduce((n: any, id: any) => n + update.run(stamp, id).changes, 0));

    res.json({ data: { archived, skipped: targets.length - allowed.length } });
  });
}

export function registerStatusRoute(router: any) {
  // --------------------------------------------------------
  // PATCH /api/v1/tasks/:id/status
  // Status einer Aufgabe schnell wechseln (z.B. Swipe-Geste / Checkbox).
  // Body: { status: 'open' | 'in_progress' | 'done' | 'archived',
  //         done_by_user_id?: number|null }
  // Response: { data: { id, status, archived_at, next_due_date } }
  // 'archived' legt die Aufgabe ab, ohne ihren Status anzufassen (#688).
  //
  // `next_due_date` (#1603) ist die Faelligkeit der Folgeinstanz, wenn dieser
  // Wechsel eine Serie erledigt hat und es danach ein naechstes Vorkommen gibt,
  // das noch ansteht (nicht erledigt, nicht abgelegt) - sonst null. Die
  // Oberflaeche kann nur daran sagen, WANN es weitergeht: die neue Zeile sieht
  // aus wie die eben abgehakte, und ohne den Hinweis wirkte der Haken wie
  // verschluckt.
  //
  // `done_by_user_id` benennt, WER die Aufgabe erledigt hat (#1205) - wer
  // abgehakt hat, steht ohnehin fest und kommt weiter aus der Sitzung. Ohne
  // Angabe aendert sich nichts: der Verlauf zeigt die abhakende Person und die
  // Punkte folgen der Zuweisungsregel. Die Angabe wirkt nur beim UEBERGANG NACH
  // 'done'; bei jedem anderen Statuswechsel gibt es keine Erledigung, an der sie
  // haengen koennte, und sie wird still verworfen statt abgewiesen - eine
  // Sammelaktion, die alles auf 'open' setzt, soll nicht an einem mitgeschickten
  // Feld scheitern. GEPRUEFT WIRD DESHALB AUCH ERST DORT: eine Pruefung vor dem
  // Laden von `prev` sah den Uebergang noch gar nicht und wies eine Nutzlast ab,
  // die sie im selben Atemzug als bedeutungslos beschrieb (Review Runde 1).
  // --------------------------------------------------------
  router.patch('/:id/status', validateRequest(), (req: any, res: any) => {
    // `status` (Pflicht, einer aus TASK_STATUSES) und die Form von
    // `done_by_user_id` (Ganzzahl >= 1 oder null) prueft das Schema der
    // Operation, bevor der Handler laeuft (#2810, TaskStatusInput).
    const { status } = req.body;

    // Ganze Zeile, nicht nur der Status: die Rückrichtung (#617) braucht die
    // externen Kennungen, um den Statuswechsel dem CalDAV-Objekt zuzuordnen.
    const prev = db.get().prepare('SELECT * FROM tasks WHERE id = ?').get(pathId(req));
    if (!prev)
      return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    // 404 statt 403: ob es die Aufgabe gibt, ist selbst schon eine Auskunft.
    // Dieser Weg hat die Sichtbarkeit fuer Mitglieder nie gefragt - nur der
    // Display-Zweig darunter tat es. Eine geratene id genuegte, um eine fremde
    // private Aufgabe abzuhaken, zurueckzunehmen oder abzulegen, mit allem, was
    // am Uebergang haengt: Punkte, Verlauf, Folgeinstanz. Die Pruefung steht
    // VOR dem Display-Block und vor der Ablage-Abkuerzung, weil beide selbst
    // antworten; dieselbe Regel wie PUT, /archive, /check und DELETE.
    if (!rowVisible(db.get(), 'tasks', prev, req.authUserId || req.session.userId)) {
      return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    }

    // EIN WANDTABLETT HAKT AB, UND ZWAR NUR DAS (#1209).
    //
    // Der Block steht VOR der Ablage-Abkuerzung darunter und vor allem
    // anderen, weil er die Route fuer ein Display auf einen einzigen Uebergang
    // verengt: nach 'done', fuer eine benannte Person, auf einer Aufgabe, die
    // der ganze Haushalt sieht. Stuende er weiter unten, haette ein Tablett
    // ueber `status: 'archived'` schon abgelegt, bevor irgendjemand fragt - die
    // Abkuerzung antwortet selbst und kehrt nie zurueck.
    //
    // WARUM NUR NACH 'done' UND NICHT ZURUECK: das Zuruecknehmen storniert
    // Punkte und verwirft die Folgeinstanz einer Serie. Das ist eine
    // Korrektur, und Korrekturen bleiben beim Haushalt, nicht bei dem, der
    // gerade an der Kuechenwand vorbeigeht. Das Ticket sagt es als Liste: zwei
    // Handlungen, sonst nichts.
    //
    // WARUM DIE SICHTBARKEIT HIER NOCHMAL GEPRUEFT WIRD, obwohl die Liste sie
    // schon zieht: die Liste ist eine Antwort, kein Riegel. Ein Display liest
    // Aufgaben als sein eigenes Konto und sieht damit ohnehin nur
    // `visibility = 'all'` - aber diese Route nimmt eine ID aus dem Pfad
    // entgegen, und eine ID kann jeder hinschreiben. Ohne diese Zeile haekte
    // ein Tablett die private Aufgabe eines Mitglieds ab, ohne sie je gesehen
    // zu haben, und der Verlauf truege den Beweis.
    //
    // DIE ABSAGE IST 404 UND NICHT 403: eine unsichtbare Aufgabe existiert fuer
    // dieses Geraet nicht, und ein 403 an genau dieser Stelle waere die
    // Auskunft, dass es sie gibt.
    //
    // UND DESHALB STEHT DIE SICHTBARKEIT VOR DEM STATUS. Andersherum stand sie
    // zuerst, und damit war die Zusicherung im Absatz darueber nur fuer
    // `status: 'done'` eingeloest: ein Tablett, das `{"status":"open"}` auf eine
    // geratene Kennung schickte, bekam 403 („darf nur abhaken") fuer eine
    // Aufgabe, die es gibt, und 404 fuer eine, die es nicht gibt - der
    // Unterschied zwischen den beiden Antworten IST die Auskunft, die diese
    // Stelle verweigern soll. Eine private Aufgabe liess sich so ueber ihre
    // blosse Kennung nachweisen, ohne sie je zu sehen. Jetzt beantwortet die
    // Route jede Nutzlast auf eine unsichtbare Aufgabe gleich, und zwar mit
    // derselben 404 wie fuer eine, die es nie gab.
    let displayDoneBy = null;
    if (isDisplayRequest(req)) {
      if (!householdTaskVisible(db.get(), prev)) {
        return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
      }
      if (status !== 'done') {
        return res.status(403).json({
          error: 'A paired display can only tick a task off.',
          code: 403,
          reason: 'display_action',
        });
      }
      const actor = displayActingPerson(db.get(), req, req.body.done_by_user_id, 'tasks');
      if (!actor.ok) {
        return res.status(actor.status).json({ error: actor.error, code: actor.status, ...(actor.reason ? { reason: actor.reason } : {}) });
      }
      displayDoneBy = actor.userId;
    }

    // Ablegen ist kein Statuswechsel: kein Punkte-Storno, keine Serien-Bewegung,
    // kein CalDAV-Push. Genau daran hing #688 - die Ablage überschrieb das 'done'
    // und syncTaskRewards nahm die Gutschrift dafür wieder zurück.
    // Das Recht ist das der Ablage (PATCH /:id/archive).
    if (status === ARCHIVE_STATUS) {
      if (!mayEditTaskDefinition(prev, req)) return res.status(403).json(LOCKED_ERROR);
      const archivedAt = setArchived(pathId(req), true);
      return res.json({ data: { id: pathId(req), status: prev.status, archived_at: archivedAt } });
    }

    if (movesVisitPayment(db.get(), req, prev.id, prev.status, status)) return res.status(403).json(VISIT_PAYMENT_ERROR);

    if (completesForeignSeries(prev, status)) return res.status(409).json(FOREIGN_SERIES_ERROR);

    if (reopensSettledVisit(db.get(), prev.id, prev.status, status) && !isAdminRequest(req)) {
      return refuseAdmin(req, res);
    }

    // Benannt werden koennen nur Haushaltsmitglieder (#1207, DECISIONS 4) -
    // dieselbe Grenze, die auch das Zuweisen zieht, und derselbe Fehlertext.
    // Ein Gast oder eine Haushaltshilfe ist keine Person, der der Verlauf eine
    // Erledigung zuschreiben darf, und der Punktestand erst recht nicht.
    //
    // `isHouseholdMember()` UND NICHT `newNonMembers()`. Die Listenfassung
    // meldet ausdruecklich nur Konten, die es GIBT und die keine Mitglieder
    // sind - ein geloeschtes oder erfundenes Konto laesst sie durch, weil jede
    // Route dafuer ihre eigene Antwort hat (so steht es in ihrem Kommentar).
    // Diese Route hatte keine: die ID lief weiter in den Fremdschluessel der
    // neuen Spalte, `INSERT OR IGNORE` unterdrueckt FOREIGN-KEY-Verletzungen
    // nicht, die ganze Transaktion rollte zurueck - und der Aufrufer bekam 500
    // statt der zugesagten 400, waehrend sein Statuswechsel still ausblieb
    // (Review Runde 1). Die Einzelfrage beantwortet beides auf einmal, und die
    // Absage bleibt eine: wer nicht benannt werden kann, kann nicht benannt
    // werden - ob er fehlt oder nur nicht dazugehoert, aendert daran nichts.
    const doneByRaw = req.body.done_by_user_id;
    const namesDoer = status === 'done' && prev.status !== 'done'
      && doneByRaw != null && doneByRaw !== '';
    // Ein Display hat seine Person oben schon geprueft, und zwar strenger
    // (benannt sein ist dort Pflicht, das Modulrecht der Person kommt dazu).
    // `namesDoer` bleibt trotzdem die Bedingung: hakt ein Tablett etwas ab, das
    // schon 'done' ist, gibt es auch hier keinen Uebergang, an dem eine
    // Erledigung haengen koennte - dieselbe stille Regel wie fuer Menschen.
    const doneByUserId = displayDoneBy != null
      ? (namesDoer ? displayDoneBy : null)
      : (namesDoer ? Number(doneByRaw) : null);
    if (displayDoneBy == null && namesDoer && !isHouseholdMember(db.get(), doneByUserId!)) {
      return res.status(400).json({ error: nonMemberMessage([doneByUserId]), code: 400 });
    }

    // Statuswechsel und die Serien-Bewegung, die daraus folgt, sind eine Einheit:
    // scheitert das Nachlegen oder das Zurücknehmen der Folgeinstanz, darf die
    // Aufgabe nicht trotzdem umgeschaltet zurückbleiben. Sonst endete die Serie
    // still (kein Nachfolger) oder stünde doppelt da - genau die beiden Fehler,
    // gegen die dieser Block gebaut ist. Der Outbound-Marker gehört mit hinein:
    // ohne Statuswechsel gibt es auch nichts zu pushen.
    let pending = false;
    let undone  = 0;
    let spawned = false;
    let nextDueDate = null;
    withTx(db.get(), () => {
      db.get().prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, pathId(req));
      pending = markTodoOutbound('tasks', prev, { ...prev, status });

      syncHousekeepingPaymentStatus(db.get(), pathId(req), status);
      // Punkte-Gutschrift/Storno an den Aufgaben-Statuswechsel koppeln.
      syncTaskRewards(db.get(), pathId(req), prev.status, status, req.authUserId || req.session.userId, doneByUserId as any);
      // Der Verlauf hängt am selben Übergang (#791). Dieser Weg trägt ihn
      // dreifach: Checkbox, Swipe und die Sammelaktion gehen alle hier durch.
      syncTaskCompletion(db.get(), pathId(req), prev.status, status, req.authUserId || req.session.userId, doneByUserId as any);

      // Zurückgenommenes Abhaken macht auch die Folgeinstanz rückgängig (#650).
      // Sonst stünde die beim Erledigen erzeugte nächste Instanz neben der wieder
      // geöffneten Aufgabe - die Serie sähe doppelt aus.
      if (prev.status === 'done' && status !== 'done') {
        undone = discardRecurrenceFollowup(pathId(req), followupSource(prev));
      }

      // Wiederkehrende Aufgabe: nächste Instanz erstellen wenn erledigt
      if (status === 'done' && prev.status !== 'done') {
        spawned = spawnRecurrenceFollowup(db.get().prepare('SELECT * FROM tasks WHERE id = ?').get(pathId(req)));
      }
      // Nach dem Spawn, in derselben Transaktion; die Regel steht im Helfer.
      nextDueDate = nextDueDateAfter(req, prev.id, prev.status, status);
    });

    res.json({
      data: {
        id: pathId(req), status, archived_at: prev.archived_at,
        next_due_date: nextDueDate,
      },
    });

    if (pending || undone || spawned) pushToCalDAV('Statuswechsel');
  });
}

export function registerArchiveCheckRoutes(router: any) {
  // --------------------------------------------------------
  // PATCH /api/v1/tasks/:id/archive
  // Aufgabe ablegen oder zurückholen (#688).
  // Body: { archived: boolean }  (fehlt/true = ablegen, wie bei den Dokumenten)
  // Response: { data: { id, status, archived_at } }
  // --------------------------------------------------------
  router.patch('/:id/archive', validateRequest(), (req: any, res: any) => {
    // Ganze Zeile statt id+status: die Sichtbarkeit und die Sperre stehen in
    // Feldern, die die schmale Auswahl nicht mitbrachte.
    const task = db.get().prepare('SELECT * FROM tasks WHERE id = ?').get(pathId(req));
    if (!task) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    // 404 statt 403: ob es die Aufgabe gibt, ist selbst schon eine Auskunft.
    // Dieser Weg hat das nie geprueft - eine geratene id genuegte, um eine
    // fremde private Aufgabe abzulegen (Muster aus #769).
    if (!rowVisible(db.get(), 'tasks', task, req.authUserId || req.session.userId)) {
      return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    }
    // Ablegen nimmt die Aufgabe allen aus der Ansicht (#830).
    if (!mayEditTaskDefinition(task, req)) return res.status(403).json(LOCKED_ERROR);
    // `archived` ist ein Boolean oder fehlt: das prueft das Schema der Operation
    // (#2810, TaskArchiveInput), bevor der Handler laeuft.

    // Der Status bleibt unangetastet - eine zurückgeholte Aufgabe steht wieder
    // genau dort, wo sie beim Ablegen stand.
    const archivedAt = setArchived(task.id, req.body.archived !== false);
    res.json({ data: { id: task.id, status: task.status, archived_at: archivedAt } });
  });

  /**
   * PATCH /api/v1/tasks/:id/check
   * Einen Checklisten-Eintrag in der Beschreibung ab- oder anhaken, ohne den
   * Rest des Textes zu berühren (#917).
   *
   * DIESELBE REGEL WIE BEI DEN NOTIZEN, NICHT EINE ZWEITE. `toggleChecklistLine`
   * kommt aus public/shared/markdown-checklist.ts - derselben Datei, nach der der
   * Renderer im Browser entscheidet, welche Zeile überhaupt ein Kästchen bekommt.
   * Wären das zwei Regeln, gäbe es eine Zeile, die gezeichnet, aber nicht
   * geschrieben wird (#704 hat das für die Notizen schon entschieden).
   *
   * WARUM NICHT ÜBER PUT: PUT schreibt die ganze Aufgabe. Zwei Mitglieder, die im
   * selben Moment verschiedene Punkte derselben Liste abhaken, ließen damit den
   * letzten Schreiber gewinnen - der andere Haken verschwände still. Hier ändert
   * der Server genau eine Zeile des gespeicherten Standes.
   *
   * WARUM DIE SPERRE HIER NICHT GILT (#830). Gesperrt ist, was die Aufgabe zu dem
   * macht, was sie ist - nicht der Vermerk, wie weit sie gediehen ist. Genau
   * dieselbe Grenze zieht `PATCH /:id/status`, der ebenfalls ohne
   * `mayEditTaskDefinition` auskommt: abhaken darf jeder, der die Aufgabe sieht.
   * Ein Haken in einer Checkliste ist derselbe Vorgang eine Ebene tiefer, und
   * `toggleChecklistLine` kann konstruktionsbedingt nichts anderes ändern als das
   * eine Zeichen zwischen den Klammern. Die SICHTBARKEIT gilt dagegen sehr wohl:
   * eine geratene id darf keine fremde private Aufgabe anfassen (Muster aus #769).
   *
   * Body: { line: number, checked: boolean, expect?: string }
   * Response: { data: { id, description } } | 409 { code: 409, reason }
   */
  router.patch('/:id/check', validateRequest(), (req: any, res: any) => {
    const id   = pathId(req);
    const task = db.get().prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    if (!task) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    // 404 statt 403: ob es die Aufgabe gibt, ist selbst schon eine Auskunft.
    if (!rowVisible(db.get(), 'tasks', task, req.authUserId || req.session.userId)) {
      return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    }

    // `line` (Ganzzahl >= 0), `checked` (Boolean) und `expect` (Text oder null)
    // prueft das Schema der Operation, bevor der Handler laeuft (#2810,
    // TaskCheckInput); toggleChecklistLine prueft die Zeile ohnehin selbst.
    const { line, checked, expect } = req.body;

    const result = toggleChecklistLine(task.description, line, checked, expect);
    if (!result.ok) {
      return res.status(409).json({
        error: 'The task has changed in the meantime.',
        code:  409,
        reason: result.reason,
      });
    }

    // `changed: false` heißt, der Punkt stand schon so - dann bleibt die Zeile
    // unangetastet, sonst zöge ein folgenloser Tap `updated_at` hoch und
    // meldete der CalDAV-Gegenstelle eine Änderung, die keine ist.
    let pending = false;
    if (result.changed) {
      withTx(db.get(), () => {
        db.get().prepare('UPDATE tasks SET description = ? WHERE id = ?').run(result.content, id);
        // Die Beschreibung ist ein gespiegeltes Feld: ohne diesen Marker bliebe
        // ein Haken auf einer CalDAV-Aufgabe lokal und der nächste Inbound
        // überschriebe ihn wieder.
        pending = markTodoOutbound('tasks', task, { ...task, description: result.content });
      });
    }

    res.json({ data: { id, description: result.content } });

    if (pending) pushToCalDAV('Checklisten-Haken');
  });
}
