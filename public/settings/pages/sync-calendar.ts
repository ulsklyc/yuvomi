/**
 * Module: Settings > Kalender-Synchronisation (phase 4, R2)
 * Purpose: the sheet and its order: a warning per refused sign-in, CalDAV accounts, the other providers behind one line, the way
 *          back from OAuth, and the default people for appointments that are already there.
 *          Each part draws itself: public/settings/pages/sync-calendar/.
 * Dependencies: lit-html, /api.js, /settings/components.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, type Markup } from '/utils/lit-draw.ts';
import { hintFoldMarkup } from '/utils/fold-markup.ts';
import { createDisclosure } from '/settings/components.ts';
import { appleProvider, APPLE_PROVIDER_ID } from './sync-calendar/apple.ts';
import { bindDefaultAssigneeBackfill } from './sync-calendar/backfill.ts';
import { loadCalDAVAccounts, openAccountDialog } from './sync-calendar/caldav.ts';
import { isAdmin, type User } from './sync-calendar/common.ts';
import { googleProvider, GOOGLE_PROVIDER_ID, type GoogleStatus } from './sync-calendar/google.ts';
import { copyFieldValue, googleAcceptsRedirect } from './sync-calendar/google-setup.ts';
import { outlookProvider, OUTLOOK_PROVIDER_ID } from './sync-calendar/outlook.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';

const MORE_PROVIDERS_ID = 'sync-more-providers';

function renderPage(container: HTMLElement, user: User) {
  const admin = isAdmin(user);
  draw(container, html`
    <div id="sync-calendar-banner"></div>

    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.caldavTitle')}</h2>
      <div class="settings-card">
        <p class="settings-card-description">${t('settings.caldavDescription')}</p>
        <div id="caldav-accounts" class="settings-sync-accounts"></div>
        ${admin ? html`
          <div class="settings-form-actions">
            <button type="button" class="btn btn--primary" id="caldav-add-account-btn"
              @click=${() => openAccountDialog(container, user)}>
              ${t('settings.caldavAddAccount')}
            </button>
          </div>
        ` : nothing}
      </div>
    </section>

    <section class="settings-section">
      <div id="sync-more-providers-container"></div>
    </section>

    ${admin ? html`
      <section class="settings-section">
        <h2 class="settings-section__title">${t('settings.sync.backfillTitle')}</h2>
        <div class="settings-card">
          ${hintFoldMarkup({ lead: t('settings.sync.backfillDescription'), more: html`<p>${t('settings.sync.backfillDescriptionMore')}</p>` })}
          <div class="settings-form-actions">
            <button type="button" class="btn btn--secondary" id="sync-default-assignee-backfill-btn">
              ${t('settings.sync.backfillAction')}
            </button>
          </div>
        </div>
      </section>
    ` : nothing}
  `);
}

async function renderMoreProviders(container: HTMLElement, user: User) {
  const host = container.querySelector('#sync-more-providers-container');
  if (!host) return;

  // Independent of each other: one that does not answer hides no other.
  const [google, apple, outlook] = (await Promise.allSettled([
    api.get('/calendar/google/status'),
    api.get('/calendar/apple/status'),
    api.get('/calendar/outlook/status'),
  ])).map((answer) => (answer.status === 'fulfilled' ? answer.value : null));

  const admin = isAdmin(user);
  const googleNotice = (status: GoogleStatus) => reauthBanner(t('settings.googleCalendar'), admin, status.configured,
    html`<a class="btn btn--primary btn--sm" href="/api/v1/calendar/google/auth">${t('settings.outlookReconnect')}</a>`);

  const [providers] = elementsOf(html`<div class="settings-providers"
    >${googleProvider(google, user, (status) => drawReauthBanners(container, [googleNotice(status)]))}${outlookProvider(outlook?.data, user)}${appleProvider(apple, user)}</div>`);
  drawReauthBanners(container, [
    google?.connected && google.needsReauth && googleNotice(google),
    outlook?.data?.accounts?.some((account: { needsReauth?: boolean }) => account.needsReauth)
      && reauthBanner(t('settings.outlookCalendar'), admin, outlook.data.configured,
        html`<a class="btn btn--primary btn--sm" href="/api/v1/calendar/outlook/auth">${t('settings.outlookReconnect')}</a>`),
  ]);

  host.replaceChildren(createDisclosure({
    id: MORE_PROVIDERS_ID,
    summary: t('settings.moreProviders'),
    expanded: false,
    content: providers,
  }));
}

/**
 * A refused sign-in stands at the top of the sheet, not only on its card behind "More providers" (#3663).
 * Without the credentials in the environment the way to the provider ends on a 503, so the notice
 * says what is missing instead of linking there (#4115).
 */
function reauthBanner(name: string, admin: boolean, configured: boolean | undefined, reconnect: Markup): Markup {
  const next = configured ? reconnect : html`<p>${t('settings.notConfigured')}</p>`;
  return html`<div class="settings-banner settings-banner--error" role="alert"
    ><p>${name}: ${t('settings.outlookReauthRequired')}</p>${admin ? next : nothing}</div>`;
}

function drawReauthBanners(container: HTMLElement, banners: unknown[]) {
  container.querySelector('#sync-calendar-banner')?.before(...elementsOf(html`${banners.filter(Boolean)}`));
}

// --------------------------------------------------------------------------
// OAuth callback banner
// --------------------------------------------------------------------------

/** What the banner says per provider; an unknown one speaks like Apple, as before. */
const CALLBACK = {
  google: { panel: GOOGLE_PROVIDER_ID, ok: 'settings.syncSuccessGoogle', failed: 'settings.syncErrorGoogle' },
  outlook: { panel: OUTLOOK_PROVIDER_ID, ok: 'settings.syncSuccessOutlook', failed: 'settings.syncErrorOutlook' },
  apple: { panel: APPLE_PROVIDER_ID, ok: 'settings.syncSuccessApple', failed: 'settings.syncErrorApple' },
};

function expandMoreProviders(container: HTMLElement, providerPanelId: string) {
  const trigger = container.querySelector<HTMLElement>(`#${MORE_PROVIDERS_ID}-trigger`);
  const panel = container.querySelector<HTMLElement>(`#${MORE_PROVIDERS_ID}-panel`);
  if (trigger && panel) {
    trigger.setAttribute('aria-expanded', 'true');
    panel.hidden = false;
    trigger.focus({ preventScroll: true });
  }
  container.querySelector(`#${providerPanelId}-panel`)?.scrollIntoView({ block: 'nearest' });
}

function handleOAuthCallback(container: HTMLElement, query: string | URLSearchParams | null | undefined) {
  const params = query instanceof URLSearchParams
    ? query
    : new URLSearchParams(query || '');
  const syncOk = params.get('sync_ok');
  const provider = syncOk || params.get('sync_error');
  if (!provider) return;

  const banner = container.querySelector('#sync-calendar-banner');
  if (banner) {
    const known = Object.hasOwn(CALLBACK, provider) ? CALLBACK[provider as keyof typeof CALLBACK] : null;
    const words = known ?? CALLBACK.apple;
    draw(banner, syncOk
      ? html`<div class="settings-banner settings-banner--success" role="status">${t(words.ok)}</div>`
      : html`<div class="settings-banner settings-banner--error" role="alert">${t(words.failed)}</div>`);
    expandMoreProviders(container, (known ?? CALLBACK.google).panel);
  }

  // Strip only the OAuth callback parameters, keep everything else.
  try {
    const url = new URL(location.href);
    url.searchParams.delete('sync_ok');
    url.searchParams.delete('sync_error');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  } catch {
    // location parsing can fail in restricted contexts; ignore.
  }
}

export async function render(container: HTMLElement, { user, query }: SettingsRenderParams = {}) {
  renderPage(container, user);
  bindDefaultAssigneeBackfill(container);

  await loadCalDAVAccounts(container, user);
  await renderMoreProviders(container, user);

  handleOAuthCallback(container, query);
}

// #2221: welche Rueckrufadresse Google annimmt, und was Kopieren meldet.
export const __test = { googleAcceptsRedirect, copyFieldValue };
