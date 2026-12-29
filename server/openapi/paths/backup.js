import { op, withValidationRefusal } from '../helpers.js';

// Typ und Form der WebDAV-Felder (#2810). Was die Seite als `errorCode`
// uebersetzt - `password_required`, `url_invalid` (das Muster
// `^https?://`) und `config_incomplete` -, prueft weiter die Route: die
// Absage des Schemas traegt keinen `errorCode`.
/** @param {string} description */
const optionalText = (description) => ({ type: ['string', 'null'], description });
const WEBDAV_URL = { type: ['string', 'null'], description: 'The server address, starting with `http://` or `https://` (checked by the route, `errorCode: url_invalid`); `null` or `""` removes it.' };
const WEBDAV_ORDER_NOTE = 'A body outside the schema (a value that is not of its type) answers 400 with `reason: "validation"` and `fields`, without `errorCode`.';

/**
 * A JSON body that must be sent (`{}` sent on purpose counts as sent).
 * @param {Record<string, unknown>} properties
 */
const body = (properties) => ({
  required: true,
  description: 'JSON request body. Fields the schema does not name are ignored.',
  content: { 'application/json': { schema: { type: 'object', properties } } },
});

export function backupPaths() {
  return {
    '/api/v1/backup/status': {
      get: op({
        summary: 'Get backup status',
        tag: 'Backup',
        admin: true,
        description: '`database_key` (see DatabaseKeyStatus) says where the database key comes from, never its value; `GET /api/v1/backup/database-key` returns a generated one. '
          + '`scheduler.lastBackup` is the last local run (`timestamp`, `success`, and on a failure `reason` and `error`), `scheduler.lastSuccess` the time of the last run that wrote a verified backup, `scheduler.nextRun` when the schedule fires next (`null` without a running schedule), `scheduler.timezone` the IANA zone the schedule runs in (`TZ`, otherwise `UTC`; `schedule` is wall-clock time there), and `scheduler.lastError` is `null` after a successful run and `{ timestamp, reason, message }` after a failed one. '
          + '`reason` is always one of `backup_dir_not_writable`, `disk_full`, `backup_verify_failed`, `unknown`, and `message` (like `lastBackup.error`) is the fixed English sentence of that reason, never the text of the error - that is in the server log. A client shows its own sentence per `reason`. '
          + 'The three values are stored in the database: they survive a restart, and a restore keeps the ones of this installation.',
      }),
    },
    '/api/v1/backup/database': {
      get: op({
        summary: 'Download database backup',
        tag: 'Backup',
        admin: true,
        description: 'The backup is checked for integrity before it is sent. A backup that fails the check is discarded and answered with 500 and reason `backup_verify_failed`.',
        responses: {
          200: {
            description: 'Database backup file',
            content: {
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/backup/database-key': {
      get: op({
        summary: 'Show the generated database key',
        operationId: 'getDatabaseKey',
        tag: 'Backup',
        admin: true,
        description: 'Returns the DB_ENCRYPTION_KEY that Yuvomi generated on the first start of a new installation and stores in `.secrets/DB_ENCRYPTION_KEY` next to the database (`origin` `stored` or `generated`), so the administrator can keep a copy with the backups: without it, no backup opens once that volume is lost. A key from DB_ENCRYPTION_KEY or DB_ENCRYPTION_KEY_FILE is never returned, it is already in the configuration; then only `origin` and `encrypted` come back. Only for a signed-in browser session: an API token gets 403 with reason `browser_session_required`, a signed-in device 403 with reason `device_credential`. Every response is `Cache-Control: no-store`, each view is logged with the administrator\'s id and never the key, and an administrator gets 10 views per 10 minutes.',
        responses: {
          200: {
            description: 'Origin of the key, and the key itself when Yuvomi generated it',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DatabaseKeyResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          429: { description: 'More than 10 views in 10 minutes' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/backup/restore': {
      post: op({
        summary: 'Restore database backup',
        tag: 'Backup',
        admin: true,
        stateChanging: true,
        description: 'Only for a signed-in browser session: an API token gets 403 with reason `browser_session_required`, before the body is read. A backup carries the encryption of the installation that wrote it. To restore an encrypted backup from ANOTHER installation, send that installation\'s DB_ENCRYPTION_KEY in `X-Backup-Key`: the backup is re-encrypted with this installation\'s own key, and the sent key is used only for this request and never stored. The key is accepted only in this header, never in the URL. If this installation\'s own key already opens the backup, the header is ignored. An installation without a DB_ENCRYPTION_KEY of its own refuses a backup key rather than storing the backup decrypted. Every 400 response may carry a machine-readable `reason`: `backup_key_required` (the backup does not open with this installation\'s key - send `X-Backup-Key`), `backup_key_wrong`, `backup_key_invalid` (header is not base64), `own_key_missing`, `backup_damaged`, `backup_unreadable`, `backup_corrupt` (the integrity check found damage in the backup file), `backup_file_empty` (the request body is empty), `backup_not_yuvomi` (a readable SQLite file without the Yuvomi schema), `backup_newer_version` (written by a newer Yuvomi - update first). A second restore while one is still running is refused with 409 and reason `restore_in_progress`. If syncs, backups or requests are still running after 60 seconds, the restore gives up without changing anything: 503 with reason `restore_busy`. A body larger than BACKUP_UPLOAD_LIMIT is refused with 413, reason `backup_file_too_large` and the limit as `params.limit` (e.g. `"100mb"`). A failed restore leaves this installation unchanged.',
        params: [{
          name: 'X-Backup-Key',
          in: 'header',
          required: false,
          description: 'DB_ENCRYPTION_KEY of the installation that wrote the backup, as base64 of its UTF-8 bytes (for example `printf %s "$OLD_KEY" | base64`). Only for an encrypted backup from another installation. Sent in plain text over HTTP - use HTTPS.',
          schema: { type: 'string', format: 'byte', maxLength: 4096 },
        }],
        requestBody: {
          required: true,
          description: 'Raw database backup file.',
          content: {
            'application/octet-stream': {
              schema: { type: 'string', format: 'binary' },
            },
          },
        },
        responses: {
          200: { description: 'Database restored' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          409: { description: 'Another restore is still running on this instance (reason `restore_in_progress`); nothing was changed' },
          503: { description: 'Still busy after the wait limit (reason `restore_busy`); nothing was changed' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/backup/trigger': {
      post: op({
        summary: 'Run a manual local backup',
        operationId: 'triggerLocalBackup',
        tag: 'Backup',
        admin: true,
        stateChanging: true,
        description: 'Answers 200 also when the backup failed: `data.success` is `false` then, `data.reason` one of `backup_dir_not_writable`, `disk_full`, `backup_verify_failed`, `unknown` and `data.error` the fixed English sentence of that reason. The outcome is what `GET /api/v1/backup/status` shows as `scheduler.lastBackup` afterwards.',
      }),
    },
    '/api/v1/backup/webdav/config': {
      get: op({
        summary: 'Get WebDAV backup configuration',
        tag: 'Backup',
        admin: true,
        description: 'Returns the scheduler WebDAV backup target status with the password masked/omitted.',
      }),
      put: withValidationRefusal(op({
        summary: 'Update WebDAV backup configuration',
        tag: 'Backup',
        admin: true,
        description: `An omitted or empty \`password\` (or the mask \`****\`) keeps the stored one, but only while the server (scheme, host and port) and the \`username\` stay the same. A different server or username without a new password is refused with 400 and \`errorCode: password_required\`, and nothing is saved. A different path on the same server needs no password. Every field left out stays as it is. The scheduled backups go to this server, so a change needs a signed-in browser session: an API token gets 403 with \`reason: browser_session_required\`, unless every value equals what \`GET\` returns and no new \`password\` is sent. ${WEBDAV_ORDER_NOTE}`,
        stateChanging: true,
        requestBody: body({
          enabled: { type: 'boolean', description: 'Whether the scheduled backup also uploads to this server.' },
          url: WEBDAV_URL,
          username: optionalText('`null` or `""` removes it.'),
          password: optionalText('A new password; left out, `""` or the mask `****` keeps the stored one. `null` does not keep it: with a stored password it counts as a change.'),
          remotePath: optionalText('The folder on the server; `null` or `""` means `/yuvomi/backups/`.'),
          keep: { type: 'integer', minimum: 1, description: 'How many backups stay on the server, a whole number from 1.' },
        }),
      })),
    },
    '/api/v1/backup/webdav/test': {
      post: withValidationRefusal(op({
        summary: 'Test WebDAV backup connection',
        tag: 'Backup',
        admin: true,
        description: 'Optional overrides `url`, `username`, `password`, `remotePath`; missing fields fall back to the stored configuration. An override with a different server (scheme, host and port) or username but no new password is refused with 400 and `errorCode: password_required` before any request is made, so the stored password never reaches a server it was not entered for. Missing `url`, `username` or `password` answers 400 with `errorCode: config_incomplete`. A refusal of the server answers 502 with `remote_auth_failed`, `remote_http_status`, `remote_unreachable` or `remote_failed` and the class in `detail` (`HTTP 401`, `ECONNREFUSED`), never the server\'s text. A failure on this server (the database, the local file, a filesystem error) answers 500 with `backup_local_failed`. ' + WEBDAV_ORDER_NOTE,
        stateChanging: true,
        requestBody: body({
          url: WEBDAV_URL,
          username: optionalText('Override of the stored username.'),
          password: optionalText('Override of the stored password; the mask `****` counts as none.'),
          remotePath: optionalText('Override of the stored folder.'),
        }),
      })),
    },
    '/api/v1/backup/webdav/files': {
      get: op({
        summary: 'List remote WebDAV backup files',
        tag: 'Backup',
        admin: true,
        description: 'A refusal of the server answers 502 with `remote_auth_failed`, `remote_http_status`, `remote_unreachable` or `remote_failed` and the class in `detail` (`HTTP 401`, `ECONNREFUSED`), never the server\'s text. A failure on this server (the database, the local file, a filesystem error) answers 500 with `backup_local_failed`.',
      }),
    },
    '/api/v1/backup/webdav/trigger': {
      post: op({
        summary: 'Create and upload a WebDAV backup',
        tag: 'Backup',
        admin: true,
        description: 'A failed local snapshot, or a failure on this server while uploading (the database, the local file, a filesystem error), answers 500 with `backup_local_failed`. A refused upload answers 502 with `remote_auth_failed`, `remote_http_status`, `remote_unreachable` or `remote_failed` and the class in `detail` (`HTTP 507`, `ECONNREFUSED`), never the server\'s text.',
        stateChanging: true,
      }),
    },
  };
}
