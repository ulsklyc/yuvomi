/**
 * Opening a visit from the `editVisit` deep link.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { loadErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { readOnly } from './access.ts';
import { openVisitEditModal } from './dialogs/visit-edit.ts';
import { openVisitReportModal } from './dialogs/visit-report.ts';
import { renderCurrentTab } from './shell.ts';

// `?editVisit=<id>` (die beiden Kalender-Termin-Klicks in `calendar.js` -
// `openEventDetail`/`openEventModal` - bauen diesen Link; keine Erinnerung
// oder Benachrichtigung tut das): der Fehlerfall war zuvor ein leerer `catch`
// - eine falsche, geloeschte oder fremde ID landete unauffaellig auf dem
// normalen Dashboard, nicht unterscheidbar von einem funktionierenden Link
// (#1139). Die fehlgeschlagene Kennung wird sofort aus der URL entfernt (nur
// sie: uebrige Parameter, Hash und `history.state` bleiben stehen, wie in
// `sync-calendar.ts`/`documents-storage.ts`), damit ein erneutes Rendern
// (Zurueck-Navigation, Reload) den Aufruf nicht wiederholt; ein erneuter
// Versuch ueber den Retry-Toast haelt die ID dafuer in diesem Closure fest.
// Jeder 4xx-Status ausser 429 (404 fehlt, 403 kein Zugriff, 400 z.B. eine
// verstuemmelte ID) ist ein Endzustand fuer dieselbe ID - ein Retry liefert
// nur denselben Fehler noch einmal. 429 dagegen ist voruebergehend: der
// `apiLimiter` erlaubt 300 Anfragen/Minute PRO IP, ein Haushalt hinter einem
// NAT teilt sich diese IP, und `api.js` traegt sogar `Retry-After` am
// `ApiError` - ein Retry kann hier durchaus gelingen. Neben 429 duerfen es
// also ein Serverfehler und ein Netzwerkproblem (kein Status) erneut
// versuchen. Der Satz ist der eines Ladefehlers (`loadErrorSentence`, #1909):
// der Einsatz, den es nicht mehr gibt, die Absage, die Bremse, Server und Netz
// in der Sprache des Nutzers, sonst der allgemeine Satz - nie der Text des
// Servers. Eine 403 kommt nur vom Modul-Gate (Wettrennen mit einem
// Rechteentzug), der Router leitet sonst vorher weg (siehe render()).
export function describeDeepLinkError(err: unknown) {
  const status = (err as { status?: number } | null | undefined)?.status;
  const isTransient = status == null || status >= 500 || status === 429;
  return { message: loadErrorSentence(err) ?? t('common.errorGeneric'), offerRetry: isTransient };
}

export async function openVisitFromDeepLink(editVisitId: string, container: HTMLElement, signal?: AbortSignal) {
  try {
    const res = await api.get(`/housekeeping/visits/${editVisitId}`);
    // Der Router bricht das Signal beim Seitenwechsel ab (`shell/router/render-page.ts`): kommt
    // die Antwort erst danach an, gehoert der Bildschirm laengst einer anderen
    // Seite - kein Modal mehr oeffnen.
    if (signal?.aborted) return;
    const visit = res.data;
    if (visit) {
      const content = container.querySelector<HTMLElement>('#housekeeping-content') || container;
      // Wer einen abgerechneten Besuch nicht aendern darf, bekommt den
      // Bericht statt eines Formulars, das erst beim Speichern scheitert (#1135) -
      // ebenso, wer die Haushaltshilfe nur lesen darf (#1265 P6).
      if (visit.can_edit && !readOnly()) openVisitEditModal(visit, content);
      else openVisitReportModal(visit, null, { onRefresh: () => renderCurrentTab(container) });
    }
  } catch (err) {
    // Nach einem Seitenwechsel zeigt `location` schon die NEUE Seite: das
    // `replaceState` traefe deren URL (und wuerde ihre Parameter und den
    // Router-State verwerfen), der Toast erschiene ueber der falschen Seite.
    if (signal?.aborted) return;
    const url = new URL(location.href);
    url.searchParams.delete('editVisit');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    const { message, offerRetry } = describeDeepLinkError(err);
    if (offerRetry) {
      showToast(message, 'danger', 6000, {
        label: t('common.retry'),
        onClick: () => {
          // Der Toast lebt bis zu 6 s weiter - auch ueber einen Seitenwechsel
          // hinaus. Ein Klick darf dann das Bearbeiten-Modal nicht ueber einer
          // fremden Seite oeffnen.
          if (signal?.aborted) return;
          openVisitFromDeepLink(editVisitId, container, signal);
        },
      });
    } else {
      showToast(message, 'danger');
    }
  }
}
