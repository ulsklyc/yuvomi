import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, type Markup } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { caldavTargetValue, SYNC_TARGET_LOCAL } from '/shared/sync-target.ts';
import { getPreferences, savePreferences, type Preferences } from '/settings/preferences-cache.ts';
import { createRetryState, groupedOptionsTemplate, settingRowTemplate, settingSwitchRowTemplate } from '/settings/components.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { navigate } from '/shell/navigation.ts';
import { hidesPrivacyControls } from '/utils/household.ts';
import { moduleAccess } from '/permissions.ts';
import { REMINDER_LEADS } from '/utils/reminder-offset.ts';
import type { SettingsRenderParams, SettingsUser } from '/settings/registry.ts';

type ReminderList = {
  accountId: number;
  accountName: string;
  listUrl: string;
  listName?: string | null;
};

type ReminderTargetOption = {
  value: string;
  label: string;
  group: string | null;
};

/**
 * Standardwerte, die nur für die eigenen neuen Aufgaben gelten (#695).
 *
 * Eigenes Blatt und nicht in `sync-reminders`: welche Erinnerungslisten der
 * Haushalt überhaupt abgleicht, ist eine Admin-Entscheidung, in welche davon
 * MEINE neuen Aufgaben laufen, ist meine. `preferences.js` schreibt den Wert
 * entsprechend per `cfgUserSet`. Derselbe Fehler steckte schon einmal in
 * `modules-calendar` (Critique 2026-07-27), und dort kamen fünf von sechs
 * Familienmitgliedern nie an ihre eigenen Vorgaben.
 *
 * VIER ZUSTÄNDE (#1516, #3434). Der Abschnitt hält genau eine Einstellung,
 * und die gibt es erst, wenn ein Admin eine Erinnerungsliste für Aufgaben
 * freigibt. Ausblenden kann die Registry ihn nicht: ihre Sichtbarkeit ist
 * die Rolle, synchron, und aus ihr bauen Router, Suche und Befehlspalette
 * ihre Ziele - ein Zustand, der erst per Anfrage feststeht, hätte dort
 * keinen Platz, und für Mitglieder verschwände mit dem Abschnitt das ganze
 * Aufgabenblatt samt Lesezeichen `/settings/personal/tasks`. Also steht er
 * immer da und sagt, woran es liegt:
 *   - Listen da (oder ein gespeichertes Ziel): das Feld.
 *   - Antwort leer: der Leerzustand, und für den Admin der Weg zur Freigabe.
 *     Mitglieder bekommen keinen Link - der Abschnitt `sync-reminders` ist
 *     adminOnly, der Sprung endete oben im Blatt.
 *   - Nur Leserecht: gar nichts von alledem, auch mit gespeichertem Ziel
 *     nicht. Die Anfrage selbst entfaellt (403, kein Nutzen fuer wer keine
 *     Aufgaben anlegt), und ohne sie waere der Leerzustand eine Behauptung,
 *     die so nicht stimmen muss - Listen koennen freigegeben sein, sie
 *     wurden nur nie abgefragt.
 *   - Anfrage gescheitert: ein Fehler mit Erneut-Knopf. Der Leerzustand wäre
 *     hier eine falsche Behauptung ("nichts freigegeben"), gerade neben einem
 *     gespeicherten Ziel.
 */

// Die Freigabestelle im selben Blatt (Abschnitt "Für den Haushalt"). Dieselbe
// Adresse baut settingsSectionUrl() aus der Registry; test:settings-navigation
// hält beide gleich.
const SYNC_REMINDERS_PATH = '/settings/modules/tasks?section=sync-reminders';

/**
 * Optionen des Standard-Ziel-Dropdowns.
 *
 * Bewusst nicht über buildSyncTargetOptions: die Aufgaben kennen kein
 * Google-Ziel und keine Kalender, sondern Erinnerungslisten. Die Kennung selbst
 * kommt trotzdem aus dem geteilten Util - sie ist dieselbe Form wie beim
 * Kalender, und genau dafür gibt es das Modul.
 */
export function reminderTargetOptions(lists: ReminderList[] | null | undefined, labels: { local: string; unavailable: string }, current = ''): ReminderTargetOption[] {
  const options: ReminderTargetOption[] = [{ value: SYNC_TARGET_LOCAL, label: labels.local, group: null }];

  for (const list of lists || []) {
    options.push({
      value: caldavTargetValue(list.accountId, list.listUrl),
      label: list.listName || list.listUrl,
      group: list.accountName,
    });
  }

  // Ein gespeichertes, aber nicht mehr angebotenes Ziel als eigene Option
  // nachtragen: sonst zeigte die Oberfläche "nur lokal", während in der
  // Datenbank etwas anderes steht - und es gäbe keinen Weg, es abzuwählen.
  if (current && !options.some((option) => option.value === current)) {
    options.push({ value: current, label: labels.unavailable, group: null });
  }

  return options;
}

function targetField(options: ReminderTargetOption[], current: string) {
  // Eine Zeile der Gruppe (R19, ein Formular-Dialekt).
  return html`
        <div class="row-carrier settings-group">
          ${settingRowTemplate({
            label: t('settings.tasksDefaultTargetLabel'), labelFor: 'tasks-default-target',
            description: t('settings.tasksDefaultTargetHint'), descriptionId: 'tasks-default-target-hint',
            control: html`<select id="tasks-default-target" class="form-input" aria-describedby="tasks-default-target-hint">${groupedOptionsTemplate(options, current)}</select>`,
          })}
        </div>
  `;
}

function visibilityField(current: string) {
  const options = ['all', 'assignees', 'private'].map((value) => ({ value, label: t(`common.visibility.${value}`) }));
  return html`
        <div class="row-carrier settings-group">
          ${settingRowTemplate({
            label: t('settings.tasksDefaultVisibilityLabel'), labelFor: 'tasks-default-visibility',
            description: t('settings.tasksDefaultVisibilityHint'), descriptionId: 'tasks-default-visibility-hint',
            control: html`<select id="tasks-default-visibility" class="form-input" aria-describedby="tasks-default-visibility-hint">${groupedOptionsTemplate(options, current)}</select>`,
          })}
        </div>`;
}

function lockedField(checked: boolean) {
  return html`<div class="row-carrier settings-group">${settingSwitchRowTemplate({
    label: t('settings.tasksDefaultLockedLabel'),
    description: t('settings.tasksDefaultLockedHint'),
    descriptionId: 'tasks-default-locked-hint',
    checked,
    attrs: { id: 'tasks-default-locked' },
  })}</div>`;
}

/** The leads of the default reminder, in the words of the task form (#1036). */
function reminderField(preferences: Preferences) {
  const own = preferences.tasks_reminder_offset;
  const current = own === null || own === undefined ? '' : String(own);
  const options = [
    { value: '', label: t('settings.tasksReminderFollow') },
    { value: 'off', label: t('reminders.offsetNone') },
    ...REMINDER_LEADS.map((lead) => ({ value: String(lead.value), label: t(lead.labelKey) })),
  ];
  return html`
        <div class="row-carrier settings-group">
          ${settingRowTemplate({
            label: t('settings.tasksReminderLabel'), labelFor: 'tasks-reminder-offset',
            description: t('settings.tasksReminderHint'), descriptionId: 'tasks-reminder-offset-hint',
            control: html`<select id="tasks-reminder-offset" class="form-input" aria-describedby="tasks-reminder-offset-hint">${groupedOptionsTemplate(options, current)}</select>`,
          })}
        </div>`;
}

function emptyState(user: SettingsUser | null | undefined) {
  const release = user?.role === 'admin'
    ? html`
        <p class="form-hint">
          ${t('settings.tasksDefaultTargetEmptyAdmin')}
          <a href="${safeUrl(SYNC_REMINDERS_PATH)}" id="tasks-sync-reminders-link">${t('settings.pageSyncReminders')}</a>
        </p>
`
    : nothing;
  return html`        <p class="form-hint">${t('settings.tasksDefaultTargetEmpty')}</p>
${release}`;
}

function renderPage(container: HTMLElement, preferences: Preferences, lists: ReminderList[] | null, user: SettingsUser | null | undefined) {
  const current = preferences.tasks_default_target || '';
  const defaultVisibility = preferences.tasks_default_visibility || 'all';
  const defaultLocked = preferences.tasks_default_locked === true;

  // Das Feld erscheint nur, wenn es etwas zu wählen gibt - ohne freigegebene
  // Erinnerungsliste bliebe ein Dropdown mit der einzigen Option "nur lokal".
  // Ist die Abfrage selbst gescheitert (lists === null), bleibt es ebenfalls
  // weg: dann ist unbekannt, was zur Wahl stünde, und statt des Leerzustands
  // steht der Fehler da (mountTargetError).
  const options = lists ? reminderTargetOptions(lists, {
    local: t('tasks.syncTargetLocal'),
    unavailable: t('settings.tasksDefaultTargetUnavailable'),
  }, current) : [];
  let targetBody: Markup = nothing;
  if (options.length > 1) targetBody = targetField(options, current);
  else if (lists) targetBody = emptyState(user);

  draw(container, html`
    <section class="settings-section">
      <!-- Bewusst NICHT der Blatt-Titel: die Shell zeigt ihn bereits darüber,
           und ein h2, das ihn wiederholt, ist eine Überschrift ohne Aussage
           (Guard in test-typography.js). -->
      <h2 class="settings-section__title">${t('settings.tasksDefaultsTitle')}</h2>
      <div class="settings-card">
        <p class="settings-card-description">${t('settings.tasksDefaultsDescription')}</p>
        ${hidesPrivacyControls('tasks') ? nothing : visibilityField(defaultVisibility)}
        ${hidesPrivacyControls('tasks') ? nothing : lockedField(defaultLocked)}
        ${targetBody}
        ${reminderField(preferences)}
      </div>
    </section>
  `);
}

// Instant-Save mit Rollback auf den letzten gespeicherten Wert, damit ein
// abgelehnter Wert nicht sichtbar stehenbleibt.
function bindEvents(container: HTMLElement) {
  container.querySelector('#tasks-sync-reminders-link')?.addEventListener('click', (event) => {
    event.preventDefault();
    void navigate(SYNC_REMINDERS_PATH);
  });

  const visibilitySelect = container.querySelector<HTMLSelectElement>('#tasks-default-visibility');
  if (visibilitySelect) {
    let persistedVisibility = visibilitySelect.value;
    visibilitySelect.addEventListener('change', async () => {
      const value = visibilitySelect.value;
      visibilitySelect.disabled = true;
      try {
        await savePreferences({ tasks_default_visibility: value });
        persistedVisibility = value;
        showToast(t('settings.tasksDefaultsSaved'), 'success');
      } catch (error) {
        visibilitySelect.value = persistedVisibility;
        showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
      } finally {
        if (visibilitySelect.isConnected) visibilitySelect.disabled = false;
      }
    });
  }

  const lockedToggle = container.querySelector<HTMLInputElement>('#tasks-default-locked');
  if (lockedToggle) {
    lockedToggle.addEventListener('change', async () => {
      const value = lockedToggle.checked;
      lockedToggle.disabled = true;
      try {
        await savePreferences({ tasks_default_locked: value });
        showToast(t('settings.tasksDefaultsSaved'), 'success');
      } catch (error) {
        lockedToggle.checked = !value;
        showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
      } finally {
        if (lockedToggle.isConnected) lockedToggle.disabled = false;
      }
    });
  }

  const reminderSelect = container.querySelector<HTMLSelectElement>('#tasks-reminder-offset');
  if (reminderSelect) {
    let persistedLead = reminderSelect.value;
    reminderSelect.addEventListener('change', async () => {
      const value = reminderSelect.value;
      reminderSelect.disabled = true;
      try {
        // Empty is "no value of my own": the server drops it, and the household
        // default counts again.
        let lead: number | 'off' | null = null;
        if (value === 'off') lead = 'off';
        else if (value !== '') lead = Number(value);
        await savePreferences({ tasks_reminder_offset: lead });
        persistedLead = value;
        showToast(t('settings.tasksReminderSaved'), 'success');
      } catch (error) {
        reminderSelect.value = persistedLead;
        showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
      } finally {
        if (reminderSelect.isConnected) reminderSelect.disabled = false;
      }
    });
  }

  const targetSelect = container.querySelector<HTMLSelectElement>('#tasks-default-target');
  if (!targetSelect) return;

  let persisted = targetSelect.value;
  targetSelect.addEventListener('change', async () => {
    const value = targetSelect.value;
    targetSelect.disabled = true;
    try {
      await savePreferences({ tasks_default_target: value });
      persisted = value;
      showToast(t('settings.tasksDefaultsSaved'), 'success');
    } catch (error) {
      targetSelect.value = persisted;
      showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
    } finally {
      if (targetSelect.isConnected) targetSelect.disabled = false;
    }
  });
}

// Der Fehler steht in der Karte, unter der Beschreibung - an der Stelle, an
// der sonst Feld oder Leerzustand stünden. Erneut versuchen baut den Abschnitt
// neu auf und legt den Fokus dorthin, wo es weitergeht: aufs Feld, auf den
// Leerzustand-Link oder, scheitert es wieder, auf den neuen Knopf.
function mountTargetError(container: HTMLElement, user: SettingsUser | null | undefined) {
  container.querySelector('.settings-card')?.appendChild(createRetryState({
    message: t('settings.tasksDefaultTargetLoadError'),
    onRetry: async () => {
      await render(container, { user });
      container.querySelector<HTMLElement>('#tasks-default-target, #tasks-sync-reminders-link, .settings-retry-state__button')
        ?.focus?.({ preventScroll: true });
    },
  }));
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams = {}) {
  // GET /tasks/sync-targets 403s for anyone without write access (it carries
  // each CalDAV account's URL - see the route's own comment) - a reader gets
  // no default target to pick anyway, since they create no tasks. Asking
  // only turned that into an unhelpful "couldn't load, retry" card (#3434).
  //
  // `undefined` (not `[]`) for a reader: `[]` is what write access sees when
  // nothing is released, and renderPage then draws the empty-state hint -
  // which for a reader can be a false claim, since lists may well be
  // released, they just were never asked for. `undefined` is falsy like
  // `null` so renderPage skips the field, but unlike `null` it does not
  // read as "the request failed" and mount the retry card.
  const canPickTarget = moduleAccess('tasks') === 'write';
  const [preferences, lists] = await Promise.all([
    getPreferences(),
    canPickTarget
      ? api.get('/tasks/sync-targets')
        .then((res) => res.data?.caldav || [])
        .catch((error) => {
          console.error('[Settings] Reminder lists for tasks failed to load:', error);
          return null;
        })
      : Promise.resolve(undefined),
  ]);
  renderPage(container, preferences, lists, user);
  if (lists === null) mountTargetError(container, user);
  bindEvents(container);
}
