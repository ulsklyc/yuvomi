/**
 * Haelt die Theme-Wahl als Cookie fuer `/manifest.webmanifest` aktuell (#3573).
 *
 * Eine ausdrueckliche Wahl hat Vorrang vor dem System-Hinweis; "system" loescht
 * das Cookie, damit `Sec-CH-Prefers-Color-Scheme` wieder entscheidet.
 * `theme-init.js` wiederholt den Schreibvorgang vor jedem Modul, weil es ein
 * klassisches Skript ist und nicht importieren kann.
 *
 * @param value 'light', 'dark' oder alles andere fuer Automatisch.
 */
export function syncThemeCookie(value: string) {
  const choice = value === 'dark' || value === 'light' ? value : '';
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  try {
    document.cookie = `yuvomi-theme=${choice}; Path=/; Max-Age=${choice ? 31536000 : 0}; SameSite=Lax${secure}`;
  } catch {
    // Ohne Cookie bleibt es beim Farbschema-Hinweis.
  }
}
