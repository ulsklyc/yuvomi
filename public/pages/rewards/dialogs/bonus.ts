/**
 * The bonus dialog: a credit or a deduction of points.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { openModal, closeModal, captureModalContext, confirmModal, refocusAfterRender, constraintErrors, reportFieldErrors } from '/components/modal.js';
import { wireTablist } from '/utils/tablist.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, toast, readOnly, pointsLabel, content, enrolledMembers } from '../common.ts';

/**
 * BONUS: GUTSCHRIFT ODER ABZUG, IMMER EINE POSITIVE ZAHL (Critique R24,
 * G2-Belohnungen-P3-1). Das Feld hiess "Punkte (+/−)" und erklaerte darunter,
 * dass ein negativer Wert abzieht - der Dialog "Bonus vergeben" zog also auch
 * ab, und wer das wollte, musste ein Minus tippen, das die Zifferntastatur des
 * Telefons nicht hat. Jetzt sagt ein Segment, was passiert, die Zahl ist ein
 * Betrag, und der Primaerknopf nennt die Handlung ("Gutschreiben" /
 * "Abziehen") statt "Speichern".
 */
export function openBonusModal() {
  if (readOnly()) return;
  const members = enrolledMembers();
  if (!members.length) { confirmModal(t('rewards.emptyOverviewAdmin'), { confirmLabel: t('rewards.gotIt') }); return; }
  const kinds = [['credit', 'rewards.bonusKindCredit'], ['debit', 'rewards.bonusKindDebit']];
  openModal({
    staged: true, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: t('rewards.grantBonus'),
    content: `
      <form id="rw-bonus-form" novalidate>
        <div class="form-group">
          <label class="label" for="rw-bonus-member">${esc(t('rewards.member'))}</label>
          <select class="input" id="rw-bonus-member">
            ${members.map((m) => `<option value="${m.id}">${esc(m.display_name)} · ${esc(pointsLabel(m.balance))}</option>`).join('')}
          </select>
        </div>
        <div class="segmented rw-bonus-kind" role="radiogroup" aria-label="${esc(t('rewards.bonusKindLabel'))}">
          ${kinds.map(([id, key], i) => `<button class="segmented__item${i === 0 ? ' is-active' : ''}" type="button" role="radio"
                  data-tab-id="${id}" aria-checked="${i === 0}" tabindex="${i === 0 ? '0' : '-1'}">${esc(t(key))}</button>`).join('')}
        </div>
        <div class="form-group">
          <label class="label" for="rw-bonus-points">${esc(t('rewards.bonusPoints'))}${REQUIRED_MARK}</label>
          <input class="input" id="rw-bonus-points" type="number" inputmode="numeric" min="1" step="1" placeholder="10" required>
        </div>
        <div class="form-group">
          <label class="label" for="rw-bonus-reason">${esc(t('rewards.reasonOptional'))}</label>
          <input class="input" id="rw-bonus-reason" maxlength="200" placeholder="${esc(t('rewards.reasonPlaceholder'))}">
        </div>
        <div id="rw-bonus-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
          <button type="submit" class="btn btn--primary" id="rw-bonus-submit">${esc(t('rewards.bonusCredit'))}</button>
        </div>
      </form>`,
    onSave: (panel: HTMLElement) => {
      const form = panel.querySelector('#rw-bonus-form') as HTMLFormElement;
      const submit = panel.querySelector('#rw-bonus-submit') as HTMLButtonElement;
      let kind = 'credit';
      wireTablist(panel.querySelector('.rw-bonus-kind'), {
        activeId: kind,
        activeClass: 'is-active',
        mode: 'select',
        onChange: (id: string) => {
          kind = id;
          submit.textContent = t(id === 'debit' ? 'rewards.bonusDebit' : 'rewards.bonusCredit');
        },
      });
      attachSegmentIndicator(panel.querySelector('.rw-bonus-kind') as HTMLElement);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = panel.querySelector('#rw-bonus-error') as HTMLElement;
        const problems = constraintErrors(form);
        if (problems.length) { reportFieldErrors(problems); return; }
        const amount = Math.trunc(Number((panel.querySelector('#rw-bonus-points') as HTMLInputElement).value));
        const delta = kind === 'debit' ? -amount : amount;
        const modalContext = captureModalContext();
        submit.disabled = true; errEl.hidden = true;
        try {
          await api.post('/rewards/bonus', {
            user_id: Number((panel.querySelector('#rw-bonus-member') as HTMLSelectElement).value),
            delta,
            reason: (panel.querySelector('#rw-bonus-reason') as HTMLInputElement).value.trim() || undefined,
          });
          closeModal({ force: true, context: modalContext });
          toast(t('rewards.toastBonus'));
          await reloadAfterSave(() => rewardsHooks.refreshActiveTab());
          refocusAfterRender();
        } catch (err) {
          errEl.textContent = rewardsErrorSentence(err); errEl.hidden = false; submit.disabled = false;
        }
      });
    },
  });
}
