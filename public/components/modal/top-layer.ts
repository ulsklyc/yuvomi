/**
 * Module: the native <dialog> in the top layer (phase 4, R3)
 * Purpose: Entering and leaving it, the guests that move along (toasts), and the fade without motion.
 * Dependencies: components/dialog-focus.ts, ./lifecycle.ts.
 */
import { lastInputWasKeyboard } from '/components/dialog-focus.ts';
import { _abortDialog, DIALOG_CLOSED } from './lifecycle.ts';
import type { ModalOverlay } from './state.ts';
import { durationToken, easingToken } from '/utils/motion-tokens.ts';

// Overlay-Dimming: theme-color abdunkeln im Standalone-Modus
export const OVERLAY_THEME_COLOR = '#1A1A1A';

/**
 * Was ueber einem offenen Dialog sichtbar UND bedienbar bleiben muss: der
 * untere Shell-Stapel (Toasts, Sammelpille). Ein modaler Dialog macht alles
 * ausserhalb seiner selbst inert - auch ein Popover in der Top-Layer, gemessen
 * (Chrome 155): weder ein vorher noch ein nachher gezeigtes Popover ausserhalb
 * nimmt Fokus. Ein Toast mit "Rueckgaengig" waere ueber dem Formular nur noch
 * ein Bild. Er zieht deshalb fuer die Dauer des Dialogs IN den obersten Dialog
 * und kehrt danach an seinen Platz zurueck. Er bleibt `position: fixed` am
 * Viewport; die Lage rechnet weiter utils/toast-placement.ts.
 */
const TOP_LAYER_GUESTS = '.shell-bottom-stack';

const _guestHome = new WeakMap<Element, { parent: Element | null; next: ChildNode | null }>();

/** Der oberste bedienbare Shared-Dialog: offen, nicht geparkt, nicht im Ausgang. */
function _topmostSharedDialog(): HTMLDialogElement | null {
  const open = [...document.querySelectorAll<HTMLDialogElement>('dialog.modal-overlay')]
    .filter((d) => d.open && !d.inert && !d.classList.contains('modal-overlay--closing'));
  return open[open.length - 1] ?? null;
}

/**
 * DIE SAMMELAKTIONS-PILLE ZIEHT MIT, ABER NICHT BEDIENBAR. Sie steht im selben
 * Stapel wie die Toasts, gehoert aber zur Seite hinter dem Dialog: ihre
 * Aktionen (auch Loeschen) waren per Tab und Klick erreichbar, sobald der
 * Dialog den Fokus dem Browser ueberliess (Codex-Review zu #2058). Inert nur,
 * solange sie im Dialog wohnt, und nur, wenn sie es vorher nicht schon war.
 */
function _holdBulkPill(guest: Element, hold: boolean): void {
  const pill = guest.querySelector?.<HTMLElement & { _inertByModal?: boolean }>('.bulk-pill-layer');
  if (!pill) return;
  if (hold && !pill.inert) { pill.inert = true; pill._inertByModal = true; }
  if (!hold && pill._inertByModal) { pill.inert = false; pill._inertByModal = false; }
}

/** Gaeste in den obersten Dialog holen oder nach Hause schicken. `leaving` zieht sie sicher heraus. */
export function _syncTopLayerGuests(leaving: Element | null = null): void {
  if (typeof document.querySelectorAll !== 'function') return;
  let host = _topmostSharedDialog();
  if (host === leaving) host = null;
  for (const guest of document.querySelectorAll(TOP_LAYER_GUESTS)) {
    if (host) {
      if (guest.parentElement === host) continue;
      if (!_guestHome.has(guest)) _guestHome.set(guest, { parent: guest.parentElement, next: guest.nextSibling });
      host.append(guest);
      _holdBulkPill(guest, true);
      continue;
    }
    const home = _guestHome.get(guest);
    if (!home) continue;
    _guestHome.delete(guest);
    _holdBulkPill(guest, false);
    if (!home.parent?.isConnected) { document.body.append(guest); continue; }
    home.parent.insertBefore(guest, home.next?.parentNode === home.parent ? home.next : null);
  }
}

/** Ein Overlay aus dem Dokument nehmen - vorher die Gaeste herausholen, sonst gingen Toasts mit. */
export function _removeOverlay(overlay: Element | null | undefined): void {
  if (overlay?.querySelector?.(TOP_LAYER_GUESTS)) _syncTopLayerGuests(overlay);
  overlay?.remove?.();
  // Jeder Weg aus dem Dokument (auch Sitzungsende, Zurueck-Geste) beendet den Dialog.
  _abortDialog(overlay, DIALOG_CLOSED);
}

/**
 * In die Top-Layer: `showModal()` macht den Hintergrund inert, faengt Tab im
 * Dialog (die Abdunklung traegt sein erstes Kind, `.modal-overlay__scrim`). Ohne `<dialog>`-Unterstuetzung (Node-
 * Sonden) bleibt es beim Div-Verhalten.
 */
export function _enterTopLayer(overlay: ModalOverlay): void {
  if (typeof overlay?.showModal === 'function' && !overlay.open && overlay.isConnected) {
    // Die Geste VOR `showModal()` merken (R23, siehe _focusInitialUnlessClaimed):
    // danach steht der Fokus schon auf dem X. Der Ring des vorher fokussierten
    // Elements taugt nicht als Zeuge - nach einem Seitenwechsel traegt ihn die
    // per Skript fokussierte Seitenwurzel auch nach einem Mausklick (gemessen).
    overlay._openedByKeyboard = lastInputWasKeyboard();
    overlay.showModal();
  }
  _syncTopLayerGuests();
}

/**
 * AUS DER TOP-LAYER AM ANFANG DES AUSGANGS, NICHT AM ENDE.
 *
 * Bliebe der Dialog bis nach seiner Animation modal, waere die Seite noch
 * 150-400 ms inert - und wer nach `await closeModal()` ein Feld fokussiert
 * (Restore-Dialog, neu gezeichnete Listen), fokussierte ins Leere. `close()`
 * hebt die Sperre sofort; `.modal-overlay--closing` haelt den Knoten sichtbar
 * (layout.css), jetzt als gewoehnliche Ebene auf `--z-modal`; die Abdunklung
 * ist sein eigener Knoten (`.modal-overlay__scrim`, #1801) und blendet dort aus.
 *
 * Der Browser gibt beim `close()` den Fokus an das Element zurueck, das ihn vor
 * `showModal()` hatte. Das ist hier gemerkt (`_nativeRestored`), damit
 * `_doClose()` es nicht fuer eine Wahl des Aufrufers haelt und sein Nachfassen
 * (Ausloeser weggerendert) trotzdem scharf stellt.
 */
export function _leaveTopLayer(overlay: ModalOverlay): void {
  if (typeof overlay?.close !== 'function' || !overlay.open) {
    _syncTopLayerGuests(overlay);
    return;
  }
  const vorher = document.activeElement;
  overlay._closingByModal = true;
  overlay.close();
  const nachher = document.activeElement;
  if (nachher && nachher !== vorher && !overlay.contains(nachher)) overlay._nativeRestored = nachher;
  _syncTopLayerGuests(overlay);
}

/**
 * UNTER REDUZIERTER BEWEGUNG BLENDET DAS MODAL UEBER statt hart zu schneiden
 * (Critique 2026-10-16) - nur Opacity, keine Bewegung. Per Web Animations,
 * nicht per CSS: die globale Sperre (reset.css) setzt jede CSS-Animation auf
 * 0s, und eine CSS-Transition griffe nicht - die Einfahrt haelt Opacity per
 * `forwards` fest, und der Wechsel aus der Top-Layer im Ausgang verwirft den
 * Vorher-Stil (gemessen, Chrome 155: kein Transition-Objekt).
 */
export function _reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function _fade(overlay: Element, from: number, to: number): Animation | null {
  // GRUND UND TAFEL, NICHT DER DIALOG (#1801): eine Deckkraft unter 1 am
  // Dialog machte ihn zur Backdrop Root, und der Blur des Grunds saehe die
  // Seite nicht mehr. Die beiden Kinder blenden gemeinsam; das Ende der
  // Tafel ist das Ende der Blende.
  const timing: KeyframeAnimationOptions = {
    duration: durationToken('--duration-sm', 150),
    easing: easingToken('--ease-out'),
    fill: to === 0 ? 'forwards' : 'none',
  };
  let last: Animation | null = null;
  for (const el of [overlay?.querySelector?.('.modal-overlay__scrim'), overlay?.querySelector?.('.modal-panel')]) {
    if (typeof el?.animate === 'function') last = el.animate([{ opacity: from }, { opacity: to }], timing);
  }
  return last;
}
