/**
 * Sync targets (local, Google, CalDAV, Outlook) of the event form.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { googleTargetValue, caldavTargetValue, outlookTargetValue } from '/shared/sync-target.ts';
import { state } from './state.ts';
import type { CalendarEvent } from './state.ts';
import { localCalendarDisplayName } from './filters-model.ts';

/** What `/calendar/sync-targets` answers: the writable targets, grouped by provider and account. */
interface SyncTargetsAnswer {
  google: Array<{ id: string; summary?: string | null }>;
  caldav: Array<{ accountId: number; accountName: string; calendarUrl: string; calendarName?: string | null }>;
  outlook: Array<{ accountId: number; accountName: string; calendarId: string; calendarName?: string | null }>;
}

/** An event as the sync-target helpers read it: the API adds the CalDAV and Outlook target fields. */
export type SyncTargetEvent = CalendarEvent & {
  target_caldav_calendar_url?: string | null;
  target_outlook_account_id?: number | null;
  target_outlook_calendar_id?: string | null;
};

// --------------------------------------------------------
// CalDAV Target Helpers
// --------------------------------------------------------

/** The target stored at the event, as a value of the picker; empty for none. */
export function storedSyncTarget(event: SyncTargetEvent | null | undefined): string {
  if (event?.target_google_calendar_id) return googleTargetValue(event.target_google_calendar_id);
  if (event?.target_caldav_account_id && event.target_caldav_calendar_url) {
    return caldavTargetValue(event.target_caldav_account_id, event.target_caldav_calendar_url);
  }
  if (event?.target_outlook_account_id && event.target_outlook_calendar_id) {
    return outlookTargetValue(event.target_outlook_account_id, event.target_outlook_calendar_id);
  }
  return '';
}

export async function loadSyncTargets(selectElement: HTMLSelectElement | null, currentEvent: SyncTargetEvent | null = null) {
  if (!selectElement) return;

  selectElement.replaceChildren();
  const localOption = document.createElement('option');
  localOption.value = '';
  localOption.textContent = t('calendar.syncTargetLocal');
  selectElement.appendChild(localOption);

  // Ziele über die gemeinsame Lese-Route holen (#618): die Verwaltungsrouten
  // sind admin-only und lieferten Familienmitgliedern nur 403 - übrig blieb
  // "Lokal speichern". /sync-targets liefert bereits gefiltert (aktiviert +
  // beschreibbar) und ohne Zugangsdaten.
  let targets: SyncTargetsAnswer = { google: [], caldav: [], outlook: [] };
  try {
    const res = await api.get('/calendar/sync-targets');
    targets = {
      google: res.data?.google || [],
      caldav: res.data?.caldav || [],
      outlook: res.data?.outlook || [],
    };
  } catch (err) {
    console.warn('Failed to load sync targets:', err);
  }

  if (targets.google.length) {
    const group = document.createElement('optgroup');
    group.className = 'js-google-targets';
    group.label = t('calendar.syncTargetGoogleGroup');
    for (const cal of targets.google) {
      const option = document.createElement('option');
      option.value = googleTargetValue(cal.id);
      option.textContent = cal.summary || cal.id;
      group.appendChild(option);
    }
    selectElement.appendChild(group);
  }

  // CalDAV-Kalender nach Konto gruppieren - die Route liefert sie kontoweise
  // sortiert, ein Wechsel der accountId beginnt die nächste optgroup.
  let caldavGroup = null;
  let caldavGroupAccountId = null;
  for (const cal of targets.caldav) {
    if (caldavGroupAccountId !== cal.accountId) {
      caldavGroup = document.createElement('optgroup');
      caldavGroup.label = `${t('calendar.syncTargetCaldavGroup')} · ${cal.accountName}`;
      caldavGroupAccountId = cal.accountId;
      selectElement.appendChild(caldavGroup);
    }
    const option = document.createElement('option');
    option.value = caldavTargetValue(cal.accountId, cal.calendarUrl);
    option.textContent = cal.calendarName || cal.calendarUrl;
    caldavGroup!.appendChild(option);
  }

  // Outlook-Kalender nach Konto gruppieren (gleiche Grammatik wie CalDAV).
  let outlookGroup = null;
  let outlookGroupAccountId = null;
  for (const cal of targets.outlook) {
    if (outlookGroupAccountId !== cal.accountId) {
      outlookGroup = document.createElement('optgroup');
      outlookGroup.label = `${t('calendar.syncTargetOutlookGroup')} · ${cal.accountName}`;
      outlookGroupAccountId = cal.accountId;
      selectElement.appendChild(outlookGroup);
    }
    const option = document.createElement('option');
    option.value = outlookTargetValue(cal.accountId, cal.calendarId);
    option.textContent = cal.calendarName || cal.calendarId;
    outlookGroup!.appendChild(option);
  }

  // Pre-select the editing event's existing target
  if (currentEvent?.target_google_calendar_id) {
    const value = googleTargetValue(currentEvent.target_google_calendar_id);
    // Zeigt das Event auf ein (jetzt) nur-lesbares Ziel, das nicht mehr in der
    // gefilterten Liste steht: Option nachtragen, damit Speichern das Ziel nicht
    // still auf "Lokal" zurücksetzt. Der Server-Guard fängt den Outbound-Fall ab.
    if (!Array.from(selectElement.options).some((o) => o.value === value)) {
      let group = selectElement.querySelector<HTMLOptGroupElement>('optgroup.js-google-targets');
      if (!group) {
        group = document.createElement('optgroup');
        group.className = 'js-google-targets';
        group.label = t('calendar.syncTargetGoogleGroup');
        selectElement.appendChild(group);
      }
      const option = document.createElement('option');
      option.value = value;
      option.textContent = currentEvent.target_google_calendar_id;
      group.appendChild(option);
    }
    selectElement.value = value;
  } else if (currentEvent?.target_caldav_account_id && currentEvent?.target_caldav_calendar_url) {
    const value = caldavTargetValue(currentEvent.target_caldav_account_id, currentEvent.target_caldav_calendar_url);
    // Wie bei Google: ein gespeichertes Ziel, das die Liste nicht mehr nennt
    // (inzwischen nur lesbar geteilt, #1840, oder abgewaehlt), bleibt als
    // Option stehen. Sonst stuende das Feld leer, und schon das Umbenennen
    // des Termins schickte `null` und leerte sein Ziel still. Der Server
    // nimmt das unveraenderte Ziel an (`caldavTargetOffered`) und schickt
    // nichts dorthin, solange der Kalender keine neuen Termine annimmt.
    if (!Array.from(selectElement.options).some((o) => o.value === value)) {
      const group = document.createElement('optgroup');
      group.label = t('calendar.syncTargetCaldavGroup');
      const option = document.createElement('option');
      option.value = value;
      option.textContent = currentEvent.target_caldav_calendar_url;
      group.appendChild(option);
      selectElement.appendChild(group);
    }
    selectElement.value = value;
  } else if (currentEvent?.target_outlook_account_id && currentEvent?.target_outlook_calendar_id) {
    selectElement.value = outlookTargetValue(currentEvent.target_outlook_account_id, currentEvent.target_outlook_calendar_id);
  } else if (!currentEvent) {
    // Nur für NEUE Termine (#620). Ein bestehender Termin behält sein Ziel, auch
    // wenn es "Lokal" ist - sonst würde das Öffnen und Speichern eines lokalen
    // Termins ihn stillschweigend in einen Kalender schieben.
    applyDefaultSyncTarget(selectElement);
  }

  // Die Ziele samt Standard-Zuweisung: das Formular waehlt daraus den Kalender
  // der zugewiesenen Person (#1060).
  return targets;
}

/**
 * Setzt das persönliche Standard-Sync-Ziel (#620) als Vorauswahl.
 *
 * Steht das gespeicherte Ziel nicht (mehr) in der Liste - Kalender deaktiviert,
 * gelöscht, auf nur-lesend gestellt oder Konto entfernt - bleibt es bei "Lokal
 * speichern". Die Alternative, die Option nachzutragen wie beim Bearbeiten eines
 * Termins, wäre hier falsch: dort rettet sie ein bereits gesetztes Ziel, hier
 * würde sie einen neuen Termin auf einen Kalender richten, der ihn nicht
 * annehmen kann.
 */
export function applyDefaultSyncTarget(selectElement: HTMLSelectElement) {
  const target = state.defaultSyncTarget;
  if (!target) return;
  const available = Array.from(selectElement.options).some((o) => o.value === target);
  if (available) selectElement.value = target;
}

export function defaultLocalCalendar() {
  return state.localCalendars.find((calendar) => calendar.is_default)
    ?? state.localCalendars[0]
    ?? null;
}

/**
 * Laedt der gewaehlte Kalender zu iCloud hoch (#1927)? Dann sagt eine ruhige
 * Zeile unter der Kalenderwahl, dass der Termin dorthin geht - in dem Moment,
 * in dem die Wahl das wahr macht, und ohne Rueckfrage beim Speichern. Wer
 * meldet, ob ein Kalender hochlaedt, ist der Server (`uploads_to_icloud`,
 * dieselbe Bedingung, mit der der Sync-Lauf startet); ohne die alte
 * Apple-Verbindung bleibt das Formular, wie es war.
 */
export function localCalendarUploadsToIcloud(id: number | string | null | undefined) {
  return state.localCalendars.some((item) => Number(item.id) === Number(id) && item.uploads_to_icloud);
}

/**
 * Bleibt der Termin ein lokaler (und geht damit mit dem Standardkalender zu
 * iCloud)? Ein gespiegelter Termin oder einer mit Google- bzw. CalDAV-Ziel
 * nicht; ein Outlook-Ziel ist ein Push daneben und aendert daran nichts.
 */
export function landsInLocalCalendar(event: CalendarEvent | null | undefined) {
  return (event?.external_source ?? 'local') === 'local'
    && !event?.target_google_calendar_id && !event?.target_caldav_account_id;
}

/**
 * Laesst sich dieser Termin aus iCloud nehmen? Nur einer der aelteren
 * Apple-Verbindung, solange sie steht (dieselbe Meldung wie beim Upload). Ein
 * einzelnes geaendertes Vorkommen nicht: es liegt im Eintrag seiner Serie.
 */
export function canLeaveIcloud(event: CalendarEvent | null | undefined) {
  return event?.external_source === 'apple'
    && !event.external_calendar_id?.includes('::')
    && state.localCalendars.some((item) => item.uploads_to_icloud);
}

/** Zu iCloud geht nur, was alle sehen: die Wahl im Formular, ohne Feld "alle". */
const visibleToAll = (panel: HTMLElement) =>
  (panel.querySelector<HTMLSelectElement>('#modal-visibility')?.value || 'all') === 'all';

/** Soll dieses Speichern den Termin aus iCloud nehmen? Nur ein Haken, der zu sehen ist, zaehlt. */
export function wantsIcloudRemoval(panel: HTMLElement) {
  return !visibleToAll(panel) && !!panel.querySelector<HTMLInputElement>('#modal-icloud-remove')?.checked;
}

/** Hat iCloud abgelehnt, und jemand speichert mit dem sichtbaren, leeren Haken? Dann gleicht der Termin wieder ab. */
export function givesIcloudRemovalUp(panel: HTMLElement, event: { icloud_removal_refused?: boolean } | null | undefined) {
  return !!event?.icloud_removal_refused && !visibleToAll(panel)
    && panel.querySelector<HTMLInputElement>('#modal-icloud-remove')?.checked === false;
}

/**
 * Was mit dem Termin bei iCloud geschieht, je nach Kalender, Ziel und
 * Sichtbarkeit: oben "wird hochgeladen", unter der Sichtbarkeit "bleibt in
 * Yuvomi" oder, liegt er schon dort, der Haken zum Entfernen.
 */
export function syncLocalCalendarUploadHint(panel: HTMLElement) {
  const select = panel.querySelector<HTMLSelectElement>('#event-local-calendar');
  const hint = panel.querySelector<HTMLElement>('#event-local-calendar-upload-hint');
  const staysHint = panel.querySelector<HTMLElement>('#modal-visibility-icloud-hint');
  const removal = panel.querySelector<HTMLElement>('#event-icloud-remove');
  const shared = visibleToAll(panel);
  if (removal) removal.hidden = shared;
  // Ohne Kalenderwahl (ein einziger lokaler Kalender) gilt der Standard; ein
  // Google- oder CalDAV-Ziel nimmt den Termin aus dem lokalen Kalender.
  const target = panel.querySelector<HTMLSelectElement>('#event-sync-target')?.value ?? '';
  const uploads = !/^(google|caldav):/.test(target)
    && localCalendarUploadsToIcloud(select ? select.value : defaultLocalCalendar()?.id);
  // "Bleibt in Yuvomi" waere mit einem Outlook-Ziel falsch, also nur ohne Ziel.
  if (staysHint) staysHint.hidden = !uploads || shared || target !== '';
  if (!hint) return;
  hint.hidden = !uploads || !shared;
  // Ein verborgenes Ziel von aria-describedby liest der Screenreader trotzdem
  // vor: der Verweis steht nur, solange die Zeile gilt.
  if (!hint.hidden) select?.setAttribute('aria-describedby', hint.id);
  else select?.removeAttribute('aria-describedby');
}

export function wireLocalCalendarUploadHint(panel: HTMLElement) {
  const select = panel.querySelector<HTMLSelectElement>('#event-local-calendar');
  select?.addEventListener('change', () => syncLocalCalendarUploadHint(panel));
  panel.querySelector('#modal-visibility')?.addEventListener('change', () => syncLocalCalendarUploadHint(panel));
  syncLocalCalendarUploadHint(panel);
}

export function populateLocalCalendarSelect(selectElement: HTMLSelectElement | null, currentEvent: CalendarEvent | null = null) {
  if (!selectElement) return;
  const calendars = state.localCalendars.length
    ? state.localCalendars
    : [{ id: currentEvent?.local_calendar_id || defaultLocalCalendar()?.id || null,
      name: t('calendar.defaultLocalCalendar'), color: '#007AFF', is_default: true }];
  const selectedId = currentEvent?.local_calendar_id ?? defaultLocalCalendar()?.id ?? calendars[0]?.id;
  selectElement.replaceChildren();
  for (const calendar of calendars) {
    const option = document.createElement('option');
    option.value = String(calendar.id);
    option.textContent = localCalendarDisplayName(calendar);
    option.selected = Number(calendar.id) === Number(selectedId);
    selectElement.appendChild(option);
  }
}
