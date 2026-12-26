import { unhandledErrorSentence } from '/utils/friendly-error.ts';
import { t } from '/i18n.js';
import { emptyStateEl } from '/utils/empty-state.ts';
import { navigate } from '/shell/navigation.ts';

export function renderError(container: HTMLElement | null, err: unknown, { page = null, home = false }: { page?: string | null; home?: boolean } = {}) {
  // Der globale Fehlerbildschirm laeuft ueber dieselbe Grammatik wie jeder
  // Leerzustand im Modul. Er hatte `role="alert"` und einen Ausweg schon
  // richtig, aber seinen Titel als <div> - auf einem Bildschirm, der nichts
  // sonst enthaelt, war damit auch die Ueberschrift weg.
  //
  // „Ein unerwarteter Fehler ist aufgetreten" sagt niemandem, was kaputt ist -
  // die einzige verwertbare Information (Name, Meldung, Stack) lag frueher nur
  // in der Browserkonsole. Zugeklappt beigelegt stoert sie das Layout nicht,
  // ist aber ohne DevTools erreichbar und kopierbar.
  //
  // WAS KAPUTT IST, UND WAS NICHT (Re-Critique 2026-10-17, A1: "Fehlerseite
  // generisch"). Steht die Shell, ist nur EINE Seite gescheitert: der Titel
  // nennt sie mit ihrem Namen aus der Navigation, der Hinweis sagt, dass der
  // Rest weiterlaeuft, und neben "Neu laden" fuehrt ein zweiter Weg zur
  // Uebersicht - ein Neuladen derselben kaputten Seite ist nicht der einzige
  // Ausweg. Ohne Shell (Start gescheitert) bleibt der allgemeine Titel.
  const cause = unhandledErrorSentence(err);
  const reload = {
    label: t('common.reload'),
    attrs: { id: 'error-reload-btn' },
    onClick: () => location.reload(),
  };
  const state = emptyStateEl({
    variant: 'error',
    title: page ? t('common.pageFailedTitle', { page }) : t('common.errorOccurred'),
    // Ein Absatz, nicht der Hinweis-Kasten: der Satz gehoert zur Ursache.
    description: page ? `${cause} ${t('common.pageFailedHint')}` : cause,
    className: 'page-crash',
    details: { summary: t('common.errorDetails'), text: errorDetails(err) },
    actions: home
      ? [reload, { label: t('common.toOverview'), tone: 'secondary', attrs: { id: 'error-home-btn' }, onClick: () => navigate('/') }]
      : [reload],
  });
  // Fokusziel: nach einem Absturz soll die Ansage beim Screenreader ankommen
  // und die Tastatur nicht im abgeraeumten Baum haengen.
  state.tabIndex = -1;

  container!.replaceChildren(state);
  if (window.lucide) window.lucide.createIcons({ el: state });
  state.focus({ preventScroll: true });
}

/**
 * Technische Fehlerbeschreibung für die aufklappbaren Details. Bewusst roh
 * (nicht übersetzt): der Text ist zum Weitergeben in einem Bugreport da.
 */
function errorDetails(thrown: unknown): string {
  if (!thrown) return '';
  const err = thrown as { name?: string; message?: string; stack?: unknown };
  const head = [err.name, err.message].filter(Boolean).join(': ');
  const stack = typeof err.stack === 'string' ? err.stack.trim() : '';
  // Manche Engines wiederholen "Name: Message" als erste Stack-Zeile.
  if (stack) return stack.startsWith(head) ? stack : `${head}\n${stack}`;
  return head || String(err);
}
