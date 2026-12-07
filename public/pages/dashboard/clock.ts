import { getLocale, formatTime, formatDate, t } from '/i18n.js';
import { html } from 'lit-html';
import { esc } from '/utils/html.js';
import { nowFields, zonedUTCProxy } from '/shared/timezone.js';
import { nearestPreset } from '/utils/dashboard-widgets.js';
import { TILE_PARTS, tileSpan } from './tile-grid.ts';
import { widgetHeader } from './tile-parts.ts';

// --------------------------------------------------------
// Uhr-Widget (#651)
// --------------------------------------------------------

/**
 * Zeit und Datum für die Uhr. Beides folgt den Formatpräferenzen des Nutzers
 * (12h/24h über formatTime, Datumsreihenfolge über formatDate); der Wochentag
 * kommt aus der Locale davor, weil er auf einem Wandbildschirm die eigentliche
 * Auskunft ist - „welcher Tag ist heute" fragt niemand nach der Ziffernfolge.
 */
function clockWidgetParts(now = new Date()) {
  // Alle drei Teile lesen dieselbe Uhr. Vorher folgten Zeit und Datum bereits
  // der Haushaltszone (ueber formatTime/formatDate), Wochentag und Maschinenzeit
  // aber noch dem Browser - auf einem Wandbildschirm in einer anderen Zone
  // haette dieselbe Kachel zwei Tage gezeigt.
  const f = nowFields(now);
  const weekday = new Intl.DateTimeFormat(getLocale(), {
    weekday: 'long', timeZone: 'UTC',
  }).format(zonedUTCProxy(now)!);
  return {
    time: formatTime(now),
    date: `${weekday}, ${formatDate(now)}`,
    machineTime: `${String(f.hour).padStart(2, '0')}:${String(f.minute).padStart(2, '0')}`,
  };
}

/**
 * @param [options] `wall` nimmt der Uhr die Kachel: im
 *   Wand-Modus ist sie keine Kachel im Raster, sondern der Anker der Flaeche.
 *   Ihre IDs bleiben dieselben - der Minutentakt (`updateClockWidget`) findet
 *   sie so in beiden Zustaenden, statt ein zweites Mal geschrieben zu werden.
 */
export function renderClockWidget({ wall = false, size = '2x1' }: { wall?: boolean; size?: string } = {}) {
  const { time, date, machineTime } = clockWidgetParts();
  const cls = wall ? 'clock-widget clock-widget--wall' : 'widget widget--clock clock-widget';
  // SPERRZONE FUER MELDUNGEN, NUR AN DER WAND (#1917): dort steht der Stapel
  // oben (#1559) und lag bis rund 834px Breite auf Uhrzeit und Datum. Das
  // Attribut liest utils/toast-placement.js; ausgezeichnet sind die beiden
  // Zeilen selbst, nicht ihr Rahmen - der ist so breit wie die Flaeche, und
  // der Hinweis wiche ihm auch dort, wo er neben der Uhr Platz hat.
  const keepout = wall ? ' data-toast-keepout' : '';
  const body = `
    <time class="clock-widget__time" id="clock-widget-time" datetime="${esc(machineTime)}"${keepout}>${esc(time)}</time>
    <p class="clock-widget__date" id="clock-widget-date"${keepout}>${esc(date)}</p>`;
  // Die Wand-Flaeche (wall/surface.ts) setzt sich bis Schritt 2c-3 noch aus
  // Strings zusammen; die Kachel ist schon eine Vorlage.
  // Kachel-Form bekommt seit dem Polish-Batch (PLAN.md #7) denselben
  // Siegel+Titel-Kopf wie ihre 15 Geschwister-Widgets - vorher eines von zwei
  // Widgets ganz ohne Kopf (das andere war das Wetter). Die Wand-Form bleibt
  // unveraendert kopflos: dort ist die Uhr der Anker der Flaeche, keine
  // Kachel unter anderen, und ihre Kinder bleiben deshalb ungewrappt.
  if (wall) {
    return `<div class="${cls}" id="clock-widget">${body}</div>`;
  }
  // Die Ziffern wachsen mit der Hoehe der Groesse (dashboard.css, --clock-time-max).
  const span = tileSpan((s: string) => ({ body: TILE_PARTS.clock[nearestPreset(s) as keyof typeof TILE_PARTS.clock] ?? TILE_PARTS.clock['2x1'] }), size);
  return html`
    <div class=${cls} id="clock-widget" ${span}>
      ${widgetHeader('clock', t('dashboard.clock'), null, null, null, 'dashboard')}
      <div class="widget__body clock-widget__body">
        <time class="clock-widget__time" id="clock-widget-time" datetime=${machineTime}>${time}</time>
        <p class="clock-widget__date" id="clock-widget-date">${date}</p></div>
    </div>`;
}

/**
 * Hält die Uhr aktuell. Minutentakt statt Sekunden: die Anzeige kennt keine
 * Sekunden, ein Sekundentimer wäre 60-fache Arbeit für dasselbe Bild. Der
 * Timeout zielt auf die nächste volle Minute, damit der Wechsel dann passiert,
 * wenn er auch auf jeder anderen Uhr im Raum passiert.
 *
 * Der Ticker läuft unabhängig davon, ob das Widget gerade sichtbar ist: das
 * Raster wird beim Anpassen neu aufgebaut, und ein Tick, der die Elemente nicht
 * findet, kostet nichts - eine Anmeldung an jeden Umbau dagegen schon.
 */
export function updateClockWidget(container: ParentNode) {
  const timeEl = container.querySelector('#clock-widget-time');
  if (!timeEl) return;
  const { time, date, machineTime } = clockWidgetParts();
  timeEl.textContent = time;
  timeEl.setAttribute('datetime', machineTime);
  const dateEl = container.querySelector('#clock-widget-date');
  if (dateEl) dateEl.textContent = date;
}

export function startClockTicker(container: ParentNode, signal: AbortSignal, onTick: (() => void) | null = null) {
  let timerId: number | null = null;

  const tick = () => {
    updateClockWidget(container);
    onTick?.();
    schedule();
  };

  const schedule = () => {
    const now = new Date();
    const msToNextMinute = 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds());
    timerId = setTimeout(tick, msToNextMinute);
  };

  schedule();
  signal.addEventListener('abort', () => clearTimeout(timerId!));
}

// --------------------------------------------------------
// Wand-Modus (Block D)
// --------------------------------------------------------

/* DER WACHE ZUSTAND.
 *
 * Was hier gebaut wird, ist eine ANZEIGE, kein Werkzeug: ein Familienmitglied
 * geht am Flurtablet vorbei und will in zwei bis drei Sekunden aus zwei Metern
 * wissen, was heute noch ansteht - ohne das Geraet zu beruehren. Der Nachweis
 * ist Lesbarkeit auf Distanz, nicht Funktionsumfang.
 *
 * DESHALB SIND DIE ZEILEN KEINE LINKS. Der Modus ist ein Read-Zustand: waeren
 * die Zeilen beruehrbar, braeuchten sie Distanz-Zielgroessen weit ueber 44px
 * und fuehrten in Ansichten, die auf Arm-Laenge gebaut sind. Wer wirklich etwas
 * tun will, ist einen Tap vom normalen Dashboard entfernt. Der einzige
 * Bedienpunkt der ganzen Flaeche ist der Ausstieg.
 *
 * DIE VIER DINGE, IN DIESER RANGFOLGE: Uhrzeit gross (der Anker, aus dem die
 * 48/72px-Display-Stufen aus tokens.css endlich ihre Rolle bekommen - laut
 * docs/SPEC.md existieren sie ausdruecklich nur dafuer), das Tagesprogramm, wer
 * heute dran ist, das Wetter. Die Anti-Referenz ist die
 * „Smart-Home-Dashboard"-Optik: Kacheln voller Messwerte, Ringdiagramme,
 * Sensorwerte ohne Anlass - das waere das ueberlastete Feature-Dashboard aus
 * PRODUCT.md, nur in gross. */

/** Nach diesem Takt versucht die Wand einen Ladefehler von selbst zu heilen. */
export const WALL_HEAL_MS = 60_000;
/** So lange bleibt der Ausstieg nach einer Beruehrung hell. */
export const WALL_AWAKE_MS = 6000;
/** So viele Gesichter zeigt „Wer heute dran ist", der Rest spricht als Zahl. */
export const WALL_WHO_CAP = 6;

/* DER DECKEL DER WAND IST KLEINER ALS DER DES COCKPITS - GEMESSEN, NICHT GERATEN.
 *
 * Das Cockpit zeigt sechs Zeilen auf Arm-Laenge. In Distanzgroesse ist eine
 * Zeile rund 88px hoch; mit Uhr, Abschnittskopf, Fusszeile und der zeitlosen
 * Einkaufszeile ergaben sechs davon 892px - auf dem kleinsten realistischen
 * Wandtablet (1280x800) lief die Flaeche unten aus dem Bild, samt Ausstieg.
 * Eine Wand kann nicht scrollen, also muss das Bild passen.
 *
 * Vier ist deshalb kein zweiter Deckel neben `PROGRAM_ROW_CAP`, sondern
 * derselbe Mechanismus mit dem Wert, der auf DIESE Flaeche passt - und der
 * Ueberlauf luegt nicht: „+N weitere heute" steht darunter und zaehlt aus
 * demselben Modell. Wer aus zwei Metern mehr als vier Zeilen liest, liest
 * ohnehin nicht mehr im Vorbeigehen, sondern arbeitet eine Liste ab - und
 * dafuer gibt es das Dashboard. */
export const WALL_ROW_CAP = 4;
