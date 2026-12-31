/**
 * Module: the consent page as templates (#4196)
 * Purpose: who asks, what is shared, what that means, and the two answers.
 * Dependencies: lit-html, /i18n.js, /utils/lit-draw.ts, /pages/connect/model.ts
 *
 * THE ADDRESS LEADS, NOT THE NAME. Any app may call itself "Claude" or
 * "Yuvomi", so the headline of an app that describes itself is the host of that
 * description, which nobody can claim for somebody else; the name follows as
 * what the app says about itself. An app an administrator registered is named.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import type { Markup } from '/utils/lit-draw.ts';
import { grantableModules, leadName, levelsFor, outOfReach } from '/pages/connect/model.ts';
import type { ConnectRequest } from '/pages/connect/model.ts';

const LEVELS: Record<string, string> = {
  none: 'settings.permAccessNone',
  read: 'settings.apiTokenScopeRead',
  write: 'aiConnect.levelWrite',
};
/** What belongs to a module without its name saying so (server/scopes.js). */
const ALSO: Record<string, string> = { calendar: 'aiConnect.calendarHint', meals: 'aiConnect.mealsHint' };

const moduleLabel = (key: string) => t(`settings.apiTokenScopeModules.${key}`);

const fact = (label: string, value: unknown, hint: string | null = null) => html`
  <div class="connect-fact">
    <dt class="connect-fact__label">${label}</dt>
    <dd class="connect-fact__value">${value}${hint ? html`<p class="form-hint">${hint}</p>` : nothing}</dd>
  </div>`;

function whoAsks(request: ConnectRequest): Markup {
  const { app, loopback, redirect_host: target } = request;
  const other = app.host !== null && !loopback && target !== app.host;
  return html`
    <section class="card card--padded connect-card" aria-labelledby="connect-who">
      <h2 class="u-section-title connect-who" id="connect-who">${t('aiConnect.heading', { app: leadName(request) })}</h2>
      <dl class="connect-facts">
        ${app.host === null
          ? fact(t('aiConnect.nameLabel'), html`<bdi>${app.name}</bdi>`, t('aiConnect.registeredHint'))
          : fact(t('aiConnect.selfNameLabel'), html`<bdi>${app.name}</bdi>`, t('aiConnect.selfNameHint'))}
        ${loopback
          ? fact(t('aiConnect.targetLabel'), t('aiConnect.loopbackValue', { host: target }), t('aiConnect.loopbackHint'))
          : fact(t('aiConnect.targetLabel'), html`<bdi>${target}</bdi>`, other ? t('aiConnect.targetDiffersHint') : null)}
        ${fact(t('aiConnect.accountLabel'), html`<bdi>${request.person.name}</bdi>`)}
      </dl>
    </section>`;
}

const moduleRow = (request: ConnectRequest, key: string) => {
  const id = `connect-module-${key}`;
  const also = ALSO[key];
  return html`
    <div class="form-row">
      <div class="form-row__copy">
        <label class="form-row__label" for="${id}">${moduleLabel(key)}</label>
        ${also ? html`<p class="form-row__description" id="${id}-hint">${t(also)}</p>` : nothing}
      </div>
      <div class="form-row__control">
        <select class="form-input" id="${id}" data-module="${key}" aria-describedby=${also ? `${id}-hint` : nothing}>
          ${levelsFor(request, key).map((level) => html`<option value="${level}" ?selected=${level === 'read'}>${t(LEVELS[level])}</option>`)}
        </select>
      </div>
    </div>`;
};

const beyond = (request: ConnectRequest) => {
  const missing = outOfReach(request);
  return missing.length > 0
    ? html`<p class="form-hint">${t('aiConnect.outOfReach', { modules: missing.map(moduleLabel).join(', ') })}</p>`
    : nothing;
};

function choices(request: ConnectRequest): Markup {
  const modules = grantableModules(request);
  return html`
    <section class="card card--padded connect-card" aria-labelledby="connect-share">
      <h2 class="u-section-title" id="connect-share">${t('aiConnect.shareTitle')}</h2>
      <div class="form-rows">${modules.map((key) => moduleRow(request, key))}</div>
      ${modules.some((key) => request.grantable[key] === 'write') ? html`<p class="form-hint">${t('aiConnect.writeHint')}</p>` : nothing}
      ${beyond(request)}
    </section>
    <section class="card card--padded connect-card" aria-labelledby="connect-know">
      <h2 class="u-section-title" id="connect-know">${t('aiConnect.knowTitle')}</h2>
      <ul class="connect-notes">
        ${['knowProvider', 'knowText', 'knowHousehold', 'knowEnd'].map((key) => html`<li>${t(`aiConnect.${key}`)}</li>`)}
      </ul>
    </section>`;
}

/** Nothing to give: refusing is the way back to the app, and it is the only button. */
const nothingToGive = (request: ConnectRequest): Markup => html`
  <section class="card card--padded connect-card" aria-labelledby="connect-share">
    <h2 class="u-section-title" id="connect-share">${t('aiConnect.nothingTitle')}</h2>
    <p>${t('aiConnect.nothingText')}</p>
    ${beyond(request)}
  </section>`;

export function requestTemplate(request: ConnectRequest): Markup {
  const some = grantableModules(request).length > 0;
  return html`
    <form class="connect-form page-measure" id="connect-form" novalidate>
      ${whoAsks(request)}
      ${some ? choices(request) : nothingToGive(request)}
      <div id="connect-error" class="form-error" role="alert" tabindex="-1" hidden></div>
      <div class="connect-actions">
        <p class="form-hint connect-actions__hint" id="connect-choose" role="status"></p>
        <button type="button" class="btn btn--secondary" id="connect-refuse">${t('aiConnect.refuse')}</button>
        ${some ? html`<button type="submit" class="btn btn--primary" id="connect-approve" aria-describedby="connect-choose">${t('aiConnect.approve')}</button>` : nothing}
      </div>
    </form>`;
}

export const loadingTemplate = (): Markup => html`<p class="form-hint" role="status">${t('common.loading')}</p>`;
