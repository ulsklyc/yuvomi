/**
 * Module: opening in two frames (phase 4, R3)
 * Purpose: Whether a dialog may show its stage first, and the step after the next paint.
 * Dependencies: none.
 */

/**
 * DAS ERSTE BLATT IN ZWEI FRAMES: ERST DIE BUEHNE, DANN DIE FELDER (Critique
 * R21, a6 P3 "Erstes Blatt kalt").
 *
 * Gemessen am Telefon (390px, 4x CPU, Seed): FAB -> "Neue Aufgabe" kostete
 * einen Handler von 95-105 ms und eine INP von 152-176 ms; das erste Bild kam
 * erst, als Formular, Datumsfelder und Verdrahtung fertig waren. Davon waren
 * rund 60 ms Stil und Layout, die `showModal()` und das Lesen von
 * `innerWidth` mitten im Aufbau erzwangen, der Rest das Formular selbst.
 *
 * `staged: true` teilt das Oeffnen: im Tipp steht nur die Buehne - Dialog in
 * der Top-Layer, Abdunklung, Kopf -, die Tafel bleibt unsichtbar und ohne
 * Einfahrt (`.modal-panel--pending`, layout.css). Nach dem ersten Bild kommen
 * Formular, Fusszeile, Fokus, Dirty-Basis und `onSave`, und erst dann faehrt
 * die Tafel ein - mit ihrer ganzen Feder, weil keine Arbeit mehr in ihre
 * ersten Frames faellt. Eine leere Tafel, die waechst, zeigt sich nie.
 *
 * Nur fuer Aufrufer, die nach `openModal()` nicht synchron ins Formular
 * greifen (alles Verdrahten steht in `onSave`): die FAB-Blaetter der Module.
 * `content` darf dann eine Funktion sein, die das Markup erst im zweiten
 * Schritt baut. Ersetzt der Aufruf ein offenes Modal (Leseansicht ->
 * Bearbeiten) oder fehlt `requestAnimationFrame` / ist das Dokument verborgen,
 * laeuft alles wie immer in einem Schritt.
 */
export function _canStage(): boolean {
  return typeof requestAnimationFrame === 'function' && typeof setTimeout === 'function'
    && typeof document !== 'undefined' && document.visibilityState !== 'hidden';
}

/** Netz, falls nie ein Frame kommt: dann fuellt der Timer, wie frueher in einem Schritt. */
const STAGE_FALLBACK_MS = 120;

/**
 * Laeuft nach dem naechsten Bild: rAF liegt vor dem Malen, die Aufgabe danach
 * dahinter. `scheduler.postTask` (user-blocking) zieht sie vor andere wartende
 * Aufgaben; ohne Scheduler-API (Safari, aeltere Browser) setTimeout 0.
 */
export function _afterNextPaint(fn: () => void): void {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    fn();
  };
  requestAnimationFrame(() => {
    const sched = typeof window !== 'undefined' ? (window as Window & { scheduler?: { postTask?: (task: () => void, options: { priority: string }) => Promise<unknown> } }).scheduler : null;
    if (sched && typeof sched.postTask === 'function') {
      sched.postTask(run, { priority: 'user-blocking' }).catch(() => run());
    } else {
      setTimeout(run, 0);
    }
  });
  setTimeout(run, STAGE_FALLBACK_MS);
}
