/**
 * Module: family sheet, two-factor sign-in for the household (#672)
 * Purpose: who has the second factor, and whether the household asks for it.
 * Dependencies: lit-html, /api.js, /settings/components.ts, /utils/lit-draw.ts, ./common.ts.
 */
import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { settingSwitchRowTemplate } from '/settings/components.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { draw } from '/utils/lit-draw.ts';
import type { TwoFactorOverview } from '/settings/family-users.ts';
import { clearError, showError } from './common.ts';

/** The switch and, as the second row of the same carrier, whom it meets: only both make the decision (R17, E9). */
export function twoFactorCard() {
  return html`
    <div id="two-factor-household-card">
      <h3 class="settings-card__title settings-group__title">${t('settings.twoFactorTitle')}</h3>
      <div class="row-carrier settings-group">
        ${settingSwitchRowTemplate({
          label: t('settings.twoFactorRequireLabel'),
          description: t('settings.twoFactorHouseholdHint'),
          descriptionId: 'two-factor-household-hint',
          extra: html`<div id="two-factor-household-error" class="form-error" role="alert" hidden></div>`,
          attrs: { id: 'two-factor-require' },
          disabled: true,
        })}
        <div class="settings-setting-row settings-setting-row--stacked settings-2fa__row">
          <ul class="settings-setting-row__control settings-2fa__members" id="two-factor-members"></ul>
        </div>
      </div>
    </div>
  `;
}

/**
 * Fills the card. It locks nobody out: asking for the second factor forbids switching it off and
 * shows everyone without it a hint in the account sheet.
 */
export async function loadTwoFactor(container: HTMLElement) {
  const card = container.querySelector<HTMLElement>('#two-factor-household-card')!;
  const toggle = card.querySelector<HTMLInputElement>('#two-factor-require')!;
  const error = card.querySelector<HTMLElement>('#two-factor-household-error');

  let overview: TwoFactorOverview;
  try {
    overview = await api.get('/auth/2fa/overview');
  } catch {
    // A switch whose state nobody knows is not offered.
    card.remove();
    return;
  }

  toggle.checked = overview.required === true;
  toggle.disabled = false;
  draw(card.querySelector('#two-factor-members')!, html`${overview.data.map(({ enabled, display_name: name }) => html`
    <li class="settings-2fa__member">
      <i data-lucide="${enabled ? 'shield-check' : 'shield-off'}" aria-hidden="true"
         class="settings-2fa__member-icon settings-2fa__member-icon--${enabled ? 'on' : 'off'}"></i>
      <span class="settings-2fa__member-name">${name}</span>
      <span class="settings-2fa__member-state">${enabled ? t('settings.twoFactorMemberOn') : t('settings.twoFactorMemberOff')}</span>
    </li>
  `)}`);

  toggle.addEventListener('change', async () => {
    const next = toggle.checked;
    toggle.disabled = true;
    clearError(error);
    try {
      await api.put('/auth/2fa/require', { required: next });
    } catch (err) {
      toggle.checked = !next;
      showError(error, errorSentence(err));
    } finally {
      toggle.disabled = false;
    }
  });
}
