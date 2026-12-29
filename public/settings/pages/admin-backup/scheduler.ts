/**
 * Module: Settings > Backup, the card of the automatic backups (phase 4, R1)
 * Purpose: the plan, the last run that worked, the last failure and the next run (#2525, #2540),
 *          and a backup by hand.
 * Dependencies: lit-html, /api.js, /settings/components.ts, /settings/cron-label.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateTimeText } from '/utils/date-format.ts';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { cronScheduleIntervalMs, formatCronSchedule } from '/settings/cron-label.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { createInfoRow, createRetryState } from '/settings/components.ts';
import { renderDatabaseKeyCard } from './database-key.ts';

type BackupError = {
  timestamp?: string;
  reason?: string | null;
  message?: string;
  [key: string]: unknown;
};

type BackupSchedulerStatus = {
  enabled?: boolean;
  schedule?: string;
  keepCount?: number;
  lastBackup?: { timestamp?: string; success?: boolean; reason?: string } | null;
  lastError?: BackupError | null;
  lastSuccess?: string | null;
  nextRun?: string | null;
  timezone?: string;
  [key: string]: unknown;
};

export function schedulerCard() {
  return html`
    <div class="settings-card" id="backup-scheduler-card">
      <h3 class="settings-card__title">${t('settings.backupSchedulerTitle')}</h3>
      <p class="form-hint">${t('settings.backupSchedulerHint')}</p>
      <div class="settings-info-grid" id="backup-scheduler-info"></div>
    </div>`;
}

// Zeitplan-Zelle: der Klartext trägt die Aussage, der Konfigwert bleibt als
// Beleg daneben stehen. Ohne erkanntes Muster ist der Konfigwert die Aussage.
// Die Uhrzeit kommt aus dem nächsten Lauf in der Haushaltszone - dieselbe, die
// "Nächstes Backup" nennt. Ohne nächsten Lauf steht ebenfalls der Konfigwert.
//
// DER BELEG IST DIE ZEILE AUS DER UMGEBUNG, NICHT NUR DER AUSDRUCK:
// "BACKUP_SCHEDULE=0 2 * * *" unter "Täglich um 03:00" liest sich als das, was
// in der .env steht, nicht als zweite Uhrzeit. Dieselbe Schreibweise auch
// dort, wo der Wert allein steht: er ist dann ebenso Konfiguration.
function scheduleValue({ schedule, nextRun, timezone }: BackupSchedulerStatus) {
  const setting = `BACKUP_SCHEDULE=${schedule ?? ''}`;
  const readable = formatCronSchedule(schedule, nextRun, timezone);
  if (!readable) return { value: setting, code: true };

  // DER BELEG STEHT HINTER "MEHR DAZU" (Critique R24 G6-Einst-P3-4):
  // unter "Taeglich um 02:00" stand "0 2 * * *" fuer jeden sichtbar - ein
  // Beleg fuer wenige, Rauschen fuer alle. Ein natives <details> wie die
  // Hinweise der Blaetter (hintFoldHtml).
  const [value] = elementsOf(html`<span class="settings-info-value__stack"
    ><span>${readable}</span
    ><details class="settings-hint-fold__more"
      ><summary class="settings-hint-fold__summary"
        >${t('settings.hintMore')}<i data-lucide="chevron-down" class="settings-hint-fold__icon" aria-hidden="true"></i
      ></summary
      ><code>${setting}</code
    ></details
  ></span>`);
  return { value, code: false };
}

// Dieselben vier Gruende wie scheduler.lastError.reason
// (server/services/backup-scheduler.js): nie null, wenn lastError es nicht
// ist. Ein Grund ausserhalb dieser Liste faellt auf den Allgemeinsatz zurueck
// statt die Zeile zu verlieren.
const BACKUP_ERROR_REASON_KEYS: Record<string, string> = {
  backup_dir_not_writable: 'settings.backupSchedulerReasonDirNotWritable',
  disk_full: 'settings.backupSchedulerReasonDiskFull',
  backup_verify_failed: 'settings.backupSchedulerReasonVerifyFailed',
  unknown: 'settings.backupSchedulerReasonUnknown',
};

/**
 * Der Satz zu einem Grund, für die Zeile der Karte und für den Toast nach
 * "Jetzt Backup erstellen": beide nennen denselben Fehlschlag.
 * @param {string | null | undefined} reason
 */
function backupReasonSentence(reason: string | null | undefined) {
  return t((reason && BACKUP_ERROR_REASON_KEYS[reason]) || 'common.errorGeneric');
}

// WARUM DER GRUND UND NICHT NUR "fehlgeschlagen": der Admin muss wissen, WAS
// zu tun ist - eine volle Platte und ein unschreibbares BACKUP_DIR verlangen
// Verschiedenes. Ein erfolgreicher Lauf setzt lastError auf null; diese
// Funktion gibt dann null, und die Zeile verschwindet von selbst (#2525). Nur
// `reason` wird gelesen, nie der rohe `message`-Text des Systemfehlers
// (#1909) - der steht im Server-Log.
/** @param {{ timestamp?: string, reason?: string | null, message?: string } | null} lastError */
export function backupErrorRow(lastError: BackupError | null | undefined) {
  if (!lastError) return null;
  return createInfoRow({
    label: t('settings.backupSchedulerLastError'),
    value: backupReasonSentence(lastError.reason),
    tone: 'danger',
  });
}

/**
 * Wann zuletzt ein Backup gelang, oder null. `lastSuccess` überlebt einen
 * Fehlschlag; `lastBackup` ist nur der letzte Lauf und trägt den Zeitpunkt
 * allein dann, wenn dieser Lauf gelang.
 * @param {BackupSchedulerStatus} scheduler
 * @returns {string | null}
 */
function lastSuccessfulBackup(scheduler: BackupSchedulerStatus) {
  if (scheduler.lastSuccess) return scheduler.lastSuccess;
  return scheduler.lastBackup?.success ? (scheduler.lastBackup.timestamp ?? null) : null;
}

/**
 * Ist das letzte gelungene Backup überfällig?
 *
 * Ja, wenn es älter ist als ZWEI Abstände des Zeitplans: ein einzelner
 * ausgefallener Lauf (Neustart zur falschen Minute, ein Update) ist noch kein
 * Befund, zwei in Folge sind einer. Und ja, wenn schon ein Lauf versucht wurde
 * und noch nie einer gelang - dafür braucht es keinen Abstand.
 *
 * Nein bei einem Zeitplan, den `cron-label.js` nicht erkennt: aus einer Liste
 * oder einem Bereich lässt sich kein Abstand ablesen, und eine geratene
 * Warnung auf einer Backup-Seite ist schlimmer als keine.
 *
 * `now` ist ein ZEITPUNKT (Millisekunden), kein Tagesschlüssel: verglichen
 * werden zwei Zeitpunkte, die Haushaltszone spielt dabei keine Rolle.
 * Exportiert für Tests.
 *
 * @param {BackupSchedulerStatus} scheduler
 * @param {number} now
 * @returns {boolean}
 */
export function backupSuccessOverdue(scheduler: BackupSchedulerStatus, now: number) {
  if (!scheduler?.enabled) return false;
  const lastSuccess = lastSuccessfulBackup(scheduler);
  if (!lastSuccess) return Boolean(scheduler.lastBackup?.timestamp);
  const interval = cronScheduleIntervalMs(scheduler.schedule);
  if (interval == null) return false;
  const succeededAt = Date.parse(lastSuccess);
  if (Number.isNaN(succeededAt)) return false;
  return now - succeededAt > 2 * interval;
}

/**
 * Die Zeilen zum Stand der Backups. ZWEI AUSSAGEN, NICHT EINE: "Letztes
 * Backup" ist immer das letzte, das GELANG - das, worauf sich ein Restore
 * stützen kann. Stünde dort nach einem Fehlschlag dessen Datum mit
 * "(fehlgeschlagen)", wäre von der Karte verschwunden, wann zuletzt eines
 * gelang. Der fehlgeschlagene Lauf und sein Grund kommen als eigene Zeilen
 * dazu und gehen mit dem nächsten Erfolg wieder; gelang der letzte Lauf, sagt
 * "Letztes Backup" schon alles.
 *
 * Überfällig trägt die Zeile, um deren Datum es geht: Warnton und ein Satz
 * darunter, kein eigener Block - die Fehlerzeile bleibt das Lauteste der
 * Karte.
 *
 * @param {BackupSchedulerStatus} scheduler
 * @param {number} now
 * @returns {HTMLDivElement[]}
 */
function backupOutcomeRows(scheduler: BackupSchedulerStatus, now: number) {
  const lastSuccess = lastSuccessfulBackup(scheduler);
  const overdue = backupSuccessOverdue(scheduler, now);

  const lastBackupText = lastSuccess
    ? t('settings.backupSchedulerLastSuccess', { date: dateTimeText(lastSuccess) })
    : t('settings.backupSchedulerNever');
  let lastBackupValue: string | HTMLElement = lastBackupText;
  if (overdue && lastSuccess) {
    const [stack] = elementsOf(html`<span class="settings-info-value__stack"
      ><span>${lastBackupText}</span><span>${t('settings.backupSchedulerOverdue')}</span></span>`);
    lastBackupValue = stack;
  }

  const rows = [
    createInfoRow({
      label: t('settings.backupSchedulerLastBackup'),
      value: lastBackupValue,
      tone: overdue ? 'warning' : null,
    }),
  ];

  const { lastBackup } = scheduler;
  if (lastBackup?.timestamp && lastBackup.success === false) {
    rows.push(createInfoRow({
      label: t('settings.backupSchedulerLastAttempt'),
      value: t('settings.backupSchedulerLastFail', { date: dateTimeText(lastBackup.timestamp) }),
    }));
  }

  const errorRow = backupErrorRow(scheduler.lastError ?? null);
  if (errorRow) rows.push(errorRow);
  return rows;
}

/**
 * Der Ton an "Aktiv". Der TEXT stimmt immer, solange der Zeitplan läuft; das
 * GRÜN sagt mehr, nämlich "hier ist nichts zu tun". Neben einer roten
 * Fehlerzeile oder einer Warnung am letzten Backup widerspräche es der Karte,
 * auf der es steht. Der Erfolgston bleibt deshalb nur, solange der letzte Lauf
 * nicht fehlschlug und kein Backup überfällig ist; sonst steht "Aktiv" ohne
 * Ton da. Kein dritter Ton an dieser Zeile: Fehler und Warnung haben ihre
 * eigene.
 * Exportiert für Tests.
 *
 * @param {BackupSchedulerStatus} scheduler
 * @param {number} now
 * @returns {'success' | null}
 */
export function backupStatusTone(scheduler: object, now: number): 'success' | null {
  if (!(scheduler as BackupSchedulerStatus)?.enabled) return null;
  if ((scheduler as BackupSchedulerStatus).lastError || (scheduler as BackupSchedulerStatus).lastBackup?.success === false) return null;
  return backupSuccessOverdue(scheduler as BackupSchedulerStatus, now) ? null : 'success';
}

/**
 * Die Zeile zum nächsten geplanten Lauf, oder null. `nextRun` ist null,
 * solange kein Zeitplan läuft; ein Wert, der kein Zeitpunkt ist, ergäbe eine
 * leere Zeile und bleibt deshalb ebenfalls weg.
 *
 * @param {BackupSchedulerStatus} scheduler
 * @returns {HTMLDivElement | null}
 */
function backupNextRunRow(scheduler: BackupSchedulerStatus) {
  const { nextRun } = scheduler;
  if (!nextRun || Number.isNaN(Date.parse(nextRun))) return null;
  return createInfoRow({
    label: t('settings.backupSchedulerNextRun'),
    value: dateTimeText(nextRun),
  });
}

/** "Jetzt Backup erstellen"; danach zeigt die Karte den Lauf, der gerade war. */
async function triggerBackup(button: HTMLButtonElement, container: HTMLElement) {
  button.disabled = true;
  button.textContent = t('settings.backupSchedulerTriggering');
  try {
    // DIE ANTWORT LESEN: ein fehlgeschlagener Lauf kommt als 200 mit
    // `success: false` zurück, nicht als Fehler. Ungelesen stünde
    // "Backup erfolgreich erstellt." über einer Karte, die gleich
    // darauf den Fehlschlag zeigt. Erfolg ist nur ein ausdrückliches
    // `true`; alles andere nennt den Grund.
    const result = (await api.post('/backup/trigger'))?.data;
    if (result?.success === true) {
      showToast(t('settings.backupSchedulerTriggeredToast'), 'success');
    } else {
      showToast(backupReasonSentence(result?.reason), 'danger');
    }
    // In beiden Fällen: die Zeilen sollen den Lauf zeigen, der gerade war.
    loadBackupSchedulerStatus(container);
  } catch (err) {
    showToast(errorSentence(err), 'danger');
    button.disabled = false;
    button.textContent = t('settings.backupSchedulerTrigger');
  }
}

/**
 * "Automatische Backups" mit Titel, Hinweis und leerem Inhalt liest sich als
 * "es gibt keine" - die gefaehrlichste moegliche Fehldeutung auf einer
 * Backup-Seite. Beide Ladepfade schrieben den Fehler nur in die Konsole
 * (Critique 2026-07-27); `createRetryState` sagt jetzt, dass der Stand
 * unbekannt ist, und bietet den zweiten Versuch an.
 */
export async function loadBackupSchedulerStatus(container: HTMLElement) {
  const infoContainer = container.querySelector('#backup-scheduler-info');
  if (!infoContainer) return;

  const failWithRetry = (error: unknown) => {
    console.error('[Settings] Failed to load backup scheduler status:', error);
    infoContainer.replaceChildren(createRetryState({
      message: loadErrorSentence(error) ?? t('settings.loadError'),
      onRetry: () => loadBackupSchedulerStatus(container),
    }));
  };

  try {
    const res = await api.get('/backup/status');
    const scheduler = res.data?.scheduler;
    // Die Route liefert den Scheduler-Status immer mit; fehlt er, ist die
    // Antwort kaputt und nicht etwa "kein Scheduler eingerichtet".
    if (!scheduler) {
      failWithRetry(new Error(t('settings.loadError')));
      return;
    }

    renderDatabaseKeyCard(container, res.data?.database_key);
    const { enabled, keepCount } = scheduler;
    // EIN "jetzt" für die ganze Karte: der Ton an "Aktiv" und die Warnung am
    // letzten Backup messen dasselbe und dürfen sich nicht widersprechen.
    const now = Date.now();

    const rows = [
      createInfoRow({
        label: t('settings.backupSchedulerStatus'),
        value: enabled ? t('settings.backupSchedulerEnabled') : t('settings.backupSchedulerDisabled'),
        tone: backupStatusTone(scheduler, now),
      }),
    ];

    if (enabled) {
      rows.push(createInfoRow({ label: t('settings.backupSchedulerSchedule'), ...scheduleValue(scheduler) }));
      rows.push(createInfoRow({
        label: t('settings.backupSchedulerKeep'),
        value: t('settings.backupSchedulerKeepCount', { count: keepCount }),
      }));
      rows.push(...backupOutcomeRows(scheduler, now));
      // NACH DEN ERGEBNISSEN, NICHT BEIM ZEITPLAN: die Karte liest sich von
      // gestern nach morgen, und "wann versucht er es wieder" ist die Frage,
      // die ein Fehlschlag aufwirft - die Antwort steht direkt darunter, über
      // dem Knopf, der die Alternative zum Warten ist. Neben "Täglich um
      // 02:00" stünde zweimal fast dasselbe.
      const nextRunRow = backupNextRunRow(scheduler);
      if (nextRunRow) rows.push(nextRunRow);
    }

    draw(infoContainer, html`${rows}${enabled ? html`
      <div class="settings-form-actions">
        <button type="button" class="btn btn--secondary" id="backup-trigger-btn"
          @click=${(event: Event) => triggerBackup(event.currentTarget as HTMLButtonElement, container)}
          >${t('settings.backupSchedulerTrigger')}</button>
      </div>` : nothing}`);
  } catch (err) {
    failWithRetry(err);
  }
}
