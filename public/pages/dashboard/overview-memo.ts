import { getLocale } from '/i18n.js';
import { overviewState } from './state.ts';
import type { OverviewMemo, OverviewMember } from './state.ts';


// DIE RUECKKEHR IN DEN TAB LAEDT NUR, WAS ALT IST (Modern-Web-Guidance-Audit,
// Befund 13). Jeder Wechsel zurueck holte `/dashboard` samt Erinnerungen neu
// und baute die ganze Uebersicht auf, auch nach Sekunden in einem anderen Tab.
// Neu geladen wird, wenn der Stand aelter als eine Minute ist oder der
// Haushaltstag seitdem gewechselt hat ("Heute" waere sonst gestern).
const RETURN_REFRESH_MIN_MS = 60_000;

export function staleOnReturn({ loadedAt, loadedDay }: { loadedAt?: Date | null; loadedDay?: string | null }, { now, today }: { now: Date; today: string }) {
  if (!loadedAt) return true;
  if (loadedDay !== today) return true;
  return now.getTime() - loadedAt.getTime() >= RETURN_REFRESH_MIN_MS;
}
/* DER RUECKWEG ZEICHNET DEN EBEN GELADENEN STAND SOFORT (Critique R21, a1 P2).
 *
 * Zurueck auf der Uebersicht stand zuerst das Skelett ohne Gruss, die Blende
 * lief hinein, und ein paar hundert Millisekunden spaeter schnitt der Inhalt
 * hart darueber - auch wenn derselbe Stand Sekunden vorher schon dagewesen
 * war. Ist der letzte volle Stand frisch (dieselbe Regel wie beim Zurueckkehren
 * in den Tab, `staleOnReturn`), dasselbe Mitglied, dieselbe Sprache, und hat
 * seitdem nichts geschrieben (api.js meldet jeden Schreibvorgang als
 * `yuvomi:write`), zeichnet die Seite ihn sofort und fragt danach still nach
 * (stale-while-revalidate). Gebaut wird nur neu, wenn die Antwort anders ist.
 * Die Wand nimmt nie einen gemerkten Stand: sie fragt als Haushalt. */
let _overviewMemoWatched = false;

export function overviewMemoKey(user: OverviewMember | null | undefined) {
  return `${user?.id ?? ''}|${getLocale()}`;
}

/** Der gemerkte Stand, wenn er fuer diesen Aufbau taugt - sonst null. */
export function usableOverviewMemo<M extends Pick<OverviewMemo, 'key' | 'at' | 'day'>>(memo: M | null | undefined, { key, now, today }: { key: string; now: Date; today: string }) {
  if (!memo || memo.key !== key) return null;
  if (staleOnReturn({ loadedAt: memo.at, loadedDay: memo.day }, { now, today })) return null;
  return memo;
}

/** Ein Schreibvorgang irgendwo macht den gemerkten Stand ungueltig. Einmal je Sitzung. */
export function watchOverviewWrites() {
  if (_overviewMemoWatched || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  _overviewMemoWatched = true;
  // Der Name steht in api.js (WRITE_EVENT) - ausgeschrieben, weil der
  // Test-Loader api.js stubt.
  window.addEventListener('yuvomi:write', () => { overviewState.overviewMemo = null; });
}

/** Vergleichbarer Abdruck eines Stands; null, wenn er sich nicht fassen laesst. */
export function overviewSignature(value: Record<string, unknown> | null | undefined) {
  if (!value || typeof value !== 'object') return null;
  try {
    // Oben nach Schluessel sortiert: die Slices haengen je nach Weg in anderer
    // Reihenfolge an (Erstaufbau vs. Nachfrage), der Inhalt ist derselbe.
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) sorted[key] = value[key];
    return JSON.stringify(sorted);
  } catch {
    return null;
  }
}
