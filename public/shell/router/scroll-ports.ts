import { routerState, shellState } from './state.ts';
import { isCurrentAddress } from '/utils/router-navigate.ts';
import { navigate } from '/shell/navigation.ts';
import { adoptEntryKey, rememberScrollPosition, captureScrollPorts, entryKeyOf, portPositionsFor, scrollPositionFor } from '/utils/scroll-restore.ts';
import { updateNav } from './ports.ts';

/**
 * Loest auf, sobald keine Navigation mehr laeuft - hoechstens nach 2 s, damit
 * ein haengender Seitenaufbau nichts festhaelt. Fuer den nachgereichten Tipp
 * aus utils/view-transition.ts.
 */
export function navigationIdle() {
  const until = Date.now() + 2000;
  return new Promise<void>((resolve) => {
    const check = () => (!routerState.isNavigating || Date.now() > until ? resolve() : setTimeout(check, 16));
    check();
  });
}

/**
 * Der zuletzt senkrecht gescrollte Port im Inhalt - in den gedeckelten Modulen
 * (Kalender, Budget) scrollt nicht `#main-content`, sondern ihr eigener Port.
 * Als WeakRef: ein abgehaengter Port der Vorseite bleibt nicht im Speicher.
 */
let _lastContentPort: WeakRef<Element> | null = null;
// NUR DER KNOTEN, KEINE MESSUNG (Critique R24 G3-Quer-P2-2): `scrollTop` hier
// zu lesen verlangte je Scroll-Ereignis ein aktuelles Layout - nach jedem
// Klassenwechsel eines anderen Lauschers (Kapsel minimiert, Kopf faltet) als
// erzwungenes Layout gemessen (`router.js:onscroll` 40 ms im Vorrat, 4x CPU).
// Ob der Port oben steht, fragt scrollPageToTop() erst beim Tipp.
document.addEventListener('scroll', (e) => {
  const port = e.target;
  if (!(port instanceof Element) || port === _lastContentPort?.deref?.()) return;
  if (port.closest('#main-content')) {
    _lastContentPort = typeof WeakRef === 'function' ? new WeakRef(port) : null;
  }
}, { capture: true, passive: true });

/**
 * Tipp auf den aktiven Tab: die Seite gleitet nach oben (reduzierte Bewegung:
 * springt). Der Inhalt bleibt, wie er ist - Filter, Auswahl, Aufklapper.
 */
function scrollPageToTop() {
  const main = document.getElementById('main-content');
  if (!main) return;
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  const port = _lastContentPort?.deref?.();
  for (const el of new Set([main, port])) {
    if (el?.isConnected && main.contains(el) && el.scrollTop > 0) el.scrollTo({ top: 0, behavior });
  }
}

// Der aktive Tab fuehrt nur nach oben, wie in einer iOS-Leiste (R20): kein
// Neuaufbau, kein zweiter Eintrag.
export const navLinkActions = {
  isOpen: (target: string) => isCurrentAddress(target, location),
  toTop: () => {
    window._closeMoreSheet?.({ restoreFocus: false });
    scrollPageToTop();
  },
  navigate: (target: string) => navigate(target),
};

/**
 * DER RUECKWEG KENNT DEN EINTRAG UND DIE INNEREN PORTS (Critique R22, D2).
 *
 * `_shownEntryKey` ist der Schluessel des History-Eintrags, dessen Seite
 * gerade steht - gesetzt, sobald eine Navigation ihren Eintrag geschrieben
 * hat (der `updateNav`-Aufruf in navigate() kommt in beiden Wegen danach,
 * voll und weich). Beim Verlassen gilt er: nach einem Zurueck zeigt
 * `history.state` schon auf das ZIEL, der verlassene Eintrag ist nur noch
 * hier bekannt. `_pendingPortTargets` traegt die Port-Staende vom
 * Scrollziel in navigate() zu renderPage(), das sie nach dem Render setzt.
 */
let _shownEntryKey: string | null = null;

export function noteShownEntry() {
  _shownEntryKey = adoptEntryKey(history, location.pathname);
}

/** updateNav() fuer navigate(): erst den Eintrag festhalten, der jetzt steht. */
export function updateNavForEntry(section: string, opts?: { instant?: boolean }) {
  noteShownEntry();
  updateNav(section, opts);
}

export function rememberLeavingPage(path: string, top: number) {
  const main = document.getElementById('main-content');
  rememberScrollPosition(_shownEntryKey ?? path, top, captureScrollPorts(main));
}

export function scrollTargetFor(path: string, { restore = false }: { restore?: boolean } = {}) {
  const key = restore ? (entryKeyOf(history.state) ?? path) : path;
  shellState._pendingPortTargets = portPositionsFor(key, { restore });
  return scrollPositionFor(key, { restore });
}

/**
 * DER GRUND, MIT DEM EINE SEITE ABGEBROCHEN WIRD - EINMAL ERZEUGT (R20).
 * `abort()` ohne Grund baut bei jedem Aufruf eine neue `AbortError`-Ausnahme,
 * und deren Stapel haelt die Funktionen fest, die gerade liefen - den
 * Seitentausch samt `oldToolbar` und damit den ganzen alten Baum. Weil Module
 * ihr letztes Signal in einer Variablen tragen (`pageSignal`), blieb so die
 * Aufgabenliste mit 200 Zeilen nach dem Verlassen im Speicher (Heap-Snapshot,
 * Re-Critique 2026-10-17 a6 P3). Derselbe Name `AbortError`: wer `err.name`
 * prueft oder ein `fetch` damit abbricht, sieht keinen Unterschied.
 */
export const PAGE_LEFT = new DOMException('The page was left.', 'AbortError');
const SHEET_SETTLE_WINDOW_MS = 1000;

export function settleClosingOverlays() {
  if (performance.now() - shellState._sheetClosingSince > SHEET_SETTLE_WINDOW_MS) return;
  document.querySelectorAll('.more-sheet, .more-backdrop').forEach((el) => {
    el.getAnimations?.().forEach((anim) => anim.finish());
  });
}
