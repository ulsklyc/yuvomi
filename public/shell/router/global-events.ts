import { showToast } from '/utils/toast-show.ts';
import { t } from '/i18n.js';
import { isAbortError } from '/api.js';
import { unhandledErrorSentence } from '/utils/friendly-error.ts';
import { createUpdateFlow, isUserBusy } from '/utils/app-update.ts';
import { hasLeaveGuard } from '/utils/leave-guard.ts';
import { hasOpenOverlay, handleBackNavigation } from '/utils/overlay-history.ts';
import { reloadOnce } from './page-loader.ts';
import { shellState } from './state.ts';
import { UPDATE_RELOAD_DELAY_MS, onServiceWorkerUpdate } from '/sw-register.ts';
import { handleMasterDetailPopstate } from '/utils/master-detail.ts';
import { navigate } from '/shell/navigation.ts';
import { noteShownEntry } from './scroll-ports.ts';

// --------------------------------------------------------
// Toast-Benachrichtigungen (global)
// --------------------------------------------------------

// showToast lebt in utils/toast-show.ts (Frist mit Pause, Ansage trotz
// Erfolgs-Zaehler); public/router.ts reicht sie als window.yuvomi.showToast weiter.

// --------------------------------------------------------
// Event-Listener
// --------------------------------------------------------

// Die Zuordnung Fehler -> Satz lebt in utils/friendly-error.ts (#1640), damit
// sie ohne Browser pruefbar ist. Fehlerbildschirm und Rejection sagen
// unhandledErrorSentence, nie den Text des Servers (#1909).

// --------------------------------------------------------
// Globale Fehler-Handler (Error Boundary)
// --------------------------------------------------------

/* „ResizeObserver loop completed with undelivered notifications" IST KEIN
 * FEHLER, sondern eine Zustellnotiz. Die Spezifikation verlangt sie, sobald ein
 * Observer-Callback das Layout so aendert, dass eine weitere Runde faellig
 * wird: der Browser verschiebt diese Runde auf den naechsten Frame und meldet
 * die Verschiebung ueber `window.onerror`. Danach ist alles zugestellt.
 *
 * GEMESSEN, NICHT VERMUTET (2026-08-10): auf dem Dashboard feuerte die Meldung
 * zweimal beim Laden - und jeder Nutzer sah dafuer einen roten „Ein
 * unerwarteter Fehler ist aufgetreten". Instrumentiert man die beiden
 * Observer der Shell (wireScrollFade, observeNavCapsule), laufen sie 1x bzw.
 * 2x und nie mehr als einmal je Frame. Es gibt also keine Schleife, die man
 * zumachen koennte; die Meldung beschreibt den Normalfall.
 *
 * DER FILTER IST ABSICHTLICH ENG. Er nennt genau diese eine Meldung (Chrome
 * schreibt sie in zwei Fassungen, „...loop limit exceeded" ist die aeltere).
 * Ein `catch`-all ueber alle Meldungen ohne `e.error` waere die bequeme
 * Variante und wuerde echte Fehler aus fremden Ursprüngen mitverschlucken. */
const RESIZE_OBSERVER_NOTICE = /^ResizeObserver loop/;

window.addEventListener('error', (e) => {
  // Ressource-Ladefehler (z.B. fehlgeschlagenes Bild): ignorieren
  if (e.target && e.target !== window) return;
  if (RESIZE_OBSERVER_NOTICE.test(e.message || '')) return;
  console.error('[Yuvomi] Unbehandelter Fehler:', e.error ?? e.message);
  showToast(t('common.unexpectedError'), 'danger');
});

window.addEventListener('unhandledrejection', (e) => {
  // Auth-Fehler werden bereits von auth:expired behandelt
  if (e.reason?.status === 401) return;
  // Ein Abruf, den sein Aufrufer selbst abgebrochen hat (`api.get(path,
  // { signal })`), ist kein Fehler und bekommt weder Toast noch Konsolenzeile.
  if (isAbortError(e.reason)) {
    e.preventDefault();
    return;
  }
  console.error('[Yuvomi] Unbehandeltes Promise-Rejection:', e.reason);
  showToast(unhandledErrorSentence(e.reason), 'danger');
  e.preventDefault(); // Konsolenfehler unterdrücken (bereits geloggt)
});

// SW-Update: EIN Weg (utils/app-update.ts). sw-register.js meldet den Wechsel
// von einem alten auf einen neuen Controller, hier wird die Shell als alt
// markiert und neu geladen, sobald es niemanden unterbricht.
//
// Ab `onStale` keine Seitenmodule mehr nachladen. Früher wurde an dieser Stelle
// der Modul-Cache dieses Routers geleert, damit die nächste Navigation frische
// Module lädt - wirkungslos: geleert wurde nur die eigene Map, während die
// Modul-Map des Dokuments die alten Abhängigkeiten weiter auflöst. Genau
// daraus entstand der Mischzustand aus #616.
//
// Die Nachricht `SW_UPDATED` des Workers liest hier niemand mehr: sie kommt
// auch beim Erstinstall, und ihr Hinweis kündigte 8 s lang einen Reload an,
// den sw-register.js längst nach 200 ms gefahren hatte (Critique R18). Der
// Worker schickt sie weiter, für Shells bis v2.75, die beim Update noch laufen.
const updateFlow = createUpdateFlow({
  document,
  isBusy: () => isUserBusy({ document, hasLeaveGuard, hasOpenOverlay }),
  reload: reloadOnce,
  onStale: () => { shellState.shellStale = true; },
  // Der Knopf lädt ohne Schleifenbremse: wer ihn drückt, hat entschieden.
  notify: () => showToast(t('common.updateAvailable'), 'default', 8000, {
    label: t('common.reload'),
    onClick: () => location.reload(),
  }),
  delayMs: UPDATE_RELOAD_DELAY_MS,
});
onServiceWorkerUpdate(() => updateFlow.announce());

// Browser zurück/vor
//
// EIN OFFENER DIALOG FAENGT DIE GESTE AB (#871). Auf dem Telefon ist die
// Wischgeste von links der Zurueck-Knopf, und ueber einem offenen Dialog meint
// sie den Dialog, nicht die Seite darunter. Vorher tat die App beides falsch
// herum: sie navigierte im Hintergrund und liess den Dialog stehen.
//
// Der Handler ist async, der Listener bleibt es nicht: `navigate()` darf erst
// laufen, wenn feststeht, dass die Geste NICHT fuer einen Dialog war - der
// Weg aus einem Formular mit ungespeicherten Aenderungen fragt zurueck und
// beantwortet die Frage erst danach.
window.addEventListener('popstate', (e) => {
  const target = e.state?.path || location.pathname;
  handleBackNavigation().then((overlay) => {
    // Eine Auswahl in Liste + Detail (`?open=`) ist ein Zustand DERSELBEN Seite:
    // der Baustein stellt ihn aus der Adresse wieder her, statt die Seite neu
    // zu zeichnen (utils/master-detail.ts). Erst NACH den Dialogen gefragt -
    // ueber einem offenen Dialog meint die Geste den Dialog (#871).
    const handled = overlay || handleMasterDetailPopstate();
    if (!handled) navigate(target, false);
    // Die Seite bleibt, der Eintrag wechselt: ab jetzt gilt SEIN Schluessel
    // fuer das naechste Verlassen (D2).
    else if (!overlay) noteShownEntry();
  });
});
