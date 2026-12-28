/**
 * The bonus dialog: a credit or a deduction of points.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { REQUIRED_MARK } from '/utils/html.ts';
import { foreign } from '/utils/lit-draw.ts';
import { openModal, closeModal, captureModalContext, confirmModal } from '/components/modal/index.ts';
import { constraintErrors, reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { rewardsHooks } from '../state.ts';
import { rewardsErrorSentence, toast, readOnly, pointsLabel, enrolledMembers, dialogBody } from '../common.ts';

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
  const body = html`
      <form id="rw-bonus-form" novalidate>
        <div class="form-group">
          <label class="label" for="rw-bonus-member">${t('rewards.member')}</label>
          <select class="input" id="rw-bonus-member">
            ${members.map((m) => html`<option value=${m.id}>${m.display_name} · ${pointsLabel(m.balance)}</option>`)}
          </select>
        </div>
        <div class="segmented rw-bonus-kind" role="radiogroup" aria-label="${t('rewards.bonusKindLabel')}">
          ${kinds.map(([id, key], i) => html`<button class="segmented__item${i === 0 ? ' is-active' : ''}" type="button" role="radio"
                  data-tab-id=${id} aria-checked="${i === 0}" tabindex="${i === 0 ? '0' : '-1'}">${t(key)}</button>`)}
        </div>
        <div class="form-group">
          <label class="label" for="rw-bonus-points">${t('rewards.bonusPoints')}${foreign(REQUIRED_MARK)}</label>
          <input class="input" id="rw-bonus-points" type="number" inputmode="numeric" min="1" step="1" placeholder="10" required>
        </div>
        <div class="form-group">
          <label class="label" for="rw-bonus-reason">${t('rewards.reasonOptional')}</label>
          <input class="input" id="rw-bonus-reason" maxlength="200" placeholder="${t('rewards.reasonPlaceholder')}">
        </div>
        <div id="rw-bonus-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="rw-bonus-submit">${t('rewards.bonusCredit')}</button>
        </div>
      </form>`;
  openModal({
    staged: true, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: t('rewards.grantBonus'),
    mount: dialogBody(body),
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
