/**
 * Module: Settings - protection against silent discard
 * Purpose: One click in the sidebar swapped the sheet at once; half-filled forms
 *          were gone without a word (Critique 2026-07-27). The guard remembers
 *          in which forms the user has been working, and asks before that state
 *          is lost.
 * Dependencies: /i18n.js, /components/modal.js, /utils/leave-guard.ts.
 *
 * EVERY WAY ASKS, NOT ONLY THE SIDEBAR (Re-Critique 2026-09-28 R15, A7 P1-1).
 * Until then the question was only asked by the links in the shell; Back, the
 * command palette, the tab bar and the more-sheet went past the guard in
 * `navigate()` - and silently threw away the open state. Now the guard registers
 * with the router's leave guard (utils/leave-guard.ts) WHILE something is open,
 * and only for as long: without open state the navigation stays without await
 * (see hasLeaveGuard in the router). The prompt is the same as that of the dialog
 * and of the customize mode (danger, "Discard").
 *
 * ONLY A FORM WITH ITS OWN SUBMIT IS OPEN (detected automatically). Up to R24 the
 * guard knew a second kind - sheets without a form that register their own state
 * (`trackLeafEdits`, for the rights matrix with its save button). Since E11 the
 * matrix saves every row immediately and has no draft any more; without a user
 * this path has been dropped (R24 S12).
 */

import { t } from '/i18n.js';
import { confirmModal } from '/components/modal.js';
import { setLeaveGuard } from '/utils/leave-guard.ts';

// Form references instead of a flag: this way it stays visible whether the open
// state is still in the document at all.
const dirtyForms = new Set<HTMLFormElement>();
// The form submitted last whose save is still outstanding - see
// "ERST NACH DEM ERFOLG" in watchLeafForms.
let pendingForm: HTMLFormElement | null = null;
// The window the two listeners are attached to. In the browser there is only one;
// a test that swaps the window gets them on its new one.
let boundTo: Window | null = null;
let releaseLeaveGuard: (() => void) | null = null;

// As api.js spells it out (WRITE_EVENT): the test loader stubs api.js, so importing
// the constant would break every suite that loads this guard.
const WRITE_EVENT = 'yuvomi:write';

/**
 * Only forms with their own submit can have unsaved changes. The many switches
 * and pickers in the settings write immediately - a prompt there would simply be wrong.
 */
function savableForm(target: Element | null): HTMLFormElement | null {
  if (typeof target?.closest !== 'function') return null;
  // A switch that saves immediately leaves no open state - not even when it sits
  // in a form with a save button (holidays: the layers switch immediately, country
  // and colours wait for "Save"). Marked by `data-instant-save` on the input element.
  if (target.closest('[data-instant-save]')) return null;
  const form = target.closest('form');
  if (!form) return null;
  return form.querySelector('button[type="submit"], input[type="submit"]') ? form : null;
}

// When the user leaves the settings, the shell disappears from the document. The
// isConnected check thus clears the state by itself, without needing a "leave
// settings" hook.
function hasOpenEdits() {
  for (const form of dirtyForms) {
    if (!form.isConnected) dirtyForms.delete(form);
  }
  return dirtyForms.size > 0;
}

/**
 * Keeps the registration with the router in step with the open state:
 * registered while something is open, otherwise unregistered.
 */
function syncLeafEdits() {
  if (hasOpenEdits()) {
    if (!releaseLeaveGuard) {
      releaseLeaveGuard = setLeaveGuard(async () => {
        // Saved or detached since registering: nothing to ask.
        if (!hasOpenEdits()) {
          syncLeafEdits();
          return true;
        }
        return confirmLeafExit();
      });
    }
  } else if (releaseLeaveGuard) {
    releaseLeaveGuard();
    releaseLeaveGuard = null;
  }
}

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (!hasOpenEdits()) return;
  event.preventDefault();
  event.returnValue = '';
}

/**
 * A successful write (api.js only reports successes) releases the submitted
 * form - unless it still carries a field error: then its submit wrote nothing,
 * and the success belongs to another path (an instant switch next to it).
 */
function onWriteSucceeded() {
  const form = pendingForm;
  pendingForm = null;
  if (!form || !dirtyForms.has(form)) return;
  if (typeof form.querySelector === 'function' && form.querySelector('[aria-invalid="true"]')) return;
  dirtyForms.delete(form);
  syncLeafEdits();
}

/**
 * Binds the tracking to the sheet container. The container is new per sheet, so
 * the listeners disappear with it.
 */
export function watchLeafForms(container: HTMLElement) {
  // New sheet: open forms of the old one are gone.
  dirtyForms.clear();
  pendingForm = null;
  syncLeafEdits();

  const mark = (event: Event) => {
    // Only real inputs: values set programmatically (data from the API, re-renders
    // of a sheet) must not count as user work.
    //
    // <yuvomi-datepicker> (#3454) is the one exception: a day picked in its
    // calendar writes the text field programmatically and then dispatches its
    // own 'input'/'change' on ITSELF (_emit() in components/datepicker.js) -
    // untrusted like any synthetic event, but never for a programmatic value.
    // The element's `value` setter (profile load, a sheet re-render) never
    // calls _emit() - see `set value()` in datepicker.js - so every event it
    // dispatches already is a real user choice, trusted or not.
    const fromDatepicker = (event.target as Element | null)?.tagName === 'YUVOMI-DATEPICKER';
    if (!event.isTrusted && !fromDatepicker) return;
    const form = savableForm(event.target as Element | null);
    if (form) {
      dirtyForms.add(form);
      // Typed on after submitting: the new input is not in any save in transit, so
      // a success arriving later does not release it.
      if (form === pendingForm) pendingForm = null;
      syncLeafEdits();
    }
  };
  /* ONLY AFTER SUCCESS (Critique R21, a5). The submit released the form at once -
   * in the capture phase, so BEFORE its own handler could check or save. If the
   * field check failed or the server refused, the sheet was still treated as clean:
   * the next switch did not ask, and the input was gone. Now the submit only notes
   * which form is in transit; it is released with the next successful write
   * (`yuvomi:write`, onWriteSucceeded), with a `reset`, or when the sheet redraws it
   * after saving (isConnected). */
  const submitted = (event: Event) => {
    const form = (event.target as Element | null)?.closest?.('form');
    if (form && dirtyForms.has(form)) pendingForm = form;
  };
  const release = (event: Event) => {
    const form = (event.target as Element | null)?.closest?.('form');
    if (form) {
      dirtyForms.delete(form);
      if (form === pendingForm) pendingForm = null;
      syncLeafEdits();
    }
  };

  container.addEventListener('input', mark, true);
  container.addEventListener('change', mark, true);
  container.addEventListener('submit', submitted, true);
  container.addEventListener('reset', release, true);

  if (boundTo !== window) {
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener(WRITE_EVENT, onWriteSucceeded);
    boundTo = window;
  }
}

export function clearLeafEdits() {
  dirtyForms.clear();
  pendingForm = null;
  syncLeafEdits();
}

/**
 * The prompt before leaving - the router calls it via the leave guard for every
 * path. Returns true when navigation may continue; after "Discard" nothing is
 * open any more.
 */
export async function confirmLeafExit(): Promise<boolean> {
  if (!hasOpenEdits()) return true;
  const confirmed = await confirmModal(t('modal.unsavedChanges'), {
    // As the dialog guard (components/modal.js) and the customize mode: "Discard"
    // throws inputs away irrevocably, red names that.
    danger: true,
    confirmLabel: t('modal.discardChanges'),
    // Own follow-up text: a red dialog spells out its consequences.
    detail: t('settings.leaveDiscardDetail'),
  });
  if (confirmed) clearLeafEdits();
  return confirmed;
}
