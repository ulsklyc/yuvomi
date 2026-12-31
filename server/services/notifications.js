/**
 * Modul: Notification-Orchestrator
 * Zweck: Reminder an Web Push und externe Notification-Channels fan-outen und Delivery-State pflegen.
 * Abhaengigkeiten: push.js, notification-channels.js, channel-delivery.js
 */
import { createLogger } from '../logger.js';
import { activeAccountSql } from './account-state.js';
import { pushService as defaultPushService } from './push.js';
import { createNotificationChannelStore } from './notification-channels.js';
import { defaultProviders, sendToChannel } from './channel-delivery.js';
import { syncAllBirthdayReminders, withYearlyDayCounts } from './birthdays.js';
import { resolveHouseholdFormats, formatDateKey, translate } from '../utils/i18n.js';
import { moveNoticeFields } from './shopping-move-notices.js';
import { warrantyEndDate } from './inventory-deadlines.js';
import { syncAllPantryExpiryReminders } from './pantry-reminders.js';
import { syncAllCycleReminders } from './cycle-reminders.js';
import { syncAllScheduleReminders } from './schedule-reminders.js';
import { syncAllWasteReminders } from './waste-reminders.js';
import { withoutModulesDeniedToRecipient, withoutSwitchedOffModules } from './reminder-origins.js';
import { actorForUser, authorize, reminderTargetPublicSql, visibleWhere } from '../authorize/index.ts';
import { householdDisabledModules } from './household-modules.js';
import { isHouseholdMember } from './household-members.js';
import { withoutGoneEvents } from './reminder-deleted-occurrence.js';
import { syncAllPreventionReminders } from './prevention-reminders.js';
import { syncAllFastingReminders } from './fasting-reminders.js';
import { syncAllEventRuleReminders } from './event-rule-reminders.js';
import { openTaskReminderSql, remindAtCompareKey, remindAtUtcSql } from '../utils/reminder-schedule.js';
import { todayKey } from '../utils/timezone.js';
import { moveRoutinesOn } from './routines.ts';

const log = createLogger('Notifications');
const APP_NAME = 'Yuvomi';
// Greift nur, wenn die verknuepfte Entitaet inzwischen geloescht wurde: nie den
// App-Namen als Body wiederholen, sonst besteht die Notification nur aus "Yuvomi" (#581).
const FALLBACK_BODY = 'Reminder';
const RETRY_DELAY_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;

// Herkuenfte, deren eine Erinnerung als je eine Zeile pro Person gespeichert ist.
const PER_PERSON_ROW_TYPES = new Set(['document_expiry', 'event', 'waste_pickup']);

function iso(value) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function safeError(error) {
  return String(error?.message || error || 'Notification delivery failed.').slice(0, 500);
}

/**
 * Body einer Abo-Erinnerung: Name, Betrag und Verlaengerungsdatum (#581).
 * Bewusst nur Daten, kein Satzbau - der Server kennt die Sprache des Empfaengers
 * nicht (Locale und Zahlen-/Datumsformat liegen im localStorage des Clients),
 * deshalb ISO-Datum und Betrag mit Waehrungscode statt formulierter Text.
 */
function subscriptionBody(reminder) {
  const parts = [reminder.entity_title];
  const amount = Number(reminder.sub_amount);
  if (Number.isFinite(amount) && reminder.sub_currency) {
    parts.push(`${amount.toFixed(2)} ${reminder.sub_currency}`);
  }
  if (reminder.sub_next_payment_date) parts.push(String(reminder.sub_next_payment_date).slice(0, 10));
  return parts.join(' - ');
}

/**
 * DER TITEL EINER MELDUNG NENNT IHRE HERKUNFT.
 *
 * Die Herkunfts-Regel (Block 2) gibt jeder Meldung ihr Siegel - eine
 * Systembenachrichtigung kann keines tragen: sie hat kein DOM, ihr `icon` zeigt
 * nur ein Teil der Plattformen, und ihr `badge` wird auf Android monochrom
 * maskiert, wodurch der Familienton ohnehin verloren ginge. Was auf JEDER
 * Plattform ankommt, ist der Titel, und der stand bisher app-weit auf „Yuvomi" -
 * also auf dem, was das System darueber ohnehin schon anzeigt. „Kalender" ueber
 * „Zahnarzttermin" beantwortet dieselbe Frage wie das Siegel im Toast.
 *
 * UEBERSETZT UEBER DIE DATENSPRACHE DES HAUSHALTS, nicht ueber die des
 * Empfaengers: die kennt der Server nicht (Locale liegt im localStorage). Das
 * ist dieselbe Sprache, in der er schon Geburtstagstermine ablegt, und dieselbe
 * Quelle - public/locales/*.json ueber utils/i18n.js. Die Keys sind bestehende
 * Modulnamen; eine Meldung braucht dafuer kein eigenes Vokabular.
 */
/*
 * UND DIESELBE HERKUNFT SETZT DAS ZIEL (Critique 2026-08-10).
 *
 * Der Titel nannte das Modul, und der Tipp darauf landete trotzdem im
 * Dashboard: `url` stand fest auf `/reminders`, und diese Route gibt es in
 * `ROUTES` nicht - der Router fiel still auf `/` zurueck, Dokumenttitel
 * „Yuvomi · Yuvomi". Der Befund war schon vorher einer und ist seit der
 * Titel-Herkunft doppelt so teuer: die Meldung sagt jetzt, wo sie herkommt,
 * und schickt den Nutzer trotzdem woandershin.
 *
 * Die Zuordnung stand die ganze Zeit hier - sie wurde nur nicht gefragt. Ein
 * Eintrag traegt beides, Titel und Ziel, damit die zweite Antwort nicht von
 * der ersten wegdriften kann. Push ist der zeitkritischste Pfad der App: wer
 * eine Erinnerung antippt, will an das Ding, nicht an eine Uebersicht.
 *
 * Abonnements zeigen auf ihren Reiter: `/budget` allein oeffnet den zuletzt
 * benutzten. Der Toast fuehrt auf dieselben Seiten (REMINDER_ORIGINS in
 * public/reminders.ts, verglichen in test:fasting-reminders).
 */
export const REMINDER_ORIGINS = {
  task:                   { titleKey: 'nav.tasks',              url: '/tasks' },
  event:                  { titleKey: 'nav.calendar',           url: '/calendar' },
  subscription:           { titleKey: 'subscriptions.tabLabel', url: '/budget?tab=subscriptions' },
  inventory_item:         { titleKey: 'nav.inventory',          url: '/inventory' },
  inventory_tracked_date: { titleKey: 'nav.inventory',          url: '/inventory' },
  pantry_item:            { titleKey: 'nav.pantry',             url: '/pantry' },
  // Beide Zyklus-Herkuenfte teilen sich denselben Titel/Ziel - gleiches
  // Vorbild wie schedule_entry/schedule_extra_entry (Schedule v3), zwei
  // entity_type fuer zwei Sync-Quellen, eine Modul-Beschriftung.
  cycle_period:           { titleKey: 'health.cycle.title',     url: '/health' },
  cycle_log_nudge:        { titleKey: 'health.cycle.title',     url: '/health' },
  // '/schedule/patterns', nicht bloss '/schedule' (S-10, UX-Audit): Schedule
  // hat einen Tab-Deep-Link (public/utils/schedule-tabs.ts) -
  // die Planung ist der Tab, auf dem sowohl die eigene Schicht (Heute-Karte)
  // als auch ihre Ausnahmen/Zusatzschichten stehen.
  schedule_entry:         { titleKey: 'nav.schedule',           url: '/schedule/patterns' },
  schedule_extra_entry:   { titleKey: 'nav.schedule',           url: '/schedule/patterns' },
  // url here is only the fallback used when waste_type_id/waste_date_key are
  // unavailable (entity deleted between sync and delivery) - the normal path
  // overrides it in reminderPayload() with the stable ?type=&date= deep link
  // contract every other Waste projection already uses.
  waste_pickup:           { titleKey: 'nav.waste',              url: '/waste' },
  document_expiry:        { titleKey: 'nav.documents',          url: '/documents' },
  health_prevention_due:  { titleKey: 'health.tabs.prevention', url: '/health/prevention' },
  fasting_goal:           { titleKey: 'health.fasting.title',   url: '/health/fasting' },
  fasting_next_start:     { titleKey: 'health.fasting.title',   url: '/health/fasting' },
  // #1912: der Sprung geht auf die Liste, auf die der Artikel zurueckging
  // (reminderPayload), sonst auf den Einkauf.
  shopping_move_returned: { titleKey: 'nav.shopping',           url: '/shopping' },
  event_rule:             { titleKey: 'nav.calendar',           url: '/calendar' },
  meal:                   { titleKey: 'nav.meals',              url: '/meals' },
};

/**
 * Body einer Garantie-Erinnerung: Gegenstandsname und Garantieende.
 * Gleiche Begruendung wie bei subscriptionBody - reine Daten, kein Satzbau,
 * weil der Server die Sprache des Empfaengers nicht kennt. Faellt das
 * Garantieende nicht berechenbar aus (unplausibles Kaufdatum, geloeschte
 * Felder), bleibt der Name allein stehen statt die Zustellung zu sprengen.
 */
function warrantyBody(reminder) {
  if (!reminder.inv_purchase_date || reminder.inv_warranty_months == null) return reminder.entity_title;
  try {
    return `${reminder.entity_title} - ${warrantyEndDate(reminder.inv_purchase_date, reminder.inv_warranty_months)}`;
  } catch {
    return reminder.entity_title;
  }
}

/**
 * Body einer Fristen-Erinnerung: Gegenstand · Bezeichnung, plus das Datum.
 * Gleiche Begruendung wie subscriptionBody/warrantyBody - reine Daten, kein
 * Satzbau, weil der Server die Sprache des Empfaengers nicht kennt.
 */
function trackedDateBody(reminder) {
  if (!reminder.inv_tracked_date) return reminder.entity_title;
  return `${reminder.entity_title} - ${reminder.inv_tracked_date}`;
}

/**
 * Body einer Ablauf-Erinnerung: Artikelname und Mindesthaltbarkeitsdatum.
 * Gleiche Begruendung wie die drei Funktionen darueber - reine Daten, kein
 * Satzbau, weil der Server die Sprache des Empfaengers nicht kennt.
 */
function pantryExpiryBody(reminder) {
  if (!reminder.pantry_expires_on) return reminder.entity_title;
  return `${reminder.entity_title} - ${reminder.pantry_expires_on}`;
}

/**
 * Body einer Zyklus-Erinnerung: `entity_title` ist bei diesen Arten das rohe
 * `anchor_date` (siehe REMINDER_ORIGINS-Kommentar), kein Name - "Zyklus" mit
 * einem nackten Datum darunter sagt nicht, ob die Periode erwartet wird oder
 * der heutige Tag noch nicht geloggt ist. Anders als
 * subscriptionBody/warrantyBody/... nutzt das hier bewusst translate(locale,
 * ...): reminderPayload() tut das für den Titel schon (Haushaltssprache, der
 * Server kennt die Empfaengersprache nicht), Satzbau fuer den Body ist
 * dieselbe Ausnahme, kein neues Prinzip.
 *
 * PARTNER-BENACHRICHTIGUNG: `entity_type` bleibt 'cycle_period' (siehe
 * cycle-reminders.js#syncPartnerReminder - bewusste Wiederverwendung statt
 * einer vierten Herkunft), aber der Empfänger ist hier NICHT der Eigentümer
 * des Zyklus. `cycle_anchor_kind`/`cycle_owner_name` (siehe SQL unten)
 * unterscheiden den Fall: der Text muss die Person NENNEN und einen echten
 * Satz bilden ("Annas Periode beginnt voraussichtlich am ..."), sonst läse
 * die Partnerperson dieselbe "Deine Periode..."-Meldung wie der Eigentümer
 * selbst. Fehlt der Name (aelterer Anker-Datensatz, oder die Person wurde
 * inzwischen geloescht), faellt der Text auf einen NEUTRALEN Platzhalter
 * zurueck statt faelschlich die eigene Periode der Partnerperson zu behaupten.
 * Preisgegeben wird dabei bewusst nur das Datum, kein Flow-/Symptom-/
 * Log-Inhalt.
 */
function cycleBody(reminder, locale, dateFormat) {
  if (reminder.entity_type === 'cycle_log_nudge') {
    return translate(locale, 'health.cycle.settings.remindLogDaily');
  }
  if (reminder.cycle_anchor_kind === 'partner_period') {
    if (reminder.cycle_owner_name) {
      return translate(locale, 'health.cycle.status.partnerNextPeriod', {
        name: reminder.cycle_owner_name,
        date: formatDateKey(reminder.entity_title, dateFormat),
      });
    }
    return `${translate(locale, 'health.cycle.status.partnerNextPeriodNeutral')} - ${reminder.entity_title}`;
  }
  return `${translate(locale, 'health.cycle.status.nextPeriod')} - ${reminder.entity_title}`;
}

function scheduleEntryBody(reminder) {
  if (!reminder.schedule_start_time) return reminder.entity_title;
  return `${reminder.entity_title} - ${reminder.schedule_start_time}`;
}

/**
 * Body of a Waste pickup reminder: the type name and its raw YYYY-MM-DD
 * pickup date - same reasoning as warrantyBody/trackedDateBody/
 * pantryExpiryBody above (plain data, no sentence, the server doesn't know
 * the recipient's date-format locale).
 */
function wastePickupBody(reminder) {
  if (!reminder.waste_date_key) return reminder.entity_title;
  return `${reminder.entity_title} - ${reminder.waste_date_key}`;
}

/**
 * Body of a document expiry reminder: the document name and its expiry date -
 * same reasoning as warrantyBody/trackedDateBody/pantryExpiryBody above.
 */
function documentExpiryBody(reminder) {
  if (!reminder.doc_expires_at) return reminder.entity_title;
  return `${reminder.entity_title} - ${reminder.doc_expires_at}`;
}

/**
 * Body of a preventive-care reminder: the type/record name, PLUS the subject's
 * name - but only on an INHERITED row (`assigned_from IS NOT NULL`, a
 * caregiver's copy). D6: without the name a caregiver of two people cannot
 * tell which one it is about; on the owner's own row it would just be noise
 * ("Tetanus booster due - Mara" sent to Mara herself says nothing new).
 */
function preventionDueBody(reminder) {
  if (reminder.assigned_from && reminder.prevention_subject_name) {
    return `${reminder.entity_title} - ${reminder.prevention_subject_name}`;
  }
  return reminder.entity_title;
}

function fastingBody(reminder, locale) {
  return translate(locale, reminder.entity_type === 'fasting_goal'
    ? 'health.fasting.goalReached'
    : 'health.fasting.remindNext');
}

/**
 * Body der Meldung "Umzug zurueckgenommen" (#1912): ein ganzer Satz in der
 * Haushaltssprache, aus der Momentaufnahme der Meldung.
 */
function moveReturnedBody(reminder, locale) {
  const notice = reminder.move_notice;
  if (!notice) return reminder.entity_title;
  return translate(locale, notice.reason === 'waited'
    ? 'shopping.moveReturned.waited'
    : 'shopping.moveReturned.refused', {
    item: notice.item_name, back: notice.back_list_name, target: notice.target_list_name,
  });
}

/** @param {any} reminder */
function mealBody(reminder) {
  if (!reminder.note) return reminder.entity_title;
  return `${reminder.entity_title} - ${reminder.note}`;
}

function reminderPayload(reminder, locale, dateFormat) {
  const title = reminder.entity_title || FALLBACK_BODY;
  const origin = REMINDER_ORIGINS[reminder.entity_type];
  let body = title;
  if (reminder.entity_type === 'subscription' && reminder.entity_title) {
    body = subscriptionBody(reminder);
  } else if (reminder.entity_type === 'inventory_item' && reminder.entity_title) {
    body = warrantyBody(reminder);
  } else if (reminder.entity_type === 'inventory_tracked_date' && reminder.entity_title) {
    body = trackedDateBody(reminder);
  } else if (reminder.entity_type === 'pantry_item' && reminder.entity_title) {
    body = pantryExpiryBody(reminder);
  } else if ((reminder.entity_type === 'cycle_period' || reminder.entity_type === 'cycle_log_nudge') && reminder.entity_title) {
    body = cycleBody(reminder, locale, dateFormat);
  } else if ((reminder.entity_type === 'schedule_entry' || reminder.entity_type === 'schedule_extra_entry') && reminder.entity_title) {
    body = scheduleEntryBody(reminder);
  } else if (reminder.entity_type === 'waste_pickup' && reminder.entity_title) {
    body = wastePickupBody(reminder);
  } else if (reminder.entity_type === 'document_expiry' && reminder.entity_title) {
    body = documentExpiryBody(reminder);
  } else if (reminder.entity_type === 'health_prevention_due' && reminder.entity_title) {
    body = preventionDueBody(reminder);
  } else if (reminder.entity_type === 'fasting_goal' || reminder.entity_type === 'fasting_next_start') {
    body = fastingBody(reminder, locale);
  } else if (reminder.entity_type === 'shopping_move_returned') {
    body = moveReturnedBody(reminder, locale);
  } else if (reminder.entity_type === 'meal' && reminder.entity_title) {
    body = mealBody(reminder);
  }
  // Waste is the one entity_type with a real per-occurrence deep link
  // (?type=<id>&date=<date_key>, the same contract every other Waste
  // projection - Dashboard widget, Calendar chip - already uses); every other
  // origin's url is a static page. Falls back to the origin's plain /waste
  // only if the anchor/type vanished between sync and delivery.
  const url = (reminder.entity_type === 'waste_pickup' && reminder.waste_type_id && reminder.waste_date_key)
    ? `/waste?type=${reminder.waste_type_id}&date=${reminder.waste_date_key}`
    : (reminder.entity_type === 'shopping_move_returned' && reminder.move_notice?.back_list_id)
      ? `/shopping?list=${reminder.move_notice.back_list_id}`
      : reminder.entity_type === 'meal'
        ? `/meals?open=${reminder.entity_id}&date=${reminder.meal_date}`
        : (origin ? origin.url : '/');
  return {
    // Ohne bekannte Herkunft bleibt der App-Name: er ist nichtssagend, aber nie
    // falsch - und ein roher `entity_type` im Titel waere beides. Das Ziel
    // faellt aus demselben Grund auf die Uebersicht: sie ist die einzige Seite,
    // die es mit Sicherheit gibt.
    title: origin ? translate(locale, origin.titleKey) : APP_NAME,
    body,
    url,
    tag: `reminder-${reminder.id}`,
    // The row keeps its id when its time moves (#3734): the message for the new
    // time replaces the one still on screen, and has to alert again. A time that
    // was served is not sent twice, so nothing rings again for the same one.
    renotify: true,
    priority: 'default',
  };
}

function upsertPendingDelivery(database, { reminderId, provider, channelId = null, targetKey, nowIso }) {
  database.prepare(`
    INSERT INTO notification_deliveries
      (reminder_id, provider, channel_id, target_key, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'pending', ?, ?)
    ON CONFLICT(reminder_id, provider, target_key) DO NOTHING
  `).run(reminderId, provider, channelId, targetKey, nowIso, nowIso);
  return database.prepare(`
    SELECT * FROM notification_deliveries
    WHERE reminder_id = ? AND provider = ? AND target_key = ?
  `).get(reminderId, provider, targetKey);
}

// ZUSTELLUNGEN, DIE GERADE GESENDET WERDEN (#2942). Ein Lauf liest eine offene
// Zustellung, wartet auf den Push-Dienst oder den Kanal und vermerkt sie erst
// danach. Ein zweiter Lauf in dieser Zeit (der naechste Scheduler-Tick oder ein
// anderer Aufrufer) laese sie noch offen und sendete sie ein zweites Mal. Wer
// sendet, haelt die Zustellung hier fest - vor dem ersten `await` genommen, erst
// nach dem Vermerk geloest; ein Prozess (sync-lock.js), deshalb genuegt der
// Speicher. Je Datenbank, damit ein Tausch beim Restore nichts verwechselt.
/** @type {WeakMap<object, Set<number>>} */
const sendingDeliveries = new WeakMap();

/** @param {object} database @param {number} deliveryId */
function claimDelivery(database, deliveryId) {
  let claimed = sendingDeliveries.get(database);
  if (!claimed) {
    claimed = new Set();
    sendingDeliveries.set(database, claimed);
  }
  if (claimed.has(deliveryId)) return false;
  claimed.add(deliveryId);
  return true;
}

/** @param {object} database @param {number} deliveryId */
function releaseDelivery(database, deliveryId) {
  sendingDeliveries.get(database)?.delete(deliveryId);
}

function shouldAttempt(delivery, nowIso) {
  if (!delivery) return true;
  if (delivery.status === 'sent' || delivery.status === 'skipped') return false;
  if (delivery.status === 'failed' && delivery.next_attempt_at && delivery.next_attempt_at > nowIso) return false;
  return delivery.attempt_count < MAX_ATTEMPTS;
}

function markSent(database, deliveryId, nowIso) {
  database.prepare(`
    UPDATE notification_deliveries
    SET status = 'sent',
        attempt_count = attempt_count + 1,
        last_attempt_at = ?,
        next_attempt_at = NULL,
        sent_at = ?,
        error = NULL,
        updated_at = ?
    WHERE id = ?
  `).run(nowIso, nowIso, nowIso, deliveryId);
}

function markSkipped(database, deliveryId, nowIso, reason) {
  database.prepare(`
    UPDATE notification_deliveries
    SET status = 'skipped',
        next_attempt_at = NULL,
        error = ?,
        updated_at = ?
    WHERE id = ?
  `).run(reason, nowIso, deliveryId);
}

function markFailed(database, deliveryId, now, error) {
  const nowIso = iso(now);
  const row = database.prepare('SELECT attempt_count FROM notification_deliveries WHERE id = ?').get(deliveryId);
  const nextAttempt = (row?.attempt_count ?? 0) + 1;
  const exhausted = nextAttempt >= MAX_ATTEMPTS;
  database.prepare(`
    UPDATE notification_deliveries
    SET status = ?,
        attempt_count = ?,
        last_attempt_at = ?,
        next_attempt_at = ?,
        error = ?,
        updated_at = ?
    WHERE id = ?
  `).run(
    exhausted ? 'skipped' : 'failed',
    nextAttempt,
    nowIso,
    exhausted ? null : iso(new Date(now.getTime() + RETRY_DELAY_MS)),
    safeError(error),
    nowIso,
    deliveryId
  );
  return exhausted ? 'skipped' : 'failed';
}

function allKnownDeliveriesComplete(database, reminderId, expectedTargets) {
  if (expectedTargets.length === 0) return true;
  const rows = database.prepare(`
    SELECT provider, target_key, status
    FROM notification_deliveries
    WHERE reminder_id = ?
  `).all(reminderId);
  const byKey = new Map(rows.map((row) => [`${row.provider}:${row.target_key}`, row.status]));
  return expectedTargets.every((target) => {
    const status = byKey.get(`${target.provider}:${target.targetKey}`);
    return status === 'sent' || status === 'skipped';
  });
}

export function createNotificationService({ providers = defaultProviders, channelStore } = {}) {
  /**
   * @param {{ db: import('../authorize/index.ts').Database, channel?: any, payload?: any, fetchImpl?: Function }} opts -
   *   `db` is the connection of the calling request; `fetchImpl` carries no
   *   default here: channel-delivery.js holds the only one.
   */
  async function testChannel({ db, channel, payload, fetchImpl }) {
    return sendToChannel({ db, channel, payload, fetchImpl, providers });
  }

  return { providers, channelStore, testChannel };
}

/** @param {any} activeDb @param {Date} now */
function syncBirthdayAndFastingReminders(activeDb, now) {
  // Ohne Ehemalige (#1381): ihre Erinnerungen legt kein Abgleich neu an.
  const users = activeDb.prepare(`SELECT id FROM users WHERE ${activeAccountSql('users')}`).all();
  for (const user of users) {
    try {
      syncAllBirthdayReminders(activeDb, user.id, now);
    } catch (err) {
      log.error(`Birthday sync failed for user ${user.id}:`, err?.message || err);
    }
  }

  // Fasting permission revocation is a delivery boundary. A failed
  // reconciliation must fail closed for fasting without silencing unrelated
  // reminders in the same household.
  let fastingSyncFailed = false;
  try {
    syncAllFastingReminders(activeDb, now);
  } catch (err) {
    fastingSyncFailed = true;
    log.error('Fasting reminder sync failed:', err?.message || err);
  }
  return fastingSyncFailed;
}

/** @param {any} activeDb @param {string} nowIso @param {boolean} fastingSyncFailed */
function prepareDueReminderReader(activeDb, nowIso, fastingSyncFailed) {
  const dueStatement = activeDb.prepare(`
    SELECT r.id, r.created_by, r.entity_type, r.entity_id, r.remind_at, r.assigned_from, r.note,
       CASE WHEN r.entity_type = 'meal' THEN (SELECT date FROM meals WHERE id = r.entity_id) END AS meal_date,
      -- Sieht JEDER das Ziel dieser Zeile? Davon haengt ab, ob sie in einen
      -- Kanal des ganzen Haushalts darf (siehe die Kanalwahl in der Schleife).
      CASE WHEN ${reminderTargetPublicSql(activeDb, 'r')} THEN 1 ELSE 0 END AS target_public,
      CASE r.entity_type
        WHEN 'task'  THEN (SELECT title FROM tasks           WHERE id = r.entity_id)
        WHEN 'event' THEN (SELECT title FROM calendar_events WHERE id = r.entity_id)
        WHEN 'subscription' THEN (SELECT name FROM budget_subscriptions WHERE id = r.entity_id)
        WHEN 'inventory_item' THEN (SELECT name FROM inventory_items WHERE id = r.entity_id)
        WHEN 'inventory_tracked_date' THEN (
          SELECT ii.name || ' · ' || d.label
          FROM inventory_item_dates d JOIN inventory_items ii ON ii.id = d.item_id
          WHERE d.id = r.entity_id
        )
        WHEN 'pantry_item' THEN (SELECT name FROM pantry_items WHERE id = r.entity_id)
        WHEN 'cycle_period' THEN (SELECT anchor_date FROM cycle_reminder_anchors WHERE id = r.entity_id)
        WHEN 'cycle_log_nudge' THEN (SELECT anchor_date FROM cycle_reminder_anchors WHERE id = r.entity_id)
        WHEN 'schedule_entry' THEN (
          SELECT t.name FROM schedule_reminder_entries e JOIN schedule_shift_types t ON t.id = e.shift_type_id
          WHERE e.id = r.entity_id
        )
        WHEN 'schedule_extra_entry' THEN (
          SELECT t.name FROM schedule_extra_shifts e JOIN schedule_shift_types t ON t.id = e.shift_type_id
          WHERE e.id = r.entity_id
        )
        WHEN 'waste_pickup' THEN (
          SELECT t.name FROM waste_reminder_entries e JOIN waste_types t ON t.id = e.type_id
          WHERE e.id = r.entity_id
        )
        WHEN 'document_expiry' THEN (SELECT name FROM family_documents WHERE id = r.entity_id)
        WHEN 'health_prevention_due' THEN (
          SELECT COALESCE(t.name, pr.name) FROM health_prevention_records pr
          LEFT JOIN health_prevention_types t ON t.id = pr.type_id
          WHERE pr.id = r.entity_id
        )
        WHEN 'event_rule' THEN (
          SELECT ce.title FROM calendar_rule_reminder_entries a
          JOIN calendar_events ce ON ce.id = COALESCE(
            (SELECT ov.id FROM calendar_events ov
             WHERE ov.recurrence_parent_id = a.event_id AND ov.recurrence_id = a.occurrence_key
             LIMIT 1),
            a.event_id
          )
          WHERE a.id = r.entity_id
        )
        WHEN 'meal' THEN (SELECT title FROM meals WHERE id = r.entity_id)
      END AS entity_title,
      -- Unterscheidet die eigene Perioden-Erinnerung von der an eine
      -- Partnerperson weitergereichten (gleicher entity_type, siehe
      -- cycleBody() oben). Der Anzeigename des Zyklus-Eigentümers selbst wird
      -- BEWUSST NICHT hier mitgeholt (kein JOIN auf users in dieser
      -- Sammelabfrage) - jeder entity_type-Zweig wird beim .prepare() geprüft,
      -- unabhängig davon, ob eine konkrete Zeile ihn trifft (siehe
      -- test/test-notifications.js' eigene, bewusst minimale users-Fixture,
      -- die kein display_name führt). Der Name wird stattdessen weiter unten
      -- verzögert und nur für tatsächliche 'partner_period'-Zeilen geholt.
      CASE WHEN r.entity_type = 'cycle_period'
        THEN (SELECT kind FROM cycle_reminder_anchors WHERE id = r.entity_id) END AS cycle_anchor_kind,
      CASE WHEN r.entity_type = 'inventory_item'
        THEN (SELECT purchase_date FROM inventory_items WHERE id = r.entity_id) END AS inv_purchase_date,
      CASE WHEN r.entity_type = 'inventory_item'
        THEN (SELECT warranty_months FROM inventory_items WHERE id = r.entity_id) END AS inv_warranty_months,
      CASE WHEN r.entity_type = 'inventory_tracked_date'
        THEN (SELECT date FROM inventory_item_dates WHERE id = r.entity_id) END AS inv_tracked_date,
      CASE WHEN r.entity_type = 'pantry_item'
        THEN (SELECT expires_on FROM pantry_items WHERE id = r.entity_id) END AS pantry_expires_on,
      CASE
        WHEN r.entity_type = 'schedule_entry' THEN (
          SELECT t.start_time FROM schedule_reminder_entries e JOIN schedule_shift_types t ON t.id = e.shift_type_id
          WHERE e.id = r.entity_id
        )
        WHEN r.entity_type = 'schedule_extra_entry' THEN (
          SELECT t.start_time FROM schedule_extra_shifts e JOIN schedule_shift_types t ON t.id = e.shift_type_id
          WHERE e.id = r.entity_id
        )
      END AS schedule_start_time,
      CASE WHEN r.entity_type = 'waste_pickup'
        THEN (SELECT type_id FROM waste_reminder_entries WHERE id = r.entity_id) END AS waste_type_id,
      CASE WHEN r.entity_type = 'waste_pickup'
        THEN (SELECT date_key FROM waste_reminder_entries WHERE id = r.entity_id) END AS waste_date_key,
      CASE WHEN r.entity_type = 'subscription'
        THEN (SELECT amount FROM budget_subscriptions WHERE id = r.entity_id) END AS sub_amount,
      CASE WHEN r.entity_type = 'subscription'
        THEN (SELECT currency FROM budget_subscriptions WHERE id = r.entity_id) END AS sub_currency,
      CASE WHEN r.entity_type = 'subscription'
        THEN (SELECT next_payment_date FROM budget_subscriptions WHERE id = r.entity_id)
        END AS sub_next_payment_date,
      CASE WHEN r.entity_type = 'document_expiry'
        THEN (SELECT expires_at FROM family_documents WHERE id = r.entity_id) END AS doc_expires_at,
      -- NUR fuer den Subjekt-Namen (D6) gebraucht - reminderPayload() zeigt ihn
      -- ausschliesslich, wenn assigned_from gesetzt ist (geerbte Zeile).
      CASE WHEN r.entity_type = 'health_prevention_due' THEN (
        SELECT u.display_name FROM health_prevention_records pr
        JOIN users u ON u.id = pr.user_id
        WHERE pr.id = r.entity_id
      ) END AS prevention_subject_name
    FROM reminders r
    -- Als Zeitpunkt verglichen, nicht als Text (#1364): eine roh gespeicherte
    -- Zeile mit Offset kam sonst um genau diesen Offset zu spaet oder zu frueh.
    WHERE r.dismissed = 0 AND r.pushed_at IS NULL AND ${remindAtUtcSql('r.remind_at')} <= ?
      -- Kein Push an eine Aufgabe/einen Termin, den es nicht mehr gibt. Seit
      -- Migration v217 raeumen zwei AFTER-DELETE-Trigger diese Erinnerungen mit
      -- ab; der Verweis bleibt aber ein weicher (kein Fremdschluessel auf
      -- tasks/calendar_events), und ohne diesen Riegel waere das Ergebnis eine
      -- Meldung mit Titel "Aufgaben" und LEEREM Text - entity_title ist bei
      -- einer verwaisten Zeile NULL, und reminderPayload() reicht ihn direkt
      -- als Body durch. routes/reminders.js#/pending traegt denselben Riegel.
      -- Eine Aufgabe muss es nicht nur geben, sie muss auch offen sein (#2721):
      -- das Aufraeumen oben laeuft einmal je Lauf, diese Bedingung auch in der
      -- Frage vor jedem Senden (dueNow), also auch fuer eine Aufgabe, die erst
      -- waehrend des Versands abgehakt wird.
      AND ${openTaskReminderSql('r')}
      AND (r.entity_type != 'event' OR EXISTS (SELECT 1 FROM calendar_events WHERE id = r.entity_id))
      AND (r.entity_type != 'event_rule' OR EXISTS (
        SELECT 1 FROM calendar_rule_reminder_entries a
        JOIN calendar_events ce ON ce.id = a.event_id
        WHERE a.id = r.entity_id
      ))
      AND (r.entity_type != 'meal' OR EXISTS (SELECT 1 FROM meals WHERE id = r.entity_id))
      -- Kein Titel an jemanden, der die Zeile nicht sieht - dieselbe Klausel
      -- wie in routes/reminders.js#/pending (authorize/rows/reminders.ts).
      -- Die Zeile bleibt ausstehend (pushed_at leer) und geht raus, sobald
      -- der Empfaenger ihr Ziel wieder sieht. Der Filter steht in der Abfrage
      -- und damit vor Push UND Kanaelen.
      AND ${visibleWhere('reminders', 'r', 'r.created_by', { database: activeDb })}
      -- NICHTS GEHT AN EIN EHEMALIGES KONTO (#1381). Das Deaktivieren loescht
      -- die offenen Erinnerungen, Push-Abos und eigenen Kanaele des Kontos;
      -- einer der Abgleiche oben kann eine Zeile aber neu anlegen, und fuer
      -- eine oeffentliche Zeile kaeme sonst auch der Haushaltskanal in Frage.
      -- Der Filter steht in der Abfrage und damit vor Push UND Kanaelen.
      AND EXISTS (SELECT 1 FROM users recipient WHERE recipient.id = r.created_by AND ${activeAccountSql('recipient')})
      -- Alle faelligen Zeilen, oder nur die eine, die die Schleife vor dem
      -- Senden noch einmal fragt (#2942, siehe dueNow()).
      AND (? IS NULL OR r.id = ?)
    ORDER BY r.remind_at ASC
  `);

  // EIN ABGESCHALTETES MODUL MELDET SICH NICHT (#1279). Die Syncs oben raeumen
  // nur die Quellen ab, die sie selbst herstellen; eine Aufgabe, ein Termin, ein
  // Abo, ein Inventar-Datum oder ein Dokument kam bis hierher durch, und der Tipp
  // auf die Meldung oeffnete eine Seite, die der Routen-Guard abweist. Die Zeile
  // bleibt ausstehend (pushed_at bleibt leer) und geht nach dem Wiedereinschalten
  // raus - siehe withoutSwitchedOffModules() fuer den Grund. Synchron direkt
  // nach dem Lesen, vor dem ersten `await` der Schleife.
  //
  // UND EIN ENTZOGENES MODUL MELDET SICH AUCH NICHT (#1289). Zweite Achse,
  // gleiche Stelle: `GET /reminders/pending` fragte die Rechte des Mitglieds
  // laengst, Push und Kanaele nicht - wer `tasks`/`budget`/`documents` verloren
  // hatte, sah den Toast nicht mehr und bekam Titel, Betrag und Datum trotzdem
  // aufs Telefon. Beide Filter synchron hintereinander, damit zwischen Lesen
  // und Urteil kein Yield-Punkt liegt.
  //
  // UND EIN GELOESCHTES ERSTES VORKOMMEN MELDET SICH NICHT (#2470): dieselbe
  // Pruefung wie in `/pending` und `/upcoming`, ebenfalls synchron an dieser
  // Stelle (services/reminder-deleted-occurrence.js).
  //
  // UND ALLES DAS GILT NOCH IM AUGENBLICK DES SENDENS (#2942). Die Schleife
  // unten wartet je Ziel auf den Push-Dienst oder den Kanal; Erinnerung N geht
  // erst nach den Wartezeiten aller vorigen raus. Wird sie in der Zeit geloescht,
  // erledigt, verschoben, ihr Modul abgeschaltet oder entzogen oder ihr erstes
  // Vorkommen geloescht, darf sie nicht mehr raus. Deshalb fragt die Schleife
  // vor jedem Ziel und vor dem Vermerk `pushed_at` dieselbe Funktion fuer genau
  // diese Zeile noch einmal - synchron, ohne `await` bis zum Festhalten der
  // Zustellung. Eine Funktion fuer beide Fragen, damit sie nie auseinanderlaufen.
  /** @param {number | null} [onlyId] */
  const dueNow = (onlyId = null) => withYearlyDayCounts(activeDb, withoutGoneEvents(activeDb, withoutModulesDeniedToRecipient(
    activeDb,
    withoutSwitchedOffModules(activeDb, dueStatement.all(remindAtCompareKey(nowIso), onlyId, onlyId)),
  ))).filter((row) => !fastingSyncFailed
    || (row.entity_type !== 'fasting_goal' && row.entity_type !== 'fasting_next_start'));
  return dueNow;
}

// Nur fuer eine tatsaechliche Partner-Erinnerung geholt - siehe
// Kommentar an cycle_anchor_kind oben. Ein eigener kleiner Query statt Teil
// der Sammelabfrage, damit die (in Produktion immer vorhandene)
// users.display_name-Spalte nicht in JEDEM Lauf mitgeprepared werden muss.
/** @param {any} activeDb @param {any} reminder */
function cycleOwnerName(activeDb, reminder) {
  if (reminder.entity_type !== 'cycle_period' || reminder.cycle_anchor_kind !== 'partner_period') return null;
  try {
    return activeDb.prepare(`
        SELECT u.display_name AS name FROM cycle_reminder_anchors a
        JOIN users u ON u.id = a.user_id WHERE a.id = ?
      `).get(reminder.entity_id)?.name || null;
  } catch {
    return null;
  }
}

// EINE ERINNERUNG, EINE MELDUNG IM HAUSHALTSKANAL (#1705). Ein Dokument erinnert
// die Ablegende und die Person, um die es geht, ein Termin jede zugewiesene
// Person, eine Abholung jede Person mit eingeschalteter Erinnerung an den Typ,
// mit je einer Zeile; alle Zeilen sehen denselben Haushaltskanal, und
// der hoerte dieselbe Sache mehrfach. Ein anderer `remind_at` ist eine eigene
// Auskunft und meldet sich weiter.
// Gefragt wird nach den Zustellungen und nicht nur innerhalb dieses Laufs:
// eine Zeile kann spaeter dran sein, etwa nach der Rueckgabe eines Modulrechts.
// Es zaehlt nur eine angekommene Meldung: ein Fehlschlag darf nicht reichen,
// sonst schalten sich zwei Zeilen in der Wiederholung gegenseitig stumm.
// Eine Abholung hat je Person einen eigenen Anker (waste_reminder_entries),
// dieselbe Sache ist dort also Typ + Tag, nicht die entity_id.
/** @param {any} activeDb @param {any} reminder @param {any} channel */
function householdChannelHeardReminder(activeDb, reminder, channel) {
  if (!PER_PERSON_ROW_TYPES.has(reminder.entity_type)) return false;
  const isWaste = reminder.entity_type === 'waste_pickup';
  const sameTarget = isWaste
    ? 'sibling.entity_id IN (SELECT id FROM waste_reminder_entries WHERE type_id = ? AND date_key = ?)'
    : 'sibling.entity_id = ?';
  const targetParams = isWaste ? [reminder.waste_type_id, reminder.waste_date_key] : [reminder.entity_id];
  return Boolean(activeDb.prepare(`
      SELECT 1 FROM notification_deliveries nd
      JOIN reminders sibling ON sibling.id = nd.reminder_id
      WHERE nd.target_key = ?
        AND nd.status = 'sent'
        AND sibling.entity_type = ?
        AND ${sameTarget}
        AND sibling.remind_at = ?
        AND sibling.id != ?
      LIMIT 1
    `).get(`channel:${channel.id}`, reminder.entity_type, ...targetParams, reminder.remind_at, reminder.id));
}

/** @typedef {{ listEnabledChannelsForUser(userId: number): any[] }} ReminderChannelStore */

// Die Kanaele, die eine Zeile hoeren duerfen - beim Planen der Ziele und noch
// einmal vor jedem Kanal-Ziel (#2942), mit derselben Regel.
/** @param {any} activeDb @param {ReminderChannelStore} store @param {any} reminder */
function channelsHearing(activeDb, store, reminder) {
  return store.listEnabledChannelsForUser(reminder.created_by)
    // Allowlist: fuer eine nicht oeffentliche Zeile zaehlt nur ein Kanal, der
    // ausdruecklich der Person gehoert - ein Kanal ohne oder mit unbekanntem
    // `scope` gilt als Haushaltskanal.
    .filter((channel) => reminder.target_public || channel.scope === 'user')
    .filter((channel) => channel.scope === 'user' || !householdChannelHeardReminder(activeDb, reminder, channel));
}

/** @param {any} activeDb @param {any} reminder @param {string} locale @param {string} dateFormat */
function prepareReminderPayload(activeDb, reminder, locale, dateFormat) {
  reminder.cycle_owner_name = cycleOwnerName(activeDb, reminder);
  if (reminder.entity_type === 'shopping_move_returned') {
    reminder.move_notice = moveNoticeFields(activeDb, reminder.entity_id);
    if (reminder.move_notice) reminder.entity_title = reminder.move_notice.item_name;
  }
  return reminderPayload(reminder, locale, dateFormat);
}

/** @param {any} activeDb @param {ReminderChannelStore} store @param {any} reminder */
function planReminderTargets(activeDb, store, reminder) {
  // EIN KANAL DES HAUSHALTS IST EIN LESER WIE JEDER ANDERE. Er bekam jede
  // faellige Erinnerung jedes Mitglieds mit Titel - auch die an eine private
  // Aufgabe, an einen Termin nur fuer die Zugewiesenen, an ein privates Abo.
  // Anlegen kann so einen Kanal nur ein Admin (routes/notifications.js), und
  // genau vor dem verbirgt `private` die Zeile ebenfalls: die Sichtbarkeit
  // kennt keinen Admin-Bypass (#474). In den Haushaltskanal geht deshalb nur,
  // was jeder sehen darf; alles andere bleibt bei Web Push und den Kanaelen,
  // die der Person selbst gehoeren (`scope = 'user'`).
  //
  // WER WEDER PUSH NOCH EINEN EIGENEN KANAL HAT, bekommt fuer so eine Zeile
  // keine Meldung nach draussen - der Toast in der App (`/pending`) zeigt
  // sie weiter. Die Zeile gilt dann als erledigt (kein Ziel, nichts offen),
  // sonst liefe sie in jedem Durchgang wieder an.
  const channels = channelsHearing(activeDb, store, reminder);
  const pushCount = activeDb.prepare('SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_id = ?').get(reminder.created_by).c;
  const targets = [];
  if (pushCount > 0) {
    targets.push({ provider: 'webpush', channelId: null, targetKey: `user:${reminder.created_by}`, send: 'webpush' });
  }
  for (const channel of channels) {
    targets.push({
      provider: channel.provider,
      channelId: channel.id,
      targetKey: `channel:${channel.id}`,
      channel,
      send: 'provider',
    });
  }
  return targets;
}

/**
 * @param {any} activeDb - the connection of the run, read once at its entry (S-E3)
 * @param {{
 *   pushService?: typeof defaultPushService, channelStore?: any,
 *   providers?: typeof defaultProviders, now?: Date, fetchImpl?: Function,
 * }} [opts] - `fetchImpl` is for tests; without it the delivery takes the SSRF-guarded
 *   fetch that channel-delivery.js sets as the default for every sender.
 */
export async function processDueNotifications(activeDb, {
  pushService = defaultPushService,
  channelStore,
  providers = defaultProviders,
  now = new Date(),
  fetchImpl,
} = {}) {
  const nowIso = iso(now);
  const store = channelStore || createNotificationChannelStore({ db: activeDb });

  const fastingSyncFailed = syncBirthdayAndFastingReminders(activeDb, now);

  // DER BESTAND ZIEHT HIER NACH, nicht erst beim naechsten Anfassen. Der
  // Router legt die Erinnerung eines Artikels beim Speichern an - aber ein
  // Vorrat, der schon vor diesem Feature im Regal stand, ist nie gespeichert
  // worden und haette nie gemeldet. Gleiche Bauart und gleiche Stelle wie der
  // Geburtstags-Sync darueber: idempotent, ohne Zustand, bei jedem Lauf erneut.
  // Haushaltsweit statt je Nutzer - der Vorrat gehoert dem Haushalt.
  try {
    syncAllPantryExpiryReminders(activeDb, now);
  } catch (err) {
    log.error('Pantry expiry sync failed:', err?.message || err);
  }

  // Gleiche Stelle, gleiche Bauart: ein rollierendes Fenster je Nutzer statt
  // haushaltweit, weil der Zyklus (anders als der Vorrat) persoenlich ist.
  try {
    syncAllCycleReminders(activeDb, now);
  } catch (err) {
    log.error('Cycle reminder sync failed:', err?.message || err);
  }
  // haushaltweit, weil der Schichtplan (anders als der Vorrat) persoenlich ist.
  try {
    syncAllScheduleReminders(activeDb, now);
  } catch (err) {
    log.error('Schedule reminder sync failed:', err?.message || err);
  }
  // Gleiche Stelle, gleiche Bauart: je Nutzer, weil eine Waste-Erinnerung eine
  // persoenliche Typ-Auswahl ist (waste_reminder_settings), nicht haushaltweit
  // wie der Vorrat.
  try {
    syncAllWasteReminders(activeDb, now);
  } catch (err) {
    log.error('Waste reminder sync failed:', err?.message || err);
  }
  // Same spot, same shape: household-wide is wrong here too - the anchor is a
  // per-subject record, and the D6 caregiver fan-out is per-subject as well.
  try {
    syncAllPreventionReminders(activeDb, now);
  } catch (err) {
    log.error('Prevention reminder sync failed:', err?.message || err);
  }
  // Per-synced-calendar reminder rules for assigned members (#1408).
  try {
    syncAllEventRuleReminders(activeDb, now);
  } catch (err) {
    log.error('Event rule reminder sync failed:', err instanceof Error ? err.message : err);
  }

  // A routine whose turn has passed takes its reminders along (#1713), with or
  // without anybody opening the app. One that is due and not sent yet goes out
  // first, in this run; its routine moves on in the next.
  try {
    moveRoutinesOn(activeDb, todayKey(activeDb, now), now);
  } catch (err) {
    log.error('Moving routines on failed:', err instanceof Error ? err.message : err);
  }

  // EINE ERLEDIGTE ODER ABGELEGTE AUFGABE ERINNERT NICHT. Eine Erinnerung, die
  // faellig wurde, waehrend die Aufgabe zu war, gilt als verpasst: sie wird hier
  // verworfen (`dismissed`, wie vom Aufrufer per Hand), nicht nur uebersprungen.
  // Eine uebersprungene Zeile behielte `pushed_at = NULL` und ginge beim
  // Wiederoeffnen der Aufgabe sofort raus - und `/pending` zeigte sie als Toast.
  // Eine Erinnerung, die noch nicht faellig ist, bleibt unberuehrt: wird die
  // Aufgabe vor der Faelligkeit wieder geoeffnet, kommt sie zur Faelligkeit.
  // `openTaskReminderSql()` (utils/reminder-schedule.js) haelt die Bedingung
  // fuer die Lesewege und fuer die Abfrage unten.
  try {
    activeDb.prepare(`
      UPDATE reminders SET dismissed = 1
      WHERE dismissed = 0 AND pushed_at IS NULL AND entity_type = 'task'
        AND ${remindAtUtcSql('remind_at')} <= ?
        AND EXISTS (
          SELECT 1 FROM tasks
          WHERE id = reminders.entity_id AND (status = 'done' OR archived_at IS NOT NULL)
        )
    `).run(remindAtCompareKey(nowIso));
  } catch (err) {
    log.error('Done-task reminder sweep failed:', err instanceof Error ? err.message : err);
  }

  const dueNow = prepareDueReminderReader(activeDb, nowIso, fastingSyncFailed);
  const due = dueNow();

  const counters = { due: due.length, attempted: 0, sent: 0, failed: 0, skipped: 0 };
  const markPushed = activeDb.prepare('UPDATE reminders SET pushed_at = ? WHERE id = ?');
  // Einmal je Lauf, nicht je Meldung: die Datensprache und das Datumsformat
  // gehoeren dem Haushalt (cycleBody() braucht beide fuer die
  // Partner-Erinnerung, siehe dort).
  const { locale, dateFormat } = resolveHouseholdFormats(activeDb);

  for (const reminder of due) {
    const payload = prepareReminderPayload(activeDb, reminder, locale, dateFormat);
    // The note of a meal reminder is its owner's text (#1702). A household channel
    // may name the meal, which everybody sees, and leaves the note out.
    const householdPayload = reminder.note
      ? prepareReminderPayload(activeDb, { ...reminder, note: null }, locale, dateFormat)
      : payload;
    const targets = planReminderTargets(activeDb, store, reminder);

    // Ziele, die beim Senden nicht mehr zaehlen (#2942): der Vermerk `pushed_at`
    // wartet nicht auf sie.
    const droppedTargets = new Set();
    let stillDue = true;
    for (const target of targets) {
      // Vor jedem Ziel noch einmal, ohne `await` bis zum Festhalten der
      // Zustellung (#2942): ist die Zeile nicht mehr faellig, geht nichts mehr
      // raus und es entsteht keine Zustellzeile.
      const current = dueNow(reminder.id)[0];
      if (!current) {
        stillDue = false;
        break;
      }
      if (target.send === 'provider') {
        // Der Kanal ebenso: noch eingeschaltet, Scope- und Gehoert-Regel
        // gelten noch - gegen die Zeile, wie sie jetzt ist.
        const channel = channelsHearing(activeDb, store, current).find((/** @type {any} */ candidate) => candidate.id === target.channelId);
        if (!channel) {
          droppedTargets.add(target);
          continue;
        }
        target.channel = channel;
      }
      const delivery = upsertPendingDelivery(activeDb, {
        reminderId: reminder.id,
        provider: target.provider,
        channelId: target.channelId,
        targetKey: target.targetKey,
        nowIso,
      });
      if (!shouldAttempt(delivery, nowIso)) continue;
      if (!claimDelivery(activeDb, delivery.id)) continue;

      counters.attempted += 1;
      try {
        if (target.send === 'webpush') {
          const sent = await pushService.sendPushToUser(activeDb, reminder.created_by, payload);
          if (sent > 0) {
            markSent(activeDb, delivery.id, nowIso);
            counters.sent += 1;
          } else {
            markSkipped(activeDb, delivery.id, nowIso, 'No active Web Push subscriptions accepted the notification.');
            counters.skipped += 1;
          }
        } else {
          await sendToChannel({ db: activeDb, channel: target.channel, payload: target.channel.scope === 'user' ? payload : householdPayload, fetchImpl, providers });
          markSent(activeDb, delivery.id, nowIso);
          counters.sent += 1;
        }
      } catch (err) {
        const status = markFailed(activeDb, delivery.id, now, err);
        if (status === 'skipped') counters.skipped += 1;
        else counters.failed += 1;
        log.error(`Notification delivery failed for reminder ${reminder.id}:`, safeError(err));
      } finally {
        releaseDelivery(activeDb, delivery.id);
      }
    }

    // Auch der Vermerk nur an einer Zeile, die noch faellig ist (#2942): eine
    // inzwischen verschobene oder abgeschaltete Zeile bleibt ausstehend.
    if (stillDue && dueNow(reminder.id).length > 0
      && allKnownDeliveriesComplete(activeDb, reminder.id, targets.filter((target) => !droppedTargets.has(target)))) {
      markPushed.run(nowIso, reminder.id);
    }
  }

  if (counters.sent) log.info(`Sent ${counters.sent} notification target(s).`);
  return counters;
}

/**
 * One message to one person, now and outside the reminder table (#1749): Web
 * Push and the person's OWN channels - never one the household shares, the rest
 * of the household must not learn of it (same rule as the medication
 * scheduler, #2598).
 *
 * The recipient check is here, beside the send: a household member (no display,
 * guest, staff or deactivated account) who may receive the module, in a
 * household that has it switched on. It runs before the first `await`.
 *
 * Best effort and without retry: a failing target is logged and stops nothing.
 *
 * @param {any} activeDb
 * @param {number} userId
 * @param {{ module: string, payload: Record<string, string | boolean> }} message
 */
export async function sendPersonalNotice(activeDb, userId, { module, payload }) {
  if (householdDisabledModules(activeDb).has(module)) return;
  if (!isHouseholdMember(activeDb, userId)) return;
  if (!authorize(actorForUser(activeDb, userId), 'receive', { module }).allowed) return;

  const channels = createNotificationChannelStore({ db: activeDb })
    .listEnabledChannelsForUser(userId)
    .flatMap((channel) => (channel?.scope === 'user' ? [channel] : []));
  const results = await Promise.allSettled([
    (async () => defaultPushService.sendPushToUser(activeDb, userId, payload))(),
    ...channels.map((channel) => sendToChannel({ db: activeDb, channel, payload, providers: defaultProviders })),
  ]);
  for (const result of results) {
    if (result.status === 'rejected') log.warn(`Notice delivery failed (${payload.tag}):`, safeError(result.reason));
  }
}

export const notificationService = createNotificationService();
