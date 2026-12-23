/**
 * Modul: Google Calendar Sync
 * Zweck: OAuth 2.0 + bidirektionaler Sync mit Google Calendar API v3
 * Abhängigkeiten: googleapis, server/db.js
 *
 * sync_config-Schlüssel:
 *   google_access_token   - OAuth Access Token
 *   google_refresh_token  - OAuth Refresh Token (langlebig)
 *   google_token_expiry   - ISO-8601-Timestamp bis wann Access Token gültig ist
 *   google_sync_token     - Inkrementeller Sync-Token von Google (events.list)
 *   google_last_sync      - ISO-8601-Timestamp des letzten erfolgreichen Syncs
 *   google_calendar_id    - ID des zu synchronisierenden Kalenders (Default: 'primary')
 *   google_last_error     - Fehlermeldung des letzten Laufs, fehlt nach einem sauberen (#820)
 *   google_last_error_at  - ISO-8601-Timestamp dieses Fehlers
 *   google_failed_events  - JSON { [Kalender]: { [Termin]: Versuche } }: Termine, die sich nicht
 *                           speichern ließen (#3529); fehlt, wenn alle gespeichert sind
 *   google_needs_reauth   - '1', wenn Google das Refresh-Token abgelehnt hat
 *                           (invalid_grant); fällt erst mit einem neuen OAuth (#2019)
 *
 * Seit S5 ist die Datei der Einstieg für Routen, Dienste und Tests; der Code
 * liegt unter google-calendar/, geschichtet von links nach rechts (ein Teil
 * importiert nur Teile links von ihm):
 *
 *   fields.js    Feld-Abbildung Google <-> Yuvomi, ohne Netz
 *   client.js    Konfiguration, OAuth, Verbindungswache, Kalenderliste, Status
 *   outbound.js  vorgemerkte Löschungen und Änderungen, Upload, flushOutbound
 *   sync.js      der Sync-Lauf und das Übernehmen der Google-Termine
 */

import * as outbound from './calendar-outbound/index.js';
import { householdTimeZone } from '../utils/timezone.js';
import {
  googleAllDayEndToInclusive, localAllDayEndToExclusive, outboundTimeZone, localEventToGoogle,
  buildGoogleRequest,
} from './google-calendar/fields.js';
import {
  upsertExternalCalendar, isReadonly, setReadonly, isWritableRole, isInvalidGrant, needsReauth,
  loadCalendarMeta, listSelection, enabledCalendarIds, setCalendarEnabled, recordSyncToken,
  getSyncToken, listCalendars, loadAuthorizedClient, getAuthUrl, handleCallback, getStatus,
  clearMirroredEvents, disconnect, fetchEventColorMap,
} from './google-calendar/client.js';
import {
  currentGoogleCalendarId, googleCalendarIdForEvent, pendingDeletionCount, processPendingDeletions,
  pendingUpdateCount, processPendingUpdates, flushOutbound,
} from './google-calendar/outbound.js';
import { sync, upsertGoogleEvents } from './google-calendar/sync.js';

export { getAuthUrl, handleCallback, getStatus, disconnect, clearMirroredEvents, sync,
         listCalendars, listSelection, setCalendarEnabled, setReadonly, flushOutbound };
export const __test = {
  localEventToGoogle, buildGoogleRequest, googleAllDayEndToInclusive, localAllDayEndToExclusive,
  upsertGoogleEvents, upsertExternalCalendar, setReadonly, isReadonly, isWritableRole,
  listSelection, setCalendarEnabled, recordSyncToken, getSyncToken, enabledCalendarIds,
  fetchEventColorMap, householdTimeZone, outboundTimeZone,
  loadAuthorizedClient, isInvalidGrant,
  needsReauth,
  processPendingDeletions, pendingDeletionCount,
  processPendingUpdates, pendingUpdateCount,
  googleCalendarIdForEvent, currentGoogleCalendarId, loadCalendarMeta,
  // Providerunabhängige Vormerkung: durchgereicht, damit die Google-Suite die
  // Kette Vormerken → Ausführen weiterhin an einem Stück prüfen kann.
  queueEventDeletion: outbound.queueEventDeletion,
  markEventOutbound:  outbound.markEventOutbound,
  MIRRORED_FIELDS:    outbound.MIRRORED_FIELDS,
  classifyOutboundError: outbound.classifyOutboundError,
  MAX_OUTBOUND_ATTEMPTS: outbound.MAX_OUTBOUND_ATTEMPTS,
};
