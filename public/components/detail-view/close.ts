/**
 * Module: closing a read view (phase 4, R3)
 * Purpose: closes the popover or the sheet, takes a closed popover out after its exit, and leaves for
 *          another module.
 * Dependencies: /components/modal/index.ts, /utils/overlay-history.ts, /shell/navigation.ts, ./state.ts
 */
import { closeModal } from '/components/modal/index.ts';
import { forgetRestore, restoreFocusAfterClose } from '/components/dialog-focus.ts';
import { navigate } from '/shell/navigation.ts';
import { durationToken } from '/utils/motion-tokens.ts';
import { dropOverlay } from '/utils/overlay-history.ts';
import { detailState } from './state.ts';

/**
 * Nimmt ein geschlossenes Popover aus dem Baum - NACH seinem Ausgang
 * (Critique R18: es war in einem Frame weg). Der Zustand ist beim Aufruf schon
 * geschlossen (Marker, Fokus, `onClose`); hier geht nur noch das Bild. Die
 * Kennung faellt sofort: das naechste Popover traegt sie, und zwei Knoten mit
 * `#detail-view-popover` faende jede Abfrage den falschen.
 */
function leavePopover(el: HTMLElement) {
  el.removeAttribute('id');
  el.setAttribute('aria-hidden', 'true');
  el.inert = true;
  el.classList.add('detail-popover--closing');
  setTimeout(() => el.remove(), durationToken('--duration-xs', 120) + 40);
}

/**
 * Schließt die Detailansicht in beiden Präsentationen.
 *
 * `force: true` übergeht die „Änderungen verwerfen?"-Frage. Nötig für jede
 * Aktion, nach der es nichts mehr zu verwerfen gibt: ein erledigter
 * Schreibvorgang (#625) oder ein Löschen, das die Eingaben ohnehin mitnimmt
 * (Geburtstage, 2931a76b). Das Formular bleibt beim Zurückwechseln bewusst im
 * DOM (`hidden`), also zählt es weiter in den Dirty-Check hinein - ohne `force`
 * fragt eine Fußzeilen-Aktion nach dem Verwerfen von Feldern, über die der
 * Nutzer längst entschieden hat.
 *
 * Gibt ein Promise zurück, damit Aufrufer das Abräumen abwarten können, bevor
 * sie den Overlay-Slot erneut belegen: Das Shared-Modal kennt kein Stacking,
 * und ein nicht abgewartetes Schließen ließ das Löschen bereits laufen, während
 * die Rückfrage noch im Slot hing.
 *
 * `fokus: false` gibt den Fokus im Popover NICHT an den Auslöser zurück - für
 * den Klick daneben und für eine neue Ansicht, die ihn selbst nimmt. Das Sheet
 * läuft über `closeModal()` und dessen eigenen Restore.
 *
 * @param {{force?: boolean, fokus?: boolean}} [opts]
 * @returns {Promise<void>}
 */
export function closeDetailView({ force = false, fokus = true }: { force?: boolean; fokus?: boolean } = {}): Promise<unknown> {
  detailState.activeToken = 0;
  if (detailState.popover) {
    const { el, teardown, onClose, overlayToken, merker } = detailState.popover;
    detailState.popover = null;
    teardown();
    leavePopover(el);
    dropOverlay(overlayToken);
    if (typeof onClose === 'function') onClose();
    // Hier wurde AN modal.js VORBEI geschlossen. Der Fokus geht an den Ausloeser
    // zurueck, mit einem eigenen Merker, damit ein `refocusAfterRender()` nach
    // dem Neuaufbau ihn wiederfindet (#1083). Ohne Rueckgabe wird der Merker nur
    // verworfen - der des vorigen Dialogs setzte den Fokus sonst in einen
    // fremden Zusammenhang.
    if (fokus && merker) restoreFocusAfterClose(merker);
    else forgetRestore();
    return Promise.resolve();
  }
  return closeModal({ force });
}

/**
 * VON DER LESEANSICHT IN EIN ANDERES MODUL (Critique R21, D7: Kontakt und
 * Geburtstag fuehren zueinander). Das Blatt oder Popover geht zuerst zu - der
 * Router schliesst kein geteiltes Modal, und ueber der neuen Seite stuende
 * sonst die alte Ansicht. Der Fokus kehrt nicht zur Zeile zurueck: die Seite,
 * auf der sie stand, geht gleich weg.
 * @param {string} url  Ziel innerhalb der App (`/birthdays?open=4`)
 */
export async function leaveDetailTo(url: string) {
  await closeDetailView({ force: true, fokus: false });
  void navigate(url);
}
