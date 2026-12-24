/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { api } from '/api.js';
import { errorSentence, isAlreadyDeleted, isGone } from '/utils/friendly-error.ts';
import { scheduleHooks } from './state.ts';
import { showToast } from '/utils/toast-show.ts';

// DER SATZ DER APP, NIE DER DES SERVERS (#1909). Bis dahin ordnete diese
// Seite drei Texte des Servers an ihrem WORTLAUT einem Satz zu (S-02) und
// zeigte jeden anderen unveraendert - englisch, in jeder Sprache. Jetzt nennt
// der Server den Fall (`reason`, server/routes/schedule.js), und
// utils/friendly-error.ts (CASE_MESSAGES) haelt den Satz dazu: "Von nach Bis"
// (#1777), Schichtart noch in Benutzung, Zyklus zu kurz, keine Schichtart
// gewaehlt, und was es inzwischen nicht mehr gibt. Alles andere bekommt den
// allgemeinen Satz.
export function scheduleErrorMessage(error: unknown): string {
  return errorSentence(error);
}

/**
 * Ein Schreibvorgang ist gescheitert: der Satz, und wenn sein Ziel inzwischen
 * verschwunden ist (ein anderes Haushaltsmitglied hat es geloescht), kommt
 * die Seite frisch - sonst stuende es weiter da und scheiterte beim naechsten
 * Versuch genauso.
 */
export async function reportScheduleError(error: unknown): Promise<void> {
  showToast(scheduleErrorMessage(error), 'danger');
  if (!isGone(error)) return;
  try { await scheduleHooks.reloadAfterWrite!(); scheduleHooks.renderPage!(); } catch { /* der Toast oben nennt den Fehler */ }
}

/**
 * Loeschen, das schon erledigt ist (jemand anderes war schneller), ist kein
 * Fehler: `reason` nennt, was hier geloescht werden sollte.
 */
export async function deleteUnlessGone(path: string, reason: string): Promise<void> {
  try {
    await api.delete(path);
  } catch (error) {
    if (!isAlreadyDeleted(error, reason)) throw error;
  }
}
