/**
 * Module: parking a dialog under a question (phase 4, R3)
 * Purpose: Takes the open dialog out of the one slot and keeps what it needs to come back.
 * Dependencies: ./dirty.ts, ./state.ts.
 */
import type { FocusMemo } from '/components/dialog-focus.ts';
import { _takeDirtyBase } from './dirty.ts';
import { modal, type DirtyBase, type ModalOverlay } from './state.ts';

// --------------------------------------------------------
// Suspend/Restore für Dialoge über einem offenen Modal (Audit 1.5)
//
// Das Shared-Modal kennt bewusst kein Stacking: ein Dialog nutzt denselben
// Overlay-Slot wie das Formular darunter. Damit der nachfolgende
// openModal()-Aufruf (in confirmModal) das Formular nicht wegräumt, wird es
// kurzzeitig aus dem aktiven Slot gelöst und in einem Token geparkt. Diese drei
// Helfer kapseln die Übergänge, statt die Globals frei „auszuleihen".
//
// Genutzt vom Dirty-Guard („Änderungen verwerfen?") und von confirmOverModal.
// --------------------------------------------------------

/** What a parked dialog needs to come back exactly as it was (_suspendActiveModal). */
export interface SuspendedModal {
  overlay: ModalOverlay;
  id: string;
  title: Element | null;
  titleId: string | null;
  snapshot: DirtyBase | null;
  dirtyGuard?: boolean;
  restoreFocus: FocusMemo | null;
  trigger: Element | null;
}

/** The dialogs waiting under a question. One leaves when it comes back or is given up (#3822). */
export const _parked = new Set<Element>();

/** Drops the ones something else took off the page under their question. */
function dropStaleParked(): void {
  for (const overlay of _parked) if (!_isParked(overlay)) _parked.delete(overlay);
}

export function _suspendActiveModal(): SuspendedModal {
  const overlay = modal.overlay as ModalOverlay;
  // previouslyFocused wandert mit: der Dialog darüber setzt es auf sein eigenes
  // Auslöser-Element und nullt es beim Schließen. Ohne das Parken verlöre ein
  // fortlebendes Modal seinen Focus-Restore auf die Zeile, aus der es kam.
  // Die Titel-id muss mit: beide Panels tragen `aria-labelledby="shared-modal-
  // title"`, und der Browser löst eine doppelt vergebene id auf das ERSTE
  // Element im DOM auf - das geparkte Formular. Ohne das Ablegen sagen
  // Screenreader den Dialog mit dem Titel des Formulars darunter an (gemessen:
  // „Wirklich löschen?" wurde als „Test-Formular" vorgelesen).
  const title = overlay.querySelector('#shared-modal-title');
  const panel = overlay.querySelector('.modal-panel');
  const token = {
    overlay,
    id: overlay.id,
    title,
    titleId: title?.id ?? null,
    // Fällt der Dialog in die 150-ms-Lücke vor dem ersten Snapshot, entsteht er
    // hier: das gleich folgende openModal löscht den ausstehenden Timer, und ein
    // null-Snapshot schaltet isFormDirty() für die restliche Lebensdauer des
    // Formulars ab - der Dirty-Guard wäre danach still tot.
    snapshot: modal.formSnapshot ?? (panel ? _takeDirtyBase(panel) : null),
    // Mit demselben Grund wie der Snapshot daneben: der Dialog, der sich gleich
    // darüberlegt, läuft selbst durch openModal() und setzt den Wächter dabei
    // auf seinen Standardwert. Ohne dieses Merken käme ein geparktes
    // Ansichtsblatt (dirtyGuard:false) mit eingeschaltetem Wächter zurück.
    dirtyGuard: modal.dirtyGuard,
    restoreFocus: modal.previouslyFocused,
    // Zwei verschiedene Fokusziele: `restoreFocus` zeigt nach draußen (die Zeile,
    // aus der das Modal kam) und gilt für dessen späteres Schließen; `trigger`
    // ist der Knopf IM Modal, der den Dialog auslöste. inert entzieht ihm sofort
    // den Fokus, also muss er beim Zurückholen wieder gesetzt werden.
    trigger: document.activeElement,
  };
  if (title) title.removeAttribute('id');
  overlay.removeAttribute('id');
  // Das geparkte Modal bleibt sichtbar unter dem Dialog liegen. `inert` nimmt
  // es aus dem Accessibility-Baum und der Tab-Reihenfolge: Screenreader lesen
  // sonst durch den Dialog hindurch das Formular darunter vor, als wäre es
  // bedienbar. Der Focus-Trap des Dialogs allein deckt das nicht ab - er hält
  // den Tab-Fokus, aber nicht den Lesecursor.
  overlay.inert = true;
  dropStaleParked();
  _parked.add(overlay);
  modal.overlay = null;
  modal.phase = 'confirming';
  return token;
}

/**
 * Geparkte Dialoge, deren Ablauf inzwischen fertig ist (#1997): closeModal({
 * context }) traf sie unter einer Rueckfrage an. Beim Zurueckholen gehen sie
 * zu; bestaetigt der Nutzer stattdessen das Verwerfen, gehen sie ohnehin zu.
 */
export const _closeOnResume = new WeakSet<Element>();

/** Geparkt heisst: noch im Dokument und `inert` - das setzt nur _suspendActiveModal. */
export function _isParked(overlay: Element | null | undefined): overlay is HTMLElement {
  return Boolean(overlay?.isConnected) && (overlay as HTMLElement).inert === true && overlay !== modal.overlay;
}

/**
 * Whether a dialog waits under a question ("Discard changes?"). Then the open
 * dialog is only the question: closeModal() would answer it, say `true`, and a
 * navigation would take the form along that nobody agreed to give up.
 */
export function isModalParked(): boolean {
  dropStaleParked();
  return _parked.size > 0;
}

// Nutzer bestätigt das Verwerfen → dirty Modal wieder zum aktiven Overlay
// machen, damit die nachfolgende Schließ-Logik es regulär abräumt. Der geparkte
// Fokus kommt mit, sonst läuft der Focus-Restore in _doClose ins Leere.
export function _discardSuspendedModal({ overlay, restoreFocus }: SuspendedModal): void {
  // Geht ohnehin zu - ein gemerktes spaetes Schliessen ist damit erledigt.
  _closeOnResume.delete(overlay);
  _parked.delete(overlay);
  // Auch der Weg nach draußen hebt inert auf: das Overlay durchläuft noch die
  // reguläre Schließ-Logik samt Animation und soll dabei kein Sonderzustand sein.
  overlay.inert = false;
  modal.overlay = overlay;
  modal.previouslyFocused = restoreFocus;
}
