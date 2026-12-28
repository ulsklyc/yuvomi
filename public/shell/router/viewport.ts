import { shellState } from './state.ts';
import { positionTabIndicator, warmTabGeometry } from './nav-indicator.ts';
import { watchNavCapsuleHeight, bindNavMinimize } from '/utils/nav-minimize.ts';

/** Haelt die Minimier-Logik der Kapsel (bindNavMinimize); jeder Seitenwechsel faehrt sie aus. */
export let navMinimizer: ReturnType<typeof bindNavMinimize> = null;

/* DER INDIKATOR MISST ECHTE RECTS, ALSO MUSS ER JEDE BREITENAENDERUNG SEHEN -
 * und `resize` ist nur EINE ihrer Ursachen.
 *
 * Seit die Nav-Kapsel ihr hinteres Ende fuer den FAB freihaelt (`:has()` in
 * layout.css), aendert sich die Breite aller fuenf Slots, sobald ein FAB
 * erscheint oder verschwindet. Das passiert auch OHNE Navigation: budget.js
 * schaltet `fab.hidden` beim Tabwechsel, split-expenses.js beim Archivfilter.
 * Der Indikator stand danach auf den Koordinaten der alten Slotbreiten, bis
 * irgendwann ein Resize oder ein Routenwechsel kam (Codex-Review zu PR #719).
 *
 * Ein ResizeObserver AN DER KAPSEL statt Aufrufe an den beiden bekannten
 * Stellen: die Ursache ist die Breite, nicht die Liste der Module, die sie
 * gerade aendern. Der dritte Aufrufer waere sonst wieder einer, der es
 * vergisst. */
export function observeNavCapsule() {
  if (typeof ResizeObserver !== 'function') return;
  const items = document.querySelector<HTMLElement>('.nav-bottom__items');
  if (!items || items.dataset.indicatorObserved === '1') return;
  items.dataset.indicatorObserved = '1';
  new ResizeObserver(() => {
    shellState._tabGeomEpoch += 1;
    requestAnimationFrame(() => positionTabIndicator());
  }).observe(items);
  // Die Lage des Ziels steht vor dem Tausch fest (tabGeometry).
  items.addEventListener('pointerdown', warmTabGeometry, { capture: true, passive: true });
  // Dieselbe Kapsel, ihre HOEHE: umbrechende Labels machen sie hoeher als
  // --nav-height-mobile, und die Zone darunter muss mitwachsen (Review zu #1475).
  watchNavCapsuleHeight(items);
  // Und sie minimiert sich beim Lesen (iOS-26-Muster, R19): abwaerts flacher
  // und ohne Labels, aufwaerts, oben und am Seitenende wieder ganz. An der
  // JEWEILS aktuellen Kapsel - nach Logout/Login ist es eine neue (Review #2049).
  const nav = items.closest<HTMLElement>('.nav-bottom');
  if (nav) navMinimizer = bindNavMinimize(navMinimizer, nav);
}
observeNavCapsule();

// --------------------------------------------------------
// Virtuelle Tastatur: FAB ausblenden, solange sie offen ist.
// Nur auf Mobilgeräten relevant (< 1024px, siehe layout.css) - Desktop hat
// keine virtuelle Tastatur.
//
// ZWEI BEDINGUNGEN, NICHT EINE (#634): Ein geschrumpfter Viewport allein ist
// kein Beweis für eine Tastatur. Auf iOS schrumpft er auch, wenn die
// Adressleiste ausfährt, und die frühere Fassung schloss allein daraus auf
// „Tastatur offen". Schwerer als der Fehlschluss wog sein Rückweg: der Zustand
// hing an einem einzelnen `resize`, und blieb ein zweites aus, war die
// Primäraktion des Moduls dauerhaft weg - dieselbe Falle wie beim
// Scroll-Retract, den #634 entfernt hat. Der FAB ist der einzige Weg zum
// Anlegen (angedockt wird erst ab 1024px), also kostet ein
// Falsch-Positiv hier das ganze Modul.
//
// Eine Tastatur ist offen, wenn ein Texteingabefeld den Fokus hat. Das ist
// direkt beobachtbar statt geschätzt, und es hat einen Rückweg, der nicht
// ausbleiben kann: `focusout` feuert immer, und jede Navigation fokussiert
// #main-content, was die Bedingung ebenfalls auflöst. Die Viewport-Messung
// bleibt als zweite Bedingung - sie kann jetzt nur noch dazu führen, dass der
// FAB stehen bleibt, nie mehr dazu, dass er ohne Tastatur verschwindet.
// --------------------------------------------------------

/** Eingabetypen, die keine Tastatur öffnen: eigene Picker oder Knöpfe. */
const NON_TEXT_INPUT_TYPES = new Set([
  'button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden',
  'image', 'month', 'radio', 'range', 'reset', 'submit', 'time', 'week',
]);

function isTextEntry(el: Element | null) {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  return !NON_TEXT_INPUT_TYPES.has((el as HTMLInputElement).type);
}

function syncKeyboardVisible() {
  const focused = isTextEntry(document.activeElement);
  const vv = window.visualViewport;
  // OHNE TIPPFELD NICHTS MESSEN (Critique R24 S12): `innerHeight` verlangt ein
  // aktuelles Layout. Jeder Fokuswechsel im Seitenwechsel (der Tipp auf die
  // Kapsel, das Wegraeumen der alten Seite) lief hier durch und legte die eben
  // eingesetzte Zielseite ein zweites Mal aus - gemessen 23 ms bei 4x CPU in
  // der Rueckkehr zur Uebersicht. Ohne Tippfeld ist die Antwort ohnehin "keine
  // Tastatur"; der Viewport wird erst danach gefragt (Kurzschluss).
  // Ohne visualViewport trägt der Fokus die Entscheidung allein.
  const shrunk = focused && (!vv || vv.height < window.innerHeight * 0.75);
  document.body.classList.toggle('keyboard-visible', focused && shrunk);
}

// `focusout` feuert, bevor der neue Fokus steht - erst danach messen, sonst
// blitzt der FAB beim Sprung von einem Feld zum nächsten kurz auf.
//
// `setTimeout` und nicht `requestAnimationFrame`: rAF ruht in verborgenen Tabs.
// Der Zustand verbirgt die Primäraktion, also darf sein Rückweg nicht an einem
// Ereignis hängen, das ausbleiben kann - dieselbe Regel, an der der
// Scroll-Retract gescheitert ist. Timer werden gedrosselt, aber sie laufen.
let keyboardSyncTimer: ReturnType<typeof setTimeout> | 0 = 0;
function scheduleKeyboardSync() {
  if (keyboardSyncTimer) return;
  keyboardSyncTimer = setTimeout(() => {
    keyboardSyncTimer = 0;
    syncKeyboardVisible();
  }, 0);
}

document.addEventListener('focusin', scheduleKeyboardSync);
document.addEventListener('focusout', scheduleKeyboardSync);
// Die Messung kommt auf iOS erst einige hundert Millisekunden nach dem Fokus -
// ohne diesen Listener bliebe die zweite Bedingung beim Öffnen ungeprüft.
window.visualViewport?.addEventListener('resize', syncKeyboardVisible);

// --------------------------------------------------------
// iOS PWA: Viewport-Zoom bei Tastatur-Erscheinen verhindern.
// iOS Safari/WKWebView zoomt ins Layout wenn ein Formularfeld fokussiert wird
// und stellt den Zoom nach Tastatur-Schliessen im Standalone-Modus nicht
// automatisch zurück → Menüpunkte verschwinden aus dem sichtbaren Bereich.
//
// Fix: maximum-scale=1 während des Focus setzt (verhindert Zoom),
// danach original Wert wiederherstellen (erhält manuelle Zoom-Möglichkeit
// für Barrierefreiheit). Nur auf iOS-Geräten aktiv.
// --------------------------------------------------------
if (/iPhone|iPad|iPod/.test(navigator.userAgent)) {
  const metaViewport = document.querySelector('meta[name="viewport"]');
  if (metaViewport) {
    const originalContent = metaViewport.getAttribute('content')!;
    const noZoomContent = originalContent.replace(/maximum-scale=\d+/, 'maximum-scale=1');

    document.addEventListener('focusin', ({ target }) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((target as Element).tagName)) {
        metaViewport.setAttribute('content', noZoomContent);
      }
    });

    document.addEventListener('focusout', ({ target }) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((target as Element).tagName)) {
        // Kurze Verzögerung: iOS braucht ~150ms um Layout nach Tastatur-
        // Schliessen wiederherzustellen, bevor scale zurückgesetzt wird.
        setTimeout(() => metaViewport.setAttribute('content', originalContent), 150);
      }
    });
  }
}
