/**
 * Loading the waste data and the one way the page reports a failed request.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { api } from '/api.js';
import { todayKey, addLocalDays } from '/shared/date.ts';
import { closeModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence, isGone, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { UPCOMING_WINDOW_DAYS } from './constants.ts';
import { state, wasteHooks } from './state.ts';
import type { ApiErrorLike } from './types.ts';

/**
 * Loads everything and says whether it worked. The answer belongs to this load, not to the shared
 * `state.error`: two loads can overlap. An aborted one (page left, new render) writes nothing.
 */
export async function loadData(signal?: AbortSignal): Promise<boolean> {
  try {
    const from = todayKey();
    const to = addLocalDays(from, UPCOMING_WINDOW_DAYS);
    const [typesRes, schedulesRes, occRes, sourcesRes] = await Promise.all([
      api.get('/waste/types?include_archived=1'),
      api.get('/waste/schedules'),
      api.get(`/waste/occurrences?from=${from}&to=${to}`),
      api.get('/waste/sources'),
    ]);
    if (signal?.aborted) return false;
    state.types = typesRes.data;
    state.schedules = schedulesRes.data;
    state.occurrences = occRes.data;
    state.sources = sourcesRes.data;
    state.loaded = true;
    state.error = null;
    return true;
  } catch (err) {
    if (!signal?.aborted) state.error = err;
    return false;
  }
}

/**
 * EIN WEG FUER DIE FEHLER-TOASTS DER SEITE (#1909).
 *
 * Der Toast sagt den Satz der App (`errorSentence`): den des Falls, den der
 * Server mit `reason` nennt, sonst den allgemeinen. Der Text des Servers kommt
 * hier nie an. Sagt der Grund, dass es das Ziel der Handlung nicht mehr gibt
 * (jemand anderes im Haushalt hat die Abfallart, den Termin, die Abholung oder
 * die Quelle geloescht oder den Termin geaendert), ist der Stand der Seite
 * veraltet - sie holt ihn dann selbst neu, statt dazu zu raten.
 *
 * Die Assistenten (Import, Quelle mit Adresse) zeigen ihren Fehler im Dialog
 * statt im Toast und fragen `errorSentence` dafuer selbst; "gibt es nicht mehr"
 * geben auch sie hierher. Wo nur die GEWAEHLTE Abfallart fehlt, bleibt der
 * Dialog offen: `keepDialogForMissingType` und seine beiden Geschwister.
 *
 * @param {unknown} err
 * @param {string} [fallbackKey] - der allgemeine Satz der Stelle
 */
export function reportError(err: unknown, fallbackKey?: string) {
  showToast(errorSentence(err, fallbackKey), 'danger');
  if (isGone(err)) reloadAfterGone();
}

/**
 * Nachladen nach "gibt es nicht mehr". Ein offener Dialog geht zu: er
 * bearbeitet etwas, das es nicht mehr gibt, oder bietet eine Abfallart zur
 * Wahl an, die fehlt. Der Weg ist derselbe `reloadAndRender()` wie nach jedem
 * Speichern; er wirft nie, ein scheiterndes Nachladen kann also kein
 * weiteres ausloesen.
 */
async function reloadAfterGone() {
  await closeModal({ force: true });
  await wasteHooks.reloadAndRender({ warn: false });
  refocusAfterRender();
}

/** Der Grund "die im Formular gewaehlte Abfallart gibt es nicht mehr". */
const SELECTED_TYPE_GONE = 'waste_selected_type_not_found';

export function isSelectedTypeGone(err: unknown) {
  return isGone(err) && (err as ApiErrorLike).data!.reason === SELECTED_TYPE_GONE;
}

/**
 * LOESCHEN, auch wenn es schon erledigt ist (#1909): wer etwas loescht, das
 * ein anderes Haushaltsmitglied schon geloescht hat, bekommt "gibt es nicht
 * mehr" - und hat damit, was er wollte. Der Aufrufer laeuft dann seinen
 * Erfolgsweg (Dialog zu, nachladen, Erfolgs-Toast). Nur der Grund des Dings
 * selbst zaehlt (`isAlreadyDeleted`); alles andere bleibt ein Fehler.
 */
export async function deleteOrAlreadyGone(path: string, goneReason: string) {
  try {
    await api.delete(path);
  } catch (err) {
    if (!isAlreadyDeleted(err, goneReason)) throw err;
  }
}
