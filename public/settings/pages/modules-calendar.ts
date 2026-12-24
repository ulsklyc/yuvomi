/**
 * Module: Settings - calendar, for the household
 * Purpose: usual length of an event, first day of the week and the holidays. What a person sets for
 *          their own events stands in personal-calendar.ts, on the same sheet.
 * Parts: modules-calendar/events.ts, modules-calendar/holidays.ts, modules-calendar/holiday-place.ts
 */
import { html } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { getPreferences } from '/settings/preferences-cache.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';
import { bindWeekStart, eventsSection, weekStartSection } from './modules-calendar/events.ts';
import { bindHolidays, holidaysSection } from './modules-calendar/holidays.ts';

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  void user;
  const preferences = await getPreferences();
  draw(container, html`${eventsSection(preferences)}${weekStartSection(preferences)}${holidaysSection(preferences)}`);
  bindWeekStart(container, preferences);
  await bindHolidays(container, preferences);
}
