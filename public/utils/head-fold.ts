/**
 * When a header of the capped architecture folds: only on a scroll the user drives, by position
 * for a large title, by direction for a tool row (fold row).
 */

/** Attribut am Port, dessen Scrollen den Kopf NICHT faltet - das Modul tut es per Ereignis. */
export const HEAD_COLLAPSE_ATTR = 'data-head-collapse';

/** Gesten, die einen Scroll als den des Nutzers ausweisen. */
export const GESTURES = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

/** Die letzte Messung des Kopfes; `update` in collapsing-header.ts schreibt sie. */
export type HeadMetrics = {
  lead: number;
  /** Hoehe einer Faltzeile (siehe `foldRow` in update), ohne ihre Linie. */
  foldH: number;
  /** Hoehe des Kopfs bei der letzten AUSGEKLAPPTEN Messung (siehe onInnerScroll). */
  openH: number;
};

export function createScrollFold({ toolbar, metrics, setCollapsed, isGliding }: {
  toolbar: HTMLElement;
  metrics: HeadMetrics;
  setCollapsed: (on: boolean, states: string[]) => void;
  isGliding: () => boolean;
}): { onGesture: (e: Event) => void; onInnerScroll: (e: Event) => void; forgetGesture: () => void } {
  // NUR EIN SCROLL, DEN DER NUTZER FUEHRT, KLAPPT DEN KOPF EIN (Re-Kritik
  // 2026-09-25, P2). Der Kalender stellt Woche und Tag beim Rendern auf
  // „jetzt" und laesst die Shell nach jedem Ansichtswechsel per
  // synthetischem `scroll` am neuen Port neu urteilen - beides kommt hier als
  // ganz gewoehnliches Scroll-Ereignis an. Gewertet wie ein Nutzer-Scroll,
  // klappte ein Tipp auf „Tag" den Titel ein und zog die Ansichts-Tabs mobil
  // um 45px nach oben; der Finger lag danach auf dem ersten Termin. Ein
  // Scroll-Ereignis sagt nicht, wer es ausgeloest hat - die Geste davor schon.
  // Gemerkt wird deshalb das Ziel der letzten Geste im Modul; als Nutzer-
  // Scroll zaehlt nur, was einen Port bewegt, in dem diese Geste lag. Der Tipp
  // auf einen Tab liegt im Kopf, nicht im Port, und ein neu gerenderter Port
  // enthaelt das alte Ziel nicht mehr. Nachlaufender Schwung (iOS) kommt nach
  // dem Loslassen, aber vom selben Port, und zaehlt weiter mit.
  // Ein Scroll OHNE Geste darf genau eines: die Reserve-Regel unten. Kann der
  // neue Port den eingeklappten Kopf nicht tragen (der Monat scrollt gar
  // nicht), klappt er auf - sonst bliebe er dort eingeklappt, ohne dass ein
  // Scroll ihn je zurueckholt. Alles andere haelt der Kopf ueber den Wechsel.
  let gestureTarget: Node | null = null;
  const onGesture = (e: Event): void => { gestureTarget = e.target as Node | null; };

  // DIE FALTZEILE KOMMT BEIM HOCHSCROLLEN ZURUECK (R22 D15). Bis R21 kam
  // sie erst ganz oben wieder (scrollTop < 8): wer im Einkauf mitten in der
  // Liste die Liste wechseln oder suchen wollte, scrollte bis zum Anfang.
  // Jetzt entscheidet die RICHTUNG - Safaris Werkzeugleiste, Apples
  // `hidesBarsOnSwipe`: 24px abwaerts falten sie, 40px aufwaerts holen sie
  // zurueck. Die Strecke zaehlt ab dem Wendepunkt (`dirAnchor` haelt den
  // tiefsten bzw. hoechsten Stand seit der letzten Entscheidung), damit ein
  // Zittern des Fingers nichts ausloest. Scroll-getrieben (CSS) geht das
  // nicht: eine Zeitleiste kennt die Lage, nicht die Richtung.
  // WAS DER UMBAU SELBST AUSLOEST, ZAEHLT NICHT. Faltet die Zeile, waechst
  // der Port um ihre Hoehe; am Listenende klemmt der Browser dann scrollTop
  // zurueck - ein Scroll „nach oben" ohne Finger, der die Zeile sofort
  // zurueckholte und so pendelte. Aendert sich die Hoehe des Ports oder
  // gleitet der Kopf noch, setzt das nur den Wendepunkt neu.
  // DAS GUMMIBAND IST KEINE RICHTUNG (#2346). Hinter dem Listenende meldet
  // iOS mehr als die Reserve, und das Rueckfedern las sich als Weg nach oben:
  // die Zeile kam zurueck, der Port schrumpfte, das Listenende rutschte hinter
  // die Kapsel, und der naechste Wisch begann von vorn. `foldByDirection`
  // bekommt deshalb den auf die Reserve geklemmten Stand (`onInnerScroll`).
  // Die 65-px-Koepfe der uebrigen Module bleiben bei der Lage-Regel unten.
  const FOLD_DOWN_PX = 24;
  const REVEAL_UP_PX = 40;
  let dirPort: Element | null = null;
  let dirClient = 0;
  let dirAnchor = 0;
  const foldByDirection = (port: Element, top: number): void => {
    const client = port.clientHeight;
    const collapsed = toolbar.classList.contains('is-collapsed');
    // Ein neuer Port beginnt ausgeklappt am Listenanfang: die erste Geste
    // urteilt wie bis R21 nach der Lage (> 24px faltet).
    if (port !== dirPort) {
      dirPort = port;
      dirClient = client;
      dirAnchor = collapsed ? top : 0;
    } else if (client !== dirClient || isGliding()) {
      dirClient = client;
      dirAnchor = top;
      return;
    }
    if (top < 8) {
      setCollapsed(false, ['is-collapsed']);
      dirAnchor = top;
      return;
    }
    if (collapsed) {
      if (dirAnchor - top >= REVEAL_UP_PX) {
        setCollapsed(false, ['is-collapsed']);
        dirAnchor = top;
      } else {
        dirAnchor = Math.max(dirAnchor, top);
      }
      return;
    }
    if (top > 24 && top - dirAnchor >= FOLD_DOWN_PX) {
      setCollapsed(true, ['is-collapsed']);
      dirAnchor = top;
    } else {
      dirAnchor = Math.min(dirAnchor, top);
    }
  };

  // Hysterese, damit der Kopf nicht um seine eigene Schwelle flattert.
  const onInnerScroll = (e: Event): void => {
    const port = e.target;
    if (!(port instanceof Element) || port === toolbar || toolbar.contains(port)) return;
    if (port.closest?.(`[${HEAD_COLLAPSE_ATTR}="module"]`)) return;
    // ERST DIE FRAGEN OHNE LAYOUT (Critique R24 G3-Quer-P2-2, G4-Budget-P3-8).
    // Jede Messung unten verlangt ein aktuelles Layout - und je Scroll-Ereignis
    // hatte ein anderer Lauscher oft gerade eine Klasse gewechselt (Kapsel
    // minimiert, angedockter Titel): gemessen als erzwungenes Layout in
    // `onInnerScroll` (Vorrat 155 ms, Abos 139 ms bei 4x CPU unter Last). Ein
    // Kopf, der nicht falten kann, und ein Scroll ohne Geste an einem
    // ausgeklappten Kopf entscheiden nichts - sie kommen ohne Messung aus.
    const collapsedNow = toolbar.classList.contains('is-collapsed');
    const foldRow = toolbar.classList.contains('page-toolbar--fold-row') && metrics.foldH > 0;
    if (!foldRow && !toolbar.classList.contains('page-toolbar--capped')) return;
    const byUser = Boolean(gestureTarget) && port.contains(gestureTarget);
    if (!byUser && !collapsedNow) return;
    const reserve = port.scrollHeight - port.clientHeight;
    // EIN WAAGERECHTER STREIFEN IST NICHT DER SCROLLPORT DER SEITE. Der
    // Lauscher haengt in der Capture-Phase am Modul-Root und faengt damit auch
    // die Scroll-Ereignisse der Filterreihen und Listen-Tabs ab. Senkrecht
    // haben die keine Reserve, also landete jeder Filterwisch im Ruecksetzer
    // darunter: der Kopf klappte auf, obwohl die Liste gescrollt blieb, und
    // blieb es bis zum naechsten senkrechten Scroll. Wer waagerecht Reserve
    // hat und senkrecht keine, ist nicht gemeint.
    if (reserve <= 0 && port.scrollWidth > port.clientWidth) return;
    // EINKLAPPEN KANN NUR EIN VERMESSENER KOPF. `--capped` setzt `update()`,
    // sobald es eine Lead-Zone gemessen hat; davor ist `lead` 0. Kam ein
    // Scroll-Ereignis vor der ersten Messung an (der Kalender stellt seine
    // Woche beim ersten Render auf „jetzt"), setzte es `is-collapsed` auf einen
    // unvermessenen Kopf - und `update()` misst einen eingeklappten Kopf nie
    // (siehe dort). Der Kopf blieb dann ausgeklappt sichtbar, aber als
    // eingeklappt markiert, ohne Lead-Zone, bis zum Neuladen.
    // Eine Faltzeile (siehe `foldRow` in update) hat keine Lead-Zone, aber
    // eine vermessene Hoehe - sie ist ihre ganze Lead-Zone. Ihre Linie bleibt
    // in beiden Zustaenden: sie ist die Kante des angedockten Kopfes.
    const fold = foldRow;
    const states = fold ? ['is-collapsed'] : ['is-collapsed', 'is-docked'];
    // Nur kollabieren, wenn der Port das Ausklappen danach auch verkraftet -
    // sonst schiebt die zurückkehrende Kopfhöhe den Scroll auf 0, der Kopf
    // klappt wieder aus und beides pendelt gegeneinander.
    // Die Faltzeile misst die Reserve AUSGEKLAPPT: gefaltet ist der Port um
    // ihren negativen Rand laenger und die Reserve um genau so viel kuerzer.
    // Gegen die gefaltete Reserve gemessen, klappte eine knappe Liste (Rezepte
    // mit einem aufgeklappten Rezept: 166px ausgeklappt, 102px gefaltet) beim
    // naechsten Scroll-Ereignis wieder aus - und dann wieder ein. Der
    // berechnete Rand gilt auch mitten in der Bewegung.
    // Dasselbe gilt fuer einen gedeckelten Kopf, der eingeklappt wirklich
    // kuerzer ist (Kalender mobil seit R17: 117 -> 65px): der Port ist dann um
    // die Differenz hoeher und die Reserve um genau so viel kleiner. Gegen die
    // eingeklappte Reserve gemessen, pendelte eine Liste, deren Reserve
    // zwischen Schwelle und Schwelle + Differenz liegt. `openH` ist die Hoehe
    // der letzten ausgeklappten Messung.
    const shorter = !fold && collapsedNow && metrics.openH > 0
      ? Math.max(0, metrics.openH - toolbar.getBoundingClientRect().height)
      : 0;
    // Ausgeklappt traegt die Faltzeile keinen negativen Rand - der Stil wird
    // nur gefragt, wenn sie gefaltet ist (Fokus, Suchbegriff und offenes Menue
    // halten sie dann trotzdem offen, layout.css).
    const unfolded = fold
      ? reserve - (collapsedNow ? Math.min(0, parseFloat(getComputedStyle(toolbar).marginBlockEnd) || 0) : 0)
      : reserve + shorter;
    if (unfolded < (fold ? metrics.foldH : metrics.lead) + 48) {
      setCollapsed(false, states);
      return;
    }
    // Ab hier nur noch der Nutzer (siehe `gestureTarget` oben).
    if (!byUser) return;
    const top = Math.min(port.scrollTop, Math.max(0, reserve));
    if (fold) {
      foldByDirection(port, top);
      return;
    }
    // `was-collapsed`: ab jetzt darf der Titel beim Ausklappen einblenden
    // (layout.css, `page-title-settle-back`) - nicht schon beim Seitenaufbau.
    if (top > 24) setCollapsed(true, states);
    else if (top < 8) setCollapsed(false, states);
  };

  return { onGesture, onInnerScroll, forgetGesture: () => { gestureTarget = null; } };
}
