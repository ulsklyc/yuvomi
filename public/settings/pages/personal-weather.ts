import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { getPreferences, savePreferences, type Preferences } from '/settings/preferences-cache.ts';
import {
  PERSONAL_WEATHER_SCOPE as SCOPE,
  bindWeatherLocationEvents,
  hasValidWeatherCoords,
  openWeatherManual,
  readWeatherLocation,
  reportMissingWeatherPlace,
  weatherLocationFieldsHtml,
} from '/settings/weather-location.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import type { SettingsRenderParams, SettingsUser } from '/settings/registry.ts';

type WeatherUser = NonNullable<Preferences['weather_user']>;

/**
 * Persönlicher Standort je Mitglied; überschreibt den Haushaltsstandort aus
 * `admin-weather`. Beide Blätter teilen sich das Standortformular aus
 * `/settings/weather-location.ts`.
 */
function hasOwnLocation(wu: WeatherUser | null | undefined): boolean {
  return Boolean(wu && (wu.lat !== null || wu.lon !== null));
}

function renderPage(container: HTMLElement, prefs: Preferences, { admin = false } = {}) {
  const wu = prefs.weather_user ?? { lat: null, lon: null, city: null, units: null, auto_locate: null };
  const providerIsOpenMeteo = prefs.weather_provider === 'open-meteo'
    || (!prefs.weather_provider && hasOwnLocation(wu));
  const own = hasOwnLocation(wu);
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.personalWeatherTitle')}</h2>
      <div class="settings-card">
        <p class="settings-card-description">${t('settings.personalWeatherDescription')}</p>
        <div class="settings-sync-info">
          <span class="settings-sync-info__status${own ? ' settings-sync-info__status--connected' : ''}">
            ${own ? t('settings.personalWeatherSourceUser') : t('settings.personalWeatherSourceHousehold')}
          </span>
        </div>

        <form class="settings-form settings-form--compact" id="pweather-form" novalidate autocomplete="off">
          ${weatherLocationFieldsHtml({
            scope: SCOPE,
            values: wu,
            autoLocateDisabled: !providerIsOpenMeteo,
          })}
          <div id="pweather-form-error" class="form-error" role="alert" hidden></div>
          <div class="settings-form-actions">
            ${own ? `<button type="button" class="btn btn--secondary" id="pweather-reset-btn">${t('settings.personalWeatherUseHousehold')}</button>` : ''}
            <button type="submit" class="btn btn--primary">${t('settings.weatherSave')}</button>
          </div>
        </form>
      </div>
      ${/* WETTER AN ZWEI ORTEN, GEGENSEITIG VERWIESEN (R22, D13): der eigene
           Standort hier, der des Haushalts unter "Fotos und Wetter" - fuer
           Admins der Weg dorthin, wie beim Zyklus (personal-health.ts). */ ''}
      ${admin ? `<p class="form-hint settings-group__footer" id="pweather-household">
        ${esc(t('settings.weatherHouseholdLinkHint'))}
        <a href="/settings/admin/integrations?section=admin-weather" id="pweather-household-link">${esc(t('settings.pageIntegrations'))}</a>
      </p>` : ''}
    </section>
  `);
}

function bindEvents(container: HTMLElement, user: SettingsUser | null | undefined) {
  const form = container.querySelector<HTMLFormElement>('#pweather-form')!;
  const errorElement = container.querySelector<HTMLElement>('#pweather-form-error')!;

  bindWeatherLocationEvents(container, SCOPE);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorElement.hidden = true;
    const location = readWeatherLocation(container, SCOPE);
    if (reportMissingWeatherPlace(container, SCOPE, location)) return;
    if (!hasValidWeatherCoords(location.lat, location.lon)) {
      openWeatherManual(container, SCOPE);
      errorElement.textContent = t('settings.weatherCoordsInvalid');
      errorElement.hidden = false;
      return;
    }
    try {
      await savePreferences({
        weather_user: {
          lat: location.lat,
          lon: location.lon,
          city: location.city || null,
          units: location.units,
          auto_locate: location.auto_locate,
        },
      });
      window.yuvomi?.showToast(t('settings.personalWeatherSaved'), 'success');
      await render(container, { user });
    } catch (error) {
      errorElement.textContent = errorSentence(error, 'settings.preferenceSaveFailed');
      errorElement.hidden = false;
    }
  });

  container.querySelector('#pweather-reset-btn')?.addEventListener('click', async () => {
    try {
      await savePreferences({
        weather_user: { lat: null, lon: null, city: null, units: null, auto_locate: null },
      });
      window.yuvomi?.showToast(t('settings.personalWeatherReset'), 'success');
      await render(container, { user });
    } catch (error) {
      window.yuvomi?.showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
    }
  });
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  const prefs = await getPreferences();
  renderPage(container, prefs, { admin: user?.role === 'admin' });
  bindEvents(container, user);
  window.lucide?.createIcons({ el: container });
}
