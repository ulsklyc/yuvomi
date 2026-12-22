/**
 * Module: Admin Notices
 * Purpose: Push notifications sent to the household's admins about system
 *   events (currently: a failed scheduled backup), as opposed to notices
 *   sent to a task/event/reminder's own recipients.
 * Dependencies: server/services/push.js, server/services/household-members.js
 */

import { pushService as defaultPushService } from './push.js';
import { householdMemberSql } from './household-members.js';
import { resolveHouseholdLocale, translate } from '../utils/i18n.js';
import { createLogger } from '../logger.js';

const log = createLogger('AdminNotices');

/**
 * EIN FEHLGESCHLAGENER SICHERUNGSLAUF MELDET SICH BEI DEN ADMINS (#2519).
 *
 * Ohne diese Meldung faellt die naechtliche Sicherung still aus: gesehen wird
 * das erst, wenn jemand Einstellungen > Sicherung aufschlaegt - also meistens
 * dann, wenn die Sicherung gebraucht wird.
 *
 * DER TEXT DES FEHLERS STEHT NICHT IM PUSH. Er gehoert ins Log, und - seit
 * #2540 - als uebersetzter Satz in Einstellungen > Sicherung. Eine
 * Push-Mitteilung steht auf einem Sperrbildschirm, in der Sprache des
 * Haushalts, und "EACCES: permission denied, open
 * '/backups/yuvomi-backup-...'" ist dort kein Satz - sie sagt DASS und WO
 * nachzusehen ist, der Grund steht in der App.
 *
 * DIE ADMINS ALS HAUSHALTSMITGLIEDER (#1207, householdMemberSql): ein
 * Admin-Konto, das ein Wandtablett oder ein Gast ist, bekommt keine
 * Sicherungsmeldung auf den Flurbildschirm.
 *
 * Best effort: ein Fehler beim Melden wird geloggt und nie weitergeworfen -
 * er darf den aufrufenden Sicherungslauf nicht zusaetzlich zum Scheitern
 * bringen.
 *
 * @param {import('../authorize/index.ts').Database} db
 * @param {Object} [opts]
 * @param {Pick<typeof defaultPushService, 'sendPushToUser'>} [opts.pushService]
 * @returns {Promise<number>} Zahl der Admins, bei denen tatsaechlich eine
 *   Push-Mitteilung zugestellt wurde (sendPushToUser liefert 0 ohne
 *   Abonnement, nicht nur die Zahl der erfuellten Promises)
 */
export async function notifyAdminsOfBackupFailure(db, { pushService = defaultPushService } = {}) {
  try {
    const admins = /** @type {{ id: number }[]} */ (db.prepare(`
      SELECT u.id FROM users u
      WHERE u.role = 'admin' AND ${householdMemberSql('u')}
      ORDER BY u.id ASC
    `).all());
    if (!admins.length) return 0;

    const locale = resolveHouseholdLocale(db);
    const path = [
      translate(locale, 'settings.title'),
      translate(locale, 'settings.domainHousehold'),
      translate(locale, 'settings.pageBackupRestore'),
    ].join(' > ');
    const payload = {
      title: translate(locale, 'settings.backupSchedulerFailedPushTitle'),
      body: translate(locale, 'settings.backupSchedulerFailedPushBody', { path }),
      url: '/settings/admin/backup',
      // EIN EINTRAG, NICHT EINER JE LAUF: zwei Naechte hintereinander
      // gescheitert soll eine Meldung ersetzen, keine zweite daneben legen.
      tag: 'backup-failure',
      priority: 'default',
    };
    // sendPushToUser(db, userId, payload) - ohne das db hier waere's ein
    // falsch verschobener Aufruf, den die lockere `Object`-Typisierung
    // bisher verdeckte (isActiveAccount bekaeme eine Nutzer-id als db).
    const results = await Promise.allSettled(
      admins.map((u) => pushService.sendPushToUser(db, u.id, payload)),
    );
    return results.reduce((sum, r) => sum + (r.status === 'fulfilled' ? r.value : 0), 0);
  } catch (err) {
    log.error('Could not notify the administrators about the failed backup:', err);
    return 0;
  }
}
