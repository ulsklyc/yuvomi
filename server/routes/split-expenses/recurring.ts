/**
 * Module: Split Expenses - recurring
 * Purpose: wiederkehrende Ausgaben, registered by registerRecurringRoutes on the one router in index.ts.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { decorateMoney, membershipRefusal, minorToDecimal, splitSnapshot } from '../../services/split-expenses.js';
import { nextRunNotBefore, unbookableReason } from '../../services/split-expenses-scheduler.js';
import { todayKey } from '../../utils/timezone.js';
import { validateRequest } from '../../api/validate-request.ts';
import { Refusal, activity, archivedRefusal, canManageGroup, expenseSnapshot, mayChangeGroupRecord, parseBudgetCategory, parseExpenseBody, pathId, requireGroupAccess, sendRefusal, sendWriteFailure, userId } from './core.ts';

const RECURRING_SELECT = `
  SELECT r.*, u.display_name AS payer_name
  FROM recurring_expenses r
  LEFT JOIN users u ON u.id = r.payer_id
`;

/**
 * Eine Serie, wie sie dieser Anfrage gezeigt wird (#1647). Neben der Zeile:
 *
 * - `participants` / `splits`: die gespeicherte Aufteilung als EINGABE (wie sie
 *   `splitSnapshot` beim Anlegen abgelegt hat), damit ein Bearbeiten-Dialog sie
 *   vorbelegen kann, ohne `split_snapshot` selbst zu lesen. Ein Snapshot, der
 *   kein JSON ist, gibt leere Listen - der Grund steht dann in `blocked_reason`.
 * - `blocked_reason`: warum der Buchungslauf sie am naechsten Termin pausieren
 *   wuerde (`split_invalid`, `not_a_member`) oder null. Am heutigen Stand
 *   gemessen, mit der Rechnung des Laufs (`unbookableReason`).
 * - `can_edit`: ob DIESER Nutzer sie aendern, loeschen, pausieren und
 *   fortsetzen darf - die Regel der Ausgaben (`mayChangeGroupRecord`). Vom
 *   Server, damit die Oberflaeche sie nicht nachbaut; das Modulrecht fragt sie
 *   selbst.
 * - `failed_at` (Spalte, #1746): seit wann der Lauf sie unerwartet nicht
 *   buchen kann, oder null. Sie bleibt dabei unpausiert und wird stuendlich
 *   neu versucht; die Zeile sagt das.
 * - `missed_count` / `resume_date`: nur an einer pausierten Serie. Wie viele
 *   Termine ein Fortsetzen ohne `missed: "book"` ueberspringt und auf welchem
 *   Termin es landet - dieselbe Rechnung, die die Pause-Route faehrt.
 */
function recurringForViewer(row: any, req: any, manages: boolean, today: string) {
  const stored = storedSplitInput(row);
  const resume = row.paused_at ? nextRunNotBefore(row.next_run_date, row.frequency, today, row.anchor_day) : null;
  return {
    ...decorateMoney(row),
    participants: stored.participants ?? [],
    splits: stored.splits,
    blocked_reason: unbookableReason(db.get(), row),
    can_edit: mayChangeGroupRecord(row, req, manages),
    missed_count: resume ? resume.skipped : 0,
    resume_date: resume ? resume.date : null,
  };
}

/**
 * Die gespeicherte Aufteilung einer Serie als Eingabe: Beteiligte und Wert je
 * Person. EINE Lesart fuer die Liste und fuer das Bearbeiten - der Dialog zeigt
 * die Beteiligten, die ein PUT ohne `participants` stehen laesst.
 *
 * Gelesen wird auch die Altform, eine Liste fertiger Anteile
 * (`[{ user_id, amount_minor }]`, so stand es im Demo-Seed): ihre Personen SIND
 * die Beteiligten. Der Buchungslauf liest sie nicht (`split_invalid`), aber
 * fiele sie hier auf "niemand", truege nach dem ersten Speichern der Zahler
 * allein alles. `participants: null` heisst: nicht lesbar.
 */
export function storedSplitInput(row: any) {
  let snapshot = null;
  try { snapshot = JSON.parse(row.split_snapshot || '{}'); } catch { /* unlesbar */ }
  if (Array.isArray(snapshot)) {
    const ids = snapshot.map((entry) => Number(entry?.user_id)).filter((id) => Number.isInteger(id) && id > 0);
    return { participants: ids.length ? [...new Set(ids)] : null, splits: [] };
  }
  return {
    participants: Array.isArray(snapshot?.participants) ? snapshot.participants : null,
    splits: Array.isArray(snapshot?.splits) ? snapshot.splits : [],
  };
}

function recurringResponse(id: number, req: any) {
  const row = db.get().prepare(`${RECURRING_SELECT} WHERE r.id = ?`).get(id);
  return recurringForViewer(row, req, canManageGroup(row.group_id, req), todayKey(db.get()));
}

/**
 * Die Pruefung einer Serie - EINE fuer Anlegen und Bearbeiten (#1647): Titel,
 * Betrag und Datum wie bei einer Ausgabe, der Rhythmus, die Mitgliedschaft von
 * Zahler und Beteiligten, und die Aufteilung durch `splitSnapshot`. Was hier
 * nicht wirft, bucht der Lauf mit denselben Werten.
 *
 * Der Rhythmus ist ein Wert aus FREQUENCIES: beim Anlegen Pflicht im Schema,
 * beim Bearbeiten der geschickte (Schema) oder der gespeicherte (CHECK der
 * Spalte) (#2810). `participants` ist eine Liste (Schema bzw.
 * storedSplitInput) oder fehlt.
 *
 * An den Parser der Ausgabe gehen NUR die Felder, die das Schema einer Serie
 * nennt (RECURRING_CREATE/_UPDATE). Felder, die es nicht nennt, ignoriert die
 * Pruefung, statt sie abzuweisen; eine Serie kennt keinen umgerechneten
 * Betrag, und ein `converted_currency` aus dem Rumpf erreichte sonst
 * ungeprueft parseMoneyToMinor() (Codex an #2840).
 */
function parseRecurringBody(body: Record<string, any>, groupId: number, fallbackCurrency: string, fallbackPayerId: number) {
  const parsed = parseExpenseBody({
    title: body.title,
    amount: body.amount,
    description: body.description,
    currency: body.currency,
    split_method: body.split_method,
    category: body.category,
    expense_date: body.next_run_date,
  }, fallbackCurrency);
  const frequency = body.frequency;
  const payerId = Number(body.payer_id || fallbackPayerId);
  const participants = body.participants ?? [payerId];
  const refusal = membershipRefusal(db.get(), groupId, payerId, participants);
  if (refusal) throw new Refusal(400, refusal);
  // Dieselbe Pruefung wie bei einer Ausgabe, hier VOR dem ersten Termin: der
  // Buchungslauf rechnet den Snapshot spaeter ohne Nutzer vor dem Bildschirm
  // durch, und eine Serie, die dort wirft, haelt den ganzen Lauf an.
  // Gespeichert wird die gepruefte Fassung, nicht der Request.
  const snapshot = splitSnapshot({ method: parsed.method, amountMinor: parsed.amountMinor, currency: parsed.currency, participants, splits: body.splits });
  return { parsed, frequency, payerId, snapshot };
}

// Was mit den Terminen geschieht, die vor heute liegen: beim Fortsetzen die
// waehrend der Pause faelligen, beim Anlegen und Verlegen die zwischen dem
// gesetzten Datum und heute (#1748). `skip` heisst: ab dem ersten Termin, der
// nicht vor heute liegt; `book`: der Lauf bucht sie nach.
/**
 * `missed` aus dem Aufruf, oder null, wenn er es nicht nennt. Beim Anlegen und
 * Verlegen (#1748) laesst null das Datum stehen wie vor der Frage: der Lauf
 * bucht dann je Lauf einen versaeumten Termin nach, und ein Client, der die
 * Frage nicht kennt, verhaelt sich wie bisher. Jeden anderen Wert weist das
 * Schema ab (`invalid_missed`, #2810).
 */
function parseMissed(body: Record<string, any>) {
  return body.missed ?? null;
}

/**
 * Der Termin, auf dem eine angelegte oder verlegte Serie steht (#1748). Mit
 * `skip` und einem Datum vor heute der erste Termin ab heute, gezaehlt mit der
 * Rechnung des Laufs und dem Ankertag des gesetzten Datums - derselben, mit der
 * der Dialog die Frage stellt (public/shared/interval-date.ts). Sonst das Datum.
 */
function startingRunDate(date: string, frequency: string, anchorDay: number, missed: string | null) {
  if (missed !== 'skip') return date;
  return nextRunNotBefore(date, frequency, todayKey(db.get()), anchorDay as any).date;
}

/** Eine Serie samt Zugang: null, wenn es sie nicht gibt oder die Gruppe dem Aufrufer verschlossen ist. */
function loadRecurring(id: number, req: any) {
  const row = db.get().prepare('SELECT * FROM recurring_expenses WHERE id = ?').get(id);
  if (!row || !requireGroupAccess(row.group_id, req)) return null;
  return row;
}

export function registerRecurringRoutes(router: any) {
  router.get('/groups/:id/recurring', validateRequest(), (req: any, res: any) => {
    const groupId = pathId(req);
    if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    const manages = canManageGroup(groupId, req);
    const today = todayKey(db.get());
    const rows = db.get().prepare(`${RECURRING_SELECT} WHERE r.group_id = ? ORDER BY r.paused_at IS NOT NULL ASC, r.next_run_date ASC, r.id ASC`).all(groupId)
      .map((row: any) => recurringForViewer(row, req, manages, today));
    res.json({ data: rows });
  });

  router.post('/groups/:id/recurring', validateRequest(), (req: any, res: any) => {
    try {
      const groupId = pathId(req);
      const group = requireGroupAccess(groupId, req);
      if (!group) return res.status(404).json({ error: 'Group not found.', code: 404 });
      const archived = archivedRefusal(groupId);
      if (archived) return sendRefusal(res, archived);
      const missed = parseMissed(req.body);
      const { parsed, frequency, payerId, snapshot } = parseRecurringBody(req.body, groupId, group.default_currency, userId(req));
      // Der Ankertag (#1721): der Tag des ersten Termins ist der Tag, fuer den
      // die Serie gedacht ist. Der Lauf klemmt in kuerzeren Monaten aufs
      // Monatsende und hebt danach wieder auf diesen Tag (31 -> 28/29 -> 31).
      // Gesetzt wird er hier und beim Bearbeiten (PUT /recurring/:id), sobald
      // dort Datum oder Rhythmus wechseln; das Fortsetzen zaehlt nur weiter.
      // Ein Datum vor heute fragt der Dialog wie das Fortsetzen (#1748): mit
      // `missed: "skip"` steht die Serie auf ihrem ersten Termin ab heute, der
      // Anker bleibt der Tag des eingegebenen Datums.
      const anchorDay = Number(parsed.expenseDate.slice(8, 10));
      const nextRunDate = startingRunDate(parsed.expenseDate, frequency, anchorDay, missed);
      const result = db.get().prepare(`
      INSERT INTO recurring_expenses
        (group_id, title, description, amount_minor, currency, payer_id, category, budget_category, split_method, split_snapshot, frequency, next_run_date, anchor_day, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(groupId, parsed.title, parsed.description, parsed.amountMinor, parsed.currency, payerId, parsed.category, parseBudgetCategory(req.body.budget_category), parsed.method, JSON.stringify(snapshot), frequency, nextRunDate, anchorDay, userId(req));
      activity(groupId, userId(req), 'recurring_created', 'recurring_expense', result.lastInsertRowid, { title: parsed.title, frequency });
      res.status(201).json({ data: recurringResponse(result.lastInsertRowid, req) });
    } catch (err) {
      sendWriteFailure(res, err);
    }
  });

  /**
   * Bearbeiten einer Serie (#1647). Wer darf: die Regel der Ausgaben
   * (`mayChangeGroupRecord`, wie Pausieren). Was gilt: die Pruefung des Anlegens
   * (`parseRecurringBody`) - eine Serie laesst sich nicht in einen Zustand
   * bearbeiten, den das Anlegen abgewiesen haette.
   *
   * EIN TEIL-UPDATE, DURCHGEHEND. Jedes Feld, das der Aufruf weglaesst, bleibt,
   * wie es ist - auch Aufteilungsart, `splits`, Kategorie und Notiz. Geprueft
   * wird trotzdem die GANZE Serie: der Aufruf wird ueber die gespeicherte Zeile
   * gelegt, und diese Fassung laeuft durch die Pruefung des Anlegens. Wer nur den
   * Betrag einer exakt geteilten Serie aendert, bekommt deshalb 400 (die Anteile
   * ergeben ihn nicht mehr), statt einer Serie, die der Lauf pausiert. Die Notiz
   * leert, wer `description` ausdruecklich als `null` oder "" schickt.
   *
   * Bereits gebuchte Ausgaben bleiben, wie sie sind: der Lauf kopiert die Serie
   * in jede Buchung, es gibt keinen Verweis zurueck, dem eine Aenderung folgte.
   *
   * EIN GEBUCHTER TERMIN WIRD NICHT NOCH EINMAL AUSGELOEST. Ein Termin, den der
   * Aufruf SETZT (er weicht vom gespeicherten ab), muss nach der letzten Buchung
   * der Serie liegen - dem spaetesten `expense_date` ihrer Ausgaben, geloeschte
   * eingeschlossen: der Lauf hat diesen Tag gebucht, ob die Buchung noch steht
   * oder nicht. Sonst reichte ein Dialog, der vor dem letzten Lauf geoeffnet
   * wurde und seinen alten Termin zurueckschickt, um denselben Tag ein zweites
   * Mal zu buchen. Antwort 400 mit `reason: "next_run_not_after_last_booking"`
   * und `last_booked`; den Satz dazu schreibt die Oberflaeche.
   *
   * Der Ankertag folgt dem Datum nur, wenn sich Datum oder Rhythmus AENDERN: eine
   * Serie am 31. steht im Februar auf dem 28., und ein Speichern, das nur den
   * Titel aendert, liesse sie sonst fuer immer auf dem 28. (#1721).
   *
   * EIN GESETZTER TERMIN VOR HEUTE nimmt `missed` wie das Anlegen (#1748):
   * `skip` stellt die Serie auf ihren ersten Termin ab heute, `book` und ein
   * Aufruf ohne `missed` lassen das Datum stehen. Ohne Verlegung zaehlt `missed`
   * nicht - ein faelliger Termin, den niemand angefasst hat, rueckt nicht still
   * weiter.
   *
   * Ein unerwarteter Fehlschlag des Laufs (`failed_at`, #1746) wird geleert:
   * wer die Serie bearbeitet hat, hat sie gesehen, und der naechste Lauf misst
   * neu. Scheitert sie wieder, steht er wieder da.
   *
   * `paused_at` bleibt: wer eine automatisch pausierte Serie repariert, setzt sie
   * danach selbst fort und entscheidet dabei ueber die versaeumten Termine.
   *
   * Lesen, Pruefen und Schreiben stehen in EINER Transaktion, der Handler laeuft
   * ohne await: gemessen wird an der Zeile und der letzten Buchung, die auch
   * geschrieben werden.
   */
  router.put('/recurring/:id', validateRequest(), (req: any, res: any) => {
    try {
      const id = pathId(req);
      // Ein Objekt, Pflicht (Schema, #2810); jedes Feld ein Wert seiner Liste
      // bzw. seines Typs oder nicht da.
      const sent = req.body;
      const given = (key: string) => sent[key] !== undefined;
      const missed = parseMissed(sent);
      withTx(db.get(), () => {
        const existing = loadRecurring(id, req);
        if (!existing) throw new Refusal(404, 'Recurring expense not found.');
        if (!mayChangeGroupRecord(existing, req)) throw new Refusal(403, 'Not authorized.');
        const archived = archivedRefusal(existing.group_id);
        if (archived) throw archived;
        const stored = storedSplitInput(existing);
        const body = {
          title: sent.title ?? existing.title,
          amount: sent.amount ?? minorToDecimal(existing.amount_minor, existing.currency),
          // Ohne `currency` gilt die der Serie - ueber den Rueckfall des Parsers
          // unten, nicht die Standardwaehrung der Gruppe.
          currency: sent.currency,
          description: given('description') ? sent.description : existing.description,
          split_method: sent.split_method ?? existing.split_method,
          payer_id: sent.payer_id,
          frequency: sent.frequency || existing.frequency,
          next_run_date: sent.next_run_date || existing.next_run_date,
          participants: sent.participants ?? stored.participants ?? undefined,
          splits: sent.splits ?? stored.splits,
        };
        const { parsed, frequency, payerId, snapshot } = parseRecurringBody(body, existing.group_id, existing.currency, existing.payer_id);
        // Die Kategorie laeuft nicht durch den Standard des Parsers (`general`),
        // wenn der Aufruf sie gar nicht nennt.
        const category = sent.category ?? existing.category;
        const budgetCategory = parseBudgetCategory(sent.budget_category, existing.budget_category ?? null);
        const dateMoved = parsed.expenseDate !== existing.next_run_date;
        if (dateMoved) {
          const lastBooked = db.get().prepare('SELECT MAX(expense_date) AS date FROM expenses WHERE recurring_rule_id = ?').get(existing.id)?.date || null;
          if (lastBooked && parsed.expenseDate <= lastBooked) {
            const refusal = new Refusal(400, `next_run_date must be after the last booked date (${lastBooked}).`, 'next_run_not_after_last_booking');
            refusal.extra = { last_booked: lastBooked };
            throw refusal;
          }
        }
        const anchorDay = dateMoved || frequency !== existing.frequency ? Number(parsed.expenseDate.slice(8, 10)) : existing.anchor_day;
        // `missed` gilt nur fuer einen Termin, den der Aufruf SETZT: ein
        // faelliger Termin, den niemand angefasst hat, rueckt nicht still weiter.
        const nextRunDate = dateMoved ? startingRunDate(parsed.expenseDate, frequency, anchorDay, missed) : parsed.expenseDate;
        db.get().prepare(`
        UPDATE recurring_expenses
        SET title = ?, description = ?, amount_minor = ?, currency = ?, payer_id = ?, category = ?, budget_category = ?,
            split_method = ?, split_snapshot = ?, frequency = ?, next_run_date = ?, anchor_day = ?, failed_at = NULL
        WHERE id = ?
      `).run(parsed.title, parsed.description, parsed.amountMinor, parsed.currency, payerId, category, budgetCategory, parsed.method, JSON.stringify(snapshot), frequency, nextRunDate, anchorDay, existing.id);
        activity(existing.group_id, userId(req), 'recurring_edited', 'recurring_expense', existing.id, expenseSnapshot(parsed.title, parsed.amountMinor, parsed.currency));
      });
      res.json({ data: recurringResponse(id, req) });
    } catch (err) {
      sendWriteFailure(res, err);
    }
  });

  /**
   * Loeschen einer Serie (#1647): die Zeile faellt, kuenftige Termine entstehen
   * nicht mehr. Was der Lauf schon gebucht hat, bleibt unberuehrt - Ausgaben,
   * Anteile, Ledger und Salden. `expenses.recurring_rule_id` der gebuchten
   * Ausgaben bleibt stehen (kein Fremdschluessel, und `recurring_expenses.id` ist
   * AUTOINCREMENT, die Nummer wird nie neu vergeben): sie sagen weiter, dass sie
   * aus einer Serie stammen. Titel und Betrag haelt der Verlaufseintrag fest, die
   * Zeile gibt es danach nicht mehr.
   */
  router.delete('/recurring/:id', validateRequest(), (req: any, res: any) => {
    const existing = loadRecurring(pathId(req), req);
    if (!existing) return res.status(404).json({ error: 'Recurring expense not found.', code: 404 });
    if (!mayChangeGroupRecord(existing, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    const archived = archivedRefusal(existing.group_id);
    if (archived) return sendRefusal(res, archived);
    withTx(db.get(), () => {
      db.get().prepare('DELETE FROM recurring_expenses WHERE id = ?').run(existing.id);
      activity(existing.group_id, userId(req), 'recurring_deleted', 'recurring_expense', existing.id, expenseSnapshot(existing.title, existing.amount_minor, existing.currency));
    });
    res.json({ data: { ok: true } });
  });

  router.post('/recurring/:id/pause', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    const row = loadRecurring(id, req);
    if (!row) return res.status(404).json({ error: 'Recurring expense not found.', code: 404 });
    if (!mayChangeGroupRecord(row, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    const archived = archivedRefusal(row.group_id);
    if (archived) return sendRefusal(res, archived);
    // `skip`, `book`, null oder nichts; jeden anderen Wert weist das Schema ab
    // (`invalid_missed`, #2810).
    const missed = req.body?.missed ?? 'skip';
    // Lesen und Schreiben in EINER Transaktion: ob pausiert oder fortgesetzt
    // wird und von welchem Termin aus gezaehlt wird, entscheidet die Zeile, die
    // hier gelesen wird, nicht die von vor der Rechtepruefung.
    const database = db.get();
    const updated = withTx(database, () => {
      const current = database.prepare('SELECT * FROM recurring_expenses WHERE id = ?').get(id);
      if (!current) return null;
      if (!current.paused_at) {
        database.prepare("UPDATE recurring_expenses SET paused_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?").run(id);
        activity(current.group_id, userId(req), 'recurring_paused', 'recurring_expense', id);
      } else {
        // Fortsetzen ueberspringt, was waehrend der Pause faellig gewesen
        // waere (#1647). Bliebe `next_run_date` stehen, buchte der stuendliche
        // Lauf je Lauf einen versaeumten Termin mit Originaldatum nach: sechs
        // Monate Pause wurden sechs Ausgaben in sechs Stunden. `missed: "book"`
        // behaelt genau das. "Heute" ist der Tag des Haushalts, derselbe, an
        // dem der Lauf Faelligkeit misst.
        const next = missed === 'book'
          ? { date: current.next_run_date, skipped: 0 }
          : nextRunNotBefore(current.next_run_date, current.frequency, todayKey(database), current.anchor_day);
        database.prepare('UPDATE recurring_expenses SET paused_at = NULL, next_run_date = ? WHERE id = ?').run(next.date, id);
        activity(current.group_id, userId(req), 'recurring_resumed', 'recurring_expense', id, next.skipped ? { skipped: next.skipped } : {});
      }
      return true;
    });
    if (!updated) return res.status(404).json({ error: 'Recurring expense not found.', code: 404 });
    res.json({ data: recurringResponse(id, req) });
  });
}
