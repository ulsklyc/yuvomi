import { api } from '/api.js';
import { settingRowHtml } from '/settings/components.ts';
import { t } from '/i18n.js';
import { dateTimeText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';

type SignInChange = { kind: string; actor: 'self' | 'admin'; device: string | null; changed_at: string };

export function signInChangesCardHtml() {
  return `<section class="settings-card" aria-labelledby="sign-in-changes-title">
    <h3 class="settings-card__title" id="sign-in-changes-title">${esc(t('signInChanges.title'))}</h3>
    <div id="sign-in-changes" aria-live="polite"></div>
  </section>`;
}

export async function renderSignInChanges(container: HTMLElement | null) {
  if (!container) return;
  let content: string;
  try {
    const { data }: { data: SignInChange[] } = await api.get('/auth/me/sign-in-changes');
    content = data.length
      ? `<div class="row-carrier settings-group">${data.map(change => settingRowHtml({
        label: t(`signInChanges.${change.kind}`),
        // Something an admin did to this account is not listed under one of the
        // user's own devices (#3002, takeover); the server stores none for it.
        description: `${dateTimeText(new Date(change.changed_at))} · ${change.actor === 'admin'
          ? t('signInChanges.byAdmin')
          : (change.device || t('signInChanges.unknownDevice'))}`,
      })).join('')}</div>`
      : `<p class="form-hint">${esc(t('signInChanges.empty'))}</p>`;
  } catch {
    content = `<p class="form-hint">${esc(t('signInChanges.unavailable'))}</p>`;
  }
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', content);
}
