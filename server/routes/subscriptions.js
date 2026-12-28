import express from 'express';
import { validateRequest } from '../api/validate-request.ts';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { createLogger } from '../logger.js';
import { color, collectErrors, date, num, str, MAX_SHORT, MAX_TEXT, MAX_TITLE } from '../api/formats.ts';
import {
  BILLING_CYCLES,
  CURRENCY_RE,
  addBillingCycle,
  convertAmount,
  monthlyEquivalent,
  occurrencesRemaining,
  parseDateKey,
  reminderDate,
  resolveRenewal,
} from '../services/subscriptions.js';
import { getRates } from '../services/subscription-rates.js';
import { waitingBookings } from '../services/subscription-waiting-bookings.js';
import { noteRenewalNextEntry, rememberRenewal, takeRenewal } from '../services/subscription-renew-undo.js';
import {
  subscriptionBudgetAmount, subscriptionBudgetCurrency, subscriptionBudgetTitle,
} from '../services/subscription-budget-projection.js';
import { refuseWhileRestoring } from '../middleware/restore-gate.js';
import { findLogoOptions } from '../services/subscription-logo.js';
import {
  normalizeObjectVisibility,
  budgetDetailsVisibleWhere,
  canEditEntry,
  resolveBudgetMode,
  visibleWhere,
} from '../authorize/index.ts';
import { dataUrlContentMatches } from '../utils/file-signature.js';
import { budgetFilter, budgetAccountCurrency, listAccounts, validateAccountRef } from './budget/helpers.js';
import { remoteFailure } from '../utils/http.js';
import { todayKey } from '../utils/timezone.js';
import { nextPaymentNotBefore } from '../utils/interval-date.js';
import { householdDisabledModules } from '../services/household-modules.js';
import { remindAtCompareKey, remindAtUtcSql } from '../utils/reminder-schedule.js';

const log = createLogger('Subscriptions');
const router = express.Router();

/**
 * A path id as the number the schema checked: plain decimal digits with an
 * optional minus, at most MAX_PATH_ID (validateRequest(), #2810). `0`, `-0`
 * and `-1` find no subscription, category or payment method (404), a leading zero reaches the row.
 * @param {any} req
 * @param {string} [name]
 * @returns {number}
 */
function pathId(req, name = 'id') {
  return Number(req.params[name]);
}
const URL_RE = /^https?:\/\/[^\s]+$/i;

// Die Kurse fuer die Buchung des Abos, austauschbar fuer test:subscriptions-errors:
// dort verschwindet das Abo genau waehrend dieses await. Der Seam haelt seine
// Form (base, currencies) - die Verbindung holt die Route selbst, wie sie es
// immer tat; getRates() bekommt sie als erstes Argument.
/**
 * @param {string} baseCurrency
 * @param {string[]} currencies
 * @param {{ refresh?: boolean }} [options]
 */
async function bookedRates(baseCurrency, currencies, options) {
  return bookings.afterRates(baseCurrency, () => getRates(db.get(), baseCurrency, currencies, options));
}
let ratesFor = bookedRates;
const bookings = waitingBookings({ connection: () => db.get(), load: loadSubscription, currencyOf: bookingCurrency, isPaid: (row) => isPaid(row), book: (id, rates) => applyBooking(id, rates) });
export function _setRatesForTest(fn) { ratesFor = fn || bookedRates; }
// Die Logo-Suche geht ins Netz; test:subscriptions-errors setzt das Ergebnis.
let logoFinder = findLogoOptions;
export function _setLogoFinderForTest(fn) { logoFinder = fn || findLogoOptions; }

/** Das Abo verschwand, waehrend seine Buchung berechnet wurde (#1909). */
class SubscriptionGoneError extends Error {}

// #1909: die Faelle, die ein Nutzer erreicht, nennen sich mit `reason`; den
// Satz dazu besitzt die App. `error` bleibt der englische Text fuer die API.
function subscriptionGone(res) {
  return res.status(404).json({ error: 'Subscription not found.', code: 404, reason: 'subscriptions_subscription_not_found' });
}

function noExchangeRate(res) {
  return res.status(409).json({ error: 'There is no exchange rate to the currency of the account.', code: 409, reason: 'subscriptions_no_exchange_rate' });
}

/**
 * Die Antwort auf eine oder mehrere Pruefungen. Ein Eintrag ist ein Satz oder
 * `{ error, reason }`. Ein Grund steht nur an einer Absage mit GENAU einem
 * Befund - mehrere zugleich erreicht nur ein Aufrufer der API, und der Satz
 * eines einzelnen Falls waere dort nur die halbe Antwort.
 */
function problemBody(problems) {
  const items = problems.map((item) => (typeof item === 'string' ? { error: item } : item));
  return {
    error: items.map((item) => item.error).join(' '),
    code: 400,
    ...(items.length === 1 && items[0].reason ? { reason: items[0].reason } : {}),
  };
}

/**
 * Gibt es die im Dialog GEWAEHLTE Kategorie und Zahlungsart noch? Wer sie
 * zwischen dem Oeffnen und dem Speichern im Verwalten-Dialog loescht, liess das
 * Schreiben bis #1909 am Fremdschluessel scheitern - als 500. Jetzt ist es der
 * Fall, den der Dialog erklaert: er bleibt offen und bietet die aktuellen an.
 */
function selectedMetaGone(categoryId, paymentMethodId) {
  const database = db.get();
  if (categoryId && !database.prepare('SELECT 1 FROM subscription_categories WHERE id = ?').get(Number(categoryId))) {
    return { error: 'Category not found.', code: 400, reason: 'subscriptions_selected_category_not_found' };
  }
  if (paymentMethodId && !database.prepare('SELECT 1 FROM subscription_payment_methods WHERE id = ?').get(Number(paymentMethodId))) {
    return { error: 'Payment method not found.', code: 400, reason: 'subscriptions_selected_payment_method_not_found' };
  }
  return null;
}

/**
 * Das gewaehlte Konto (#1277): `{ value }` (null = ohne Konto) oder die
 * Absage. Dieselbe Pruefung wie an einer Buchung (validateAccountRef): eine
 * Kontohuelle ist fuer wen sie nichts traegt "nicht gefunden". Ein PUT ohne
 * `account_id` laesst die Vorgabe stehen, ein unveraendertes wird nicht neu
 * geprueft - das Konto kann inzwischen archiviert sein, und dann bucht das
 * Abo ohne Konto, statt das Speichern abzulehnen.
 */
function accountChoice(req, current = null) {
  if (req.body.account_id === undefined) return { value: current?.account_id ?? null };
  if (current && req.body.account_id !== null && req.body.account_id !== ''
      && Number(req.body.account_id) === current.account_id) return { value: current.account_id };
  const ref = validateAccountRef(req.body.account_id, budgetFilter(req, 'e', { scoped: false }));
  // Nur "gibt es nicht" erreicht der Dialog; eine ungueltige id nur die API.
  if (ref.error === 'Account not found.') {
    return { problem: { error: ref.error, code: 400, reason: 'subscriptions_account_not_found' } };
  }
  if (ref.error) return { problem: { error: ref.error, code: 400 } };
  return { value: ref.value };
}

function actorId(req) {
  return req.authUserId || req.session.userId;
}

// Persönlich/geteilt (#476/#505): Abonnements folgen dem Haushalts-Budget-Modus.
function budgetMode() {
  return resolveBudgetMode(db.get());
}

/** Schreib-Berechtigung im personal-Modus (kein Admin-Bypass); shared-Modus offen. */
function mayEditSub(req, row) {
  if (budgetMode() !== 'personal') return true;
  return canEditEntry(row, { id: actorId(req) });
}

function settings() {
  return db.get().prepare('SELECT * FROM subscription_settings WHERE id = 1').get();
}

function syncReminder(subscription) {
  const database = db.get();
  database.prepare(`
    DELETE FROM reminders WHERE entity_type = 'subscription' AND entity_id = ?
  `).run(subscription.id);
  if (!subscription.enabled || !subscription.reminder_enabled) return;
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('subscription', ?, ?, ?)
  `).run(
    subscription.id,
    reminderDate(subscription.next_payment_date, subscription.reminder_days),
    subscription.created_by,
  );
}

/**
 * DAS KONTO AM ABO (#1277), mitgelesen: Name und ob es archiviert ist. Eine
 * Huelle (archived = 2, budget/helpers.js) zaehlt als archiviert - eine
 * Vorgabe zeigt nie auf sie, denn das Loeschen eines Kontos leert jede.
 */
const ACCOUNT_COLUMNS = 'a.name AS account_name, a.archived AS account_archived';

/**
 * Das Konto, auf das die Buchung des Abos geht: die Vorgabe, solange ihr Konto
 * aktiv ist. Ist es archiviert, bucht das Abo OHNE Konto (Entscheidung zu
 * #1277) und sagt es am Abo (`account_archived`) - auf ein archiviertes Konto
 * soll nichts Neues mehr laufen, und eine Absage braeche jede Zahlung ab.
 */
function bookingAccountId(row) {
  return row.account_id != null && !row.account_archived ? row.account_id : null;
}

function loadSubscription(id) {
  return db.get().prepare(`
    SELECT s.*, c.name AS category_name, c.color AS category_color,
           c.label_key AS category_label_key, c.budget_subcategory_key,
           p.name AS payment_method_name, p.label_key AS payment_method_label_key,
           u.display_name AS creator_name, ${ACCOUNT_COLUMNS}
    FROM budget_subscriptions s
    LEFT JOIN subscription_categories c ON c.id = s.category_id
    LEFT JOIN subscription_payment_methods p ON p.id = s.payment_method_id
    LEFT JOIN users u ON u.id = s.created_by
    LEFT JOIN budget_accounts a ON a.id = s.account_id
    WHERE s.id = ?
  `).get(id);
}

/**
 * Nimmt `budget_entry_id` von jedem Abo, dessen Buchung der Betrachter nicht
 * mit ihrem Zweck sieht (#1844).
 *
 * Abo und Buchung tragen je eine eigene Stufe, und die Buchung laesst sich im
 * Budget einzeln umstellen: privat, oder so, dass sie nur ihren Betrag teilt.
 * Das Abo bleibt dabei geteilt und steht weiter in dieser Liste - mit dem
 * Verweis auf die Buchung sagte es jedem, wofuer der maskierte Betrag im
 * Budget ist (deren id steht an der maskierten Zeile). Gefragt wird mit
 * derselben Regel wie ueberall, wo es um den ZWECK geht
 * (budgetDetailsVisibleWhere), nicht mit einer zweiten.
 *
 * Im geteilten Modus gibt es keine Stufen, dort bleibt alles stehen.
 */
function hideUnreadableEntryLinks(rows, viewer) {
  const mode = budgetMode();
  if (mode !== 'personal') return;
  const linked = rows.filter((row) => row.budget_entry_id != null);
  if (!linked.length) return;
  const readable = new Set(db.get().prepare(`
    SELECT b.id FROM budget_entries b
    JOIN budget_subscriptions s ON s.budget_entry_id = b.id
    WHERE ${budgetDetailsVisibleWhere('b', '?', { mode })}
  `).all(viewer).map((row) => row.id));
  for (const row of linked) {
    if (!readable.has(row.budget_entry_id)) row.budget_entry_id = null;
  }
}

function subscriptionStatus(row) {
  if (row.completed_at) return 'completed';
  return row.enabled ? 'active' : 'paused';
}

// Response-Form: enabled als Boolean + abgeleiteter Status + verbleibende Zahlungen.
function decorate(row) {
  return {
    ...row,
    enabled: Boolean(row.enabled),
    reminder_enabled: Boolean(row.reminder_enabled),
    auto_renew: Boolean(row.auto_renew),
    account_archived: row.account_id != null && Boolean(row.account_archived),
    status: subscriptionStatus(row),
    occurrences_remaining: occurrencesRemaining(row),
  };
}

// Prüft die Ende-Bedingung gegen die zusammengeführten Effektivwerte (#594).
//
// `stillCompleted`: die Zeile ist abgeschlossen und bleibt es (#2009). Dann
// faellt nur der Vergleich mit dem Stand weg - Ende vor der naechsten Zahlung,
// Zaehler nicht ueber den geleisteten -, die Form der Felder gilt weiter. Ein
// abgeschlossenes Abo hat seine Zahlungen hinter sich: bei `on_date` liegt sein
// naechstes Datum immer nach dem Ende, bei `after_count` ist der Zaehler
// erreicht. Der Dialog schickt bei jedem Speichern alle Felder, also lehnte
// der Vergleich JEDE Bearbeitung ab, auch die einer Notiz. Erst das
// Reaktivieren braucht ein Ende, das noch Zahlungen zulaesst.
function endConfigErrors({ end_type, end_date, occurrence_count, next_payment_date, occurrences_done }, { stillCompleted = false } = {}) {
  const errors = [];
  if (end_type === 'on_date') {
    if (!end_date) { errors.push('An end date is required.'); return errors; }
    try {
      parseDateKey(end_date);
      if (!stillCompleted && parseDateKey(end_date).getTime() < parseDateKey(next_payment_date).getTime()) {
        errors.push({ error: 'The end date must not be before the next payment date.', reason: 'subscriptions_end_before_next_payment' });
      }
    } catch (err) { errors.push(err.message); }
  } else if (end_type === 'after_count') {
    const count = Number(occurrence_count);
    if (!Number.isInteger(count) || count < 1 || count > 1200) {
      errors.push('Occurrence count must be between 1 and 1200.');
    } else if (!stillCompleted && count <= Number(occurrences_done || 0)) {
      // Erreichbar im Dialog: ein Abo mit drei geleisteten Zahlungen auf "nach
      // zwei Zahlungen" stellen.
      errors.push({ error: 'Occurrence count must be greater than the number of payments already made.', reason: 'subscriptions_occurrence_count_too_low' });
    }
  }
  return errors;
}

function budgetCurrency() {
  return subscriptionBudgetCurrency(db.get());
}

/**
 * Die Waehrung der Buchung (#2302): die ihres Kontos, ohne Konto die
 * Budget-Waehrung. Eine Buchung auf einem Konto in Fremdwaehrung steht in
 * dessen Waehrung wie jede andere dort; das Abo rechnet mit demselben
 * Kurs-Cache in sie um wie bisher in die Budget-Waehrung.
 */
function bookingCurrency(row) {
  const accountId = bookingAccountId(row);
  return accountId != null ? budgetAccountCurrency(accountId) : budgetCurrency();
}

// Betrag und Titel der Buchung rechnet services/subscription-budget-projection.js:
// die gebuchte Zeile hier und die erwarteten Zeilen der Folgemonate (#1844)
// muessen dasselbe sagen, also gibt es die Rechnung einmal.
//
// DIE BUCHUNG IM RENNEN UM DEN KURS (#2004). Eine fremde Waehrung braucht vor
// der Buchung einen Kurs, und das ist ein await. Was davor gelesen wurde,
// gilt danach nicht mehr: ein anderer Request kann das Abo pausieren, privat
// schalten, den Betrag oder die Waehrung aendern oder es verlaengern. Daher
// EIN Design fuer alle Schreiber:
//
//  1. Der Kurs wird geholt, BEVOR entschieden wird. Danach liest
//     applyBooking() die Zeile frisch und schreibt die Buchung ganz aus ihr -
//     Betrag, Titel, Datum, Eigentuemer, Sichtbarkeit, Verknuepfung, Pause -
//     im selben synchronen Schritt. Zwischen diesem Lesen und dem Schreiben
//     liegt kein await (der Treiber ist synchron).
//  2. Passt der geholte Kurs nicht mehr zur Zeile (Waehrung des Abos oder des
//     Budgets gewechselt), schreibt applyBooking() nichts, und der Schreiber
//     holt den Kurs der neuen Waehrung und versucht es noch einmal.
//  3. Verlaengern gibt seine bezahlte Buchung im selben synchronen Schritt ab,
//     in dem es das Datum vorrueckt (renewBooking), und legt dort schon die
//     Buchung der naechsten Zahlung an. Die bezahlte ist danach nicht mehr
//     verknuepft, kein anderer Sync sieht sie; nur das Verlaengern selbst
//     traegt ihr nach dem await den umgerechneten Betrag nach, aus SEINEM
//     Schnappschuss - dem Stand des Abos im Moment der Zahlung.
//
// WARUM DAS KONVERGIERT. Jeder Schreiber der Abo-Zeile (POST, PUT, Verlaengern)
// ruft danach syncBudgetExpense(). Jede Buchung, die applyBooking() schreibt,
// ist eine Funktion der Zeile im Moment des Schreibens und des Kurses ihrer
// Waehrung - nicht des Requests und nicht seines Schnappschusses. Nach der
// letzten Aenderung an der Zeile steht die Zeile fest; jedes applyBooking()
// danach schreibt dasselbe, und mindestens eins kommt danach (das des letzten
// Schreibers). Wer vorher schrieb, wird ueberschrieben, wer spaeter schreibt,
// schreibt dasselbe noch einmal. In welcher Reihenfolge die Kurse
// zurueckkommen, aendert also nichts, solange ein Paar einen Kurs hat (der
// Kurs-Cache liefert ihn). Der erste Versuch in #2003 las nur die
// Verknuepfung frisch und den Rest aus dem Schnappschuss - so schrieb ein
// wartender PUT die frisch angelegte Buchung eines Verlaengerns auf das alte
// Datum zurueck.

/** Hoechstens so oft holt ein Sync den Kurs neu, wenn die Waehrung wechselt. */
const RATE_ATTEMPTS = 3;

/** Der Kurs fuer die Waehrung einer Zeile, oder null, wenn keiner noetig ist. */
async function fetchBookingRates(currency, budgetCur) {
  if (currency === budgetCur) return null;
  const result = await ratesFor(budgetCur, [currency]);
  return { currency, budgetCurrency: budgetCur, rates: result.rates };
}

/**
 * Betrag der Buchung aus einer Zeile; undefined, wenn der Kurs nicht zur
 * Zeile passt, null, wenn es fuer das Paar keinen Kurs gibt. KEIN KURS, KEIN
 * BETRAG (Codex zu #2302): ein fehlender Kurs buchte den Betrag des Abos
 * unveraendert, und auf einem Konto in Fremdwaehrung wurden aus 30 EUR still
 * 30 USD. Ohne Kurs zur Kontowaehrung bleibt eine Buchung, wie sie ist, und
 * eine neue entsteht erst mit dem Kurs.
 */
function bookingAmount(row, budgetCur, fetched) {
  if (row.currency === budgetCur) return subscriptionBudgetAmount(row, budgetCur, {});
  if (!fetched || fetched.currency !== row.currency || fetched.budgetCurrency !== budgetCur) return undefined;
  // Die Budget-Waehrung behaelt ihren Rueckfall auf den Betrag des Abos: ohne
  // FIXER_API_KEY gibt es dort oft gar keinen Kurs, und ein Abo in Fremdwaehrung
  // buchte sonst nie. Fuer die Waehrung eines Kontos gibt es ihn nicht.
  if (budgetCur === budgetCurrency()) return subscriptionBudgetAmount(row, budgetCur, fetched.rates);
  const converted = convertAmount(row.amount, row.currency, budgetCur, fetched.rates);
  return converted == null ? null : Math.abs(converted);
}

/**
 * Schreibt die verknuepfte Buchung aus `row`, legt sie an, wenn es sie nicht
 * (mehr) gibt, und verknuepft sie. Eigentuemer + Sichtbarkeit kommen aus der
 * Zeile (#476/#505): ein privates Abo hat eine private Buchung. Das Konto auch
 * (#1277, bookingAccountId); es ist von der Sichtbarkeit unabhaengig wie bei
 * jeder Buchung - Konten tragen keine.
 */
function writeLinkedBooking(row, budgetCur, amount) {
  const database = db.get();
  const values = [
    subscriptionBudgetTitle(row, budgetCur), -amount, row.budget_subcategory_key || '', row.next_payment_date,
    row.owner_id ?? row.created_by, row.visibility || 'shared', bookingAccountId(row),
  ];
  if (row.budget_entry_id) {
    const updated = database.prepare(`
      UPDATE budget_entries
      SET title = ?, amount = ?, category = 'subscriptions', subcategory = ?, date = ?,
          owner_id = ?, visibility = ?, account_id = ?
      WHERE id = ?
    `).run(...values, row.budget_entry_id);
    if (updated.changes) return row.budget_entry_id;
  }
  const [title, signed, subcategory, date, ownerId, visibility, accountId] = values;
  const entryId = database.prepare(`
    INSERT INTO budget_entries
      (title, amount, category, subcategory, date, is_recurring, created_by, owner_id, visibility, account_id)
    VALUES (?, ?, 'subscriptions', ?, ?, 0, ?, ?, ?, ?)
  `).run(title, signed, subcategory, date, row.created_by, ownerId, visibility, accountId).lastInsertRowid;
  database.prepare('UPDATE budget_subscriptions SET budget_entry_id = ? WHERE id = ?').run(entryId, row.id);
  return entryId;
}

/**
 * Lesen, entscheiden, schreiben - synchron, aus der frischen Zeile. Liefert
 * `{ row }` nach dem Schreiben oder `{ needs }` mit der Waehrung, deren Kurs
 * fehlt; dann ist nichts geschrieben.
 *
 * `any` wie vor dem Umzug auf withTx: die beiden Zweige liefern verschiedene
 * Formen, und der Aufrufer prueft `row` bzw. `needs` (wie
 * runTransaction() in services/calendar-occurrence-overrides/core.js).
 * @returns {any}
 */
const applyBooking = (id, fetched) => withTx(db.get(), () => {
  const row = loadSubscription(id);
  // GIBT ES DAS ABO NOCH? (#1909) Sonst entstuende eine Buchung ohne Abo.
  if (!row) throw new SubscriptionGoneError();
  if (!row.enabled) {
    if (row.budget_entry_id) {
      db.get().prepare('DELETE FROM budget_entries WHERE id = ?').run(row.budget_entry_id);
      db.get().prepare('UPDATE budget_subscriptions SET budget_entry_id = NULL WHERE id = ?').run(id);
    }
    return { row: loadSubscription(id) };
  }
  const budgetCur = bookingCurrency(row);
  const amount = bookingAmount(row, budgetCur, fetched);
  // ACCOUNT AND AMOUNT ARE ONLY WRITTEN TOGETHER (#3867). Without an amount the
  // account moves only within one currency; otherwise 10 EUR would read as 10 USD.
  const moveWithinCurrency = () => {
    if (!row.budget_entry_id || bookedCurrency(row) !== budgetCur) return;
    db.get().prepare('UPDATE budget_entries SET account_id = ? WHERE id = ? AND account_id IS NOT ?')
      .run(bookingAccountId(row), row.budget_entry_id, bookingAccountId(row));
  };
  if (amount === undefined) {
    // Bis der Kurs da ist, wird die Buchung nur ENGER, nie weiter: steht das
    // Abo auf privat, ist sie es SOFORT - nicht erst nach dem Kursabruf und
    // auch nicht erst, wenn der Neuversuch gelingt (Review zu #2008). Eine
    // Erweiterung auf geteilt wird erst mit dem vollstaendigen Schreiben
    // wirksam, zusammen mit Titel und Betrag: sonst saehe der Haushalt fuer
    // die Dauer des Kursabrufs den alten privaten Inhalt (Codex zu #2008).
    // Der Eigentuemer bleibt bis dahin stehen; ein neuer bekaeme sonst den
    // alten Inhalt einer privaten Buchung zu sehen.
    if (row.budget_entry_id && row.visibility === 'private') {
      db.get().prepare("UPDATE budget_entries SET visibility = 'private' WHERE id = ? AND visibility <> 'private'")
        .run(row.budget_entry_id);
    }
    // In derselben Waehrung haengt das Konto an keinem Kurs (#1277): es geht
    // SOFORT auf die Buchung. Sonst gaebe ein Verlaengern waehrend des
    // Kursabrufs die Buchung mit dem alten Konto ab, und sie bliebe dort.
    moveWithinCurrency();
    return { needs: { currency: row.currency, budgetCurrency: budgetCur } };
  }
  if (amount === null) {
    if (row.budget_entry_id) {
      if (row.visibility === 'private') {
        db.get().prepare("UPDATE budget_entries SET visibility = 'private' WHERE id = ? AND visibility <> 'private'")
          .run(row.budget_entry_id);
      }
      moveWithinCurrency();
    }
    log.warn(`Booking of subscription ${id} left as it is: no exchange rate from ${row.currency} to ${budgetCur}.`);
    return { row: loadSubscription(id) };
  }
  writeLinkedBooking(row, budgetCur, amount);
  return { row: loadSubscription(id) };
});

/**
 * Bringt die verknuepfte Buchung auf den Stand der Zeile. `fetched` ist ein
 * schon geholter Kurs (Verlaengern), sonst holt der Sync ihn selbst.
 */
async function syncBudgetExpense(id, fetched = null) {
  let rates = fetched;
  for (let attempt = 0; ; attempt += 1) {
    const result = applyBooking(id, rates);
    if (result.row) return result.row;
    if (attempt >= RATE_ATTEMPTS) {
      // Die Waehrung wechselte bei jedem Versuch. Wer sie zuletzt gewechselt
      // hat, ruft selbst einen Sync; dieser hier schreibt nichts Veraltetes.
      log.warn(`Booking of subscription ${id} skipped: its currency kept changing during the rate lookup.`);
      const row = loadSubscription(id);
      if (!row) throw new SubscriptionGoneError();
      return row;
    }
    rates = await fetchBookingRates(result.needs.currency, result.needs.budgetCurrency);
  }
}

/**
 * Rechnet die wartenden Buchungen der Abos `ids` neu (#2302). Archivieren,
 * Loeschen oder eine neue Waehrung eines Kontos aendern die Waehrung der
 * Buchung; ohne diesen Schritt stuende ihr Betrag bis zum naechsten Schreiben
 * des Abos in der alten. Fehler bleiben hier: das Konto ist schon geschrieben,
 * und das naechste Schreiben des Abos holt es nach.
 */
export async function resyncSubscriptionBookings(ids) {
  for (const id of ids) {
    try {
      await syncBudgetExpense(id);
    } catch (err) {
      if (!(err instanceof SubscriptionGoneError)) log.warn(`Booking of subscription ${id} not rewritten: ${err.message}`);
    }
  }
}

/**
 * Verlaengern, synchron: Datum und Zaehler vorruecken (oder bei der letzten
 * Zahlung abschliessen), die bezahlte Buchung auf den Stand des Abos bringen
 * und abkoppeln, und - ausser beim Abschluss - die naechste anlegen und
 * verknuepfen. Kennt die bezahlte ihren Betrag noch nicht (fremde Waehrung),
 * traegt sie den der letzten Buchung, und `paid` sagt, welche Zeile nach dem
 * Kurs nachzutragen ist. Die naechste traegt ihn vorlaeufig auch; ihren
 * eigenen schreibt der Sync danach aus der frischen Zeile.
 *
 * Der Abschluss behaelt die letzte bezahlte Buchung wie jedes Verlaengern
 * (Entscheidung zu #2008; bis dahin loeschte er sie, seit #594). Aus der
 * Monatssumme der Abos und aus der Vorschau faellt das Abo trotzdem, denn
 * beide lesen nur laufende Abos.
 *
 * Auch der Abschluss rueckt das Datum vor (#2009): der bezahlte Tag ist
 * bezahlt. Blieb er stehen, buchte eine Reaktivierung (PUT enabled, hoeherer
 * Zaehler, spaeteres Ende) ihn ein zweites Mal und zaehlte ihn doppelt. Das
 * vorgerueckte Datum liegt bei `on_date` immer nach dem Ende; ein
 * abgeschlossenes Abo leitet daraus nichts ab - es bucht nicht, erinnert
 * nicht, steht in keiner Vorschau, und die Karte zeigt es nicht als faellig.
 * Reaktivieren ohne spaeteres Ende lehnt endConfigErrors ab.
 */
const renewBooking = (/** @type {any} */ current, /** @type {{completed: boolean, nextDate: string, occurrencesDone: number, alreadyPaid: boolean}} */ { completed, nextDate, occurrencesDone, alreadyPaid }, /** @type {any} */ fetched = null) => withTx(db.get(), () => {
  const database = db.get();
  if (completed) {
    database.prepare(`
      UPDATE budget_subscriptions
      SET next_payment_date = ?, occurrences_done = ?, enabled = 0,
          completed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
      WHERE id = ?
    `).run(nextDate, occurrencesDone, current.id);
  } else {
    database.prepare('UPDATE budget_subscriptions SET next_payment_date = ?, occurrences_done = ? WHERE id = ?')
      .run(nextDate, occurrencesDone, current.id);
  }
  // Ein pausiertes Abo bucht nichts und gibt nichts ab: eine Verknuepfung
  // aus dem Altbestand bleibt stehen, und der Sync danach loescht ihre
  // Buchung wie auf main - abgekoppelt bliebe sie als Waise liegen.
  if (!current.enabled) return { paid: null };
  database.prepare('UPDATE budget_subscriptions SET budget_entry_id = NULL WHERE id = ?').run(current.id);
  const budgetCur = bookingCurrency(current);
  const amount = bookingAmount(current, budgetCur, fetched);
  const linked = current.budget_entry_id
    ? database.prepare('SELECT id, amount, account_id FROM budget_entries WHERE id = ?').get(current.budget_entry_id)
    : null;
  // Die bezahlte Buchung kann fuer diese eine Zahlung auf ein anderes Konto
  // gestellt sein (#1277); ihr Betrag steht in DESSEN Waehrung (Codex zu
  // #2302), nicht in der der Vorgabe.
  const paidCur = linked
    ? (linked.account_id != null ? budgetAccountCurrency(linked.account_id) : budgetCurrency())
    : budgetCur;
  const paidAmount = linked ? bookingAmount(current, paidCur, fetched) : undefined;
  // The next entry without a rate: the amount of the paid one, if that is in the same
  // currency; the budget has its fallback. On an account in another currency there is
  // none, and the entry waits for its rate instead of standing there unconverted.
  let nextAmount = amount;
  if (nextAmount == null && linked && paidCur === budgetCur) nextAmount = Math.abs(Number(linked.amount));
  if (nextAmount == null && budgetCur === budgetCurrency()) nextAmount = subscriptionBudgetAmount(current, budgetCur, {});
  if (linked && alreadyPaid) {
    // This due date has its paid entry (#1233): the linked one is a second entry
    // for the same payment, written when somebody set the date back.
    database.prepare('DELETE FROM budget_entries WHERE id = ?').run(linked.id);
  } else if (linked) {
    database.prepare('INSERT INTO subscription_payments (subscription_id, due_date, budget_entry_id) VALUES (?, ?, ?)')
      .run(current.id, current.next_payment_date, linked.id);
    // Die bezahlte Buchung: Betrag, Titel und Tag nach dem Stand des Abos am
    // bezahlten Tag, dann abgekoppelt. Eigentuemer und Sichtbarkeit bleiben,
    // wie sie sind - wie auf main: wer die Buchung selbst privat gestellt
    // hat, bekommt die bezahlte Zahlung nicht fuer den Haushalt geoeffnet
    // (Codex zu #2008). Enger als das Abo ist sie damit hoechstens; weiter
    // nicht, denn jedes Privatstellen des Abos engt sie im selben synchronen
    // Schritt ein (applyBooking). Verlaengern heisst bezahlt: eine im
    // Budget-Dialog auf "erst nach Bestaetigung" gestellte Buchung (#2534)
    // zaehlt ab hier in Summen und Kontostand.
    database.prepare(`
      UPDATE budget_entries
      SET title = ?, amount = ?, category = 'subscriptions', subcategory = ?, date = ?, is_pending = 0
      WHERE id = ?
    `).run(
      subscriptionBudgetTitle(current, paidCur), -(paidAmount ?? Math.abs(Number(linked.amount))),
      current.budget_subcategory_key || '', current.next_payment_date,
      linked.id,
    );
  }
  if (!completed && nextAmount != null) writeLinkedBooking({ ...current, next_payment_date: nextDate, budget_entry_id: null }, budgetCur, nextAmount);
  return { paid: linked && !alreadyPaid && paidAmount === undefined ? { id: linked.id, budgetCurrency: paidCur } : null };
});

/** Has this due date been booked already (#1233)? The entry it is linked to is only expected. */
const isPaid = (/** @type {any} */ row) => Boolean(db.get()
  .prepare('SELECT 1 FROM subscription_payments WHERE subscription_id = ? AND due_date = ?')
  .get(row.id, row.next_payment_date));

/**
 * The step of one renewal. A due date that is already paid only moves the date
 * on: it is no second payment, so it does not count towards the end either.
 * @param {any} row
 * @param {boolean} alreadyPaid
 */
function renewalStep(row, alreadyPaid) {
  const step = resolveRenewal(row);
  if (!alreadyPaid) return { ...step, alreadyPaid };
  return {
    ...step, alreadyPaid,
    completed: row.end_type === 'on_date' && step.completed,
    occurrencesDone: Number(row.occurrences_done || 0),
  };
}

/**
 * ONE renewal, the only path that books a payment: "Mark as renewed" and the
 * hourly run (#1233). Everything that counts happens synchronously with the read
 * of `current` (#2004); only converted amounts follow after the await.
 * @param {any} current  the row, read in the same synchronous step
 * @param {number|null} userId  who can take it back; null for the hourly run
 * @param {any} known  a rate that is already here; without it the next entry gets its amount after the await
 */
async function renewOnce(current, userId = null, known = null) {
  const { id } = current;
  const alreadyPaid = isPaid(current);
  const { paid } = renewBooking(current, renewalStep(current, alreadyPaid), known);
  // Der Rueckweg des Toasts (R23, D6): was vor der Zahlung stand, AM SERVER
  // gemerkt. Der Client bekommt nur eine Marke - keine Buchungs-Id, die er
  // gegen eine fremde tauschen koennte (Sicherheitspruefung zu R23).
  const undo = userId == null ? null : rememberRenewal(current, userId, alreadyPaid);
  let row;
  try {
    let fetched = null;
    if (paid) {
      // Die bezahlte Buchung gehoert jetzt nur noch diesem Verlaengern: ihr Betrag
      // kommt aus dem Schnappschuss `current`, dem Stand im Moment der Zahlung.
      fetched = await fetchBookingRates(current.currency, paid.budgetCurrency);
      const paidAmount = bookingAmount(current, paid.budgetCurrency, fetched);
      // Moved to another currency during the await: the amount stays with its account.
      if (paidAmount != null && bookedCurrency({ budget_entry_id: paid.id }) === paid.budgetCurrency) {
        db.get().prepare('UPDATE budget_entries SET amount = ? WHERE id = ?').run(-paidAmount, paid.id);
      }
    }
    row = await syncBudgetExpense(id, fetched);
  } catch (err) {
    if (err instanceof SubscriptionGoneError) throw err;
    // Die Zahlung ist schon festgeschrieben. Ein 500 liesse den Client es
    // noch einmal versuchen - und ein zweites Mal verlaengern. Die Betraege
    // bleiben vorlaeufig, bis der naechste Sync den Kurs hat.
    log.warn(`Renewal of subscription ${id} saved; its booking amounts wait for the exchange rate:`, /** @type {any} */ (err).message);
    row = loadSubscription(id);
    if (!row) throw new SubscriptionGoneError();
  }
  syncReminder(row);
  // Die Buchung, die DIESES Verlaengern als naechste anlegte: nur sie darf das
  // Zuruecknehmen loeschen (ein spaeterer Sync koennte sie ersetzen).
  if (undo) noteRenewalNextEntry(id, undo.token, row.budget_entry_id ?? null);
  return { row, undo };
}

/** The currency the entry of the next payment is in: that of its own account, which somebody may have changed for this one payment. */
function bookedCurrency(/** @type {any} */ row) {
  const linked = row.budget_entry_id
    ? db.get().prepare('SELECT account_id FROM budget_entries WHERE id = ?').get(row.budget_entry_id)
    : null;
  if (!linked) return bookingCurrency(row);
  return linked.account_id != null ? budgetAccountCurrency(linked.account_id) : budgetCurrency();
}

/**
 * The rate the run needs before it books: null when there is none, undefined
 * when it needs none. For an account in another currency than the subscription
 * it waits without one, or 30 EUR would be booked as 30 USD with nobody looking;
 * the next run asks again. In the currency of the budget only an entry that is
 * still to be written needs it, and there the amount has its fallback (bookingAmount).
 */
async function accountRate(/** @type {any} */ row, /** @type {string} */ currency) {
  if (currency === row.currency || (row.budget_entry_id && currency === budgetCurrency())) return undefined;
  const fetched = await fetchBookingRates(row.currency, currency);
  return bookingAmount(row, currency, fetched) == null ? null : fetched;
}

/**
 * The hourly run (#1233): books every due date up to today in the household time
 * zone for subscriptions that renew automatically. Days missed while the server
 * was off are caught up one by one. A paused or completed one is left alone.
 * With the budget module switched off nothing is booked (DECISIONS 11); the days
 * are caught up once it is on again.
 *
 * A reminder set for the due day itself goes out first: renewing replaces it with
 * the one of the next payment, so a run just after midnight would swallow it.
 *
 * @param {Date} [now]
 * @returns {Promise<{ booked: number, failed: number }>}
 */
export async function bookDueSubscriptions(now = new Date()) {
  if (householdDisabledModules(db.get()).has('budget')) return { booked: 0, failed: 0 };
  await bookings.requestRates(now, (base, currencies) => ratesFor(base, currencies));
  const today = todayKey(db.get(), now);
  const reminderCutoff = remindAtCompareKey(new Date(now.getTime() - DUE_DAY_REMINDER_GRACE_MS));
  const nextDue = (/** @type {number} */ id) => db.get().prepare(`
    SELECT 1 FROM budget_subscriptions s
    WHERE s.id = ? AND s.auto_renew = 1 AND s.enabled = 1 AND s.completed_at IS NULL AND s.next_payment_date <= ?
      AND NOT EXISTS (
        SELECT 1 FROM reminders r
        WHERE s.next_payment_date = ? AND r.entity_type = 'subscription' AND r.entity_id = s.id
          AND ${remindAtUtcSql('r.remind_at')} > ?
      )
  `).get(id, today, today, reminderCutoff);
  const ids = db.get().prepare(`
    SELECT id FROM budget_subscriptions
    WHERE auto_renew = 1 AND enabled = 1 AND completed_at IS NULL AND next_payment_date <= ? ORDER BY id
  `).all(today).map((/** @type {{id: number}} */ row) => row.id);
  let booked = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      // Asked again before every step: somebody may pause, edit or renew meanwhile.
      for (let step = 0; step < MAX_BOOKINGS_PER_RUN && nextDue(id); step += 1) {
        const row = loadSubscription(id);
        const currency = bookedCurrency(row);
        const rate = await accountRate(row, currency);
        // The await gave way to other requests: decided again from the row and the
        // account as they are now, against the currency the rate was asked for.
        const current = loadSubscription(id);
        if (!current || !nextDue(id)) break;
        if (current.currency !== row.currency || bookedCurrency(current) !== currency) continue;
        if (rate === null) {
          log.warn(`Automatic renewal of subscription ${id} waits: no exchange rate from ${row.currency} to ${currency}.`);
          break;
        }
        // No payment without its entry: is the expected one missing (deleted, not
        // written yet, left out for want of a rate), it is written now and booked.
        // Not writable with this rate, the step is decided again.
        if (!current.budget_entry_id && !isPaid(current)) {
          const written = applyBooking(id, rate).row;
          if (!written?.budget_entry_id) continue;
          await renewOnce(written, null, rate);
        } else await renewOnce(current, null, rate);
        booked += 1;
        // The driver is synchronous: without this, a long backlog holds every request.
        await new Promise((resolve) => setImmediate(resolve));
      }
    } catch (err) {
      if (err instanceof SubscriptionGoneError) continue;
      failed += 1;
      log.error(`Automatic renewal of subscription ${id} failed:`, err);
    }
  }
  return { booked, failed };
}

/** Per subscription and run, more than a year of daily payments; the next run goes on. */
const MAX_BOOKINGS_PER_RUN = 400;

/** The reminder run goes every minute; this leaves it room before the due day is booked. */
const DUE_DAY_REMINDER_GRACE_MS = 5 * 60_000;

/**
 * The next payment a subscription is stored with (#1233). Payments before today
 * are booked by the run only when somebody said so (`missed: 'book'`): whoever
 * switches it on with an old date may have entered them by hand. Otherwise it
 * starts with the first due date from today; one that is due today is booked.
 *
 * Asked when it starts to renew by itself (created, switched on, resumed) or
 * gets another date. The backlog of a running one stays: the server was off,
 * and the run catches it up.
 * @param {any} current  the stored row, null for a new subscription
 * @param {{ enabled: number, autoRenew: number, date: string, cycle: string, interval: number }} next
 * @param {'skip'|'book'|null|undefined} missed
 */
function firstPayment(current, next, missed) {
  if (!next.enabled || !next.autoRenew || missed === 'book') return next.date;
  const running = current && current.enabled && current.auto_renew && next.date === current.next_payment_date;
  return running ? next.date : nextPaymentNotBefore(next.date, next.cycle, next.interval, todayKey(db.get())).date;
}

function validatePayload(body, { partial = false } = {}) {
  const checks = [];
  const required = (key) => !partial || body[key] !== undefined;
  if (required('name')) checks.push(str(body.name, 'Name', { max: MAX_TITLE }));
  if (body.description !== undefined) checks.push(str(body.description, 'Description', { max: MAX_TEXT, required: false }));
  if (required('amount')) checks.push(num(body.amount, 'Amount', { required: true }));
  if (required('next_payment_date')) checks.push(date(body.next_payment_date, 'Next payment date', true));
  if (body.brand_color !== undefined) checks.push(color(body.brand_color, 'Brand color'));
  if (body.notes !== undefined) checks.push(str(body.notes, 'Notes', { max: MAX_TEXT, required: false }));
  const errors = collectErrors(checks);

  const currency = body.currency === undefined && partial ? null : String(body.currency || '').toUpperCase();
  if (currency !== null && !CURRENCY_RE.test(currency)) errors.push('Currency must be a three-letter ISO code.');
  const cycleInterval = body.cycle_interval === undefined && partial ? null : Number(body.cycle_interval ?? 1);
  if (cycleInterval !== null && (!Number.isInteger(cycleInterval) || cycleInterval < 1 || cycleInterval > 365)) {
    errors.push('Cycle interval must be between 1 and 365.');
  }
  const reminderDays = body.reminder_days === undefined && partial ? null : Number(body.reminder_days ?? 3);
  if (reminderDays !== null && (!Number.isInteger(reminderDays) || reminderDays < 0 || reminderDays > 365)) {
    errors.push('Reminder days must be between 0 and 365.');
  }
  if (body.amount !== undefined && Number(body.amount) < 0) errors.push('Amount must not be negative.');
  if (body.next_payment_date !== undefined) {
    try { parseDateKey(body.next_payment_date); } catch (err) { errors.push(err.message); }
  }
  if (body.website_url && !URL_RE.test(body.website_url)) errors.push('Website URL must use HTTP or HTTPS.');
  // Konto/Benutzername, unter dem das Abo laeuft (#1004). KEIN Passwortfeld:
  // die Spalte ist unverschluesselt und wird durchsucht, weil ein Benutzername
  // ohne sein Passwort keinen Schutz braucht. Hier liegt sie in einer Zeile,
  // die owner_id und visibility bereits traegt - sie folgt beiden ohne Zutun.
  if (body.account_username !== undefined && body.account_username !== null
      && String(body.account_username).length > 200) {
    errors.push('Account name must be 200 characters or fewer.');
  }
  if (body.logo_data && (!String(body.logo_data).startsWith('data:image/') || String(body.logo_data).length > 700000)) {
    errors.push('Logo must be an image data URL smaller than 500 KB.');
  } else if (body.logo_data && /;base64,/i.test(String(body.logo_data))
    && !dataUrlContentMatches(body.logo_data)) {
    // Der Typ steht im Praefix und kommt aus dem Browser des Absenders; hier
    // wird geprueft, ob der Inhalt ihn traegt (#937). Nicht-base64-Bilder haben
    // keinen Kopf zum Vergleichen und bleiben bei der bisherigen Pruefung.
    //
    // Case-insensitiv, weil ein data-URL-Leser `;BASE64,` genauso dekodiert:
    // ein exakter Substring-Test haette sich mit einer Grossschreibung umgehen
    // lassen, und zwar genau von dem, der etwas zu verbergen hat.
    // Erreichbar mit einer umbenannten Datei (#1909).
    errors.push({ error: 'Logo content does not match its image type.', reason: 'subscriptions_logo_content_mismatch' });
  }
  // `billing_cycle`, `category_id`, `payment_method_id`, `enabled`,
  // `reminder_enabled`, `auto_renew` and `end_type` are the schema's (#2810): a value list,
  // a positive integer or `null`, a boolean - it refuses anything else before
  // this runs (test:validate-budget, "only guard").
  return { errors, currency, cycleInterval, reminderDays };
}

async function subscriptionsWithConversions(rows, baseCurrency, refresh = false) {
  const ratesResult = await bookedRates(baseCurrency, rows.map((row) => row.currency), { refresh });
  return {
    rows: rows.map((row) => {
      const nativeMonthly = monthlyEquivalent(row.amount, row.billing_cycle, row.cycle_interval);
      const baseMonthly = convertAmount(nativeMonthly, row.currency, baseCurrency, ratesResult.rates);
      return {
        ...decorate(row),
        monthly_native: Number(nativeMonthly.toFixed(2)),
        monthly_base: baseMonthly === null ? null : Number(baseMonthly.toFixed(2)),
        base_currency: baseCurrency,
      };
    }),
    rates: {
      source: ratesResult.source,
      fetched_at: ratesResult.fetchedAt,
    },
  };
}

router.get('/meta', validateRequest(), (req, res) => {
  const categories = db.get().prepare(`
    SELECT c.*, (SELECT COUNT(*) FROM budget_subscriptions s WHERE s.category_id = c.id) AS usage_count
    FROM subscription_categories c
    ORDER BY c.sort_order, c.name COLLATE NOCASE
  `).all();
  const paymentMethods = db.get().prepare(`
    SELECT p.*, (SELECT COUNT(*) FROM budget_subscriptions s WHERE s.payment_method_id = p.id) AS usage_count
    FROM subscription_payment_methods p
    ORDER BY p.sort_order, p.name COLLATE NOCASE
  `).all();
  // Fuer den Abo-Dialog (#1277, #1701): die Konten zur Wahl (archivierte mit
  // Kennzeichen, eine Huelle nur fuer wen sie etwas traegt - listAccounts)
  // und der Budget-Modus, der entscheidet, ob es eine Sichtbarkeit gibt.
  const accounts = listAccounts(true, budgetFilter(req, 'e', { scoped: false }))
    .map((a) => ({ id: a.id, name: a.name, archived: Boolean(a.archived) }));
  res.json({ data: {
    categories, payment_methods: paymentMethods, billing_cycles: BILLING_CYCLES,
    budget_mode: budgetMode(), accounts,
  } });
});

router.get('/settings', validateRequest(), (_req, res) => {
  res.json({ data: settings() });
});

router.put('/settings', validateRequest(), (req, res) => {
  const monthlyBudget = Number(req.body.monthly_budget);
  const baseCurrency = String(req.body.base_currency || '').toUpperCase();
  const errors = [];
  if (!Number.isFinite(monthlyBudget) || monthlyBudget < 0) errors.push('Monthly budget must not be negative.');
  if (!CURRENCY_RE.test(baseCurrency)) errors.push('Base currency must be a three-letter ISO code.');
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
  db.get().prepare(`
    UPDATE subscription_settings SET monthly_budget = ?, base_currency = ? WHERE id = 1
  `).run(monthlyBudget, baseCurrency);
  res.json({ data: settings() });
});

router.post('/categories', validateRequest(), (req, res) => {
  const name = str(req.body.name, 'Name', { max: MAX_SHORT });
  const categoryColor = color(req.body.color || '#0F766E', 'Color');
  const errors = collectErrors([name, categoryColor]);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
  try {
    const database = db.get();
    const category = withTx(database, () => {
      const order = database.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM subscription_categories').get().n;
      const result = database.prepare('INSERT INTO subscription_categories (name, color, sort_order) VALUES (?, ?, ?)')
        .run(name.value, categoryColor.value, order);
      const budgetKey = `subscription_category_${result.lastInsertRowid}`;
      database.prepare('UPDATE subscription_categories SET budget_subcategory_key = ? WHERE id = ?')
        .run(budgetKey, result.lastInsertRowid);
      database.prepare(`
        INSERT INTO budget_subcategories (key, category_key, name, sort_order)
        VALUES (?, 'subscriptions', ?, ?)
      `).run(budgetKey, name.value, order);
      return database.prepare('SELECT * FROM subscription_categories WHERE id = ?').get(result.lastInsertRowid);
    });
    res.status(201).json({ data: category });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: 'Category already exists.', code: 409, reason: 'subscriptions_category_exists' });
    throw err;
  }
});

router.post('/payment-methods', validateRequest(), (req, res) => {
  const name = str(req.body.name, 'Name', { max: MAX_SHORT });
  if (name.error) return res.status(400).json({ error: name.error, code: 400 });
  try {
    const order = db.get().prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM subscription_payment_methods').get().n;
    const result = db.get().prepare('INSERT INTO subscription_payment_methods (name, sort_order) VALUES (?, ?)')
      .run(name.value, order);
    res.status(201).json({ data: db.get().prepare('SELECT * FROM subscription_payment_methods WHERE id = ?').get(result.lastInsertRowid) });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: 'Payment method already exists.', code: 409, reason: 'subscriptions_payment_method_exists' });
    throw err;
  }
});

router.put('/meta/order', validateRequest(), (req, res) => {
  const categories = Array.isArray(req.body.categories) ? req.body.categories.map(Number) : null;
  const methods = Array.isArray(req.body.payment_methods) ? req.body.payment_methods.map(Number) : null;
  if (!categories && !methods) return res.status(400).json({ error: 'An order list is required.', code: 400 });
  const updateCategories = db.get().prepare('UPDATE subscription_categories SET sort_order = ? WHERE id = ?');
  const updateBudgetSubcategories = db.get().prepare(`
    UPDATE budget_subcategories
    SET sort_order = ?
    WHERE key = (SELECT budget_subcategory_key FROM subscription_categories WHERE id = ?)
  `);
  const updateMethods = db.get().prepare('UPDATE subscription_payment_methods SET sort_order = ? WHERE id = ?');
  withTx(db.get(), () => {
    categories?.forEach((id, index) => {
      updateCategories.run(index, id);
      updateBudgetSubcategories.run(index, id);
    });
    methods?.forEach((id, index) => updateMethods.run(index, id));
  });
  res.json({ data: { updated: true } });
});

router.put('/categories/:id', validateRequest(), (req, res) => {
  try {
    const id = pathId(req);
    const existing = db.get().prepare('SELECT * FROM subscription_categories WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Category not found.', code: 404, reason: 'subscriptions_category_not_found' });
    const name = str(req.body.name, 'Name', { max: MAX_SHORT });
    const categoryColor = color(req.body.color ?? existing.color, 'Color');
    const errors = collectErrors([name, categoryColor]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
    const database = db.get();
    withTx(database, () => {
      // UMBENENNEN macht eine Vorgabe zur eigenen Zeile: `label_key` faellt
      // weg, damit der eingegebene Name gilt statt weiterhin uebersetzt zu
      // werden. Dasselbe tun tasks.js, contacts.js und inventory/categories.js.
      //
      // NUR UMBENENNEN, UND DAS IST DER PUNKT. Der Verwalten-Dialog schickt
      // Name und Farbe zusammen, auch wenn nur die Farbe angefasst wurde -
      // ein `label_key = NULL` bei JEDEM Speichern haette die sechs
      // Seed-Kategorien beim ersten Farbwechsel stillschweigend auf die
      // Sprache dieses Klienten festgenagelt. Genau der Verlust, den
      // Migration 143 beim Inventar behoben hat und den der Kommentar in
      // routes/contacts.js beschreibt. Der Vergleich ist der Kanon-Name, den
      // der Klient unveraendert zurueckschickt (data-original-name).
      const categoryRenamed = name.value !== existing.name;
      database.prepare(`UPDATE subscription_categories
                        SET name = ?, color = ?${categoryRenamed ? ', label_key = NULL' : ''}
                        WHERE id = ?`)
        .run(name.value, categoryColor.value, id);
      // Die verknüpfte Budget-Subkategorie führt denselben Namen (POST-Invariante).
      if (existing.budget_subcategory_key) {
        database.prepare('UPDATE budget_subcategories SET name = ? WHERE key = ?')
          .run(name.value, existing.budget_subcategory_key);
      }
    });
    res.json({ data: database.prepare('SELECT * FROM subscription_categories WHERE id = ?').get(id) });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: 'Category already exists.', code: 409, reason: 'subscriptions_category_exists' });
    throw err;
  }
});

router.delete('/categories/:id', validateRequest(), (req, res) => {
  const id = pathId(req);
  const existing = db.get().prepare('SELECT * FROM subscription_categories WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Category not found.', code: 404, reason: 'subscriptions_category_not_found' });
  const database = db.get();
  const affected = withTx(database, () => {
    const count = database.prepare('SELECT COUNT(*) AS n FROM budget_subscriptions WHERE category_id = ?').get(id).n;
    if (existing.budget_subcategory_key) {
      // Verknüpfte Ausgaben-Einträge lösen ihre - gleich mitentfernte - Subkategorie,
      // statt auf einen toten Schlüssel zu zeigen.
      database.prepare("UPDATE budget_entries SET subcategory = '' WHERE category = 'subscriptions' AND subcategory = ?")
        .run(existing.budget_subcategory_key);
      // Split-Ausgaben ebenso (#2592): dort heisst "keine" NULL.
      database.prepare("UPDATE expenses SET budget_subcategory = NULL WHERE budget_category = 'subscriptions' AND budget_subcategory = ?")
        .run(existing.budget_subcategory_key);
      database.prepare('DELETE FROM budget_subcategories WHERE key = ?').run(existing.budget_subcategory_key);
    }
    // FK ON DELETE SET NULL setzt category_id der betroffenen Abos auf NULL.
    database.prepare('DELETE FROM subscription_categories WHERE id = ?').run(id);
    return count;
  });
  res.json({ data: { deleted: true, affected } });
});

router.put('/payment-methods/:id', validateRequest(), (req, res) => {
  try {
    const id = pathId(req);
    const existing = db.get().prepare('SELECT * FROM subscription_payment_methods WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Payment method not found.', code: 404, reason: 'subscriptions_payment_method_not_found' });
    const name = str(req.body.name, 'Name', { max: MAX_SHORT });
    if (name.error) return res.status(400).json({ error: name.error, code: 400 });
    // Wie bei den Kategorien: ein eigener Name schlaegt den uebersetzten - aber
    // erst, wenn er WIRKLICH ein anderer ist. Ein unveraendert
    // zurueckgeschickter Name ist keine Umbenennung.
    const renamed = name.value !== existing.name;
    db.get().prepare(`UPDATE subscription_payment_methods
                      SET name = ?${renamed ? ', label_key = NULL' : ''}
                      WHERE id = ?`).run(name.value, id);
    res.json({ data: db.get().prepare('SELECT * FROM subscription_payment_methods WHERE id = ?').get(id) });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: 'Payment method already exists.', code: 409, reason: 'subscriptions_payment_method_exists' });
    throw err;
  }
});

router.delete('/payment-methods/:id', validateRequest(), (req, res) => {
  const id = pathId(req);
  const existing = db.get().prepare('SELECT * FROM subscription_payment_methods WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Payment method not found.', code: 404, reason: 'subscriptions_payment_method_not_found' });
  const affected = db.get().prepare('SELECT COUNT(*) AS n FROM budget_subscriptions WHERE payment_method_id = ?').get(id).n;
  // FK ON DELETE SET NULL entkoppelt betroffene Abos von der Zahlungsart.
  db.get().prepare('DELETE FROM subscription_payment_methods WHERE id = ?').run(id);
  res.json({ data: { deleted: true, affected } });
});

function logoSearchLogError(err) {
  return {
    name: err?.name || 'Error',
    message: err?.message || String(err),
    stack: err?.stack,
  };
}

router.post('/logo-search', validateRequest(), async (req, res) => {
  const diagnostics = [];
  let logoQuery = '';
  const started = Date.now();
  try {
    const query = str(req.body.query ?? req.body.website_url, 'Logo search query', { max: 2000 });
    if (query.error) {
      log.warn('Subscription logo search rejected invalid input', { error: query.error });
      return res.status(400).json({ error: query.error, code: 400 });
    }
    logoQuery = query.value;
    const options = await logoFinder(logoQuery, { diagnostics });
    if (!options.length) {
      log.warn('Subscription logo search returned no supported logos', {
        query: logoQuery,
        elapsed_ms: Date.now() - started,
        diagnostics,
      });
      return res.status(404).json({ error: 'No supported logo could be found.', code: 404, reason: 'subscriptions_no_logo_found' });
    }
    res.json({ data: { logo_data: options[0].logo_data, options } });
  } catch (err) {
    log.error('Subscription logo search failed', {
      query: logoQuery,
      elapsed_ms: Date.now() - started,
      error: logoSearchLogError(err),
      diagnostics,
    });
    // Phase 0 section H: an own refusal of the logo search keeps its sentence;
    // DNS, TLS and socket errors name hosts and go out as their class.
    if (err?.code === 'logo_search_refused') return res.status(400).json({ error: err.message, code: 400 });
    const failure = remoteFailure(err);
    if (failure) return res.status(502).json({ error: 'The website could not be reached.', code: 502, ...failure });
    throw err;
  }
});

// Ein veralteter Wechselkurs wird bei Fixer geholt und danach im Cache
// gespeichert: waehrend eines Restores 503, sonst festgehalten wie eine
// schreibende Anfrage (#1551).
router.get('/', refuseWhileRestoring, validateRequest(), async (req, res) => {
  const database = db.get();
  const clauses = [];
  const params = [];
  // Status-Filter (#594): active/paused/completed statt nur enabled-Boolean.
  // enabled bleibt als Rückfall-Filter für ältere Aufrufer erhalten.
  if (req.query.status === 'active') clauses.push('s.enabled = 1 AND s.completed_at IS NULL');
  else if (req.query.status === 'paused') clauses.push('s.enabled = 0 AND s.completed_at IS NULL');
  else if (req.query.status === 'completed') clauses.push('s.completed_at IS NOT NULL');
  else if (req.query.enabled === 'true' || req.query.enabled === 'false') {
    clauses.push('s.enabled = ?');
    params.push(req.query.enabled === 'true' ? 1 : 0);
  }
  if (req.query.category_id) {
    clauses.push('s.category_id = ?');
    params.push(Number(req.query.category_id));
  }
  if (req.query.payment_method_id) {
    clauses.push('s.payment_method_id = ?');
    params.push(Number(req.query.payment_method_id));
  }
  if (req.query.q) {
    clauses.push('(s.name LIKE ? OR s.description LIKE ? OR s.notes LIKE ?)');
    const query = `%${String(req.query.q).slice(0, 100)}%`;
    params.push(query, query, query);
  }
  // Sichtbarkeit (#476/#505): im personal-Modus nur geteilte + eigene Abos.
  if (budgetMode() === 'personal') {
    clauses.push(visibleWhere('budget', 's', '?', { mode: 'personal' }));
    params.push(actorId(req));
  }
  const rows = database.prepare(`
    SELECT s.*, c.name AS category_name, c.color AS category_color,
           c.label_key AS category_label_key, c.budget_subcategory_key,
           p.name AS payment_method_name, p.label_key AS payment_method_label_key,
           u.display_name AS creator_name, ${ACCOUNT_COLUMNS}
    FROM budget_subscriptions s
    LEFT JOIN subscription_categories c ON c.id = s.category_id
    LEFT JOIN subscription_payment_methods p ON p.id = s.payment_method_id
    LEFT JOIN users u ON u.id = s.created_by
    LEFT JOIN budget_accounts a ON a.id = s.account_id
    ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY s.next_payment_date, s.name COLLATE NOCASE
  `).all(...params);
  hideUnreadableEntryLinks(rows, actorId(req));
  // The due days already paid: the question about missed payments leaves them out (#3858).
  // Only for whoever may save the form: another reader may have those entries masked (#1844).
  const paidDays = database.prepare('SELECT due_date FROM subscription_payments WHERE subscription_id = ? ORDER BY due_date').pluck();
  for (const row of rows) if (mayEditSub(req, row)) row.paid_days = paidDays.all(row.id);
  const configured = settings();
  const converted = await subscriptionsWithConversions(rows, configured.base_currency, req.query.refresh_rates === 'true');
  const enabledRows = converted.rows.filter((row) => row.enabled);
  const completedCount = converted.rows.filter((row) => row.status === 'completed').length;
  const monthlyTotal = enabledRows.reduce((sum, row) => sum + (row.monthly_base || 0), 0);
  // GRUPPIERT WIRD NACH DER ZEILE, NICHT NACH IHREM ANZEIGETEXT. Hier stand
  // `row.category_name || 'Uncategorized'`, und damit erfand die Antwort zwei
  // englische Woerter, die kein Klient uebersetzen konnte - eine Sammelposition
  // hiess auch in einer spanischen Oberflaeche "Unspecified" (#950). Sie traegt
  // jetzt `id: null` und ueberlaesst das Wort dem Leser; eine Vorgabezeile
  // reicht ihren `label_key` durch, eine eigene ihren Namen.
  const byCategory = new Map();
  const byPaymentMethod = new Map();
  const bucket = (map, id, name, labelKey, amount) => {
    const entry = map.get(id) ?? { id, name, label_key: labelKey, amount: 0 };
    entry.amount += amount;
    map.set(id, entry);
  };
  for (const row of enabledRows) {
    const amount = row.monthly_base || 0;
    bucket(byCategory, row.category_id ?? null, row.category_name ?? null, row.category_label_key ?? null, amount);
    bucket(byPaymentMethod, row.payment_method_id ?? null, row.payment_method_name ?? null, row.payment_method_label_key ?? null, amount);
  }
  const breakdown = (map) => [...map.values()].map((e) => ({ ...e, amount: Number(e.amount.toFixed(2)) }));
  res.json({
    data: {
      subscriptions: converted.rows,
      summary: {
        active_count: enabledRows.length,
        disabled_count: converted.rows.length - enabledRows.length,
        completed_count: completedCount,
        monthly_total: Number(monthlyTotal.toFixed(2)),
        monthly_budget: configured.monthly_budget,
        remaining_budget: Number((configured.monthly_budget - monthlyTotal).toFixed(2)),
        base_currency: configured.base_currency,
        by_category: breakdown(byCategory),
        by_payment_method: breakdown(byPaymentMethod),
      },
      rates: converted.rates,
    },
  });
});

router.post('/', validateRequest(), async (req, res) => {
  try {
    const validated = validatePayload(req.body);
    if (validated.errors.length) return res.status(400).json(problemBody(validated.errors));
    const endType = req.body.end_type || 'never';
    const endDate = endType === 'on_date' ? req.body.end_date : null;
    const occurrenceCount = endType === 'after_count' ? Number(req.body.occurrence_count) : null;
    const nextPaymentDate = firstPayment(null, {
      enabled: req.body.enabled === false ? 0 : 1, autoRenew: req.body.auto_renew ? 1 : 0, date: req.body.next_payment_date,
      cycle: req.body.billing_cycle, interval: validated.cycleInterval ?? 1,
    }, req.body.missed);
    const endErrors = endConfigErrors({
      end_type: endType, end_date: endDate, occurrence_count: occurrenceCount,
      next_payment_date: nextPaymentDate, occurrences_done: 0,
    });
    if (endErrors.length) return res.status(400).json(problemBody(endErrors));
    const metaGone = selectedMetaGone(req.body.category_id, req.body.payment_method_id);
    if (metaGone) return res.status(400).json(metaGone);
    const account = accountChoice(req);
    if (account.problem) return res.status(400).json(account.problem);
    const me = actorId(req);
    const visibility = normalizeObjectVisibility(
      req.body.visibility,
      budgetMode() === 'personal' ? 'private' : 'shared'
    );
    const result = db.get().prepare(`
      INSERT INTO budget_subscriptions
        (name, description, amount, currency, billing_cycle, cycle_interval, next_payment_date,
         category_id, payment_method_id, reminder_days, reminder_enabled, enabled, website_url, logo_data,
         brand_color, notes, account_username, created_by, owner_id, visibility,
         end_type, end_date, occurrence_count, account_id, auto_renew, never_started)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      req.body.name.trim(), req.body.description?.trim() || null, Number(req.body.amount), validated.currency,
      req.body.billing_cycle, validated.cycleInterval, nextPaymentDate,
      req.body.category_id || null, req.body.payment_method_id || null, validated.reminderDays,
      req.body.reminder_enabled === false ? 0 : 1,
      req.body.enabled === false ? 0 : 1, req.body.website_url?.trim() || null, req.body.logo_data || null,
      req.body.brand_color || null, req.body.notes?.trim() || null,
      req.body.account_username?.trim() || null, me, me, visibility,
      endType, endDate, occurrenceCount, account.value, req.body.auto_renew ? 1 : 0,
      req.body.enabled === false ? 1 : 0,
    );
    const row = await syncBudgetExpense(Number(result.lastInsertRowid));
    syncReminder(row);
    res.status(201).json({ data: decorate(row) });
  } catch (err) {
    if (err instanceof SubscriptionGoneError) return subscriptionGone(res);
    throw err;
  }
});

router.put('/:id', validateRequest(), (req, res) => updateSubscription(req, res));

/**
 * @param {any} req
 * @param {any} res
 * @param {any} [rate]  the rate a move to another currency needs
 * @param {number} [attempt]
 * @param {any} [before]  the row before the wait for that rate
 * @returns {Promise<any>}
 */
async function updateSubscription(req, res, rate = null, attempt = 0, before = null) {
  try {
    const id = pathId(req);
    const current = loadSubscription(id);
    if (!current) return subscriptionGone(res);
    if (!mayEditSub(req, current)) return res.status(403).json({ error: 'You cannot modify this subscription.', code: 403 });
    // Changed while this waited for the rate (paid, paused, made private): that is
    // newer than the form, which sends every field. The account is what waited.
    if (before) for (const key of Object.keys(req.body)) if (key !== 'account_id' && current[key] !== before[key]) delete req.body[key];
    const validated = validatePayload(req.body, { partial: true });
    if (validated.errors.length) return res.status(400).json(problemBody(validated.errors));
    const value = (key, fallback) => req.body[key] === undefined ? fallback : req.body[key];
    // Sichtbarkeit umschaltbar; owner_id bleibt fix (#476/#505).
    const nextVisibility = req.body.visibility !== undefined
      ? normalizeObjectVisibility(req.body.visibility)
      : current.visibility;
    // Ende-Bedingung aus zusammengeführten Werten (#594): unbenutzte Felder werden
    // konsequent auf null gesetzt, damit ein Moduswechsel keine Altwerte mitschleppt.
    const nextEnabled = value('enabled', Boolean(current.enabled)) ? 1 : 0;
    const autoRenew = value('auto_renew', Boolean(current.auto_renew)) ? 1 : 0;
    const nextPaymentDate = firstPayment(current, {
      enabled: nextEnabled, autoRenew, date: value('next_payment_date', current.next_payment_date),
      cycle: value('billing_cycle', current.billing_cycle), interval: validated.cycleInterval || current.cycle_interval,
    }, req.body.missed);
    const endType = req.body.end_type !== undefined ? req.body.end_type : current.end_type;
    const endDate = endType === 'on_date'
      ? (req.body.end_date !== undefined ? req.body.end_date : current.end_date)
      : null;
    const occurrenceCount = endType === 'after_count'
      ? (req.body.occurrence_count !== undefined ? Number(req.body.occurrence_count) : current.occurrence_count)
      : null;
    // Reaktivieren (enabled -> true) hebt einen Abschluss auf.
    const completedAt = nextEnabled ? null : current.completed_at;
    const endErrors = endConfigErrors({
      end_type: endType, end_date: endDate, occurrence_count: occurrenceCount,
      next_payment_date: nextPaymentDate, occurrences_done: current.occurrences_done,
    }, { stillCompleted: Boolean(completedAt) });
    if (endErrors.length) return res.status(400).json(problemBody(endErrors));
    const metaGone = selectedMetaGone(value('category_id', current.category_id), value('payment_method_id', current.payment_method_id));
    if (metaGone) return res.status(400).json(metaGone);
    const account = accountChoice(req, current);
    if (account.problem) return res.status(400).json(account.problem);
    // Another account in another currency takes the expected entry along only
    // with its amount (#3867). Without a rate nothing is saved. The rate is an
    // await, so everything above is asked again after it.
    if (nextEnabled && current.budget_entry_id && account.value !== current.account_id) {
      const archived = account.value == null ? null : db.get().prepare('SELECT archived FROM budget_accounts WHERE id = ?').pluck().get(account.value);
      const target = bookingCurrency({ account_id: account.value, account_archived: archived });
      if (target !== bookedCurrency(current)) {
        const next = {
          ...current, currency: validated.currency || current.currency, amount: Number(value('amount', current.amount)),
        };
        const amount = bookingAmount(next, target, rate);
        if (amount === undefined && attempt < RATE_ATTEMPTS) {
          return updateSubscription(req, res, await fetchBookingRates(next.currency, target), attempt + 1, before ?? current);
        }
        if (amount == null) return noExchangeRate(res);
      }
    }
    db.get().prepare(`
      UPDATE budget_subscriptions SET
        name = ?, description = ?, amount = ?, currency = ?, billing_cycle = ?, cycle_interval = ?,
        next_payment_date = ?, category_id = ?, payment_method_id = ?, reminder_days = ?, reminder_enabled = ?, enabled = ?,
        website_url = ?, logo_data = ?, brand_color = ?, notes = ?, account_username = ?, visibility = ?,
        end_type = ?, end_date = ?, occurrence_count = ?, completed_at = ?, account_id = ?, auto_renew = ?,
        never_started = CASE WHEN ? THEN 0 ELSE never_started END
      WHERE id = ?
    `).run(
      value('name', current.name)?.trim(), value('description', current.description)?.trim() || null,
      Number(value('amount', current.amount)), validated.currency || current.currency,
      value('billing_cycle', current.billing_cycle), validated.cycleInterval || current.cycle_interval,
      nextPaymentDate, value('category_id', current.category_id) || null,
      value('payment_method_id', current.payment_method_id) || null,
      validated.reminderDays ?? current.reminder_days,
      value('reminder_enabled', Boolean(current.reminder_enabled)) ? 1 : 0, nextEnabled,
      value('website_url', current.website_url)?.trim() || null, value('logo_data', current.logo_data) || null,
      value('brand_color', current.brand_color) || null, value('notes', current.notes)?.trim() || null,
      value('account_username', current.account_username)?.trim() || null, nextVisibility,
      endType, endDate, occurrenceCount, completedAt, account.value, autoRenew, nextEnabled, id,
    );
    const row = await syncBudgetExpense(id, rate);
    syncReminder(row);
    res.json({ data: decorate(row) });
  } catch (err) {
    if (err instanceof SubscriptionGoneError) return subscriptionGone(res);
    throw err;
  }
}

router.post('/:id/renew', validateRequest(), async (req, res) => {
  try {
    const id = pathId(req);
    /** @type {any} the rate a missing entry needs (see below) */
    let rate = null;
    let due = req.body?.due_date;
    for (let attempt = 0; ; attempt += 1) {
      let current = loadSubscription(id);
      if (!current) return subscriptionGone(res);
      // Verlaengern SCHREIBT: es rueckt den Zahlungstag vor, zaehlt eine Zahlung,
      // legt eine Buchung an und schliesst ein endliches Abo ab. Es folgt
      // deshalb derselben Regel wie PUT und DELETE - sie fehlte hier.
      if (!mayEditSub(req, current)) return res.status(403).json({ error: 'You cannot modify this subscription.', code: 403 });
      // The page shows the due date it books (#1233); without one it is the next at the
      // time of the click, also while that waits for a rate. Is it no longer the next one,
      // somebody else or the hourly run booked it: nothing is booked again, and the
      // answer is the subscription as it stands, without an undo.
      due ??= current.next_payment_date;
      if (due !== current.next_payment_date) {
        return res.json({ data: decorate(current) });
      }
      // Ein abgeschlossenes Abo hat keine naechste Zahlung (#2011). Ohne diese
      // Absage zaehlte jedes "Bezahlt" eine Zahlung, die es nie gab, setzte den
      // Abschluss neu und rueckte das Datum weiter - ein spaeteres Reaktivieren
      // begann zu spaet. Die Pruefung liest `current` aus demselben synchronen
      // Schritt, in dem renewOnce schreibt: kein await dazwischen.
      if (current.completed_at) {
        return res.status(409).json({ error: 'A completed subscription cannot be renewed.', code: 409, reason: 'subscriptions_subscription_completed' });
      }
      // No payment without its entry, as in the hourly run (#1233): a missing one is
      // written first. On a day that is already paid only the next one is written. Both
      // may need a rate, and after its await everything above is asked again. Without
      // a rate nothing is counted or written, and the answer says why.
      if (current.enabled && !current.budget_entry_id) {
        const paid = isPaid(current);
        const currency = bookingCurrency(current);
        const amount = bookingAmount(current, currency, rate);
        if (amount == null && !(paid && renewalStep(current, true).completed)) {
          if (amount === undefined && attempt < RATE_ATTEMPTS) {
            rate = await fetchBookingRates(current.currency, currency);
            continue;
          }
          return noExchangeRate(res);
        }
        if (!paid) current = applyBooking(id, rate).row;
      } else if (current.enabled && !isPaid(current)) {
        // An entry on an account in another currency waits for its rate here as in
        // the hourly run: nothing says its amount is in that currency (#3867).
        const currency = bookedCurrency(current);
        if (currency !== current.currency && currency !== budgetCurrency()) {
          const amount = bookingAmount(current, currency, rate);
          if (amount === undefined && attempt < RATE_ATTEMPTS) {
            rate = await fetchBookingRates(current.currency, currency);
            continue;
          }
          if (amount == null) return noExchangeRate(res);
        }
      }
      // Bis hierher kein await: renewOnce schreibt Datum, Zaehler, Abschluss und die
      // Uebergabe der bezahlten Buchung im selben synchronen Schritt (#2004).
      const { row, undo } = await renewOnce(current, actorId(req), rate);
      return res.json({ data: decorate(row), undo });
    }
  } catch (err) {
    if (err instanceof SubscriptionGoneError) return subscriptionGone(res);
    throw err;
  }
});

/*
 * EINE ZAHLUNG ZURUECKNEHMEN (Critique R23, D6). "Bezahlt" fragte vorher nach,
 * weil ein zweiter Wisch nichts zurueckholte (N4: Rueckfrage am Rueckweg statt
 * eines Rueckwegs). Jetzt fragt nichts vorher, und der Toast nimmt die Zahlung
 * ECHT zurueck: Faelligkeit und Zaehler stehen wie vorher, ein Abschluss ist
 * aufgehoben, die beim Bezahlen angelegte Buchung der naechsten Zahlung ist
 * weg, und die bezahlte Buchung ist wieder die verknuepfte "naechste Zahlung" -
 * der Sync schreibt sie danach aus der Zeile, wie vor dem Tipp.
 *
 * Body: { token } aus der Antwort von POST /:id/renew. Er gilt nur fuer die
 * juengste Zahlung, fuer den, der bezahlt hat, und nur, wenn die Zeile genau
 * der Stand ist, den EIN Verlaengern aus dem gemerkten macht - sonst hat
 * seither jemand anderes bezahlt oder bearbeitet, und die Antwort ist 409.
 */
router.post('/:id/renew/undo', validateRequest(), async (req, res) => {
  try {
    const id = pathId(req);
    const current = loadSubscription(id);
    if (!current) return subscriptionGone(res);
    if (!mayEditSub(req, current)) return res.status(403).json({ error: 'You cannot modify this subscription.', code: 403 });
    const stale = () => res.status(409).json({ error: 'The subscription changed since this payment.', code: 409, reason: 'subscriptions_renew_undo_stale' });
    const saved = takeRenewal(id, req.body?.token, actorId(req));
    if (!saved) return stale();
    const prev = { ...current, next_payment_date: saved.next_payment_date, occurrences_done: saved.occurrences_done };
    const step = renewalStep(prev, saved.already_paid);
    if (step.nextDate !== current.next_payment_date || step.occurrencesDone !== Number(current.occurrences_done || 0)
      || Boolean(step.completed) !== Boolean(current.completed_at)
      || (current.budget_entry_id ?? null) !== saved.next_entry_id) return stale();
    const paid = saved.paid_entry_id == null ? null : db.get().prepare(`
      SELECT id FROM budget_entries
      WHERE id = ? AND category = 'subscriptions' AND date = ?
        AND NOT EXISTS (SELECT 1 FROM budget_subscriptions s WHERE s.budget_entry_id = budget_entries.id)
    `).get(saved.paid_entry_id, saved.next_payment_date);
    if (saved.paid_entry_id != null && !paid) return stale();
    const prevDate = { value: saved.next_payment_date };
    const prevDone = saved.occurrences_done;
    const b = { enabled: saved.enabled };
    // Bis hierher kein await: Pruefen und Zuruecksetzen in einem synchronen Schritt.
    withTx(db.get(), () => {
      if (current.budget_entry_id) db.get().prepare('DELETE FROM budget_entries WHERE id = ?').run(current.budget_entry_id);
      if (paid) db.get().prepare('DELETE FROM subscription_payments WHERE budget_entry_id = ?').run(paid.id);
      db.get().prepare(`
        UPDATE budget_subscriptions
        SET next_payment_date = ?, occurrences_done = ?, budget_entry_id = ?,
            enabled = CASE WHEN ? THEN ? ELSE enabled END,
            completed_at = CASE WHEN ? THEN NULL ELSE completed_at END
        WHERE id = ?
      `).run(prevDate.value, prevDone, paid?.id ?? null, step.completed ? 1 : 0, b.enabled ? 1 : 0, step.completed ? 1 : 0, id);
    });
    let row;
    try {
      row = await syncBudgetExpense(id);
    } catch (err) {
      if (err instanceof SubscriptionGoneError) throw err;
      log.warn(`Undo of renewal ${id} saved; its booking amount waits for the exchange rate:`, err.message);
      row = loadSubscription(id);
      if (!row) throw new SubscriptionGoneError();
    }
    syncReminder(row);
    res.json({ data: decorate(row) });
  } catch (err) {
    if (err instanceof SubscriptionGoneError) return subscriptionGone(res);
    throw err;
  }
});

router.delete('/:id', validateRequest(), (req, res) => {
  const id = pathId(req);
  // Die 404 heisst hier nur "gibt es nicht mehr": loadSubscription liest
  // ohne Sichtbarkeitsfilter, ein fremdes privates Abo endet unten mit 403.
  const existing = loadSubscription(id);
  if (!existing) return subscriptionGone(res);
  if (!mayEditSub(req, existing)) return res.status(403).json({ error: 'You cannot modify this subscription.', code: 403 });
  withTx(db.get(), () => {
    const subscription = loadSubscription(id);
    db.get().prepare("DELETE FROM reminders WHERE entity_type = 'subscription' AND entity_id = ?").run(id);
    db.get().prepare('DELETE FROM budget_subscriptions WHERE id = ?').run(id);
    if (subscription?.budget_entry_id) {
      db.get().prepare('DELETE FROM budget_entries WHERE id = ?').run(subscription.budget_entry_id);
    }
  });
  res.status(204).end();
});

// No error handler of its own (#2810): a router-level one answered every
// `next(err)` with 500, the 400 of validateRequest() too. An unexpected error
// reaches the central handler (server/middleware/error-handler.js) like in
// every other route file.

export default router;
