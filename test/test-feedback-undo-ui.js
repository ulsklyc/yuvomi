/**
 * Test: EINE Rueckmeldung mit Rueckweg (Critique R23, D6)
 * Zweck: Statusaktionen (Abhaken, Freigeben, Auschecken, Einnehmen, Abo bezahlen)
 *        quittieren "<Objekt> <Verb>" mit Rueckgaengig, das am Server ECHT
 *        zuruecknimmt; Loeschen geht mit Rueckgaengig, eine Rueckfrage bleibt nur
 *        den Behaeltern (Medikament mit Protokoll, Laborbefund, Konto mit
 *        Buchungen, Ausgabengruppe). Die Server-Gegenwege halten die Route-Suiten
 *        (rewards-routes, housekeeping-routes, health-api,
 *        subscription-renew-permission); hier steht, dass die Seiten sie nutzen.
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-feedback-undo-ui.js
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { offerUndo } from '../public/utils/undo-delete.ts';
import { healthSource, pageSource } from './page-files.js';

/** Der Rumpf einer Funktion (bis zur naechsten Funktion auf oberster Ebene). */
function body(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, `${signature} fehlt`);
  const rest = src.slice(start + signature.length);
  const end = rest.search(/\n(?:export )?(?:async )?function |\n\/\*\*|\nconst [A-Za-z]+ = /);
  return rest.slice(0, end < 0 ? undefined : end);
}

test('undo-delete: offerUndo ist der eine Baustein der Quittung mit Rueckweg', async (t) => {
  /** @type {any[][]} */
  const shown = [];
  const own = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { yuvomi: { showToast: (/** @type {any[]} */ ...args) => { shown.push(args); return true; } } } });
  t.after(() => { if (own) Object.defineProperty(globalThis, 'window', own); else Reflect.deleteProperty(globalThis, 'window'); });
  let undone = 0;
  const undo = async () => { undone += 1; };

  const receipt = offerUndo({ message: 'Ibuprofen eingenommen.', undo, scope: 7 });
  const [message, tone, duration, action, { scope, handle }] = shown[0];
  assert.deepEqual([message, tone, duration, scope], ['Ibuprofen eingenommen.', 'default', 5000, 7], 'eine Form: default, Frist, Modul-Marke');
  assert.equal(receipt.shown, true);
  /** @type {string[]} */
  const later = [];
  handle.setMessage = (/** @type {string} */ text) => later.push(text);
  receipt.update('Naechste morgen.');
  assert.deepEqual(later, ['Naechste morgen.'], 'der Nachtrag geht an denselben Toast');
  await action();
  await action();
  assert.equal(undone, 1, 'zweimal getippt nimmt einmal zurueck');

  // QUITTUNG IM TIPP (R24): Rueckgaengig wartet auf die laufende Anfrage und tut nichts, wenn sie scheiterte.
  let answer = () => {};
  offerUndo({ message: 'Erledigt.', undo, pending: new Promise((resolve) => { answer = () => resolve(null); }) });
  const waiting = shown[1][3]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(undone, 1, 'die Anfrage laeuft noch');
  answer();
  await waiting;
  assert.equal(undone, 2);
  /** @type {Error[]} */
  const errors = [];
  offerUndo({ message: 'Erledigt.', undo, onError: (err) => errors.push(err), pending: Promise.reject(new Error('offline')) });
  await shown[2][3]();
  assert.deepEqual([undone, errors.length], [2, 0], 'nichts zurueckzunehmen, und den Fehler meldet der Aufrufer');
  offerUndo({ message: 'Erledigt.', undo: async () => { throw new Error('409'); }, onError: (err) => errors.push(err) });
  await shown[3][3]();
  assert.deepEqual(errors.map((err) => err.message), ['409'], 'ein gescheiterter Rueckweg kommt beim Aufrufer an');
});

// Aufgaben (Haken und Wisch: Quittung im Tipp mit Titel von vor dem Wechsel,
// offene Teilaufgaben samt "Alle abhaken"): die Seite laeuft seit Aufgaben PR 3
// in test-tasks-page.js.

// Belohnungen (Freigeben/Ablehnen ohne Rueckfrage, Quittung mit Praemie und
// Person, Rueckgaengig schickt reopen): die Seite laeuft seit Praemien PR 3 in
// test-rewards-page.js.

// Haushaltshilfe (Ein-/Auschecken, Erledigen, Besuch loeschen, Bezahlen): die
// Seite laeuft seit Haushaltshilfe PR 3 in test-housekeeping-page.js, dort
// stehen Quittung vor der Antwort, Rueckweg und Folgeknopf.

test('Gesundheit: eine Dosis quittiert mit Namen und schreibt beim Rueckgaengig den Abzug gut', () => {
  const src = healthSource();
  const ack = body(src, 'function acknowledgeDose(');
  assert.match(ack, /\/health\/logs\/\$\{log\.id\}\/undo/);
  assert.match(ack, /stock_deducted/);
  for (const fn of ['async function handlePrnDose(', 'async function handleDose(', 'async function handleOverviewDose(']) {
    assert.match(body(src, fn), /acknowledgeDose\(/, `${fn} quittiert ueber acknowledgeDose`);
    assert.doesNotMatch(body(src, fn), /showToast\(t\('health\.meds\.doseSaved'\)/, `${fn}: kein "Eintrag aktualisiert."`);
  }
  // Ein Loeschdialekt: Zeilen mit Rueckgaengig, die Behaelter fragen.
  for (const fn of ['function deleteMedLog(', 'function deleteActivity(', 'function deletePeriod(', 'function deleteDayLog(']) {
    const b = body(src, fn);
    assert.doesNotMatch(b, /confirmOverModal\(/, `${fn}: keine Rueckfrage`);
    assert.match(b, /deleteRowWithUndo\(/, `${fn}: Rueckgaengig`);
  }
  assert.match(body(src, 'async function deleteMed('), /confirmOverModal\(/, 'Medikament mit Protokoll ist ein Behaelter');
  assert.match(body(src, 'async function deleteLabReport('), /confirmOverModal\(/, 'Befund mit Werten ist ein Behaelter');
});

test('Abos: Bezahlen fragt nicht und nimmt per Marke zurueck; Loeschen geht mit Rueckgaengig', () => {
  const src = pageSource('subscriptions');
  const renew = body(src, 'async function renewSubscription(');
  assert.doesNotMatch(renew, /confirmModal\(/);
  assert.match(renew, /renew\/undo`, response\.undo\)/, 'zurueck geht nur die Marke des Servers');
  const del = body(src, 'async function deleteSubscription(');
  assert.doesNotMatch(del, /confirmModal\(/);
  assert.match(del, /scheduleUndoableDelete\(/);
  assert.match(del, /common\.deletedNamed/);
});

test('Inventar, Konto, geteilte Ausgabe, Notiz: Loeschen mit Rueckgaengig und Namen; ein Konto mit Buchungen fragt', () => {
  const inv = body(pageSource('inventory'), 'async function removeItem(');
  assert.doesNotMatch(inv, /confirmModal\(/);
  assert.match(inv, /scheduleUndoableDelete\(/);
  const budget = pageSource('budget');
  assert.match(budget, /if \(!\(Number\(account!?\.entry_count\) > 0\)\) \{[\s\S]{0,200}deleteEmptyAccountWithUndo\(account!?\)/);
  assert.match(body(budget, 'function deleteEmptyAccountWithUndo('), /scheduleUndoableDelete\(/);
  // Fremde private Buchungen am Konto weiss die Seite nicht (kein Orakel), und der
  // Server antwortet darauf nicht anders (Huelle, test:budget-accounts).
  assert.doesNotMatch(budget, /has_hidden_entries|account_delete_refused/);
  const split = pageSource('split-expenses');
  const del = split.slice(split.indexOf("#split-delete-expense')?.addEventListener"), split.indexOf("#split-expense-form')?.addEventListener('submit'"));
  assert.doesNotMatch(del, /confirmOverModal\(/);
  assert.match(del, /scheduleUndoableDelete\(/);
  assert.match(body(pageSource('notes'), 'async function deleteNote('), /common\.deletedNamed/);
});
