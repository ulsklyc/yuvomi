/**
 * Module: Settings - key of a foreign backup (#1267)
 * Purpose: Field, encoding and visibility rule for the backup key in the
 *          restore dialog. Its own module, so that the rule runs as a program
 *          in the Node test and is not only checked as text.
 * Dependencies: lit-html, /i18n.js, /settings/components.ts, /utils/friendly-error.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import type { Markup } from '/utils/lit-draw.ts';
import { settingRowTemplate } from '/settings/components.ts';
import { errorSentence } from '/utils/friendly-error.ts';

const HINT_ID = 'backup-restore-key-hint';
const HTTP_ID = 'backup-restore-key-http';
/** Error box of the restore form; it lives in admin-backup/restore.ts. */
const RESTORE_ERROR_ID = 'backup-restore-error';

/**
 * Value for the field's `aria-describedby`. Over HTTP the warning belongs to
 * it: the focus jumps straight into the field when it is shown, and without the
 * link a screen reader user would never hear it. Over HTTPS it does NOT belong -
 * an element linked via `aria-describedby` is read out even when it is `hidden`
 * (accname), so the warning would come out wrong.
 *
 * The error box belongs to it only while it is visible - for the same reason:
 * otherwise a hidden old message would be read out too. Without the reference a
 * screen reader would not hear the box in connection with the field at all: the
 * focus jumps into it, and `role="alert"` announces the message only when it
 * appears.
 * @param protocol  `window.location.protocol`
 * @param [options]
 */
export function keyFieldDescribedBy(protocol: string, { withError = false }: { withError?: boolean } = {}): string {
  const ids = protocol === 'http:' ? [HINT_ID, HTTP_ID] : [HINT_ID];
  if (withError) ids.push(RESTORE_ERROR_ID);
  return ids.join(' ');
}

/** The field; `keyFieldDescribedBy()` sets `aria-describedby` anew when it is shown. */
export function backupKeyField(protocol: string): Markup {
  // One row of the group (R19, a form dialect): label on the left, field on the
  // right, hint and HTTP warning below across the full width.
  return html`
    <div class="row-carrier settings-group" id="backup-restore-key-group" hidden>
      ${settingRowTemplate({
        label: t('settings.backupRestoreKeyLabel'),
        labelFor: 'backup-restore-key',
        control: html`<input class="form-input" type="password" id="backup-restore-key"
          autocomplete="new-password" autocapitalize="off" spellcheck="false"
          aria-describedby="${keyFieldDescribedBy(protocol)}" />`,
        extra: html`<p class="form-hint" id="${HINT_ID}">${t('settings.backupRestoreKeyHint')}</p
          ><p class="form-hint form-hint--danger" id="${HTTP_ID}" hidden>${t('settings.backupRestoreKeyHttpWarning')}</p>`,
      })}
    </div>`;
}

/** Reasons where the backup's key helps: show the field. */
const SHOW_REASONS = new Set(['backup_key_required', 'backup_key_wrong', 'backup_key_invalid']);
/**
 * Reasons where the file is the problem and not the key: `backup_damaged` only
 * occurs with a key that has been proven correct, `backup_unreadable` also
 * BEFORE its check (e.g. missing read permission while copying) - there the key
 * is not refuted. `backup_corrupt` reports the integrity check after opening
 * (#1422), so for a foreign backup it only comes after re-encrypting with the
 * right key. Field and value stay, so that the second attempt with a freshly
 * fetched file does not fail on retyping. `restore_in_progress` (another restore
 * is still running) says nothing about file or key - here both stay too.
 */
const KEEP_REASONS = new Set(['backup_damaged', 'backup_unreadable', 'backup_corrupt', 'restore_in_progress', 'restore_busy']);

/**
 * What happens to the field after a failed restore.
 * `own_key_missing` resets it: without an own key the server rejects every
 * backup key.
 */
export function keyFieldAfterError(reason: string | undefined): 'show' | 'keep' | 'reset' {
  if (SHOW_REASONS.has(reason as string)) return 'show';
  if (KEEP_REASONS.has(reason as string)) return 'keep';
  return 'reset';
}

/** Joins sentences with a space; after the CJK full stop 。 no space is added. */
function sentences(...parts: string[]): string {
  return parts.reduce((text, part) => (text.endsWith('。') ? text + part : `${text} ${part}`));
}

/** The upload limit from BACKUP_UPLOAD_LIMIT, only as a size ("100mb"). */
const UPLOAD_LIMIT = /^\d+(?:\.\d+)?\s?(?:b|kb|mb|gb)$/i;

type RestoreError = {
  message?: string;
  data?: { reason?: string; error?: string; params?: { limit?: unknown } };
};

/**
 * Reason from server/db.js or server/routes/backup.js -> text. The keys are
 * written out in full, so that the i18n guards find them as a call.
 */
const REASON_TEXT: Readonly<Record<string, (err: RestoreError | undefined) => string>> = Object.freeze({
  // The limit is set in the installation's env; without a readable value the
  // general sentence is preferred over one with a gap.
  backup_file_too_large: (err: RestoreError | undefined) => {
    const limit = err?.data?.params?.limit;
    return typeof limit === 'string' && UPLOAD_LIMIT.test(limit)
      ? t('settings.backupRestoreErrorTooLarge', { limit })
      : t('settings.backupRestoreErrorGeneric');
  },
  backup_key_required: () => t('settings.backupRestoreErrorKeyRequired'),
  // Both texts also name the OTHER outcome, like their server texts
  // (`nenntSchluesselUndAlternative()` in test-db-encryption.js): without a
  // plaintext header the file is either encrypted OR not a database, and SQLite
  // does not say which. The alternative is an own key, so that a test can prove
  // its structure in every language.
  backup_key_wrong: () => sentences(
    t('settings.backupRestoreErrorKeyWrong'),
    t('settings.backupRestoreErrorKeyRightButNotDb'),
    t('settings.backupRestoreErrorNothingChanged'),
  ),
  backup_key_invalid: () => t('settings.backupRestoreErrorKeyInvalid'),
  own_key_missing: () => sentences(
    t('settings.backupRestoreErrorOwnKeyMissing'),
    t('settings.backupRestoreErrorNeverEncrypted'),
    t('settings.backupRestoreErrorNothingChanged'),
  ),
  backup_damaged: () => t('settings.backupRestoreErrorDamaged'),
  backup_unreadable: () => t('settings.backupRestoreErrorUnreadable'),
  // No sentence about the key: a plaintext backup can be hit by this too.
  backup_corrupt: () => t('settings.backupRestoreErrorCorrupt'),
  restore_in_progress: () => t('settings.backupRestoreErrorInProgress'),
  // Work still running; the restore gave up after its deadline (#1431).
  restore_busy: () => t('settings.backupRestoreErrorBusy'),
  // #1909: until then only as the server's English text.
  backup_file_empty: () => t('settings.backupRestoreErrorFileEmpty'),
  backup_not_yuvomi: () => t('settings.backupRestoreErrorNotYuvomi'),
  backup_newer_version: () => t('settings.backupRestoreErrorNewerVersion'),
});

/**
 * Text for the error box after a failed restore.
 *
 * The server writes its information in English and in detail (up to 944
 * characters) - for the log and the command line. In the dialog the `reason`
 * counts: every known reason has a brief, translated text with the next step;
 * an unknown one gets the general text. The server message is NOT appended; it
 * is in the server log, and the texts say so.
 *
 * Without a known `reason`, never the server message (#1909): every case whose
 * next step the page must name (empty file, no Yuvomi database, newer version)
 * carries its reason. The rest goes through errorSentence - offline and rate
 * limiting have their sentence there -, otherwise the general restore text,
 * which points to the server log.
 */
export function restoreErrorText(err: RestoreError | undefined): string {
  const reason = err?.data?.reason;
  return reason && Object.hasOwn(REASON_TEXT, reason)
    ? REASON_TEXT[reason](err)
    : errorSentence(err, 'settings.backupRestoreErrorGeneric');
}

/** Base64 of the UTF-8 bytes - this is how the server expects `X-Backup-Key`. */
export function encodeBackupKey(key: string): string {
  const bytes = new TextEncoder().encode(key);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
