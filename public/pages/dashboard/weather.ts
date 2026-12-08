import { api } from '/api.js';
import { t, getLocale } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { esc } from '/utils/html.js';
import { nearestPreset } from '/utils/dashboard-widgets.js';
import { showToast } from '/utils/toast-show.js';
import { TILE_PARTS, emptySpan, tileSpan } from './tile-grid.ts';
import { widgetEmpty, widgetHeader } from './tile-parts.ts';
import { draw } from './markup.ts';
import { safeUrl } from '/utils/safe-url.ts';

/** Temperature units the provider answers in. */
export type WeatherUnits = 'metric' | 'imperial' | 'standard';

/** The current-conditions block of the weather payload. */
interface WeatherCurrent {
  icon: string;
  desc: string;
  temp: number | null;
  feels_like: number | null;
  humidity: number | null;
  wind_speed: number | null;
}

/** One forecast day; a temperature is null when the provider does not report it. */
export interface WeatherDay {
  date: string;
  icon: string;
  desc: string;
  temp_max: number | null;
  temp_min: number | null;
}

/** The `weather` block of `/dashboard` (same shape as `/weather`), only the fields read here. */
export interface WeatherData {
  provider: string;
  units: WeatherUnits;
  city?: string | null;
  current: WeatherCurrent;
  forecast: WeatherDay[];
  today?: { date?: string; temp_max?: number | null; temp_min?: number | null };
}

// Geteilte Wetter-Bausteine für Karte UND Masthead-Zeile: Open-Meteo liefert
// Lucide-Icon-Namen + wmo.*-i18n-Keys; OWM (Legacy) liefert OWM-Icon-Codes
// (via /icon-Proxy) + bereits lokalisierten Beschreibungstext. OWM-Legacy kann
// zudem 'standard' (Kelvin) liefern; Open-Meteo nur metric/imperial.
export function weatherUnitSymbol(units: WeatherUnits): string {
  return units === 'imperial' ? '°F' : units === 'standard' ? 'K' : '°C';
}

export function weatherDescText(weather: WeatherData | null | undefined, desc: string): string {
  return weather?.provider === 'open-meteo' ? t(desc) : desc;
}

export function weatherIconHtml(weather: WeatherData | null | undefined, icon: string, cls: string, size: number, desc: string): string {
  if (weather?.provider === 'open-meteo') {
    return `<i data-lucide="${esc(icon)}" class="${cls}" aria-hidden="true"></i>`;
  }
  return `<img class="${cls}" src="${WEATHER_ICON_BASE}${esc(icon)}"
           alt="${esc(desc)}" width="${size}" height="${size}" loading="lazy">`;
}

/**
 * Die Wetterlage als Ton (tokens.css 5b) - sechs Werte, aus dem Icon-Namen
 * abgeleitet und NICHT aus dem Beschreibungstext: der ist lokalisiert und in
 * der OWM-Fassung sogar frei formuliert, das Icon dagegen ist beim selben
 * Provider immer derselbe Schlüssel.
 *
 * BEIDE PROVIDER LAUFEN DURCH DIESELBE FUNKTION, weil sie zwei Schreibweisen
 * für dieselbe Sache liefern: Open-Meteo Lucide-Namen (`cloud-rain`), OWM
 * Legacy dreistellige Codes mit Tag/Nacht-Suffix (`10d`). Zwei Funktionen
 * hätten sich beim nächsten neuen Zustand getrennt.
 *
 * Ein unbekannter Schlüssel liefert bewusst `null`: das Widget fällt dann auf
 * seinen bisherigen Modulton zurück, statt eine falsche Lage zu behaupten.
 */
export function weatherToneKey(icon: string): string | null {
  const key = String(icon || '');
  if (/^\d{2}[dn]$/.test(key)) {
    const code = key.slice(0, 2);
    const night = key.endsWith('n');
    if (code === '01') return night ? 'night' : 'clear';
    if (code === '02') return night ? 'night' : 'clear';
    if (code === '09' || code === '10') return 'rain';
    if (code === '11') return 'storm';
    if (code === '13') return 'snow';
    return 'cloud';                      // 03, 04, 50 (Nebel/Dunst)
  }
  if (key === 'sun') return 'clear';
  if (key === 'cloud-sun') return 'clear';
  if (key === 'moon' || key === 'cloud-moon') return 'night';
  if (key === 'cloud-lightning') return 'storm';
  if (key === 'cloud-snow') return 'snow';
  if (key === 'cloud-rain' || key === 'cloud-drizzle') return 'rain';
  if (key === 'cloud') return 'cloud';
  return null;
}

export function weatherToneAttr(icon: string): string {
  const tone = weatherToneKey(icon);
  return tone ? ` data-weather-tone="${tone}"` : '';
}

/**
 * Die Gangart der Glyphe - vier Bewegungen, und jede sagt, was sie zeigt:
 * `rays` dreht die Sonnenstrahlen um ihre Scheibe, `drift` lässt die Wolke
 * ziehen, `fall` schickt Tropfen und Flocken nach unten, `flash` lässt den
 * Blitz aufleuchten. Klare Nacht bekommt keine - ein Mond zieht nicht.
 *
 * WARUM DAS NICHT AM TON HÄNGT: `sun` und `cloud-sun` tragen denselben Ton
 * (Bernstein), bewegen sich aber gegensätzlich. Bei `sun` sind alle `<path>`
 * die Strahlen und dürfen rotieren; bei `cloud-sun` ist die Wolke selbst ein
 * `<path>` und würde mitdrehen. Ein gemeinsames Attribut hätte die beiden
 * genau einmal verwechselt, und zwar sichtbar.
 *
 * Die Bewegung sitzt in Kindknoten der Lucide-SVGs (Strahlen, Tropfen, Blitz),
 * die dort eine feste Reihenfolge haben (v0.469.0: Wolke zuerst, Niederschlag
 * danach). Ändert Lucide seinen Aufbau, greift die Regel nicht mehr und die
 * Glyphe steht still - der schlechtestmögliche Ausgang ist kein Defekt.
 */
function weatherMotionKey(icon: string): string {
  const key = String(icon || '');
  const owm = /^(\d{2})([dn])$/.exec(key);
  const code = owm?.[1];
  // HIER STAND `key.endsWith('n')` FÜR BEIDE ZWEIGE, und „sun" endet auf n:
  // die Sonne hat ihre Strahlen nie gedreht. Das Tag/Nacht-Suffix ist eine
  // Eigenheit der OWM-Codes und wird deshalb auch nur dort gelesen - aus dem
  // Lucide-Namen kommt es nie.
  if (key === 'sun') return 'rays';
  if (key === 'moon') return '';
  if (code === '01') return owm![2] === 'n' ? '' : 'rays';
  if (key === 'cloud-rain' || key === 'cloud-drizzle' || key === 'cloud-snow'
      || code === '09' || code === '10' || code === '13') {
    return 'fall';
  }
  if (key === 'cloud-lightning' || code === '11') return 'flash';
  if (key === 'cloud' || key === 'cloud-sun' || key === 'cloud-moon'
      || code === '02' || code === '03' || code === '04' || code === '50') {
    return 'drift';
  }
  return '';
}

/** `weatherMotionKey` als Attributfolge fuer die Wand-Flaeche, die sich bis 2c-3 aus Strings baut. */
export function weatherMotionAttr(icon: string): string {
  const motion = weatherMotionKey(icon);
  return motion ? ` data-weather-motion="${motion}"` : '';
}

/**
 * Fünf Temperaturbänder für die Verlaufszeile (tokens.css 5b).
 *
 * DIE SCHWELLEN STEHEN IN DER JEWEILIGEN EINHEIT, nicht als Umrechnung einer
 * Celsius-Zahl: „unter null" ist im Fahrenheit-Haushalt 32 °F und nicht
 * 31,999. Die drei Leitern sind dieselben Grenzen, dreimal ausgeschrieben -
 * eine Umrechnung im Code hätte an den Rundungsstellen andere Bänder ergeben
 * als die Zahl daneben.
 */
const WEATHER_BANDS = ['icy', 'cold', 'mild', 'warm', 'hot'];
const WEATHER_BAND_EDGES: Record<WeatherUnits, number[]> = {
  metric:   [0, 10, 20, 28],
  imperial: [32, 50, 68, 82],
  standard: [273, 283, 293, 301],
};

/**
 * `Number(null)` ist 0 und `Number('')` auch - beides sind gueltige
 * Temperaturen, und ein fehlender Wert waere damit stillschweigend zu
 * „0 Grad, also kalt" geworden. Ein Test hat genau das gefunden. Die 0 selbst
 * muss durch: sie ist der haeufigste Winterwert.
 */
function weatherNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function weatherTempBand(temp: unknown, units: WeatherUnits): string | null {
  const value = weatherNumber(temp);
  if (value === null) return null;
  const edges = WEATHER_BAND_EDGES[units] || WEATHER_BAND_EDGES.metric;
  let i = 0;
  while (i < edges.length && value >= edges[i]) i += 1;
  return WEATHER_BANDS[i];
}

// Wetter als Masthead-Zeile (Seele-Paket): beiläufiger Kontext unterm Gruß
// (Apple-Today-Muster) statt einer eigenen Karte - die Karte bleibt als Opt-in
// für Wandtablets im Anpassen-Tray. Kein Echo: ist die Karte sichtbar, reicht
// der Aufrufer kein weather herein und die Zeile entfällt.
export function mastheadWeatherHtml(weather: WeatherData | null | undefined, { card = false }: { card?: boolean } = {}): string {
  if (!weather?.current) return '';
  const desc = weatherDescText(weather, weather.current.desc);
  // AUCH NEBEN DER KARTE (R19 mobil, seit R24 E7 in jeder Breite): die
  // Kurzzeile unterm Gruss sagt das Jetzt sofort, die Karte weiter unten
  // behaelt die Vorhersage. `--card` markiert nur noch, dass die Karte steht.
  return `
    <p class="dashboard-overview__weather${card ? ' dashboard-overview__weather--card' : ''}"${weatherToneAttr(weather.current.icon)}>
      ${weatherIconHtml(weather, weather.current.icon, 'dashboard-overview__weather-icon', 18, desc)}
      <span>${esc(String(weather.current.temp))}${weatherUnitSymbol(weather.units)} · ${esc(desc)}</span>
    </p>`;
}

/**
 * Wie heisst dieser Vorhersagetag?
 *
 * Aus dem DATUM, nie aus der Position. Die Position war die Falle (#851): der
 * Server trennt den laufenden Tag aus `forecast` heraus, `forecast[0]` ist also
 * morgen - hart als „Heute" beschriftet las sich die Reihe, als fehle ein Tag.
 *
 * Bezugsgroesse ist `weather.today.date`, der Kalendertag AM WETTERORT. Weder die
 * Browser- noch die Haushaltszone taugt dafuer: ein Wetterort darf in einer
 * dritten Zone liegen, und welcher Tag dort gerade laeuft, weiss nur der
 * Provider. Fehlt die Angabe, bleibt es beim Wochentag - lieber kein „Heute" als
 * ein falsches.
 */
function weatherIsToday(weather: WeatherData | null | undefined, dateKey: string): boolean {
  const ref = weather?.today?.date;
  return Boolean(ref) && dateKey === ref;
}

export function weatherDayLabel(weather: WeatherData | null | undefined, dateKey: string): string {
  if (weatherIsToday(weather, dateKey)) return t('common.today');
  return new Intl.DateTimeFormat(getLocale(), { weekday: 'short' })
    .format(new Date(`${dateKey}T12:00:00`));
}

/**
 * Hoch und Tief des laufenden Tages, in demselben Vokabular wie die Reihe
 * darunter (semibold Hoch, gedaempftes Tief). Sie stehen im Hauptblock, weil der
 * Hauptblock heute IST - ohne sie trug die Karte fuer jeden Folgetag eine
 * Spanne, fuer heute aber nur den Momentanwert (#851).
 */
export function weatherTodayRange(weather: WeatherData | null | undefined, cls: string): string {
  const hi = weatherNumber(weather?.today?.temp_max);
  const lo = weatherNumber(weather?.today?.temp_min);
  if (hi === null || lo === null) return '';
  // Zwei nackte Zahlen nebeneinander sagen vorgelesen nichts - die Auszeichnung
  // traegt die Bedeutung, die das Schriftbild optisch schon hat.
  const aria = esc(t('dashboard.weatherHighLow', { max: hi, min: lo }));
  // `role="img"` und nicht nur `aria-label`: auf einem rollenlosen <span> mit
  // ausschliesslich aria-hidden-Kindern haengt die Auszeichnung an nichts und
  // wird stellenweise gar nicht angesagt (dasselbe Paar wie beim Dosen-Balken
  // und beim Zyklus-Ring weiter oben).
  return `<span class="${cls}" role="img" aria-label="${aria}">
      <span class="${cls}-high" aria-hidden="true">${esc(String(hi))}°</span>
      <span class="${cls}-low" aria-hidden="true">${esc(String(lo))}°</span>
    </span>`;
}

/** `weatherTodayRange` als Vorlage (die Kachel). */
function weatherTodayRangeTemplate(weather: WeatherData | null | undefined, cls: string) {
  const hi = weatherNumber(weather?.today?.temp_max);
  const lo = weatherNumber(weather?.today?.temp_min);
  if (hi === null || lo === null) return nothing;
  return html`<span class=${cls} role="img" aria-label=${t('dashboard.weatherHighLow', { max: hi, min: lo })}>
      <span class="${cls}-high" aria-hidden="true">${hi}°</span>
      <span class="${cls}-low" aria-hidden="true">${lo}°</span>
    </span>`;
}

/** `weatherIconHtml` als Vorlage (die Kachel). */
function weatherIcon(weather: WeatherData | null | undefined, icon: string, cls: string, size: number, desc: string) {
  if (weather?.provider === 'open-meteo') {
    return html`<i data-lucide=${icon} class=${cls} aria-hidden="true"></i>`;
  }
  return html`<img class=${cls} src=${safeUrl(`${WEATHER_ICON_BASE}${icon}`)}
           alt=${desc} width=${size} height=${size} loading="lazy">`;
}

/**
 * Die Tagesspanne der Verlaufszeile, normiert auf die Spanne der GANZEN
 * Vorhersage. Erst dadurch sagt der Balken etwas: eine Zeile aus fünf gleich
 * langen Balken wäre Dekoration, eine Zeile, in der der Mittwoch nach oben
 * rutscht, ist eine Auskunft.
 *
 * Zwei Randfälle, beide gemessen und nicht gedacht: eine flache Woche (alle
 * Tage gleich) ergäbe 0/0 und damit einen unsichtbaren Balken, ein einzelner
 * warmer Tag einen Strich von einem Pixel. Deshalb die Mindestlänge - der
 * Balken bleibt auch dann ein Balken, wenn die Woche nichts zu erzählen hat.
 */
const WEATHER_SPAN_MIN = 0.14;

export function weatherSpanModel(forecast: WeatherDay[] | null | undefined) {
  const days = Array.isArray(forecast) ? forecast : [];
  const values = days.flatMap((d) => [weatherNumber(d.temp_min), weatherNumber(d.temp_max)])
    .filter((v) => v !== null);
  if (values.length < 2) return null;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo;
  return (d: WeatherDay) => {
    const min = weatherNumber(d.temp_min);
    const max = weatherNumber(d.temp_max);
    if (min === null || max === null) return null;
    let from = span > 0 ? (min - lo) / span : 0;
    let to   = span > 0 ? (max - lo) / span : 1;
    if (to - from < WEATHER_SPAN_MIN) {
      const mid = (from + to) / 2;
      from = Math.max(0, Math.min(1 - WEATHER_SPAN_MIN, mid - WEATHER_SPAN_MIN / 2));
      to = from + WEATHER_SPAN_MIN;
    }
    return { from, to };
  };
}

/* DER AKTUALISIEREN-KNOPF STEHT IN DER ENDZONE DES KOPFES (DW-P3-3), wo jede
 * andere Kachel ihren "Alle"-Link traegt - als Kopf-Icon-Knopf der Shell
 * (`btn btn--secondary btn--icon`: Ring, Druckbild, Zeiger 40/Finger 48), nicht
 * mehr als grauer Eigenbau-Kreis, der absolut ueber der Karte schwebte und dafuer
 * dem Kopf per z-index das Treffen abringen musste. */
function weatherRefreshButton() {
  return html`<button type="button" class="btn btn--secondary btn--icon weather-widget__refresh" id="weather-refresh-btn"
            aria-label=${t('dashboard.weatherRefresh')} title=${t('dashboard.weatherRefreshTitle')}>
        <i data-lucide="refresh-cw" aria-hidden="true"></i>
      </button>`;
}

export function renderWeatherWidget(weather: WeatherData | null, size = '2x1') {
  if (!weather) return nothing;
  // Jetzt-Block mit oder ohne Vorhersage daneben/darunter - eine Hoehe je Groesse.
  const span = tileSpan((s: string) => ({ body: TILE_PARTS.weather[nearestPreset(s) as keyof typeof TILE_PARTS.weather] ?? TILE_PARTS.weather['2x1'] }), size);

  const { city, current, forecast, units } = weather;

  const unitSymbol = weatherUnitSymbol(units);
  const windUnit   = units === 'imperial' ? 'mph' : 'km/h';

  const descText = (desc: string) => weatherDescText(weather, desc);
  const iconHtml = (icon: string, cls: string, size: number, desc: string) => weatherIcon(weather, icon, cls, size, desc);

  const spanOf = weatherSpanModel(forecast);

  const forecastHtml = forecast.map((d, i) => {
    const label = weatherDayLabel(weather, d.date);
    const extraCls = i >= 3 ? ' weather-forecast__day--extended' : '';
    // Der Balken trägt das Band der HÖCHSTtemperatur: sie ist die Zahl, nach
    // der ein Tag eingeschätzt wird ("wird es warm?"), und sie steht daneben.
    const band = weatherTempBand(d.temp_max, units);
    const span = spanOf?.(d);
    const spanHtml = span
      ? html`<div class="weather-forecast__span" data-weather-band=${band ? band : nothing}
              style="--span-from:${span.from.toFixed(4)};--span-to:${span.to.toFixed(4)}" aria-hidden="true"></div>`
      : nothing;
    return html`
      <div class="weather-forecast__day${extraCls}">
        <div class="weather-forecast__label${weatherIsToday(weather, d.date) ? ' weather-forecast__label--today' : ''}">${label}</div>
        ${iconHtml(d.icon, 'weather-forecast__icon', 32, descText(d.desc))}
        <div class="weather-forecast__temps">
          <span class="weather-forecast__high">${d.temp_max}°</span>
          <span class="weather-forecast__low">${d.temp_min}°</span>
        </div>
        ${spanHtml}
      </div>`;
  });

  const tone = weatherToneKey(current.icon);
  const motion = weatherMotionKey(current.icon);
  return html`
    <div class="widget widget--weather weather-widget" id="weather-widget" ${span} data-weather-tone=${tone ? tone : nothing} data-weather-motion=${motion ? motion : nothing}>
      ${widgetHeader('weather', t('dashboard.weather'), null, null, null, 'dashboard', { action: weatherRefreshButton() })}
      <div class="weather-widget__inner">
        <div class="weather-widget__main">
          <div class="weather-widget__left">
            <div class="weather-widget__temp">${current.temp}${unitSymbol}</div>
            ${weatherTodayRangeTemplate(weather, 'weather-widget__range')}
            <div class="weather-widget__desc">${descText(current.desc)}</div>
            ${city ? html`<div class="weather-widget__city">${city}</div>` : nothing}
            <div class="weather-widget__meta">
              ${t('dashboard.weatherFeelsLike', { temp: current.feels_like, humidity: current.humidity, wind: current.wind_speed, windUnit })}
            </div>
          </div>
          <span class="weather-widget__glyph">${iconHtml(current.icon, 'weather-widget__icon', 80, descText(current.desc))}</span>
        </div>
        ${forecast.length ? html`<div class="weather-forecast">${forecastHtml}</div>` : nothing}
      </div>
    </div>`;
}

// Eingerichtet, aber gerade kein Wetter (Anbieter aus, Netz weg). Dieselbe
// Leerzustand-Grammatik wie die uebrigen Kacheln, aber kein `role="alert"` wie
// die Fehlerkachel: das hier ist ein Zustand, den der Nutzer nicht verschuldet
// und nicht beheben muss, und er soll nicht bei jedem Aufbau vorgelesen werden.
// Der Aktualisieren-Knopf bleibt - er ist der Weg zurueck, und
// `wireWeatherRefresh` tauscht die Kachel bei Erfolg aus.
export function renderWeatherUnavailable(size = '2x1') {
  return html`
    <div class="widget widget--weather weather-widget weather-widget--unavailable" id="weather-widget" ${emptySpan(size)}>
      ${widgetHeader('weather', t('dashboard.weather'), null, null, null, 'dashboard', { action: weatherRefreshButton() })}
      ${widgetEmpty(t('dashboard.weatherUnavailable'))}
    </div>`;
}

// --------------------------------------------------------
// Haupt-Render
// --------------------------------------------------------

// Dependencies injiziert, damit die Funktion ohne DOM/`navigator`-Globals testbar ist.
export async function maybeUpdateAutoLocation({ autoLocateEnabled, geolocation, putPreferences }: {
  autoLocateEnabled: boolean;
  geolocation: Geolocation | null | undefined;
  putPreferences: (prefs: { weather_user: { lat: string; lon: string; city: null } }) => Promise<unknown>;
}): Promise<boolean> {
  if (!autoLocateEnabled || !geolocation) return false;
  try {
    const position = await new Promise<GeolocationPosition>((resolve, reject) => {
      geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 8000 });
    });
    await putPreferences({
      weather_user: {
        lat: position.coords.latitude.toFixed(4),
        lon: position.coords.longitude.toFixed(4),
        // Stadt-Label gehört zu den alten Koordinaten - Override löschen, damit das Widget
        // keinen veralteten Namen zeigt; ohne Namen bleibt die Ortszeile leer.
        city: null,
      },
    });
    return true;
  } catch {
    return false;
  }
}

// `signal` ist der Controller des Aufbaus, der die Wetterkarte gezeichnet hat
// (#976/#977). Vorher las diese Funktion das Modul-Feld `_fabController` -
// ein ueberholter Aufbau haengte seinen Klick damit an den Controller des
// neueren, und der Rauchtest im Browser fand den Zugriff als ReferenceError,
// nachdem das Feld aus render() verschwunden war. Der Aufrufer reicht es herein.
export function wireWeatherRefresh(container: ParentNode, onUpdated: ((weather: WeatherData) => void) | null = null, signal: AbortSignal) {
  const refreshBtn = container.querySelector<HTMLButtonElement>('#weather-refresh-btn');
  if (!refreshBtn) return;
  const doWeatherRefresh = async () => {
    refreshBtn.disabled = true;
    // Die Statusdrehung der Knoepfe (`.btn--loading`, layout.css): die Klasse
    // `--spinning`, die hier stand, hatte keine einzige Regel - der Kringel
    // drehte nie (DW-P3-3, mit dem Knopf aus der Shell).
    refreshBtn.classList.add('btn--loading');
    try {
      const res = await api.get(`/weather?lang=${encodeURIComponent(getLocale())}`).catch(() => ({ data: null }));
      if (signal.aborted) return;
      // Manuelle Aktion: ein Fehlschlag darf nicht still als Erfolg quittiert
      // werden (sonst wirkt der Button tot). Kein Datensatz → Fehler-Toast.
      if (!res.data) {
        showToast(t('common.errorGeneric'), 'danger');
        return;
      }
      const wWidget = container.querySelector('#weather-widget');
      if (wWidget) {
        const wrapper = wWidget.closest('.widget-wrapper');
        if (wrapper) {
          wrapper.querySelector('.widget')?.remove();
          draw(wrapper, renderWeatherWidget(res.data), 'beforeend');
        }
        const newWidget = container.querySelector('#weather-widget');
        if (newWidget && window.lucide) window.lucide.createIcons({ el: newWidget });
        onUpdated?.(res.data);
        showToast(t('dashboard.weatherUpdated'), 'success', 1500);
      }
    } catch {
      showToast(t('common.errorGeneric'), 'danger');
    } finally {
      // Immer aufräumen, damit der Button nach jedem Ausgang wieder bedienbar
      // ist (bei Erfolg wird das Widget ohnehin frisch gerendert).
      refreshBtn.disabled = false;
      refreshBtn.classList.remove('btn--loading');
    }
  };
  refreshBtn.addEventListener('click', doWeatherRefresh, { signal: signal });
}


// --------------------------------------------------------
// Wetter-Widget
// --------------------------------------------------------

const WEATHER_ICON_BASE = '/api/v1/weather/icon/';
