/**
 * Modul: Seitenwechsel als View Transition
 * Zweck: Der Router tauscht den Seiteninhalt in EINEM Schritt; der Browser
 *        haelt das alte Bild, bis die Zielseite gezeichnet hat, dann schneidet
 *        der Wechsel hart (R22, D1). Das Chrome steht.
 *
 * WARUM (Critique 2026-09-26, P2-1): der Router ersetzte den alten Inhalt
 * sofort und startete den neuen bei `opacity: 0`. Dazwischen stand ein leerer
 * Frame (gemessen nach 38ms: Deckkraft 0,00), danach schwang der Inhalt mit der
 * Glas-Feder 2px ueber sein Ziel, und in der Kueche glitt die angetippte
 * Tab-Leiste mit, weil sie Teil der neuen Seite ist. Apple wechselt Tabs ohne
 * Slide: Navigation, Kopf und Tab-Leisten STEHEN, nur der Inhalt wechselt.
 *
 * WAS STEHT, bekommt einen `view-transition-name` und wird damit aus dem
 * Wurzelbild herausgeloest (Regeln in layout.css, Abschnitt Seiten-Uebergang):
 *   - Seitenleiste und untere Kapsel: per CSS unter `html.page-swapping`, und
 *     NUR fuer die Dauer des Wechsels. Sie zeigen dort nur ihr LEBENDES neues
 *     Bild - die Pille springt im Tausch an ihr Ziel (updateNav in shell/router/nav-update.ts,
 *     R22 D1), ein eingefrorenes altes Bild darueber waere ein Geisterbild.
 *     Dauerhaft darf der Name nicht stehen (Re-Critique 2026-09-28, A1 P1-1):
 *     er macht die Leiste zur Backdrop Root, und der `backdrop-filter` der
 *     Kapsel darin sah nur noch den transparenten Elternknoten - Schrift lief
 *     scharf zwischen den Tab-Labels durch. Guards:
 *     test:motion-computed, test:view-transition-cascade.
 *   - Die Kuechen-Leiste: per CSS (kitchen-tabs.css); sie ist sogar derselbe
 *     Knoten vorher und nachher (utils/kitchen-tabs.ts), ihre Kapsel gleitet
 *     live.
 *   - Der Seitenkopf `.page-toolbar`: HIER per Inline-Stil, und nur der erste
 *     im Inhalt. Ein Name darf je Zustand nur EINMAL vorkommen, sonst verwirft
 *     der Browser die ganze Transition - und manche Seiten tragen einen
 *     zweiten Kopf (`.page-toolbar--in-group` unter der Kuechen-Leiste).
 *     Der Kopf gleitet nicht; beim Seitenwechsel schneidet auch sein Inhalt
 *     (`html.page-cut`, unten), uebergeblendet wird er nur noch beim
 *     Theme-Wechsel.
 *
 * DER SEITENWECHSEL SCHNEIDET (Critique R22, D1): zwischen gleichrangigen
 * Zielen blendet nichts mehr, weder Wurzel noch Kopf (`html.page-cut` in
 * layout.css). Die Transition bleibt, weil sie das alte Bild haelt, bis der
 * erste echte Render steht (`FIRST_RENDER_WAIT_MS`) - das ist der Deckel
 * zwischen altem Inhalt und Skelett. Gerichtet bewegt sich nur der Weg in die
 * Hierarchie und zurueck (swapRegion, utils/content-swap.ts). Unter
 * reduzierter Bewegung derselbe Schnitt.
 *
 * OHNE API (oder im verdeckten Tab) tauscht der Router direkt, ebenfalls ohne
 * Blende - nur ohne gehaltenes altes Bild.
 *
 * KACHEL ZU MODUL (#1803): tippt man in eine Kachel der Uebersicht, teilen ihr
 * Siegel und das Kopf-Siegel des Ziels fuer die Dauer des Wechsels den Namen
 * `module-seal`, und das Siegel reist vom einen Ort zum anderen (`travelSeal`,
 * unten). Der Rest der Seite schneidet wie immer.
 */

const TOOLBAR_NAME = 'page-toolbar';
/** Klasse an <html>, unter der Seitenleiste und Kapsel ihren Namen tragen. */
const SWAPPING_CLASS = 'page-swapping';

/**
 * Klasse an <html> fuer die Dauer eines SEITENwechsels: er schneidet hart
 * (Critique R22, D1, Regeln in layout.css). Eigene Klasse und kein Typ der
 * Transition: der Schnitt soll auch dort gelten, wo der Browser
 * `:active-view-transition-type()` nicht kennt - sonst blendete er dort.
 */
const CUT_CLASS = 'page-cut';

/** So lange nach der Blende wartet ein abgebrochener Tipp noch auf sein `click`. */
const LOST_TAP_WINDOW_MS = 1000;

/**
 * So lange haelt ein Seitenwechsel hoechstens das alte Bild, waehrend die
 * Zielseite ihren ersten echten Inhalt zeichnet (Critique R21, D1).
 *
 * WARUM: der Browser nahm das neue Bild gleich nach dem synchronen Teil von
 * render() auf - und der zeigt das Skelett. Die Blende lief also vom alten
 * Inhalt INS SKELETT, und der echte Inhalt sprang 45-123 ms spaeter (4x CPU:
 * 139-245 ms) mitten in die laufende Blende (gemessen auf allen Hauptzielen,
 * mobil und Laptop, 0 von 6 Wechseln mit Inhalt im neuen Bild). Jetzt wartet
 * der Update-Callback auf den Render der Seite, aber nie laenger als diese
 * Frist: eine langsame Seite blendet danach wie bisher ins Skelett, statt das
 * alte Bild stehen zu lassen. 150 ms liegen unter der Schwelle, ab der ein
 * Tipp ohne Antwort als Haenger gilt - die Kapsel hat ihn da laengst quittiert.
 */
type Waitable = { then?: unknown };
export const FIRST_RENDER_WAIT_MS = 150;

/**
 * Wartet auf `rendered`, hoechstens `ms` lang. Ein Fehler der Seite haelt den
 * Wechsel nicht an - er gehoert dem Router, der denselben Render selbst abwartet.
 * @param rendered  was der Tausch zurueckgab (Promise oder nichts)
 * @param [ms]
 * @returns  null, wenn es nichts abzuwarten gibt
 */
export function awaitFirstRender(rendered: unknown, ms: number = FIRST_RENDER_WAIT_MS): Promise<void> | null {
  if (!rendered || typeof (rendered as Waitable).then !== 'function') return null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    Promise.resolve(rendered as PromiseLike<unknown>).then(() => {}, () => {}),
    new Promise((resolve) => { timer = setTimeout(resolve, ms); }),
  ]).then(() => clearTimeout(timer as ReturnType<typeof setTimeout>));
}

/**
 * WAS LAEUFT, HAELT MIT DEM BILD AN (Critique R21, D1). Solange der
 * Update-Callback auf den Render wartet, zeichnet der Browser nichts - die
 * Zeit der laufenden Animationen lief aber weiter. Die Pille der Kapsel
 * gleitet seit dem Tipp; nach der Wartezeit stand sie gemessen 74px weiter
 * (100 -> 26, ohne Frame dazwischen) und sprang. Angehalten setzt jede
 * Bewegung nach dem Warten dort fort, wo das Bild stand.
 *
 * Nur, was gerade LAEUFT: eine absichtlich pausierte Animation bleibt, wie sie
 * ist, und was waehrend des Wartens entsteht, startet ohnehin erst mit dem
 * naechsten gezeichneten Frame.
 *
 * VERSCHOBEN WIRD DER START, nicht `pause()` und nicht `currentTime` (im
 * Browser gemessen): beide rechnen mit der Zeit der Dokument-Zeitleiste, und
 * die steht waehrend des Wartens - sie rueckt nur mit gezeichneten Frames
 * vor. Ein Anhalten wurde nie wirksam, ein Zuruecksetzen setzte auf denselben
 * Start, und mit dem ersten Frame danach sprang die Zeitleiste um die ganze
 * Wartezeit. Der Start jeder laufenden Animation rueckt deshalb um die
 * gewartete Zeit nach hinten - sie setzt dort fort, wo das alte Bild stand.
 * @param [doc]
 * @param [now]  Uhr (Tests)
 * @returns setzt die gehaltenen Animationen an ihrer Stelle fort
 */
type AnimationState = {
  playState: string;
  startTime: number;
  pending?: boolean;
};
type AnimationHost = {
  getAnimations?: () => unknown[];
  timeline?: { currentTime?: unknown } | null;
} | null;
export function holdRunningAnimations(doc: AnimationHost = typeof document !== 'undefined' ? document : null, now: () => number = () => performance.now()): () => void {
  let held: AnimationState[] = [];
  let since = 0;
  try {
    held = (doc?.getAnimations?.() ?? []).filter((anim) => (anim as AnimationState).playState === 'running') as AnimationState[];
    // Auch eine eben gestartete, deren Start noch aussteht (die Kuechen-Kapsel
    // gleitet seit dem Tipp, 10 ms vor dem Wechsel): ihr Start loeste erst
    // nach dem Warten auf, und zwar rueckwirkend auf den letzten gezeichneten
    // Frame - gemessen stand sie im ersten Frame danach 33 ms weit (16 -> 64px).
    // Ihr Start wird hier auf diesen Frame festgelegt, also auf denselben Wert,
    // und ruckt dann wie jeder andere nach.
    const frame = doc?.timeline?.currentTime;
    if (Number.isFinite(frame)) {
      for (const anim of held) {
        if (anim.startTime == null && anim.pending) anim.startTime = frame as number;
      }
    }
    since = now();
  } catch {
    held = [];
  }
  return () => {
    const lost = held.length ? now() - since : 0;
    for (const anim of held) {
      try {
        // Ersetzt oder abgebrochen ('idle', pausiert) bleibt, wie es ist.
        if (lost > 0 && anim.playState === 'running' && Number.isFinite(anim.startTime)) {
          anim.startTime += lost;
        }
      } catch { /* inzwischen abgebrochen */ }
    }
    held = [];
  };
}

/** Klasse an <html> fuer die Dauer eines Theme-Wechsels (kein Chrome-Name). */
const THEME_CLASS = 'theme-swapping';

/**
 * `html.page-swapping` GEHOERT ALLEN, DIE SIE GERADE BRAUCHEN (Review #2049,
 * Runde 2). Seitenwechsel (swapPage) und Regionswechsel (swapRegion in
 * utils/content-swap.ts) setzen dieselbe Klasse. Ein Tipp in die Navigation
 * waehrend eines Regionswechsels bricht diesen ab und startet einen
 * Seitenwechsel - und das spaete Aufraeumen des Regionswechsels nahm dem
 * laufenden Seitenwechsel die Klasse wieder weg: Navigation, Seitenleiste und
 * FAB verloren mitten im Wechsel ihre Namen und blendeten mit der Wurzel.
 * Jetzt zaehlt jedes Dokument seine Halter, und die Klasse faellt erst mit
 * dem letzten. Beide Wechsel gehen ueber diese eine Stelle.
 */
const _swappingHolds = new WeakMap<Element, number>();

/**
 * Setzt `html.page-swapping` und gibt die Freigabe dieses Halters zurueck.
 * Eine zweite Freigabe desselben Halters tut nichts.
 * @param [html]
 * @returns
 */
export function holdPageSwapping(html: Element | null | undefined = typeof document !== 'undefined' ? document.documentElement : null): () => void {
  if (!html?.classList) return () => {};
  _swappingHolds.set(html, (_swappingHolds.get(html) ?? 0) + 1);
  html.classList.add(SWAPPING_CLASS);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (_swappingHolds.get(html) ?? 1) - 1;
    if (left > 0) {
      _swappingHolds.set(html, left);
      return;
    }
    _swappingHolds.delete(html);
    html.classList.remove(SWAPPING_CLASS);
  };
}

/** Pfad, von dem der laufende Seitenwechsel kommt - null beim Kaltstart. */
let _from: string | null = null;
/** Zaehlt die Wechsel; nur der juengste raeumt den Kopfnamen ab. */
let _generation = 0;

/**
 * Woher die gerade gerenderte Seite kam. Fuer Bauteile, die ueber den Wechsel
 * hinweg stehen bleiben wollen (die Kuechen-Leiste gleitet nur, wenn man aus
 * der Kueche kommt).
 * @returns
 */
export function navigationFrom(): string | null {
  return _from;
}

/**
 * Ob der Browser den Wechsel als View Transition zeigen kann. Reduzierte
 * Bewegung ist KEIN Ausschluss: die Transition ist eine Blende (layout.css
 * haelt dort ihre Gruppen still).
 * @returns
 */
export function canViewTransition(): boolean {
  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function') return false;
  // Verdeckt ueberspringt der Browser ohnehin (InvalidStateError); die Abfrage
  // spart nur die Ausnahme.
  if (document.visibilityState === 'hidden') return false;
  return true;
}

/** Ob der Browser Typen an einer Transition kennt (`:active-view-transition-type()`). */
function supportsTransitionTypes(): boolean {
  try {
    return typeof CSS !== 'undefined' && CSS.supports('selector(:active-view-transition-type(a))');
  } catch {
    return false;
  }
}

type TransitionToolbar = { style: { viewTransitionName?: string } };
type TransitionContent = {
  querySelector?: (selector: string) => TransitionToolbar | null;
} | null;
type SwapPageOptions = {
  content?: TransitionContent;
  from?: string | null;
  animate?: boolean;
  whenSettled?: (() => unknown) | null;
  settle?: (() => void) | null;
  types?: string[];
  seal?: HTMLElement | null;
};

function nameToolbar(root: TransitionContent | null | undefined): TransitionToolbar | null {
  const toolbar = root?.querySelector?.('.page-toolbar') ?? null;
  if (toolbar) toolbar.style.viewTransitionName = TOOLBAR_NAME;
  return toolbar;
}

const SEAL_NAME = 'module-seal';
/** Klasse an <html>, solange BEIDE Enden stehen: nur dann bewegt sich etwas (shell.css). */
const TRAVEL_CLASS = 'seal-travel';

/** Das angetippte Siegel und wohin der Tipp ging, bis der Router tauscht. */
let _offer: { seal: HTMLElement; path: string } | null = null;

function dropSealOffer(): void {
  _offer = null;
}

/**
 * Merkt das Siegel der angetippten Kachel fuer den naechsten Seitenwechsel vor.
 * Jede weitere Eingabe verwirft es: wer waehrend des Ladens woanders hintippt,
 * will etwas anderes.
 */
export function offerSealTravel(seal: HTMLElement, path: string): void {
  _offer = { seal, path };
  document.addEventListener('pointerdown', dropSealOffer, { capture: true, once: true });
  document.addEventListener('keydown', dropSealOffer, { capture: true, once: true });
}

/**
 * Loest das Angebot ein - einmal, und nur fuer das angetippte Ziel. Eine
 * Umleitung (Modul abgeschaltet) oder eine neu gezeichnete Kachel: nichts.
 */
export function takeSealTravel(path: string): HTMLElement | null {
  const offer = _offer;
  _offer = null;
  return offer && offer.path === path && offer.seal.isConnected ? offer.seal : null;
}

/** Der Kasten eines Siegels, wenn es ganz im Bild steht; sonst null. */
function onScreen(seal: HTMLElement | null | undefined): DOMRect | null {
  const box = seal?.getBoundingClientRect?.();
  if (!box?.width || !box.height) return null;
  return box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth ? box : null;
}

type SealTravel = { depart: () => void; arrive: () => void; end: () => void };

/** Die laufende Reise; der naechste Wechsel raeumt sie ab, BEVOR er sein altes Bild nimmt. */
let _travel: SealTravel | null = null;

/**
 * Die Reise eines Siegels in den Seitenkopf. Der Name hat immer hoechstens
 * EINEN Traeger: erst die Kachel, nach `depart` niemand, nach `arrive` das
 * Kopf-Siegel. Gemessen wird selbst, weil die Gruppe des Browsers Breite und
 * Hoehe animierte; hier bewegen sich nur `translate` und `scale`.
 * @returns null, wenn nichts reisen soll (reduzierte Bewegung, Siegel nicht im Bild)
 */
function travelSeal(seal: HTMLElement | null, content: TransitionContent | null | undefined): SealTravel | null {
  if (!seal || matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const from = onScreen(seal);
  if (!from) return null;
  const root = document.documentElement;
  let bearer: HTMLElement | null = seal;
  seal.style.viewTransitionName = SEAL_NAME;
  const depart = () => {
    if (bearer) bearer.style.viewTransitionName = '';
    bearer = null;
  };
  return {
    depart,
    arrive() {
      // Ein Dialog ueber der neuen Seite: das Siegel floege darueber.
      if (document.querySelector('dialog[open], .modal-overlay')) return;
      const head = content?.querySelector?.('.module-seal--head') as HTMLElement | null | undefined;
      const to = onScreen(head);
      if (!head || !to) return;
      head.style.viewTransitionName = SEAL_NAME;
      bearer = head;
      root.style.setProperty('--seal-travel-x', `${from.left - to.left}px`);
      root.style.setProperty('--seal-travel-y', `${from.top - to.top}px`);
      root.style.setProperty('--seal-travel-scale', String(from.width / to.width));
      root.classList.add(TRAVEL_CLASS);
    },
    end() {
      depart();
      root.classList.remove(TRAVEL_CLASS);
      for (const prop of ['x', 'y', 'scale']) root.style.removeProperty(`--seal-travel-${prop}`);
    },
  };
}

/**
 * Fuehrt den Inhaltstausch aus - als View Transition, wenn moeglich.
 *
 * `update` laeuft in beiden Faellen genau einmal und synchron zu Ende, bevor
 * das zurueckgegebene Promise aufloest; Fehler daraus kommen dort an.
 *
 * DAS NEUE BILD ZEIGT DEN INHALT, NICHT DAS SKELETT (Critique R21, D1). Gibt
 * `update` ein Promise zurueck (der Router: den Render der Seite), wartet die
 * Transition im Callback darauf - hoechstens FIRST_RENDER_WAIT_MS lang, so
 * lange steht das alte Bild. Der Kopf bekommt seinen Namen erst danach: eine
 * Seite, die ihn mit den Daten neu baut, haette sonst den Namen am alten
 * Knoten stehen lassen (zwei Traeger verwerfen die ganze Transition).
 *
 * @param update  tauscht den Inhalt (synchroner
 *   Teil des Renders) und gibt auf Wunsch zurueck, worauf das neue Bild wartet
 * @param opts
 * @param opts.content  der Scrollport, dessen Inhalt getauscht wird
 * @param opts.from    Pfad vor dem Wechsel
 * @param opts.animate  false beim Kaltstart
 * @param [opts.whenSettled] wann die App einen nachgereichten
 *   Tipp annimmt (der Router: wenn seine Navigation durch ist - vorher verwirft
 *   er jede weitere)
 * @param [opts.settle] bringt, was gerade AUSFAEHRT, an sein Ende,
 *   bevor der Browser das alte Bild aufnimmt (siehe unten)
 * @param [opts.seal] Siegel der angetippten Kachel (takeSealTravel)
 * @param [opts.types] Typen der Transition (`:active-view-transition-type()`
 *   in layout.css); ohne Unterstuetzung laeuft der Wechsel ohne sie
 * @returns
 */
export async function swapPage(update: () => void | Promise<unknown>, { content, from = null, animate = true, whenSettled = null, settle = null, types = [], seal = null }: SwapPageOptions = {}): Promise<{ transition: boolean; finished: Promise<void> }> {
  _from = from;

  if (!animate || !canViewTransition()) {
    update();
    return { transition: false, finished: Promise.resolve() };
  }

  // KEIN HALB AUSGEFAHRENES BLATT IM ALTEN BILD (Re-Critique 2026-10-17, P1).
  // Der Tipp auf ein Ziel im Mehr-Blatt schliesst es, und es faehrt
  // `--sheet-out` lang aus - der Seitenwechsel startet mitten darin. Das alte
  // Bild ist ein Standbild: das Blatt stand darin mit der Deckkraft des
  // Augenblicks (gemessen 0,31-0,60) eingefroren ueber der neuen Seite und
  // blendete erst mit der Wurzel aus, 100 ms bei 1x, 400 ms bei 4x CPU. Was
  // bis hierher ausgefahren ist, hat seine Bewegung gehabt; der Rest faellt in
  // diesen Frame, und das alte Bild zeigt nur noch die Seite.
  settle?.();

  const generation = ++_generation;
  // VOR startViewTransition: der Browser nimmt das alte Bild gleich danach auf,
  // und ohne Namen blendete die Leiste dort mit der Wurzel.
  const releaseSwapping = holdPageSwapping();
  document.documentElement?.classList?.add(CUT_CLASS);
  let oldToolbar = nameToolbar(content);
  let newToolbar: TransitionToolbar | null = null;
  _travel?.end();
  const travel = _travel = travelSeal(seal, content);
  const callback = async () => {
    // Der alte Kopf faellt mit dem Tausch ohnehin aus dem Dokument; der Name
    // geht trotzdem vorher weg, falls eine Seite ihren Kopf wiederverwendet.
    // Danach laesst ihn dieser Rueckruf los: haelt etwas den Rueckruf (der
    // Stapel einer Ausnahme, R20), hielte er sonst den ganzen alten Baum.
    if (oldToolbar) oldToolbar.style.viewTransitionName = '';
    oldToolbar = null;
    travel?.depart();
    // Das alte Bild ist aufgenommen; ab hier zeichnet der Browser bis zum Ende
    // dieses Rueckrufs nichts. Was laeuft (die Pille seit dem Tipp), haelt an.
    const resume = holdRunningAnimations(document);
    try {
      const rendered = update();
      // D1: das alte Bild steht, bis die Seite gezeichnet hat - hoechstens
      // FIRST_RENDER_WAIT_MS. Erst danach traegt der Kopf seinen Namen.
      await awaitFirstRender(rendered);
      newToolbar = nameToolbar(content);
      // Ein ueberholter Wechsel benennt nichts mehr.
      if (generation === _generation) travel?.arrive();
    } finally {
      resume();
    }
  };
  const transition = document.startViewTransition(types.length && supportsTransitionTypes()
    ? { update: callback, types }
    : callback);
  // `ready` lehnt ab, wenn der Browser die Transition verwirft (doppelter
  // Name, verdeckter Tab) - das ist kein Fehler des Wechsels, der Tausch
  // selbst laeuft trotzdem.
  transition.ready.catch(() => {});
  // Ein Tipp beendet die Blende. Solange eine Wurzel-Transition laeuft, trifft
  // Chromium jeden Zeiger nur auf <html> - `::view-transition { pointer-events:
  // none }` aendert daran nichts (gemessen 2026-09-27: Seitenleisten-Tipps 30
  // und 110ms nach dem Wechsel verpufften alle). Jeder weitere Tipp erreicht
  // danach die neue Seite, statt bis zum Ende der Blende ins Leere zu gehen.
  //
  // DER TIPP, DER ABBRICHT, WIRD NACHGEREICHT (Critique R19). Er hatte sein
  // Ziel schon als <html> getroffen; sein `click` landet deshalb ebenfalls auf
  // <html> (gemeinsamer Vorfahr von Druck und Loslassen) und ging verloren -
  // gemessen etwa jeder achte Tipp in schneller Folge, fast immer einer in die
  // Navigation, die ueber dem Wechsel steht. Gemerkt wird die Stelle des
  // Drucks; kommt sein `click` auf <html> an, wird er dort angehalten und nach
  // dem Ende der Blende an das Element gereicht, das an dieser Stelle steht.
  // Fand der `click` sein Ziel selbst, passiert nichts; ein Wischen erzeugt
  // keinen `click` und damit auch nichts Nachgereichtes.
  // Das Dokument dieses Wechsels: die Zuhoerer leben laenger als der Aufruf.
  const doc = document;
  const html = doc.documentElement;
  let lostTap: { x: number; y: number } | null = null;
  const skipOnTap = (event: PointerEvent) => {
    transition.skipTransition();
    if (event && html && event.target === html && (event.button ?? 0) === 0 && event.isPrimary !== false) {
      lostTap = { x: event.clientX, y: event.clientY };
    }
  };
  const replayLostTap = (event: MouseEvent) => {
    const tap = lostTap;
    lostTap = null;
    doc.removeEventListener?.('click', replayLostTap, { capture: true });
    if (!tap || event?.target !== html) return;
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    finished.then(() => whenSettled?.()).then(() => {
      const target = doc.elementFromPoint?.(tap.x, tap.y);
      if (target && target !== html && target !== doc.body) (target as HTMLElement).click?.();
    });
  };
  doc.addEventListener?.('pointerdown', skipOnTap, { capture: true, once: true });
  doc.addEventListener?.('click', replayLostTap, { capture: true });
  const finished = transition.finished
    .catch(() => {})
    .finally(() => {
      doc.removeEventListener?.('pointerdown', skipOnTap, { capture: true });
      // Ein Tipp ohne `click` (gewischt, lange gehalten) laesst nichts haengen:
      // der Zuhoerer wartet noch einen Augenblick auf das Loslassen, dann geht er.
      setTimeout(() => {
        lostTap = null;
        doc.removeEventListener?.('click', replayLostTap, { capture: true });
      }, LOST_TAP_WINDOW_MS);
      // Erst jetzt ist die Leiste keine Backdrop Root mehr - das Glas blurrt.
      // Die Klasse faellt aber erst mit ihrem letzten Halter: ein juengerer
      // Seiten- oder Regionswechsel haelt sie weiter (holdPageSwapping).
      releaseSwapping();
      // Temporaer: ein stehengebliebener Name kollidierte beim naechsten
      // Wechsel mit einem zweiten Kopf derselben Seite. Nur der juengste
      // Wechsel raeumt auf: verwirft ein zweiter Tipp diese Transition, loest
      // `finished` auf, bevor der zweite sein altes Bild aufnimmt - und derselbe
      // Kopf-Knoten traegt dann schon dessen Namen.
      if (generation !== _generation) return;
      travel?.end();
      document.documentElement?.classList?.remove(CUT_CLASS);
      if (newToolbar) newToolbar.style.viewTransitionName = '';
    });
  // Wirft, wenn `update` wirft - der Router faengt es in seinem catch.
  await transition.updateCallbackDone;
  return { transition: true, finished };
}


/**
 * Fuehrt einen GEWAEHLTEN Theme-Wechsel aus - als Blende ueber die Wurzel, wo
 * der Browser sie kann (Critique R18: hell <-> dunkel schlug in einem Frame um,
 * jede Flaeche einzeln).
 *
 * Kein Name, kein Chrome, das steht: das ganze Dokument blendet vom alten ins
 * neue Bild, in der Dauer der Seitenblende (`::view-transition-*(root)` in
 * layout.css). `page-swapping` bleibt aus - die Leisten wechseln ihre Farbe
 * mit und duerfen nicht als lebendes Bild ueber einem alten Grund stehen.
 *
 * NUR FUER DIE WAHL IN DEN EINSTELLUNGEN. Der Nachtwechsel des Wandmodus
 * (utils/wall-mode.ts) schaltet ohne Blende: dort schaut niemand hin, und eine
 * Blende an einem Wandtablett ist eine Bewegung ohne Anlass.
 *
 * `update` laeuft genau einmal. Ohne API und im verdeckten Tab synchron (ein
 * Fehler daraus kommt beim Aufrufer an), sonst im Callback der Transition -
 * auch unter reduzierter Bewegung: ein Farbwechsel als Blende ist dort die
 * gewollte Alternative zum harten Umschlag, nicht eine Bewegung.
 *
 * @param update  setzt das Theme
 * @returns aufgeloest, wenn die Blende durch ist
 */
export function swapTheme(update: () => void): Promise<void> {
  if (!canViewTransition()) {
    update();
    return Promise.resolve();
  }
  const root = document.documentElement;
  root?.classList.add(THEME_CLASS);
  const transition = document.startViewTransition(update);
  transition.ready?.catch?.(() => {});
  return Promise.resolve(transition.finished)
    .catch(() => {})
    .finally(() => root?.classList.remove(THEME_CLASS));
}
