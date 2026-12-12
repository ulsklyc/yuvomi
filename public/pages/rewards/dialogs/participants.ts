/**
 * The participants dialog: who collects points.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { openModal, closeModal, captureOpenContext, isModalContextCurrent, confirmModal, refocusAfterRender } from '/components/modal.js';
import { rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, readOnly, avatar, content } from '../common.ts';
import type { RewardParticipant } from '../types.ts';

export async function openParticipantsModal() {
  if (readOnly()) return;
  // Kommt die Antwort erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const context = captureOpenContext();
  let members: RewardParticipant[] = [];
  try {
    const res = await api.get('/rewards/participants');
    members = res.data || [];
  } catch (err) {
    // Der Ladefehler gehoert zu einem Dialog, der dann ohnehin nicht mehr
    // aufginge: ist der Nutzer weiter, entfaellt er (#2134).
    if (isModalContextCurrent(context)) await confirmModal(rewardsErrorSentence(err, 'rewards.loadError'), { confirmLabel: t('rewards.gotIt') });
    return;
  }
  if (!isModalContextCurrent(context)) return;
  openModal({
    title: t('rewards.manageParticipants'),
    // Ein ANSICHTSBLATT: jeder Haken speichert sofort (PUT je Person), es gibt
    // nichts zu verwerfen. Seit der Verwerfen-Schutz Haken mitliest (#1775),
    // fragte das Schliessen sonst nach einem Verlust, den es nicht gibt.
    dirtyGuard: false,
    content: `
      <p class="rw-modal-intro">${esc(t('rewards.participantsIntro'))}</p>
      <ul class="rw-participant-list">
        ${members.map((m) => `
          <li class="rw-participant">
            ${avatar(m, 36)}
            <span class="rw-participant__name">${esc(m.display_name)}</span>
            <label class="toggle rw-participant__switch">
              <input type="checkbox" role="switch" data-participant="${m.id}" aria-label="${esc(m.display_name)}" ${m.enabled ? 'checked' : ''}>
              <span class="toggle__track" aria-hidden="true"></span>
            </label>
          </li>`).join('')}
      </ul>
      <div id="rw-participants-error" class="form-error" role="alert" hidden></div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--primary" id="rw-participants-done">${esc(t('rewards.done'))}</button>
      </div>`,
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
