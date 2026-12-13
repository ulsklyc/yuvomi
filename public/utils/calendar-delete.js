/**
 * Browser state for undoable calendar deletion.
 *
 * Pending removals are an overlay over the latest server response. The server
 * still owns the durable event, but the pending operation owns whether that
 * event may be rendered while the Undo toast is active.
 *
 * This deliberately mirrors the proven Documents folder-delete lifecycle.
 * It stays calendar-specific until both modules have enough shared invariants
 * to justify an abstraction instead of coupling two destructive workflows.
 */

const pendingByState = new WeakMap();

/**
 * Coordinate every request that may replace calendar events.
 *
 * Full range loads and event-only reconciliation share one generation lane:
 * either kind must invalidate the other. `invalidate()` also covers a quick
 * out-and-back navigation that can reuse an already loaded range without
 * starting another request.
 */
export function createCalendarLoadCoordinator() {
  let generation = 0;
  return {
    invalidate() {
      generation += 1;
    },
    /**
     * @template T
     * @param {() => Promise<T>} request
     * @param {{ apply: (result: T) => unknown, applyError?: ((err: Error) => unknown) | null, isCurrent?: () => boolean }} options
     * @returns {Promise<boolean>}
     */
    async run(request, { apply, applyError = null, isCurrent = () => true }) {
      const current = ++generation;
      let result;
      try {
        result = await request();
      } catch (err) {
        if (current !== generation || !isCurrent()) return false;
        if (applyError) {
          // The loads reject with the Error of /api.js (or a network TypeError).
          await applyError(/** @type {Error} */ (err));
          return true;
        }
        throw err;
      }
      if (current !== generation || !isCurrent()) return false;
      await apply(result);
      return true;
    },
  };
}

function eventKey(event) {
  return `${Number(event.id)}\u0000${event.start_datetime ?? ''}`;
}

function pendingState(state) {
  let pending = pendingByState.get(state);
  if (!pending) {
    pending = {
      eventOrder: state.events.map(eventKey),
      operations: new Set(),
      writeTails: new Map(),
    };
    pendingByState.set(state, pending);
  }
  return pending;
}

function reserveSeriesWrite(state, eventId) {
  const pending = pendingState(state);
  const key = Number(eventId);
  const previous = pending.writeTails.get(key) ?? Promise.resolve();
  let release;
  const turn = new Promise((resolve) => { release = resolve; });
  pending.writeTails.set(key, turn);
  let settled = false;

  const finish = () => {
    if (settled) return;
    settled = true;
    release();
    if (pending.writeTails.get(key) === turn) pending.writeTails.delete(key);
  };

  return {
    async run(task) {
      await previous;
      try {
        return await task();
      } finally {
        finish();
      }
    },
    cancel: finish,
  };
}

/**
 * Vergleicht zwei Schluessel desselben Serien-Vorkommens nach ihrer Lage in der
 * Serie (#2034). Der Server nennt ein Vorkommen in einer von drei Formen
 * (`YYYY-MM-DD`, `YYYY-MM-DDTHH:MM:SSZ`, `YYYY-MM-DDTHH:MM:SS`), und eine Serie
 * kann nach der Umstellung beide Generationen nebeneinander tragen. Gleiche
 * Form: der Text ordnet richtig (ISO). Verschiedene Form: es zaehlt das Datum -
 * die alte Form IST der Tag, und mehr als den Tag weiss der Browser an ihr
 * nicht. Bis hierher schnitt `slice(0, 10)` jede Form auf den Tag und liess
 * zwei Vorkommen desselben UTC-Tags gleich aussehen.
 */
export function compareRecurrenceIds(left, right) {
  const a = String(left);
  const b = String(right);
  const sameForm = a.length === b.length;
  const x = sameForm ? a : a.slice(0, 10);
  const y = sameForm ? b : b.slice(0, 10);
  return x < y ? -1 : x > y ? 1 : 0;
}

function overlayRecurrenceId(event) {
  for (const identity of [event.recurrence_id, event.recurrence_identity]) {
    if (typeof identity === 'string' && /^\d{4}-\d{2}-\d{2}/.test(identity)) {
      return identity;
    }
  }
  // Legacy expanded master rows predate explicit recurrence metadata. A linked
  // row always carries series_id + recurrence_id, so its moved display date
  // must never become the original-slot boundary.
  if (event.series_id != null) return null;
  return String(event.start_datetime ?? '').slice(0, 10);
}

function matchesDelete(event, {
  eventId,
  seriesId = eventId,
  scope,
  occurrenceDate,
  recurrenceId = occurrenceDate,
}) {
  if (scope === 'this') {
    return Number(event.id) === Number(eventId)
      && String(event.start_datetime ?? '').slice(0, 10) === occurrenceDate;
  }
  if (Number(event.series_id ?? event.id) !== Number(seriesId)) return false;
  if (scope === 'following') {
    const identity = overlayRecurrenceId(event);
    return identity !== null && compareRecurrenceIds(identity, recurrenceId) >= 0;
  }
  return true;
}

function mergeInCanonicalOrder(current, restored, originalOrder) {
  const currentByKey = new Map(current.map((event) => [eventKey(event), event]));
  const restoredByKey = new Map(restored.map((event) => [eventKey(event), event]));
  const merged = [];
  for (const key of originalOrder) {
    const event = currentByKey.get(key) ?? restoredByKey.get(key);
    if (event) merged.push(event);
    currentByKey.delete(key);
    restoredByKey.delete(key);
  }
  merged.push(...currentByKey.values(), ...restoredByKey.values());
  return merged;
}

function eventsIncludingPendingSnapshots(state, pending) {
  const byKey = new Map();
  for (const event of state.events) byKey.set(eventKey(event), event);
  for (const operation of pending.operations) {
    for (const event of operation.removedEvents) {
      const key = eventKey(event);
      if (!byKey.has(key)) byKey.set(key, event);
    }
  }
  return [...byKey.values()];
}

/** Reapply pending removals after an optimistic change or a fresh range load. */
export function applyPendingCalendarDeleteOverlay(state, { freshEvents = false } = {}) {
  const pending = pendingByState.get(state);
  if (freshEvents && pending) {
    pending.eventOrder = state.events.map(eventKey);
    for (const operation of pending.operations) {
      operation.removedEvents = state.events.filter(operation.matches);
    }
  }
  if (!pending?.operations.size) return;
  state.events = state.events.filter((event) => {
    for (const operation of pending.operations) {
      if (operation.matches(event)) return false;
    }
    return true;
  });
}

/** Begin one optimistic removal and return its single-settlement lifecycle. */
export function beginOptimisticCalendarDelete(state, deleteScope) {
  const pending = pendingState(state);
  const candidates = eventsIncludingPendingSnapshots(state, pending);
  const operation = {
    matches: (event) => matchesDelete(event, deleteScope),
    removedEvents: candidates.filter((event) => matchesDelete(event, deleteScope)),
  };
  pending.operations.add(operation);
  applyPendingCalendarDeleteOverlay(state);

  let settled = false;
  const finish = () => {
    if (settled) return false;
    settled = true;
    pending.operations.delete(operation);
    return true;
  };

  return {
    restore() {
      if (!finish()) return false;
      state.events = mergeInCanonicalOrder(
        state.events,
        operation.removedEvents,
        pending.eventOrder,
      );
      applyPendingCalendarDeleteOverlay(state);
      if (!pending.operations.size) pendingByState.delete(state);
      return true;
    },
    commit() {
      if (!finish()) return false;
      // A committed overlapping tombstone is durable. Another pending Undo
      // must not restore rows that this operation has now removed on-server.
      for (const pendingOperation of pending.operations) {
        pendingOperation.removedEvents = pendingOperation.removedEvents
          .filter((event) => !operation.matches(event));
      }
      applyPendingCalendarDeleteOverlay(state);
      if (!pending.operations.size) pendingByState.delete(state);
      return true;
    },
  };
}

/** Wire one calendar transition to the shared delayed Undo scheduler. */
export function scheduleCalendarDeleteWithUndo({
  state,
  deleteScope,
  message,
  schedule,
  requestDelete,
  isViewActive,
  reloadEvents,
  handleError,
  render,
  // The late re-renders (commit after the Undo window, Undo itself) run outside
  // any handler, after the user may have moved focus into the rebuilt view. The
  // page passes `renderKeepingFocus` from components/modal.js here (#1083). The
  // first render belongs to the delete gesture, which restores its own focus.
  keepFocus = (renderNow) => renderNow(),
  // Undo from the keyboard: the toast removes its focused button BEFORE it calls
  // restore (showToast in router.js), so keepFocus finds nothing to carry and
  // focus sits on body. The page passes `refocusAfterRender` here: its memo is
  // the trigger of the closed delete dialog or popover, which is exactly the row
  // this Undo brings back, and it only acts while focus is still on body.
  refocusAfterUndo = () => {},
}) {
  const transition = beginOptimisticCalendarDelete(state, deleteScope);
  const write = reserveSeriesWrite(state, deleteScope.seriesId ?? deleteScope.eventId);
  render();
  schedule({
    message,
    commit: async ({ keepalive }) => {
      await write.run(() => requestDelete({ keepalive }));
      transition.commit();
      if (keepalive || !isViewActive()) return;
      await reloadEvents();
      keepFocus(render);
    },
    restore: (err) => {
      write.cancel();
      if (!transition.restore()) return;
      if (isViewActive()) {
        keepFocus(render);
        refocusAfterUndo();
      }
      if (err) void handleError(err);
    },
    restoreOnKeepaliveError: true,
  });
  return transition;
}
