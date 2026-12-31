/**
 * Module: the `yuvomi-theme` cookie (#3571, #3573)
 * Purpose: /manifest.webmanifest (server/index.js, server/utils/manifest-theme-colors.js) reads
 *          this cookie to choose the colour pair an installed Android app paints exposed window
 *          surfaces with - the gesture bar and, on some Android/Chrome versions, the area behind
 *          the keyboard - because Chromium does not honour the manifest's own `color_scheme_dark`
 *          there. localStorage never reaches the server; this cookie is the one signal that does.
 *          An explicit Light/Dark choice writes it; System/Automatic clears it, so the server
 *          falls back to the Sec-CH-Prefers-Color-Scheme Client Hint instead.
 *
 *          A LEAF MODULE, kept out of shell/router internals on purpose: the router
 *          (shell/router/page-style.ts, applyChosenTheme) and the settings sheet
 *          (settings/pages/personal-appearance/theme.ts, chooseTheme) each write
 *          'yuvomi-theme' to localStorage on their own already; both call this module directly
 *          for the cookie instead of one reaching into the other's internals to get there.
 *
 *          DUPLICATED, NOT IMPORTED, IN theme-init.js. That classic script runs first, before any
 *          module graph - and before the browser requests the manifest for index.html's
 *          `<link rel="manifest">`. It cannot import this module, so its own copy of the same two
 *          lines runs there instead; test/test-theme-cookie.js holds the cookie name together
 *          across both files.
 * Dependencies: none.
 */

export const THEME_COOKIE_NAME = 'yuvomi-theme';

/** A year: long enough that a stored choice outlives the usual gap between visits. */
const MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/**
 * @param value 'light' or 'dark' writes the cookie; anything else (System/Automatic) clears it,
 *   so the manifest route falls back to the Sec-CH-Prefers-Color-Scheme Client Hint.
 */
export function syncThemeCookie(value: string): void {
  try {
    if (value === 'dark' || value === 'light') {
      document.cookie = `${THEME_COOKIE_NAME}=${value}; path=/; max-age=${MAX_AGE_SECONDS}; SameSite=Lax`;
    } else {
      document.cookie = `${THEME_COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`;
    }
  } catch {
    // document.cookie unavailable (very old browser, a hardened privacy mode): the manifest
    // falls back to the Client Hint, or the existing light pair.
  }
}
