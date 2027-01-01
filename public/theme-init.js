// @ts-check
// Einmalige, idempotente Migration aller Legacy-„oikos"-Storage-Keys → „yuvomi".
// Läuft als ALLERERSTES (im <head>, vor jeder Seite/Komponente), damit
// migrierte Werte (Theme, Locale, Ansichten …) ohne Flackern verfügbar sind.
// Benennt jeden Key, der mit `oikos-`, `oikos:` oder `oikos.` beginnt, auf das
// gleiche Suffix mit `yuvomi`-Präfix um (z. B. `oikos-theme` → `yuvomi-theme`).
(function migrateLegacyStorage() {
  // Kein gemeinsames Flag: sessionStorage ist pro Tab. Würde ein localStorage-Flag
  // die Migration kurzschließen, verlöre ein zweiter, vor dem Update geöffneter Tab
  // seine eigenen sessionStorage-Keys. Der Scan ist idempotent und günstig (wenige
  // Keys), daher laufen wir ihn bei jedem Load über BEIDE Stores.
  try {
    var stores = [localStorage, sessionStorage];
    for (var s = 0; s < stores.length; s++) {
      var store = stores[s];
      var keys = [];
      for (var i = 0; i < store.length; i++) {
        var k = store.key(i);
        if (k && /^oikos[-:.]/.test(k)) keys.push(k);
      }
      for (var j = 0; j < keys.length; j++) {
        var oldKey = keys[j];
        var newKey = 'yuvomi' + oldKey.slice('oikos'.length);
        if (store.getItem(newKey) === null) {
          // oldKey kam eben aus store.key(): der Wert steht da.
          store.setItem(newKey, /** @type {string} */ (store.getItem(oldKey)));
        }
        store.removeItem(oldKey);
      }
    }
  } catch (e) { /* Storage nicht verfügbar (Privatmodus) → ignorieren */ }
})();

(function() {
  var stored = localStorage.getItem('yuvomi-theme');
  if (stored === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
  } else if (stored === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }

  // DER COOKIE VOR DEM MANIFEST-ABRUF (#3571, #3573).
  //
  // /manifest.webmanifest (server/index.js, server/utils/manifest-theme-colors.js) liest
  // diesen Cookie, um das Farbpaar zu waehlen, mit dem eine installierte Android-App
  // Fensterflaechen ohne Seite malt - localStorage erreicht den Server nicht. index.html
  // stellt `<link rel="manifest">` deshalb ERST NACH diesem Skript: ein klassisches Skript
  // blockiert den Parser, der Abruf des Links kommt also nie vor dieser Zeile. Bei
  // "Automatik" (kein `stored`) wird der Cookie geloescht, damit der Server stattdessen dem
  // Sec-CH-Prefers-Color-Scheme-Hint folgt. DUPLIZIERT, NICHT IMPORTIERT: dieses klassische
  // Skript importiert nichts, public/utils/theme-cookie.ts (Router, Einstellungen) traegt
  // dieselben zwei Zeilen fuer den Laufzeit-Wechsel; test/test-theme-cookie.js haelt den
  // Cookie-Namen in beiden Dateien zusammen.
  try {
    if (stored === 'dark' || stored === 'light') {
      document.cookie = 'yuvomi-theme=' + stored + '; path=/; max-age=31536000; SameSite=Lax';
    } else {
      document.cookie = 'yuvomi-theme=; path=/; max-age=0; SameSite=Lax';
    }
  } catch (e) { void e; /* document.cookie nicht verfuegbar -> Server faellt auf den Client-Hint zurueck */ }

  // DIE STATUSBAR GEHOERT ZUR THEME-ENTSCHEIDUNG, ALSO HIERHER.
  //
  // Beide `<meta name="theme-color">` tragen ein `media="(prefers-color-scheme:
  // …)"`: welche gilt, entscheidet das SYSTEM - waehrend die Zeilen darueber es
  // gerade ueber `data-theme` entschieden haben. Wer auf einem hellen Geraet
  // ausdruecklich Dunkel waehlt, bekam eine helle Statusbar ueber einer dunklen
  // Seite. Bei ausdruecklicher Wahl tragen deshalb beide Metas die AKTIVE
  // Farbe; dann ist gleichgueltig, welche der Browser nimmt. Im
  // Automatik-Modus bleibt das Paar ein Paar - dort ist das System die richtige
  // Quelle.
  //
  // HIER UND NICHT NUR IM ROUTER: dieses Skript laeuft in index.html UND in
  // offline.html, und die Offline-Huelle hat keinen Router, der es nachholen
  // koennte. Der Router korrigiert weiter beim Theme- und Routenwechsel; das
  // ist die Bewegung, das hier der Anfangszustand.
  //
  // Die Werte kommen aus den Metas selbst, nicht als Literale: eine vierte
  // Kopie von #F5F3ED/#191816 waere eine vierte Stelle, an der die Farbe der
  // Seite und die ihrer Statusbar auseinanderlaufen koennen.
  try {
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    if (metas.length >= 2 && (stored === 'dark' || stored === 'light')) {
      // Beide Metas tragen `content` (index.html, offline.html).
      var active = /** @type {string} */ (metas[stored === 'dark' ? 1 : 0].getAttribute('content'));
      metas[0].setAttribute('content', active);
      metas[1].setAttribute('content', active);
    }
  } catch (e) { /* ohne Metas bleibt es beim Systemverhalten */ }
})();

// DER WAND-MODUS GEHOERT ZUM ERSTZUSTAND, ALSO HIERHER.
//
// Er blendet Sidebar und Tab-Leiste aus und uebernimmt die ganze Flaeche. Ohne
// diesen Block laedt ein Wandtablet sichtbar erst das normale Dashboard und
// klappt die Navigation dann weg - genau das Flackern, gegen das der Theme-Block
// darueber existiert, nur eine Etage groesser. Der Router haelt es danach beim
// Routenwechsel nach (utils/wall-mode.ts, syncWallMode), das hier ist der
// Anfangszustand.
//
// Schluessel und Route stehen als Literale da und nicht als Import: dieses
// Skript laeuft als klassisches <script> im <head>, vor jedem Modul. Die eine
// Quelle bleibt `utils/wall-mode.ts`; dass die beiden nicht auseinanderlaufen,
// haelt test-screensaver-device.js.
//
// DIE NACHT FRAGT DIESELBE FUNKTION WIE DER ROUTER (#2234). Bis dahin stand
// hier `new Date().getHours()` gegen zwei Literale - die Geraeteuhr, waehrend
// `isWallNight()` die des Haushalts las. `/night-hours.js` laeuft als Skript
// direkt davor und rechnet beides: die Stunden dieses Geraets, die Zone des
// Haushalts. Fehlt es (Skript nicht geladen), bleibt das erste Bild Tag, und
// `syncWallMode` holt die Nacht beim ersten Routing nach.
(function () {
  try {
    if (localStorage.getItem('yuvomi-wall-mode') !== '1') return;
    if (location.pathname !== '/') return;
    document.documentElement.setAttribute('data-wall-mode', '');
    var night = typeof yuvomiNightHours !== 'undefined' ? yuvomiNightHours : null;
    if (night && night.isNight(new Date(), night.readZone(localStorage), night.read(localStorage))) {
      document.documentElement.setAttribute('data-wall-night', '');
      // Nachts erzwungen dunkel - ohne `yuvomi-theme` anzufassen.
      document.documentElement.setAttribute('data-theme', 'dark');
    }
  } catch (e) { /* Storage nicht verfuegbar → kein Wand-Modus in dieser Sitzung */ }
})();

// DIE LEINWAND VOR DEM CSS FOLGT DER WAHL.
//
// `<meta name="color-scheme" content="light dark">` laesst das System
// entscheiden, bis tokens.css mit `color-scheme` auf :root uebernimmt. Wer
// ausdruecklich hell oder dunkel gewaehlt hat (oder die Wand nachts dunkel
// schaltet, Block darueber), bekam bis dahin die Leinwand des Systems - einen
// Blitz in der falschen Farbe. Deshalb steht dieser Block NACH dem Wand-Modus
// und liest das fertige `data-theme`.
(function () {
  try {
    var theme = document.documentElement.getAttribute('data-theme');
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta && (theme === 'light' || theme === 'dark')) meta.setAttribute('content', theme);
  } catch (e) { /* ohne Meta bleibt es beim System */ }
})();

// LARGER TEXT (#2886): the member's own choice, copied to this device by
// utils/large-text.ts. Set here so the first picture already has the size, also
// offline. The key is a literal for the same reason as below. Not on the pages
// before signing in: a session that ended while the app was closed leaves the
// copy behind, and they must not open at the previous member's size (#4013).
// test-large-text.js keeps the list in step with the routes.
(function () {
  try {
    if (['/login', '/setup', '/forgot-password', '/reset-password', '/join', '/pair'].indexOf(location.pathname) !== -1) return;
    if (localStorage.getItem('yuvomi-large-text') === '1') document.documentElement.setAttribute('data-large-text', '');
  } catch (e) { void e; /* no storage -> default size */ }
})();

// THE SCREENSAVER DELAY BELONGS TO THE INITIAL STATE TOO (#885).
//
// components/photo-screensaver.ts arms its idle timer as soon as somebody is
// signed in (#1919), from `data-screensaver-idle`. On a page that loads into a
// running session that is the first answer of /auth/me. Set here, before any
// module, so the first idle period already uses the delay chosen on this device. Only a step from
// utils/screensaver-idle.ts is applied; anything else leaves the attribute off
// and the component keeps its five-minute default. The key and the steps are
// literals because this classic script cannot import -
// test-screensaver-device.js keeps them in step with the module.
(function () {
  try {
    var idle = localStorage.getItem('yuvomi-screensaver-idle');
    // 0 is "never", and Number(null) and Number('') are 0 too: digits only.
    if (!/^\d+$/.test(String(idle))) return;
    if ([60, 120, 300, 600, 900, 0].indexOf(Number(idle)) === -1) return;
    document.documentElement.setAttribute('data-screensaver-idle', String(Number(idle)));
  } catch (e) { /* Storage nicht verfuegbar → Standardwert */ }
})();
