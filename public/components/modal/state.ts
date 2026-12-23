/**
 * Module: the state of the shared dialog (phase 4, R3)
 * Purpose: There is one dialog slot, so there is one state. The parts under components/modal/ read
 *          and write it here; nobody outside the folder imports this file.
 * Dependencies: types only.
 */
import type { FocusMemo } from '/components/dialog-focus.ts';

/** The overlay node, with what the parts of the dialog keep on it. */
export interface ModalOverlay extends HTMLDialogElement {
  _dialogController?: AbortController;
  _onCloseCallback?: (() => unknown) | undefined;
  _beforeCloseCallback?: (() => boolean | Promise<boolean>) | undefined;
  _openedByKeyboard?: boolean;
  _closingByModal?: boolean;
  _restacking?: number;
  _nativeRestored?: Element;
  _undock?: (() => void) | null;
}

/** The panel, with the listener focus-trap.ts takes off again when the dialog closes. */
export interface ModalPanel extends HTMLElement {
  _onInputFocus?: (event: FocusEvent) => void;
}

export type FormField = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** The dirty base: the fields of the snapshot and one entry per field (dirty.ts). */
export interface DirtyBase { fields: FormField[]; entries: string[] }

type ModalPhase = 'idle' | 'open' | 'confirming' | 'closing';

interface ModalState {
  overlay: ModalOverlay | null;
  previouslyFocused: FocusMemo | null;
  focusTrapHandler: ((event: KeyboardEvent) => void) | null;
  /** The base of the open form. */
  formSnapshot: DirtyBase | null;
  formTimeout: ReturnType<typeof setTimeout> | null;
  /**
   * Ob dieses Modal beim Schliessen ueberhaupt nach ungespeicherten Eingaben
   * fragen darf.
   *
   * NICHT JEDES MODAL IST EIN FORMULAR. Der Dirty-Guard vergleicht stumpf alle
   * `input/select/textarea` im Kasten gegen ihren Stand beim Oeffnen - fuer ein
   * Formular mit „Speichern" genau richtig, fuer ein ANSICHTSBLATT falsch: die
   * Filter des Kalenders (pages/calendar/filters-sheet.ts, openCalendarFilters) sind eine Reihe
   * Schalter, die SOFORT wirken und sofort gespeichert sind. Es gibt dort weder
   * einen Speichern-Knopf noch etwas zu verwerfen - trotzdem fragte jedes
   * Schliessen nach dem Umlegen einer Ebene „Aenderungen verwerfen?", und ein
   * „Verwerfen" nahm die Aenderung nicht etwa zurueck, sondern liess sie stehen.
   * Der Dialog log also zweimal: er behauptete einen Verlust, den es nicht gab,
   * und versprach ein Zuruecknehmen, das er nicht leistete.
   *
   * Der Schalter steht hier und nicht als Abfrage auf eine Klasse, weil nur die
   * aufrufende Seite weiss, ob ihre Felder auf ein Speichern warten.
   */
  dirtyGuard: boolean;
  // Modal-Lebenszyklus als explizite Zustandsmaschine (Audit 1.5). Ersetzt die
  // frühere ad-hoc-Jonglage aus einem Boolean-Schließ-Flag plus temporär
  // genullten Globals. Gültige Zustände:
  //   idle       - kein Modal offen
  //   open       - Modal sichtbar und interaktiv
  //   confirming - „Änderungen verwerfen?"-Dialog liegt über einem dirty Modal
  //   closing    - Schließ-Animation/Cleanup läuft (blockt erneutes Schließen)
  phase: ModalPhase;
}

export const modal: ModalState = {
  overlay: null,
  previouslyFocused: null,
  focusTrapHandler: null,
  formSnapshot: null,
  formTimeout: null,
  dirtyGuard: true,
  phase: 'idle',
};
