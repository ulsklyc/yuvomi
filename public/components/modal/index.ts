/**
 * Modul: Shared Modal-System
 * Zweck: Einheitliches Modal mit Focus-Trap, Escape-Handler, Overlay-Click,
 *        Focus-Restore, Scroll-Lock und aria-modal.
 *        Auf Mobile: Bottom Sheet mit Swipe-to-Close und Slide-out-Animation.
 * Abhängigkeiten: CSS-Klassen aus layout.css (.modal-overlay, .modal-panel, etc.)
 *                 i18n.js (t)
 *
 * API:
 *   openModal({ title, content, onSave, onDelete, onClose, size,
 *               initialFocus, headerAction, staged }) → void
 *               (`staged`: Buehne zuerst, Formular nach dem ersten Bild;
 *               `content` darf dann eine Funktion sein - siehe _canStage)
 *   closeModal({ force }) → Promise<void>
 *   confirmModal(message, opts) → Promise<boolean>       (ersetzt ein offenes Modal)
 *   confirmOverModal(message, opts) → Promise<boolean>   (parkt es und gibt es zurück)
 *   askOverModal(ask) → Promise<Antwort>                 (dasselbe für einen eigenen Dialog)
 *
 * Nachträglich gemountete Panes (Detailansicht → Formular, detail-view.ts)
 *   mountFooter(panel)             → hebt eine neu gerenderte Fußzeile ans Panel
 *   decorateFooterDelete(footer)   → erkennt Löschen im Fuß (mobil Icon-Knopf)
 *   refreshDirtySnapshot()         → Dirty-Basis auf den jetzigen Stand setzen
 *   swapFieldsKeepingDirtyBase(panel, swap) → Felder im offenen Formular
 *                                    tauschen, ohne dass der Tausch als Eingabe zählt
 *   focusFirstField(panel)         → Fokus nach dem Pane-Wechsel, touch-bewusst
 *   updateHeaderAction(panel, …)   → Beschriftung/Handler des Kopf-Buttons tauschen
 */

import { registerDialogOpenProbe } from '/components/dialog-focus.ts';
import { modal } from './state.ts';

registerDialogOpenProbe(() => Boolean(modal.overlay));

export { advancedSection } from './advanced-section.ts';
export { armPointerDeadTime } from './dead-time.ts';
export { closeModal, confirmModal, openModal } from './dialog.ts';
export { refreshDirtySnapshot, swapFieldsKeepingDirtyBase } from './dirty.ts';
export { dockNextModal } from './dock.ts';
export { dialogInitialFocus } from './focus-trap.ts';
export { FOOTER_DELETE_SELECTOR, collapseEmptyBody, decorateFooterDelete, mountFooter, updateHeaderAction } from './footer.ts';
export { beginModalOpen, bindModalsToPage, captureModalContext, captureOpenContext, isModalContextCurrent, isOwnModalOpen, leaveModalRoute } from './lifecycle.ts';
export { askOverModal, confirmOverModal, promptModal, selectModal } from './questions.ts';
export { __test } from './test-hooks.ts';
export type { DialogHandle, DialogLifecycle, ModalOptions } from './types.ts';
export { whenModalClosed } from './waiters.ts';

// Dialog focus and form feedback: own components since phase 4, B3.
export {
  firstEntryField,
  lastInputWasKeyboard,
  focusFirstField,
  rememberFocus,
  focusRestoreTarget,
  refocusAfterRender,
  renderKeepingFocus,
  forgetRestore,
  restoreFocusAfterClose,
} from '/components/dialog-focus.ts';
export {
  wireBlurValidation,
  validateAll,
  reportFieldError,
  clearFieldError,
  reportFieldErrors,
  constraintErrors,
  btnSuccess,
  btnLoading,
  btnError,
} from '/components/form-feedback.ts';
