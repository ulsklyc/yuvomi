import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { getPreferences, savePreferences, type Preferences } from '/settings/preferences-cache.ts';
import {
  HOUSEHOLD_WEATHER_SCOPE as SCOPE,
  bindWeatherLocationEvents,
  hasValidWeatherCoords,
  openWeatherManual,
  readWeatherLocation,
  reportMissingWeatherPlace,
  weatherLocationFieldsHtml,
} from '/settings/weather-location.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import type { SettingsRenderParams, SettingsUser } from '/settings/registry.ts';

type WeatherSource = {
  source: string;
  provider: string | null;
  lat?: string | number | null;
  lon?: string | number | null;
  city?: string | null;
  units?: string | null;
};

/**
 * Haushalts-Standardstandort für das Wetter-Widget. Lag bis zum IA-Umbau in
 * `modules-dashboard` neben dem Anwendungsnamen, unter dem Label "Übersicht" -
 * ein Blatt, das keine einzige Widget-Einstellung trug (Critique 2026-07-27).
 * Das Gegenstück je Mitglied ist `personal-weather`; beide teilen sich das
 * Standortformular aus `/settings/weather-location.ts`.
 */
function providerLabel(weatherSource: WeatherSource) {
  const { source, provider } = weatherSource;
  if (source === 'env' && provider === 'open-meteo') return t('settings.weatherProviderOpenMeteoEnv');
  if (provider === 'open-meteo') return t('settings.weatherProviderOpenMeteo');
  if (provider === 'openweathermap') return t('settings.weatherProviderOwm');
  return t('settings.weatherProviderNone');
}

// Welche Konfiguration gilt, entscheidet der Server (`weather_source`, Regel in
// server/services/weather-source.js) - hier wird sie nur angezeigt. Vorher las
// die Seite nur `weather_provider` und sagte "Nicht konfiguriert", waehrend das
// Dashboard Wetter aus der `.env` zeigte (Web-Installer).
export function weatherSourceOf(preferences: Preferences) {
  return preferences?.weather_source ?? { source: 'none', provider: null };
}

// Nur ein hier gespeicherter Open-Meteo-Standort laesst sich hier entfernen.
// Dazu zaehlen auch Koordinaten ohne Anbieter, die ein frueheres "Entfernen"
// liegen liess - der Proxy nimmt sie, also muss man sie loswerden koennen.
export function canRemoveStoredWeather(weatherSource: WeatherSource) {
  return weatherSource.source === 'db' && weatherSource.provider === 'open-meteo';
}

/**
 * Statuszeile plus - bei Wetter aus der Serverkonfiguration - deren Standort
 * schreibgeschuetzt und der Weg, sie abzuschalten. Anders als bei E-Mail und
 * WebDAV gewinnt hier die Datenbank: das Formular darunter bleibt offen, und
 * wer speichert, uebersteuert die `.env`.
 */
export function weatherSourceHtml(weatherSource: WeatherSource) {
  const connected = weatherSource.provider === 'open-meteo';
  const status = `
        <div class="settings-sync-info">
          <span class="form-label">${t('settings.weatherActiveProvider')}</span>
          <span class="settings-sync-info__status${connected ? ' settings-sync-info__status--connected' : ''}">
            ${providerLabel(weatherSource)}
          </span>
        </div>`;
  if (weatherSource.source !== 'env') return status;

  const { lat, lon, city, units, provider } = weatherSource;
  const coords = lat && lon ? `${lat}, ${lon}` : '';
  const location = city && coords ? `${city} (${coords})` : (city || coords);
  const vars = provider === 'openweathermap' ? 'OPENWEATHER_*' : 'WEATHER_*';
  return `${status}
        <div class="settings-sync-info">
          <span class="form-label">${t('settings.weatherEnvLocationLabel')}</span>
          <span class="settings-sync-info__status">${esc(location)}</span>
        </div>
        <div class="settings-sync-info">
          <span class="form-label">${t('settings.weatherUnitsLabel')}</span>
          <span class="settings-sync-info__status">${units === 'imperial' ? t('settings.weatherUnitsImperial') : t('settings.weatherUnitsMetric')}</span>
        </div>
        <p class="form-hint" id="weather-env-hint">${t('settings.weatherEnvHint', { vars })}</p>`;
}

function renderPage(container: HTMLElement, preferences: Preferences) {
  const weatherSource = weatherSourceOf(preferences);
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.sectionWeather')}</h2>
      <div class="settings-card">
        <h3 class="settings-card__title">${t('settings.weatherTitle')}</h3>
        <p class="settings-card-description">${t('settings.weatherDescription')}</p>
        ${weatherSourceHtml(weatherSource)}

        <form class="settings-form settings-form--compact" id="weather-form" novalidate autocomplete="off">
          ${weatherLocationFieldsHtml({
            scope: SCOPE,
            values: {
              lat: preferences.weather_lat,
              lon: preferences.weather_lon,
              city: preferences.weather_city,
              units: preferences.weather_units,
              auto_locate: preferences.weather_auto_locate,
            },
          })}
          <p class="form-hint">${t('settings.weatherSwitchHint')}</p>
          ${/* WETTER AN ZWEI ORTEN, GEGENSEITIG VERWIESEN (R22, D13): der
               Satz nannte "Mein Wetter" schon, jetzt fuehrt er auch hin. */ ''}
          <p class="form-hint" id="weather-personal">${esc(t('settings.householdWeatherOverrideHint'))}
            <a href="/settings/personal/weather" id="weather-personal-link">${esc(t('settings.pageWeather'))}</a></p>
          <div id="weather-form-error" class="form-error" role="alert" hidden></div>
          <div class="settings-form-actions">
            ${canRemoveStoredWeather(weatherSource) ? `
              <button type="button" class="btn btn--danger" id="weather-remove-btn">${t('settings.weatherRemove')}</button>
            ` : ''}
            <button type="submit" class="btn btn--primary">${t('settings.weatherSave')}</button>
          </div>
        </form>
      </div>
    </section>
  `);
}

function bindWeatherEvents(container: HTMLElement, user: SettingsUser | null | undefined) {
  const form = container.querySelector<HTMLFormElement>('#weather-form')!;
  const errorElement = container.querySelector<HTMLElement>('#weather-form-error')!;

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
        weather_lat: location.lat,
        weather_lon: location.lon,
        weather_city: location.city,
        weather_units: location.units,
        weather_provider: 'open-meteo',
        weather_auto_locate: location.auto_locate,
      });
      window.yuvomi?.showToast(t('settings.weatherSaved'), 'success');
      await render(container, { user });
    } catch (error) {
      errorElement.textContent = errorSentence(error, 'settings.preferenceSaveFailed');
      errorElement.hidden = false;
    }
  });

  container.querySelector('#weather-remove-btn')?.addEventListener('click', async () => {
    try {
      // Koordinaten mit loeschen: ohne Anbieter nimmt der Proxy sie sonst
      // weiter, und die `.env`-Werte kaemen nie wieder zum Zug.
      await savePreferences({ weather_provider: null, weather_lat: null, weather_lon: null, weather_city: '' });
      const next = weatherSourceOf(await getPreferences());
      window.yuvomi?.showToast(
        next.source === 'env' ? t('settings.weatherRemovedEnv') : t('settings.weatherRemoved'),
        'success',
      );
      await render(container, { user });
    } catch (error) {
      window.yuvomi?.showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
    }
  });

  bindWeatherLocationEvents(container, SCOPE);
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  const preferences = await getPreferences();
  renderPage(container, preferences);
  bindWeatherEvents(container, user);
  window.lucide?.createIcons({ el: container });
}
