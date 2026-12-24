/**
 * Modul: Inhaltswechsel eines Traegers (content-swap)
 * Zweck: DER EINE Uebergang fuer "derselbe Traeger, neuer Inhalt" - Reiter-
 *        wechsel in einem Modul, Monats- und Zeitraum-Blaettern, Bereichs-
 *        wechsel. Der Traeger blendet seinen neuen Inhalt ein, auf Wunsch mit
 *        8px Versatz in Schrittrichtung.
 * Abhaengigkeiten: /utils/motion-tokens.ts (Token-Leser), /utils/view-transition.ts
 *                  (geteilte Marke `html.page-swapping`)
 *
 * WARUM (Critique R16, P2 Bewegung): die App hatte dafuer zwei Einzelstuecke -
 * die Seitenblende des Routers (`swapPage`) und ein `fade-in` am Budget-
 * Reiter - und sonst harte Schnitte: Reiter in Belohnungen, Haushaltshilfe und
 * Schichtplan, der Monatswechsel im Budget, das Blaettern im Kalender am
 * Desktop (per Touch glitt es schon), der Bereichswechsel der Gesundheit.
 *
 * DIE REGELN, EINMAL:
 * - `update()` laeuft IMMER, genau einmal und synchron, bevor irgendetwas
 *   animiert. Der Endzustand haengt an keiner Animation: es gibt kein `fill`,
 *   keinen Inline-Stil und kein rAF - laeuft die Blende nicht (verdeckter Tab,
 *   kein `animate`), steht der neue Inhalt trotzdem fertig da.
 * - Nur `opacity` und `transform`. Die Blende beginnt bei 0,4 statt 0: kein
 *   leerer Frame (dieselbe Zahl wie `period-swipe-in` in layout.css).
 * - Richtung: `direction > 0` heisst "weiter" - der Inhalt kommt von der
 *   Seite, zu der man blaettert (in RTL gespiegelt), derselbe Richtungssinn
 *   wie das Wischen (utils/period-swipe.ts).
 * - Reduzierte Bewegung: kein Versatz, nur eine kurze Blende.
 * - Ein neuer Aufruf am selben Traeger bricht die laufende Blende ab; nichts
 *   sperrt Eingaben, der naechste Tipp trifft schon den neuen Inhalt.
 */
// Relativ importiert (wie utils/sortable.ts): im Browser dieselbe Modul-URL wie
// '/utils/motion-tokens.ts', und die Unit-Tests laden die Datei ohne Loader.
import { durationToken, easingToken } from './motion-tokens.ts';
import { holdPageSwapping, awaitFirstRender, holdRunningAnimations } from './view-transition.ts';

/** Versatz in Schrittrichtung, in px. */
export const SWAP_SHIFT_PX = 8;
/** Start-Deckkraft der Blende - nicht 0, sonst steht ein leerer Frame. */
export const SWAP_FROM_OPACITY = 0.4;

/** Traeger -> laufende Animation. Haelt keinen abgehaengten Traeger am Leben. */
const running = new WeakMap<Element, Animation>();

function reducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
}

function isRtl(host: Element): boolean {
  const own = host.closest?.('[dir]')?.getAttribute('dir');
  const doc = typeof document !== 'undefined' ? document.documentElement?.dir : '';
  return (own || doc) === 'rtl';
}

/**
 * Tauscht den Inhalt eines Traegers und blendet den neuen ein.
 *
 * @param host der Traeger, dessen Inhalt wechselt
 * @param update    tauscht den Inhalt (synchron)
 * @param [opts]
 * @param [opts.direction=0]   > 0 weiter, < 0 zurueck, 0 nur Blende
 * @param [opts.animate=true] false: nur tauschen (erster Aufbau)
 * @returns die gestartete Blende, sonst null
 */
export function swapContent(host: Element | null | undefined, update: (() => unknown) | null, { direction = 0, animate = true }: { direction?: number; animate?: boolean } = {}): Animation | null {
  const previous = host ? running.get(host) : null;
  if (previous) {
    running.delete(host as Element);
    try { previous.cancel(); } catch { /* schon beendet */ }
  }

  if (typeof update === 'function') update();

  if (!host || !animate || typeof host.animate !== 'function') return null;
  // Verdeckt rendert der Browser keine Frames: eine dort gestartete Blende
  // stuende beim Zurueckkehren mitten im Lauf.
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return null;

  const reduced = reducedMotion();
  const step = Math.sign(Number(direction) || 0);
  const from: Keyframe = { opacity: SWAP_FROM_OPACITY };
  const to: Keyframe = { opacity: 1 };
  if (step && !reduced) {
    const shift = step * (isRtl(host) ? -1 : 1) * SWAP_SHIFT_PX;
    from.transform = `translateX(${shift}px)`;
    to.transform = 'none';
  }
  const anim = host.animate([from, to], {
    duration: reduced ? durationToken('--duration-sm', 150) : durationToken('--duration-md', 200),
    easing: easingToken('--ease-out', 'ease-out'),
  });
  running.set(host, anim);
  const release = () => { if (running.get(host) === anim) running.delete(host); };
  anim.finished?.then(release, release);
  return anim;
}

/* --------------------------------------------------------
 * GERICHTETER WECHSEL MIT ALTEM BILD (R19, Critique 2026-10-16)
 *
 * swapContent blendet nur den NEUEN Inhalt ein - das alte Bild ist da schon
 * weg. Fuer einen Ebenen- oder Ansichtswechsel reicht das nicht: der
 * Kalender-Ansichtswechsel war eine reine Blende ohne raeumliche Fortfuehrung,
 * und der Drill-down (Einstellungen, Gesundheit) liess die alte Ebene einfach
 * verschwinden. swapRegion nimmt das alte Bild per View Transition auf:
 *   - vorwaerts (+1) schiebt sich die neue Ebene von der Seite herein, die
 *     alte tritt leicht zurueck und blendet aus;
 *   - zurueck (-1) schiebt sich die alte Ebene zur Seite hinaus, die
 *     vorige kommt von leicht dahinter.
 * Regeln in layout.css (`region-swap`). Navigation, Kapsel und FAB stehen
 * (`html.page-swapping` traegt ihre Namen wie beim Seitenwechsel), der Rest
 * der Seite zeigt nur sein lebendes neues Bild - eine gleitende
 * Segment-Kapsel im Kopf laeuft also weiter, statt als Geist einzufrieren.
 *
 * Reduzierte Bewegung: kein Versatz, die Bilder blenden nur (layout.css).
 * Ohne API, ohne `:active-view-transition-type()`, im verdeckten Tab oder
 * hinter einem offenen Dialog (regionCovered): swapContent mit derselben
 * Richtung (8px, nur der neue Inhalt).
 * -------------------------------------------------------- */

/** Name der Region fuer die Dauer des Wechsels (layout.css). */
export const REGION_NAME = 'region-swap';
/** Name eines ueberblendenden Kopfes - derselbe wie beim Seitenwechsel. */
const FADE_NAME = 'page-toolbar';

/** Ob der Browser den gerichteten Wechsel kann (Typen fuer die Richtung). */
export function canSwapRegion(): boolean {
  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function') return false;
  if (document.visibilityState === 'hidden') return false;
  try {
    return typeof CSS !== 'undefined' && CSS.supports('selector(:active-view-transition-type(a))');
  } catch {
    return false;
  }
}

/**
 * Ob ueber der Region schon ein modaler Dialog liegt.
 *
 * Der Wechsel startet erst, wenn die neuen Daten da sind (Kalender:
 * `reloadForView`). Wer in dieser Zeit schon weitertippt - Ansicht "Tag", dann
 * sofort "Neuer Termin" -, hat den Dialog offen, wenn die Transition beginnt.
 * Sie liefe dann hinter dem Dialog, und solange sie laeuft, trifft Chromium
 * nur <html>: der erste Tipp IM Dialog (Speichern) verpuffte (document-guards,
 * "neue Serie bleibt sichtbar", R19). Hinter einem Dialog gibt es nichts zu
 * zeigen - die Region tauscht dort per swapContent, das keine Eingabe sperrt.
 */
export function regionCovered(): boolean {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false;
  try {
    return Boolean(document.querySelector(':modal'));
  } catch {
    return false; // Engine ohne `:modal` (vor Safari 15.6)
  }
}

/** Typ der Transition je Richtung - die Namen liest layout.css. */
export function regionSwapType(direction: number): string {
  const step = Math.sign(Number(direction) || 0);
  return step > 0 ? 'region-forward' : step < 0 ? 'region-back' : 'region-fade';
}

/**
 * Tauscht den Inhalt einer Region mit gerichtetem Uebergang.
 *
 * `update` laeuft genau einmal; mit View Transition im Callback (also einen
 * Frame spaeter), sonst sofort. Ein Fehler daraus kommt beim Aufrufer an.
 *
 * DIE NEUE EBENE STEHT IM NEUEN BILD (Critique R21, D1 wie swapPage): gibt
 * `update` ein Promise zurueck (die Einstellungen: das Laden des Blatts),
 * wartet der Callback darauf, hoechstens FIRST_RENDER_WAIT_MS. Vorher zeigte
 * das neue Bild das 124px hohe Geruest des Blatts, und die Gruppe schnitt die
 * alte Uebersicht auf diese Hoehe: zwei Zeilen statt vierzehn im ersten Frame.
 *
 * `fade`: ein Kopf ueber der Region, der fuer die Dauer als `page-toolbar`
 * an Ort und Stelle ueberblendet (dieselben Regeln wie beim Seitenwechsel).
 * Ohne ihn zeigt die Wurzel nur ihr lebendes neues Bild - der neue Kopf
 * stand schon im ersten Frame ("< Einstellungen" ueber der alten Liste).
 * Nur fuer einen Kopf ohne gleitende Kapsel: die froere im alten Bild ein.
 *
 * @param host            die Region, deren Inhalt wechselt
 * @param update tauscht den Inhalt
 * @param [opts]
 * @param [opts.direction=0]    > 0 vorwaerts/weiter, < 0 zurueck, 0 Blende
 * @param [opts.fade]     Kopf, der an Ort und Stelle ueberblendet
 * @returns
 */
export async function swapRegion(host: Element | null, update: () => unknown, { direction = 0, fade = null }: { direction?: number; fade?: Element | null } = {}): Promise<{ transition: boolean; finished: Promise<void> }> {
  if (!host || !host.isConnected || !canSwapRegion() || regionCovered()) {
    swapContent(host, update, { direction });
    return { transition: false, finished: Promise.resolve() };
  }
  // `html.page-swapping` teilt sich dieser Wechsel mit swapPage: er haelt sie
  // nur, statt sie zu besitzen (holdPageSwapping, utils/view-transition.ts).
  // Startet waehrenddessen ein Seitenwechsel, nimmt das Ende von diesem ihm
  // die Chrome-Namen nicht mehr weg (Review #2049, Runde 2).
  let releaseSwapping: (() => void) | null = null;
  const fading = fade && fade !== host && fade.isConnected ? fade : null;
  const mark = (on: boolean): void => {
    (host as HTMLElement).style.viewTransitionName = on ? REGION_NAME : '';
    if (fading) (fading as HTMLElement).style.viewTransitionName = on ? FADE_NAME : '';
    if (on) releaseSwapping = holdPageSwapping();
    else releaseSwapping?.();
  };
  mark(true);
  const transition = document.startViewTransition({
    update: async () => {
      // Wie swapPage: waehrend des Wartens zeichnet der Browser nichts, und
      // was laeuft, setzt danach an seiner Stelle fort.
      const resume = holdRunningAnimations(document);
      try {
        await awaitFirstRender(update?.());
      } finally {
        resume();
      }
    },
    types: [regionSwapType(direction)],
  });
  transition.ready.catch(() => {});
  // Ein Tipp beendet den Wechsel: solange er laeuft, trifft Chromium nur <html>
  // (siehe utils/view-transition.ts) - der naechste Tipp erreicht die Seite.
  const skip = () => transition.skipTransition();
  document.addEventListener('pointerdown', skip, { capture: true, once: true });
  const finished = Promise.resolve(transition.finished)
    .catch(() => {})
    .finally(() => {
      document.removeEventListener('pointerdown', skip, { capture: true });
      mark(false);
    });
  await transition.updateCallbackDone;
  return { transition: true, finished };
}
