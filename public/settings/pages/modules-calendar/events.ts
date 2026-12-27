/**
 * Part of the calendar sheet (modules-calendar.ts): the usual length of an event and the first day
 * of the week. Both save at once.
 */
import { html } from 'lit-html';
import { setWeekStart, t } from '/i18n.js';
import { draw, type Markup } from '/utils/lit-draw.ts';
import { navigate } from '/shell/navigation.ts';
import { weekStartIndex, weekdayOrder } from '/shared/date.ts';
import { settingRowTemplate } from '/settings/components.ts';
import { savePreferences, type Preferences } from '/settings/preferences-cache.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { wireTablist } from '/utils/tablist.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';

type WeekStartTabOptions = {
  activeId: string;
  activeClass: string;
  mode: 'select';
  onChange: (value: string) => Promise<void>;
};

// Wochenstart-Optionen; Labels aus dem bestehenden Kalender-i18n (kein neuer
// Übersetzungsbedarf für die Wochentagsnamen).
const WEEK_START_OPTIONS = [
  { value: 'monday', labelKey: 'calendar.dayLongMonday' },
  { value: 'sunday', labelKey: 'calendar.dayLongSunday' },
  { value: 'saturday', labelKey: 'calendar.dayLongSaturday' },
];
const VALID_WEEK_STARTS = WEEK_START_OPTIONS.map((o) => o.value);
const dayNamesShort = () => [
  t('calendar.dayShortSunday'), t('calendar.dayShortMonday'), t('calendar.dayShortTuesday'),
  t('calendar.dayShortWednesday'), t('calendar.dayShortThursday'), t('calendar.dayShortFriday'),
  t('calendar.dayShortSaturday'),
];

// Sieben Mini-Zellen in der Reihenfolge des gewählten Wochenstarts; die erste
// Zelle ist hervorgehoben, damit die Wahl sofort sichtbar wird.
function weekStartPreview(weekStart: string): Markup {
  const names = dayNamesShort();
  return html`${weekdayOrder(weekStartIndex(weekStart)).map((idx, pos) => (
    html`<span class="week-start-preview__cell${pos === 0 ? ' week-start-preview__cell--start' : ''}">${names[idx]}</span>`
  ))}`;
}

const weekStartOf = (preferences: Preferences): string => (
  VALID_WEEK_STARTS.includes(preferences.week_start!) ? preferences.week_start! : 'monday'
);

const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120];

// Die per-user-Vorgaben für neue Termine (#497) sitzen in `personal-calendar`:
// `calendar_default_reminders` und `calendar_default_assign_me` schreiben per
// `cfgUserSet`, hinter diesem adminOnly-Blatt kam kein Mitglied an sie heran
// (Critique 2026-07-27). Hier bleibt, was haushaltweit gilt.
// Die Termin-Vorgaben stehen seit R10 im selben Blatt, unter "Fuer mich".
const PERSONAL_CALENDAR_PATH = '/settings/modules/calendar?section=personal-calendar';
// #965: ein Verweis auf externe ICS-Feeds (fuer Laender ohne eigene Liste)
// gehoert bewusst NICHT hierher - dieses Blatt haelt sich per `test-frontend-
// audit.js` ausdruecklich von jeder Erwaehnung des per-Nutzer-Abo-Blatts frei
// (eigener Zustaendigkeitsbereich). Der Hinweis lebt stattdessen dort.

/** Instant-Save: ein einzelner Wert braucht keinen separaten Speichern-Button. */
function durationSaver(stored: number) {
  let persisted = String(stored);
  return async (event: Event) => {
    const select = event.currentTarget as HTMLSelectElement;
    const chosen = select.value;
    select.disabled = true;
    try {
      await savePreferences({ calendar_default_duration: Number(chosen) || 60 });
      persisted = chosen;
      showToast(t('settings.calendarDurationSaved'), 'success');
    } catch (error) {
      select.value = persisted; // Rollback bei Fehler
      showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
    } finally {
      if (select.isConnected) select.disabled = false;
    }
  };
}

function toPersonalCalendar(event: Event) {
  event.preventDefault();
  navigate(PERSONAL_CALENDAR_PATH);
}

export function eventsSection(preferences: Preferences): Markup {
  const stored = Number(preferences.calendar_default_duration) || 60;
  // Eine Dauer, die nicht zur Wahl steht (ueber die API gespeichert), zeigt die erste - auch nach einem Fehler.
  const current = DURATION_OPTIONS.includes(stored) ? stored : DURATION_OPTIONS[0];
  return html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.calendarSectionEvents')}</h2>
      <!-- Zeilen statt je einer Karte (R17, E9). Die Zeile heisst wie die
           fruehere Karte ("Standard-Termindauer", der Suchtreffer); das Feld
           darin hiess nur "Dauer". -->
      <div class="row-carrier settings-group">
        ${settingRowTemplate({
          label: t('settings.calendarDurationTitle'),
          labelFor: 'calendar-default-duration',
          description: t('settings.calendarDurationDescription'),
          descriptionId: 'calendar-default-duration-hint',
          control: html`<select class="form-input" id="calendar-default-duration" aria-describedby="calendar-default-duration-hint" @change=${durationSaver(current)}>
            ${DURATION_OPTIONS.map((minutes) => html`<option value="${minutes}" ?selected=${minutes === current}>${t('settings.calendarDurationMinutes', { count: minutes })}</option>`)}
          </select>`,
        })}
      </div>
      <p class="form-hint settings-group__footer">
        ${t('settings.calendarPersonalDefaultsHint')}
        <a href="/settings/modules/calendar?section=personal-calendar" id="calendar-personal-link" @click=${toPersonalCalendar}>${t('settings.pageCalendarDefaults')}</a>
      </p>
    </section>`;
}

export function weekStartSection(preferences: Preferences): Markup {
  const current = weekStartOf(preferences);
  return html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.calendarSectionView')}</h2>
      <div class="row-carrier settings-group">
        <!-- Das Segment der Shell (.segmented, panel.css), wie das Theme -
             genau einer von drei Werten gilt. -->
        ${settingRowTemplate({
          stacked: true,
          label: t('settings.weekStartTitle'),
          labelId: 'week-start-label',
          description: t('settings.weekStartDescription'),
          control: html`<div class="segmented settings-segmented" id="week-start-toggle" role="radiogroup" aria-labelledby="week-start-label">
            ${WEEK_START_OPTIONS.map((o) => {
              const on = o.value === current;
              return html`
              <button type="button" class="segmented__item${on ? ' is-active' : ''}" role="radio"
                data-tab-id="${o.value}" aria-checked="${on}" tabindex="${on ? '0' : '-1'}">
                ${t(o.labelKey)}
              </button>`;
            })}
          </div>
          <div class="week-start-preview" id="week-start-preview" aria-hidden="true">
            ${weekStartPreview(current)}
          </div>`,
        })}
      </div>
    </section>`;
}

export function bindWeekStart(container: HTMLElement, preferences: Preferences) {
  const toggle = container.querySelector('#week-start-toggle')!;
  const preview = container.querySelector('#week-start-preview')!;

  let current = weekStartOf(preferences);

  // Geteilte gleitende Kapsel (Re-Critique 2026-09-27, D8).
  attachSegmentIndicator(toggle);
  const tablist = wireTablist(toggle, {
    activeId: current,
    activeClass: 'is-active',
    mode: 'select',
    onChange: async (value: string) => {
      draw(preview, weekStartPreview(value)); // optimistisch – Klick fühlt sich sofort an
      if (value === current || !VALID_WEEK_STARTS.includes(value)) return;
      const previous = current;
      current = value;
      try {
        await savePreferences({ week_start: value });
        // Der Datepicker liest den Wochenstart aus i18n.js (#2533).
        setWeekStart(value);
        // Parität zu date-format-changed/time-format-changed: erlaubt offenen
        // Ansichten, den Wochenstart ohne Neuladen zu übernehmen.
        window.dispatchEvent(new CustomEvent('week-start-changed', { detail: { weekStart: value } }));
        showToast(t('settings.weekStartSaved'), 'success');
      } catch (error) {
        // Erst `current`, dann das Zurueckstellen: setActive() ruft onChange erneut auf, und nur
        // weil der alte Wert dann schon gilt, speichert der zweite Aufruf ihn nicht noch einmal.
        current = previous;
        tablist.setActive(previous); // Rollback bei Fehler
        showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
      }
    },
  } as WeekStartTabOptions);
}
