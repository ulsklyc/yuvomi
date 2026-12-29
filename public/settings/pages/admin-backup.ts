/**
 * Module: Settings > Backup (phase 4, R1)
 * Purpose: the sheet and its order: download, the database key, restore, the automatic backups,
 *          the WebDAV target and the commands for the console. Each card draws itself:
 *          public/settings/pages/admin-backup/.
 * Dependencies: lit-html, /utils/lit-draw.ts
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { cliCard } from './admin-backup/cli.ts';
import { databaseKeyCard } from './admin-backup/database-key.ts';
import { bindRestoreEvents, restoreCard } from './admin-backup/restore.ts';
import { loadBackupSchedulerStatus, schedulerCard } from './admin-backup/scheduler.ts';
import { startWebdavCard, webdavCard } from './admin-backup/webdav.ts';

export async function render(container: HTMLElement) {
  draw(container, html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.sectionBackup')}</h2>

      <div class="settings-card settings-backup-card">
        <div class="settings-backup-card__icon">
          <i data-lucide="database-backup" aria-hidden="true"></i>
        </div>
        <div class="settings-backup-card__body">
          <h3 class="settings-card__title">${t('settings.backupDownloadTitle')}</h3>
          <p class="form-hint">${t('settings.backupDownloadHint')}</p>
          <div class="settings-form-actions">
            <a class="btn btn--primary" href="/api/v1/backup/database" download>${t('settings.backupDownloadButton')}</a>
          </div>
        </div>
      </div>
      ${databaseKeyCard()}
      ${restoreCard()}
      ${schedulerCard()}
      ${webdavCard()}
      <div id="backup-cli-host">${cliCard()}</div>
    </section>
  `);
  bindRestoreEvents(container);
  await loadBackupSchedulerStatus(container);
  startWebdavCard(container);
}
