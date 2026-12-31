/**
 * The group dialog: name, type, currency, members and the default split.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, beginModalOpen, captureModalContext } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { html, nothing } from 'lit-html';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { state, splitHooks } from '../state.ts';
import { dialogBody, loadedGroupId, readOnly } from '../common.ts';
import { loadGroupData, loadGroups, loadMemberCandidates } from '../data.ts';
import { participantChip } from './split-form.ts';
import { collectGroupDefaults, renderGroupDefaults, updateGroupDefaults } from './group-defaults.ts';
import type { MemberCandidate, SplitGroup } from '../types.ts';

function renderGroupMemberEditor(candidates: MemberCandidate[] = []): Markup {
  if (!candidates.length) return nothing;
  return html`
    <div class="form-field user-ms split-members" data-ms-name="group_members" role="group" aria-labelledby="split-members-label">
      <span class="form-label" id="split-members-label">${t('splitExpenses.members')}</span>
      <div class="user-ms__options">
      ${candidates.map((candidate) => {
        const key = candidate.source === 'contact' ? `contact:${candidate.contact_id}` : `user:${candidate.user_id}`;
        const locked = candidate.group_role === 'owner';
        const badge = candidate.source === 'contact' ? ` · ${t('nav.contacts')}` : '';
        const role = candidate.group_role === 'guest' ? ` · ${t('splitExpenses.roleGuest')}` : '';
        return participantChip({ ...candidate, display_name: `${candidate.display_name ?? ''}${badge}${role}` },
          candidate.in_group, 'group_members', key, locked);
      })}
      </div>
    </div>
  `;
}

async function syncEditedGroupMembers(group: SplitGroup, form: HTMLElement, candidates: MemberCandidate[], currentUserIds: Set<number>): Promise<void> {
  const selected = new Set([...form.querySelectorAll<HTMLInputElement>('input[name="group_members"]:checked')].map((input) => input.value));
  for (const candidate of candidates) {
    if (candidate.source === 'user') {
      const userId = Number(candidate.user_id);
      const selectedKey = `user:${userId}`;
      if (selected.has(selectedKey) && !currentUserIds.has(userId)) {
        await api.post(`/split-expenses/groups/${group.id}/members`, { user_id: userId, role: 'guest' });
      } else if (!selected.has(selectedKey) && currentUserIds.has(userId) && candidate.group_role !== 'owner') {
        await api.delete(`/split-expenses/groups/${group.id}/members/${userId}`);
      }
    } else if (candidate.source === 'contact') {
      const selectedKey = `contact:${candidate.contact_id}`;
      if (selected.has(selectedKey)) {
        await api.post(`/split-expenses/groups/${group.id}/members`, { contact_id: candidate.contact_id, role: 'guest' });
      }
    }
  }
}

export async function openGroupModal(group: SplitGroup | null = null): Promise<void> {
  if (readOnly() || (group && group.id !== loadedGroupId())) return;
  const currency = state.meta?.default_currency || 'EUR';
  const isEdit = Boolean(group);
  // Kommen die Kandidaten erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const wish = beginModalOpen();
  const candidates = isEdit ? await loadMemberCandidates() : [];
  if (wish.aborted || (group && group.id !== loadedGroupId())) return;
  const currentUserIds = new Set(state.groupMembers.map((member) => Number(member.user_id)));
  openSharedModal({
    title: isEdit ? t('splitExpenses.editGroup') : t('splitExpenses.addGroup'),
    initialFocus: isEdit ? 'edit' : 'first-field',
    mount: dialogBody(html`
      <form id="split-group-form" class="split-form" novalidate>
        <label class="form-field"><span class="form-label">${t('splitExpenses.name')}${foreign(REQUIRED_MARK)}</span><input class="form-input" name="name" required maxlength="200" ${fieldDefault(group?.name || '')}></label>
        <label class="form-field"><span class="form-label">${t('splitExpenses.description')}</span><textarea class="form-input" name="description" rows="3" maxlength="5000" .defaultValue=${group?.description || ''}></textarea></label>
        <label class="form-field"><span class="form-label">${t('splitExpenses.type')}</span><select class="form-input" name="type">${state.meta!.group_types.map((type) => html`<option value="${type}" ?selected=${type === group?.type}>${t(`splitExpenses.groupType.${type}`)}</option>`)}</select></label>
        <label class="form-field"><span class="form-label">${t('splitExpenses.currency')}</span><select class="form-input" name="default_currency">${state.meta!.currencies.map((c) => html`<option value="${c}" ?selected=${c === (group?.default_currency || currency)}>${c}</option>`)}</select></label>
        ${isEdit ? renderGroupMemberEditor(candidates) : nothing}
        ${isEdit ? renderGroupDefaults(group) : nothing}
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" type="button" id="split-cancel-group">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="submit" id="split-save-group">${isEdit ? t('common.save') : t('common.add')}</button>
        </div>
      </form>
    `),
    onSave(panel: HTMLElement) {
      panel.querySelector('#split-cancel-group')?.addEventListener('click', () => closeModal());
      panel.querySelector('[name="default_split_method"]')?.addEventListener('change', () => updateGroupDefaults(panel));
      panel.querySelectorAll<HTMLInputElement>('.split-default-value').forEach((input) => input.addEventListener('input', () => updateGroupDefaults(panel)));
      updateGroupDefaults(panel);
      panel.querySelector('#split-group-form')?.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        if (readOnly()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        if (!updateGroupDefaults(panel)) {
          const first = panel.querySelector('.split-default-value:not([hidden])');
          reportFieldErrors([[first, panel.querySelector('#split-default-hint')?.textContent || t('splitExpenses.defaultSplitInvalid')]]);
          return;
        }
        const form = panel.querySelector<HTMLFormElement>('#split-group-form')!;
        const data: Record<string, unknown> = Object.fromEntries(new FormData(form));
        collectGroupDefaults(form, data);
        const dialog = captureModalContext();
        if (isEdit) await api.patch(`/split-expenses/groups/${group!.id}`, data);
        else await api.post('/split-expenses/groups', data);
        if (group) await syncEditedGroupMembers(group, form, candidates, currentUserIds);
        // Neue Gruppen sind aktiv - aus dem Archiv heraus angelegt bliebe die
        // Liste sonst leer, obwohl die Gruppe existiert.
        if (!isEdit) state.groupStatus = 'active';
        // Nur diesen Dialog schliessen, nicht einen, der waehrend der Anfrage
        // aufgegangen ist; den Fokus nur zurueck, wenn er es war (#1997).
        const ownDialog = dialog.isOpen();
        closeModal({ force: true, context: dialog });
        await loadGroups();
        await loadGroupData();
        splitHooks.renderAll!();
        if (ownDialog) refocusAfterRender();
      });
    },
  });
}
