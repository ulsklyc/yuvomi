import { navModuleAccess } from '/permissions.js';
import { t, formatTime } from '/i18n.js';
import { esc } from '/utils/html.js';
import { exitWallMode } from '/utils/wall-mode.js';
import { renderWallTimer, wireWallTimer } from '/components/wall-timer.js';
import { isOverlayOpen, pushOverlay, dropOverlay } from '/utils/overlay-history.js';
import { WALL_AWAKE_MS, WALL_ROW_CAP, renderClockWidget } from '../clock.ts';
import { announceDashboard, captureRebuildFocus, restoreFocusAfterRebuild } from '../rebuild.ts';
import { overviewState } from '../state.ts';
import { buildTodayCockpitModel, wallTimelineOptions } from '../today/cockpit-model.ts';
import { renderWallProgram, renderWallWho } from './program.ts';
import type { CockpitOptions, WallData, WallFit } from './program.ts';
import { weatherDayLabel, weatherDescText, weatherIconHtml, weatherMotionAttr, weatherTodayRange, weatherToneAttr, weatherUnitSymbol } from '../weather.ts';
import type { WeatherData } from '../weather.ts';
import { setHtml } from '../widgets.ts';

/* DIE WAND HAELT DEN EINEN HISTORY-MARKER (#1559). Zurueck beendete sie nicht:
 * es gab keinen Eintrag und keinen `popstate`-Handler, in der installierten App
 * schloss die Geste die App, und beim naechsten Start stand die Wand wieder da.
 * Sie meldet sich deshalb im Overlay-Register an wie jeder Dialog - derselbe
 * EINE Marker (utils/overlay-history.js), keine zweite Buchhaltung.
 *
 * Angemeldet wird, solange die Flaeche STEHT, nicht beim Einschalten: der Modus
 * ist gemerkt und steht nach einem Neustart ohne jeden Klick wieder da. Auch
 * dann fuehrt Zurueck erst aus der Wand auf die Uebersicht und nicht aus der
 * App. Die Flaeche baut sich oft neu (Timer, Minutentakt, Laden) - der Token
 * ueberlebt das, und `_wallLeave` zeigt auf den Ausstieg des juengsten Aufbaus.
 *
 * `force` (Navigation, Sitzungsende) gibt nur den Marker frei, der Modus BLEIBT
 * gemerkt: wer per Kurzbefehl woandershin geht, hat die Wand nicht abbestellt.
 * Sie gilt ohnehin nur auf `/` (isWallRoute). */
let _wallOverlay: number | null = null;
let _wallLeave: (() => void) | null = null;

/* WOHIN DER FOKUS NACH DEM MODUSWECHSEL GEHT (R20, Re-Critique 2026-10-17 A1
 * P2-6). Start und Ausstieg bauen die ganze Seite neu (`rerender`), und danach
 * stand der Fokus auf <body>: wer per Tastatur „Wand-Modus starten" drueckte,
 * fand sich nirgends, und nach Esc wieder am Dokumentanfang. Die Absicht
 * ueberlebt den Neuaufbau hier, weil `render()` eine neue Closure baut:
 *   'enter' -> die Wandflaeche selbst (`#wall-surface`, tabindex=-1): ein
 *              ruhiger Einstieg, kein Knopf - ein Enter dort beendete sonst
 *              gleich wieder, was gerade begonnen hat;
 *   'leave' -> der Knopf, der die Wand wieder oeffnet (am Finger das Menue).
 * Einmal gelesen, dann vergessen. */

type WallFocusIntent = 'enter' | 'leave';
// overviewState (state.ts) types `wallFocusIntent` as a bare null, so this
// module reads and writes it through a view that names the real values.
type WallFocusView = { wallFocusIntent: WallFocusIntent | null };

export function takeWallFocusIntent(kind: WallFocusIntent) {
  if ((overviewState as WallFocusView).wallFocusIntent !== kind) return false;
  (overviewState as WallFocusView).wallFocusIntent = null;
  return true;
}

function holdWallMarker(leave: () => void) {
  _wallLeave = leave;
  if (_wallOverlay !== null && isOverlayOpen(_wallOverlay)) return;
  _wallOverlay = pushOverlay(({ force }) => {
    _wallOverlay = null;
    if (!force) _wallLeave?.();
  });
}

export function releaseWallMarker() {
  _wallLeave = null;
  if (_wallOverlay === null) return;
  const token = _wallOverlay;
  _wallOverlay = null;
  dropOverlay(token);
}

/**
 * Baut die Wand in die Schale: Flaeche, Zeichen, Bedienung, Einpassen. EINE
 * Funktion, damit kein Schritt davon am Aufrufer vergessen werden kann - das
 * Einpassen stand zuerst als lose Zeile in `rebuildDashboard`, und kein Test
 * merkte, wenn sie fehlte.
 */
export function rebuildWall(container: ParentNode, shell: HTMLElement, { data, weather, failed, updatedAt, rerender, signal, fit, screensaverEnabled = false, isDisplay = false }: { data: WallData | null; weather: WeatherData | null | undefined; failed?: boolean; updatedAt?: Date | null; rerender: () => void; signal: AbortSignal; fit: WallFit; screensaverEnabled?: boolean; isDisplay?: boolean }) {
  // Der stille Neuaufbau (Minutentakt, Timer) nimmt den Fokus mit, statt ihn
  // auf <body> fallen zu lassen - dasselbe Paar wie in rebuildDashboard.
  const doc = globalThis.document;
  const { key: keepFocus } = captureRebuildFocus(shell, doc?.activeElement, doc?.body);
  setHtml(shell, renderWallSurface(data, weather, { failed, updatedAt, screensaverEnabled, isDisplay }));
  if (globalThis.window?.lucide) globalThis.window.lucide.createIcons({ el: shell });
  wireWallSurface(container, rerender, signal);
  restoreFocusAfterRebuild(container, [keepFocus, takeWallFocusIntent('enter') ? '#wall-surface' : null]);
  // Die Titel unter den Gesichtern folgen dem Platz: nach jedem Aufbau von der
  // obersten Stufe hinab.
  return fit.show(shell, data, { isDisplay });
}

/**
 * Wetter mit Vorhersage - dieselben Bausteine wie Karte und Masthead-Zeile,
 * ohne den Aktualisieren-Knopf: den drueckt am Wandtablet niemand, und ein
 * Bedienelement in einer reinen Anzeige waere ein falsches Versprechen.
 */
export function renderWallWeather(weather: WeatherData | null | undefined) {
  if (!weather?.current) return '';
  const { city, current, forecast, units } = weather;
  const desc = weatherDescText(weather, current.desc);
  const days = (Array.isArray(forecast) ? forecast : []).slice(0, 4).map((d) => {
    const label = weatherDayLabel(weather, d.date);
    return `
      <li class="wall-weather__day"${weatherToneAttr(d.icon)}>
        <span class="wall-weather__day-label">${esc(label)}</span>
        ${weatherIconHtml(weather, d.icon, 'wall-weather__day-icon', 32, weatherDescText(weather, d.desc))}
        <span class="wall-weather__day-temps">
          <span class="wall-weather__day-high">${esc(String(d.temp_max))}°</span>
          <span class="wall-weather__day-low">${esc(String(d.temp_min))}°</span>
        </span>
      </li>`;
  }).join('');

  return `
    <section class="wall__weather" aria-labelledby="wall-weather-title"${weatherToneAttr(current.icon)}${weatherMotionAttr(current.icon)}>
      <h2 class="wall__section-title" id="wall-weather-title">${esc(t('dashboard.weather'))}</h2>
      <div class="wall-weather__now">
        ${weatherIconHtml(weather, current.icon, 'wall-weather__icon', 64, desc)}
        <span class="wall-weather__body">
          <span class="wall-weather__temp">${esc(String(current.temp))}${weatherUnitSymbol(units)}</span>
          ${weatherTodayRange(weather, 'wall-weather__range')}
          <span class="wall-weather__desc">${esc(desc)}${city ? ` · ${esc(city)}` : ''}</span>
        </span>
      </div>
      ${days ? `<ol class="wall-weather__forecast">${days}</ol>` : ''}
    </section>`;
}

/**
 * Der Ladefehler in Wand-Fassung.
 *
 * Der bestehende Fehlerzustand ist auf Arm-Laenge gebaut und traegt einen
 * Retry-Knopf - am Wandtablet drueckt den niemand. Hier steht deshalb ein Satz,
 * den man aus zwei Metern als Fehler erkennt, plus die Zusage, dass die Flaeche
 * es von selbst weiter versucht (der Takt dazu steht in `render`). Die Uhr
 * bleibt daneben stehen: sie braucht kein Netz und ist der Beweis, dass das
 * Geraet lebt und nur die Daten fehlen.
 */
function renderWallError() {
  return `
    <section class="wall__error" role="status">
      <i data-lucide="cloud-off" class="wall__error-icon" aria-hidden="true"></i>
      <p class="wall__error-title">${esc(t('dashboard.wallOffline'))}</p>
      <p class="wall__error-sub">${esc(t('dashboard.wallOfflineHint'))}</p>
    </section>`;
}

/**
 * Die ganze Flaeche.
 *
 * DER AUSSTIEG IST LEISE DA, NICHT VERSTECKT. Ein voller Knopf widerspraeche
 * der ruhigen Flaeche, ein unsichtbarer waere eine Falle - also steht er immer
 * im DOM, immer im Bild (der Fuss klebt an der Unterkante, #1559) und immer mit
 * seinem Wort, in Sekundaerfarbe ohne Kapsel. Bis #1559 trug er in Ruhe nur
 * sein Zeichen, und genau daran fand jemand nicht mehr hinaus (D#1494). Jede
 * Beruehrung hebt ihn fuer ein paar Sekunden auf die volle Kapsel
 * (`data-wall-awake`, siehe `wireWallSurface`). Seit dem Kuechentimer (#844)
 * ist der Ausstieg nicht mehr das Einzige, was man beruehren kann - dessen
 * Startknoepfe stehen daneben und ruhen genauso leise, aber sichtbar. Damit
 * ein Tipp, der die Wand nur wecken
 * sollte, keinen Timer startet, weckt der erste Zeiger auf eine schlafende
 * Wand dort nur (wall-timer.js).
 */
export function renderWallSurface(data: WallData | null, weather: WeatherData | null | undefined, { failed = false, loading = false, updatedAt = null, now = new Date(), screensaverEnabled = false, isDisplay = false }: { failed?: boolean; loading?: boolean; updatedAt?: Date | null; now?: Date; screensaverEnabled?: boolean; isDisplay?: boolean } = {}) {
  // Der Kuechentimer (#844). Er wird auch im Lade- und Fehlerzustand gebaut: er
  // haengt an nichts, was geladen werden koennte, und ein laufender Timer, der
  // beim naechsten Netzfehler verschwaende, waere schlimmer als gar keiner.
  const timer = renderWallTimer();
  // Seine Anzeige kostet eine Programmzeile Hoehe (64px plus Abstand, gemessen
  // bei 1280x800). WALL_ROW_CAP ist fuer die Flaeche OHNE sie gerechnet: an
  // einem vollen Tag schob sie den Fuss samt „Timer abbrechen" und Ausstieg
  // unter den Bildrand. Solange sie steht, nimmt das Programm eine Zeile
  // weniger, und „+N weitere" zaehlt sie mit. Der Start und das Ende rufen
  // ohnehin `rerender()` (wall-timer.js), der Deckel folgt also von selbst.
  const cap = timer.display ? WALL_ROW_CAP - 1 : WALL_ROW_CAP;
  const model = failed || loading ? null : buildTodayCockpitModel(data, [], { cap, now, groupOverdue: false, isDisplay, ...(wallTimelineOptions(data, now) as CockpitOptions) });

  let main;
  if (failed) {
    main = renderWallError();
  } else if (loading) {
    main = '<div class="wall__loading" aria-hidden="true"></div>';
  } else {
    const aside = `${renderWallWho(data, model!)}${renderWallWeather(weather)}`;
    main = `
      ${renderWallProgram(model!)}
      ${aside ? `<div class="wall__aside">${aside}</div>` : ''}`;
  }

  const stamp = updatedAt
    ? `<p class="wall__updated">${esc(t('dashboard.updatedAt', { time: formatTime(updatedAt) }))}</p>`
    : '<p class="wall__updated"></p>';

  return `
    <div class="wall" id="wall-surface" tabindex="-1" aria-label="${esc(t('settings.wallModeLabel'))}" role="region">
      ${renderClockWidget({ wall: true })}
      <div class="wall__stage${failed || loading ? ' wall__stage--single' : ''}">${main}</div>
      ${timer.display}
      <div class="wall__foot" data-toast-keepout>
        ${stamp}
        ${timer.controls}
        <div class="wall__foot-end">${screensaverEnabled && !timer.display ? `
          <button type="button" class="wall__foot-btn wall__foot-btn--icon" id="wall-screensaver-start"
                  aria-label="${esc(t('dashboard.wallScreensaverStart'))}"
                  title="${esc(t('dashboard.wallScreensaverStart'))}">
            <i data-lucide="image" aria-hidden="true"></i>
          </button>` : ''}
          <button type="button" class="wall__foot-btn" id="wall-exit" aria-label="${esc(t('dashboard.wallExit'))}">
            <i data-lucide="minimize-2" aria-hidden="true"></i>
            <span class="wall__foot-btn-label" aria-hidden="true">${esc(t('dashboard.wallExit'))}</span>
          </button>
        </div>
      </div>
    </div>`;
}

/**
 * Verdrahtet die einzige Interaktion der Flaeche: den Ausstieg.
 *
 * Drei Wege hinaus, und alle sind derselbe: der Knopf, die Escape-Taste und
 * seit #1559 Zurueck (`wireWallExit`).
 * Das Wecken haengt an den Ereignissen, die auch der Screensaver hoert - es
 * verbraucht sie aber nicht, sondern setzt nur ein Attribut.
 */
function wireWallSurface(container: ParentNode, rerender: () => void, signal: AbortSignal) {
  const wall = container.querySelector<HTMLElement>('.wall');
  if (!wall) return;

  let awakeTimer: number | null = null;
  const wake = () => {
    wall.setAttribute('data-wall-awake', '');
    clearTimeout(awakeTimer!);
    awakeTimer = setTimeout(() => wall.removeAttribute('data-wall-awake'), WALL_AWAKE_MS);
  };
  for (const type of ['pointerdown', 'pointermove', 'keydown']) {
    window.addEventListener(type, wake, { passive: true, signal });
  }
  signal.addEventListener('abort', () => clearTimeout(awakeTimer!));

  wireWallTimer(wall, rerender, signal, { announce: announceDashboard });

  wall.querySelector('#wall-screensaver-start')?.addEventListener('click', async () => {
    const { preview } = await import('/components/photo-screensaver.js');
    if (!await preview()) window.yuvomi?.showToast(t('dashboard.wallScreensaverNone'), 'info');
  }, { signal });
}

/**
 * Der Ausstieg - datenunabhaengig, und deshalb getrennt vom Rest.
 *
 * Er stand bis zum Review in `wireWallSurface` und wurde damit erst verdrahtet,
 * wenn die Dashboard-Daten da waren. Auf der Ladeflaeche ist der Knopf sichtbar,
 * aber tot; haengt die Anfrage, kommt niemand mehr aus dem Wandmodus heraus -
 * in der installierten PWA ohne Browserleiste heisst das: gar nicht mehr.
 *
 * Er haengt am CONTAINER, nicht am Knopf: `setHtml` tauscht dessen Inhalt aus,
 * der Container selbst bleibt. So ueberlebt die eine Verdrahtung beide Renders,
 * und es braucht keinen zweiten Aufruf, der Escape ein zweites Mal registrierte.
 */
export function wireWallExit(container: HTMLElement, rerender: () => void, signal: AbortSignal) {
  const leave = () => {
    releaseWallMarker();
    exitWallMode();
    (overviewState as WallFocusView).wallFocusIntent = 'leave';
    // Der Toast sagt, WO der Weg zurueck liegt - wer versehentlich aussteigt,
    // soll nicht suchen muessen. Der Name kommt aus dem Schluessel des Knopfes
    // statt aus dem Satz: sonst driftet die Wegbeschreibung, sobald der Knopf
    // umbenannt wird.
    //
    // Er zeigte bis #915 in die Einstellungen, weil der Modus dort als einziges
    // eingeschaltet werden konnte. Das war nie falsch, aber seit der Einstieg in
    // der Werkzeugzeile steht, waere es der Umweg - und ein Hinweis, der den
    // Umweg nennt, waehrend der kurze Weg sichtbar danebenliegt, ist eine
    // schlechtere Auskunft als gar keiner.
    window.yuvomi?.showToast(t('dashboard.wallExited', {
      action: t('dashboard.wallEnter'),
    }), 'success', 6000);
    rerender();
  };

  container.addEventListener('click', (event: MouseEvent) => {
    if ((event.target as Element).closest('#wall-exit')) leave();
  }, { signal });
  window.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape') leave();
  }, { signal });
  // Der dritte Weg hinaus: Zurueck (#1559). Er schliesst die Wand wie ein
  // Dialog - `handleBackNavigation` ruft `leave`, der Router navigiert nicht.
  holdWallMarker(leave);
}

// --------------------------------------------------------
// FAB Speed-Dial
// --------------------------------------------------------

/**
 * Der Speed-Dial bietet nur an, was der Betrachter auch ANLEGEN darf.
 *
 * Die Liste stand bis #1208 ungefiltert da: wer Notizen auf `none` hatte, bekam
 * trotzdem „Notiz anlegen" angeboten und lief in ein 403. Aufgefallen ist es am
 * Wandtablett, wo ALLE vier Eintraege ins Leere fuehren - dessen Module stehen
 * samt und sonders auf `read`. Der Filter ist deshalb nicht am Display
 * aufgehaengt, sondern an der Frage, um die es geht: darf diese Route beschrieben
 * werden? Damit verschwindet derselbe tote Knopf auch fuer ein eingeschraenktes
 * Mitglied.
 *
 * `navModuleAccess` und nicht `moduleAccess`: die Schluessel hier sind
 * NAVIGATIONS-Routen, und die Zuordnung auf den Rechte-Schluessel steht in
 * permissions.js (`/shopping` haengt etwa am Kuechen-Modul). Eine eigene
 * Uebersetzung hier waere die zweite Tabelle dafuer.
 */
export const FAB_ACTIONS = () => [
  { route: '/tasks',    label: t('dashboard.fabTask'),     icon: 'check-square'   },
  { route: '/calendar', label: t('dashboard.fabCalendar'), icon: 'calendar-plus'  },
  { route: '/shopping', label: t('dashboard.fabShopping'), icon: 'shopping-cart'  },
  { route: '/notes',    label: t('dashboard.fabNote'),     icon: 'sticky-note'    },
].filter((a) => navModuleAccess(a.route.slice(1)) === 'write');

/* AM DESKTOP IST ANLEGEN EINE ANGEDOCKTE PILLE (R14, A8 P3-2). Die Uebersicht
 * war der einzige schwebende FAB am Desktop - 48x48 unten rechts, nur
 * "Schnellaktionen" als Name -, waehrend jedes andere Modul "+ Nomen" im Kopf
 * traegt. Dieselbe Grenze wie das Andocken der Shell (router.js,
 * isDesktopViewport); dieselbe Form (`page-fab--docked`, schon so gerendert,
 * damit ein Neuaufbau des Kopfs nicht auf das Andocken warten muss), dasselbe
 * Menue als Popover. Der Kurzbefehl `n` klickt den `.page-fab` und oeffnet es. */
export const DESKTOP_STAGE_QUERY = '(min-width: 1024px)';
