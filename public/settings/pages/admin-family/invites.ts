/**
 * Module: family sheet, invitations
 * Purpose: the open invitations, inviting with its link and starting rights (#869), withdrawing.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /components/modal/dirty.ts, /settings/components.ts,
 *          /utils/lit-draw.ts, /utils/row-action.ts, ./common.ts.
 */
import { html } from 'lit-html';
import { api, auth } from '/api.js';
import { t } from '/i18n.js';
import {
  confirmModal,
  openModal,
  type DialogHandle,
} from '/components/modal/index.ts';
import { constraintErrors, reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { refreshDirtySnapshot } from '/components/modal/dirty.ts';
import { createRetryState, formRowTemplate } from '/settings/components.ts';
import { dateText } from '/utils/date-format.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { showToast } from '/utils/toast-show.ts';
import type { FamilyInvite, RoleProfile } from '/settings/family-users.ts';
import {
  bindChildStartHint, childStartHint, clearError, familyRoleLabel, familyRoleOptions, listNotice, metaLine, server, showError, switchRow,
} from './common.ts';

// ------------------------------------------------------------------ the list

export function inviteRow(invite: FamilyInvite) {
  // An invitation needs neither a name nor an address: without both it is an "open invitation", and
  // the role stands in the meta line as for every member (R24, G6 P2-1).
  const title = invite.display_name || invite.username || invite.email || t('settings.invites.untitled');
  return html`
    <li class="settings-member" data-invite-id="${invite.id}">
      <div class="settings-member__info">
        <span class="settings-member__name">${title}</span>
        ${metaLine([
          invite.username && invite.username !== title && `@${invite.username}`,
          familyRoleLabel(invite.family_role),
          invite.role === 'admin' && t('settings.systemAdminBadge'),
        ])}
        ${metaLine([t('settings.invites.expires', { date: dateText(invite.expires_at) })])}
      </div>
      ${foreign(rowMenuHtml({
        // D10 (#2152): withdrawing destroys too and stands behind "More".
        id: `settings-invite-menu-${invite.id}`,
        label: t('common.moreActionsNamed', { name: title }),
        items: [{
          action: 'revoke-invite',
          icon: 'trash-2',
          danger: true,
          label: t('settings.invites.revoke'),
          attrs: { 'data-revoke-invite': invite.id, 'data-name': title },
        }],
      }))}
    </li>
  `;
}

/** The invitations of one drawn sheet. */
interface Invitations { list: HTMLElement; invites: FamilyInvite[] }

function renderInvites(state: Invitations) {
  draw(state.list, state.invites.length ? html`${state.invites.map(inviteRow)}` : listNotice(t('settings.invites.empty')));
  installPopoverMenus(state.list);
  state.list.querySelectorAll<HTMLElement>('[data-revoke-invite]').forEach((button) => {
    button.addEventListener('click', () => revoke(Number(button.dataset.revokeInvite), state));
  });
}

async function revoke(id: number, state: Invitations) {
  if (!await confirmModal(t('settings.invites.revokeConfirm'), {
    danger: true,
    confirmLabel: t('settings.invites.revoke'),
    detail: t('settings.invites.revokeConfirmDetail'),
  })) return;
  try {
    await auth.revokeInvite(id);
    state.invites = state.invites.filter((invite) => invite.id !== id);
    renderInvites(state);
    refocusAfterRender();
    showToast(t('settings.invites.revoked'), 'default');
  } catch (err) {
    showToast(errorSentence(err), 'danger');
  }
}

export async function loadInvites(container: HTMLElement): Promise<void> {
  const list = container.querySelector<HTMLElement>('#invites-list')!;
  let invites: FamilyInvite[];
  try {
    invites = (await auth.getInvites()).data?.invites ?? [];
  } catch (err) {
    draw(list, listNotice(createRetryState({
      message: loadErrorSentence(err) ?? t('common.errorGeneric'),
      onRetry: () => loadInvites(container),
    })));
    return;
  }
  const state = { list, invites };
  renderInvites(state);
  const add = container.querySelector<HTMLButtonElement>('#add-invite-btn')!;
  add.hidden = false;
  add.addEventListener('click', () => openInviteDialog(state));
}

// ------------------------------------------------------------------ the starting rights in words

/** The name of a module of the rights, else its key. */
function moduleLabel(key: string) {
  const found = server.catalog?.modules?.find((module) => module.key === key);
  return found ? t(found.labelKey) : key;
}

/** `text`, followed by what the template makes of fasting. */
function withFasting(sentence: string, profile: RoleProfile | null, moduleBlocked: boolean) {
  const item = server.catalog?.capabilities?.find((entry) => entry.key === 'health_use_fasting');
  if (!item) return sentence;
  const access = moduleBlocked ? 'none' : (profile?.capabilities?.[item.key] ?? item.default ?? server.catalog?.defaults?.capability ?? 'none');
  return `${sentence} · ${t(item.labelKey)}: ${t(access === 'allow' ? 'settings.permCapabilityAllowed' : 'settings.permCapabilityBlocked')}`;
}

/*
 * For a child both sentences name only what the template blocks and point to the starting rights
 * above (R23): "sees every module" stood two lines under "starts without budget".
 */
function restrictedHint(child: boolean) {
  const names = (server.catalog?.invitePresets?.restrictedModules ?? []).map(moduleLabel);
  const base = names.length
    ? t('settings.invites.presetHintRestricted', { modules: names.join(', ') })
    : t('settings.invites.presetHintUnavailable');
  return child ? `${base} ${t('settings.invites.presetHintChildExtra')}` : withFasting(base, null, true);
}

function roleHint(familyRole: string, profile: RoleProfile | null | undefined) {
  // No profile to be had does not mean there is none: a claim would be worse than saying so.
  if (!profile) return t('settings.invites.presetHintUnavailable');
  const role = familyRoleLabel(familyRole);
  const denied = Object.entries(profile.modules ?? {}).filter(([, access]) => access === 'none')
    .map(([key]) => moduleLabel(key)).sort((a, b) => a.localeCompare(b)).join(', ');
  const limited = denied && t('settings.invites.presetHintRoleLimited', { role, modules: denied });
  if (familyRole === 'child') {
    return limited ? `${limited} ${t('settings.invites.presetHintChildExtra')}` : t('settings.invites.presetHintRoleChild', { role });
  }
  return withFasting(limited || t('settings.invites.presetHintRoleOpen', { role }), profile, profile.modules?.health === 'none');
}

/**
 * The hint under the template says what it means RIGHT NOW. Without it "like the profile of the role"
 * would speak of something to be read only on another sheet, and nobody looks there while inviting.
 */
function wirePresetHint(panel: HTMLElement) {
  const preset = panel.querySelector<HTMLSelectElement>('#invite-permission-preset')!;
  const role = panel.querySelector<HTMLSelectElement>('#invite-family-role')!;
  const hint = panel.querySelector<HTMLElement>('#invite-preset-hint')!;
  // The profile of a role does not change while the form is open.
  const profiles = new Map<string, RoleProfile | null>();
  const update = async () => {
    const chosen = role.value;
    if (preset.value === 'restricted') {
      hint.textContent = restrictedHint(chosen === 'child');
      return;
    }
    if (!profiles.has(chosen)) {
      const profile = await api.get(`/permissions/role/${encodeURIComponent(chosen)}`).then((res: { data?: RoleProfile }) => res?.data ?? null, () => null);
      profiles.set(chosen, profile);
    }
    // Another role may have been chosen between the question and its answer.
    if (role.value !== chosen || preset.value !== 'role') return;
    hint.textContent = roleHint(chosen, profiles.get(chosen));
  };
  preset.addEventListener('change', update);
  role.addEventListener('change', update);
  update();
}

// ------------------------------------------------------------------ inviting

/**
 * THE NAME COMES FIRST and with it the focus (R24, G6 P2-1): the username is up to the invited.
 * AFTER INVITING THE LINK IS THE TASK: the foot changes from [Cancel][Invite] to [Done][Copy link],
 * else a second click made a second invitation.
 */
function inviteForm(): Markup {
  return html`
    <form id="add-invite-form" class="settings-form" novalidate>
      <div class="form-rows">
        ${formRowTemplate({
          label: t('settings.displayNameLabel'), labelFor: 'invite-display-name', field: true,
          control: html`<input class="form-input" type="text" id="invite-display-name" maxlength="128">`,
        })}
        ${formRowTemplate({
          label: t('settings.familyRoleLabel'), labelFor: 'invite-family-role',
          control: html`<select class="form-input" id="invite-family-role">${familyRoleOptions()}</select>`,
          extra: childStartHint('invite-child-hint'),
        })}
        ${formRowTemplate({
          label: t('settings.invites.presetLabel'), labelFor: 'invite-permission-preset',
          control: html`<select class="form-input" id="invite-permission-preset">
            <option value="restricted" selected>${t('settings.invites.presetRestricted')}</option>
            <option value="role">${t('settings.invites.presetRole')}</option>
          </select>`,
          extra: html`<p class="form-hint" id="invite-preset-hint"></p>`,
        })}
        ${formRowTemplate({
          label: t('settings.usernameLabel'), labelFor: 'invite-username', field: true,
          description: t('settings.invites.usernameHint'), descriptionId: 'invite-username-hint',
          control: html`<input class="form-input" type="text" id="invite-username" autocomplete="off" aria-describedby="invite-username-hint">`,
        })}
        ${formRowTemplate({
          label: t('settings.memberEmailLabel'), labelFor: 'invite-email', field: true,
          control: html`<input class="form-input" type="email" id="invite-email" autocomplete="email">`,
        })}
        ${switchRow({ id: 'invite-send-email', label: t('settings.invites.sendEmail') })}
        ${switchRow({ id: 'invite-system-admin', label: t('settings.systemAdminLabel'), hint: t('settings.systemAdminHint') })}
      </div>
      <div id="invite-error" class="form-error" role="alert" hidden></div>
    </form>
    <div id="invite-link-output" class="settings-token-output" hidden>
      <label class="form-label" for="invite-link-value">${t('settings.invites.linkTitle')}</label>
      <div class="settings-token-output__row">
        <input class="form-input" id="invite-link-value" type="text" readonly>
      </div>
      <p class="form-hint">${t('settings.invites.linkOnce')}</p>
      <p class="form-hint" id="invite-email-note" hidden></p>
      <p class="form-hint" id="invite-copy-status" role="status"></p>
    </div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <button type="button" class="btn btn--secondary" id="cancel-add-invite">${t('settings.cancelAddMember')}</button>
      <button type="submit" class="btn btn--primary" form="add-invite-form">${t('settings.invites.submit')}</button>
      <button type="button" class="btn btn--secondary" id="invite-done" hidden>${t('settings.invites.done')}</button>
      <button type="button" class="btn btn--primary" id="invite-link-copy" hidden>
        <i data-lucide="copy" class="icon-sm" aria-hidden="true"></i>
        ${t('settings.invites.copy')}
      </button>
    </div>`;
}

/**
 * Copies the link and says honestly whether it worked. Without HTTPS there is no
 * `navigator.clipboard`, the normal case of an instance at home: then the selected field and
 * `execCommand` are the way.
 */
async function copyLink(field: HTMLInputElement) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(field.value);
      return true;
    } catch { /* on to the selection */ }
  }
  try {
    field.focus();
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

function openInviteDialog(state: Invitations) {
  const dialog: DialogHandle = openModal({
    title: t('settings.invites.submit'),
    size: 'md',
    mount: (body: HTMLElement) => draw(body, inviteForm()),
    onSave(panel: HTMLElement) {
      const part = <T extends HTMLElement = HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
      const form = part<HTMLFormElement>('#add-invite-form');
      const link = part<HTMLInputElement>('#invite-link-value');
      const error = part('#invite-error');
      const value = (id: string) => part<HTMLInputElement>(`#${id}`).value.trim();
      const on = (id: string) => part<HTMLInputElement>(`#${id}`).checked;

      wirePresetHint(panel);
      bindChildStartHint(panel, 'invite-family-role', 'invite-child-hint');
      part('#cancel-add-invite').addEventListener('click', () => dialog.close());
      // Shown once the invitation is stored: nothing to discard, also when the answer came under a question.
      part('#invite-done').addEventListener('click', () => dialog.close({ force: true }));
      part('#invite-link-copy').addEventListener('click', async () => {
        // The answer stands at the link, not as a toast over the dialog.
        part('#invite-copy-status').textContent = await copyLink(link) ? t('settings.invites.copied') : t('settings.invites.copyFailed');
      });

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        clearError(error);
        if (reportFieldErrors(constraintErrors(form))) return;
        const sendEmail = on('invite-send-email');
        const submit = part<HTMLButtonElement>('[type=submit]');
        submit.disabled = true;
        try {
          const { data } = await auth.createInvite({
            username: value('invite-username'),
            display_name: value('invite-display-name'),
            email: value('invite-email'),
            family_role: value('invite-family-role'),
            permission_preset: value('invite-permission-preset'),
            system_admin: on('invite-system-admin'),
            send_email: sendEmail,
          });
          state.invites.unshift(data.invite);
          renderInvites(state);
          // The token comes in this one answer only, so the dialog stays: closing would take the
          // link away in the moment it is made. No toast, the link is the message.
          link.value = `${window.location.origin}/join?token=${encodeURIComponent(data.token)}`;
          part('#invite-link-output').hidden = false;
          const note = part('#invite-email-note');
          note.hidden = !sendEmail;
          if (sendEmail) note.textContent = data.email_sent ? t('settings.invites.emailSent') : t('settings.invites.emailNotSent');
          form.hidden = true;
          for (const id of ['#cancel-add-invite', '[type=submit]']) part(id).hidden = true;
          for (const id of ['#invite-done', '#invite-link-copy']) part(id).hidden = false;
          // What was entered is stored: closing has nothing to throw away and does not ask.
          if (dialog.isOpen()) refreshDirtySnapshot();
          link.focus();
          link.select();
        } catch (err) {
          showError(error, errorSentence(err));
        } finally {
          submit.disabled = false;
        }
      });
    },
  });
}
