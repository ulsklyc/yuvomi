import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, fieldDefault, foreign, type Markup } from '/utils/lit-draw.ts';
import { settingRowTemplate, settingSwitchRowTemplate } from '/settings/components.ts';
import { reminderOffsetOptions, pickCustomReminderOffset } from '/utils/schedule-reminder-offset.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';

type SchedulePreferences = {
  reminderOffsetMinutes?: number | null;
  overtimeEnabled?: boolean | null;
  weeklyHours?: number | null;
};

/**
 * Schichtplan-Einstellungen, die nur fuer MICH gelten: Erinnerung vor der
 * eigenen Schicht, Ueberstunden markieren, eigene Wochenstunden.
 *
 * SEIT R14 HIER UND NICHT MEHR IM TAB "AUSWERTUNG" (Re-Critique 2026-09-28,
 * A2 P2-3): dort stand die Karte "Meine Einstellungen" in einer Leseansicht,
 * waehrend das Modulblatt nur die Vorlagen des Haushalts fuehrte - zwei Orte
 * fuer Schichtplan-Einstellungen, der eine versteckt. Jetzt stehen beide im
 * Blatt des Moduls: dieser Abschnitt "Fuer mich", die Vorlagen "Fuer den
 * Haushalt" (modules-options.ts).
 *
 * Kein Admin-Tor und keine Modul-Schreibsperre: die Werte haengen an der
 * eigenen users-Zeile (server/routes/schedule-preferences.js), und
 * server/index.js nimmt `/schedule/preferences` bewusst aus der Modul-Sperre
 * heraus (S-12) - auch ein Nur-lesen-Mitglied darf sie speichern.
 */
const DEFAULT_WEEKLY_HOURS = 40;

function scheduleSettings(preferences: SchedulePreferences): Markup {
  const offset = preferences.reminderOffsetMinutes ?? null;
  const active = offset != null;
  const overtimeEnabled = preferences.overtimeEnabled !== false;
  const weeklyHours = preferences.weeklyHours ?? DEFAULT_WEEKLY_HOURS;
  return html`
    <section class="settings-section schedule-reminder-settings">
      <!-- Bewusst NICHT der Blatt-Titel: die Shell zeigt ihn bereits darueber
           (Guard in test-typography.js). -->
      <h2 class="settings-section__title">${t('schedule.mySettings')}</h2>
      <!-- EIN FORMULAR-DIALEKT (R19, Einstellungen B7): je Thema eine Gruppe
           aus Schalter- und Wertzeile, statt Karten mit Feldern unter ihren
           Etiketten. -->
      <div class="row-carrier settings-group">
        ${settingSwitchRowTemplate({ label: t('schedule.reminderToggle'), checked: active, attrs: { id: 'schedule-reminder-toggle' } })}
        ${settingRowTemplate({
          label: t('schedule.reminderLeadTime'), labelFor: 'schedule-reminder-offset',
          description: t('schedule.reminderHint'), descriptionId: 'schedule-reminder-offset-hint',
          control: html`<select class="form-input" id="schedule-reminder-offset" aria-describedby="schedule-reminder-offset-hint" data-previous-value="${offset ?? 15}" ?disabled=${!active}>${foreign(reminderOffsetOptions(offset))}</select>`,
        })}
      </div>
      <div class="row-carrier settings-group">
        ${settingSwitchRowTemplate({
          label: t('schedule.overtimeTrackingToggle'), checked: overtimeEnabled,
          description: t('schedule.overtimeTrackingHint'), descriptionId: 'schedule-overtime-hint',
          attrs: { id: 'schedule-overtime-toggle' },
        })}
        ${settingRowTemplate({
          label: t('schedule.weeklyHoursLabel'), labelFor: 'schedule-weekly-hours',
          description: t('schedule.weeklyHoursHint'), descriptionId: 'schedule-weekly-hours-hint',
          control: html`<input class="form-input" type="number" inputmode="numeric" min="1" max="168" step="1" id="schedule-weekly-hours" ${fieldDefault(String(weeklyHours))} ?disabled=${!overtimeEnabled} aria-describedby="schedule-weekly-hours-hint">`,
        })}
      </div>
    </section>`;
}

async function save(patch: Partial<SchedulePreferences>): Promise<SchedulePreferences> {
  const result = await api.put('/schedule/preferences', patch);
  showToast(t('schedule.settingsSaved'), 'success');
  return result.data ?? {};
}

// Sofort-Speichern wie jedes Blatt; schlaegt es fehl, springt das Feld auf den
// letzten gespeicherten Wert zurueck, statt einen abgelehnten Wert stehen zu
// lassen.
function bindScheduleSettings(container: HTMLElement, preferences: SchedulePreferences) {
  let persisted = { ...preferences };
  const fail = (error: unknown) => showToast(errorSentence(error), 'danger');
  const reminderToggle = container.querySelector<HTMLInputElement>('#schedule-reminder-toggle');
  const offsetSelect = container.querySelector<HTMLSelectElement>('#schedule-reminder-offset');
  const overtimeToggle = container.querySelector<HTMLInputElement>('#schedule-overtime-toggle');
  const hoursInput = container.querySelector<HTMLInputElement>('#schedule-weekly-hours');

  reminderToggle?.addEventListener('change', async () => {
    // S-25: sofort sperren/entsperren, nicht erst nach dem Roundtrip.
    if (offsetSelect) offsetSelect.disabled = !reminderToggle.checked;
    const minutes = reminderToggle.checked ? Number(offsetSelect?.value ?? 15) : null;
    try { persisted = { ...persisted, ...(await save({ reminderOffsetMinutes: minutes })) }; }
    catch (error) {
      reminderToggle.checked = persisted.reminderOffsetMinutes != null;
      if (offsetSelect) offsetSelect.disabled = !reminderToggle.checked;
      fail(error);
    }
  });

  offsetSelect?.addEventListener('change', async () => {
    const commit = async (minutes: number) => {
      try { persisted = { ...persisted, ...(await save({ reminderOffsetMinutes: minutes })) }; }
      catch (error) { offsetSelect.value = String(persisted.reminderOffsetMinutes ?? 15); fail(error); }
    };
    // S-23: "Eigener Wert ..." speichert selbst nichts - erst die Eingabe.
    if (offsetSelect.value === 'custom') {
      await pickCustomReminderOffset(offsetSelect, commit);
      return;
    }
    offsetSelect.dataset.previousValue = offsetSelect.value;
    await commit(Number(offsetSelect.value));
  });

  overtimeToggle?.addEventListener('change', async () => {
    // S-24: Aus schaltet die Wochenstunden UND die Ueberstunden-Kachel der
    // Auswertung ab; das Feld sperrt sofort.
    if (hoursInput) hoursInput.disabled = !overtimeToggle.checked;
    try { persisted = { ...persisted, ...(await save({ overtimeEnabled: overtimeToggle.checked })) }; }
    catch (error) {
      overtimeToggle.checked = persisted.overtimeEnabled !== false;
      if (hoursInput) hoursInput.disabled = !overtimeToggle.checked;
      fail(error);
    }
  });

  hoursInput?.addEventListener('change', async () => {
    const hours = Math.min(168, Math.max(1, Math.round(Number(hoursInput.value) || DEFAULT_WEEKLY_HOURS)));
    hoursInput.value = String(hours);
    try { persisted = { ...persisted, ...(await save({ weeklyHours: hours })) }; }
    catch (error) { hoursInput.value = String(persisted.weeklyHours ?? DEFAULT_WEEKLY_HOURS); fail(error); }
  });
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  void user;
  const preferences = await api.get('/schedule/preferences').then((res) => res.data ?? {}).catch(() => ({}));
  draw(container, scheduleSettings(preferences));
  bindScheduleSettings(container, preferences);
}
