/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { showToast } from '/utils/toast-show.ts';
import { vibrate } from '/utils/tactile.ts';
import { normalizePantryQuantity } from '/shared/pantry-units.ts';
import { pantryMod, pantryHooks, state, intents, unknownStock, QUANTITY_DEBOUNCE_MS, settledAt } from './state.ts';
import { quantityOf, withIntent } from './format.ts';
import { readOnly, liveRow, stateItem } from './common.ts';
import { loadPantry } from './data.ts';
import { productKeyOf } from './products.ts';
import { renderFilters } from './views/filters.ts';
import { refreshRowQuantity } from './views/product.ts';
import {
  settleUnknownStock, markStockUnknown, stockOutcomeOpen, sentOpen, writeErrorSentence, stepFalls, stepsHeard, tellStepFell, tellUnheard, decideFallenOnStock,
  versionOf, isVersionConflict, versionConflictData, conflictMatches, applyConflictBatch,
} from './stock.ts';
import { queueWrite, runningWrite, writesBehind, sendAlongside, writeTimedOut, pageInView, watchVisibility, type PantryRunningWrite } from './write-queue.ts';
import { parkStep, unparkStep, stepKey, type PantryStepKey } from './outbox.ts';
import type { PantryIntent, PantryItem, PantryOpenStep } from './types.ts';

/**
 * Finds the open predecessor step in `sent` whose landing explains a 409
 * conflict payload (`quantity` and `version` both match). Returns null when
 * none fits (another device changed the batch).
 */
function matchOpenPredecessor(sent: PantryOpenStep[], data: { quantity?: number | string | null; version?: unknown }): PantryOpenStep | null {
  const version = versionOf(data);
  if (version == null) return null;
  const quantity = normalizePantryQuantity(data.quantity, { fallback: NaN });
  if (!Number.isFinite(quantity)) return null;
  const matches = sent.filter((entry) => entry.version === version && entry.quantity === quantity);
  return matches.length ? matches[matches.length - 1] : null;
}

/**
 * THE NOTICE OF A STEP THAT GOES OUT AS THE PAGE CLOSES (#3594): nobody may be
 * left to read its answer. One per step (outbox.ts, #3722).
 */
function closingNotice(key: PantryStepKey) {
  const { batch, step: seq } = key;
  // Whether the keepalive resend is still on its way, and whether the user has
  // heard meanwhile that the PATCH beside it failed.
  let resendOut = false;
  let heard = false;
  // Whether the PATCH beside the resend has its receipt. The stock is a version
  // on then, so the resend can no longer change it, however it ends (#3812).
  let booked = false;
  /** The answer was read, or its failure told. */
  const read = () => unparkStep(key);
  const settled = (body: { expected_version?: number }) => booked && body.expected_version != null;
  return {
    read,
    /** The step's own receipt was read: it is booked. */
    receipt() {
      booked = true;
      read();
    },
    /** Parks what goes out now; a later call replaces it (the retry, #3388). */
    park(sent: number, version: number | null | undefined) {
      parkStep(key, {
        batch, notice: true, sent, ...(version != null ? { sentVersion: version } : {}),
        at: Date.now(), user: pantryMod._userId,
      });
    },
    /**
     * The message that the step failed came up on a pantry in view (#3719):
     * what is parked for it goes. While a resend is out and the outcome of the
     * PATCH is open, the resend decides.
     */
    told(err: unknown) {
      if (resendOut && stockOutcomeOpen(err)) heard = true;
      else read();
    },
    /** The same value once more with keepalive, beside the PATCH in flight (#3339/1). */
    resend(body: { quantity: number; expected_version?: number }) {
      resendOut = true;
      sendAlongside(batch, (signal) => api.patch(`/pantry/${batch}`, body, { keepalive: true, signal }))
        .then((res) => {
          resendOut = false;
          // A body that broke off (`null`) was not read: mark unknown so a read
          // from before this resend landed cannot decide the fallen step (#3729).
          if ((res as { data?: unknown } | null)?.data || heard) read();
          else {
            if (!settled(body) && runningWrite(batch)?.seq !== seq && markStockUnknown(batch)) tellStepFell(batch);
            tellUnheard();
          }
        })
        .catch((err) => {
          // Given up after the timeout or ended open, the resend may have landed
          // or not: the batch is unknown (#3339/2), and a read started before it
          // landed settles nothing (#3729). Not while the PATCH beside it is still
          // out: marking drops the step, and the PATCH would then fail unheard.
          // Its own end marks the batch. A step tapped since falls with it, and
          // nothing else would say so (#3722).
          if (stockOutcomeOpen(err) && !settled(body) && runningWrite(batch)?.seq !== seq && markStockUnknown(batch)) tellStepFell(batch);
          // However it ended, the PATCH beside it still decides, unless that
          // failed already: heard by the user, or told now.
          resendOut = false;
          if (heard) read();
          else tellUnheard();
        });
    },
  };
}

/**
 * A step fell: its row shows the server stock again. False without a row. Then
 * the page was left (no redrawing a detached row, no pantry toast on another
 * page; the next visit tells it), or only a search or a filter took the row
 * away, and the pantry in view tells it now (#3722).
 */
function showServerStock(id: number, row: HTMLElement, current: PantryItem | undefined): boolean {
  const rowNow = liveRow(id, row);
  if (!rowNow) {
    tellUnheard();
    return false;
  }
  if (current) refreshRowQuantity(rowNow, withIntent(current));
  if (renderFilters().wasReset) pantryHooks.renderList!();
  return true;
}

/**
 * The list after a read in the middle of a step (#3339/9). Nobody asked for
 * it, so the button the user is on keeps the focus, and the row being stepped
 * keeps its place under "Running low" (#3845): the next tap must not hit
 * another product. The other rows show what was read.
 */
function redrawInPlace(item: PantryItem): void {
  const list = pantryMod._container?.querySelector<HTMLElement>('#pantry-list');
  const active = document.activeElement as HTMLElement | null;
  const id = list?.contains(active) ? active?.closest<HTMLElement>('.pantry-row')?.dataset.id : undefined;
  const action = active?.dataset?.action;
  let entry: HTMLElement | null = list?.querySelector<HTMLElement>(`.pantry-row[data-id="${item.id}"]`) ?? null;
  while (entry && !entry.parentElement?.classList.contains('pantry-rows')) entry = entry.parentElement;
  const hold = entry ? { key: productKeyOf(item), index: [...entry.parentElement!.children].indexOf(entry) } : null;
  renderFilters();
  pantryHooks.renderList!({ hold });
  if (id && action) list!.querySelector<HTMLElement>(`.pantry-row[data-id="${id}"] [data-action="${action}"]`)?.focus({ preventScroll: true });
}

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
  // The step holds the ones it replaces in its quantity, and answers for them (#3722).
  const key = stepKey(item.id, seq, vorher?.key);

  // The write of this step, in the batch's queue (#3307). The timer and the
  // pagehide flush both start it; whichever runs first sends, and the other
  // finds the intent settled or replaced and stops - one PATCH per step.
  const running: PantryRunningWrite = { kind: 'step', seq };
  const notice = closingNotice(key);
  // The step's write failed: the intent falls, the row shows the server stock.
  // `hasKeepaliveResend`: a keepalive resend went out beside this PATCH and may
  // have landed even when this original request failed with a non-open status.
  const fail = (err: unknown, hasKeepaliveResend = false) => {
    const conflict = isVersionConflict(err);
    const conflictData = versionConflictData(err);
    const current = state.items.find((i) => i.id === item.id);
    if (conflict && current && conflictData) applyConflictBatch(current, conflictData);

    const aktuell = intents.get(item.id);
    if (aktuell?.seq !== seq) {
      if (conflict) {
        // Another device changed the batch (an open predecessor that landed was
        // already handled before reaching fail()). The newer step was counted
        // from stale stock too: drop it, re-read as for an unknown stock, and
        // tell the user (#3388). It covers this one.
        if (!markStockUnknown(item.id)) stepFalls(key);
        if (!showServerStock(item.id, row, current)) return;
        showToast(t('pantry.stepDropped', { name: current?.name ?? item.name }), 'warning');
        stepsHeard(item.id);
        return;
      }
      // A later tap replaced this step and holds it in its target. Whether it
      // was booked decides what that step counts from, so what went out is
      // noted for the next booking's answer to tell (landedOn, #3417) and for
      // the next step's 409 check (#3388). Carrying this entry in `intent.sent`
      // also marks the newer step as carrying an open predecessor (#3388/1): if
      // the newer step fails even without a timeout, the batch is marked unknown.
      if (running.quantity != null && (stockOutcomeOpen(err) || hasKeepaliveResend)) {
        intent.sent.push({
          quantity: running.quantity,
          version: running.expectedVersion != null ? running.expectedVersion + 1 : null,
        });
      }
      return;
    }
    // DIE ABSICHT FAELLT, mehr passiert nicht. Was die Zeile danach zeigt,
    // ist der Serverstand - der aktuellste, den wir haben. Es gibt keinen
    // gemerkten Ruecksprungwert mehr, der dabei veralten koennte.
    intents.delete(item.id);
    // What this page parked for the step on a pagehide falls with it (#3339/3):
    // no later load may write it. It stays as fallen until the message below
    // has come up where the user sees it (#3719, #3722).
    // Refused for sure, it keeps no amount, unless a resend of it is out (#3812).
    stepFalls(key, running.quantity == null ? undefined
      : hasKeepaliveResend ? { quantity: running.quantity, version: running.expectedVersion } : sentOpen(err, running.quantity, running.expectedVersion));
    // Given up by the queue (#3339/2), its answer lost or unreadable (#3417),
    // refused with 409 (#3388), or carrying an open predecessor (#3388/1):
    // re-read from the server so the row and next step match what is stored.
    if (conflict || stockOutcomeOpen(err) || intent.sent.length) markStockUnknown(item.id);
    if (!showServerStock(item.id, row, current)) return;
    if (conflict) showToast(t('pantry.stepDropped', { name: current?.name ?? item.name }), 'warning');
    else showToast(writeErrorSentence(err), 'danger');
    if (pageInView()) notice.told(err);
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
        // The read replaced every row of the state, not only this batch's.
        if (load !== null) redrawInPlace(item);
      }
      const own = intents.get(item.id);
      if (own?.seq !== seq) return;
      // What the intent says NOW, not at the tap: a take or an undo that went
      // first has moved it by what it changed (applyServerQuantity).
      sending = own.quantity;
      let expectedVersion = own.baseVersion;
      running.quantity = sending;
      running.expectedVersion = expectedVersion;
      running.keepalive = own.keepalive;
      sentWithKeepalive = own.keepalive;
      // The step goes out, so the page lives: what it parked for this step on
      // a pagehide (outbox.ts) is void, this write decides. Not before: a page
      // that dies in a return above, or while it reads, keeps the entry.
      unparkStep(key);
      decideFallenOnStock(item.id);
      if (own.keepalive) notice.park(sending, expectedVersion);
      // keepalive once the page is going (flush): the request has to outlive
      // the document, the browser would end it with the page otherwise.
      const patchOpts = own.keepalive ? { keepalive: true, signal } : { signal };
      const patchBody = (ver: number | null) => (ver != null ? { quantity: sending, expected_version: ver } : { quantity: sending });
      let res;
      try {
        res = await api.patch(`/pantry/${item.id}`, patchBody(expectedVersion), patchOpts);
      } catch (err) {
        if (signal.aborted) throw err;
        const conflictData = versionConflictData(err);
        if (!conflictData) throw err;
        // Our own keepalive resend (sendAlongside) landed before this original
        // PATCH, leaving the exact quantity and version we sent: treat it as
        // the confirmed receipt instead of a conflict (#3388).
        if (running.keepalive && !sentWithKeepalive && expectedVersion != null
          && conflictMatches(conflictData, sending, expectedVersion + 1)) {
          res = { data: conflictData };
        } else {
          // An open predecessor in `own.sent` landed after its answer was lost
          // or timed out: rebase onto it and retry once against the version it
          // left (this step's `sending` already holds that predecessor).
          const matched = matchOpenPredecessor(own.sent, conflictData);
          if (!matched) throw err;
          const current = state.items.find((i) => i.id === item.id);
          if (current) {
            current.quantity = matched.quantity;
            if (matched.version != null) current.version = matched.version;
          }
          settledAt.set(item.id, pantryMod._pantryLoadSeq);
          const latest = intents.get(item.id);
          if (latest) {
            latest.base = matched.quantity;
            latest.baseVersion = matched.version;
          }
          own.sent.length = 0;
          // A still-newer tap replaced this step meanwhile: it will send from
          // the confirmed predecessor's version, so skip the redundant retry.
          if (latest?.seq !== seq) {
            notice.read();
            return;
          }
          expectedVersion = latest.baseVersion;
          running.expectedVersion = expectedVersion;
          // The notice says what was sent last (#3594).
          if (own.keepalive) notice.park(sending, expectedVersion);
          res = await api.patch(`/pantry/${item.id}`, patchBody(expectedVersion), patchOpts);
        }
      }
      // Given up by the queue meanwhile (#3339/2): later writes of the batch
      // may already have run, so a late answer that slipped past abort must
      // not touch state or a newer intent.
      if (signal.aborted) return;
      // A 200 whose body broke off comes out of apiFetch() as `null`: booked
      // or not, nothing was read. An open outcome, as for take and undo (#3417).
      if (!res?.data) throw Object.assign(new Error('The step answered without a readable receipt.'), { status: 0 });
      notice.receipt();
      // Ueberholt: ein spaeterer Schritt hat die Absicht ersetzt, sein Ausgang
      // entscheidet. Der Server steht trotzdem auf `sending` - das gehoert in den
      // SERVERSTAND, damit ein Fehlschlag des spaeteren nicht daran vorbei
      // zurueckfaellt.
      const aktuell = intents.get(item.id);
      // NUR die Menge (und Version) aus der Antwort. Sie ist ein Schnappschuss
      // vom Zeitpunkt DIESES Schreibvorgangs und fuer nichts anderes autoritativ
      // - hat jemand Name, Ort oder Notiz geaendert, holt die naechste
      // Auffrischung das.
      const bestaetigt = normalizePantryQuantity(res.data?.quantity, { fallback: sending });
      const freshVersion = versionOf(res.data);
      const current = state.items.find((i) => i.id === item.id);
      if (current) {
        current.quantity = bestaetigt;
        if (freshVersion != null) current.version = freshVersion;
      }
      settledAt.set(item.id, pantryMod._pantryLoadSeq);
      if (aktuell?.seq !== seq) {
        // The later step's target holds this one, and the stock now does too:
        // it counts from here, or a take or an undo between the two would move
        // it by this step a second time (rebaseWaitingStep, #3339/8).
        if (aktuell) {
          aktuell.base = bestaetigt;
          if (freshVersion != null) aktuell.baseVersion = freshVersion;
        }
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
      const hasKeepaliveResend = Boolean(running.keepalive && !sentWithKeepalive);
      fail(err, hasKeepaliveResend);
      // A keepalive resend of the same value went out beside this request
      // (flush, #3339/1) and may have landed: the step's outcome is open, not
      // failed. The list reads the batch instead of keeping the stock from
      // before, or the next step would count from that and lose this one.
      // Once is enough: fail() marked it already where the answer was open.
      if (hasKeepaliveResend && !unknownStock.has(item.id) && markStockUnknown(item.id)) tellStepFell(item.id);
    }
  }, running).catch((err) => {
    // The queue gave the write up: the body never got to its own catch.
    // Anything else is a fault and surfaces; the body handled every failure
    // of the request itself (fail).
    if (!writeTimedOut(err)) throw err;
    fail(err);
  });
  const timer = setTimeout(send, pantryMod.QUANTITY_DEBOUNCE_MS_OVERRIDE ?? QUANTITY_DEBOUNCE_MS);

  const sourceItem = stateItem(item.id) ?? item;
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
    base: vorher ? vorher.base : Number(sourceItem.quantity),
    baseVersion: vorher ? vorher.baseVersion : versionOf(sourceItem),
    sent: vorher ? vorher.sent : [],
    key,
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
      // The step's own PATCH is out: its notice stands until an answer is read.
      const out = own === running && own.quantity != null;
      if (out) notice.park(own.quantity!, own.expectedVersion);
      if (out && !own.keepalive && writesBehind(item.id) === 0) {
        own.keepalive = true;
        const quantity = own.quantity!;
        const resendBody = own.expectedVersion != null
          ? { quantity, expected_version: own.expectedVersion }
          : { quantity };
        notice.resend(resendBody);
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
        parkStep(key, {
          batch: item.id,
          base: intent.base,
          ...(intent.baseVersion != null ? { baseVersion: intent.baseVersion } : {}),
          net: Math.round((intent.quantity - intent.base) * 100) / 100,
          booking: { kind: ahead.kind, amount: ahead.amount },
          unit: String(stateItem(item.id)?.unit ?? item.unit ?? ''),
          at: Date.now(),
          user: pantryMod._userId,
        });
      } else if (!out && (ahead || unknownStock.has(item.id))) {
        // An unknown stock is read before the step goes out: the page may end
        // during that read, also with nothing in front.
        parkStep(key, { batch: item.id, notice: true, at: Date.now(), user: pantryMod._userId });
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
 * Dasselbe Muster wie `bindDeleteFlush` in utils/undo-delete.ts (Audit F-13): einmal
 * global gebunden, `pagehide` deckt Tab-Schließen, Reload und den
 * App-Wechsel auf iOS ab.
 */
function bindQuantityFlush() {
  if (pantryMod._quantityFlushBound) return;
  pantryMod._quantityFlushBound = true;
  // Before the flush: it may start the first write of this document, and that
  // write has to know already that the page went (pageInView, #3719).
  watchVisibility();
  window.addEventListener('pagehide', () => {
    for (const intent of [...intents.values()]) intent.flush?.();
  });
}
