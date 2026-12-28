/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { openModal, closeModal, captureModalContext, beginModalOpen } from '/components/modal/index.ts';
import { state } from '../state.ts';
import { checkedOf } from '../sync.ts';
import { readOnly } from '../access.ts';
import { reportError } from '../errors.ts';

/**
 * Die offene Liste an ein Haushaltsmitglied mailen (#944).
 *
 * ABSCHRIFT, KEIN ZUGANG. Der Dialog sagt beides: wie viele Artikel mitgehen
 * und dass es eine Momentaufnahme ist. Wer im Laden steht, haekelt nicht mit -
 * die Mail kann von spaeteren Aenderungen nichts wissen, und der Absender soll
 * das vorher lesen, nicht hinterher merken.
 *
 * Die Auswahl kennt nur Mitglieder MIT hinterlegter Adresse. Ein Name, den man
 * anklicken kann und der dann scheitert, ist eine Zusage, die nicht haelt; die
 * Route lehnt denselben Fall ohnehin ab, aber sie ist die zweite Verteidigung,
 * nicht die erste.
 */
export async function openSendListDialog(container: HTMLElement) {
  // Der Versand ist am Server ein POST und zaehlt dort als Schreiben.
  if (readOnly()) return;
  const listId = state.activeListId;
  const openCount = state.items.filter((item) => !checkedOf(item)).length;
  if (!openCount) {
    showToast(t('shopping.sendListEmpty'), 'warning');
    return;
  }

  // Kommt die Antwort erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const wish = beginModalOpen();
  let members: { id: number; display_name: string }[] = [];
  try {
    // Nicht `/family/members`: der zeigt dieselben Haushaltsmitglieder, prueft
    // aber nicht, ob jemand genau EINE gueltige Adresse hat. Dieser Endpunkt
    // fragt dieselbe Funktion wie die Versandroute, damit die Auswahl niemanden
    // anbietet, den der Server ablehnt - und umgekehrt.
    //
    // Sich selbst einzuschliessen ist Absicht: "schick mir die Liste aufs
    // Handy" ist derselbe Wunsch wie "schick sie meiner Mutter", und wer sie
    // sich selbst schickt, bekommt den Absendersatz nicht vorgesetzt (die
    // Route laesst ihn dann weg).
    const res = await api.get('/shopping/send-recipients');
    members = res.data || [];
  } catch {
    showToast(t('common.errorGeneric'), 'danger');
    return;
  }

  // WAEHREND DES LADENS KANN DIE LISTE GEWECHSELT HABEN. Der Dialog haelt
  // `listId` und die Artikelzahl von vorhin fest, sagt aber nirgends, welche
  // Liste er meint - er wuerde also die alte verschicken, waehrend auf dem
  // Bildschirm die neue steht. Bei etwas, das sich nicht zuruecknehmen laesst,
  // ist das der teuerste Fehler dieser Funktion.
  if (state.activeListId !== listId) return;
  if (wish.aborted) return;

  if (!members.length) {
    showToast(t('shopping.sendListNoRecipients'), 'warning');
    return;
  }

  const view = html`
      <p class="form-hint">${t('shopping.sendListDescription', { count: openCount })}</p>
      <div class="form-group">
        <label class="form-label" for="send-list-recipient">${t('shopping.sendListRecipient')}</label>
        <select id="send-list-recipient" class="form-input">
          ${members.map((m) => html`<option value="${m.id}">${m.display_name}</option>`)}
        </select>
      </div>
      <p class="form-hint">${t('shopping.sendListSnapshotHint')}</p>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="send-list-confirm">${t('shopping.sendListSubmit')}</button>
      </div>`;

  openModal({
    title: t('shopping.sendListTitle'),
    mount: (body: HTMLElement) => draw(body, view),
    onSave(panel) {
      panel.querySelector('#send-list-confirm').addEventListener('click', async (event: any) => {
        const btn = event.currentTarget;
        const select = panel.querySelector('#send-list-recipient');
        const userId = Number(select.value);
        const name = members.find((m) => m.id === userId)?.display_name ?? '';
        const modalContext = captureModalContext();
        btn.disabled = true;
        try {
          await api.post(`/shopping/${listId}/send`, { userId });
          closeModal({ force: true, context: modalContext });
          // BEWUSST KEIN success-Toast. Die Erfolgsmeldungen der App zeigen
          // nach 50 Bestaetigungen keine Flaeche mehr (`TOAST_SUCCESS_MAX` in
          // utils/toast-show.ts; angesagt werden sie weiter) - richtig fuer
          // Handlungen, deren Ergebnis auf dem Bildschirm steht und die man
          // taeglich wiederholt. Ein Mailversand
          // ist das Gegenteil: er passiert selten, laesst sich nicht
          // zuruecknehmen, und sein Ergebnis liegt in einem fremden Postfach.
          // Wer hier nichts sieht, weiss nicht, ob die Liste unterwegs ist.
          showToast(t('shopping.sendListSent', { name }), 'info');
        } catch (err) {
          // Der Server nennt seinen Grund maschinenlesbar mit, damit die drei
          // Absagen hier in der Sprache der Oberflaeche stehen koennen. Alles
          // Unerwartete bekommt den allgemeinen Satz des Versands, nie den
          // Meldungstext des Servers (#1909).
          const byReason = ({
            recipient_no_email: 'shopping.sendListRecipientNoEmail',
            smtp_unconfigured: 'shopping.sendListSmtpMissing',
            nothing_open: 'shopping.sendListEmpty',
          } as Record<string, string>)[(err as any).data?.reason];
          if (byReason) showToast(t(byReason), 'danger');
          else reportError(err, container, 'shopping.sendListError');
          btn.disabled = false;
        }
      });
    },
  });
}
