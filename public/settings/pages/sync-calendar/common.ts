/**
 * Module: what the parts of the calendar synchronisation sheet share (phase 4, R2)
 * Purpose: the words for a state, a time and a refused connection, the row of one calendar with
 *          its colour and its default people, the head of a provider card and the clearing of
 *          appointments a disconnected account left behind (#820).
 * Dependencies: lit-html, /api.js, /settings/assignee-menu.ts, /settings/components.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { navigate } from '/shell/navigation.ts';
import { elementsOf, type Markup } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { dateTimeText } from '/utils/date-format.ts';
import { confirmModal } from '/components/modal/index.ts';
import { withBusy } from '/utils/tactile.ts';
import { buildAssigneeMenu } from '/settings/assignee-menu.ts';
import { buildRuleReminderMenu } from '/settings/rule-reminder-menu.ts';
import { createInlineError } from '/settings/components.ts';
import { CASE_MESSAGES, errorSentence, errorSentenceWithDetail } from '/utils/friendly-error.ts';
import type { SettingsUser } from '/settings/registry.ts';

export type ApiError = {
  status?: number;
  data?: { reason?: string; errorCode?: string; detail?: string } | null;
  reauthHandled?: boolean;
};

export type User = SettingsUser | null | undefined;

export const isAdmin = (user: User) => user?.role === 'admin';

type ProviderStatus = {
  connected?: boolean;
  configured?: boolean;
  lastSync?: string | null;
};

// Seit R23 ein eigenes Blatt (registry.js, D14; R10-R22 ein Abschnitt im
// Blatt Kalender). Neu laden heisst, das Blatt neu zu zeichnen - nicht ueber
// die Alt-Adresse, die erst umleitet.
const SYNC_CALENDAR_HREF = '/settings/modules/calendar-sync?section=sync-calendar';

/**
 * Draws the sheet again after an action, but only while it is still open (#3626).
 * The address decides, not the button: whoever left and came back meanwhile looks
 * at a new sheet that may have been read before the answer.
 * @returns whether the sheet was open
 */
export async function redrawSheet(): Promise<boolean> {
  if (window.location.pathname !== SYNC_CALENDAR_HREF.split('?')[0]) return false;
  await navigate(SYNC_CALENDAR_HREF);
  return true;
}

function formatSyncTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return dateTimeText(date);
}

export function lastSyncDetail(value: string | null | undefined): string {
  const formatted = formatSyncTime(value);
  return formatted
    ? t('settings.lastSyncValue', { value: formatted })
    : t('settings.neverSynced');
}

export function providerConnectionStatus(status: ProviderStatus | null | undefined): string {
  if (!status) return t('settings.notConnected');
  const date = formatSyncTime(status.lastSync);
  if (status.connected) return date ? t('settings.connectedLastSync', { date }) : t('settings.connected');
  if (status.configured) return date ? t('settings.configuredLastSync', { date }) : t('settings.configured');
  return t('settings.notConfigured');
}

/**
 * Meldung beim Verbinden eines CalDAV- oder Apple-Kontos (#1909). Was die App
 * selbst kennt (Konto schon verbunden, keine Kalender, Adresse ohne http(s)),
 * sagt ihren Satz. Alles andere ist die Antwort des fremden Servers - falsches
 * Passwort, nicht erreichbar -, und die braucht der Admin, um den Fehler zu
 * finden.
 */
export function connectErrorSentence(err: unknown) {
  if (CASE_MESSAGES.has((err as ApiError)?.data?.reason)) return errorSentence(err);
  return errorSentenceWithDetail(err, 'settings.connectionFailedDetail');
}

let calendarNameSeq = 0;
let calendarListSeq = 0;

/** An id for the name of a calendar and for the fold of a list; one count for all providers of the sheet. */
export const calendarNameId = (source: string) => `${source}-calendar-name-${++calendarNameSeq}`;
export const calendarListId = (source: string) => `${source}-calendars-${++calendarListSeq}`;

export const hintLine = (text: string): Markup => html`<p class="form-hint">${text}</p>`;

// --------------------------------------------------------------------------
// One calendar of an account
// --------------------------------------------------------------------------

export function enabledCalendarCount(calendars: Array<{ enabled?: boolean }>): number {
  return calendars.filter((cal) => cal.enabled).length;
}

/** Eine Zahl statt zweier: „1 von 3 Kalendern" - gleiche Grammatik wie Kontakt-Sync. */
export const enabledOfTotal = (calendars: Array<{ enabled?: boolean }>) => t('settings.calendarsEnabledOfTotal', {
  enabled: enabledCalendarCount(calendars),
  total: calendars.length,
  count: calendars.length,
});

export const calendarSwitched = (enabled: boolean) => showToast(
  enabled ? t('settings.calendarEnabled') : t('settings.calendarDisabled'),
  'success',
);

/** The handler of a tick that saves at once and goes back when that fails. */
export const savesAtOnce = (
  save: (enabled: boolean) => Promise<unknown>,
  onError: (err: unknown) => void = (err) => showToast(errorSentence(err), 'danger'),
) => async (event: Event) => {
  // `currentTarget` is gone after the first await.
  const box = event.currentTarget as HTMLInputElement;
  const enabled = box.checked;
  await withBusy(box, async () => {
    try {
      await save(enabled);
    } catch (err) {
      box.checked = !enabled;
      onError(err);
    }
  });
};

/** The dot. The colour comes from another server, so it goes in as ONE value, never as style text. */
export function colorDot(color: string | null | undefined): HTMLElement {
  const [dot] = elementsOf(html`<span class="caldav-calendar-color"></span>`);
  dot.style.backgroundColor = color || 'var(--color-accent)';
  return dot;
}

/**
 * Die Standard-Personen einer synchronisierten Kalenderzeile (Google/Apple/
 * CalDAV, #459, #1897): ein Knopf mit den Namen, der ein Menue mit einem
 * Schalter je Person oeffnet (assignee-menu.js). Jeder Haken schreibt sofort
 * ueber PATCH /calendar/external-calendars. Das Panel steht in `host`, nicht
 * im Zeilen-Label.
 */
export function buildCalendarAssigneeMenu({ source, externalId, currentIds, host }: { source: string; externalId: string; currentIds: number[]; host: HTMLElement }) {
  return buildAssigneeMenu({
    currentIds,
    host,
    save: (ids) => api.patch('/calendar/external-calendars', {
      source,
      external_id: externalId,
      default_assignee_user_ids: ids,
    }),
    onSaved: () => showToast(t('settings.ics.updatedToast'), 'success'),
    onError: (err) => showToast(errorSentence(err), 'danger'),
  });
}

/**
 * Per-calendar reminder rule picker for a synced calendar row (Google/Apple/
 * CalDAV, #1408). Saves immediately via PATCH /calendar/external-calendars
 * without touching default assignees.
 */
export function buildCalendarRuleReminderMenu({ source, externalId, name, currentOffsets, host }: { source: string; externalId: string; name: string; currentOffsets: number[]; host: HTMLElement }) {
  return buildRuleReminderMenu({
    currentOffsets,
    host,
    save: (offsets) => api.patch('/calendar/external-calendars', {
      source,
      external_id: externalId,
      reminder_offsets: offsets,
    }),
    onSaved: () => showToast(t('common.savedNamed', { name }), 'success'),
    onError: (err) => showToast(errorSentence(err), 'danger'),
  });
}

// --------------------------------------------------------------------------
// A provider card
// --------------------------------------------------------------------------

/** `legacy`: an older way that stays for those who have it. */
export function providerCard({ id, name, legacy = false }: { id: string; name: string; legacy?: boolean }, body: Markup): HTMLElement {
  const [card] = elementsOf(html`<div class="settings-card settings-provider" id="${id}-panel"
    ><div class="settings-provider__header"
      ><h3 class="settings-provider__name">${name}</h3
      >${legacy
        ? html`<span class="badge badge--warning settings-provider__badge settings-legacy-badge">${t('settings.legacy')}</span>`
        : html`<span class="badge badge--neutral settings-provider__badge">${t('settings.providerSpecific')}</span>`
    }</div>${body}</div>`);
  return card;
}

/**
 * Die Statuszeile und direkt dahinter der letzte Sync-Fehler, der sie erklärt (#820).
 *
 * Bis dahin stand er nur im Serverlog: ein Google-Sync konnte wochenlang stumm
 * scheitern, und der Haushalt sah lediglich einen Kalender, der aufhörte sich zu
 * aktualisieren. Derselbe Platz und derselbe Schlüssel wie bei CardDAV
 * (sync-contacts.ts) - eine zweite Schreibweise für dieselbe Aussage wäre teurer
 * als der geteilte Text.
 */
export const statusLine = (text: string, lastError: string | null | undefined): Markup => html`<p class="settings-sync-info__status">${text}</p>${lastError
  ? createInlineError(t('settings.syncErrorDetail', { error: lastError }))
  : nothing}`;

/** A sync button that says on itself that it runs. The one button of its card keeps its words afterwards. */
export const syncButton = (sync: () => Promise<unknown>): Markup => {
  const run = async (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    button.textContent = t('settings.synchronizing');
    try {
      await sync();
    } finally {
      button.disabled = false;
      button.textContent = t('settings.syncNow');
    }
  };
  return html`<button type="button" class="btn btn--secondary" @click=${run}>${t('settings.syncNow')}</button>`;
};

// --------------------------------------------------------------------------
// Übernommene Termine aufräumen (#820)
// --------------------------------------------------------------------------
// Das Trennen löscht Zugangsdaten und Kalenderauswahl, nicht die schon
// übernommenen Termine. Die blieben bisher ohne jeden Ausgang liegen: kein Sync
// fasst sie wieder an, und beim erneuten Verbinden legt der Inbound sie ein
// zweites Mal an - Dubletten, am sichtbarsten bei Serien. Von Hand hiess das:
// Termin für Termin.
//
// Nur im getrennten Zustand: bei laufendem Sync holt der nächste Inbound alles
// zurück, ein Löschen wäre folgenlos und deshalb irreführend.

/** Zweite Rückfrage vor dem Trennen: Termine mitnehmen oder behalten? Behalten ist der Weg von Escape, also die Vorgabe. */
export async function askDeleteMirrored(count: number | null | undefined) {
  if (!count) return false;
  return confirmModal(t('settings.syncCleanup.accountQuestion', { count }), {
    danger: true,
    detail: t('settings.syncCleanup.accountDetail'),
    confirmLabel: t('settings.syncCleanup.delete'),
    cancelLabel: t('settings.syncCleanup.keep'),
  });
}

/**
 * Der Aufräum-Block eines getrennten Providers - oder nichts, wenn nichts liegt.
 * @param opts.count     Termine, die lokal liegen
 * @param opts.endpoint  DELETE-Pfad für das Aufräumen
 */
export function mirroredCleanup({ count, endpoint }: { count: number; endpoint: string }): Markup {
  if (!count) return nothing;
  const clear = async (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const confirmed = await confirmModal(t('settings.syncCleanup.orphanQuestion', { count }), {
      danger: true,
      detail: t('settings.syncCleanup.orphanDetail'),
      confirmLabel: t('settings.syncCleanup.delete'),
      cancelLabel: t('settings.syncCleanup.keep'),
    });
    if (!confirmed) return;
    await withBusy(button, async () => {
      try {
        const { data } = await api.delete(endpoint);
        showToast(t('settings.syncCleanup.removed', { count: data?.removed ?? 0 }), 'success');
        // Nur diesen Block wegnehmen, die Seite NICHT neu aufbauen: ein
        // navigate() klappte „Weitere Anbieter" wieder zu und nahm den Toast
        // mit - der Nutzer landete ohne jede Rückmeldung dort, wo er angefangen
        // hatte. Der Block existiert wegen des Rückstands; der ist jetzt fort.
        group.remove();
      } catch (err) {
        showToast(errorSentence(err), 'danger');
      }
    });
  };
  // Die Aktionszeile der Karte statt einer `form-group`: die ist Flex mit
  // stretch, der Knopf lief dort auf volle Breite und wog damit schwerer als
  // das Verbinden darueber - laut fuer das Aufraeumen, leise fuer die Hauptsache.
  const [group] = elementsOf(html`<div
    >${hintLine(t('settings.syncCleanup.orphanHint', { count }))
    }<div class="settings-sync-actions"
      ><button type="button" class="btn btn--danger-outline" @click=${clear}>${t('settings.syncCleanup.orphanAction')}</button></div
  ></div>`);
  return html`${group}`;
}
