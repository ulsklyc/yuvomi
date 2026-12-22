import { api } from '/api.js';
import { settingRowHtml } from '/settings/components.ts';
import { t } from '/i18n.js';
import { dateTimeText } from '/utils/date-format.ts';
import { esc } from '/utils/html.ts';

type SignInChange = { kind: string; actor: 'self' | 'admin'; device: string | null; changed_at: string };

export function signInChangesCardHtml() {
  return `<section class="settings-card" aria-labelledby="sign-in-changes-title">
    <h3 class="settings-card__title" id="sign-in-changes-title">${esc(t('signInChanges.title'))}</h3>
    <div id="sign-in-changes">
      <div data-status role="status"></div>
      <div data-rows></div>
    </div>
  </section>`;
}

export async function renderSignInChanges(container: HTMLElement | null) {
  if (!container) return;
  let rows = '';
  let status = '';
  try {
    const { data }: { data: SignInChange[] } = await api.get('/auth/me/sign-in-changes');
    if (!data.length) status = t('signInChanges.empty');
    else rows = `<div class="row-carrier settings-group">${data.map(change => settingRowHtml({
      label: t(`signInChanges.${change.kind}`),
      // Something an admin did to this account is not listed under one of the
      // user's own devices (#3002, takeover); the server stores none for it.
      description: `${dateTimeText(new Date(change.changed_at))} · ${change.actor === 'admin'
        ? t('signInChanges.byAdmin')
        : (change.device || t('signInChanges.unknownDevice'))}`,
    })).join('')}</div>`;
  } catch {
    status = t('signInChanges.unavailable');
  }
  // Only the status line is announced (#3311). The card redraws while new
  // recovery codes are on screen, so the rows stay outside every live region.
  const statusLine = container.querySelector('[data-status]')!;
  if (statusLine.textContent !== status) {
    statusLine.replaceChildren();
    if (status) statusLine.insertAdjacentHTML('beforeend', `<p class="form-hint">${esc(status)}</p>`);
  }
  const list = container.querySelector('[data-rows]')!;
  list.replaceChildren();
  list.insertAdjacentHTML('beforeend', rows);
}
