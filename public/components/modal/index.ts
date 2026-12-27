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
 * Im offenen Formular
 *   swapFieldsKeepingDirtyBase(panel, swap) → Felder im offenen Formular
 *                                    tauschen, ohne dass der Tausch als Eingabe zählt
 *
 * NICHT AN DER TÜR: was nur einzelne Bausteine brauchen, importieren sie aus dem Teil. Die
 * Decke der Namen hier hält test:modal-utils, sie sinkt nur.
 *   ../dialog-focus.ts   Fokus beim Öffnen, Schließen und Neuzeichnen
 *   ../form-feedback.ts  Feldfehler, Knopfzustände
 *   ./footer.ts     mountFooter, updateHeaderAction, decorateFooterDelete
 *   ./dirty.ts      refreshDirtySnapshot
 *   ./dock.ts       dockNextModal
 *   ./lifecycle.ts  leaveModalRoute, bindModalsToPage (Router)
 *   ./advanced-section.ts  advancedSection
 */

import { registerDialogOpenProbe } from '../dialog-focus.ts';
import { modal } from './state.ts';

registerDialogOpenProbe(() => Boolean(modal.overlay));

export { closeModal, confirmModal, openModal } from './dialog.ts';
export { swapFieldsKeepingDirtyBase } from './dirty.ts';
export { dialogInitialFocus } from './focus-trap.ts';
export { beginModalOpen, captureModalContext } from './lifecycle.ts';
export { askOverModal, confirmOverModal, promptModal, selectModal } from './questions.ts';
export { isModalParked } from './suspend.ts';
export type { DialogHandle } from './types.ts';
export { whenModalClosed } from './waiters.ts';
