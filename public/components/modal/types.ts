/**
 * Module: the types of the shared dialog (phase 4, R3)
 * Purpose: What a caller hands to openModal() and confirmModal() and what it gets back.
 * Dependencies: none at run time.
 */
import type { InitialFocus } from './focus-trap.ts';

/**
 * Was ein Dialog von openModal() bekommt (E4): sein Signal faellt beim
 * Schliessen, beim Verdraengen und mit der Seite.
 */
export interface DialogLifecycle { signal: AbortSignal }

/**
 * What openModal() returns (phase 4, B3, decision E2): the handle of THIS dialog.
 * - `signal` is the one `content`, `mount` and `onSave` get: it aborts when the
 *   dialog closes, is replaced or its page goes.
 * - `close(opts)` closes this dialog and no other, like closeModal({ context })
 *   (#1997): a replaced dialog leaves the newer one open, a dialog parked under a
 *   question closes when it comes back; without `force` it asks before it throws
 *   away changes. Resolves like closeModal().
 * - `isOpen()` is true while this dialog is the open one, not while it closes.
 * Successor of captureModalContext()/isOwnModalOpen()/closeModal({ context }) for a
 * caller that opened the dialog itself; the token API stays until the last page
 * moved (MODAL-TOKEN).
 */
export interface DialogHandle {
  signal: AbortSignal;
  close: (opts?: { force?: boolean }) => Promise<boolean>;
  isOpen: () => boolean;
}

/** `onSave` gets the panel; how closely its elements are typed is up to the caller. */
export interface ModalOptions {
  title?: string;
  content?: string | ((lifecycle: DialogLifecycle) => string);
  /**
   * A RENDERER DRAWS THE BODY ITSELF (Phase 3, P2). Called once with the empty
   * body in the document, before the dialog lifts the footer, draws the Lucide
   * icons, plans the first focus, takes the dirty base and calls `onSave` - so
   * all of them see the drawn body, as they see `content`. The body then
   * belongs to the caller's renderer (lit-html `render()`); a footer the
   * caller appends to the body is lifted to the panel as usual (mountFooter).
   */
  mount?: (body: HTMLElement, lifecycle: DialogLifecycle) => unknown;
  onSave?: (panel: any, lifecycle: DialogLifecycle) => unknown;
  onDelete?: unknown;
  onClose?: () => unknown;
  /** Asked before a close the user starts (not `force`). False keeps the dialog open (#1630). */
  beforeClose?: () => boolean | Promise<boolean>;
  size?: string;
  /** 'first-field', 'edit', 'none' oder ein Selektor (#…, .…, […]) */
  initialFocus?: InitialFocus;
  headerAction?: { id?: string; label: string; onClick?: () => unknown } | null;
  dirtyGuard?: boolean;
  pointerDeadTime?: boolean;
  staged?: boolean;
}

export interface ConfirmOptions {
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  detail?: string | null;
  onConfirm?: () => unknown;
}
