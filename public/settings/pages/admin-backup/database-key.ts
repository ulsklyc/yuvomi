/**
 * Module: Settings > Backup, the card of the database key (phase 4, R1)
 * Purpose: where the key of the database comes from, and showing the one Yuvomi made itself.
 * Dependencies: lit-html, /api.js, /utils/lit-draw.ts, /utils/toast-show.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { errorSentence } from '/utils/friendly-error.ts';

type BackupDatabaseKeyStatus = {
  encrypted?: boolean;
  origin?: string | null;
  [key: string]: unknown;
};

/**
 * Der Datenbankschluessel gehoert neben das Backup, das ohne ihn nicht aufgeht.
 * Versteckt, bis der Status sagt, woher er kommt - eine Karte ohne Aussage
 * laese sich als "kein Schluessel".
 */
export function databaseKeyCard() {
  return html`
    <div class="settings-card settings-backup-card" id="backup-db-key-card" hidden>
      <div class="settings-backup-card__icon">
        <i data-lucide="key-round" aria-hidden="true"></i>
      </div>
      <div class="settings-backup-card__body">
        <h3 class="settings-card__title" id="backup-db-key-title">${t('settings.backupDbKeyTitle')}</h3>
        <p class="form-hint" id="backup-db-key-hint"></p>
        <div class="settings-token-output settings-db-key" id="backup-db-key-output" hidden></div>
        <div class="settings-form-actions" id="backup-db-key-actions" hidden>
          <button type="button" class="btn btn--secondary" id="backup-db-key-toggle"
            aria-expanded="false" aria-controls="backup-db-key-output" @click=${toggleDatabaseKey}>${t('settings.backupDbKeyShow')}</button>
        </div>
      </div>
    </div>`;
}

/**
 * Karte "Datenbankschluessel" aus `database_key` des Status (nur Herkunft, nie
 * der Wert). Den Wert holt erst der Klick auf "Anzeigen" ueber eine eigene
 * Route, die jeden Abruf protokolliert; "Ausblenden" nimmt ihn wieder aus dem
 * DOM, statt ihn nur zu verstecken. Einen Wert gibt es nur fuer den Schluessel,
 * den Yuvomi selbst erzeugt hat - einer aus Env oder `_FILE` steht schon in der
 * Konfiguration des Betreibers.
 */
export function renderDatabaseKeyCard(container: ParentNode, status: BackupDatabaseKeyStatus | null | undefined) {
  const card = container.querySelector<HTMLElement>('#backup-db-key-card');
  if (!card || !status) return;
  const generated = status.encrypted && (status.origin === 'generated' || status.origin === 'stored');
  card.querySelector<HTMLElement>('#backup-db-key-hint')!.textContent = !status.encrypted
    ? t('settings.backupDbKeyPlainHint')
    : generated ? t('settings.backupDbKeyGeneratedHint') : t('settings.backupDbKeyConfigHint');
  card.querySelector<HTMLElement>('#backup-db-key-actions')!.hidden = !generated;
  card.hidden = false;
}

async function toggleDatabaseKey(event: Event) {
  const toggle = event.currentTarget as HTMLButtonElement;
  const card = toggle.closest<HTMLElement>('#backup-db-key-card')!;
  const output = card.querySelector<HTMLElement>('#backup-db-key-output')!;
  if (toggle.getAttribute('aria-expanded') === 'true') {
    output.replaceChildren();
    output.hidden = true;
    toggle.textContent = t('settings.backupDbKeyShow');
    toggle.setAttribute('aria-expanded', 'false');
    return;
  }
  toggle.disabled = true;
  try {
    const res = await api.get('/backup/database-key');
    const { key, path } = res.data ?? {};
    if (!key) {
      // Die Herkunft hat sich seit dem Laden geaendert (Neustart mit Env-Key).
      renderDatabaseKeyCard(card.parentElement ?? card, res.data);
      return;
    }
    draw(output, databaseKeyOutput(key, path));
    output.hidden = false;
    toggle.textContent = t('settings.backupDbKeyHide');
    toggle.setAttribute('aria-expanded', 'true');
  } catch (err) {
    showToast(errorSentence(err), 'danger');
  } finally {
    toggle.disabled = false;
  }
}

function databaseKeyOutput(key: string, path: string | null | undefined) {
  return html`<div class="settings-token-output__row"
    ><input class="form-input settings-db-key__value" type="text" readonly spellcheck="false" autocomplete="off"
      aria-labelledby="backup-db-key-title" .value=${key}
    ><button type="button" class="btn btn--secondary btn--sm" @click=${copyDatabaseKey}
      ><i data-lucide="copy" class="icon-sm" aria-hidden="true"></i> ${t('settings.backupDbKeyCopy')}</button
  ></div>${path ? html`<p class="form-hint settings-db-key__path">${t('settings.backupDbKeyStoredAt', { path })}</p>` : nothing}`;
}

async function copyDatabaseKey(event: Event) {
  const input = (event.currentTarget as HTMLElement).previousElementSibling as HTMLInputElement;
  // Ohne HTTPS gibt es navigator.clipboard nicht - auf einer Heim-Instanz im
  // LAN der Normalfall. Dann ist "kopiert" gelogen; markieren hilft weiter.
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
    await navigator.clipboard.writeText(input.value);
    showToast(t('settings.backupDbKeyCopied'), 'success');
  } catch {
    input.focus();
    input.select();
    showToast(t('settings.backupDbKeyCopyFailed'), 'danger');
  }
}
