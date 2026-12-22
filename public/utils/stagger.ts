/**
 * Staggered entrance of a list's rows, once per host, and icons drawn in the order they come
 * into sight.
 */

import { durationToken, easingToken } from './motion-tokens.ts';

type DrawIconsOptions = { rowSelector: string; rowsNow?: number; chunk?: number };
type StaggerOptions = { host?: Element | null; delay?: number; duration?: number; max?: number };

/**
 * Listen, deren erster Aufbau schon eingeblendet hat (Critique 2026-09-26, A3 P1-4).
 *
 * DAS EINBLENDEN GEHOERT ZUM ERSTEN AUFBAU, NICHT ZU JEDEM NEUZEICHNEN. Die
 * Aufgabenliste rief stagger() bei jedem renderTaskList() - nach dem Abhaken,
 * jedem Filterwechsel, jedem Tastendruck in der Suche. Die abgehakte Zeile
 * verschwand ohne Austritt, und der ganze Rest fuhr von 8px unten neu ein: die
 * Liste behauptete, neu geladen zu sein, obwohl sich eine Zeile geaendert hatte.
 *
 * Der Merker haengt am TRAEGER der Liste (`host`), nicht an den Zeilen: die
 * sind nach jedem Neuzeichnen neue Knoten, der Traeger ueberlebt es. Baut der
 * Router die Seite neu, ist auch der Traeger neu - und die Liste blendet beim
 * naechsten Besuch wieder ein. Eine WeakSet haelt keinen abgehaengten Traeger am
 * Leben.
 */
const staggeredHosts = new WeakSet<Element>();

/** Der tiefste gemeinsame Vorfahr - nur der Rueckfall, wenn kein `host` kommt. */
function commonHost(els: Element[]): Element | null {
  let host = els[0]?.parentElement ?? null;
  while (host && !els.every((el) => host!.contains?.(el))) host = host.parentElement;
  return host;
}

/**
 * DIE ZEICHEN EINER LANGEN LISTE KOMMEN IN SICHT-REIHENFOLGE (R20 Aufgaben,
 * seit R22 geteilt mit dem Einkauf, D22). Jede Zeile traegt Lucide-Platzhalter;
 * `createIcons` ueber die ganze Liste ersetzte bei 260 Zeilen rund tausend im
 * Frame des Wechsels. Was nicht in einer Zeile steht (Gruppenkoepfe,
 * Leerzustand) und die ersten `rowsNow` Zeilen bekommen ihre Zeichen sofort,
 * der Rest danach in Happen je Task, sodass ein Tipp dazwischen drankommt.
 * JE ZEILE, NICHT JE GRUPPE: eine Gruppe mit 120 Aufgaben war vorher ein
 * einziger Happen im Frame des Wechsels. Ein neueres Zeichnen derselben Liste
 * bricht den Rest ab; was nicht mehr im Dokument haengt, bleibt liegen.
 *
 * @param opts.rowSelector  Selektor einer Zeile
 * @param opts.rowsNow so viele Zeilen sofort - mehr stehen auf keinem Bildschirm
 * @param opts.chunk  so viele Zeichen je Nachlauf-Task
 */
const iconRuns = new WeakMap<Element, number>();

export function drawIconsInSightOrder(listEl: Element | null | undefined, { rowSelector, rowsNow = 30, chunk = 120 }: DrawIconsOptions = {} as DrawIconsOptions): void {
  if (!window.lucide || !listEl) return;
  const run = (iconRuns.get(listEl) ?? 0) + 1;
  iconRuns.set(listEl, run);
  const later = new Set([...listEl.querySelectorAll(rowSelector)].slice(rowsNow));
  const rest: Element[] = [];
  for (const node of listEl.querySelectorAll('i[data-lucide]')) {
    if (later.size && later.has(node.closest(rowSelector)!)) rest.push(node);
    else window.lucide.createIcons({ el: node });
  }
  const next = () => {
    if (iconRuns.get(listEl) !== run) return;
    for (const node of rest.splice(0, chunk)) if (node.isConnected) window.lucide.createIcons({ el: node });
    if (rest.length) setTimeout(next, 0);
  };
  if (rest.length) setTimeout(next, 0);
}

/** So viele Zeilen blenden beim ersten Aufbau ein - mehr passen auf keinen Bildschirm. */
export const STAGGER_ROWS = 24;

/**
 * Gestaffeltes Einblenden einer NodeList oder eines Arrays von Elementen -
 * EINMAL je Listentraeger (siehe `staggeredHosts`).
 * Maximal MAX_STAGGER Elemente werden verzögert, der Rest sofort eingeblendet.
 *
 * `host` ist der Traeger, der das Neuzeichnen ueberlebt (`#task-list`, nicht
 * die Gruppen darin). Ohne ihn gilt der gemeinsame Vorfahr der Zeilen - der ist
 * bei gruppierten Listen aber oft selbst neu, deshalb uebergibt jeder Aufrufer
 * ihn ausdruecklich (test:ux-utils prueft das).
 *
 * Ein Aufruf ohne Zeilen verbraucht den Merker nicht: das Skelett oder der
 * Leerzustand ist nicht der erste Aufbau der Liste.
 *
 * @param opts.host - Traeger der Liste, der das Neuzeichnen ueberlebt
 * @param opts.delay - ms zwischen jedem Element
 * @param opts.duration - ms pro Element, Standard `--duration-md`
 * @param opts.max - Maximale Anzahl gestaffelter Elemente
 */
export function stagger(elements: Iterable<Element> | ArrayLike<Element> | null | undefined, { host = null, delay = 30, duration = durationToken('--duration-md', 200), max = 5 }: StaggerOptions = {}): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const els = Array.from(elements ?? []);
  if (!els.length) return;
  const root = host ?? commonHost(els);
  if (root) {
    if (staggeredHosts.has(root)) return;
    staggeredHosts.add(root);
  }
  // NICHT UNTER DER SEITENBLENDE (Critique R18). Solange der Router die Seite
  // als View Transition ueberblendet (`html.page-swapping`,
  // utils/view-transition.ts), IST die Blende das Einblenden dieses Aufbaus -
  // gemessen liefen beide uebereinander: die Zeilen fuhren von 8px unten ein,
  // waehrend die Seite noch blendete. Der Merker oben ist verbraucht, ein
  // spaeteres Neuzeichnen holt es nicht nach.
  if (typeof document !== 'undefined' && document.documentElement?.classList?.contains('page-swapping')) return;
  // WEB ANIMATIONS STATT TIMER-KETTE (Critique R19). Vorher setzte stagger
  // `opacity`/`transform`/`transition` inline und raeumte sie mit zwei
  // setTimeout je Zeile wieder ab - unter Last (4x CPU) kamen die Timer zu
  // spaet, und jede Zeile stand bis dahin mit einem Inline-Wert da, der ihre
  // Zustandsregeln schlug (#1230). Jetzt traegt eine Animation je Zeile den
  // Versatz als `delay`; `fill: 'backwards'` haelt sie vor ihrem Einsatz
  // unsichtbar, und nach dem Ende gilt ohne Aufraeumen wieder das Stylesheet.
  // Ohne `animate` (alter Browser, Node-Test ohne Stub) erscheint die Zeile
  // einfach - das ist der Endzustand. NUR der Startpunkt steht da (`offset: 0`):
  // das Ziel ist der Wert des Stylesheets, also auch das 0.45 einer
  // abgehakten Einkaufszeile, nicht ein fest verdrahtetes 1.
  const easing = easingToken('--ease-out', 'ease-out');
  // NUR DER ANFANG DER LISTE (R20): ab der `max`-ten Zeile stehen alle auf
  // derselben Verzoegerung, und bei 200 Aufgaben liefen 200 Animationen, von
  // denen 180 unter der Falz niemand sieht. STAGGER_ROWS deckt einen hohen
  // Bildschirm; der Rest steht sofort da.
  els.slice(0, STAGGER_ROWS).forEach((el, i) => {
    if (typeof el?.animate !== 'function') return;
    el.animate([{ opacity: 0, transform: 'translateY(8px)', offset: 0 }], {
      duration, delay: i < max ? i * delay : max * delay, easing, fill: 'backwards',
    });
  });
}
