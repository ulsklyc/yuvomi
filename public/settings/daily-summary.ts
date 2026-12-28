/**
 * Module: Settings - the daily summary (#3798)
 * Purpose: the section "Daily summary" of the notifications sheet: a switch and the time.
 *          Both save by themselves. The server writes the message, so it is told the language the
 *          app is shown in here; the last device that said so counts.
 * Dependencies: lit-html, /i18n.js, /api.js, /settings/components.ts.
 */
import { html } from 'lit-html';
import { getLocale, t } from '/i18n.js';
import { api } from '/api.js';
import { settingRowTemplate, settingSwitchRowTemplate } from '/settings/components.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { draw } from '/utils/lit-draw.ts';
import { isImeComposing } from '/utils/tactile.ts';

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

  /** What the server holds. */
  let saved: DailySummarySetting;
  /** The time asked for last, also while its answer is still on the way. */
  let wanted = '';
  let pending = 0;
  let queue: Promise<void> = Promise.resolve();

  // The field reports every readable step of typing: "06" on the way to "06:30" is a time already.
  const typing = () => Boolean(document.activeElement?.closest('#daily-summary-time') && document.activeElement.matches('input'));
  const show = () => {
    toggle.checked = saved.enabled;
    timeRow.hidden = !saved.enabled;
    wanted = saved.time;
    if (!typing() && time.value !== saved.time) time.value = saved.time;
  };
  const fail = (err: unknown) => {
    error.textContent = errorSentence(err);
    error.hidden = false;
  };
  // One after the other, and shown after the last one: an answer never undoes a newer choice.
  const save = (change: Partial<DailySummarySetting>) => {
    if (!pending) error.hidden = true;
    pending += 1;
    queue = queue.then(async () => {
      try {
        saved = (await api.put(PATH, { ...change, locale: getLocale() })).data;
      } catch (err) {
        fail(err);
      }
      pending -= 1;
      if (!pending) show();
    });
  };
  const saveTime = () => {
    // An emptied field is no time: back to the one that holds.
    if (!time.value) time.value = wanted;
    else if (time.value !== wanted) {
      wanted = time.value;
      save({ time: wanted });
    }
  };

  try {
    saved = (await api.get(PATH)).data;
  } catch (err) {
    fail(err);
    return;
  }
  show();
  toggle.disabled = false;
  toggle.addEventListener('change', () => save({ enabled: toggle.checked }));
  time.addEventListener('change', () => { if (!typing()) saveTime(); });
  time.addEventListener('focusout', saveTime);
  time.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeComposing(e) && typing()) saveTime(); });
  if (saved.enabled && saved.locale !== getLocale()) reportSummaryLocale(getLocale());
}
