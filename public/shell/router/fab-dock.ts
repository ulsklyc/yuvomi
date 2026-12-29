import { syncFabName, fabActionLabel } from '/utils/fab.ts';
import { MODULE_ICON, moduleIconEl } from '/nav-icons.ts';
import { wireCollapsingHeader } from '/utils/collapsing-header.ts';
import { currentRoute } from './routes.ts';

/**
 * Den Page-FAB der aktuellen Seite in die App-Shell heben (#634).
 *
 * WARUM AUS DEM SCROLLPORT HERAUS. Der FAB ist `position: fixed`, hing aber im
 * Modul-Root und damit INNERHALB von `.app-content` - dem Container, der auf
 * den meisten Routen scrollt. Auf iOS bekommt ein solcher Scroller einen
 * eigenen Compositor-Layer, und ein fixiertes Kind darin ist dort nicht
 * verlässlich viewport-fest: es wird gegen den gescrollten Inhalt statt gegen
 * den Viewport aufgelöst, wandert beim Laden mit der wachsenden Liste nach
 * unten aus dem Bild und kommt ohne Repaint nicht zurück. Genau das
 * beschreibt der Melder in #634 - erst mittig rechts, dann weg, und zwar in
 * den Modulen, in denen .app-content wirklich scrollt (Aufgaben, Vorrat),
 * während er anderswo nach dem Laden an seinen Platz springt.
 *
 * Dieselbe Falle hatte die Bottom-Nav schon einmal: sie ist deshalb längst
 * `position: relative` und ein Flex-Kind der Shell (Begründung an `.nav-bottom`
 * in layout.css). Der FAB war das letzte fixierte Element im Scrollport.
 *
 * Der Modulakzent geht dabei nicht verloren: die Layer liest ihn aus
 * `--active-module-accent`, das applyModuleAccentForRoute() ohnehin bei jeder
 * Navigation (und bei jedem Theme-Wechsel) auf <html> setzt.
 *
 * Idempotent: Der Aufruf sucht einen FAB im Inhalt und zieht ihn um; ist
 * keiner da, bleibt der bereits umgezogene stehen. Ein DOM-Umzug behält
 * Event-Listener, Referenzen (health/housekeeping/rewards halten ihren FAB)
 * bleiben gültig.
 */
export function adoptPageFab() {
  const layer = document.getElementById('fab-layer');
  if (!layer) return null;
  const fresh = document.querySelector<HTMLElement>('#main-content .page-fab');
  if (fresh && dockFabIntoToolbar(fresh)) return null;
  // Umgezogen wird die GRUPPE, wenn es eine gibt: das Speed-Dial des Dashboards
  // ist ein FAB plus Aktionsliste plus Backdrop, und beide sind fixiert. Zöge
  // nur der Knopf um, bliebe die Mechanik im Scrollport zurück - der halbe
  // Umzug wäre schlimmer als keiner, weil er nach Erledigung aussieht.
  if (fresh) layer.replaceChildren(fresh.closest('.page-fab-group') ?? fresh);
  // DER KOPF KANN NACH DEM FAB KOMMEN: eine Seite, die ihren Kopf erst nach
  // ihren awaits baut, hatte beim ersten Aufruf keinen Slot - der FAB schwebt
  // dann schon in der Ebene, und `#main-content` findet ihn nicht mehr. Die
  // Ebene gehoert der aktuellen Seite (clearPageFab() beim Routenwechsel),
  // also darf der schwebende Knopf hier nachdocken.
  const floating = layer.querySelector<HTMLElement>('.page-fab');
  if (floating && dockFabIntoToolbar(floating)) return null;
  return layer.querySelector<HTMLElement>('.page-fab');
}

/**
 * Auf dem Desktop wird aus dem schwebenden Knopf ein BESCHRIFTETER Knopf in der
 * Werkzeugleiste. Gibt true zurück, wenn er dort gelandet ist.
 *
 * WARUM IN DER SHELL UND NICHT IN DREIZEHN SEITEN: der FAB zieht ohnehin durch
 * genau diese eine Funktion um (#634), und `.page-toolbar__actions` ist der
 * Aktions-Slot, den die Modulköpfe schon teilen. Ein Opt-in, das jedes Modul
 * selbst setzen müsste, fehlt beim vierzehnten.
 *
 * DER SICHTBARE TEXT IST NICHT DAS `aria-label`. Ein aria-label beschreibt
 * eine Handlung („Geburtstag hinzufügen"), ein Toolbar-Knopf benennt seine
 * Sache („Geburtstag") und lässt das Verb dem Plus-Zeichen. Als das Label hier
 * noch aus `aria-label` kam, standen an derselben Stelle drei Schreibweisen
 * nebeneinander - gemessen am 12.08.: „Neue Aufgabe" (150px, handgeschrieben),
 * „Geburtstag hinzufügen" (216px, geerbt) und zweimal gar nichts. Der kurze
 * Text steht deshalb als `data-dock-label` am Knopf, das ausführliche
 * `aria-label` bleibt unangetastet. Doppelt vorgelesen wird nichts: `aria-label`
 * überschreibt den Inhalt für Hilfstechnik ohnehin.
 *
 * Ohne `data-dock-label` dockt der Knopf STUMM NICHT AN, statt auf das
 * aria-label zurückzufallen: ein Rückfall wäre genau der lange Satz, den diese
 * Regel abgeschafft hat, und er fiele niemandem auf. So bleibt der schwebende
 * Knopf stehen - sichtbar falsch statt unsichtbar uneinheitlich. Ein Guard in
 * test:control-cascade hält dazu, dass jeder `.page-fab` das Attribut trägt.
 *
 * ZWEI SACHEN DOCKEN NICHT AN, jede aus ihrem eigenen Grund:
 *   - eine .page-fab-group (das Speed-Dial der Übersicht): sie ist ein Menü,
 *     kein Knopf, und ihre Aktionsliste ist fixiert. Ein halber Umzug wäre
 *     schlimmer als keiner.
 *   - Module ohne Aktions-Slot im Kopf: dort bleibt der schwebende Knopf, bis
 *     ihr Kopf einen bekommt. Lieber ein Modul mit dem alten Weg als eines
 *     ohne Primäraktion.
 */
function dockFabIntoToolbar(fab: HTMLElement) {
  if (!isDesktopViewport()) return false;
  if (fab.closest('.page-fab-group')) return false;
  const main = document.getElementById('main-content');
  const slot = main?.querySelector('.page-toolbar__actions');
  if (!slot) return false;
  const label = fab.dataset.dockLabel;
  if (!label) return false;

  // `.page-fab` BLEIBT am Element. Zwei Module rufen ihre Primäraktion über
  // `document.querySelector('.page-fab').click()` auf (Rezepte, Einkauf); wer
  // die Klasse hier abzöge, machte deren Tastenkürzel und Tab-FAB still tot.
  // Die schwebende Geometrie hebt `.page-fab--docked` in layout.css auf.
  fab.classList.add('btn', 'btn--primary', 'page-fab--docked');
  if (!fab.querySelector('.toolbar-new-btn__label')) {
    const span = document.createElement('span');
    span.className = 'toolbar-new-btn__label';
    span.textContent = label;
    fab.appendChild(span);
  }
  syncFabName(fab);
  slot.appendChild(fab);
  /* DAS TASTENKUERZEL WIRD HIER MITGESETZT, nicht nur beim schwebenden Knopf.
   * `adoptPageFab()` gibt beim Andocken `null` zurueck, damit die
   * Einstiegsanimation des schwebenden FABs nicht mitlaeuft - der Aufrufer
   * ueberspringt damit aber auch `aria-keyshortcuts` und den Titel mit "(n)".
   * Die Auffindbarkeit fiel also ausgerechnet am ZEIGERGERAET weg, wo ein
   * Tastenkuerzel ueberhaupt erst zaehlt (PR-Review #754). Der Chord selbst hat
   * immer funktioniert, die Klasse `.page-fab` bleibt ja am Element. */
  markFabShortcut(fab);
  return true;
}

/** Macht den 'n'-Chord am FAB sichtbar bzw. vorlesbar - schwebend wie angedockt. */
export function markFabShortcut(fab: HTMLElement) {
  fab.setAttribute('aria-keyshortcuts', 'n');
  const fabLabel = fabActionLabel(fab);
  if (fabLabel && !/\(n\)$/.test(fab.getAttribute('title') || '')) {
    fab.setAttribute('title', `${fabLabel} (n)`);
  }
}

/** Spiegelt die Sidebar-Grenze aus layout.css - siehe die Notiz bei updateNav(). */
export function isDesktopViewport() {
  return window.matchMedia('(min-width: 1024px)').matches;
}

/**
 * Nimmt das Andocken zurueck: aus dem Werkzeugleisten-Knopf wird wieder der
 * schwebende FAB in seiner Shell-Ebene.
 */
function undockFabFromToolbar(fab: HTMLElement) {
  const layer = document.getElementById('fab-layer');
  if (!layer) return false;
  fab.classList.remove('btn', 'btn--primary', 'page-fab--docked');
  fab.querySelector('.toolbar-new-btn__label')?.remove();
  syncFabName(fab);
  layer.replaceChildren(fab.closest('.page-fab-group') ?? fab);
  return true;
}

/**
 * DIE ENTSCHEIDUNG UEBERLEBT DIE GRENZE, AUCH OHNE NAVIGATION.
 *
 * `dockFabIntoToolbar()` fragt `isDesktopViewport()` genau einmal je
 * Seitenaufbau. Wer die 1024px-Grenze ohne Routenwechsel ueberquert - ein iPad,
 * das aus der Landschaft ins Hochformat kippt: 1024 -> 768 -, behielt den Knoten
 * in `.page-toolbar__actions`, verlor aber seine Geometrie: `.page-fab--docked`
 * steht ausschliesslich in `@media (min-width: 1024px)`, der Knopf fiel also auf
 * `.page-fab` zurueck (quadratisch, `--fab-size`) und trug den
 * `.toolbar-new-btn__label`-Span darin weiter, fuer den es unterhalb 1024px
 * keine einzige Regel gibt (PR-Review #754).
 *
 * Der Listener haengt EINMAL an der Shell und ruft dieselben zwei Funktionen,
 * die auch der Seitenaufbau ruft - keine zweite Fassung derselben Entscheidung.
 */
export function wireFabDockingBoundary() {
  const query = window.matchMedia?.('(min-width: 1024px)');
  if (!query?.addEventListener) return;
  query.addEventListener('change', () => {
    const docked = document.querySelector<HTMLElement>('#main-content .page-fab--docked');
    if (docked && !isDesktopViewport()) {
      undockFabFromToolbar(docked);
      return;
    }
    if (!docked && isDesktopViewport()) {
      const floating = document.querySelector<HTMLElement>('#fab-layer .page-fab');
      // Der schwebende Knopf haengt in der Shell-Ebene, `dockFabIntoToolbar`
      // sucht ihn aber unter `#main-content` - hier also direkt anbieten.
      if (floating) dockFabIntoToolbar(floating);
    }
  });
}

/**
 * Modulköpfe verdrahten (Redesign Runde 4, C-1).
 *
 * Die Shell macht das, nicht die Module: der Kopf ist die eine Komponente, die
 * alle 17 teilen, und ein Opt-in, das jedes Modul selbst setzen müsste, fehlt
 * beim achtzehnten.
 *
 * ZWEI AUFRUFE PRO RENDER REICHEN NICHT - gemessen: Budget und Kalender bauen
 * ihren Kopf ein zweites Mal, wenn die Daten da sind, und liefern damit eine
 * NEUE Node, die kein Aufrufzeitpunkt mehr erwischt (beide klebten daraufhin
 * unverändert mit voller Höhe, während Aufgaben schon andockte). Deshalb hängt
 * hier ein Beobachter an der Shell statt eines Aufrufs am Render: er sieht
 * jeden Kopf, auch den eines Moduls, das es noch nicht gibt.
 *
 * Der Callback bleibt billig: er fragt nur die HINZUGEFÜGTEN Knoten, nicht bei
 * jeder Mutation den ganzen Teilbaum ab. `wireCollapsingHeader` ist idempotent.
 */
let _toolbarObserverRoot: HTMLElement | null = null;
/**
 * Die Verdrahtung eines Kopfes haelt Beobachter - und einer davon ueberlebt
 * seinen Kopf.
 *
 * `wireCollapsingHeader()` gibt ein `destroy()` zurueck; es wurde hier
 * weggeworfen. Bei Resize- und Mutation-Observer verzeiht das die
 * Speicherbereinigung: sie beobachten nur Knoten aus demselben abgehaengten
 * Teilbaum, der als Ganzes unerreichbar wird. Der IntersectionObserver nicht -
 * seine `root` ist der Scrollport, und der ist ein Vorfahr, den
 * `content.replaceChildren()` NICHT mitnimmt. Ein registrierter Observer an
 * einer lebenden Wurzel haelt sein abgehaengtes Ziel fest, und das waechst mit
 * jeder Navigation.
 *
 * Deshalb merkt sich die Shell die Handles und raeumt sie beim Entfernen des
 * Kopfes ab - im selben Beobachter, der sie anlegt. Ein zweiter Ort waere eine
 * zweite Annahme darueber, wann ein Kopf verschwindet.
 */
const _toolbarHandles = new WeakMap<Element, { destroy: () => void }>();

/**
 * Icon-Fabrik für das Absender-Siegel eines Modulkopfes.
 *
 * ABGELEITET, NICHT ZWEITGESCHRIEBEN: welches Zeichen ein Modul führt, steht in
 * `MODULE_ICON` (nav-icons.js) - ein zweiter Katalog Modul→Icon wäre die Sorte
 * Dublette, die beim achtzehnten Modul auseinanderläuft. Genau das war er auch:
 * bis 2026-08-17 las diese Stelle aus `navItems()`, das Dashboard aus seinem
 * eigenen `widgetIcon()`, und Notizen trug deshalb im Kopf einen Zettel und im
 * Widget eine Stecknadel. Die Farbe braucht gar keine Angabe: das
 * Modul-Stylesheet setzt `--module-accent` auf seinem Root, der Kopf liegt
 * darin, das Siegel erbt.
 *
 * DRITTANBIETER-MODULE BEKOMMEN KEINES, und das ist kein Loch: das Siegel ist
 * Yuvomis eigene Ausweisform. Ein fremdes Modul ist kein Raum dieser Familie,
 * und sein Icon steht in keiner Zeile von MODULE_ICON.
 */
function headSealIcon(mod: string | null | undefined) {
  const name = mod ? MODULE_ICON[mod] : null;
  // Der Kopf haengt das Zeichen nur ein; ein fremder Name zeichnet ein <i> statt eines SVG.
  return name ? () => moduleIconEl(name) as SVGElement : undefined;
}

function wireToolbar(el: HTMLElement) {
  const handle = wireCollapsingHeader(el, { sealIcon: headSealIcon(currentRoute()?.module) });
  // Der erste Handle gewinnt: `wireCollapsingHeader` ist idempotent und liefert
  // beim zweiten Anlauf ein wirkungsloses Paar zurueck. Wer das eintraegt,
  // ueberschreibt genau das `destroy()`, um das es hier geht.
  if (handle && !_toolbarHandles.has(el)) _toolbarHandles.set(el, handle);
}

function unwireToolbar(el: HTMLElement) {
  _toolbarHandles.get(el)?.destroy();
  _toolbarHandles.delete(el);
}

export function wirePageToolbars() {
  const main = document.getElementById('main-content');
  if (!main) return;
  main.querySelectorAll<HTMLElement>('.page-toolbar').forEach(wireToolbar);
  if (_toolbarObserverRoot === main) return;
  _toolbarObserverRoot = main;
  new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches('.page-toolbar')) wireToolbar(node);
        else node.querySelectorAll<HTMLElement>('.page-toolbar').forEach(wireToolbar);
      }
    }
    for (const m of mutations) {
      for (const node of m.removedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches('.page-toolbar')) unwireToolbar(node);
        else node.querySelectorAll<HTMLElement>('.page-toolbar').forEach(unwireToolbar);
      }
    }
  }).observe(main, { childList: true, subtree: true });
}

/** FAB der alten Seite abräumen - zusammen mit deren Inhalt, nicht später. */
export function clearPageFab() {
  document.getElementById('fab-layer')?.replaceChildren();
}

/**
 * DER FAB STEHT UEBER DEN SEITENWECHSEL (Critique R18, Bewegung). Der Knopf ist
 * je Seite ein neuer Knoten - gemessen poppte er deshalb bei JEDEM Tab-Wechsel
 * neu herein (`fab-in`, 4 von 4), und Seiten, die ihn erst nach den Daten
 * anlegen, liessen die FAB-Reserve der Kapsel dazwischen fallen: die Tabs
 * sprangen zweimal um rund 11px.
 *
 * Gefragt wird VOR `clearPageFab()` - danach gibt es den Vorgaenger nicht mehr:
 * `fab-steady` heisst, irgendwo stand ein sichtbarer FAB (schwebend oder im
 * Kopf angedockt). Der naechste faehrt nicht ein, er steht (layout.css). Gilt,
 * bis der naechste Wechsel neu fragt - also auch fuer einen Nachzuegler. Beim
 * Kaltstart steht kein Vorgaenger: die Klasse faellt, der FAB faehrt ein.
 *
 * Die Kapsel muss seit der Re-Kritik 2026-10-17 nichts mehr halten: ihre
 * FAB-Reserve steht immer (layout.css, `.nav-bottom__items`), die frueheren
 * `fab-holding`/`releaseFabHold()` sind entfallen.
 */
export function holdFabAcrossSwap() {
  const root = document.documentElement;
  const floating = document.querySelector('#fab-layer .page-fab:not([hidden])');
  root.classList.toggle('fab-steady', Boolean(floating || document.querySelector('#main-content .page-fab:not([hidden])')));
}

// Fuer eine Seite, die sich SELBST neu aufbaut, ohne dass der Router
// navigiert - die Uebersicht beim Betreten und Verlassen des Wand-Modus, nach
// „erneut versuchen" oder einer Aenderung aus einer Kachel. renderPage()
// laeuft dann nicht, und mit ihm fehlten beide Haelften des FAB-Wechsels
// (#1588):
//   - clearPageFab(): der Knopf des vorigen Aufbaus haengt schon in der
//     Shell-Ebene neben dem Container. Bringt der neue Aufbau keinen mit (die
//     Wand), stand der alte bedienbar auf der Wand, bis die Seite ihn nach
//     ihren Daten selbst raeumte.
//   - adoptPageFab(): bringt er einen mit, blieb der im Scrollport - ohne
//     Glyph (die Icons zeichnet sonst erst updateNav()), und die Tab-Kapsel
//     hielt ihr hinteres Ende nicht mehr frei, weil ihre Reserve an
//     `.fab-layer .page-fab` haengt: die Slots liefen unter den Knopf.
// Aufzurufen direkt nach dem synchronen Teil von render(), wie in renderPage().
export function replaceShellPageFab() {
  clearPageFab();
  const fab = adoptPageFab();
  if (fab) {
    markFabShortcut(fab);
    window.lucide?.createIcons({ el: fab.closest('.page-fab-group') ?? fab });
  }
  return fab;
}
