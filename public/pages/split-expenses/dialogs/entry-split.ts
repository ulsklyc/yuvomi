/**
 * Split an expense while creating it (#2592): the switch in the new-entry dialog
 * of the budget and the split fields behind it. The fields are those of the split
 * expense dialog; the entry and the expense are saved by one POST /budget.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { getSelectedUserIds } from '/components/user-multi-select.ts';
import { reportFieldErrors } from '/components/form-feedback.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { preferredGroup } from '../last-group.ts';
import { defaultSplitValues } from '../split-values.ts';
import { collectSplitPayload, drawParticipantRows, fillPayerSelect, groupMemberCheckboxes, rejectSplitAmounts, reportSplitProblem, wireParticipantRows, wireSplitFields } from './split-form.ts';
import type { SplitGroup, SplitMember } from '../types.ts';

/**
 * Hidden until the household turns out to have a split group. Group and currency
 * are filled once the groups have arrived, however late that is, and count only
 * with the switch on: the switch is what makes the dialog changed.
 */
export function entrySplitFields(): Markup {
  return html`
    <div class="form-group" id="bm-split" hidden>
      ${foreign(formSwitchRowHtml({
        label: t('budget.splitToggle'), checked: false,
        hint: t('budget.splitToggleHint'), hintId: 'bm-split-toggle-hint', attrs: { id: 'bm-split-on' },
      }))}
      <div class="split-form" id="bm-split-fields" hidden>
        <input type="hidden" name="currency" data-dirty-ignore>
        <label class="form-field"><span class="form-label">${t('splitExpenses.groupLabel')}</span><select class="form-input" id="bm-split-group" data-dirty-ignore></select></label>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('splitExpenses.paidBy')}</span><select class="form-input" id="bm-split-payer"></select></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.splitMethod')}</span><select class="form-input" name="split_method">
            <option value="equal">${t('splitExpenses.splitEqual')}</option>
            <option value="percentage">${t('splitExpenses.splitPercentage')}</option>
            <option value="exact">${t('splitExpenses.splitExact')}</option>
            <option value="shares">${t('splitExpenses.splitShares')}</option>
          </select></label>
        </div>
        <div id="bm-split-participants"></div>
        <p class="form-hint" id="split-method-hint"></p>
      </div>
    </div>`;
}

/**
 * @param applies - whether the entry as it stands in the form can be split: a
 *   single booked expense
 * @param currency - the currency of the chosen account
 */
export function wireEntrySplit(panel: HTMLElement, { userId, applies, currency }: { userId: number | null | undefined, applies: () => boolean, currency: () => string }) {
  const section = panel.querySelector<HTMLElement>('#bm-split');
  if (!section) return { sync() {}, payload: () => null as null | false };
  const toggle = section.querySelector<HTMLInputElement>('#bm-split-on')!;
  const fields = section.querySelector<HTMLElement>('#bm-split-fields')!;
  const groupSelect = section.querySelector<HTMLSelectElement>('#bm-split-group')!;
  const currencyField = section.querySelector<HTMLInputElement>('[name="currency"]')!;
  const method = section.querySelector<HTMLSelectElement>('[name="split_method"]')!;
  const mount = section.querySelector<HTMLElement>('#bm-split-participants')!;
  let groups: SplitGroup[] = [];
  let members: SplitMember[] = [];
  let request = 0;

  const sync = () => {
    section.hidden = !groups.length || !applies();
    fields.hidden = !toggle.checked;
    const value = currency();
    if (groups.length && currencyField.value !== value) {
      currencyField.value = value;
      method.dispatchEvent(new Event('change'));
    }
  };

  const fetchMembers = async () => {
    const group = groups.find((g) => g.id === Number(groupSelect.value));
    const own = ++request;
    // The rows of the previous group never travel with the new one.
    members = [];
    mount.replaceChildren();
    if (!group) return;
    const res = await api.get(`/split-expenses/groups/${group.id}/members`);
    if (own !== request) return;
    members = res.data || [];
    const responsible = getSelectedUserIds(panel, 'bm-responsible')
      .filter((id: number) => members.some((m) => Number(m.id ?? m.user_id) === id));
    fillPayerSelect(section.querySelector<HTMLSelectElement>('#bm-split-payer')!, members, userId);
    drawParticipantRows(mount, groupMemberCheckboxes(responsible.length ? responsible : null, defaultSplitValues(group), members));
    method.value = group.default_split_method || 'equal';
    wireParticipantRows(panel);
    method.dispatchEvent(new Event('change'));
  };
  const loadMembers = () => fetchMembers().catch((err) => showToast(errorSentence(err), 'danger'));

  toggle.addEventListener('change', () => {
    sync();
    // The participants follow who is responsible at the moment of switching on.
    if (toggle.checked) loadMembers();
  });
  groupSelect.addEventListener('change', loadMembers);

  api.get('/split-expenses/groups').then((res: { data?: SplitGroup[] }) => {
    groups = res.data || [];
    // Without a split group there is nothing to wire and nothing to show.
    if (!groups.length) return;
    wireSplitFields(panel, '#bm-split');
    const preferred = preferredGroup(groups, userId);
    groupSelect.replaceChildren(...groups.map((g) => {
      const option = document.createElement('option');
      option.value = String(g.id);
      option.textContent = g.name;
      return option;
    }));
    if (preferred) groupSelect.value = String(preferred.id);
    sync();
  }).catch(() => {});

  return {
    sync,
    /** null: no split asked for; false: a problem is shown, do not save. */
    payload() {
      if (!groups.length || !toggle.checked || section.hidden) return null;
      // Still loading, or the load failed: there is nobody to share with yet.
      if (!members.length) {
        loadMembers();
        reportFieldErrors([[groupSelect, t('splitExpenses.participantsRequired')]]);
        return false;
      }
      if (rejectSplitAmounts(panel, currencyField.value)) return false;
      if (reportSplitProblem(panel)) return false;
      return {
        group_id: Number(groupSelect.value),
        payer_id: Number(section.querySelector<HTMLSelectElement>('#bm-split-payer')!.value),
        split_method: method.value,
        ...collectSplitPayload(panel),
      };
    },
  };
}
