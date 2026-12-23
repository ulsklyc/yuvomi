/**
 * Module: inner parts of the dialog for the suites (phase 4, R3)
 * Purpose: Gestures, parking and confirmations without a real panel.
 * Dependencies: the parts they name.
 */
import { _wireAdvancedReveal } from './advanced-section.ts';
import { wireConfirmation } from './confirm-answer.ts';
import { _resumeSuspendedModal, _wireSheetSwipe } from './dialog.ts';
import { _snapshotNow, isFormDirty, serializeForm } from './dirty.ts';
import { applyInitialFocus, trapFocus } from './focus-trap.ts';
import { createAskOverModal, createConfirmOverModal, finishSuspendedConfirmation } from './questions.ts';
import { modal, type ModalOverlay } from './state.ts';
import { _suspendActiveModal } from './suspend.ts';

/** Nur fuer Tests: Gesten und Bestaetigungen ohne echtes Panel treiben. */
export const __test = {
  serializeForm,
  // Critique R21: „Weitere Angaben" klappt ins Bild (der Zuhoerer am Panel).
  wireAdvancedReveal: (panel: Element) => _wireAdvancedReveal(panel),
  // #1784: die Dirty-Basis als Programm - ein Overlay ohne openModal() zum
  // offenen Formular erklaeren (Basis sofort, ohne den 150-ms-Nachlauf), den
  // Waechter fragen und wieder aufraeumen.
  isFormDirty,
  adoptOverlayForTest(overlay: ModalOverlay) {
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
