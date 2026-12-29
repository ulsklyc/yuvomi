/**
 * Module: settings sheet "appearance" (/settings/personal/appearance) and the section
 *         "display on this device" of the sheet "this device" (`data-part="device"`)
 * Purpose: loads the preferences and draws the sheet from its parts in ./personal-appearance/:
 *          theme, language, region (its choices in region-options), module-colors,
 *          device-display.
 * Dependencies: lit-html, /settings/preferences-cache.ts, /utils/lit-draw.ts.
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { getPreferences } from '/settings/preferences-cache.ts';
import { setDisplayTimeZone } from '/shared/timezone.ts';
import { draw } from '/utils/lit-draw.ts';
import { applyFetchedLargeText, displayedLargeText, largeTextMark } from '/utils/large-text.ts';
import type { RegionPrefs } from '/utils/region-presets.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';
import { safeStorageSet, type AppearancePreferences } from './personal-appearance/common.ts';
import { renderDeviceDisplay } from './personal-appearance/device-display.ts';
import { bindDataLanguage, bindLocale, languageSection } from './personal-appearance/language.ts';
import { bindModuleColors, moduleColorsSection, moduleColorTokens } from './personal-appearance/module-colors.ts';
import { applyNumberLocale, bindRegion, mountTimezoneMismatch, regionSection } from './personal-appearance/region.ts';
import { bindTheme, themeSection } from './personal-appearance/theme.ts';

function renderLoadError(container: HTMLElement) {
  draw(container, html`
    <div class="settings-card">
      <p class="form-error" role="alert">${t('settings.loadError')}</p>
      <div class="settings-form-actions">
        <button type="button" class="btn btn--secondary" id="appearance-retry">${t('settings.retry')}</button>
      </div>
    </div>
  `);
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  if (container.dataset?.part === 'device') {
    // `screensaver_enabled` (GET /preferences): ist Immich verbunden? Scheitert
    // die Frage, bleiben die Optionen stehen - lieber einstellbar als versteckt.
    let screensaverOn = true;
    try { screensaverOn = (await getPreferences()).screensaver_enabled !== false; } catch { /* s. o. */ }
    renderDeviceDisplay(container, { screensaverOn, isAdmin: user?.role === 'admin' });
    return;
  }
  try {
    const mark = largeTextMark();
    const loaded = await getPreferences();
    const preferences: AppearancePreferences = {
      currency: loaded.currency || 'EUR',
      date_format: loaded.date_format || 'dmy',
      time_format: loaded.time_format || '24h',
      region: loaded.region || null,
      language: loaded.language || null,
      language_auto: loaded.language_auto || 'en',
      // Beide Zonen-Felder gehoeren hier durchgereicht: die Abschnitte lesen sie
      // (Auswahlzustand und Automatik-Label), und ohne sie stand das Feld nach
      // dem Speichern beim naechsten Oeffnen wieder auf "Automatisch (UTC)" -
      // die Zone WAR gesetzt, das Formular zeigte sie nur nicht.
      timezone: loaded.timezone || null,
      timezone_effective: loaded.timezone_effective || null,
      module_colors: loaded.module_colors || {},
      // A save still on its way wins over the cached answer; the offline snapshot has no field.
      large_text: displayedLargeText(loaded.large_text, mark),
      // Haushaltweit; die Modulfarben zeigen nur Module, die an sind (#2406).
      // Nur gelesen (geschaltet wird allein in Aktive Module), daher der eigene Name.
      offModules: Array.isArray(loaded.disabled_modules) ? loaded.disabled_modules : [],
    };

    safeStorageSet('yuvomi-date-format', preferences.date_format!);
    safeStorageSet('yuvomi-time-format', preferences.time_format!);
    setDisplayTimeZone(preferences.timezone);
    // Changed on another device since this session started (#2886).
    applyFetchedLargeText(loaded.large_text, mark);
    applyNumberLocale(preferences as RegionPrefs);
    const isAdmin = user?.role === 'admin';
    const colorTokens = moduleColorTokens();
    draw(container, html`
      ${themeSection(preferences.large_text === true)}
      ${languageSection(preferences, isAdmin)}
      ${regionSection(preferences, isAdmin)}
      ${moduleColorsSection(preferences, colorTokens)}
    `);
    bindTheme(container);
    bindModuleColors(container, colorTokens);
    bindLocale(container, () => render(container, { user }));
    bindDataLanguage(container);
    bindRegion(container);
    mountTimezoneMismatch(container, preferences, isAdmin);
  } catch {
    renderLoadError(container);
    container.querySelector('#appearance-retry')?.addEventListener('click', () => {
      render(container, { user });
    });
  }
}
