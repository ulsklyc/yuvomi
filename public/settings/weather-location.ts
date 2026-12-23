import { api } from '/api.js';
import { getLocale, t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { isImeComposing } from '/utils/ux.js';
import { showToast } from '/utils/toast-show.ts';
import { settingRowHtml, settingSwitchRowHtml } from '/settings/components.ts';
import { clearFieldError, reportFieldError } from '/components/modal.js';

/**
 * Location form for the weather widget - once for the household (`admin-weather`),
 * once per member (`personal-weather`). Both sheets render the same five fields
 * with the same i18n keys and had implemented `requestLocation` including the
 * coordinate validation twice (Critique 2026-07-27).
 *
 * `scope` is at the same time the id prefix of the fields, so that the existing DOM
 * contracts (`#weather-lat`, `#pweather-lat`, ...) stay unchanged.
 */
export const HOUSEHOLD_WEATHER_SCOPE = 'weather';
export const PERSONAL_WEATHER_SCOPE = 'pweather';

type WeatherCoord = number | string;
type WeatherValues = { lat?: WeatherCoord | null; lon?: WeatherCoord | null; city?: string | null; units?: string | null; auto_locate?: boolean | null };
type WeatherPlace = { name: string; admin1?: string | null; admin2?: string | null; country?: string | null; latitude?: number; longitude?: number };
type WeatherSearchState = { seq: number; controller: AbortController | null };
// What the search and pick helpers need of their container (a fake in the tests has only these).
type WeatherContainer = Pick<HTMLElement, 'querySelector'> & { isConnected?: boolean };

export function isConnectedWeatherControl(control: { isConnected?: boolean } | null | undefined, container: { isConnected?: boolean } | null | undefined): boolean {
  return Boolean(control?.isConnected && container?.isConnected);
}

export function hasValidWeatherCoords(lat: WeatherCoord, lon: WeatherCoord): boolean {
  const latitude = Number(lat);
  const longitude = Number(lon);
  return lat !== ''
    && lon !== ''
    && Number.isFinite(latitude)
    && Number.isFinite(longitude)
    && latitude >= -90
    && latitude <= 90
    && longitude >= -180
    && longitude <= 180;
}

/** "Berlin (52.52, 13.41)" - the place as the form currently holds it. */
export function weatherPlaceText({ lat, lon, city }: WeatherValues = {}): string {
  if (!hasValidWeatherCoords(lat ?? '', lon ?? '')) return '';
  const coords = `${Number(lat).toFixed(2)}, ${Number(lon).toFixed(2)}`;
  return city ? `${city} (${coords})` : coords;
}

/**
 * Second line of a hit: region and country, without repeating the name. If a hit
 * shares name, region and country with another one in the list ("Halle" twice in
 * Flanders), the district goes in front - otherwise two identical rows would stand
 * one under the other.
 */
export function weatherPlaceMeta(place: WeatherPlace, places: WeatherPlace[] = []): string {
  const key = (p: WeatherPlace) => [p?.name, p?.admin1, p?.country].join('|');
  const twin = places.some((other) => other !== place && key(other) === key(place));
  const parts = [twin ? place?.admin2 : null, place?.admin1, place?.country]
    .filter((part, i, all) => part && part !== place?.name && all.indexOf(part) === i);
  // If the district is missing or has the same name in both, only the coordinates
  // still tell them apart.
  const stillTwin = twin && places.some((other) => other !== place && key(other) === key(place)
    && (other?.admin2 ?? null) === (place?.admin2 ?? null));
  if (stillTwin && Number.isFinite(place?.latitude) && Number.isFinite(place?.longitude)) {
    parts.push(`${place.latitude!.toFixed(2)}, ${place.longitude!.toFixed(2)}`);
  }
  return parts.join(', ');
}

export function weatherLocationFieldsHtml({ scope, values = {}, autoLocateDisabled = false }: { scope: string; values?: WeatherValues; autoLocateDisabled?: boolean }): string {
  const units = values.units === 'imperial' ? 'imperial' : 'metric';
  const current = weatherPlaceText(values);
  // PLACE SEARCH BEFORE COORDINATES (R20, Ulas 2026-10-17). Until then the form
  // required latitude and longitude and sent both to openstreetmap.org. Now the
  // search for the place name stands at the top (Open-Meteo geocoding via the
  // server, GET /weather/geocode); it searches only on "Search" or Enter, not on
  // every keystroke. The coordinates remain as a fallback under "Coordinates by
  // hand" - whoever picks a place fills them in, and there they stay to check and
  // correct. The field is a form field with a visible label, not a page filter:
  // hence `type="text"` with `enterkeyhint="search"` instead of the search capsule
  // (renderPageSearch filters while typing, here only Enter asks the server).
  //
  // A FORM DIALECT (R19, settings B7): rows of the group, the auto-locate as a
  // switch row, the locating by button under the group.
  const manualOpen = Boolean(current && !values.city);
  return `
    <div class="row-carrier settings-group">
      ${settingRowHtml({
        label: t('settings.weatherPlaceLabel'), labelFor: `${scope}-place`,
        description: t('settings.weatherPlaceHint'), descriptionId: `${scope}-place-hint`,
        stacked: true, field: true, className: 'weather-place',
        control: `
          <div class="weather-place__search">
            <input class="form-input" type="text" id="${scope}-place" maxlength="100"
              enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
              aria-describedby="${scope}-place-hint ${scope}-place-current"
              placeholder="${esc(t('settings.weatherPlacePlaceholder'))}">
            <button type="button" class="btn btn--secondary" id="${scope}-place-btn">${esc(t('settings.weatherPlaceSearch'))}</button>
          </div>
          <p class="form-hint weather-place__current" id="${scope}-place-current">${esc(current
            ? t('settings.weatherPlaceCurrent', { place: current })
            : t('settings.weatherPlaceNone'))}</p>
          <ul class="weather-place__results" id="${scope}-place-results" aria-label="${esc(t('settings.weatherPlaceResultsLabel'))}" hidden></ul>
          <p class="weather-place__status sr-only" id="${scope}-place-status" role="status" aria-live="polite"></p>`,
      })}
      ${settingSwitchRowHtml({
        label: t('settings.weatherAutoLocateLabel'),
        checked: !!values.auto_locate,
        disabled: autoLocateDisabled,
        description: t('settings.weatherAutoLocateHint'),
        descriptionId: `${scope}-auto-locate-hint`,
        attrs: { id: `${scope}-auto-locate` },
      })}
      ${settingRowHtml({
        label: t('settings.weatherUnitsLabel'), labelFor: `${scope}-units`,
        control: `<select class="form-input" id="${scope}-units">
          <option value="metric"${units === 'metric' ? ' selected' : ''}>${t('settings.weatherUnitsMetric')}</option>
          <option value="imperial"${units === 'imperial' ? ' selected' : ''}>${t('settings.weatherUnitsImperial')}</option>
        </select>`,
      })}
    </div>
    <div class="settings-form-actions">
      <button type="button" class="btn btn--secondary btn--sm" id="${scope}-locate-btn">
        <i data-lucide="map-pin" aria-hidden="true"></i>
        ${t('settings.weatherLocateBtn')}
      </button>
    </div>
    <section class="settings-disclosure weather-manual">
      <button type="button" class="settings-disclosure__trigger" id="${scope}-manual-trigger"
        aria-controls="${scope}-manual-panel" aria-expanded="${manualOpen}">
        ${esc(t('settings.weatherManualTitle'))}
        <i class="settings-disclosure__icon" data-lucide="chevron-down" aria-hidden="true"></i>
      </button>
      <div class="settings-disclosure__panel" id="${scope}-manual-panel" aria-labelledby="${scope}-manual-trigger"${manualOpen ? '' : ' hidden'}>
        <div class="row-carrier settings-group">
          ${settingRowHtml({
            label: t('settings.weatherLatLabel'), labelFor: `${scope}-lat`,
            control: `<input class="form-input" type="number" id="${scope}-lat" step="any" min="-90" max="90"
              value="${esc(values.lat ?? '')}" placeholder="${t('settings.weatherLatPlaceholder')}">`,
          })}
          ${settingRowHtml({
            label: t('settings.weatherLonLabel'), labelFor: `${scope}-lon`,
            control: `<input class="form-input" type="number" id="${scope}-lon" step="any" min="-180" max="180"
              value="${esc(values.lon ?? '')}" placeholder="${t('settings.weatherLonPlaceholder')}">`,
          })}
          ${settingRowHtml({
            label: t('settings.weatherCityLabel'), labelFor: `${scope}-city`,
            control: `<input class="form-input" type="text" id="${scope}-city" maxlength="100"
              value="${esc(values.city ?? '')}" placeholder="${t('settings.weatherCityPlaceholder')}">`,
          })}
        </div>
        <p class="form-hint">${t('settings.weatherCoordHint')}</p>
      </div>
    </section>
  `;
}

/** Expands "Coordinates by hand" - a coordinate error stands there. */
export function openWeatherManual(container: HTMLElement, scope: string) {
  const trigger = container.querySelector<HTMLElement>(`#${scope}-manual-trigger`);
  const panel = container.querySelector<HTMLElement>(`#${scope}-manual-panel`);
  if (!trigger || !panel) return;
  trigger.setAttribute('aria-expanded', 'true');
  panel.hidden = false;
}

/**
 * Without coordinates the place is missing: the message stands at the place search,
 * not as "invalid coordinates" at fields that are collapsed. Returns true if a
 * message was given.
 */
export function reportMissingWeatherPlace(container: HTMLElement, scope: string, location: { lat: WeatherCoord; lon: WeatherCoord }): boolean {
  const search = container.querySelector<HTMLInputElement>(`#${scope}-place`);
  if (!search || location.lat !== '' || location.lon !== '') return false;
  reportFieldError(search, t('settings.weatherPlaceRequired'));
  return true;
}

export function readWeatherLocation(container: WeatherContainer, scope: string) {
  return {
    lat: container.querySelector<HTMLInputElement>(`#${scope}-lat`)?.value.trim() ?? '',
    lon: container.querySelector<HTMLInputElement>(`#${scope}-lon`)?.value.trim() ?? '',
    city: container.querySelector<HTMLInputElement>(`#${scope}-city`)?.value.trim() ?? '',
    units: container.querySelector<HTMLSelectElement>(`#${scope}-units`)?.value ?? 'metric',
    auto_locate: container.querySelector<HTMLInputElement>(`#${scope}-auto-locate`)?.checked ?? false,
  };
}

function requestLocation(container: HTMLElement, scope: string, locateButton: HTMLButtonElement) {
  if (!navigator.geolocation) {
    showToast(t('settings.weatherLocateUnsupported'), 'warning');
    return;
  }

  locateButton.disabled = true;
  navigator.geolocation.getCurrentPosition(
    (position) => {
      // The callback can arrive after a sheet change; then the form no longer belongs
      // to the document and must no longer be written to.
      if (!isConnectedWeatherControl(locateButton, container)) return;

      container.querySelector<HTMLInputElement>(`#${scope}-lat`)!.value = position.coords.latitude.toFixed(4);
      container.querySelector<HTMLInputElement>(`#${scope}-lon`)!.value = position.coords.longitude.toFixed(4);
      setPlaceCurrent(container, scope);
      locateButton.disabled = false;
      showToast(t('settings.weatherLocateSuccess'), 'success');
    },
    (error) => {
      if (!isConnectedWeatherControl(locateButton, container)) return;

      locateButton.disabled = false;
      showToast(t(geolocationErrorKey(error)), 'danger');
    },
    { enableHighAccuracy: true, timeout: 8000 },
  );
}

function setPlaceCurrent(container: WeatherContainer, scope: string) {
  const line = container.querySelector<HTMLElement>(`#${scope}-place-current`);
  if (!line) return;
  const text = weatherPlaceText(readWeatherLocation(container, scope));
  line.textContent = text ? t('settings.weatherPlaceCurrent', { place: text }) : t('settings.weatherPlaceNone');
}

/**
 * The error sentence for the location query. The browser names the case as a
 * number (1 = denied); its `message` is diagnostics and speaks its own language.
 */
export function geolocationErrorKey(error: { code?: number; message?: string } | null | undefined): string {
  return error?.code === 1 ? 'settings.weatherLocateDenied' : 'settings.weatherLocateFailed';
}

/** The error sentence for a failed search - at the field, translated. */
export function geocodeErrorKey(error: { data?: { reason?: string }; message?: string } | null | undefined): string {
  const reason = error?.data?.reason;
  if (reason === 'name_too_short') return 'settings.weatherPlaceTooShort';
  return 'settings.weatherPlaceUnavailable';
}

/**
 * Searches for the place in the field and shows the hits as a list of buttons. A
 * later search overtakes a running one (abort + sequence number), so that a slow
 * answer does not overwrite the hits of the newer one.
 */
async function searchPlace(container: WeatherContainer, scope: string, state: WeatherSearchState) {
  const input = container.querySelector<HTMLInputElement>(`#${scope}-place`);
  const list = container.querySelector<HTMLElement>(`#${scope}-place-results`);
  const status = container.querySelector<HTMLElement>(`#${scope}-place-status`);
  const button = container.querySelector<HTMLButtonElement>(`#${scope}-place-btn`);
  if (!input || !list) return;
  const name = input.value.trim();
  if (name.length < 2) {
    // The old hit list belongs to another name, and a search still running must not
    // refill it after the message: abort, keep counting the sequence number, clear
    // list and announcement.
    state.controller?.abort();
    state.controller = null;
    state.seq += 1;
    if (button) button.disabled = false;
    list.replaceChildren();
    list.hidden = true;
    if (status) status.textContent = '';
    reportFieldError(input, t('settings.weatherPlaceTooShort'));
    return;
  }
  // A new attempt with the same name fires neither `input` nor `change`: the error of
  // the last attempt then does not clear itself and would stand next to the hits of
  // this one (Codex on R20).
  clearFieldError(input);
  state.controller?.abort();
  const controller = new AbortController();
  state.controller = controller;
  const seq = ++state.seq;
  if (button) button.disabled = true;
  let places: WeatherPlace[] | null = null;
  let failure: { data?: { reason?: string } } | null = null;
  try {
    const params = new URLSearchParams({ name, lang: getLocale() });
    const res = await api.get(`/weather/geocode?${params}`, { signal: controller.signal });
    if (res?.data === null) failure = { data: { reason: res.reason } };
    else places = Array.isArray(res?.data) ? res.data : [];
  } catch (error: any) {
    if (error?.name === 'AbortError') return;
    failure = error;
  } finally {
    if (seq === state.seq && button) button.disabled = false;
  }
  if (seq !== state.seq || !isConnectedWeatherControl(input, container)) return;

  list.replaceChildren();
  if (failure) {
    list.hidden = true;
    reportFieldError(input, t(geocodeErrorKey(failure)), { focus: false });
    return;
  }
  if (!places!.length) {
    list.hidden = true;
    reportFieldError(input, t('settings.weatherPlaceNotFound'), { focus: false });
    return;
  }
  for (const place of places!) {
    const item = document.createElement('li');
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'weather-place__option';
    const label = document.createElement('span');
    label.className = 'weather-place__name';
    label.textContent = place.name;
    option.append(label);
    const meta = weatherPlaceMeta(place, places!);
    if (meta) {
      const sub = document.createElement('span');
      sub.className = 'weather-place__meta';
      sub.textContent = meta;
      option.append(sub);
    }
    option.addEventListener('click', () => pickPlace(container, scope, place));
    item.append(option);
    list.append(item);
  }
  list.hidden = false;
  if (status) status.textContent = t('settings.weatherPlacePick');
}

function pickPlace(container: WeatherContainer, scope: string, place: WeatherPlace) {
  const lat = container.querySelector<HTMLInputElement>(`#${scope}-lat`);
  const lon = container.querySelector<HTMLInputElement>(`#${scope}-lon`);
  const city = container.querySelector<HTMLInputElement>(`#${scope}-city`);
  if (lat) lat.value = Number(place.latitude).toFixed(4);
  if (lon) lon.value = Number(place.longitude).toFixed(4);
  if (city) city.value = place.name;
  const list = container.querySelector<HTMLElement>(`#${scope}-place-results`);
  if (list) { list.replaceChildren(); list.hidden = true; }
  setPlaceCurrent(container, scope);
  const status = container.querySelector<HTMLElement>(`#${scope}-place-status`);
  if (status) status.textContent = t('settings.weatherPlaceChosen', { place: place.name });
  // The list is gone and with it the focused button: back into the field, not onto
  // the page background.
  container.querySelector<HTMLInputElement>(`#${scope}-place`)?.focus();
}

export function bindWeatherLocationEvents(container: HTMLElement, scope: string) {
  const locateButton = container.querySelector<HTMLButtonElement>(`#${scope}-locate-btn`);
  locateButton?.addEventListener('click', () => requestLocation(container, scope, locateButton!));

  const autoLocate = container.querySelector<HTMLInputElement>(`#${scope}-auto-locate`);
  autoLocate?.addEventListener('change', () => {
    if (autoLocate!.checked && locateButton) requestLocation(container, scope, locateButton);
  });

  const state: WeatherSearchState = { seq: 0, controller: null };
  const place = container.querySelector<HTMLInputElement>(`#${scope}-place`);
  // Enter in the search field searches - without this it would submit the whole form.
  place?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || isImeComposing(event)) return;
    event.preventDefault();
    searchPlace(container, scope, state);
  });
  container.querySelector<HTMLButtonElement>(`#${scope}-place-btn`)?.addEventListener('click', () => searchPlace(container, scope, state));

  // Coordinates changed by hand: the "Current" line follows.
  for (const field of ['lat', 'lon', 'city']) {
    container.querySelector(`#${scope}-${field}`)?.addEventListener?.('input', () => setPlaceCurrent(container, scope));
  }

  const trigger = container.querySelector<HTMLButtonElement>(`#${scope}-manual-trigger`);
  const panel = container.querySelector<HTMLElement>(`#${scope}-manual-panel`);
  trigger?.addEventListener('click', () => {
    const next = trigger!.getAttribute('aria-expanded') !== 'true';
    trigger!.setAttribute('aria-expanded', String(next));
    if (panel) panel.hidden = !next;
  });
}

export const __test = { searchPlace, pickPlace };
