/**
 * Module: closing a dialog from its dimmed area
 * Purpose: a mouse press closes the dialog only when it starts and ends on
 *          that area. A press inside released outside, or the other way,
 *          is reported as a click on the overlay and must not close it.
 *          A click without a pointer (keyboard, screen reader) still closes it.
 * Dependencies: isPointerActivation from ./dead-time.ts
 */
import { isPointerActivation } from './dead-time.ts';

/**
 * Closes `overlay` from a backdrop click that the user meant.
 * @param overlay the dimmed area; the click target has to be this node
 * @param close called when that click should close the dialog
 */
export function closeOnBackdrop(overlay: Element, close: () => void): void {
  let pressedBackdrop = false;
  overlay.addEventListener('mousedown', (event) => { pressedBackdrop = event.target === overlay; });
  // A press that ends inside is not a backdrop click, even when the browser
  // reports the click on the overlay.
  overlay.addEventListener('mouseup', (event) => { if (event.target !== overlay) pressedBackdrop = false; });
  overlay.addEventListener('click', (event) => {
    const meant = pressedBackdrop || !isPointerActivation(event);
    pressedBackdrop = false;
    if (meant && event.target === overlay) close();
  });
}
