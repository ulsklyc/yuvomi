/**
 * Module: inner parts of the dialog for the suites (phase 4, R3)
 * Purpose: Gestures, parking and confirmations without a real panel.
 * Dependencies: the parts of public/components/modal/ they name. Until M3 this was `__test` at
 *          the door of modal.js, shipped to every browser for the suites alone.
 */
import { _wireAdvancedReveal } from '../public/components/modal/advanced-section.ts';
import { wireConfirmation } from '../public/components/modal/confirm-answer.ts';
import { _resumeSuspendedModal, _wireSheetSwipe } from '../public/components/modal/dialog.ts';
import { _snapshotNow, isFormDirty, serializeForm } from '../public/components/modal/dirty.ts';
import { applyInitialFocus, trapFocus } from '../public/components/modal/focus-trap.ts';
import { createAskOverModal, createConfirmOverModal, finishSuspendedConfirmation } from '../public/components/modal/questions.ts';
import { modal } from '../public/components/modal/state.ts';
import { _suspendActiveModal } from '../public/components/modal/suspend.ts';

/** Gesten und Bestaetigungen ohne echtes Panel treiben. */
export const modalInternals = {
  serializeForm,
  // Critique R21: „Weitere Angaben" klappt ins Bild (der Zuhoerer am Panel).
  wireAdvancedReveal: (/** @type {Element} */ panel) => _wireAdvancedReveal(panel),
  // #1784: die Dirty-Basis als Programm - ein Overlay ohne openModal() zum
  // offenen Formular erklaeren (Basis sofort, ohne den 150-ms-Nachlauf), den
  // Waechter fragen und wieder aufraeumen.
  isFormDirty,
  adoptOverlayForTest(/** @type {import('../public/components/modal/state.ts').ModalOverlay} */ overlay) {
    modal.overlay = overlay;
    modal.dirtyGuard = true;
    _snapshotNow();
  },
  releaseOverlayForTest() {
    modal.overlay = null;
    modal.formSnapshot = null;
  },
  // Das echte Parken und Zurueckholen (confirmOverModal/askOverModal), ohne
  // den Dialog dazwischen: die Basis wandert im Token mit.
  suspendActiveModal: _suspendActiveModal,
  resumeSuspendedModal: _resumeSuspendedModal,
  wireSheetSwipe: _wireSheetSwipe,
  createConfirmOverModal,
  createAskOverModal,
  finishSuspendedConfirmation,
  wireConfirmation,
  applyInitialFocus,
  trapFocus,
};
