import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import { createInlineError, createRetryState, settingRowTemplate } from '/settings/components.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';

type ImmichConfig = { url?: string; apiKeySet?: boolean; albumId?: string; envControlled?: Record<string, boolean> };
type ImmichForm = HTMLFormElement & {
  url: HTMLInputElement;
  albumId: HTMLInputElement;
  apiKey: HTMLInputElement;
};

/**
 * EIN FORMULAR-DIALEKT (R19, Einstellungen B7), wie SMTP: drei Felder als Zeilen der Gruppe statt
 * unter ihren Etiketten in einer Karte; der Zweck steht als Fuss der Gruppe.
 */
function renderForm(container: HTMLElement, cfg: ImmichConfig) {
  const env: Record<string, boolean> = cfg.envControlled || {};
  const locked = (field: string) => env[field] === true;
  const envHint = (field: string) => html`<p class="form-hint" data-env="${field}" ?hidden=${!locked(field)}>${t('settings.documentStorageEnvHint')}</p>`;
  draw(container, html`
    <section class="settings-section">
      <form class="settings-form" id="immich-form" novalidate autocomplete="off">
        <div class="row-carrier settings-group">
          ${settingRowTemplate({
            label: t('settings.immichServerUrl'), labelFor: 'immich-url', labelExtra: foreign(REQUIRED_MARK), extra: envHint('url'),
            control: html`<input class="form-input" id="immich-url" name="url" type="url"
              ${fieldDefault(cfg.url || '')} placeholder="https://photos.example.com" required ?disabled=${locked('url')} />`,
          })}
          ${settingRowTemplate({
            label: t('settings.immichApiKey'), labelFor: 'immich-api-key', extra: envHint('apiKey'),
            description: t('settings.immichApiKeyKeep'), descriptionId: 'immich-api-key-hint',
            control: html`<input class="form-input" id="immich-api-key" name="apiKey" type="password"
              autocomplete="new-password" aria-describedby="immich-api-key-hint" placeholder="${cfg.apiKeySet ? '••••••••' : ''}" ?disabled=${locked('apiKey')} />`,
          })}
          ${settingRowTemplate({
            label: t('settings.immichAlbumId'), labelFor: 'immich-album', extra: envHint('albumId'),
            description: t('settings.immichAlbumHint'), descriptionId: 'immich-album-hint',
            control: html`<input class="form-input" id="immich-album" name="albumId" type="text"
              aria-describedby="immich-album-hint" ${fieldDefault(cfg.albumId || '')} ?disabled=${locked('albumId')} />`,
          })}
        </div>
        <p class="form-hint settings-group__footer">${t('settings.immichPurpose')}</p>
        <div id="immich-error"></div>
        <div class="settings-form-actions">
          <button class="btn btn--secondary" id="immich-test" type="button">${t('settings.dmsTestBtn')}</button>
          <button class="btn btn--secondary" id="immich-preview" type="button">${t('settings.immichPreview')}</button>
          <button class="btn btn--primary" type="submit">${t('common.save')}</button>
        </div>
      </form>
    </section>
  `);

  const form = container.querySelector<ImmichForm>('#immich-form')!;
  const errorHost = container.querySelector<HTMLElement>('#immich-error')!;

  const collect = () => ({
    ...(env.url ? {} : { url: form.url.value.trim() }),
    ...(env.albumId ? {} : { albumId: form.albumId.value.trim() }),
    ...(env.apiKey || !form.apiKey.value ? {} : { apiKey: form.apiKey.value }),
  });

  const save = async () => {
    errorHost.replaceChildren();
    await api.put('/screensaver/config', collect());
    form.apiKey.value = '';
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    button.disabled = true;
    try {
      await save();
      showToast(t('settings.immichSaved'), 'success');
    } catch (error) {
      errorHost.replaceChildren(createInlineError(errorSentence(error, 'settings.immichSaveFailed')));
    } finally {
      button.disabled = false;
    }
  });

  container.querySelector<HTMLButtonElement>('#immich-test')!.addEventListener('click', async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    errorHost.replaceChildren();
    try {
      await save();
      await api.post('/screensaver/test', {});
      showToast(t('settings.immichTestOk'), 'success');
    } catch (error) {
      errorHost.replaceChildren(createInlineError(errorSentence(error, 'settings.immichTestFailed')));
    } finally {
      button.disabled = false;
    }
  });

  container.querySelector<HTMLButtonElement>('#immich-preview')!.addEventListener('click', async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    errorHost.replaceChildren();
    try {
      await save();
      const { preview } = await import('/components/photo-screensaver.ts');
      if (!await preview()) errorHost.replaceChildren(createInlineError(t('settings.immichPreviewUnavailable')));
    } catch (error) {
      errorHost.replaceChildren(createInlineError(errorSentence(error, 'settings.immichPreviewUnavailable')));
    } finally {
      button.disabled = false;
    }
  });
}

export async function render(container: HTMLElement) {
  try {
    const response = await api.get('/screensaver/config');
    renderForm(container, response.data || {});
  } catch (error) {
    container.replaceChildren(createRetryState({
      message: loadErrorSentence(error) ?? t('common.errorGeneric'),
      onRetry: () => render(container),
    }));
  }
}
