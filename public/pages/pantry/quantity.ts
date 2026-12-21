/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { api } from '/api.js';
import { showToast } from '/utils/toast-show.js';
import { vibrate } from '/utils/ux.js';
import { normalizePantryQuantity } from '/shared/pantry-units.ts';
import { pantryMod, pantryHooks, state, intents, unknownStock, QUANTITY_DEBOUNCE_MS, settledAt } from './state.ts';
import { quantityOf, withIntent } from './format.ts';
import { readOnly, liveRow, stateItem } from './common.ts';
import { loadPantry } from './data.ts';
import { renderFilters } from './views/filters.ts';
import { refreshRowQuantity } from './views/product.ts';
import { settleUnknownStock, markStockUnknown, stockOutcomeOpen, writeErrorSentence } from './stock.ts';
import { queueWrite, runningWrite, writesBehind, sendAlongside, writeTimedOut, type PantryRunningWrite } from './write-queue.ts';
import { parkStep, unparkStep } from './outbox.ts';
import type { PantryIntent, PantryItem } from './types.ts';

/**
 * Optimistischer ±-Schritt. Der PATCH wird entprellt, damit mehrfaches Tippen
 * einen Request auslöst statt fünf; beim Fehlschlag kehrt die Zeile auf den
 * Serverstand zurück.
 *
 * Die Zeile wird bewusst NICHT neu gefiltert: verschwände ein Artikel unter
 * dem Finger, sobald er den aktiven Filter verlässt, wäre der nächste Tap ein
 * Fehltap. Die Auswahl aktualisiert sich beim nächsten vollen Render.
 */
export function adjustQuantity(item: PantryItem, direction: number, row: HTMLElement): void {
  // Zweite Linie hinter dem fehlenden Stepper: ohne Schreibrecht keine
  // optimistische Menge und kein PATCH.
  if (readOnly()) return;
  const step = Number(row.querySelector<HTMLElement>('.pantry-stepper')?.dataset.step) || 1;
  // Der Ausgangspunkt ist, was die Zeile ZEIGT - eine schon laufende Absicht
  // eingeschlossen, sonst zaehlte jeder Schritt vom Serverstand aus neu.
  const previous = quantityOf(item);
  const next = normalizePantryQuantity(previous + direction * step, { fallback: previous });
  if (next === previous) return;

  const vorher = intents.get(item.id);
  if (vorher) clearTimeout(vorher.timer);
  const seq = ++pantryMod._quantitySeq;

  // The write of this step, in the batch's queue (#3307). The timer and the
  // pagehide flush both start it; whichever runs first sends, and the other
  // finds the intent settled or replaced and stops - one PATCH per step.
  const running: PantryRunningWrite = { kind: 'step', seq };
  // The step's write failed: the intent falls, the row shows the server stock.
  const fail = (err: unknown) => {
    const aktuell = intents.get(item.id);
    if (aktuell?.seq !== seq) {
      // A later tap replaced this step and holds it in its target. Whether it
      // was booked decides what that step counts from, so what went out is
      // noted for the next booking's answer to tell (landedOn, #3417). Only
      // what went out: a step given up while it still read sent nothing.
      if (running.quantity != null && stockOutcomeOpen(err)) intent.sent.push(running.quantity);
      return;
    }
    // DIE ABSICHT FAELLT, mehr passiert nicht. Was die Zeile danach zeigt,
    // ist der Serverstand - der aktuellste, den wir haben. Es gibt keinen
    // gemerkten Ruecksprungwert mehr, der dabei veralten koennte.
    intents.delete(item.id);
    // What this page parked for the step on a pagehide falls with it (#3339/3):
    // the user hears it failed, and no later load may write it.
    unparkStep(item.id);
    // Given up by the queue (#3339/2), or its answer lost or unreadable
    // (#3417): written or not, nobody knows; the list asks the server, and
    // the next step counts from what it holds. Also with
    // the row out of view (a filter, a search). Not for a step a later tap
    // replaced (the return above): that one is absolute and holds this one,
    // and its write settles the batch; a read and a shift by the stock read
    // would count this step twice where it landed late.
    // A step before this one may have been booked without an answer (#3417):
    // nobody settles that any more once this step falls, so the list asks too.
    if (stockOutcomeOpen(err) || intent.sent.length) markStockUnknown(item.id);
    const current = state.items.find((i) => i.id === item.id);
    // Die Seite wurde inzwischen verlassen: kein Zurückzeichnen einer
    // abgehängten Zeile und kein Vorrats-Toast auf einer fremden Seite.
    const rowNow = liveRow(item.id, row);
    if (!rowNow) return;
    if (current) refreshRowQuantity(rowNow, withIntent(current));
    if (renderFilters().wasReset) pantryHooks.renderList!();
    showToast(writeErrorSentence(err), 'danger');
  };
  // Whether this step's write is in the batch's queue already (the timer ran, or a flush).
  let queued = false;
  const send = () => {
    queued = true;
    return enqueue();
  };
  const enqueue = () => queueWrite(item.id, async (signal) => {
    // A later step replaced this one while it waited behind a take or an
    // undo, or this step was already sent: that one writes.
    if (intents.get(item.id)?.seq !== seq) return;
    let sending = next;
    // Whether this request itself went out with keepalive (a resend beside it is then never sent).
    let sentWithKeepalive = false;
    try {
      // The stock of this batch is unknown (unknownStock): read it first,
      // and the step moves by what is there.
      if (unknownStock.has(item.id)) {
        // A read in the queue starts after the mark. Dropped because a newer
        // load was there first, the state holds that newer one: it started
        // later still, so it qualifies as well.
        const load = await loadPantry();
        // Given up by the queue meanwhile (#3339/2): later writes of the batch
        // ran, and a take among them may have marked it unknown again. A read
        // from before them settles nothing (it would hide that take) and
        // writes nothing.
        if (signal.aborted) return;
        settleUnknownStock(item.id, load ?? pantryMod._pantryAppliedLoad);
      }
      const own = intents.get(item.id);
      if (own?.seq !== seq) return;
      // What the intent says NOW, not at the tap: a take or an undo that went
      // first has moved it by what it changed (applyServerQuantity).
      sending = own.quantity;
      running.quantity = sending;
      running.keepalive = own.keepalive;
      sentWithKeepalive = own.keepalive;
      // The step goes out, so the page lives: what it parked for this batch on
      // a pagehide (outbox.ts) is void, this write decides. Not before: a page
      // that dies in a return above, or while it reads, keeps the entry.
      unparkStep(item.id);
      // keepalive once the page is going (flush): the request has to outlive
      // the document, the browser would end it with the page otherwise.
      const res = await api.patch(`/pantry/${item.id}`, { quantity: sending }, own.keepalive ? { keepalive: true, signal } : { signal });
      // A 200 whose body broke off comes out of apiFetch() as `null`: booked
      // or not, nothing was read. An open outcome, as for take and undo (#3417).
      if (!res?.data) throw Object.assign(new Error('The step answered without a readable receipt.'), { status: 0 });
      // Ueberholt: ein spaeterer Schritt hat die Absicht ersetzt, sein Ausgang
      // entscheidet. Der Server steht trotzdem auf `sending` - das gehoert in den
      // SERVERSTAND, damit ein Fehlschlag des spaeteren nicht daran vorbei
      // zurueckfaellt.
      const aktuell = intents.get(item.id);
      // NUR die Menge aus der Antwort. Sie ist ein Schnappschuss vom Zeitpunkt
      // DIESES Schreibvorgangs und fuer nichts anderes autoritativ - hat jemand
      // Name, Ort oder Notiz geaendert, holt die naechste Auffrischung das.
      const bestaetigt = normalizePantryQuantity(res.data?.quantity, { fallback: sending });
      const current = state.items.find((i) => i.id === item.id);
      if (current) current.quantity = bestaetigt;
      settledAt.set(item.id, pantryMod._pantryLoadSeq);
      if (aktuell?.seq !== seq) {
        // The later step's target holds this one, and the stock now does too:
        // it counts from here, or a take or an undo between the two would move
        // it by this step a second time (rebaseWaitingStep, #3339/8).
        if (aktuell) aktuell.base = bestaetigt;
        // Confirmed: whatever was open before this write is settled by it.
        intent.sent.length = 0;
        return;
      }
      // Die eigene Absicht ist erfuellt und faellt - was die Zeile danach
      // zeigt, ist der bestaetigte Serverstand.
      intents.delete(item.id);
      const rowNow = liveRow(item.id, row);
      if (rowNow && current) refreshRowQuantity(rowNow, withIntent(current));
    } catch (err) {
      // Aborted by the queue's timeout: the queue reports that (below).
      if (signal.aborted) throw err;
      fail(err);
      // A keepalive resend of the same value went out beside this request
      // (flush, #3339/1) and may have landed: the step's outcome is open, not
      // failed. The list reads the batch instead of keeping the stock from
      // before, or the next step would count from that and lose this one.
      // Once is enough: fail() marked it already where the answer was open.
      if (running.keepalive && !sentWithKeepalive && !unknownStock.has(item.id)) markStockUnknown(item.id);
    }
  }, running).catch((err) => {
    // The queue gave the write up: the body never got to its own catch.
    // Anything else is a fault and surfaces; the body handled every failure
    // of the request itself (fail).
    if (!writeTimedOut(err)) throw err;
    fail(err);
  });
  const timer = setTimeout(send, pantryMod.QUANTITY_DEBOUNCE_MS_OVERRIDE ?? QUANTITY_DEBOUNCE_MS);

  const intent: PantryIntent = {
    quantity: next,
    seq,
    timer,
    keepalive: false,
    // The server stock this step was counted from: what moves it when that
    // stock turns out to be another (settleUnknownStock, applyServerQuantity),
    // so that `quantity - base` is always the steps the user tapped. A second
    // tap keeps the base of the first (#3339/8): the state may have changed
    // meanwhile by a load that settled nothing, and its stock is not what
    // the first step counted from.
    base: vorher ? vorher.base : Number(stateItem(item.id)?.quantity ?? item.quantity),
    sent: vorher ? vorher.sent : [],
    // `flush` schickt den gedebouncten Wert sofort ab, wenn die Seite
    // verschwindet, mit keepalive. Auch er steht in der Warteschlange der
    // Charge (#3307): ein Rueckgaengig, das noch unterwegs ist, ueberholt er
    // nicht, und ein Schreibvorgang, dessen Timer schon abgelaufen ist, geht
    // nicht ein zweites Mal raus. Mit leerer Warteschlange startet er noch im
    // selben Ereignis (Mikrotask). Eine Seite, die wirklich endet, solange
    // vor ihm etwas laeuft, verliert den Schritt - ein falscher absoluter
    // Wert waere schlimmer.
    //
    // Is the step's OWN PATCH already on its way, without keepalive, and
    // nothing queued behind it (#3339/1), the same absolute value goes out
    // once more with keepalive, beside it: the PATCH in flight may die with
    // the document. Later writes of the batch wait for both. With a write
    // queued behind the step, a resend could land after it and undo it, so
    // there is none.
    flush: () => {
      clearTimeout(timer);
      intent.keepalive = true;
      const own = runningWrite(item.id);
      if (own === running && !own.keepalive && own.quantity != null && writesBehind(item.id) === 0) {
        own.keepalive = true;
        const quantity = own.quantity;
        // Given up after the timeout, the resend may have landed or not: the
        // batch is unknown, like after any open outcome (#3339/2).
        sendAlongside(item.id, (signal) => api.patch(`/pantry/${item.id}`, { quantity }, { keepalive: true, signal }))
          .catch((err) => { if (writeTimedOut(err)) markStockUnknown(item.id); });
        return;
      }
      // A take or an undo of the batch is on its way in front of the step
      // (#3339/3): a page that really ends before it settles never sends the
      // step. It is parked for the next load, which decides it against the
      // stock (outbox.ts). Only behind exactly that one booking, with the
      // stock known: then the next load can tell where the booking leaves it.
      // Anything else in front - more writes, a stock nobody knows, or a step
      // before this one whose outcome is still open (`sent`, #3417) - and
      // the next load cannot tell where the step belongs: it parks a notice,
      // never written, only told (outbox.ts, PantryParkedNotice).
      const ahead = runningWrite(item.id);
      if (ahead && (ahead.kind === 'take' || ahead.kind === 'undo') && ahead.amount != null
        && !unknownStock.has(item.id) && !intent.sent.length && writesBehind(item.id) === (queued ? 1 : 0)) {
        parkStep({
          batch: item.id,
          base: intent.base,
          net: Math.round((intent.quantity - intent.base) * 100) / 100,
          booking: { kind: ahead.kind, amount: ahead.amount },
          unit: String(stateItem(item.id)?.unit ?? item.unit ?? ''),
          at: Date.now(),
          user: pantryMod._userId,
        });
      } else if (ahead) {
        parkStep({ batch: item.id, notice: true, at: Date.now(), user: pantryMod._userId });
      }
      send();
    },
  };
  intents.set(item.id, intent);

  vibrate(8);
  refreshRowQuantity(row, withIntent(item), { stepped: true });
  if (renderFilters().wasReset) pantryHooks.renderList!();
  bindQuantityFlush();
}

/**
 * Offene Mengenänderungen beim Verschwinden der Seite noch abschicken.
 *
 * Der Stepper schreibt 450ms gedebounced. Genau in diesem Fenster ist der
 * typische Ablauf: am Vorratsschrank stehen, „+" tippen, Telefon sperren. Der
 * Timer feuerte dann nie, die UI hatte den neuen Wert aber schon optimistisch
 * gezeigt - beim nächsten Öffnen stand der alte Bestand da, ohne jede Meldung.
 *
 * Dasselbe Muster wie `bindDeleteFlush` in utils/ux.js (Audit F-13): einmal
 * global gebunden, `pagehide` deckt Tab-Schließen, Reload und den
 * App-Wechsel auf iOS ab.
 */
function bindQuantityFlush() {
  if (pantryMod._quantityFlushBound) return;
  pantryMod._quantityFlushBound = true;
  window.addEventListener('pagehide', () => {
    for (const intent of [...intents.values()]) intent.flush?.();
  });
}
