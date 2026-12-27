/**
 * Module: Settings - the daily summary (#3798)
 * Purpose: the section "Daily summary" of the notifications sheet: a switch and the time.
 *          Both save at once. The server writes the message, so it is told the language the
 *          app is shown in here; the last device that said so counts.
 * Dependencies: lit-html, /i18n.js, /api.js, /settings/components.ts.
 */
import { html } from 'lit-html';
import { getLocale, t } from '/i18n.js';
import { api } from '/api.js';
import { settingRowTemplate, settingSwitchRowTemplate } from '/settings/components.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { draw } from '/utils/lit-draw.ts';

type DailySummarySetting = { enabled: boolean; time: string; locale: string | null };
type TimeField = HTMLElement & { value: string };

const PATH = '/push/daily-summary';

/** Tells the server the language of the summary; without a summary it keeps nothing. */
export async function reportSummaryLocale(locale: string): Promise<void> {
  // Beside the change of the language, never in its way: the notifications sheet says it again.
  try { await api.put(PATH, { locale }); } catch { /* see above */ }
}

export async function setupDailySummary(section: HTMLElement): Promise<void> {
  draw(section, html`
    <h2 class="settings-section__title">${t('settings.dailySummaryTitle')}</h2>
    <div class="row-carrier settings-group">
      ${settingSwitchRowTemplate({
        label: t('settings.dailySummaryLabel'),
        disabled: true,
        description: t('settings.dailySummaryDescription'),
        descriptionId: 'daily-summary-description',
        attrs: { id: 'daily-summary-toggle', 'aria-describedby': 'daily-summary-description daily-summary-error' },
      })}
      ${settingRowTemplate({
        id: 'daily-summary-time-row',
        hidden: true,
        label: t('settings.dailySummaryTimeLabel'),
        labelFor: 'daily-summary-time',
        control: html`<yuvomi-datepicker type="time" id="daily-summary-time"></yuvomi-datepicker>`,
      })}
    </div>
    <p class="form-error settings-group__footer" id="daily-summary-error" role="alert" hidden></p>
  `);
  const toggle = section.querySelector<HTMLInputElement>('#daily-summary-toggle')!;
  const time = section.querySelector<TimeField>('#daily-summary-time')!;
  const timeRow = section.querySelector<HTMLElement>('#daily-summary-time-row')!;
  const error = section.querySelector<HTMLElement>('#daily-summary-error')!;

  let saved: DailySummarySetting;
  const show = (setting: DailySummarySetting) => {
    saved = setting;
    toggle.checked = setting.enabled;
    timeRow.hidden = !setting.enabled;
    if (time.value !== setting.time) time.value = setting.time;
  };
  const fail = (err: unknown) => {
    error.textContent = errorSentence(err);
    error.hidden = false;
  };
  const save = async (change: Partial<DailySummarySetting>) => {
    error.hidden = true;
    toggle.disabled = true;
    try {
      show((await api.put(PATH, { ...change, locale: getLocale() })).data);
    } catch (err) {
      show(saved);
      fail(err);
    } finally {
      toggle.disabled = false;
    }
  };

  try {
    show((await api.get(PATH)).data);
  } catch (err) {
    fail(err);
    return;
  }
  toggle.disabled = false;
  toggle.addEventListener('change', () => save({ enabled: toggle.checked }));
  time.addEventListener('change', () => {
    // An emptied field is no time: back to the one that holds.
    if (!time.value) time.value = saved.time;
    else if (time.value !== saved.time) save({ time: time.value });
  });
  if (saved!.enabled && saved!.locale !== getLocale()) reportSummaryLocale(getLocale());
}
