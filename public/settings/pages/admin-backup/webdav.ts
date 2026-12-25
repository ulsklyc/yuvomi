/**
 * Module: Settings > Backup, the card of the WebDAV target (phase 4, R1)
 * Purpose: where a copy of each backup goes: the account, a test of it, the last upload and an
 *          upload by hand.
 * Dependencies: lit-html, /api.js, /settings/components.ts, /utils/auth-ui.ts
 */
import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateTimeText } from '/utils/date-format.ts';
import { wirePasswordToggle } from '/utils/auth-ui.ts';
import { draw } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { errorSentenceWithDetail, errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import {
  createInfoRow,
  createRetryState,
  settingRowTemplate,
  settingSwitchRowTemplate,
} from '/settings/components.ts';

type WebdavConfig = {
  configured?: boolean;
  lastUpload?: string | null;
  lastError?: string | null;
  enabled?: boolean;
  url?: string | null;
  username?: string | null;
  password?: string | null;
  remotePath?: string | null;
  keep?: number | null;
  envControlled?: boolean;
};

type WebdavField = Element & { type: string; checked: boolean; value: unknown };

/**
 * EIN FORMULAR-DIALEKT (R19, Einstellungen B7): Schalter und fuenf Felder als
 * Zeilen der Gruppe - Etikett links, Feld rechts, wie SMTP und Konto. Vorher
 * stand der Schalter in einer eigenen Leiste und jedes Feld UNTER seinem
 * Etikett.
 */
export function webdavCard() {
  return html`
    <div class="settings-card" id="backup-webdav-card">
      <h3 class="settings-card__title">${t('settings.backupWebdavTitle')}</h3>
      <p class="form-hint">${t('settings.backupWebdavHint')}</p>
      <form class="settings-form settings-webdav-form" id="backup-webdav-form" novalidate @submit=${saveWebdavConfig}>
        <div class="row-carrier settings-group">
          ${settingSwitchRowTemplate({
            label: t('settings.backupWebdavEnabled'),
            attrs: { id: 'webdav-enabled', name: 'enabled' },
          })}
          ${settingRowTemplate({
            label: t('settings.backupWebdavUrl'), labelFor: 'webdav-url',
            control: html`<input class="form-input" type="url" id="webdav-url" name="url"
              placeholder="${t('settings.backupWebdavUrlPlaceholder')}" autocomplete="off" />`,
          })}
          ${settingRowTemplate({
            label: t('settings.backupWebdavUsername'), labelFor: 'webdav-username',
            control: html`<input class="form-input" type="text" id="webdav-username" name="username" autocomplete="off" />`,
          })}
          ${settingRowTemplate({
            label: t('settings.backupWebdavPassword'), labelFor: 'webdav-password',
            // Das Auge sitzt IM Feld (wirePasswordToggle, Critique R24 G6-Einst-P3-4).
            control: html`<input class="form-input" type="password" id="webdav-password" name="password"
                autocomplete="new-password"
                placeholder="${t('settings.backupWebdavPasswordPlaceholder')}" />`,
          })}
          ${settingRowTemplate({
            label: t('settings.backupWebdavPath'), labelFor: 'webdav-path',
            control: html`<input class="form-input" type="text" id="webdav-path" name="remotePath"
              placeholder="${t('settings.backupWebdavPathPlaceholder')}" />`,
          })}
          ${settingRowTemplate({
            label: t('settings.backupWebdavKeep'), labelFor: 'webdav-keep',
            control: html`<input class="form-input settings-input--compact" type="number" id="webdav-keep" name="keep" min="1" max="99" />`,
          })}
        </div>
        <div id="webdav-test-result" class="form-hint" hidden></div>
        <div class="settings-form-actions">
          <button type="button" class="btn btn--secondary" id="webdav-test-btn" @click=${testWebdavConnection}>
            <i data-lucide="plug" aria-hidden="true"></i>
            ${t('settings.backupWebdavTestBtn')}
          </button>
          <button type="submit" class="btn btn--primary" id="webdav-save-btn" disabled>${t('settings.backupWebdavSaveBtn')}</button>
        </div>
      </form>

      <div class="settings-info-grid settings-info-grid--divided" id="backup-webdav-status"></div>
    </div>`;
}

/** The eye in the password field and the stored values; the card has to stand in `container`. */
export function startWebdavCard(container: HTMLElement) {
  loadWebdavConfig(container);
  wirePasswordToggle(container.querySelector<HTMLInputElement>('#webdav-password'), { show: t('login.showPassword'), hide: t('login.hidePassword') });
}

function renderWebdavStatus(grid: HTMLElement | null, container: HTMLElement, d: WebdavConfig) {
  if (!grid) return;
  if (!d.configured) { grid.replaceChildren(); return; }

  const lastUploadValue = d.lastUpload
    ? dateTimeText(d.lastUpload)
    : t('settings.backupWebdavNeverUploaded');

  const rows = [
    createInfoRow({
      label: t('settings.backupWebdavLastUpload'),
      value: lastUploadValue,
      tone: d.lastUpload ? 'success' : null,
    }),
  ];

  if (d.lastError) {
    rows.push(createInfoRow({
      label: t('settings.backupWebdavLastError'),
      value: d.lastError,
      tone: 'danger',
    }));
  }

  draw(grid, html`${rows}
    <div class="settings-form-actions settings-form-actions--tight">
      <button type="button" class="btn btn--secondary" id="webdav-trigger-btn"
        @click=${(event: Event) => triggerUpload(event.currentTarget as HTMLButtonElement, container)}
        >${triggerFace()}</button>
    </div>`);
}

const triggerFace = () => html`<i data-lucide="upload-cloud" aria-hidden="true"></i> ${t('settings.backupWebdavTriggerBtn')}`;

async function triggerUpload(button: HTMLButtonElement, container: HTMLElement) {
  button.disabled = true;
  button.textContent = t('settings.backupWebdavTriggering');
  try {
    await api.post('/backup/webdav/trigger');
    showToast(t('settings.backupWebdavTriggeredToast'), 'success');
    loadWebdavConfig(container);
  } catch (err) {
    showToast(errorSentenceWithDetail(err, 'settings.connectionFailedDetail'), 'danger');
    draw(button, triggerFace());
    button.disabled = false;
  }
}

async function loadWebdavConfig(container: HTMLElement) {
  const form = container.querySelector<HTMLFormElement>('#backup-webdav-form');
  const statusGrid = container.querySelector<HTMLElement>('#backup-webdav-status');
  if (!form) return;

  // Ein leeres Formular nach einem Ladefehler ist schlimmer als gar keins: es
  // sieht aus wie "nichts konfiguriert" und wuerde beim Speichern eine
  // bestehende Verbindung ueberschreiben, deren Werte niemand gesehen hat.
  const failWithRetry = (error: unknown) => {
    console.error('[Settings] Failed to load WebDAV config:', error);
    form.hidden = true;
    const state = createRetryState({
      message: loadErrorSentence(error) ?? t('settings.loadError'),
      onRetry: async () => {
        state.remove();
        form.hidden = false;
        await loadWebdavConfig(container);
      },
    });
    form.after(state);
  };

  try {
    const res = await api.get('/backup/webdav/config');
    const d: WebdavConfig = res.data ?? {};

    const setVal = (id: string, val: unknown) => {
      const el = form.querySelector<WebdavField>(`#${id}`);
      if (!el) return;
      if (el.type === 'checkbox') el.checked = Boolean(val);
      else el.value = val ?? '';
    };

    setVal('webdav-enabled', d.enabled);
    setVal('webdav-url', d.url ?? '');
    setVal('webdav-username', d.username ?? '');
    setVal('webdav-password', d.password ?? '');
    setVal('webdav-path', d.remotePath ?? '/yuvomi/backups/');
    setVal('webdav-keep', d.keep ?? 7);

    if (d.envControlled) {
      ['webdav-url', 'webdav-username', 'webdav-password', 'webdav-path', 'webdav-keep'].forEach((id) => {
        const el = form.querySelector<HTMLInputElement>(`#${id}`);
        if (el) {
          el.readOnly = true;
          el.disabled = true;
        }
      });
      const hint = form.querySelector<HTMLElement>('#webdav-test-result');
      if (hint) {
        hint.hidden = false;
        hint.textContent = t('settings.backupWebdavEnvHint');
        hint.className = 'form-hint';
      }
    }

    // Erst jetzt steht im Formular, was gilt: vorher schriebe Speichern Leeres darueber.
    form.querySelector<HTMLButtonElement>('#webdav-save-btn')!.disabled = false;
    renderWebdavStatus(statusGrid, container, d);
  } catch (err) {
    failWithRetry(err);
  }
}

/**
 * Fehlermeldung einer WebDAV-Anfrage: `password_required` (neuer Server oder
 * Benutzer ohne neues Passwort) und `url_invalid` uebersetzt, sonst der Satz
 * der App (#1909). Nur Speichern: das Testen zeigt die Antwort des Servers.
 * Exportiert fuer test/test-settings-backup-key.js.
 */
export function webdavErrorMessage(err: unknown) {
  if ((err as { data?: { errorCode?: string } })?.data?.errorCode === 'password_required') return t('settings.backupWebdavPasswordRequired');
  if ((err as { data?: { errorCode?: string } })?.data?.errorCode === 'url_invalid') return t('settings.backupWebdavUrlInvalid');
  if ((err as { data?: { errorCode?: string } })?.data?.errorCode === 'config_incomplete') return t('settings.backupWebdavConfigIncomplete');
  return errorSentence(err);
}

/**
 * Message of the connection test (#2622): the route's own cases come in
 * `errorCode` and get their sentence; a refusal of the server its class in the
 * frame, a local failure its case sentence (errorSentenceWithDetail).
 * Exported for test/test-settings-backup-key.js.
 */
export function webdavTestErrorMessage(err: unknown) {
  if (typeof (err as { data?: { errorCode?: string } })?.data?.errorCode === 'string') return webdavErrorMessage(err);
  return errorSentenceWithDetail(err, 'settings.backupWebdavTestFailed');
}

async function testWebdavConnection(event: Event) {
  const testBtn = event.currentTarget as HTMLButtonElement;
  const form = testBtn.closest<HTMLFormElement>('#backup-webdav-form')!;
  const resultEl = form.querySelector<HTMLElement>('#webdav-test-result');
  testBtn.disabled = true;
  if (resultEl) { resultEl.hidden = false; resultEl.textContent = '…'; resultEl.className = 'form-hint'; }

  const overrides: { url?: string; username?: string; password?: string; remotePath?: string } = {};
  const url = form.querySelector<HTMLInputElement>('#webdav-url')?.value?.trim();
  const username = form.querySelector<HTMLInputElement>('#webdav-username')?.value?.trim();
  const password = form.querySelector<HTMLInputElement>('#webdav-password')?.value;
  const path = form.querySelector<HTMLInputElement>('#webdav-path')?.value?.trim();

  if (url) overrides.url = url;
  if (username) overrides.username = username;
  if (password && password !== '****') overrides.password = password;
  if (path) overrides.remotePath = path;

  try {
    const res = await api.post('/backup/webdav/test', overrides);
    if (resultEl) {
      resultEl.textContent = t('settings.backupWebdavTestSuccess', { files: res.data?.files ?? 0 });
      resultEl.className = 'form-hint form-hint--success';
    }
  } catch (err) {
    if (resultEl) {
      resultEl.textContent = webdavTestErrorMessage(err);
      resultEl.className = 'form-hint form-hint--danger';
    }
  } finally {
    testBtn.disabled = false;
  }
}

async function saveWebdavConfig(event: Event) {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const card = form.closest<HTMLElement>('#backup-webdav-card')!;
  const saveBtn = form.querySelector<HTMLButtonElement>('#webdav-save-btn');
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '…'; }

  const password = form.querySelector<HTMLInputElement>('#webdav-password')?.value;
  const payload: {
    enabled: boolean;
    url: string | null;
    username: string | null;
    remotePath: string;
    keep: number;
    password?: string;
  } = {
    enabled: form.querySelector<HTMLInputElement>('#webdav-enabled')?.checked ?? false,
    url: form.querySelector<HTMLInputElement>('#webdav-url')?.value?.trim() || null,
    username: form.querySelector<HTMLInputElement>('#webdav-username')?.value?.trim() || null,
    remotePath: form.querySelector<HTMLInputElement>('#webdav-path')?.value?.trim() || '/yuvomi/backups/',
    keep: Number(form.querySelector<HTMLInputElement>('#webdav-keep')?.value) || 7,
  };
  if (password && password !== '****') payload.password = password;

  try {
    await api.put('/backup/webdav/config', payload);
    showToast(t('settings.backupWebdavSaved'), 'success');
    loadWebdavConfig(card);
  } catch (err) {
    showToast(webdavErrorMessage(err), 'danger');
  } finally {
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = t('settings.backupWebdavSaveBtn'); }
  }
}
