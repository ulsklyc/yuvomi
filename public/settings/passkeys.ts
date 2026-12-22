import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { esc, REQUIRED_MARK } from '/utils/html.ts';
import { openModal as openHostModal, closeModal, captureModalContext, beginModalOpen, confirmModal as confirmHostModal, constraintErrors, reportFieldErrors, whenModalClosed } from '/components/modal.js';
import { settingRowHtml } from '/settings/components.ts';
import { createPasskey, usePasskey, passkeyErrorText, passkeysSupported } from '/utils/passkeys.ts';

// Describe the host modal's existing runtime options at this call boundary.
const openModal: (options: { title: string; size: string; dirtyGuard: boolean; onClose: () => void; content: string; onSave: (panel: HTMLElement) => void }) => void = openHostModal;
type PasskeyConfirmation = (message: string, options: { detail: string; danger: boolean; confirmLabel: string }) => Promise<boolean>;
const confirmModal = confirmHostModal as unknown as PasskeyConfirmation;

type NamedPasskey = { id: number; name: string; last_used_at?: string | null };
type PasskeyState = { enabled: boolean; enrollment_allowed: boolean; second_factor_required: boolean; passkeys: NamedPasskey[] };
async function reauthenticate(state: PasskeyState) {
  return new Promise<boolean>(resolve => {
    let finished = false;
    const settle = (value: boolean) => { if (!finished) { finished = true; resolve(value); } };
    openModal({
      title: t('passkeys.reauthTitle'), size: 'sm', dirtyGuard: false,
      onClose: () => settle(false),
      content: `<p class="form-hint">${esc(t('passkeys.reauthLead'))}</p>
        <form id="passkey-reauth-form" novalidate>
          <div class="form-group form-field">
            <label class="form-label" for="passkey-reauth-password">${esc(t('login.passwordLabel'))}${REQUIRED_MARK}</label>
            <input class="form-input" id="passkey-reauth-password" type="password" autocomplete="current-password" maxlength="1024" required>
          </div>
          ${state.second_factor_required ? `<div class="form-group form-field">
            <label class="form-label" for="passkey-reauth-code">${esc(t('settings.twoFactorCodeOrRecoveryLabel'))}${REQUIRED_MARK}</label>
            <input class="form-input" id="passkey-reauth-code" type="text" autocomplete="one-time-code" maxlength="64" required>
          </div>` : ''}
          <p id="passkey-reauth-status" class="form-hint" role="status" aria-live="polite"></p>
          <div class="modal-panel__footer">
            <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
            ${state.passkeys.length && passkeysSupported() ? `<button type="button" class="btn btn--secondary" id="passkey-reauth-use">${esc(t('passkeys.confirmWithPasskey'))}</button>` : ''}
            <button type="submit" class="btn btn--primary">${esc(t('common.confirm'))}</button>
          </div>
        </form>`,
      onSave: (panel: HTMLElement) => {
        const context = captureModalContext();
        const form = panel.querySelector('#passkey-reauth-form') as HTMLFormElement;
        const password = panel.querySelector('#passkey-reauth-password') as HTMLInputElement;
        const status = panel.querySelector('#passkey-reauth-status') as HTMLElement;
        const buttons = panel.querySelectorAll('button:not([data-action="close-modal"])') as NodeListOf<HTMLButtonElement>;
        let busy = false;
        const verify = async (method: 'password' | 'passkey') => {
          if (busy || finished) return;
          const code = panel.querySelector('#passkey-reauth-code') as HTMLInputElement | null;
          password.required = method === 'password';
          const invalid = reportFieldErrors(constraintErrors(form));
          password.required = true;
          if (invalid) return;
          busy = true;
          const proof: { method: 'password' | 'passkey'; code?: string; password?: string; credential?: Awaited<ReturnType<typeof usePasskey>> } = { method };
          if (code) proof.code = code.value.trim();
          for (const button of buttons) button.disabled = true;
          status.textContent = t('login.twoFactorChecking');
          try {
            if (method === 'passkey') {
              const { data: options } = await api.post('/auth/passkeys/reauth/options', {});
              if (finished) return;
              proof.credential = await usePasskey(options);
              if (finished) return;
            } else proof.password = password.value;
            await api.post('/auth/passkeys/reauth/verify', proof);
            if (finished) return;
            settle(true);
            closeModal({ force: true, context });
          } catch (error) {
            if (!finished) status.textContent = error instanceof Object && 'data' in error && (error.data as { reason?: string } | undefined)?.reason === 'passkey_failed'
              ? t('passkeys.reauthFailed') : passkeyErrorText(error);
          } finally {
            busy = false;
            password.value = '';
            for (const button of buttons) button.disabled = false;
          }
        };
        form.addEventListener('submit', event => { event.preventDefault(); void verify('password'); });
        panel.querySelector('#passkey-reauth-use')?.addEventListener('click', () => { void verify('passkey'); });
      },
    });
  });
}

// The re-authentication dialog opens only after an answer (#1997): the wish falls with a newer
// dialog, a newer wish or the page, and then nothing opens.
async function withRecentAuthentication<T>(action: () => Promise<T>) {
  const wish = beginModalOpen();
  try { return await action(); }
  catch (error) {
    if (!(error instanceof Object && 'data' in error && (error.data as { reason?: string } | undefined)?.reason === 'passkey_reauth_required')) throw error;
    const { data: state } = await api.get('/auth/passkeys');
    if (wish.aborted) throw Object.assign(new Error(), { name: 'AbortError' });
    if (!state?.enrollment_allowed) throw error;
    if (!await reauthenticate(state)) throw Object.assign(new Error(), { name: 'AbortError' });
    return action();
  }
}

/**
 * Puts the keyboard focus back into the card after its controls were replaced or disabled.
 *
 * refocusAfterRender() does not fit: it belongs to a dialog that closed, looks for the button that
 * opened it, and that button is gone with the removed passkey - it would end at the page root, far
 * above the card. Adding a passkey closes no dialog at all. So the card names the place itself, and
 * its title when there is none. A focus the reader has moved elsewhere in the meantime stays.
 *
 * confirmModal() answers before its dialog has faded out. A quick server is done by then, and the
 * end of the closing would take a focus set earlier away again: hence the wait.
 */
async function refocusInCard(container: HTMLElement, find: () => HTMLElement | null | undefined) {
  await whenModalClosed();
  const target = find();
  const held = document.activeElement;
  if (held && held !== document.body && held.id !== 'main-content') return;
  if (target) { target.focus(); return; }
  const title = container.querySelector('.settings-card__title') as HTMLElement | null;
  if (!title) return;
  // Not the name field: on a phone it would open the keyboard over the message.
  title.tabIndex = -1;
  title.focus();
}

export async function renderPasskeyCard(container: HTMLElement, onChange?: () => void) {
  let state: PasskeyState | undefined;
  try { state = (await api.get('/auth/passkeys'))?.data; } catch { return; }
  if (!state) return;
  const supported = passkeysSupported();
  const canAdd = supported && state.enabled && state.enrollment_allowed;
  const card = `
      <h3 class="settings-card__title">${esc(t('passkeys.title'))}</h3>
      <p class="form-hint">${esc(t('passkeys.hint'))}</p>
      ${!state.enabled ? `<p class="form-hint">${esc(t('passkeys.needsHttps'))}</p>` : ''}
      ${!supported ? `<p class="form-hint">${esc(t('passkeys.unsupported'))}</p>` : ''}
      ${!state.enrollment_allowed ? `<p class="form-hint">${esc(t('passkeys.policy'))}</p>` : ''}
      <div class="row-carrier settings-group" ${state.passkeys.length ? '' : 'hidden'}>
        ${state.passkeys.map(key => settingRowHtml({
          label: key.name,
          description: key.last_used_at ? t('passkeys.used', { date: dateText(key.last_used_at) }) : t('passkeys.unused'),
          control: `<button type="button" class="btn btn--danger-outline" data-remove-passkey="${key.id}" aria-label="${esc(t('passkeys.removeNamed', { name: key.name }))}">${esc(t('passkeys.remove'))}</button>`,
        })).join('')}
      </div>
      ${!state.passkeys.length ? `<p class="form-hint">${esc(t('passkeys.empty'))}</p>` : ''}
      ${canAdd ? `<form id="passkey-add-form" class="settings-form" novalidate>
        <div class="form-group form-field">
          <label class="form-label" for="passkey-name">${esc(t('passkeys.name'))}${REQUIRED_MARK}</label>
          <input class="form-input" id="passkey-name" type="text" maxlength="80" required autocomplete="off">
        </div>
        <div class="settings-form-actions"><button type="submit" class="btn btn--primary">${esc(t('passkeys.add'))}</button></div>
      </form>` : ''}
      `;
  // The status line stays in the document over a redraw. A live region that is put in together with
  // its text is a new element to a screen reader, not a change, and often stays silent.
  const live = container.querySelector('#passkey-status');
  if (live?.previousSibling) {
    live.textContent = '';
    while (live.previousSibling) live.previousSibling.remove();
    live.insertAdjacentHTML('beforebegin', card);
  } else {
    container.replaceChildren();
    container.insertAdjacentHTML('beforeend', `
    <div class="settings-card">${card}<p id="passkey-status" class="form-hint" role="status" aria-live="polite"></p>
    </div>`);
  }
  const status = container.querySelector('#passkey-status') as HTMLElement;
  // Asked anew after a wait: a password change empties the card and draws it afresh meanwhile.
  // While it is empty there is nowhere to say anything.
  const say = (text: string) => {
    const line = container.querySelector('#passkey-status');
    if (line) line.textContent = text;
  };
  container.querySelector('#passkey-add-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    if (reportFieldErrors(constraintErrors(form))) return;
    const button = form.querySelector('button') as HTMLButtonElement;
    const field = form.querySelector('input') as HTMLInputElement;
    const name = field.value.trim();
    if (!name) return;
    // Back to the control it was sent with: Enter in the field, or the button.
    const sentFrom = document.activeElement === field ? '#passkey-name' : '#passkey-add-form [type="submit"]';
    button.disabled = true;
    status.textContent = t('passkeys.waiting');
    try {
      const { data: options } = await withRecentAuthentication(() => api.post('/auth/passkeys/register/options', {}));
      const credential = await createPasskey(options);
      await withRecentAuthentication(() => api.post('/auth/passkeys/register/verify', { credential, name }));
      onChange?.();
      await renderPasskeyCard(container, onChange);
      say(t('passkeys.added'));
    } catch (error) { say(passkeyErrorText(error)); }
    finally {
      button.disabled = false;
      void refocusInCard(container, () => container.querySelector<HTMLElement>(sentFrom));
    }
  });
  const removeButtons = () => [...container.querySelectorAll('[data-remove-passkey]') as NodeListOf<HTMLButtonElement>];
  for (const [index, button] of removeButtons().entries()) {
    button.addEventListener('click', async () => {
      if (!await confirmModal(t('passkeys.remove'), { detail: t('passkeys.removeConfirm'), danger: true, confirmLabel: t('passkeys.remove') })) return;
      button.disabled = true;
      try {
        const result = await withRecentAuthentication(() => api.delete(`/auth/passkeys/${button.dataset.removePasskey}`));
        container.dispatchEvent(new CustomEvent('other-sessions-ended', { bubbles: true }));
        onChange?.();
        await renderPasskeyCard(container, onChange);
        say(`${t('passkeys.removed')} ${t('settings.otherSessionsEnded', { count: result?.data?.ended ?? 0 })}`);
        // The row that took the place, else the last one. Every removal asks first, so landing on
        // its button costs nothing.
        void refocusInCard(container, () => {
          const rest = removeButtons().filter((el) => !el.disabled);
          return rest[index] ?? rest.at(-1);
        });
      }
      catch (error) {
        say(passkeyErrorText(error));
        button.disabled = false;
        void refocusInCard(container, () => button);
      }
    });
  }
}
