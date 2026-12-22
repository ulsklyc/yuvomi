/**
 * Checking the housekeeper in and out.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { offerUndo } from '/utils/undo-delete.ts';
import { todayKey } from '/shared/date.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { state, housekeepingHooks } from './state.ts';
import { dayTimeZone, visitTextPayload } from './common.ts';
import { readOnly } from './access.ts';
import { loadData, reportWriteError } from './data.ts';

export async function toggleSession(container: HTMLElement, workerId: string | number | undefined) {
  if (readOnly()) return;
  const worker = state.workers.find((item) => String(item.id) === String(workerId));
  // `current_session` ist die noch offene Sitzung. `today_session` traegt auch
  // eine abgeschlossene und haette hier ein zweites Auschecken ausgeloest.
  const current = worker?.current_session;
  if (!state.workers.length) {
    showToast(t('housekeeping.checkInDisabled'), 'warning');
    return;
  }
  if (!worker) return;
  // DIE QUITTUNG KOMMT MIT DEM TIPP (Critique R24, G0-Shell-P1-2): Ein- und
  // Auschecken stehen fest, sobald getippt ist. Vorher kam der Satz nach dem
  // Roundtrip (gemessen 300-700 ms) und nach einem Modulwechsel im naechsten
  // Modul. Scheitert die Anfrage, ersetzt der Fehler-Toast die Quittung.
  try {
    if (current) {
      const pending = api.post('/housekeeping/work-sessions/check-out', { worker_id: worker.id });
      // "<Person> ausgecheckt." mit Rueckweg (Critique R23, D6): ein Fehlgriff
      // auf "Auschecken" war endgueltig, und der Primaerknopf danach hiess
      // "Einchecken" - der naechste Tipp legte einen zweiten Einsatz an.
      // Rueckgaengig oeffnet dieselbe Sitzung am Server wieder; es wartet
      // auf das Auschecken (`pending`), dessen Antwort die Sitzung nennt.
      offerUndo({
        message: t('housekeeping.checkedOutNamed', { name: worker.display_name }),
        pending,
        undo: async () => {
          const out = await pending;
          const sessionId = out?.data?.id ?? current.id;
          await api.post(`/housekeeping/work-sessions/${sessionId}/reopen`, {});
          await reloadAfterSave(() => loadData());
          housekeepingHooks.renderCurrentTab(container);
        },
        onError: (err: unknown) => { reportWriteError(err); },
      });
      await pending;
    } else {
      const pending = api.post('/housekeeping/work-sessions/check-in', {
        worker_id: worker.id,
        daily_rate: worker.rate_type === 'hourly' ? 0 : (worker.daily_rate || 0),
        extras: 0,
        timezone: dayTimeZone(),
        ...visitTextPayload(worker, todayKey(), worker.rate_type === 'hourly' ? 0 : (worker.daily_rate || 0), 0),
      });
      // Dieselbe Form wie das Auschecken (D6, "<Objekt> <Verb>"), vorher
      // "Check-in gespeichert." - ein drittes Wort fuer dieselbe Handlung.
      showToast(t('housekeeping.checkedInNamed', { name: worker.display_name }), 'success');
      await pending;
    }
    await reloadAfterSave(() => loadData());
    // Nur den Tab neu zeichnen, nicht die Schale: ein neuer Kopf verloere den
    // FAB, den der Router einmal nach dem Rendern aus der Seite in die Shell
    // (bzw. am Desktop in den Kopf) gehoben hat - der neu angelegte bliebe im
    // Scrollport liegen, der alte mit veralteter Aktion in der Shell.
    housekeepingHooks.renderCurrentTab(container);
  } catch (err) {
    await reportWriteError(err);
  }
}
