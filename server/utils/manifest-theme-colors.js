/**
 * Modul: Manifest-Farbpaar fuer das aktive Theme (#3571, #3573)
 * Zweck: Eine installierte Android-App malt Fensterflaechen, die keine Seite deckt - die
 *        Geste-/Navigationsleiste und, je nach Android/Chrome-Version, die Flaeche hinter der
 *        Tastatur - mit `theme_color`/`background_color` aus dem Manifest. Chromium folgt dort
 *        NICHT `color_scheme_dark` (das gilt nur fuer das Metafarbenpaar selbst, nicht fuer
 *        diese Flaechen): im Dunkelmodus blieb die Flaeche beim hellen Paar (#F5F3ED) - der
 *        weisse Streifen aus #3571, derselbe weisse Blitz hinter der Tastatur aus #3573.
 *
 *        Eine ausdrueckliche Wahl (Einstellungen > Design, nicht "System") gewinnt: der
 *        `yuvomi-theme`-Cookie, gesetzt von public/theme-init.js beim Laden und von
 *        public/utils/theme-cookie.ts bei jedem Wechsel zur Laufzeit - localStorage allein
 *        erreicht den Server nicht. "System"/"Automatik" loescht den Cookie wieder und
 *        folgt stattdessen dem Sec-CH-Prefers-Color-Scheme Client Hint, den der Browser erst
 *        sendet, nachdem server/index.js ihn per `Accept-CH` auf den HTML-Antworten angefordert
 *        hat. Fehlt beides (erster Aufruf, Browser ohne den Hint), bleibt es beim bisherigen
 *        hellen Paar.
 * Abhaengigkeiten: keine.
 */

export const THEME_COOKIE_NAME = 'yuvomi-theme';

/** Der Client-Hint-Header, den server/index.js per `Accept-CH` anfordert. */
export const PREFERS_COLOR_SCHEME_HEADER = 'sec-ch-prefers-color-scheme';

/** Dasselbe Paar wie `public/manifest.json` und die helle `theme-color`-Meta in index.html. */
const LIGHT = Object.freeze({ theme_color: '#F5F3ED', background_color: '#F5F3ED' });
/** Dasselbe Paar wie die dunkle `theme-color`-Meta in index.html, --_neutral-100 (dark). */
const DARK = Object.freeze({ theme_color: '#191816', background_color: '#191816' });

/**
 * Ein Cookie-Wert aus dem rohen `Cookie`-Header - ohne eigene Abhaengigkeit (cookie-parser
 * laeuft hier nicht; CONTRIBUTING.md verlangt ein Issue vor jeder neuen Abhaengigkeit).
 * @param {string | undefined} header
 * @param {string} name
 * @returns {string | null}
 */
function readCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

/**
 * Der gesendete Client-Hint-Wert: eine sf-string (`"dark"`, in Anfuehrungszeichen) nach dem
 * Structured-Fields-Format der Client-Hints-Spezifikation.
 * @param {string | undefined} header
 * @returns {string}
 */
function readPreferredScheme(header) {
  return String(header || '').trim().replace(/^"|"$/g, '').toLowerCase();
}

/**
 * @param {{ headers?: Record<string, string | undefined> }} req
 * @returns {{ theme_color: string, background_color: string }}
 */
export function manifestColorsFor(req) {
  const cookie = readCookie(req?.headers?.cookie, THEME_COOKIE_NAME);
  if (cookie === 'dark') return DARK;
  if (cookie === 'light') return LIGHT;
  const hint = readPreferredScheme(req?.headers?.[PREFERS_COLOR_SCHEME_HEADER]);
  if (hint === 'dark') return DARK;
  if (hint === 'light') return LIGHT;
  return LIGHT;
}
