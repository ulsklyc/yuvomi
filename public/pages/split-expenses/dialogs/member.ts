/**
 * The dialogs to add a member and to create a guest.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, beginModalOpen, captureModalContext } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t, dateInputPlaceholder, parseDateInput, isDateInputValid } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { html } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { state, splitHooks } from '../state.ts';
import { dialogBody, loadedGroupId, readOnly } from '../common.ts';
import { loadGroupData, loadGroups, loadMemberCandidates } from '../data.ts';
import type { MemberCandidate } from '../types.ts';

function memberCandidateOptions(candidates: MemberCandidate[] = []): Markup {
  return html`${candidates
    .filter((candidate) => !candidate.in_group)
    .map((candidate) => {
      const value = candidate.source === 'contact' ? `contact:${candidate.contact_id}` : `user:${candidate.user_id}`;
      const suffix = candidate.source === 'contact' ? ` · ${t('nav.contacts')}` : '';
      return html`<option value="${value}">${candidate.display_name}${suffix}</option>`;
    })}`;
}

function formatDateWhileTyping(value: string | null | undefined): string {
  const placeholder = dateInputPlaceholder();
  const separator = placeholder.includes('/') ? '/' : placeholder.includes('.') ? '.' : '-';
  const digits = String(value || '').replace(/\D/g, '').slice(0, 8);
  if (placeholder.startsWith('YYYY')) {
    if (digits.length <= 4) return digits;
    if (digits.length <= 6) return `${digits.slice(0, 4)}${separator}${digits.slice(4)}`;
    return `${digits.slice(0, 4)}${separator}${digits.slice(4, 6)}${separator}${digits.slice(6)}`;
  }
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}${separator}${digits.slice(2)}`;
  return `${digits.slice(0, 2)}${separator}${digits.slice(2, 4)}${separator}${digits.slice(4)}`;
}

export async function openMemberModal() {
  const groupId = loadedGroupId();
  if (readOnly() || !groupId) return;
  // Kommen die Kandidaten erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const wish = beginModalOpen();
  const candidates = await loadMemberCandidates();
  if (wish.aborted || loadedGroupId() !== groupId) return;
  openSharedModal({
    title: t('splitExpenses.addMember'),
    mount: dialogBody(html`
      <form id="split-member-form" class="split-form" novalidate>
        <label class="form-field"><span class="form-label">${t('splitExpenses.member')}</span><select class="form-input" name="member_ref">${memberCandidateOptions(candidates)}</select></label>
        <label class="form-field"><span class="form-label">${t('splitExpenses.role')}</span><select class="form-input" name="role"><option value="guest">${t('splitExpenses.roleGuest')}</option><option value="admin">${t('splitExpenses.roleAdmin')}</option></select></label>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary modal-panel__footer-start" type="button" id="split-new-guest">${t('splitExpenses.createGuest')}</button>
          <div class="split-form__footer-actions">
            <button class="btn btn--secondary" type="button" id="split-cancel-member">${t('common.cancel')}</button>
            <button class="btn btn--primary" type="submit" id="split-save-member">${t('common.add')}</button>
          </div>
        </div>
      </form>
    `),
    onSave(panel: HTMLElement) {
      panel.querySelector('#split-cancel-member')?.addEventListener('click', () => closeModal());
      panel.querySelector('#split-new-guest')?.addEventListener('click', () => openGuestModal(groupId));
      panel.querySelector('#split-member-form')?.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        if (readOnly()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        const data: Record<string, unknown> = Object.fromEntries(new FormData(panel.querySelector<HTMLFormElement>('#split-member-form')!));
        const [source, id] = String(data.member_ref || '').split(':');
        delete data.member_ref;
        if (source === 'contact') data.contact_id = Number(id);
        else data.user_id = Number(id);
        const dialog = captureModalContext();
        await api.post(`/split-expenses/groups/${groupId}/members`, data);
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

/** The member dialog passes its own group on: the page behind may have gone to another (#3740). */
export function openGuestModal(groupId = loadedGroupId()) {
  if (readOnly() || !groupId) return;
  openSharedModal({
    title: t('splitExpenses.createGuest'),
    mount: dialogBody(html`
      <form id="split-guest-form" class="split-form" novalidate>
        <label class="form-field"><span class="form-label">${t('splitExpenses.displayName')}${foreign(REQUIRED_MARK)}</span><input class="form-input" name="display_name" required maxlength="128"></label>
        <label class="form-field"><span class="form-label">${t('splitExpenses.usernameOptional')}</span><input class="form-input" name="username" autocomplete="off" maxlength="64"></label>
        <label class="form-field"><span class="form-label">${t('splitExpenses.temporaryPassword')}${foreign(REQUIRED_MARK)}</span><input class="form-input" name="password" type="password" minlength="8" required autocomplete="new-password"></label>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('splitExpenses.phone')}</span><input class="form-input" name="phone" type="tel" autocomplete="tel"></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.email')}</span><input class="form-input" name="email" type="email" autocomplete="email"></label>
        </div>
        <label class="form-field"><span class="form-label">${t('splitExpenses.birthDate')}</span><input class="form-input" name="birth_date" type="text" placeholder="${dateInputPlaceholder()}" inputmode="numeric"></label>
        <p class="form-hint">${t('splitExpenses.guestSyncHint')}</p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" type="button" id="split-cancel-guest">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="submit" id="split-save-guest">${t('splitExpenses.createAndAddGuest')}</button>
        </div>
      </form>
    `),
    onSave(panel: HTMLElement) {
      panel.querySelector('#split-cancel-guest')?.addEventListener('click', () => closeModal());
      const birthDateInput = panel.querySelector<HTMLInputElement>('[name="birth_date"]');
      birthDateInput?.addEventListener('input', () => {
        birthDateInput!.value = formatDateWhileTyping(birthDateInput.value);
      });
      panel.querySelector('#split-guest-form')?.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        if (readOnly()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        const form = panel.querySelector<HTMLFormElement>('#split-guest-form')!;
        const birthDateRaw = form.querySelector<HTMLInputElement>('[name="birth_date"]')?.value || '';
        if (!isDateInputValid(birthDateRaw)) return;
        const data: Record<string, unknown> = Object.fromEntries(new FormData(form));
        data.birth_date = parseDateInput(birthDateRaw) || null;
        const dialog = captureModalContext();
        await api.post(`/split-expenses/groups/${groupId}/guests`, data);
        // Nur diesen Dialog schliessen, nicht einen, der waehrend der Anfrage
        // aufgegangen ist; den Fokus nur zurueck, wenn er es war (#1997).
        const ownDialog = dialog.isOpen();
        closeModal({ force: true, context: dialog });
        const members = await api.get('/family/members');
        state.members = members.data || [];
        await loadGroups();
        await loadGroupData();
        splitHooks.renderAll!();
        if (ownDialog) refocusAfterRender();
      });
    },
  });
}
