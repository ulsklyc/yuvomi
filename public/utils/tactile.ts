/**
 * Answers at the finger: vibration, the acknowledged check, a button that is busy, and the
 * guard against Enter inside an IME composition.
 */

import { durationToken, easingToken, settleAnimation } from './motion-tokens.ts';

/**
 * Gehört dieser Tastendruck einer laufenden IME-Umwandlung (Japanisch,
 * Koreanisch, Chinesisch)? Dann bestätigt Enter das Schriftzeichen und darf
 * weder absenden noch einen Vorschlag übernehmen. `keyCode 229` fängt Safari,
 * das das bestätigende Enter schon mit `isComposing: false` meldet (WebKit-Bug
 * 165004).
 */
export function isImeComposing(event: { isComposing?: boolean; keyCode?: number } | null | undefined): boolean {
  return Boolean(event?.isComposing || event?.keyCode === 229);
}

/**
 * Vibrationsmuster abspielen, wenn die API verfügbar ist und
 * keine reduzierte Bewegung gewünscht wird.
 *
 * @param pattern - ms oder [an, aus, an, ...]-Array
 */
export function vibrate(pattern: number | number[]): void {
  if (!navigator.vibrate) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  navigator.vibrate(pattern);
}

/** Haken -> laufende Quittung: ein zweiter Tipp bricht die erste ab. */
const checkPops = new WeakMap<Element, Animation>();

/**
 * Die Quittung eines Hakens - ausgeloest vom HANDLER, am beruehrten Element,
 * genau einmal (Critique R18, Bewegung).
 *
 * WARUM NICHT MEHR PER CSS: die Quittung hing als `animation: check-pop` an
 * den Zustandsklassen (`.item-check--checked`, `.task-status-btn--done` ...).
 * Eine Animation an einer Zustandsklasse startet, sobald ein Knoten MIT der
 * Klasse entsteht - also bei jedem Neuzeichnen. Gemessen im Einkauf: beim
 * Anlegen, beim Loeschen und beim Aufklappen einer Gruppe zuckten alle laengst
 * abgehakten Haken. Dieselbe Fehlerklasse wie #467 (Zustandszeichen), dort je
 * Stelle mit einer Gegenregel geflickt. Jetzt traegt die Klasse nur noch das
 * Aussehen; `test:motion` verbietet eine Animation an einer Zustandsklasse.
 *
 * EIN UEBERSCHWINGER. Die alte Kurve hatte fuenf Stuetzpunkte und vier
 * Richtungswechsel in 200ms (1 - 0,8 - 1,3 - 0,95 - 1): ein Zittern. Jetzt
 * Ruhe - Ausschlag - Ruhe. Abhaken schwingt ueber, Zuruecknehmen gibt nach und
 * ist kuerzer - auch der Rueckweg bekommt seine Antwort.
 *
 * DER WETTLAUF MIT DEM NEUZEICHNEN (Critique 2026-08-28, P0): wer nach dem
 * Tipp die Liste neu baut, ersetzt den Haken, bevor die Quittung einen Frame
 * bekommt (gemessen: 0 von 6 sichtbar). Deshalb das Promise: der Aufrufer
 * startet sie VOR seinem Roundtrip und wartet danach auf beides - sie kostet
 * keine Zeit, solange das Netz langsamer ist als sie. Es loest per Timer auf,
 * nicht per Ereignis: im verdeckten Tab und an einem abgehaengten Knoten kommt
 * `finish` nicht verlaesslich, und der Aufrufer bliebe haengen.
 *
 * Reduzierte Bewegung: nichts - der Farbwechsel des Zustands traegt die
 * Rueckmeldung allein (Audit F-07).
 *
 * @param el              der beruehrte Haken
 * @param opts.checked  true: abgehakt, false: zurueckgenommen
 * @returns aufgeloest, wenn die Quittung ausgespielt ist
 */
export function acknowledgeCheck(el: Element | null | undefined, { checked = true }: { checked?: boolean } = {}): Promise<void> {
  if (!el || typeof el.animate !== 'function') return Promise.resolve();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return Promise.resolve();
  const previous = checkPops.get(el);
  if (previous) {
    try { previous.cancel(); } catch { /* schon beendet */ }
  }
  const duration = checked ? durationToken('--duration-md', 200) : durationToken('--duration-sm', 150);
  const anim = el.animate([
    { transform: 'scale(1)' },
    { transform: `scale(${checked ? 1.16 : 0.9})`, offset: 0.4 },
    { transform: 'scale(1)' },
  ], { duration, easing: easingToken('--ease-out', 'ease-out') });
  checkPops.set(el, anim);
  return settleAnimation(anim, duration);
}

/**
 * Führt eine asynchrone Aktion aus und markiert das auslösende Control derweil
 * als beschäftigt: `disabled` gegen Doppelauslösung, `aria-busy` für Screenreader,
 * optional eine Lade-Klasse.
 *
 * Der eigentliche Zweck ist das `finally`: `disabled` entzieht dem fokussierten
 * Element den Fokus (er fällt auf <body>), und ohne Rückgabe landet die Tastatur
 * nach jeder Aktion wieder am Seitenanfang. Der Fokus wird nur zurückgegeben,
 * wenn das Control ihn vorher hatte und noch im Dokument hängt - nach einem
 * Re-Render ist es abgehängt und ein focus() ginge ins Leere.
 *
 * @param control - Button, Checkbox, Select …
 * @param task - Die auszuführende Aktion
 * @param opts.loadingClass - Klasse während der Aktion, z. B. 'btn--loading'
 * @returns Rückgabewert von task
 */
export async function withBusy<T>(control: HTMLElement & { disabled?: boolean }, task: () => T | Promise<T>, { loadingClass = null }: { loadingClass?: string | null } = {}): Promise<T> {
  const hadFocus = document.activeElement === control;
  if (loadingClass) control.classList.add(loadingClass);
  control.setAttribute('aria-busy', 'true');
  control.disabled = true;
  try {
    return await task();
  } finally {
    control.disabled = false;
    control.removeAttribute('aria-busy');
    if (loadingClass) control.classList.remove(loadingClass);
    if (hadFocus && control.isConnected && document.activeElement !== control) {
      control.focus({ preventScroll: true });
    }
  }
}
