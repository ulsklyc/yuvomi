/**
 * Module: family sheet, dialogs of a member
 * Purpose: adding and editing an account, with the caregivers of health and SSO.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/components.ts,
 *          /utils/birth-date.ts, /utils/color-picker.ts, /utils/lit-draw.ts, ./avatar.ts, ./common.ts.
 *
 * THE DIALOGS SPEAK THE ROW DIALECT (R14, A7 P2-4; R19, B7): label left, value right, hint below, a
 * switch is a row of the carrier, and the foot is [Cancel][primary] (mountFooter lifts it to the
 * edge). Every field row is the error group of its field. The rules of the markup report at the
 * field, `novalidate` keeps the bubbles of the browser away (R21).
 */
import { html, nothing } from 'lit-html';
import { api, auth } from '/api.js';
import { isDateInputValid, parseDateInput, t } from '/i18n.js';
import { beginModalOpen, openModal, type DialogHandle } from '/components/modal/index.ts';
import { constraintErrors, reportFieldErrors } from '/components/form-feedback.ts';
import { bindUserMultiSelect, getSelectedUserIds, renderUserMultiSelect } from '/components/user-multi-select.ts';
import { formRowTemplate } from '/settings/components.ts';
import { birthDateControlHtml, wireBirthDateField } from '/utils/birth-date.ts';
import { USER_COLORS, USER_COLOR_DEFAULT } from '/utils/color.ts';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.ts';
import { errorSentence, isGone } from '/utils/friendly-error.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, fieldDefault, foreign, type Markup } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import type { FamilyMember } from '/settings/family-users.ts';
import { avatarEditor, bindAvatarEditor } from './avatar.ts';
import { bindCareEndFields, careChange, careEndFields, readCareEndFields, type Care, type CareBody } from './care-ends.ts';
import {
  bindChildStartHint, childStartHint, clearError, familyRoleOptions, server, showError, switchRow, type Household,
} from './common.ts';

// Of the family tones the picker offers too (R24, E6): the default stands as a chosen swatch in the
// row, not as "own".
const randomColor = () => USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];

const input = (panel: ParentNode, id: string) => panel.querySelector<HTMLInputElement>(`#${id}`);
const text = (panel: ParentNode, id: string) => input(panel, id)?.value.trim() ?? '';
const submitOf = (panel: ParentNode) => panel.querySelector<HTMLButtonElement>('[type=submit]')!;

/** The id of the account in Home Assistant, where that is the source of SSO. */
function homeAssistantRow(id: string, value = '') {
  if (!server.homeAssistant) return nothing;
  return formRowTemplate({
    label: t('settings.memberHomeAssistantUserIdLabel'), labelFor: id, field: true,
    description: t('settings.memberHomeAssistantUserIdHint'), descriptionId: `${id}-hint`,
    control: html`<input class="form-input" type="text" id="${id}" ${fieldDefault(value)}
      pattern="[0-9a-fA-F]{32}" maxlength="32" autocomplete="off" spellcheck="false" aria-describedby="${id}-hint">`,
  });
}

function phoneRow(id: string, value = '') {
  return formRowTemplate({
    label: t('settings.memberPhoneLabel'), labelFor: id, field: true,
    control: html`<input class="form-input" type="tel" id="${id}" ${fieldDefault(value)} maxlength="100" autocomplete="tel">`,
  });
}

function emailRow(id: string, value = '') {
  return formRowTemplate({
    label: t('settings.memberEmailLabel'), labelFor: id, field: true,
    control: html`<input class="form-input" type="email" id="${id}" ${fieldDefault(value)} maxlength="200" autocomplete="email">`,
  });
}

// ------------------------------------------------------------------ adding

function addForm(): Markup {
  return html`
    <form id="add-member-form" class="settings-form" novalidate>
      <div class="form-rows">
        ${formRowTemplate({
          label: t('settings.usernameLabel'), labelFor: 'new-username', labelExtra: foreign(REQUIRED_MARK), field: true,
          control: html`<input class="form-input" type="text" id="new-username" required autocomplete="off">`,
        })}
        ${formRowTemplate({
          label: t('settings.displayNameLabel'), labelFor: 'new-display-name', labelExtra: foreign(REQUIRED_MARK), field: true,
          control: html`<input class="form-input" type="text" id="new-display-name" required maxlength="128">`,
        })}
        ${formRowTemplate({
          label: t('settings.colorLabel'), labelId: 'new-avatar-color-label', stacked: true,
          control: foreign(colorPickerHtml({ id: 'new-avatar-color', value: randomColor(), labelledBy: 'new-avatar-color-label' })),
        })}
        ${server.sso ? switchRow({ id: 'new-member-sso-only', label: t('settings.memberSsoOnlyLabel'), hint: t('settings.memberSsoOnlyHint') }) : nothing}
        ${homeAssistantRow('new-member-ha-user-id')}
        ${formRowTemplate({
          label: t('settings.memberPasswordLabel'), labelFor: 'new-member-password', labelExtra: foreign(REQUIRED_MARK), field: true,
          id: 'new-member-password-group',
          control: html`<input class="form-input" type="password" id="new-member-password" minlength="8" required autocomplete="new-password">`,
        })}
        ${formRowTemplate({
          label: t('settings.familyRoleLabel'), labelFor: 'new-family-role',
          control: html`<select class="form-input" id="new-family-role">${familyRoleOptions()}</select>`,
          extra: childStartHint('new-member-child-hint'),
        })}
        ${phoneRow('new-member-phone')}
        ${emailRow('new-member-email')}
        ${formRowTemplate({
          label: t('settings.memberBirthDateLabel'), labelFor: 'new-member-birth-date',
          description: t('settings.memberContactBirthdayHint'),
          control: html`<yuvomi-datepicker type="date" id="new-member-birth-date"></yuvomi-datepicker>`,
        })}
        ${switchRow({ id: 'new-system-admin', label: t('settings.systemAdminLabel'), hint: t('settings.systemAdminHint') })}
      </div>
      <div id="member-error" class="form-error" role="alert" hidden></div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" id="cancel-add-member">${t('settings.cancelAddMember')}</button>
        <button type="submit" class="btn btn--primary">${t('settings.createMember')}</button>
      </div>
    </form>`;
}

/**
 * Keeps password and SSO of the new account in step (#847). A hidden required field would stop the
 * form without a word. And without a password the e-mail is the only way the first sign-in over SSO
 * finds the account, unless the admin binds it to a user of Home Assistant at once.
 */
function syncSsoOnly(panel: HTMLElement) {
  const on = input(panel, 'new-member-sso-only')?.checked === true;
  const password = input(panel, 'new-member-password')!;
  panel.querySelector<HTMLElement>('#new-member-password-group')!.hidden = on;
  password.required = !on;
  if (on) password.value = '';
  input(panel, 'new-member-email')!.required = on && !text(panel, 'new-member-ha-user-id');
}

export function openAddMemberDialog({ users, renderMembers }: Household) {
  const dialog: DialogHandle = openModal({
    title: t('settings.newMemberTitle'),
    size: 'md',
    mount: (body: HTMLElement) => draw(body, addForm()),
    onSave(panel: HTMLElement) {
      wireColorPicker(panel);
      input(panel, 'new-member-sso-only')?.addEventListener('change', () => syncSsoOnly(panel));
      input(panel, 'new-member-ha-user-id')?.addEventListener('input', () => syncSsoOnly(panel));
      syncSsoOnly(panel);
      bindChildStartHint(panel, 'new-family-role', 'new-member-child-hint');
      panel.querySelector('#cancel-add-member')!.addEventListener('click', () => dialog.close());

      const form = panel.querySelector<HTMLFormElement>('#add-member-form')!;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (reportFieldErrors(constraintErrors(form))) return;
        const error = panel.querySelector<HTMLElement>('#member-error');
        clearError(error);
        const birthDate = input(panel, 'new-member-birth-date')?.value || '';
        if (!isDateInputValid(birthDate)) {
          showError(error, t('settings.memberBirthDateInvalid'));
          return;
        }
        const haUserId = text(panel, 'new-member-ha-user-id');
        const submit = submitOf(panel);
        submit.disabled = true;
        try {
          const res = await auth.createUser({
            username: text(panel, 'new-username'),
            display_name: text(panel, 'new-display-name'),
            // The server refuses both at once: it cannot guess which one was meant.
            ...(input(panel, 'new-member-sso-only')?.checked ? { sso_only: true } : { password: input(panel, 'new-member-password')!.value }),
            avatar_color: input(panel, 'new-avatar-color')!.value,
            family_role: input(panel, 'new-family-role')!.value,
            system_admin: input(panel, 'new-system-admin')!.checked,
            phone: text(panel, 'new-member-phone') || null,
            email: text(panel, 'new-member-email') || null,
            birth_date: parseDateInput(birthDate) || null,
            ...(haUserId ? { homeassistant_user_id: haUserId } : {}),
          });
          users.push(res.user);
          renderMembers();
          // Closes this dialog and no other that opened meanwhile (#1997); the focus goes back to
          // the button under the list.
          dialog.close({ force: true });
          showToast(t('settings.memberAddedToast', { name: res.user.display_name }), 'success');
        } catch (err) {
          showError(error, errorSentence(err));
        } finally {
          submit.disabled = false;
        }
      });
    },
  });
}

// ------------------------------------------------------------------ editing

/**
 * Who cares for a person (#584), and until when (#1762). `null` means "cannot be told" and is not "nobody": the dialog then
 * leaves the field out and does not touch what is stored. An empty field would take the care away
 * without a word.
 */
async function loadCare(memberId: number): Promise<Care | null> {
  try {
    const res = await api.get('/health/caregivers');
    const ends = (res?.ends ?? []) as { subject_id: number; caregiver_id: number; ends_at: string; ended: boolean }[];
    return {
      ids: res?.data?.[memberId] ?? [],
      ends: new Map(ends.filter((end) => end.subject_id === memberId).map((end) => [end.caregiver_id, end])),
    };
  } catch {
    return null;
  }
}

function editForm(member: FamilyMember, users: FamilyMember[], care: Care | null): Markup {
  const others = users.filter((u) => u.id !== member.id);
  return html`
    <form id="edit-member-form" class="settings-form" novalidate>
      <div class="settings-profile-editor">
        ${avatarEditor(member)}
        <div class="settings-profile-editor__fields">
          <div class="form-group">
            <label class="form-label" for="edit-member-username">${t('settings.usernameLabel')}${foreign(REQUIRED_MARK)}</label>
            <input class="form-input" type="text" id="edit-member-username" ${fieldDefault(member.username ?? '')} required autocomplete="off">
          </div>
          <div class="form-group">
            <label class="form-label" for="edit-member-display-name">${t('settings.displayNameLabel')}${foreign(REQUIRED_MARK)}</label>
            <input class="form-input" type="text" id="edit-member-display-name" ${fieldDefault(member.display_name)} required maxlength="128">
          </div>
          <div class="form-group">
            <span class="form-label" id="edit-member-avatar-color-label">${t('settings.colorLabel')}</span>
            ${foreign(colorPickerHtml({ id: 'edit-member-avatar-color', value: member.avatar_color || USER_COLOR_DEFAULT, labelledBy: 'edit-member-avatar-color-label' }))}
          </div>
        </div>
      </div>
      ${care === null ? nothing : html`
      <div class="settings-member-caregivers">
        ${foreign(renderUserMultiSelect(others, care.ids, 'member_caregivers', 'settings.healthCaregiversLabel'))}
        <p class="form-hint">${t('settings.healthCaregiversHint')}</p>
        ${careEndFields(others, care)}
      </div>`}
      <div class="form-rows">
        ${formRowTemplate({
          label: t('settings.familyRoleLabel'), labelFor: 'edit-member-family-role',
          control: html`<select class="form-input" id="edit-member-family-role">${familyRoleOptions(member.family_role)}</select>`,
        })}
        ${phoneRow('edit-member-phone', member.phone ?? '')}
        ${emailRow('edit-member-email', member.email ?? '')}
        ${formRowTemplate({
          label: t('settings.memberBirthDateLabel'), labelFor: 'edit-member-birth-date', labelId: 'edit-member-birth-date-label',
          description: t('settings.memberContactBirthdayHint'),
          // As in the editor of a birthday (#2095).
          control: foreign(birthDateControlHtml({
            id: 'edit-member-birth-date', value: member.birth_date || '', yearUnknown: member.birth_year_unknown,
          })),
        })}
        ${server.sso ? switchRow({
          id: 'edit-member-sso-only', label: t('settings.memberSsoOnlyLabel'),
          hint: t('settings.memberSsoOnlyEditHint'), checked: member.sso_only === true,
        }) : nothing}
        ${homeAssistantRow('edit-member-ha-user-id', member.homeassistant_user_id ?? '')}
        ${formRowTemplate({
          label: t('settings.resetPasswordLabel'), labelFor: 'edit-member-password', field: true,
          id: 'edit-member-password-group',
          description: t('settings.resetPasswordHint'), descriptionId: 'edit-member-password-hint',
          control: html`<input class="form-input" type="password" id="edit-member-password" minlength="8" autocomplete="new-password" aria-describedby="edit-member-password-hint" placeholder="${t('settings.resetPasswordPlaceholder')}">`,
        })}
        ${switchRow({
          id: 'edit-member-system-admin', label: t('settings.systemAdminLabel'),
          hint: t('settings.systemAdminHint'), checked: member.role === 'admin',
        })}
      </div>
      <div id="edit-member-error" class="form-error" role="alert" hidden></div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" id="edit-member-cancel">${t('common.cancel')}</button>
        <button type="submit" class="btn btn--primary">${t('settings.saveMember')}</button>
      </div>
    </form>
  `;
}

/**
 * The switch leads the password field both ways (#847): on hides it, off makes it required, but only
 * if the account has none right now. Else touching the switch twice would ask for a new password.
 */
function wireSsoOnly(panel: HTMLElement, member: FamilyMember) {
  const toggle = input(panel, 'edit-member-sso-only');
  const password = input(panel, 'edit-member-password')!;
  const sync = () => {
    const on = toggle?.checked === true;
    panel.querySelector<HTMLElement>('#edit-member-password-group')!.hidden = on;
    password.required = !on && member.sso_only === true;
    if (on) password.value = '';
  };
  toggle?.addEventListener('change', sync);
  sync();
}

export async function openEditMemberDialog(member: FamilyMember, { users, currentUser, renderMembers }: Household) {
  // If the caregivers arrive only after another dialog has opened or the page was left, this one
  // does not open any more (#1997).
  const wish = beginModalOpen();
  const care = await loadCare(member.id);
  if (wish.aborted) return;

  let avatarData = member.avatar_data ?? null;
  const dialog: DialogHandle = openModal({
    title: t('settings.editMemberTitle'),
    size: 'md',
    mount: (body: HTMLElement) => draw(body, editForm(member, users, care)),
    onSave(panel: HTMLElement) {
      const error = panel.querySelector<HTMLElement>('#edit-member-error');
      wireColorPicker(panel);
      bindAvatarEditor(panel, {
        described: () => ({
          display_name: input(panel, 'edit-member-display-name')?.value || member.display_name,
          avatar_color: input(panel, 'edit-member-avatar-color')?.value || member.avatar_color,
        }),
        onChange: (next) => { avatarData = next; },
        onProblem: (sentence) => { if (sentence) showError(error, sentence); else clearError(error); },
      });
      if (care !== null) {
        bindUserMultiSelect(panel, 'member_caregivers');
        bindCareEndFields(panel);
      }
      const birthDate = wireBirthDateField(panel, 'edit-member-birth-date');
      wireSsoOnly(panel, member);
      panel.querySelector('#edit-member-cancel')!.addEventListener('click', () => dialog.close());

      const form = panel.querySelector<HTMLFormElement>('#edit-member-form')!;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (reportFieldErrors(constraintErrors(form))) return;
        clearError(error);
        const birth = birthDate.read();
        if (birth.yearUnknown && !birth.complete) {
          showError(error, t('birthdays.yearlessIncomplete'));
          return;
        }
        if (!isDateInputValid(birth.raw)) {
          showError(error, t('settings.memberBirthDateInvalid'));
          return;
        }
        let careBody: CareBody | null = null;
        if (care !== null) {
          const change = careChange(care, getSelectedUserIds(panel, 'member_caregivers'), readCareEndFields(panel));
          if ('incomplete' in change) {
            showError(error, t('settings.healthCareEndIncomplete'));
            panel.querySelector<HTMLElement>(`#care-end-${change.incomplete}`)?.focus();
            return;
          }
          careBody = change.body;
        }
        const password = input(panel, 'edit-member-password')!.value;
        const ssoOnly = input(panel, 'edit-member-sso-only');
        const haUserId = input(panel, 'edit-member-ha-user-id')?.value.trim();
        const submit = submitOf(panel);
        const place = () => users.findIndex((u) => u.id === member.id);
        submit.disabled = true;
        try {
          const res = await auth.updateUser(member.id, {
            username: text(panel, 'edit-member-username'),
            display_name: text(panel, 'edit-member-display-name'),
            avatar_color: input(panel, 'edit-member-avatar-color')!.value,
            avatar_data: avatarData,
            family_role: input(panel, 'edit-member-family-role')!.value,
            system_admin: input(panel, 'edit-member-system-admin')!.checked,
            phone: text(panel, 'edit-member-phone') || null,
            email: text(panel, 'edit-member-email') || null,
            birth_date: (birth.yearUnknown ? birth.date : parseDateInput(birth.raw)) || null,
            birth_year_unknown: birth.yearUnknown,
            ...(password ? { password } : {}),
            ...(ssoOnly ? { sso_only: ssoOnly.checked } : {}),
            // Only a changed one: an empty field would else undo a binding the server does not show here.
            ...(haUserId !== undefined && haUserId.toLowerCase() !== (member.homeassistant_user_id || '')
              ? { homeassistant_user_id: haUserId || null } : {}),
          });
          // The care lives in the health module, not in the account (#584).
          if (careBody !== null) await api.put(`/health/caregivers/${member.id}`, careBody);
          if (place() !== -1) users[place()] = res.user;
          if (currentUser?.id === member.id) Object.assign(currentUser, res.user);
          dialog.close({ force: true });
          showToast(t('settings.memberUpdatedToast', { name: res.user.display_name }), 'success');
          renderMembers();
        } catch (err) {
          if (!isGone(err)) {
            showError(error, errorSentence(err));
            return;
          }
          // Another admin has removed the member meanwhile (#1909): there is nothing left to save.
          if (place() !== -1) users.splice(place(), 1);
          dialog.close({ force: true });
          showToast(errorSentence(err), 'danger');
          renderMembers();
        } finally {
          submit.disabled = false;
        }
      });
    },
  });
}
