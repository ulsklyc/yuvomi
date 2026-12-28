/**
 * Modul: Swipe-Zeilen (geteilt)
 * Zweck: Wischgesten auf Listenzeilen - die Geste selbst, das Reveal-Panel
 *        darunter und der einmalige Nudge-Hinweis.
 * Abhängigkeiten: utils/tactile.ts (vibrate), utils/motion-tokens.ts, utils/sheet-drag.ts (Tempo)
 *
 * WARUM GETEILT (Redesign Runde 4, C-2): dieselbe Gestenlogik stand zweimal
 * fast wortgleich in `pages/tasks.js` und `pages/shopping.js` - inklusive der
 * Schwellwerte, der Dämpfung jenseits der Schwelle, der Scroll-Erkennung und
 * des Haptik-Impulses. Zwei Kopien heissen zwei Orte, an denen eine Korrektur
 * vergessen werden kann; die Ausnahme für den Sortiergriff (#678) stand
 * folgerichtig auch nur in einer davon.
 *
 * Das CSS-Vokabular (`.swipe-row`, `.swipe-reveal`, der Chevron-Hint) liegt
 * seit jeher geteilt in layout.css - nur der JS-Teil fehlte.
 */

import { vibrate } from '/utils/tactile.ts';
import { durationToken } from '/utils/motion-tokens.ts';
import { releaseVelocity, SHEET_FLICK_PX_PER_MS } from '/utils/sheet-drag.ts';
import { t } from '/i18n.js';
import { showToast } from '/utils/toast-show.ts';

type SwipeSide = {
  reveal: string;
  flyOut?: boolean;
  run: (row: HTMLElement) => unknown;
};
type SwipeRowOptions = {
  card?: string;
  ignore?: string | null;
  leading?: SwipeSide | null;
  trailing?: SwipeSide | null;
  sidesSwapped?: boolean;
};
type SwipeRowCollection = { forEach(callback: (row: HTMLElement) => void): void };
type SwipeRowHost = { querySelectorAll(selector: string): unknown } | null | undefined;
type RevealTemplate = {
  parentElement?: unknown;
  content?: unknown;
  replaceWith?(node: unknown): void;
};
type RevealHost = {
  querySelectorAll?(selector: string): Iterable<RevealTemplate>;
} | null | undefined;
type HintRow = {
  classList: { add(...tokens: string[]): void; remove(...tokens: string[]): void };
  addEventListener(type: 'animationend', listener: (ev: Event) => void, options?: { once?: boolean }): void;
  querySelectorAll?(selector: string): Iterable<RevealTemplate>;
};
type HintContainer = { querySelector(selector: string): HintRow | null };

export const SWIPE_THRESHOLD = 80;   // px - Mindestweg für Aktion
export const SWIPE_MAX_VERT  = 12;   // px - vertikaler Toleranzbereich
export const SWIPE_LOCK_VERT = 30;   // px - ab diesem Weg gilt es als Scroll
// Kuerzer ist auch ein schneller Wisch ein Zittern und kein Flick (#1804).
const SWIPE_FLICK_MIN_PX = SWIPE_THRESHOLD / 2;

// Dauer der Rückfeder-Animation in resetCard(); die Konstante hält sie mit dem
// Zeitpunkt zusammen, an dem die Compositor-Ebene wieder freigegeben wird.
// Aus dem Token (--duration-lg), nicht als Zahl: die Inline-Transition unten
// zeigt auf dieselbe Custom Property, der Timer muss dieselbe Dauer kennen.
const SWIPE_RESET_MS = durationToken('--duration-lg', 250);
// Dauer des Auslaufs, wenn die Aktion die Zeile entfernt (--duration-md).
const SWIPE_FLY_MS = durationToken('--duration-md', 200);

const SWIPE_HINT_KEY = 'yuvomi:swipeHintSeen';
const SWIPE_HINT_MAX = 3;
const SWIPE_SWAP_KEY = 'yuvomi:swipeSidesSwapped';
const SWIPE_PRIOR_KEY = 'yuvomi:swipePriorInstall';

/**
 * Hatte dieser Browser die App schon VOR dem Seitentausch?
 *
 * Nur wer die alte Zuordnung kannte, hat etwas umzulernen; einer frischen
 * 2.0.0-Installation „die Seiten wurden getauscht" zu melden, erklärt einen
 * Zustand, den sie nie hatte.
 *
 * Der Beleg ist `swipeHintSeen`: den Zähler schrieb schon 1.x beim Öffnen von
 * Aufgaben und Einkauf. Er taugt aber nur, solange 2.0 ihn noch nicht selbst
 * gesetzt hat - deshalb steht die Frage HIER, beim Laden des Moduls, und nicht
 * im Wisch-Handler: `maybeShowSwipeHint()` schreibt den Zähler beim ersten
 * Render, also Millisekunden später. Die Antwort friert einmalig ein.
 *
 * Wer vor dem Update nie gewischt hat, gilt als neu - richtig so, auch dort
 * gibt es keine Gewohnheit gegen die neue Zuordnung.
 */
function rememberPriorInstall(): void {
  try {
    if (localStorage.getItem(SWIPE_PRIOR_KEY)) return;
    localStorage.setItem(SWIPE_PRIOR_KEY, localStorage.getItem(SWIPE_HINT_KEY) ? '1' : '0');
  } catch { /* Storage gesperrt (Safari privat): dann eben ohne Hinweis */ }
}
rememberPriorInstall();

/**
 * Einmaliger Hinweis, dass die Seiten getauscht wurden - beim ersten
 * ausgeführten Wisch nach dem Update, nicht beim Öffnen einer Seite.
 *
 * Der Merker ist geteilt, der Auslöser nicht: gelernt wird die GESTE, nicht die
 * Liste (derselbe Grund wie beim Nudge-Zähler) - wer in Aufgaben umlernt, hat es
 * im Einkauf schon gelernt, und der Hinweis kommt genau einmal. Auslösen dürfen
 * ihn aber nur die beiden Listen, in denen tatsächlich etwas getauscht hat:
 * Geburtstage und Abos hatten vor 2.0.0 überhaupt keine Geste, dort wäre die
 * Meldung schlicht unwahr.
 *
 * Der Text nennt keine Seite. „Rechts" wäre in `ar` und `fa` falsch, und die
 * Zeile, die der Nutzer gerade gewischt hat, zeigt ihm die neue Zuordnung
 * ohnehin gerade an.
 */
function noticeSwappedSides(): void {
  try {
    if (localStorage.getItem(SWIPE_PRIOR_KEY) !== '1') return;
    if (localStorage.getItem(SWIPE_SWAP_KEY)) return;
    localStorage.setItem(SWIPE_SWAP_KEY, '1');
  } catch { return; }
  showToast(t('common.swipeSidesSwapped'), 'default', 6000);
}

/**
 * Loest das Loslassen die Aktion aus? Weg wie bisher ueber die Schwelle, ODER
 * ein Flick in Wischrichtung (#1804). Ein Flick ZURUECK nimmt die Geste zurueck,
 * auch hinter der Schwelle; wer dabei senkrecht gewandert ist, flickt nicht.
 *
 * @param dx        Weg des Fingers ab dem Aufsetzen
 * @param maxDy     groesste senkrechte Abweichung der Geste
 * @param velocity  Tempo beim Loslassen (px/ms, Vorzeichen wie dx)
 */
function releaseTriggers(dx: number, maxDy: number, velocity: number): boolean {
  const onward = velocity * Math.sign(dx);
  if (onward <= -SHEET_FLICK_PX_PER_MS) return false;
  if (Math.abs(dx) > SWIPE_THRESHOLD) return true;
  return onward > SHEET_FLICK_PX_PER_MS && Math.abs(dx) >= SWIPE_FLICK_MIN_PX && maxDy <= SWIPE_LOCK_VERT;
}

/**
 * Verdrahtet alle `.swipe-row` unterhalb von `listEl`.
 *
 * Eine Geste wird über das PANEL benannt, das sie aufdeckt, nicht über die
 * physische Richtung: `leading` liegt am Zeilenanfang, `trailing` am Zeilenende,
 * und die Karte gibt das jeweils andere Ende frei. Welche Fingerbewegung das
 * ist, entscheidet die Schreibrichtung - in `ar` und `fa` (die App setzt
 * `dir=rtl`) sind Anfang und Ende gespiegelt. Solange die Optionen `left` und
 * `right` hiessen, drehte RTL die Bedeutung mit, ohne dass jemand etwas ändert.
 *
 * Jede Seite ist optional; fehlt sie, läuft ein Wisch dorthin ins Leere und
 * die Karte federt zurück. `run` bekommt die Zeile und darf asynchron sein.
 *
 * @param listEl                     - Container der Zeilen
 * @param opts
 * @param opts.card                       - Selektor der Karte IN der Zeile
 * @param [opts.ignore]                   - Selektor, an dem die Geste einem
 *                                                   anderen Zweck gehört (Sortiergriff)
 * @param [opts.leading]                  - Panel am Zeilenanfang
 * @param opts.leading.reveal             - Selektor des Reveal-Panels
 * @param [opts.leading.flyOut=false]    - Die Aktion nimmt die Zeile weg: die Fläche
 *                                                   läuft zur vollen Breite, statt zurückzufedern
 * @param opts.leading.run
 * @param [opts.trailing]                 - Panel am Zeilenende, gleiche Form
 * @param [opts.sidesSwapped=false]      - Diese Liste hatte vor 2.0.0 schon eine
 *                                                   Geste, und zwar andersherum. Nur sie
 *                                                   darf den Umlern-Hinweis auslösen.
 */
/** The attribute of the <template> that holds a swipe panel's content until the first swipe. */
export const REVEAL_ATTR = 'data-swipe-reveal';

/**
 * DIE AUFDECK-FLAECHEN ENTSTEHEN ERST MIT DER GESTE (Critique R22, D22).
 *
 * Jede Zeile traegt zwei Flaechen mit grossem Zeichen und Wort, gesehen werden
 * sie nur waehrend eines Wischens - am Zeiger nie. Bei 161 Aufgaben waren das
 * 322 Zeichen, die Lucide beim Seitenaufbau einzeln ersetzte. Die Flaeche
 * selbst bleibt im Baum (Lage, Rolle, Farbe, `aria-hidden`); nur ihr Inhalt
 * liegt als `<template>` darin, bis `touchstart` ihn einhaengt. Der Hinweis
 * auf der ersten Zeile (`maybeShowSwipeHint`) haengt ihn ebenso vorher ein.
 *
 * Lit-Zwilling: `deferredReveal()` in utils/swipe-reveal.ts (gleiches Element,
 * gleiches Attribut; test:lit-draw haelt beide gleich).
 *
 * @param html  Zeichen und Wort der Flaeche
 * @returns
 */
export function deferredRevealHtml(html: string): string {
  return `<template ${REVEAL_ATTR}>${html}</template>`;
}

export function expandSwipeReveals(row: RevealHost): void {
  const templates = row?.querySelectorAll?.(`:scope > .swipe-reveal > template[${REVEAL_ATTR}]`) ?? [];
  for (const tpl of templates) {
    const host = tpl.parentElement;
    tpl.replaceWith!(tpl.content);
    window.lucide?.createIcons?.({ el: host });
  }
}

/**
 * Zeilen, die ihre Geste schon haben. Lange Listen zeichnen beim ersten
 * Aufbau nur, was im Bild steht, und den Rest in Happen (utils/row-fill.ts,
 * Critique R22-F F2.1) - die Seite verdrahtet nach jedem Happen erneut, und
 * eine Zeile darf ihre Zuhoerer dabei nur einmal bekommen.
 */
const wiredRows = new WeakSet<HTMLElement>();

/**
 * The options of wireSwipeRows (described above deferredRevealHtml): each side a reveal panel
 * and what a swipe to it runs.
 * @param listEl
 * @param [opts]
 */
export function wireSwipeRows(listEl: SwipeRowHost, {
  card, ignore = null, leading = null, trailing = null, sidesSwapped = false,
}: SwipeRowOptions = {}): void {
  if (!listEl || !card) return;

  const panels = [leading?.reveal, trailing?.reveal].filter(Boolean) as string[];

  // Die Schreibrichtung wird pro Geste gelesen, nicht beim Verdrahten: die
  // Sprache lässt sich ohne Reload wechseln, und die Zeilen bleiben dabei stehen.
  const sideFor = (dx: number) => (document.documentElement.dir === 'rtl'
    ? (dx < 0 ? leading : trailing)
    : (dx < 0 ? trailing : leading));

  (listEl.querySelectorAll('.swipe-row') as SwipeRowCollection).forEach((row) => {
    if (wiredRows.has(row)) return;
    const cardEl = row.querySelector<HTMLElement>(card);
    if (!cardEl) return;
    wiredRows.add(row);

    let startX = 0, startY = 0;
    let dx = 0, maxDy = 0;
    let locked: 'swipe' | 'scroll' | 'aborted' | false = false;       // false = unentschieden
    let thresholdHit = false; // Haptik am Schwellwert nur einmal
    let samples: { y: number; t: number }[] = [];         // { y: Weg, t } fuer releaseVelocity()
    let limits: Record<string, number> = {};          // Aktionsbreite je Panel, einmal pro Geste gemessen
    let rowId: string | undefined;                // der Eintrag, den der Finger angefasst hat
    let running = false;      // der Auslauf laeuft, die Zeile nimmt nichts an

    const sample = (e: TouchEvent | undefined, x: number) => {
      samples.push({ y: x, t: e && e.timeStamp > 0 ? e.timeStamp : performance.now() });
      if (samples.length > 20) samples.shift();
    };

    const revealEl = (sel: string) => (sel ? row.querySelector<HTMLElement>(sel) : null);

    // Compositor-Versprechen: NUR fuer die Dauer einer Beruehrung, und nur auf
    // der beruehrten Zeile. Vorher stand `will-change: transform` als
    // Dauerregel im Stylesheet - im Demo-Seed 26 Einkaufszeilen und 11
    // Aufgabenkarten gleichzeitig, jede mit eigener Ebene samt Speicher
    // (Audit 2026-08-08, P2-1). Gesetzt wird bei `touchstart`, nicht erst bei
    // der ersten Bewegung: sonst faellt die Promotion in den ersten Frame der
    // Geste, also genau dorthin, wo sie stoert.
    let disarmTimer: ReturnType<typeof setTimeout> | null = null;
    function arm(): void {
      clearTimeout(disarmTimer!);
      row.classList.add('swipe-row--armed');
    }
    function disarm(afterMs: number = 0): void {
      clearTimeout(disarmTimer!);
      if (!afterMs) { row.classList.remove('swipe-row--armed'); return; }
      // Die Rueckfeder-Animation laeuft noch; das Versprechen erst danach
      // einloesen, sonst verliert genau die letzte Bewegung ihre Ebene.
      disarmTimer = setTimeout(() => row.classList.remove('swipe-row--armed'), afterMs);
    }

    function resetCard(animate: boolean = true): void {
      cardEl!.style.transition = animate ? 'transform var(--duration-lg) var(--ease-out)' : '';
      cardEl!.style.transform = '';
      row.classList.remove('swipe-row--swiping');
      disarm(animate ? SWIPE_RESET_MS : 0);
      for (const sel of panels) {
        const el = revealEl(sel);
        if (!el) continue;
        el.style.opacity = '0';
        el.classList?.remove('swipe-reveal--run');
      }
    }

    function abort(): void {
      resetCard(locked === 'swipe');
      locked = 'aborted';
    }

    // Die Flaeche geht sofort auf volle Breite - darueber liegt noch die Karte,
    // sichtbar wird sie erst mit deren Ausfahrt. Die Karte bleibt draussen, bis
    // die Zeile zusammengeklappt ist: ein Ruecksprung davor blitzte auf.
    function runOut(side: SwipeSide): void {
      running = true;
      const panel = revealEl(side.reveal);
      if (panel) {
        panel.classList.add('swipe-reveal--run');
        panel.style.opacity = '1';
      }
      cardEl!.style.transition = 'transform var(--duration-md) var(--ease-out)';
      cardEl!.style.transform = `translateX(${dx < 0 ? '-' : ''}110%)`;
      setTimeout(async () => {
        try {
          await side.run(row);
          await Promise.allSettled((row.getAnimations?.() ?? []).map((a: Animation) => a.finished));
        } finally {
          running = false;
          resetCard(false);
        }
      }, SWIPE_FLY_MS);
    }

    row.addEventListener('touchstart', (e: TouchEvent) => {
      if (running) return;
      if (e.touches.length > 1) { abort(); return; }
      // Geste ignorieren, solange ein Modal offen ist.
      if (document.getElementById('shared-modal-overlay')) { locked = 'scroll'; return; }
      // Am Sortiergriff gehört die Geste dem Ziehen (#678). Ohne diese Ausnahme
      // liefe beim Hochziehen einer Zeile das seitliche Wackeln als Wischweg mit
      // und die Karte rutschte unter dem Finger in ihre Aktion.
      if (ignore && (e.target as Element).closest?.(ignore)) { locked = 'scroll'; return; }
      expandSwipeReveals(row);
      cardEl.style.transition = '';
      arm();
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      dx = 0;
      maxDy = 0;
      locked = false;
      thresholdHit = false;
      samples = [];
      limits = {};
      rowId = row.dataset?.swipeId;
      sample(e, 0);
    }, { passive: true });

    // Ein abgebrochener Kontakt (Anruf, Systemgeste) laeuft nicht ueber
    // `touchend`; ohne diesen Zweig bliebe die Ebene stehen, bis die Zeile neu
    // gerendert wird.
    row.addEventListener('touchcancel', () => {
      if (running) return;
      resetCard(false);
      locked = 'aborted';
    }, { passive: true });

    row.addEventListener('touchmove', (e: TouchEvent) => {
      if (running || locked === 'scroll' || locked === 'aborted') return;
      if (e.touches.length > 1) { abort(); return; }
      // Nicht mehr abbrechbar, bevor die Richtung feststeht: die Liste scrollt.
      if (locked === false && e.cancelable === false) { locked = 'scroll'; return; }

      dx = e.touches[0].clientX - startX;
      const dy = Math.abs(e.touches[0].clientY - startY);
      maxDy = Math.max(maxDy, dy);
      sample(e, dx);

      // Scroll-Richtung früh erkennen
      if (locked === false) {
        if (dy > SWIPE_MAX_VERT && Math.abs(dx) < dy) {
          locked = 'scroll';
          resetCard(false);
          return;
        }
        if (Math.abs(dx) > SWIPE_MAX_VERT) locked = 'swipe';
      }
      if (locked !== 'swipe') return;

      // Vertikalen Scroll unterbinden, sobald der Wisch erkannt ist
      if (dy < SWIPE_LOCK_VERT) e.preventDefault();

      // 1:1 bis zur Breite der Aktionsflaeche, erst dahinter gedaempft. Eine
      // Seite ohne Aktion hat keine Breite und bremst ab der Schwelle.
      const shown = sideFor(dx)?.reveal;
      const limit = shown ? (limits[shown] ??= Math.max(revealEl(shown)?.offsetWidth || 0, SWIPE_THRESHOLD)) : SWIPE_THRESHOLD;
      const way = Math.abs(dx);
      cardEl.style.transform = `translateX(${Math.sign(dx) * (way <= limit ? way : limit + (way - limit) * 0.2)}px)`;
      row.classList.add('swipe-row--swiping');

      // Reveal-Panels einblenden (0 → 1 über den Schwellwert)
      const progress = String(Math.min(Math.abs(dx) / SWIPE_THRESHOLD, 1));
      for (const sel of panels) {
        const el = revealEl(sel);
        if (!el) continue;
        el.style.opacity = sel === shown ? progress : '0';
        // Hinter ihrer Breite gibt die Karte mehr frei, als die Flaeche deckt.
        if (sel === shown && way > limit) el.classList.add('swipe-reveal--run');
        else el.classList.remove('swipe-reveal--run');
      }

      if (!thresholdHit && Math.abs(dx) >= SWIPE_THRESHOLD) {
        thresholdHit = true;
        vibrate(15);
      }
    }, { passive: false });

    row.addEventListener('touchend', async (e: TouchEvent) => {
      if (running) return;
      if (locked !== 'swipe') {
        if (locked !== 'aborted') resetCard(false);
        return;
      }
      // Ein Finger bleibt liegen, oder die Liste hat sich unter diesem neu
      // gezeichnet: was losgelassen wird, ist nicht mehr die angefasste Zeile.
      if (e?.touches?.length || row.isConnected === false || row.dataset?.swipeId !== rowId) { abort(); return; }

      // Auch das Loslassen ist eine Probe: wer stillhaelt, hat Tempo 0.
      const lastX = e?.changedTouches?.[0]?.clientX;
      sample(e, lastX === undefined ? dx : lastX - startX);
      const dir = releaseTriggers(dx, maxDy, releaseVelocity(samples)) ? sideFor(dx) : null;
      locked = 'aborted';
      if (!dir) { resetCard(true); return; }

      if (sidesSwapped) noticeSwappedSides();

      const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (dir.flyOut && !still) {
        vibrate(40);
        runOut(dir);
        return;
      }

      resetCard(!dir.flyOut);
      vibrate(dir.flyOut ? 40 : 20);
      await dir.run(row);
    }, { passive: true });
  });
}

/**
 * Nudge-Hinweis auf der ersten Zeile, höchstens SWIPE_HINT_MAX mal insgesamt.
 * Auf Zeigergeräten entfällt er - dort gibt es keine Wischgeste, und die
 * Zeilenaktionen stehen ohnehin sichtbar in der Zeile.
 *
 * Der Zähler ist bewusst app-weit und nicht pro Modul: gelernt wird die GESTE,
 * nicht die Liste.
 *
 * HÖCHSTENS EINMAL JE SEITENBESUCH, und zwar hier und nicht an den Aufrufstellen:
 * alle vier rufenden Module tun das aus einem Neu-Render-Pfad heraus
 * (`updateItemsList`, `bindContent`, `renderList`, `renderTaskList`), der auch an
 * Sortier-, Filter- und Löschvorgängen hängt. Ohne die Sperre verbrauchten drei
 * Filterklicks das Budget, bevor der Nutzer je eine Zeile gesehen hat, und die
 * Nudge-Animation spielte nach jedem Löschen erneut. Eine Regel im geteilten
 * Modul hält das an allen vier Stellen; vier richtig gesetzte Aufrufe wären vier
 * Annahmen, die beim nächsten Umbau wieder wandern.
 *
 * Der Pfad ist der Schlüssel und nicht ein Flag: wer die Seite verlässt und
 * wiederkommt, darf den Hinweis erneut sehen, solange das Budget reicht.
 */
let hintShownForPath: string | null = null;

export function maybeShowSwipeHint(container: HintContainer): void {
  // `matchMedia` statt `innerWidth` (R22, D22): `innerWidth` zwingt ein
  // ausstehendes Layout sofort nach - hier steht der Aufruf mitten im Aufbau
  // einer langen Liste, und das Layout lief danach ein zweites Mal (gemessen
  // 11 ms je Lauf bei 1x CPU). Die Medienabfrage liest nur den Viewport.
  if (window.matchMedia?.('(min-width: 1024px)').matches) return;
  if (hintShownForPath === location.pathname) return;

  // try/catch wie in noticeSwappedSides: bei blockiertem Storage (Safari privat)
  // wirft schon `getItem`, und dieser Aufruf steht mitten im Render-Pfad -
  // in `shopping.js` sogar VOR `updateCheckedActions()`.
  let count = 0;
  try {
    count = parseInt(localStorage.getItem(SWIPE_HINT_KEY) ?? '0', 10) || 0;
  } catch { return; }
  if (count >= SWIPE_HINT_MAX) return;

  const firstRow = container.querySelector('.swipe-row');
  if (!firstRow) return;

  expandSwipeReveals(firstRow);
  firstRow.classList.add('swipe-row--hint');
  firstRow.addEventListener('animationend', () => {
    firstRow.classList.remove('swipe-row--hint');
  }, { once: true });

  hintShownForPath = location.pathname;
  try {
    localStorage.setItem(SWIPE_HINT_KEY, String(count + 1));
  } catch { /* der Hinweis lief, nur das Merken schlug fehl */ }
}
