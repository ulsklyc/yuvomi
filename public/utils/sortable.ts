/**
 * Modul: Sortable-Wrapper (Drag-and-Drop-Reihenfolge)
 * Zweck: Projektweit einheitliche Kapselung von SortableJS (vendored unter
 *        /vendor/sortablejs/) für Drag-Handle-basiertes, touch-sicheres Umsortieren.
 * Abhängigkeiten: /vendor/sortablejs/sortable.esm.min.js (lazy), /utils/tactile.ts, /utils/motion-tokens.ts
 *
 * Drag ist NIE der einzige Weg: jede Liste, die diesen Wrapper nutzt, muss
 * daneben einen tastaturbedienbaren Reorder-Pfad (z. B. Auf/Ab-Buttons)
 * behalten, der denselben Persistenz-Handler aufruft.
 */
import { vibrate } from './tactile.ts';
import { durationToken, easingToken } from './motion-tokens.ts';

type SortableInstance = { destroy: () => void };
type SortableGroup = string | { name?: string; pull?: boolean | string | string[]; put?: boolean | string | string[] };
type SortableStartEvent = { item: HTMLElement };
type SortableDragEvent = {
  item: HTMLElement;
  from: HTMLElement | null;
  to: HTMLElement | null;
  oldIndex: number;
  newIndex: number;
};
type SortableOptions = {
  handle?: string;
  draggable?: string;
  filter?: string;
  group?: SortableGroup;
  sort?: boolean;
  onEnd?: (evt: SortableDragEvent) => unknown;
  rendererOwned?: boolean;
};
type SortableCreateOptions = {
  handle?: string;
  draggable?: string;
  filter?: string;
  preventOnFilter?: boolean;
  group?: SortableGroup;
  sort?: boolean;
  animation?: number;
  easing?: string;
  delay?: number;
  delayOnTouchOnly?: boolean;
  touchStartThreshold?: number;
  forceFallback?: boolean;
  ghostClass?: string;
  chosenClass?: string;
  dragClass?: string;
  onStart?: (evt: SortableStartEvent) => void;
  onEnd?: (evt: SortableDragEvent) => void;
};
type SortableConstructor = {
  active?: boolean;
  create: (listEl: object, options: SortableCreateOptions) => SortableInstance;
};
type SortableList = { isConnected?: boolean };
type SortableSetOptions = {
  create?: (listEl: SortableList | null, opts: SortableOptions) => unknown;
};
type RestorableList = {
  children: Iterable<unknown>;
  appendChild(node: unknown): unknown;
};

let sortablePromise: Promise<SortableConstructor> | null = null;
let SortableCtor: SortableConstructor | null = null;
function loadSortable(): Promise<SortableConstructor> {
  if (!sortablePromise) {
    sortablePromise = import('/vendor/sortablejs/sortable.esm.min.js')
      .then((mod) => { SortableCtor = mod.default; return mod.default; })
      .catch((err) => {
        // Fehlgeschlagenen Import nicht dauerhaft cachen: sonst liefert jeder
        // spätere Aufruf dieselbe abgelehnte Promise und der globale
        // unhandledrejection-Handler (shell/router/global-events.ts) zeigt bei jedem Render einen
        // Fehler-Toast. Zurücksetzen erlaubt einen erneuten Versuch.
        sortablePromise = null;
        throw err;
      });
  }
  return sortablePromise;
}

/**
 * Ob gerade irgendeine Sortable-Instanz aktiv gezogen wird. Liest das statische
 * SortableJS-Flag der (falls schon geladenen) Bibliothek — synchron, ohne den
 * lazy Import zu erzwingen (vor dem ersten makeSortable() gibt es keinen Drag).
 * @returns
 */
export function isDragActive(): boolean {
  return !!(SortableCtor && SortableCtor.active);
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Aktiviert Drag-and-Drop-Sortierung für die Kinder von `listEl`.
 * Lädt SortableJS lazy nach; ohne `listEl` oder `onEnd` passiert nichts.
 *
 * @param listEl - Container, dessen Kind-Elemente sortierbar werden
 * @param opts
 * @param opts.handle - CSS-Selektor des Drag-Handles innerhalb jeder Zeile
 * @param [opts.draggable] - CSS-Selektor der tatsächlich sortierbaren Zeilen
 *        (z. B. wenn eine Add-Zeile im selben Container mitgerendert wird)
 * @param [opts.filter] - CSS-Selektor dessen, was NICHT gezogen werden
 *        darf, obwohl es zu `draggable` passt: ganze Zeilen (z. B. bereits
 *        abgehakte) ebenso wie einzelne Bedienelemente INNERHALB einer Zeile
 *        (z. B. ein Knopf, der beim langen Druck sonst die Zeile aufnähme)
 * @param [opts.group] - Verbund mehrerer Listen, zwischen denen
 *        gezogen werden darf (SortableJS-`group`). Ohne Angabe bleibt jede Liste
 *        für sich - der Normalfall, denn ein Zug in eine fremde Liste ist meist
 *        ein Kategoriewechsel und keine Umsortierung.
 * @param [opts.sort=true] - Ob INNERHALB einer Liste umsortiert werden
 *        darf. `false` zusammen mit `group`: die Liste ist ein Fach, kein Rang -
 *        wer keine Reihenfolge speichert, darf auch keine anbieten, sonst steht
 *        die verschobene Zeile da, bis irgendetwas anderes neu zeichnet.
 * @param opts.onEnd - Callback nach Drop;
 *        bekommt das rohe SortableJS-Event (item, from, to, oldIndex, newIndex, ...)
 * @param [opts.rendererOwned=false] - Die Zeilen gehoeren einem
 *        Renderer (lit-html `repeat()`), nicht SortableJS: siehe unten.
 * @returns die Sortable-Instanz (zum späteren `.destroy()`) oder null
 */
/**
 * DAS ZIEHBILD IST DECKEND (Critique R23, N3). SortableJS schreibt dem
 * mitgefuehrten Klon im Fallback-Modus `opacity: 0.8` als Inline-Stil - neben
 * dem Platz an der Zielstelle stand die Zeile damit zweimal halb da. Der Klon
 * entsteht erst bei der ersten Bewegung; bis er da ist, sieht ein Bild je Frame
 * nach (hoechstens ein paar), dann nie wieder.
 */
function liftDragImage(frames: number = 30): void {
  if (typeof requestAnimationFrame !== 'function' || typeof document === 'undefined') return;
  const tick = (left: number) => {
    const clone = document.querySelector<HTMLElement>('.sortable-drag');
    if (clone) { clone.style.opacity = ''; return; }
    if (left > 0) requestAnimationFrame(() => tick(left - 1));
  };
  requestAnimationFrame(() => tick(frames));
}

/*
 * ZEILEN EINES RENDERERS GEHEN ZURUECK, BEVOR DER ZUG GEMELDET WIRD
 * (`rendererOwned`, Phase 3 P2). SortableJS verschiebt die gezogene Zeile
 * selbst im DOM. lit-html `repeat()` fuehrt dagegen um jede Zeile zwei
 * Kommentar-Marker und verschiebt Zeilen nur ueber sie; eine Zeile, die
 * SortableJS an den Markern vorbei umhaengt, liegt danach im Bereich einer
 * fremden Zeile, und der naechste Zug nimmt sie mit. Deshalb wird die Zeile
 * vor `onEnd` genau dorthin zurueckgelegt, wo sie beim Aufnehmen stand (vor
 * ihren alten Nachbarknoten), und der Aufrufer zeichnet die neue Reihenfolge
 * aus seinem Zustand - dasselbe Muster wie SortableJS' eigene Vue-Anbindung
 * (vue.draggable.next, `onDragUpdate`: removeNode + insertNodeAt(oldIndex),
 * dann das Modell). Auch ein Zug zurueck auf denselben Platz (kein `onEnd`)
 * legt die Zeile zurueck: SortableJS kann sie auf der anderen Seite eines
 * Markers abgesetzt haben.
 */
export async function makeSortable(listEl: object | null, { handle, draggable, filter, group, sort = true, onEnd, rendererOwned = false }: SortableOptions = {}): Promise<SortableInstance | null> {
  if (!listEl || typeof onEnd !== 'function') return null;
  const Sortable = await loadSortable();
  const reduced = prefersReducedMotion();
  /** Wo die gezogene Zeile beim Aufnehmen stand (nur `rendererOwned`). */
  let home: { parent: Node; next: Node | null } | null = null;
  return Sortable.create(listEl, {
    handle,
    // SortableJS fuellt seinen Standard (draggable: '>*') nur, wenn der
    // Schluessel ganz fehlt (`!(name in options)`) - ein da stehendes, aber
    // undefiniertes `draggable`/`filter` ersetzt den Standard durch nichts,
    // und `closest(target, undefined)` findet nie eine Zeile: Ziehen startet
    // nie (#3325). Ein Aufrufer ohne diese Optionen darf den Schluessel
    // deshalb gar nicht erst mitgeben.
    ...(draggable !== undefined ? { draggable } : {}),
    ...(filter !== undefined ? { filter } : {}),
    // FILTERN HEISST "NICHT ZIEHEN", NICHT "NICHT BEDIENEN". SortableJS ruft mit
    // seinem Standard `preventOnFilter: true` ein preventDefault() auf dem
    // Aufsetz-Ereignis, und auf einem Touchgerät nimmt das dem gefilterten
    // Element auch den Klick - ein Knopf, den man vom Ziehen ausnimmt, wäre
    // damit tot statt geschützt. Der Wrapper verspricht in `filter` nur das
    // eine, also tut er auch nur das eine.
    preventOnFilter: false,
    group,
    sort,
    // Dauer und Kurve aus tokens.css (--duration-sm, --ease-out). Bis R23 die
    // Feder `--ease-glass`: die Nachbarzeilen schossen beim Ausweichen ueber
    // ihr Ziel hinaus und federten zurueck - Bewegung, die nichts mitteilt,
    // unter einer Zeile, die man gerade festhaelt (Critique R23, N3).
    animation: reduced ? 0 : durationToken('--duration-sm', 150),
    easing: easingToken('--ease-out', 'ease-out'),
    delay: 120,
    delayOnTouchOnly: true,
    touchStartThreshold: 5,
    // Statt nativem HTML5-DnD: eigene Maus/Touch-Simulation. Konsistentes
    // Verhalten über Browser/Eingabegeräte hinweg und volle Kontrolle über
    // ghost/chosen/drag-CSS (native DnD überschreibt das Drag-Bild sonst mit
    // einem Browser-eigenen Screenshot-Ghost).
    forceFallback: true,
    ghostClass: 'sortable-ghost',
    chosenClass: 'sortable-chosen',
    dragClass: 'sortable-drag',
    onStart(evt) {
      liftDragImage();
      if (rendererOwned && evt.item.parentNode) home = { parent: evt.item.parentNode, next: evt.item.nextSibling };
    },
    onEnd(evt) {
      if (home) {
        home.parent.insertBefore(evt.item, home.next);
        home = null;
      }
      // ZWISCHEN LISTEN ZAEHLT DER INDEX NICHT. Die Bedingung war
      // `oldIndex === newIndex` und stimmte, solange jede Liste fuer sich blieb:
      // gleicher Platz hiess dann "nichts passiert". Mit `group` (#808:
      // Aufgabenboard) ist Platz 0 in einer Spalte nicht Platz 0 in der
      // naechsten - die oberste Karte von "Offen" nach "Erledigt" haette
      // denselben Index behalten und der Drop waere still verfallen.
      //
      // Fuer jeden bisherigen Aufrufer aendert sich nichts: ohne `group` ist
      // `from === to` immer wahr, und die Bedingung liest sich wie vorher.
      if (evt.from === evt.to && evt.oldIndex === evt.newIndex) return;
      vibrate(15);
      onEnd(evt);
    },
  });
}

/**
 * Die Sortable-Instanzen EINES Dialogs, der sich neu aufbaut (Codex an #2177).
 *
 * Ein Dialog, der bei jedem Schreiben schliesst und mit frischem Stand neu
 * aufgeht (Abo-Verwalter, Schnelllinks), erzeugte je Aufbau neue Instanzen
 * und gab keine frei - SortableJS haelt jede in seiner Registry, samt
 * Listenern am Dokument. `add()` legt eine an und merkt sie sich; `clear()`
 * gibt alle frei und macht jede noch laufende Erzeugung ungueltig: eine
 * Instanz, deren lazy Import erst nach dem Schliessen fertig wird, wird sofort
 * wieder zerstoert statt zu verwaisen. Aufzurufen beim Neuaufbau UND im
 * onClose des Dialogs.
 *
 * @param [opts]
 * @param [opts.create] - Erzeuger (Standard: makeSortable; Tests reichen eine Attrappe)
 * @returns
 */
export function sortableSet({ create = makeSortable }: SortableSetOptions = {}): { add: (listEl: SortableList | null, opts: SortableOptions) => Promise<SortableInstance | null>; clear: () => void; size: () => number } {
  const live = new Set<SortableInstance>();
  let generation = 0;
  return {
    add(listEl, opts) {
      const own = generation;
      return Promise.resolve(create(listEl, opts)).then((instance) => {
        if (!instance) return null;
        if (own !== generation || listEl?.isConnected === false) {
          (instance as SortableInstance).destroy?.();
          return null;
        }
        live.add(instance as SortableInstance);
        return instance as SortableInstance;
      });
    },
    clear() {
      generation += 1;
      for (const instance of live) instance.destroy?.();
      live.clear();
    },
    size: () => live.size,
  };
}

/**
 * Stellt die gespeicherte Reihenfolge einer Liste wieder her, nachdem ein Zug
 * nicht gespeichert werden konnte (Codex an #2177).
 *
 * SortableJS - und ein Tastaturpfad, der die Zeile vorab umhaengt - verschiebt
 * das DOM VOR der Anfrage. Scheitert sie, stuende eine Reihenfolge da, die es
 * nirgends gibt, samt falscher Positionen in Griff-Labels und Menue. Die
 * Zeilen werden in der gespeicherten Folge `ids` neu angehaengt; die Liste
 * darf dafuer nur diese Zeilen fuehren. Der Fokus bleibt, wo er war.
 *
 * @param listEl
 * @param ids  - gespeicherte Reihenfolge
 * @param idOf
 */
export function restoreOrder(listEl: RestorableList | null | undefined, ids: Array<string | number>, idOf: (row: HTMLElement) => string | number | null | undefined): void {
  if (!listEl) return;
  const active = globalThis.document?.activeElement ?? null;
  const rows = new Map([...listEl.children].map((row): [string, unknown] => [String(idOf(row as HTMLElement)), row]));
  for (const id of ids) {
    const row = rows.get(String(id));
    if (row) listEl.appendChild(row);
  }
  if (active && globalThis.document?.activeElement !== active) (active as HTMLElement).focus?.();
}
