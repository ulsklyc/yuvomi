/**
 * Module: questions built on the dialog (phase 4, R3)
 * Purpose: promptModal(), selectModal() and the questions above an open dialog, which park it and give it back.
 * Dependencies: ./dialog.ts, ./suspend.ts.
 */
import { reportFieldError } from '../form-feedback.ts';
import { _askOverSuspended, _confirmOverSuspended, _resumeSuspendedModal, closeModal, confirmModal, openModal } from './dialog.ts';
import { modal } from './state.ts';
import { _suspendActiveModal, type SuspendedModal } from './suspend.ts';
import type { ConfirmOptions } from './types.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';

/** `maxLength`: the most the server takes, so that nothing typed is refused after the dialog is gone. */
export function promptModal(label: string, defaultValue = '', { maxLength }: { maxLength?: number } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    let resolved = false;

    function finish(value: string | null) {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    }

    openModal({
      pointerDeadTime: true,
      title: label,
      size: 'sm',
      content: `
        <form id="prompt-modal-form" class="form-stack">
          <div class="form-field">
            <label class="sr-only" for="prompt-modal-input">${esc(label)}</label>
            <input class="form-input" id="prompt-modal-input" type="text"
                   value="${esc(maxLength ? defaultValue.slice(0, maxLength) : defaultValue)}" autocomplete="off"
                   ${maxLength ? `maxlength="${esc(maxLength)}"` : ''}>
          </div>
          <div class="modal-panel__footer">
            <button type="button" class="btn btn--secondary" id="prompt-modal-cancel">${t('common.cancel')}</button>
            <button type="submit" class="btn btn--primary" id="prompt-modal-ok">${t('common.save')}</button>
          </div>
        </form>`,
      onClose: () => finish(null),
      onSave(panel) {
        const form  = panel.querySelector('#prompt-modal-form');
        const input = panel.querySelector('#prompt-modal-input');
        const cancel = panel.querySelector('#prompt-modal-cancel');

        form.addEventListener('submit', (e: SubmitEvent) => {
          e.preventDefault();
          // Ein leeres Feld ist keine Antwort (#1607). Bis dahin loeste es mit
          // null auf - demselben Wert wie Abbrechen -, der Dialog ging zu und
          // nichts geschah: Speichern sah aus wie ein Fehler ohne Text. null
          // heisst jetzt nur noch "abgebrochen"; kein Aufrufer liest ein leeres
          // Feld als gueltige Eingabe.
          const value = input.value.trim();
          if (!value) {
            reportFieldError(input, t('common.required'));
            return;
          }
          finish(value);
        });

        cancel.addEventListener('click', () => finish(null));

        setTimeout(() => {
          input.focus();
          input.select();
        }, 50);
      },
    });
  });
}

export function selectModal(label: string, options: { value: string | number; label: string }[]): Promise<string | null> {
  return new Promise((resolve) => {
    let resolved = false;

    function finish(value: string | null) {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    }

    const optionsHtml = options
      .map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`)
      .join('');

    openModal({
      pointerDeadTime: true,
      title: label,
      size: 'sm',
      content: `
        <form id="select-modal-form" class="form-stack">
          <div class="form-field">
            <label class="sr-only" for="select-modal-input">${esc(label)}</label>
            <select class="form-input" id="select-modal-input">${optionsHtml}</select>
          </div>
          <div class="modal-panel__footer">
            <button type="button" class="btn btn--secondary" id="select-modal-cancel">${t('common.cancel')}</button>
            <button type="submit" class="btn btn--primary" id="select-modal-ok">${t('common.save')}</button>
          </div>
        </form>`,
      onClose: () => finish(null),
      onSave(panel) {
        const form   = panel.querySelector('#select-modal-form');
        const select = panel.querySelector('#select-modal-input');
        const cancel = panel.querySelector('#select-modal-cancel');

        form.addEventListener('submit', (e: SubmitEvent) => {
          e.preventDefault();
          finish(select.value);
        });

        cancel.addEventListener('click', () => finish(null));
      },
    });
  });
}

export async function finishSuspendedConfirmation(
  confirmed: boolean,
  closeOnConfirm: boolean,
  suspended: SuspendedModal,
  { resume = _resumeSuspendedModal, close = closeModal }: { resume?: typeof _resumeSuspendedModal; close?: typeof closeModal } = {},
): Promise<boolean> {
  resume(suspended);
  if (confirmed && closeOnConfirm) await close({ force: true });
  return confirmed;
}

/**
 * Bestätigung ÜBER einem offenen Modal, ohne es zu verdrängen.
 *
 * `confirmModal` läuft durch `openModal`, und das räumt ein offenes Modal mit
 * `force: true` weg (kein Stacking, siehe _suspendActiveModal). Aus einem
 * Formular-Modal heraus gefragt heißt das: ausgerechnet der Abbrechen-Pfad -
 * der einzige Grund, aus dem man überhaupt fragt - vernichtet die Eingaben,
 * ohne den Dirty-Guard auch nur zu streifen. Diese Variante parkt das Formular
 * stattdessen im Suspend-Token und gibt es bei „Abbrechen" unverändert zurück,
 * inklusive Dirty-Snapshot, Escape-Handler und Focus-Restore.
 *
 * Bestätigt der Nutzer, schließt das geparkte Modal mit `force: true`: die
 * Entscheidung nimmt die Eingaben ohnehin mit, eine zweite Rückfrage wäre
 * falsch (#625). Mit `closeOnConfirm: false` kehrt das Formular auch nach
 * Bestätigung zurück: ein Speichern darf anschließend noch validieren,
 * weitere Entscheidungen erfragen oder einen Serverfehler anzeigen.
 *
 * Ohne offenes Modal identisch mit `confirmModal` - eine Löschfunktion, die aus
 * Liste und Modal gleichermaßen aufgerufen wird, braucht keine Fallunterscheidung.
 *
 * @param message - die Frage (wird zum Titel), wie bei confirmModal
 * @param opts - confirmModal-Optionen plus closeOnConfirm (Default true)
 */
export function createConfirmOverModal({
  getActiveOverlay = () => modal.overlay,
  getModalState = () => modal.phase,
  showConfirmation = confirmModal,
  suspend = _suspendActiveModal,
  confirmSuspended = _confirmOverSuspended,
  resume = _resumeSuspendedModal,
  close = closeModal,
} = {}) {
  return async function confirmOverModal(message: string, { closeOnConfirm = true, ...opts }: ConfirmOptions & { closeOnConfirm?: boolean } = {}): Promise<boolean> {
    // Nur ein regulär offenes Modal lässt sich parken: läuft gerade eine
    // Schließ-Animation oder liegt schon ein Dialog im Slot, gibt es nichts zu
    // schützen, und ein Suspend würde den laufenden Übergang zerlegen.
    if (!getActiveOverlay() || getModalState() !== 'open') return showConfirmation(message, opts);

    const suspended = suspend();
    const confirmed = await confirmSuspended(message, opts, suspended);
    // Erst zurückholen, dann ggf. schließen: das Abräumen soll durch die reguläre
    // Schließ-Logik laufen, nicht an ihrem 'closing'-Wächter vorbei. Der Fokus
    // kehrt dabei auf den auslösenden Knopf zurück (siehe _resumeSuspendedModal).
    return finishSuspendedConfirmation(
      confirmed,
      closeOnConfirm,
      suspended,
      { resume, close },
    );
  };
}

export const confirmOverModal = createConfirmOverModal();

/**
 * Eine Rückfrage ÜBER einem offenen Modal, deren Dialog der Aufrufer selbst
 * baut - für Fragen, die mehr als zwei Ausgänge haben (#1284: „Nur diesen
 * Termin" / „Diesen und folgende" / „Ganze Serie" / Abbrechen beim Speichern
 * eines Serientermins).
 *
 * Dieselbe Mechanik wie `confirmOverModal` mit `closeOnConfirm: false`: das
 * Formular wird geparkt, `ask()` öffnet den Dialog über `openModal` und liefert
 * ein Promise auf die Antwort, danach kommt das Formular in JEDEM Fall zurück -
 * samt Dirty-Snapshot, Escape-Handler und Fokus auf dem auslösenden Knopf. Was
 * mit der Antwort geschieht (speichern, eine Meldung an einem Feld zeigen,
 * abbrechen), entscheidet der Aufrufer am wiederhergestellten Formular.
 *
 * Ohne offenes Modal ruft es `ask()` einfach auf.
 *
 * @param ask - öffnet den Dialog, löst zur Antwort auf
 * @returns die Antwort von `ask`
 */
export function createAskOverModal({
  getActiveOverlay = () => modal.overlay,
  getModalState = () => modal.phase,
  suspend = _suspendActiveModal,
  askSuspended = _askOverSuspended,
  resume = _resumeSuspendedModal,
} = {}) {
  return async function askOverModal<T>(ask: () => Promise<T>): Promise<T> {
    // Dieselbe Bedingung wie bei confirmOverModal: nur ein regulär offenes
    // Modal lässt sich parken.
    if (!getActiveOverlay() || getModalState() !== 'open') return ask();
    const suspended = suspend();
    const answer = await askSuspended(ask, suspended);
    resume(suspended);
    return answer;
  };
}

export const askOverModal = createAskOverModal();
