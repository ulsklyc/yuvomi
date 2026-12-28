/**
 * Der Wand-Modus: der WACHE Zustand des Dashboards.
 *
 * PRODUCT.md nennt das Wandtablet als Kernszene, und gebaut waren dafuer bisher
 * drei Einzelteile, die sie nur einzeln bedienen: die Uhr-Kachel (#651), die
 * Wetterkarte als Opt-in und der Immich-Screensaver nach fuenf Minuten Ruhe
 * (#693). Zusammen ergaben sie keinen Zustand, sondern drei Haekchen im
 * Anpassen-Panel. Dieser Modus ist der Zustand: eine Anzeige fuer zwei bis drei
 * Sekunden aus zwei Metern Entfernung, ohne dass jemand das Geraet beruehrt.
 *
 * Er ist der WACHE Zustand - der Screensaver bleibt der ruhende und legt sich
 * nach seiner Leerlaufzeit unveraendert darueber.
 *
 * ── VIER ENTSCHEIDUNGEN, DIE HIER WOHNEN ──────────────────────────────────
 *
 * 1. EIN ZUSTAND, KEINE ROUTE. Der Modus lebt auf `/`. Ein zweiter Ort, an dem
 *    „Heute" gebaut wird, waere eine zweite Wahrheit, die auseinanderlaeuft -
 *    dieselbe Falle, die bei Modulnamen und Kachelgroessen schon zweimal
 *    zugeschlagen hat. Deshalb steht hier eine Routen-Bedingung und kein
 *    eigener Eintrag in der Routen-Tabelle.
 *
 * 2. GERAETELOKAL UND MANUELL. `localStorage`, wie Theme und Locale - und aus
 *    demselben Grund: das Wandtablet laeuft in der Praxis auf einem geteilten
 *    Konto, eine servergespeicherte Einstellung schaltete allen
 *    Familienmitgliedern das Handy-Dashboard um. Keine Automatik nach
 *    Geraeteform: eine Fehlerkennung auf dem Laptop erzeugte einen Zustand, den
 *    niemand angefordert hat und den man dann erst wieder loswerden muss.
 *
 * 3. NACHTABSENKUNG NACH UHRZEIT. Das Tablet haengt im Flur und leuchtet um
 *    drei. Das Problem ist die Leuchtdichte, nicht der Farbmodus: ein dunkles
 *    Theme leuchtet immer noch. In den Nachtstunden des Geraets (Vorgabe 22
 *    bis 6 Uhr, utils/night-hours.ts) traegt die Wurzel deshalb
 *    `data-wall-night`, und der dunkle Grund wird ERZWUNGEN, auch wenn das
 *    Theme hell steht. Erzwungen heisst hier nicht gespeichert: die Wahl des
 *    Nutzers in `yuvomi-theme` bleibt unberuehrt, sie ist die Quelle, aus der
 *    `restoreUserTheme()` am Morgen zurueckstellt.
 *
 * 4. REINE ANZEIGE. Der Modus ist ein Read-Zustand: die Programmzeilen sind
 *    Text, keine Links. Das steht nicht hier, sondern in den Renderern - hier
 *    steht nur, warum es keinen Kiosk-Lockdown gibt: der Modus ist eine
 *    Darstellung, keine Sicherheitsgrenze.
 *
 *    WAS "REINE ANZEIGE" NICHT HEISST: keine Knoepfe. Der Ausstieg steht seit
 *    dem ersten Tag auf der Flaeche, und seit #915 auch der Einstieg auf der
 *    Uebersicht daneben - bedienelementfrei war der Modus nie. Die Zusage ist
 *    enger und haelt dafuer: die Wand fuehrt nirgendwohin und aendert nichts am
 *    Haushalt.
 *
 *    Der Kuechentimer (#844) war der erste Fall, der das auf die Probe stellte,
 *    und er hat die Regel nicht gebrochen, sondern ihren Rand markiert. Damit
 *    der naechste Fall nicht wieder eine Einzelfallentscheidung wird, steht sie
 *    hier als AUFNAHMEREGEL statt als Ausnahme mit Verfallsdatum - ein Datum
 *    fuer etwas, das bleiben soll, waere eine Luege im Kommentar.
 *
 *    Ein Bedienelement darf auf die Wand, wenn es alle vier erfuellt:
 *      (a) es navigiert nicht - kein Link, keine Route, kein Modal, das die
 *          Flaeche verlaesst;
 *      (b) es aendert nichts am Haushalt - kein Schreibzugriff auf den Server,
 *          nichts, was auf einem zweiten Geraet ankommt;
 *      (c) es bleibt auf diesem Geraet - Zustand in localStorage, wie der Modus
 *          selbst, aus demselben Grund (geteiltes Konto, siehe 2.);
 *      (d) es ist aus zwei Metern bedienbar - wenige grosse Ziele, keine
 *          Eingabefelder, keine Auswahl-Ebene davor.
 *    Was eine davon reisst, gehoert nicht hierher, sondern in die App.
 *
 * ── WARUM DIE ATTRIBUTE AN DER WURZEL HAENGEN ─────────────────────────────
 *
 * Der Modus blendet Sidebar und Tab-Leiste aus, und beide sind Shell-Elemente
 * ausserhalb des Seiten-Containers. Ein Zustand, den nur das Dashboard-Markup
 * traegt, erreichte sie nicht. `data-wall-mode` an `<html>` ist derselbe
 * Mechanismus, mit dem `household-solo` reines Layout erreicht: eine Quelle,
 * zwei Wege.
 */

import { isNightHours } from './night-hours.ts';
import { peekTheme } from '../shell/theme.ts';

const WALL_KEY = 'yuvomi-wall-mode';
const THEME_KEY = 'yuvomi-theme';

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    // Privatmodus/Quota: der Modus gilt dann fuer diese Sitzung nicht.
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Siehe safeGet - ein nicht schreibbarer Storage darf nichts abbrechen.
  }
}

function safeRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Siehe safeGet.
  }
}

/**
 * Callback, der bei jeder Aenderung des Wand-Aktivzustands aufgerufen wird.
 * Wird einmal von shell/router/session-sync.ts mit `reportWallPauseState` aus push.js belegt.
 */
let _wallActiveChangeHook: ((active: boolean) => void) | null = null;

/** Registriert einen Callback fuer Aenderungen des Wand-Zustands (#1904). */
export function onWallActiveChange(cb: ((active: boolean) => void) | null): void {
  _wallActiveChangeHook = cb;
}

/** Ist der Modus auf DIESEM Geraet eingeschaltet? */
export function isWallModeEnabled(): boolean {
  return safeGet(WALL_KEY) === '1';
}

/** Schaltet den Modus auf diesem Geraet ein oder aus. */
export function setWallModeEnabled(enabled: boolean): void {
  if (enabled) safeSet(WALL_KEY, '1');
  else safeRemove(WALL_KEY);
}

/**
 * Die eine Stelle, an der steht, wo der Modus gilt.
 *
 * Er ist ein Zustand des Dashboards, also genau dessen Route. Ein Vergleich
 * ohne diesen Namen waere die Sorte Bedingung, die beim naechsten Routen-Umbau
 * still stehen bleibt.
 */
export function isWallRoute(path: string): boolean {
  return path === '/';
}

/**
 * Laeuft auf diesem Pfad die Wand? Schalter des Geraets UND Route.
 *
 * Aus Ablage und Pfad gerechnet, nicht aus dem Attribut der Wurzel gelesen
 * (`isWallActive`): die Glocke der Shell fragt beim Kaltstart, bevor
 * `syncWallMode` das Attribut gesetzt hat (reminders.js).
 */
export function wallShowsOn(path = location.pathname) {
  return isWallModeEnabled() && isWallRoute(path);
}

/**
 * Nachtfenster: die Nachtstunden DIESES Geraets (#2234), auf der Uhr des
 * Haushalts (#829 Teil 3). Dieselbe Funktion fragt theme-init.js fuer das
 * erste Bild und der Bildschirmschoner (#1901) - utils/night-hours.ts.
 */
export function isWallNight(now = new Date()) {
  return isNightHours(now);
}

/** Laeuft die Flaeche gerade als Wand? Liest den Zustand, den `syncWallMode` setzt. */
export function isWallActive() {
  return document.documentElement.hasAttribute('data-wall-mode');
}

/**
 * Stellt das Theme auf die WAHL DES NUTZERS zurueck.
 *
 * Dieselbe Drei-Wege-Logik steht in `theme-init.js` (Erstzustand vor dem
 * Rendern) und in `shell/router/page-style.ts` (`applyChosenTheme`, mit Persistenz). Hier steht sie
 * ein drittes Mal, weil dieser Pfad genau das NICHT tun darf, was die anderen
 * beiden tun: `applyTheme` schriebe den erzwungenen Nachtwert nach
 * `yuvomi-theme` und loeschte damit die Wahl, die wir gerade
 * wiederherstellen wollen.
 */
function restoreUserTheme() {
  const stored = safeGet(THEME_KEY);
  if (stored === 'dark' || stored === 'light') {
    document.documentElement.setAttribute('data-theme', stored);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

/**
 * Bringt die Wurzel-Attribute auf den Stand von Route, Schalter und Uhrzeit.
 *
 * Idempotent und billig: der Minutentakt der Uhr ruft sie mit, damit der
 * Wechsel um 22:00 und um 06:00 passiert, wenn er passiert - und nicht erst
 * beim naechsten Laden. Sie ist die EINZIGE Stelle, die diese Attribute setzt.
 *
 * @param path Der aktive Pfad.
 * @returns Ob die Wand danach laeuft.
 */
export function syncWallMode(path: string = location.pathname): boolean {
  const root = document.documentElement;
  const wasActive = root.hasAttribute('data-wall-mode');
  const active = wallShowsOn(path);
  const night = active && isWallNight();
  const wasNight = root.hasAttribute('data-wall-night');

  const themeBefore = root.getAttribute('data-theme');

  root.toggleAttribute('data-wall-mode', active);
  root.toggleAttribute('data-wall-night', night);

  // NACHTS ENTSCHEIDET DER GEWOLLTE ZUSTAND, NICHT DIE ERINNERUNG (#1453).
  // Hier stand `night && !wasNight` - das Attribut als Gedaechtnis des letzten
  // Aufrufs. Nach einem Reload in der Nacht hatte theme-init.js es aber schon
  // gesetzt, und die Router-Init danach das gespeicherte Theme zurueckgestellt
  // („Automatisch" ohne, „Hell" mit `light`): Nacht und schon Nacht, kein
  // Zweig, die Wand blieb bis 06:00 hell. Nachts wird deshalb bei JEDEM Aufruf
  // dunkel erzwungen, und nur der Wechsel zum Tag stellt zurueck.
  if (night) {
    // Erzwungen, nicht gespeichert: `yuvomi-theme` bleibt, wie der Nutzer es
    // gewaehlt hat.
    if (themeBefore !== 'dark') root.setAttribute('data-theme', 'dark');
  } else if (wasNight) {
    restoreUserTheme();
  }

  // Die Statusbar der installierten PWA haengt am `data-theme` der Wurzel
  // (shell/router/page-style.ts: setThemeColor liest es). Ohne dieses Nachziehen stuende ueber
  // der abgedunkelten Nachtflaeche eine helle Leiste.
  if (night !== wasNight || root.getAttribute('data-theme') !== themeBefore) {
    peekTheme()?.restoreThemeColor();
  }

  if (active !== wasActive && _wallActiveChangeHook) _wallActiveChangeHook(active);

  return active;
}

/** Schaltet den Modus aus und raeumt die Wurzel sofort auf. */
export function exitWallMode() {
  setWallModeEnabled(false);
  syncWallMode(location.pathname);
}

/**
 * Gegenstueck zu `exitWallMode`, und erst seit #915 ueberhaupt vorhanden.
 *
 * Der Modus liess sich nur unter Einstellungen -> Persoenlich -> Darstellung
 * einschalten, verlassen aber auf der Uebersicht: man ging dort hinaus, wo man
 * nicht hineinkam. Der Weg ueber die Einstellungen bleibt - er ist der
 * ausfuehrliche, mit Erklaerung daneben; dies ist der kurze am Ort der Wirkung.
 */
export function enterWallMode() {
  setWallModeEnabled(true);
  syncWallMode(location.pathname);
}
