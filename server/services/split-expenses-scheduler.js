/**
 * Module: Split Expenses Scheduler
 * Purpose: Generate due recurring shared expenses idempotently.
 */

import { runDbJob } from '../utils/db-job.ts';
import { createLogger } from '../logger.js';
import { withTx } from '../db/tx.ts';
import { buildSplits, insertExpenseLedger, membershipRefusal, SplitInputError } from './split-expenses.js';
import { isActiveAccount } from './household-members.js';
import { todayKey } from '../utils/timezone.js';
import { addInterval, nextRunNotBefore } from '../utils/interval-date.js';

const log = createLogger('SplitExpenseScheduler');

// Der Schritt einer Serie (`addInterval`) und das Zaehlen bis zum ersten Termin
// ab heute (`nextRunNotBefore`) stehen in server/utils/interval-date.js: die
// Taschengeld-Gutschrift (#1734) rueckt durch dieselbe Rechnung weiter, und
// eine zweite daneben muesste dieser erst wieder gleichen.

function insertActivity(database, groupId, actorId, type, entityType, entityId, metadata = {}) {
  database.prepare(`
    INSERT INTO expense_activity (group_id, actor_id, type, entity_type, entity_id, metadata)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(groupId, actorId, type, entityType, entityId, JSON.stringify(metadata));
}

// Warum eine Serie sich an diesem Termin nicht buchen laesst. `reason` geht in
// den Verlaufseintrag der Gruppe.
class RecurringNotBookable extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'RecurringNotBookable';
    this.reason = reason;
  }
}

function readSnapshot(recurring) {
  let snapshot;
  try {
    snapshot = JSON.parse(recurring.split_snapshot || '{}');
  } catch {
    throw new RecurringNotBookable('split_invalid', 'split_snapshot is not valid JSON.');
  }
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new RecurringNotBookable('split_invalid', 'split_snapshot is not an object.');
  }
  return snapshot;
}

// Die Anteile, die diese Serie HEUTE buchen wuerde - oder der Wurf, der sagt,
// warum nicht. Die EINE Rechnung fuer den Buchungslauf und fuer die Frage der
// Liste, ob eine Serie buchbar ist (`unbookableReason`, #1647): eine zweite
// Pruefung daneben zeigte "buchbar" an, waehrend der Lauf pausiert.
function resolveRecurringSplits(database, recurring) {
  const snapshot = readSnapshot(recurring);
  const participants = Array.isArray(snapshot.participants) ? snapshot.participants : [recurring.payer_id];
  const splits = buildSplits({
    method: recurring.split_method,
    amountMinor: recurring.amount_minor,
    currency: recurring.currency,
    participants,
    splits: snapshot.splits || [],
  });
  // Mitgliedschaft an JEDEM Termin, mit der Regel der Routen: beim Anlegen war
  // sie geprueft, aber wer seither die Gruppe verlassen hat (oder dessen Konto
  // geloescht ist), bekaeme sonst weiter Schulden in eine Gruppe gebucht, die
  // er nicht mehr sieht. Nach buildSplits, weil erst dort feststeht, dass die
  // Beteiligten ueberhaupt IDs sind.
  const refusal = membershipRefusal(database, recurring.group_id, recurring.payer_id, splits.map((split) => split.user_id));
  if (refusal) throw new RecurringNotBookable('not_a_member', refusal);
  // A deactivated account keeps its row in the group, so the balances stay, but
  // nothing new is booked in its name (#3783).
  const people = [recurring.payer_id, ...splits.map((/** @type {{ user_id: number }} */ split) => split.user_id)];
  if (people.some((/** @type {number} */ id) => !isActiveAccount(database, id))) {
    throw new RecurringNotBookable('former_member', 'The payer or a participant is deactivated.');
  }
  return splits;
}

function generateRecurringExpense(database, recurring) {
  const splits = resolveRecurringSplits(database, recurring);
  const expenseId = database.prepare(`
    INSERT INTO expenses
      (group_id, title, description, amount_minor, currency, converted_amount_minor, converted_currency,
       payer_id, category, budget_category, split_method, expense_date, recurring_rule_id, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    recurring.group_id,
    recurring.title,
    recurring.description,
    recurring.amount_minor,
    recurring.currency,
    recurring.amount_minor,
    recurring.currency,
    recurring.payer_id,
    recurring.category,
    // Die Budget-Kategorie der Serie (R24, E12, Migration 271) geht an jede
    // gebuchte Ausgabe mit.
    recurring.budget_category ?? null,
    recurring.split_method,
    recurring.next_run_date,
    recurring.id,
    recurring.created_by,
  ).lastInsertRowid;

  const insertSplit = database.prepare('INSERT INTO expense_splits (expense_id, user_id, amount_minor, currency) VALUES (?, ?, ?, ?)');
  for (const split of splits) insertSplit.run(expenseId, split.user_id, split.amount_minor, split.currency);

  // Dieselbe Buchungsregel wie die Route (#1444), aus der gespeicherten Zeile
  // gelesen statt aus der Serie: so bucht der Lauf, was in `expenses` steht.
  const expense = database.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId);
  insertExpenseLedger(database, expense, splits);

  insertActivity(database, recurring.group_id, recurring.created_by, 'recurring_generated', 'expense', expenseId, { recurring_expense_id: recurring.id, title: recurring.title });
  database.prepare('UPDATE recurring_expenses SET next_run_date = ? WHERE id = ?')
    .run(addInterval(recurring.next_run_date, recurring.frequency, recurring.anchor_day), recurring.id);
  return expenseId;
}

// Welche Fehler bedeuten "DIESE Serie ist unbuchbar" - nur die pausieren sie.
// Erkannt am Typ, nie am Meldungstext. Ein SQLite-Code steht bewusst nicht
// dabei: das geloeschte Konto eines Beteiligten faengt die Mitgliedspruefung
// (die Mitgliedszeile faellt per CASCADE mit), bevor ein Fremdschluessel
// verletzt wird. Alles andere (TypeError, ReferenceError, SQLite) ist ein Fehler im
// Code oder in der Umgebung: er liefert null, die Serie bleibt unpausiert, und
// der naechste Lauf versucht sie wieder. Schluckte der Lauf ihn als "Serie
// kaputt", schaltete ein Bug still gesunde Serien ab. Sichtbar wird er an der
// Zeile (`failed_at`, rememberFailure, #1746).
function pauseReason(err) {
  if (err instanceof RecurringNotBookable) return err.reason;
  if (err instanceof SplitInputError) return 'split_invalid';
  return null;
}

// Warum der Lauf diese Serie am naechsten Termin pausieren wuerde, oder null.
// Derselbe Grund, den `recurring_auto_paused` in den Verlauf schreibt - hier
// aber am HEUTIGEN Stand gemessen: nach einer Bearbeitung, die die Aufteilung
// repariert, ist er weg, auch wenn die Serie noch pausiert ist. Ein Fehler, der
// kein "unbuchbar" ist, wird weitergeworfen wie im Lauf.
function unbookableReason(database, recurring) {
  try {
    resolveRecurringSplits(database, recurring);
    return null;
  } catch (err) {
    const reason = pauseReason(err);
    if (!reason) throw err;
    return reason;
  }
}

// Pausiert die Serie und schreibt den Grund in den Verlauf der Gruppe - die App
// zeigt Serien nirgends sonst, ohne den Eintrag stuende er nur im Serverlog.
// `actor_id` NULL: das war niemand, die App zeigt dafuer "System".
function pauseUnbookable(database, recurring, reason) {
  withTx(database, () => {
    // Der Grund ersetzt einen unerwarteten Fehlschlag von vorher (#1746): die
    // Zeile nennt dann ihn.
    const paused = database.prepare("UPDATE recurring_expenses SET paused_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), failed_at = NULL WHERE id = ? AND paused_at IS NULL").run(recurring.id);
    if (!paused.changes) return;
    insertActivity(database, recurring.group_id, null, 'recurring_auto_paused', 'recurring_expense', recurring.id, { title: recurring.title, reason });
  });
}

// Merkt sich den ersten unerwarteten Fehlschlag einer Serie (#1746). Die Serie
// bleibt unpausiert (siehe pauseReason), aber nicht mehr unsichtbar: die Zeile
// zeigt "wird stuendlich neu versucht", bis eine Buchung oder ein Bearbeiten
// den Zeitpunkt leert. Weitere Fehlschlaege lassen ihn stehen - er sagt, SEIT
// wann. Ein eigener Schritt nach dem Zurueckrollen der Buchung; scheitert auch
// er, bleibt es beim Serverlog wie zuvor.
function rememberFailure(database, recurring) {
  try {
    database.prepare("UPDATE recurring_expenses SET failed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ? AND failed_at IS NULL").run(recurring.id);
  } catch (err) {
    log.error(`Recurring split expense ${recurring.id}: failure could not be recorded:`, err);
  }
}

// `today` in der Haushaltszone (#829): eine wiederkehrende Ausgabe mit
// next_run_date = heute wurde westlich von UTC schon am Vorabend gebucht, weil
// der UTC-Tag dort bereits der folgende ist - die Buchung trug dann das
// Vortagsdatum ihres eigenen Laufs.
//
// Serien einer archivierten Gruppe (#1747) bucht der Lauf nicht und pausiert sie
// auch nicht: sie bleiben unberuehrt, und das Wiederherstellen der Gruppe
// rueckt sie hinter die Luecke (POST /groups/:id/unarchive).
//
// Jede Serie bucht in ihrer EIGENEN Transaktion. Frueher war es eine fuer den
// ganzen Lauf: eine einzige unbuchbare Serie rollte alle zurueck, kein Termin
// rueckte vor, und jede Stunde scheiterte der Lauf an derselben Serie neu.
//
// A run books at most 100 dates, and everybody gets a turn: first the oldest date
// of each account in each group, then the second oldest of each, and so on. By
// date alone, one long backlog would keep the rent of everybody else waiting.
//
// `book` ist die Naht fuer den Test der Fehlerrichtung, sonst immer
// generateRecurringExpense.
/**
 * @param {ReturnType<typeof import('../db.js').get>} database - die Verbindung des Laufs (S-E3): auch der Tag kommt aus ihr
 * @param {string} [today] - der Tag des Laufs, sonst heute in der Haushaltszone
 * @param {typeof generateRecurringExpense} [book]
 */
function processDueRecurringExpenses(database, today, book = generateRecurringExpense) {
  const day = today ?? todayKey(database);
  const due = database.prepare(`
    SELECT r.*
    FROM recurring_expenses r
    JOIN expense_groups g ON g.id = r.group_id
    WHERE r.paused_at IS NULL AND r.next_run_date <= ? AND g.status = 'active'
    ORDER BY ROW_NUMBER() OVER (PARTITION BY r.group_id, r.created_by ORDER BY r.next_run_date, r.id), r.next_run_date, r.id
    LIMIT 100
  `).all(day);
  const result = { generated: 0, paused: 0, failed: 0 };
  for (const recurring of due) {
    try {
      withTx(database, () => {
        book(database, recurring);
        // Gebucht: ein Fehlschlag von vorher ist vorbei (#1746). In derselben
        // Transaktion, damit Buchung und Zustand der Zeile zusammen gelten.
        if (recurring.failed_at) database.prepare('UPDATE recurring_expenses SET failed_at = NULL WHERE id = ?').run(recurring.id);
      });
      result.generated += 1;
    } catch (err) {
      const reason = pauseReason(err);
      if (!reason) {
        result.failed += 1;
        log.error(`Recurring split expense ${recurring.id} failed, left unpaused:`, err);
        rememberFailure(database, recurring);
        continue;
      }
      try {
        pauseUnbookable(database, recurring, reason);
        result.paused += 1;
        log.warn(`Recurring split expense ${recurring.id} paused (${reason}): ${err.message}`);
      } catch (pauseErr) {
        result.failed += 1;
        log.error(`Recurring split expense ${recurring.id} could not be paused:`, pauseErr);
      }
    }
  }
  if (due.length) log.info(`Recurring split expenses: ${result.generated} generated, ${result.paused} paused, ${result.failed} failed.`);
  return result;
}

/**
 * Der Stundenlauf als Job: rein lokal und ohne await, aber waehrend eines
 * Restores gesperrt - der Lauf faellt aus statt am Riegel zu scheitern, der
 * naechste holt nach. Die Verbindung liest runDbJob einmal, nach dem Riegel.
 * Der Timer hat kein eigenes catch: ein Fehler, auch beim Lesen der
 * Verbindung, wird hier geloggt, und der Lauf liefert null.
 */
function runDueRecurringExpenses() {
  return runDbJob((database) => processDueRecurringExpenses(database)).catch((err) => {
    log.error('Recurring split expense generation failed:', err);
    return null;
  });
}

function startScheduler() {
  setInterval(runDueRecurringExpenses, 60 * 60 * 1000).unref();
}

export { generateRecurringExpense, nextRunNotBefore, processDueRecurringExpenses, runDueRecurringExpenses, startScheduler, unbookableReason };
