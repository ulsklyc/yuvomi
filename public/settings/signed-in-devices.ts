/**
 * Module: Signed-in devices (refs #255)
 * Purpose: The phones with a native client that are signed in with the own account,
 *          and the code with which another one gets in without a password. A
 *          household with SSO only has no password that somebody could type into an
 *          app (docs/SPEC.md, signed-in devices).
 * Dependencies: /api.js, /i18n.js, /components/modal/index.ts, /utils/date-format.ts,
 * /utils/friendly-error.ts, /utils/html.ts.
 */

import { api } from '/api.js';
import { html } from 'lit-html';
import { draw, imageSource } from '/utils/lit-draw.ts';
import { t } from '/i18n.js';
import { confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { clockText, dateTimeText } from '/utils/date-format.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { esc } from '/utils/html.ts';
import { showToast } from '/utils/toast-show.ts';

type SignedInDevice = { id: number; name: string; platform: string; last_used_at: string | null; current?: boolean };

/** Platforms that carry a name of their own. Everything else is shown as it comes. */
const PLATFORM_LABELS: Record<string, string> = Object.freeze({ ios: 'iOS', android: 'Android' });

/**
 * For typing in groups of five, as the app shows it ("ACDEF GHJK3"). The server
 * ignores spaces; it decides the length, therefore nothing is cut off.
 */
export function groupPairingCode(code: string): string {
  return String(code || '').replace(/[\s-]/g, '').toUpperCase().match(/.{1,5}/g)?.join(' ') ?? '';
}

/**
 * Five minutes, like `DEVICE_PAIRING_CODE_TTL_MS` in the server
 * (server/services/device-pairing.js).
 */
export const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;

/**
 * When the code counts as expired here: five minutes from receipt. NOT
 * `expires_at` against this device's clock - if that runs fast, a fresh code
 * would immediately appear expired. Whether it is valid is decided anyway by the
 * server when it is redeemed; the page at most shows it for the duration of one
 * response too long.
 */
export function pairingDeadline(receivedAt: number): number {
  return receivedAt + PAIRING_CODE_TTL_MS;
}

/**
 * The devices that were added since the last list. While a code is open, the page
 * names them at once: `yuvomi://` is not exclusive, a foreign app could intercept
 * the link and redeem it itself (ADR 0001 in yuvomi-ios). A name nobody expects
 * stands out this way, as long as it can be signed out.
 */
export function newDevices<T extends { id: number }>(before: Array<{ id: number }>, after: T[]): T[] {
  const known = new Set(before.map((device) => device.id));
  return after.filter((device) => !known.has(device.id));
}

function lastUsedText(value: string | null, when: (date: Date) => string): string {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return t('settings.devicesNeverUsed');
  return `${t('settings.devicesLastUsed')}: ${when(date)}`;
}

/**
 * The rows of the list. One button per row, and it signs out: a device that no
 * longer applies is not returned by `GET /auth/devices` at all.
 * @param [options] how a point in time is written
 */
export function devicesListHtml(list: SignedInDevice[], { when = dateTimeText }: { when?: (date: Date) => string } = {}): string {
  if (!list.length) return `<li class="form-hint">${esc(t('settings.devicesEmpty'))}</li>`;
  return list.map((device) => {
    const platform = PLATFORM_LABELS[device.platform] ?? device.platform;
    const current = device.current
      ? ` <span class="settings-member__self">${esc(t('settings.devicesCurrent'))}</span>`
      : '';
    const meta = [platform, lastUsedText(device.last_used_at, when)].filter(Boolean).join(' · ');
    return `
    <li class="settings-member" data-device-id="${device.id}">
      <div class="settings-member__info">
        <span class="settings-member__name">${esc(device.name)}${current}</span>
        <span class="settings-member__meta">${esc(meta)}</span>
      </div>
      <button type="button" class="btn btn--icon btn--danger-outline" data-revoke-device="${device.id}" data-name="${esc(device.name)}" aria-label="${esc(t('settings.devicesRevokeNamed', { name: device.name }))}">
        <i data-lucide="log-out" aria-hidden="true"></i>
      </button>
    </li>`;
  }).join('');
}

/**
 * The card in the account sheet. `bindSignedInDevices()` fills the list and the
 * pairing: the page stands before `GET /auth/devices` answers, and a failure there
 * costs only this card.
 */
export function signedInDevicesCardHtml(): string {
  return `
      <div class="settings-card settings-devices" id="signed-in-devices">
        <h3 class="settings-card__title">${t('settings.devicesTitle')}</h3>
        <p class="form-hint">${t('settings.devicesHint')}</p>
        <ul class="settings-members row-divided" id="devices-list" aria-busy="true"></ul>
        <div id="devices-error" class="form-error" role="alert" hidden></div>
        <div class="settings-token-output settings-pairing" id="device-pairing" hidden>
          <div class="settings-pairing__body" id="device-pairing-body">
            <div class="settings-pairing__intro">
              <p class="settings-pairing__warning">${t('settings.devicesPairWarning')}</p>
              <p class="form-hint">${t('settings.devicesPairSteps')}</p>
            </div>
            <div class="settings-pairing__qr" id="device-pairing-qr"></div>
            <div class="settings-pairing__code-block">
              <p class="form-label" id="device-pairing-code-label">${t('settings.devicesPairCodeLabel')}</p>
              <p><code class="settings-pairing__code" id="device-pairing-code" aria-labelledby="device-pairing-code-label" dir="ltr" translate="no"></code></p>
              <p class="form-hint" id="device-pairing-expiry"></p>
              <a class="btn btn--primary" id="device-pairing-open" href="#">${t('settings.devicesPairOpenApp')}</a>
            </div>
          </div>
          <p class="form-hint settings-pairing__status" id="device-pairing-status" role="status"></p>
        </div>
        <div class="settings-form-actions">
          <button type="button" class="btn btn--secondary" id="device-pair-btn">${t('settings.devicesPair')}</button>
        </div>
      </div>`;
}

/** How often the list is checked while a code is open. */
const PAIRING_POLL_MS = 4000;

/**
 * Releases the visibility listener of the previous card. The account sheet redraws
 * itself (second factor, "Try again"), and without this every run would hold a
 * dead card including its closure.
 */
let detachPrevious: (() => void) | null = null;

/**
 * List, sign-out and pairing. Runs as long as the card is in the document: every
 * tick first checks `isConnected`; a change of sheet ends it.
 * @param container the account sheet
 */
export function bindSignedInDevices(container: HTMLElement) {
  const card = container.querySelector<HTMLElement>('#signed-in-devices');
  if (!card) return;
  const list = card.querySelector<HTMLElement>('#devices-list')!;
  const errorBox = card.querySelector<HTMLElement>('#devices-error')!;
  const panel = card.querySelector<HTMLElement>('#device-pairing')!;
  const body = card.querySelector<HTMLElement>('#device-pairing-body')!;
  const status = card.querySelector<HTMLElement>('#device-pairing-status')!;
  const pairButton = card.querySelector<HTMLButtonElement>('#device-pair-btn')!;
  // `known` counts as a comparison only once the list has loaded: before that every
  // existing device would be "just signed in".
  let known: SignedInDevice[] | null = null;
  let shown = '';
  let pairing: { deadline: number; timer: number; joined?: string } | null = null;
  let ticking = false;

  const showError = (message: string) => {
    errorBox.textContent = message;
    errorBox.hidden = false;
  };

  // Only redraw what has changed: the tick asks every four seconds, and a replaced
  // button would take the keyboard focus with it.
  const fill = (items: SignedInDevice[]) => {
    known = items;
    const next = JSON.stringify(items);
    if (next === shown) return;
    shown = next;
    list.replaceChildren();
    list.insertAdjacentHTML('beforeend', devicesListHtml(items));
    list.removeAttribute('aria-busy');
    window.lucide?.createIcons({ el: list });
  };

  const fetchDevices = async (): Promise<SignedInDevice[]> => (await api.get('/auth/devices'))?.data ?? [];

  const load = async () => {
    try {
      fill(await fetchDevices());
      errorBox.hidden = true;
    } catch {
      list.removeAttribute('aria-busy');
      showError(t('settings.devicesLoadError'));
    }
  };

  const stopPairing = () => {
    if (pairing) clearInterval(pairing.timer);
    pairing = null;
  };

  const joinedSentence = (device: SignedInDevice) => t('settings.devicesPairJoined', {
    name: device.name, platform: PLATFORM_LABELS[device.platform] ?? device.platform,
  });

  // One tick: has a device signed in, and has the code expired? A new device does
  // not prove that THIS code has been used up (it may also have signed in with a
  // password): the message names it, the code stays until its end. Before "expired"
  // the tick asks the list once more, otherwise a device that came after the last
  // tick, or while the page slept in the background, would be missing. Errors while
  // checking stay silent; the next tick asks again.
  const tick = async () => {
    if (!card.isConnected) return stopPairing();
    if (!pairing || ticking) return undefined;
    const current = pairing;
    let items: SignedInDevice[] | null;
    ticking = true;
    try {
      items = await fetchDevices();
    } catch {
      items = null;
    } finally {
      ticking = false;
    }
    if (pairing !== current) return undefined;
    if (items) {
      const joined = known ? newDevices(known, items) : [];
      fill(items);
      if (joined.length) current.joined = joinedSentence(joined[0]);
    }
    if (Date.now() >= current.deadline) {
      stopPairing();
      body.hidden = true;
      status.textContent = [current.joined, t('settings.devicesPairExpired')].filter(Boolean).join(' ');
      pairButton.textContent = t('settings.devicesPairNewCode');
    } else if (current.joined) {
      status.textContent = current.joined;
    }
    return undefined;
  };

  pairButton.addEventListener('click', async () => {
    if (pairButton.getAttribute('aria-disabled') === 'true') return;
    pairButton.setAttribute('aria-disabled', 'true');
    errorBox.hidden = true;
    try {
      // First the list: a device that signed in since the last tick belongs to the
      // old code and must not count as an answer to the new one. The old tick keeps
      // running until the new code is there: if the request fails, the old code stays
      // visible and must be able to keep expiring.
      await load();
      const { data } = await api.post('/auth/devices/pair', { server: window.location.origin });
      stopPairing();
      const deadline = pairingDeadline(Date.now());
      // The image is created only with the code: an <img> without a source in the
      // markup would be a broken image as soon as someone shows the panel earlier.
      draw(card.querySelector<HTMLElement>('#device-pairing-qr')!, html`<img ${imageSource(data.qr)} alt="${t('settings.devicesPairQrAlt')}" width="200" height="200">`);
      card.querySelector<HTMLElement>('#device-pairing-code')!.textContent = groupPairingCode(data.code);
      card.querySelector<HTMLAnchorElement>('#device-pairing-open')!.href = data.link;
      card.querySelector<HTMLElement>('#device-pairing-expiry')!.textContent = t('settings.devicesPairValidUntil', { time: clockText(new Date(deadline)) });
      status.textContent = '';
      body.hidden = false;
      panel.hidden = false;
      pairButton.textContent = t('settings.devicesPairNewCode');
      pairing = { deadline, timer: setInterval(tick, PAIRING_POLL_MS) };
    } catch (error) {
      // Staff and guests sign in, but get no device (`mayHaveDevice()` in
      // server/auth.js). The reason stands here verbatim, because test:api searches
      // the 403 reasons in the page that reads them.
      showError((error as { data?: { reason?: string } } | null)?.data?.reason === 'not_a_household_member'
        ? t('settings.devicesPairNotMember')
        : errorSentence(error, 'settings.devicesPairError'));
    } finally {
      pairButton.removeAttribute('aria-disabled');
    }
  });

  // A sign-out cannot be undone: the credential is dead afterwards, the device has
  // to be paired again. Hence the prompt beforehand.
  list.addEventListener('click', async (event) => {
    const button = (event.target as Element).closest<HTMLElement>('[data-revoke-device]');
    if (!button) return;
    const id = Number(button.dataset.revokeDevice);
    const name = button.dataset.name;
    if (!await confirmModal(t('settings.devicesRevokeConfirm', { name }), {
      danger: true,
      confirmLabel: t('settings.devicesRevoke'),
      detail: t('settings.devicesRevokeDetail'),
    })) return;
    try {
      await api.delete(`/auth/devices/${id}`);
      fill((known ?? []).filter((device) => device.id !== id));
      refocusAfterRender();
      showToast(t('settings.devicesRevokedToast', { name }), 'default');
    } catch (error) {
      showToast(errorSentence(error), 'danger');
      load();
    }
  });

  // Whoever taps "Open in the app" on the same phone comes back here afterwards:
  // then the device should already be in the list.
  const onVisible = () => {
    if (!card.isConnected) return detach();
    if (document.visibilityState === 'visible') (pairing ? tick() : load());
    return undefined;
  };
  // "Sign out on other devices", a new password and switching on two-factor sign-in
  // revoke all devices and void the open code (`invalidateUserSessions()` in
  // server/auth.js): the code disappears, the list is fetched anew.
  const onOtherSessionsEnded = () => {
    if (!card.isConnected) return detach();
    stopPairing();
    panel.hidden = true;
    body.hidden = true;
    status.textContent = '';
    pairButton.textContent = t('settings.devicesPair');
    load();
    return undefined;
  };
  const detach = () => {
    stopPairing();
    document.removeEventListener('visibilitychange', onVisible);
    document.removeEventListener('other-sessions-ended', onOtherSessionsEnded);
  };
  detachPrevious?.();
  detachPrevious = detach;
  document.addEventListener('visibilitychange', onVisible);
  document.addEventListener('other-sessions-ended', onOtherSessionsEnded);

  load();
}
