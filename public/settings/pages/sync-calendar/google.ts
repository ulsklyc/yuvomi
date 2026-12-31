/**
 * Module: the Google card of the calendar synchronisation sheet (phase 4, R2)
 * Purpose: connecting, choosing calendars, write protection, syncing and disconnecting; and the way
 *          back once Google refuses the stored login (#2019).
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/components.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, type Markup } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { confirmModal } from '/components/modal/index.ts';
import { settingSwitchRowTemplate } from '/settings/components.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { googleSetupGuide } from './google-setup.ts';
import {
  askDeleteMirrored, buildCalendarAssigneeMenu, buildCalendarRuleReminderMenu, calendarNameId, calendarSwitched, colorDot, hintLine, isAdmin, mirroredCleanup, providerCard,
  providerConnectionStatus, redrawSheet, savesAtOnce, statusLine, syncButton, type ApiError, type User,
} from './common.ts';

export type GoogleStatus = {
  configured?: boolean;
  connected?: boolean;
  needsReauth?: boolean;
  lastSync?: string | null;
  lastError?: string | null;
  missingEnv?: string[];
  redirectUri?: string | null;
  readonly?: boolean;
  mirroredEvents?: number;
};

type GoogleCall = <T>(request: () => Promise<T>) => Promise<T>;

type GoogleCalendar = {
  id: string;
  summary?: string | null;
  backgroundColor?: string | null;
  enabled?: boolean;
  default_assignee_user_ids: number[];
  reminder_offsets?: number[];
};

export const GOOGLE_PROVIDER_ID = 'sync-provider-google';

/** Grund, mit dem /calendar/google/calendars ein abgelehntes Token meldet (#2019). */
const GOOGLE_REAUTH_REASON = 'google_reauth_required';

/**
 * Der Satz der App zu einem gescheiterten Google-Aufruf (#1695), nie der Text
 * des Servers. Konnte handleReauth die Karte nicht neu aufbauen (Status-Abruf
 * gescheitert), nennt der Toast die abgelaufene Anmeldung - in den Worten, die
 * die Outlook-Karte fuer denselben Fall hat. Steht die Karte neu, sagt sie es selbst.
 */
function googleFailed(err: unknown) {
  if ((err as ApiError).reauthHandled) return;
  showToast((err as ApiError)?.data?.reason === GOOGLE_REAUTH_REASON ? t('settings.outlookReauthRequired') : errorSentence(err), 'danger');
}

/** @param onRefused told once the card stands in its refused state, for the notice at the top of the sheet (#4115). */
export function googleProvider(status: GoogleStatus | null | undefined, user: User, onRefused: (status: GoogleStatus) => void): HTMLElement {
  const admin = isAdmin(user);
  // Google hat das Token abgelehnt (#2019): derselbe Text wie bei Outlook statt
  // "Verbunden", denn ohne neues OAuth synchronisiert hier nichts mehr.
  const reauth = Boolean(status?.connected && status.needsReauth);

  // EINE Stelle für jede Google-Antwort, die das abgelehnte Token meldet: der
  // Status oben ist dann veraltet, also neu holen und die Karte im neuen Zustand
  // aufbauen. Jeder Aufruf der Karte läuft über `googleCall` und damit hier
  // vorbei (Kalenderauswahl, Kalender an/aus, Jetzt synchronisieren,
  // Schreibschutz). Status und Trennen fragen Google nicht. Der Fehler geht danach mit `reauthHandled` weiter:
  // der Aufrufer nimmt seinen Zustand zurück, zeigt aber keinen Toast mehr.
  const handleReauth = async (err: unknown) => {
    if ((err as ApiError)?.data?.reason !== GOOGLE_REAUTH_REASON) return false;
    const fresh = await api.get('/calendar/google/status').catch(() => null);
    // Nur wenn die Karte wirklich neu steht: sonst zeigt der Aufrufer den
    // ursprünglichen Fehler, statt still auf einer veralteten Karte zu bleiben.
    if (!fresh?.needsReauth) return false;
    // Two requests can be refused at once; the second finds the card already replaced.
    if (card.parentNode) {
      card.replaceWith(googleProvider(fresh, user, onRefused));
      onRefused(fresh);
    }
    return true;
  };
  const googleCall: GoogleCall = async (request) => {
    try {
      return await request();
    } catch (err) {
      if (await handleReauth(err)) (err as ApiError).reauthHandled = true;
      throw err;
    }
  };

  const sync = async () => {
    try {
      await googleCall(() => api.post('/calendar/google/sync', {}));
      showToast(t('settings.syncSuccess', { provider: 'Google Calendar' }), 'success');
    } catch (err) {
      googleFailed(err);
    }
  };

  // Der Rückstand eines getrennten Kontos steht am Fuß der Karte, hinter dem
  // Verbinden - was man als Nächstes tun will, gehört vor das Wegräumen dessen,
  // was war. Er steht auch dann da, wenn die OAuth-Credentials in der Umgebung
  // fehlen: genau dann muss der Weg zum Aufräumen erreichbar bleiben (#820).
  const cleanup = !status?.connected && admin
    ? mirroredCleanup({ count: status?.mirroredEvents || 0, endpoint: '/calendar/google/mirrored-events' })
    : nothing;

  const rest = (): Markup => {
    // Fuer den Admin eine Anleitung statt der Sackgasse (#2221); die
    // Statuszeile oben sagt "Nicht konfiguriert" schon, ein zweites Mal
    // derselbe Satz half niemandem weiter.
    if (!status?.configured) return admin ? googleSetupGuide(status) : hintLine(t('settings.notConfigured'));
    if (!admin && (reauth || !status.connected)) return hintLine(t('settings.googleOnlyAdmin'));
    // Auswahl und Schreibschutz brauchen ein gültiges Token - bis zum neuen
    // Verbinden bleiben sie weg, statt mit einem Fehler zu laden.
    return html`${status.connected && !reauth && admin ? html`${googleCalendarPicker(googleCall)}${googleReadonlyToggle(status, googleCall)}` : nothing
      }<div class="settings-sync-actions">${actions(status)}</div>`;
  };
  const actions = (linked: GoogleStatus): Markup => {
    if (!linked.connected) return html`<a class="btn btn--primary" href="/api/v1/calendar/google/auth">${t('settings.connectGoogle')}</a>`;
    const first = reauth
      ? html`<a class="btn btn--primary" href="/api/v1/calendar/google/auth">${t('settings.outlookReconnect')}</a>`
      : syncButton(sync);
    return html`${first}${admin ? disconnectButton(linked) : nothing}`;
  };

  const card = providerCard(
    { id: GOOGLE_PROVIDER_ID, name: t('settings.googleCalendar') },
    html`${statusLine(reauth ? t('settings.outlookReauthRequired') : providerConnectionStatus(status), status?.lastError)}${rest()}${cleanup}`,
  );
  return card;
}

/** Trennen-Knopf der Google-Karte: im verbundenen wie im abgelehnten Zustand. */
function disconnectButton(status: GoogleStatus): Markup {
  const disconnect = async () => {
    if (!await confirmModal(t('settings.googleDisconnectConfirm'),
      { danger: true, detail: t('settings.googleDisconnectConfirmDetail') })) return;
    const deleteEvents = await askDeleteMirrored(status.mirroredEvents);
    try {
      // Die Zahl statt der blossen Trennmeldung, wenn geraeumt wurde: sonst
      // bliebe der zweite Teil der Aktion unbestaetigt (#820). Wie bei CalDAV.
      const res = await api.delete(`/calendar/google/disconnect?deleteEvents=${deleteEvents ? 'true' : 'false'}`);
      const removed = res?.removed ?? 0;
      showToast(
        removed
          ? t('settings.syncCleanup.removed', { count: removed })
          : t('settings.disconnectedToast', { provider: 'Google Calendar' }),
        'default',
      );
      void redrawSheet();
    } catch (err) {
      showToast(errorSentence(err), 'danger');
    }
  };
  return html`<button type="button" class="btn btn--danger-outline" @click=${disconnect}>${t('settings.disconnect')}</button>`;
}

function googleCalendarPicker(googleCall: GoogleCall): Markup {
  const [list] = elementsOf(html`<div class="google-calendars-list">${hintLine(t('common.loading'))}</div>`);

  const addRow = (cal: GoogleCalendar) => {
    const nameId = calendarNameId('google');
    // Wie bei CalDAV vor dem Haken setzbar (#730) - hier zählt es doppelt:
    // Das Aktivieren startet den Sync unmittelbar (PATCH /google/calendars),
    // eine Zuweisung danach käme für die erste Ladung immer zu spät.
    const assignees = buildCalendarAssigneeMenu({
      source: 'google',
      externalId: cal.id,
      currentIds: cal.default_assignee_user_ids,
      host: list,
    });
    const ruleReminders = buildCalendarRuleReminderMenu({
      source: 'google',
      externalId: cal.id,
      name: cal.summary || cal.id,
      currentOffsets: cal.reminder_offsets ?? [],
      host: list,
    });
    const switchCalendar = savesAtOnce(async (enabled) => {
      await googleCall(() => api.patch('/calendar/google/calendars', { calendarId: cal.id, enabled }));
      calendarSwitched(enabled);
    }, googleFailed);
    draw(list, html`<label class="caldav-calendar-item caldav-calendar-item--pickers"
      ><input type="checkbox" class="google-calendar-checkbox" aria-labelledby="${nameId}" .checked=${Boolean(cal.enabled)} @change=${switchCalendar}
      >${colorDot(cal.backgroundColor)}<span class="caldav-calendar-name" id="${nameId}">${cal.summary || cal.id}</span
      >${assignees}${ruleReminders}</label>`, 'beforeend');
  };

  (async () => {
    try {
      const { data } = await googleCall(() => api.get('/calendar/google/calendars'));
      list.replaceChildren();
      (data || []).forEach(addRow);
    } catch (err) {
      if ((err as ApiError).reauthHandled) return;
      draw(list, hintLine(loadErrorSentence(err) ?? t('common.errorGeneric')));
    }
  })();

  // Eine Liste, kein Feld (R19): ihr Name ist keine `<label>` ohne
  // Bedienelement, und sie steht nicht im Feld-Dialekt `.form-group`.
  return html`<div class="settings-google-calendars"
    ><p class="form-label">${t('settings.googleCalendarsSelect')}</p
    >${list}${hintLine(t('settings.googleCalendarsSelectHint'))
    }${/* Die Standard-Zuweisung wirkt seit #1060 in zwei Richtungen - das steht dort,
          wo sie gesetzt wird, samt der Kalender, fuer die die zweite nicht gilt. */
      hintLine(t('settings.sync.defaultAssigneesRoutingHint'))
    }${hintLine(t('settings.sync.ruleRemindersHint'))
  }</div>`;
}

/** Eine Schalterzeile der Gruppe samt Hinweis darunter (R19, ein Dialekt). */
function googleReadonlyToggle(status: GoogleStatus, googleCall: GoogleCall): Markup {
  const protect = savesAtOnce((enabled) => googleCall(() => api.put('/calendar/google/readonly', { readonly: enabled })), googleFailed);
  const [group] = elementsOf(html`<div class="row-carrier settings-group">${settingSwitchRowTemplate({
    label: t('settings.googleReadonly'),
    checked: Boolean(status.readonly),
    description: t('settings.googleReadonlyHint'),
    descriptionId: 'google-readonly-hint',
  })}</div>`);
  group.querySelector('input')!.addEventListener('change', protect);
  return html`${group}`;
}
