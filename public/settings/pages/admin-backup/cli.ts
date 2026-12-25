/**
 * Module: Settings > Backup, the commands for the console (phase 4, R1)
 * Purpose: restore and backup with Docker Compose, folded away at the end of the sheet.
 * Dependencies: lit-html, /settings/components.ts, ./commands.ts
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { elementsOf } from '/utils/lit-draw.ts';
import { createDisclosure } from '/settings/components.ts';
import { BACKUP_COMMANDS, RESTORE_COMMANDS } from './commands.ts';

export function cliCard() {
  const [content] = elementsOf(html`
    <div class="settings-backup-cli">
      <p class="form-hint">${t('settings.backupCliHint')}</p>
      <pre class="settings-code-block"><code>${RESTORE_COMMANDS.join('\n')}</code></pre>
      <p class="form-hint">${t('settings.backupCliForeignKeyHint')}</p>
      <p class="form-hint">${t('settings.backupCliBackupHint')}</p>
      <pre class="settings-code-block"><code>${BACKUP_COMMANDS.join('\n')}</code></pre>
    </div>`);
  return html`<div class="settings-card">${createDisclosure({
    id: 'backup-cli',
    summary: t('settings.backupCliTitle'),
    expanded: false,
    content,
  })}</div>`;
}
