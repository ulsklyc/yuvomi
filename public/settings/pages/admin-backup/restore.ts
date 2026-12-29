/**
 * Module: Settings > Backup, the card that restores a file (phase 4, R1)
 * Purpose: choosing a backup, the question before it, the key of a foreign one (#1267) and what is
 *          said when it is refused. The rules for the key field stand in /settings/backup-key.ts.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/backup-key.ts
 */
import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { confirmModal, whenModalClosed } from '/components/modal/index.ts';
import { showToast } from '/utils/toast-show.ts';
import {
  backupKeyField,
  encodeBackupKey,
  keyFieldAfterError,
  keyFieldDescribedBy,
  restoreErrorText,
} from '/settings/backup-key.ts';

type BackupRestoreError = {
  message?: string;
  data?: { reason?: string; error?: string; params?: { limit?: unknown } };
};

export function restoreCard() {
  return html`
    <div class="settings-card settings-backup-card settings-backup-card--danger">
      <div class="settings-backup-card__icon">
        <i data-lucide="rotate-ccw" aria-hidden="true"></i>
      </div>
      <div class="settings-backup-card__body">
        <h3 class="settings-card__title">${t('settings.backupRestoreTitle')}</h3>
        <p class="form-hint">${t('settings.backupRestoreHint')}</p>
        <form id="backup-restore-form" class="settings-form settings-form--compact">
          <label class="settings-backup-dropzone" id="backup-dropzone" for="backup-restore-file">
            <i data-lucide="upload-cloud" aria-hidden="true"></i>
            <span><span class="u-pointer-only">${t('settings.backupDropzoneTitle')}</span><span class="u-touch-only">${t('settings.backupDropzoneTitleTouch')}</span></span>
            <small>${t('settings.backupDropzoneHint')}</small>
          </label>
          <input class="sr-only" type="file" id="backup-restore-file" accept=".db,.sqlite,.sqlite3,application/octet-stream" />
          <div class="settings-backup-file" id="backup-selected-file" hidden></div>
          ${backupKeyField(window.location.protocol)}
          <div id="backup-restore-error" class="form-error" role="alert" hidden></div>
          <div class="settings-form-actions">
            <button type="submit" class="btn btn--danger-outline" id="backup-restore-btn" disabled>${t('settings.backupRestoreButton')}</button>
          </div>
        </form>
      </div>
    </div>`;
}

function showError(element: HTMLElement | null, message: string) {
  if (!element) return;
  element.textContent = message || t('common.errorGeneric');
  element.hidden = false;
}

/** Exportiert fuer test/test-settings-backup-key.js: dort laeuft der Handler als Programm. */
export function bindRestoreEvents(container: HTMLElement) {
  const form = container.querySelector<HTMLFormElement>('#backup-restore-form');
  const fileInput = container.querySelector<HTMLInputElement>('#backup-restore-file');
  const selectedFile = container.querySelector<HTMLElement>('#backup-selected-file');
  const restoreBtn = container.querySelector<HTMLButtonElement>('#backup-restore-btn');
  const errorEl = container.querySelector<HTMLElement>('#backup-restore-error');
  const dropzone = container.querySelector<HTMLElement>('#backup-dropzone');
  const keyGroup = container.querySelector<HTMLElement>('#backup-restore-key-group');
  const keyInput = container.querySelector<HTMLInputElement>('#backup-restore-key');
  const httpWarning = container.querySelector<HTMLElement>('#backup-restore-key-http');

  if (!form || !fileInput || !selectedFile || !restoreBtn || !errorEl) return;

  // Das Feld erscheint erst, wenn der Server sagt, dass es gebraucht wird: ein
  // Backup DIESER Installation oeffnet der eigene Schluessel, und ein Feld, das
  // immer dasteht, fragt nach einem Geheimnis, das niemand eingeben muss.
  function showKeyField() {
    if (!keyGroup || !keyInput) return;
    keyGroup.hidden = false;
    // Ueber HTTP geht der Schluessel im Klartext uebers Netz - sagen, nicht sperren.
    const { protocol } = window.location;
    if (httpWarning) httpWarning.hidden = protocol !== 'http:';
    describeKeyField();
  }

  function resetKeyField() {
    if (!keyGroup || !keyInput) return;
    keyInput.value = '';
    keyInput.removeAttribute('aria-invalid');
    keyGroup.hidden = true;
  }

  // Die Fehlerbox gehoert ins describedby des Feldes, solange sie zu sehen ist
  // - Regel und Grund in keyFieldDescribedBy().
  function describeKeyField() {
    keyInput?.setAttribute(
      'aria-describedby',
      keyFieldDescribedBy(window.location.protocol, { withError: !errorEl!.hidden }),
    );
  }

  function hideError() {
    errorEl!.hidden = true;
    describeKeyField();
  }

  // Ein neuer Versuch am Schluessel nimmt die Markierung des alten zurueck.
  keyInput?.addEventListener('input', () => keyInput!.removeAttribute('aria-invalid'));

  function setFile(file: File | null | undefined) {
    if (!file) {
      selectedFile!.hidden = true;
      selectedFile!.textContent = '';
      restoreBtn!.disabled = true;
      return;
    }
    selectedFile!.textContent = `${file.name} · ${Math.round(file.size / 1024)} KB`;
    selectedFile!.hidden = false;
    restoreBtn!.disabled = false;
  }

  fileInput.addEventListener('change', () => {
    hideError();
    resetKeyField();
    setFile(fileInput.files?.[0]);
  });

  dropzone?.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('settings-backup-dropzone--active');
  });

  dropzone?.addEventListener('dragleave', () => {
    dropzone.classList.remove('settings-backup-dropzone--active');
  });

  dropzone?.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('settings-backup-dropzone--active');
    const file = (event as DragEvent).dataTransfer?.files?.[0];
    if (!file) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    fileInput.files = transfer.files;
    hideError();
    resetKeyField();
    setFile(file);
  });

  // Waehrend des Requests wird der Knopf NICHT `disabled` - dasselbe wie bei
  // „Auf anderen Geraeten abmelden" (#1423): ein deaktivierter Knopf nimmt den
  // Fokus nicht an, den das Modal ihm beim Schliessen zurueckgibt, und er fiel
  // auf #main-content. Die Sperre haelt `restoring`, `aria-disabled` sagt sie an.
  let restoring = false;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (restoring) return;
    const file = fileInput.files?.[0];
    if (!file) return;
    restoring = true;
    // Die Warnung zu Dateien ausserhalb der DB stand bisher nur auf dem
    // Dokumentenspeicher-Blatt - also nicht dort, wo sie gebraucht wird.
    if (!await confirmModal(t('settings.backupRestoreConfirm'), {
      danger: true,
      confirmLabel: t('settings.backupRestoreButton'),
      detail: t('settings.backupRestoreDetail'),
    })) {
      restoring = false;
      return;
    }
    // Mobil ist das Modal hier noch nicht zu: es schliesst animiert (bis zu
    // 400 ms) und gibt DANN den Fokus an den Ausloeser zurueck. Eine schnellere
    // Antwort setzte den Fokus ins Feld, und das Schliessen zoege ihn wieder ab.
    const modalClosed = whenModalClosed();

    hideError();
    restoreBtn.setAttribute('aria-disabled', 'true');
    restoreBtn.textContent = t('settings.backupRestoring');
    // Nur im Header, nie in der URL; nach dem Versuch nicht aufbewahrt.
    const backupKey = keyGroup && !keyGroup.hidden ? keyInput?.value ?? '' : '';
    const headers: Record<string, string> = backupKey ? { 'X-Backup-Key': encodeBackupKey(backupKey) } : {};
    try {
      await api.rawPost('/backup/restore', file, headers);
      resetKeyField();
      showToast(t('settings.backupRestoredToast'), 'success');
      window.location.reload();
    } catch (err) {
      const reason = (err as BackupRestoreError)?.data?.reason;
      const action = keyFieldAfterError(reason);
      if (action === 'show') showKeyField();
      else if (action === 'reset') resetKeyField();
      // Nur ein widerlegter Schluessel ist ein ungueltiger Eintrag.
      if (reason === 'backup_key_wrong') keyInput?.setAttribute('aria-invalid', 'true');
      else keyInput?.removeAttribute('aria-invalid');
      showError(errorEl, restoreErrorText(err as BackupRestoreError | undefined));
      describeKeyField();
      restoring = false;
      restoreBtn.removeAttribute('aria-disabled');
      restoreBtn.textContent = t('settings.backupRestoreButton');
      await modalClosed;
      // Nur einen Fokus umsetzen, den niemand selbst gewaehlt hat: wo das
      // Modal ihn abgelegt hat (Knopf, Seitenwurzel, body) oder schon im Feld.
      // Wer waehrend einer langen Anfrage weitergearbeitet hat, bleibt dort.
      const current = document.activeElement;
      const untouched = !current || current === document.body || current.id === 'main-content'
        || current === restoreBtn || current === keyInput;
      if (!untouched) return;
      const fieldAppeared = action === 'show' && keyGroup && !keyGroup.hidden;
      (fieldAppeared ? keyInput! : restoreBtn).focus();
    }
  });
}
