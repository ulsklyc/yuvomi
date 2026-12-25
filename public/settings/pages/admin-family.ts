/**
 * Module: Settings, household: family and roles
 * Purpose: the sheet /settings/admin/family. This file draws the page and loads its cards; the rest
 *          stands in admin-family/: members.ts (list), order.ts (order of the household),
 *          member-dialogs.ts (add, edit), avatar.ts, invites.ts, two-factor.ts, common.ts.
 * Dependencies: lit-html, /api.js, /settings/components.ts, /utils/lit-draw.ts.
 */
import { html } from 'lit-html';
import { api, auth } from '/api.js';
import { t } from '/i18n.js';
import { createRetryState } from '/settings/components.ts';
import { loadErrorSentence } from '/utils/friendly-error.ts';
import { draw } from '/utils/lit-draw.ts';
import type { FamilyMember } from '/settings/family-users.ts';
import type { SettingsRenderParams, SettingsUser } from '/settings/registry.ts';
import { listNotice, server, type Household } from './admin-family/common.ts';
import { loadInvites } from './admin-family/invites.ts';
import { openAddMemberDialog } from './admin-family/member-dialogs.ts';
import { renderMemberList } from './admin-family/members.ts';
import { wireOrderKeys } from './admin-family/order.ts';
import { loadTwoFactor, twoFactorCard } from './admin-family/two-factor.ts';

/**
 * EVERY CARD HAS ITS WAY (R20, A3 P3): the members adding directly (quiet), the invitations inviting
 * (filled, the more frequent way - the invited choose their password themselves). Both buttons show
 * once their list is known.
 */
function page() {
  return html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.sectionFamily')}</h2>
      <div class="settings-card" id="members-card">
        <ul class="settings-members row-divided" id="members-list"></ul>
        <p class="form-hint" id="members-order-hint" hidden>${t('settings.memberOrderHint')}</p>
        <div class="sr-only" role="status" aria-live="polite" id="members-order-announce"></div>
        <div class="settings-member-actions">
          <button class="btn btn--secondary settings-add-btn" id="add-member-btn" hidden><i data-lucide="user-plus" aria-hidden="true"></i>${t('settings.addMember')}</button>
        </div>
      </div>

      <div class="settings-card" id="invites-card">
        <h3 class="settings-card__title">${t('settings.invites.title')}</h3>
        <p class="form-hint">${t('settings.invites.intro')}</p>
        <ul class="settings-members row-divided" id="invites-list"></ul>
        <div class="settings-member-actions">
          <button class="btn btn--primary settings-add-btn" id="add-invite-btn" hidden><i data-lucide="mail-plus" aria-hidden="true"></i>${t('settings.invites.add')}</button>
        </div>
      </div>

      ${twoFactorCard()}
    </section>
  `;
}

async function loadMembers(container: HTMLElement, currentUser: SettingsUser): Promise<void> {
  let users: FamilyMember[];
  try {
    users = (await auth.getUsers()).data ?? [];
  } catch (err) {
    draw(container.querySelector('#members-list')!, listNotice(createRetryState({
      message: loadErrorSentence(err) ?? t('common.errorGeneric'),
      onRetry: () => loadMembers(container, currentUser),
    })));
    return;
  }

  const house: Household = { container, currentUser, users, renderMembers: (focusId) => renderMemberList(house, focusId) };
  renderMemberList(house);
  wireOrderKeys(house);
  const add = container.querySelector<HTMLButtonElement>('#add-member-btn')!;
  add.hidden = false;
  add.addEventListener('click', () => openAddMemberDialog(house));
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams = {}) {
  // Neither question may cost the sheet: without an answer about SSO a password stays required,
  // without the catalogue the starting rights have no names (./admin-family/common.ts).
  const [sso, catalog] = [await api.get('/auth/oidc/config').catch(() => null), await api.get('/permissions/catalog').catch(() => null)];
  server.sso = sso?.enabled === true;
  server.homeAssistant = server.sso && sso.provider === 'homeassistant';
  server.catalog = catalog?.data ?? null;

  draw(container, page());
  await loadMembers(container, user || {});
  await loadTwoFactor(container);
  await loadInvites(container);
}
