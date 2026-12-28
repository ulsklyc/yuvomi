/**
 * The participants dialog: who collects points.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { openModal, closeModal, beginModalOpen, confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, readOnly, avatar, dialogBody } from '../common.ts';
import type { RewardParticipant } from '../types.ts';

export async function openParticipantsModal() {
  if (readOnly()) return;
  // Kommt die Antwort erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const wish = beginModalOpen();
  let members: RewardParticipant[] = [];
  try {
    const res = await api.get('/rewards/participants');
    members = res.data || [];
  } catch (err) {
    // Der Ladefehler gehoert zu einem Dialog, der dann ohnehin nicht mehr
    // aufginge: ist der Nutzer weiter, entfaellt er (#2134).
    if (!wish.aborted) await confirmModal(rewardsErrorSentence(err, 'rewards.loadError'), { confirmLabel: t('rewards.gotIt') });
    return;
  }
  if (wish.aborted) return;
  openModal({
    title: t('rewards.manageParticipants'),
    // Ein ANSICHTSBLATT: jeder Haken speichert sofort (PUT je Person), es gibt
    // nichts zu verwerfen. Seit der Verwerfen-Schutz Haken mitliest (#1775),
    // fragte das Schliessen sonst nach einem Verlust, den es nicht gibt.
    dirtyGuard: false,
    mount: dialogBody(html`
      <p class="rw-modal-intro">${t('rewards.participantsIntro')}</p>
      <ul class="rw-participant-list">
        ${members.map((m) => html`
          <li class="rw-participant">
            ${avatar(m, 36)}
            <span class="rw-participant__name">${m.display_name}</span>
            <label class="toggle rw-participant__switch">
              <input type="checkbox" role="switch" data-participant=${m.id} aria-label="${m.display_name}" ?checked=${!!m.enabled}>
              <span class="toggle__track" aria-hidden="true"></span>
            </label>
          </li>`)}
      </ul>
      <div id="rw-participants-error" class="form-error" role="alert" hidden></div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--primary" id="rw-participants-done">${t('rewards.done')}</button>
      </div>`),
    onSave: (panel: HTMLElement) => {
      panel.querySelectorAll<HTMLInputElement>('[data-participant]').forEach((cb) => {
        cb.addEventListener('change', async () => {
          cb.disabled = true;
          try {
            await api.put(`/rewards/participants/${cb.dataset.participant}`, { enabled: cb.checked });
          } catch (err) {
            cb.checked = !cb.checked;
            const errEl = panel.querySelector('#rw-participants-error') as HTMLElement;
            errEl.textContent = rewardsErrorSentence(err); errEl.hidden = false;
          } finally {
            cb.disabled = false;
          }
        });
      });
      (panel.querySelector('#rw-participants-done') as HTMLButtonElement).addEventListener('click', async () => {
        await closeModal({ force: true });
        await rewardsHooks.refreshActiveTab();
        refocusAfterRender();
      });
    },
  });
}
