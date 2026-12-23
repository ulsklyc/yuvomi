/**
 * Modul: Zeitraum-Stepper (period-stepper)
 * Zweck: DER EINE Zeitraum-Kopf der App - Markup und Reset-Regel fuer
 *        Kalender, Essensplan, Budget, Berichte der Haushaltshilfe und den
 *        Vergleich im Schichtplan.
 * Abhaengigkeiten: /utils/html.ts
 *
 * WARUM (Critique 2026-10-05, R16 P1 "Bausteine werden nicht vererbt"):
 * fuenf Module bauten denselben Stepper je selbst - fuenf Markups, vier Kopien
 * der Reset-Regel (`.is-current` + `inert` + Fokus-Uebergabe), und der
 * Schichtplan hatte sie gar nicht: "Heute" stand dort auch in der laufenden
 * Woche. Die Reihenfolge stimmte seit R16 Schritt 2 ueberein, aber nur, weil
 * sie fuenfmal gleich abgeschrieben war.
 *
 * DIE REGEL, EINMAL:
 * - Reihenfolge im MARKUP (= Tab-Folge): Pfeil zurueck, Wert, Pfeil vor,
 *   DAHINTER der Reset ("Heute"/"Aktuell" ist ein Reset, kein Schritt).
 * - Die Pfeile nennen ihr OBJEKT ("Vorherige Woche", "Naechster Monat") - ein
 *   Pfeil ohne Namen wirft hier, statt stumm ausgeliefert zu werden.
 * - Der Reset zeigt sich nur, wenn der laufende Zeitraum NICHT zu sehen ist.
 *   Verborgen per `.is-current` + `inert`, nie per `hidden`: die Box bleibt im
 *   Fluss, kein Pfeil wandert (#1200). Hatte er den Fokus, uebernimmt ihn der
 *   Zurueck-Pfeil - `inert` wuerfe ihn sonst auf <body>.
 * - Tastatur: drei bzw. vier echte Knoepfe in Lesereihenfolge; Kuerzel sagt
 *   ein Modul ueber `keys` an (`aria-keyshortcuts`), ausgeloest werden sie im
 *   Dispatcher der Shell (shell/router/shortcuts.ts).
 *
 * - Blaettern TAUSCHT DEN INHALT GERICHTET (`swapPeriod`, R16 Bewegung): der
 *   neue Zeitraum kommt von der Seite, zu der man blaettert - 8px + Blende,
 *   derselbe Richtungssinn wie das Wischen (utils/period-swipe.ts). Vorher
 *   schnitt jedes Modul hart; nur der Kalender glitt, und nur per Touch.
 *
 * Die Module behalten ihre ids und Klassen (Layout, Tests, Kuerzel haengen
 * daran); dazu kommen die geteilten Klassen `period-stepper__*`, an denen die
 * Shell-Regeln haengen (layout.css).
 */
import { esc } from '/utils/html.ts';
import { swapContent } from '/utils/content-swap.ts';

type AttrValue = string | number | boolean | null | undefined;
type Attrs = Record<string, AttrValue>;
type StepperArrowOptions = { id?: string; label?: string; title?: boolean; keys?: string; attrs?: Attrs };
type StepperValueOptions = { id?: string; className?: string; text?: string; live?: boolean; attrs?: Attrs };
type StepperResetOptions = { id?: string; className?: string; label?: string; current?: boolean; keys?: string; attrs?: Attrs };
type PeriodStepperOptions = { prev: StepperArrowOptions; next: StepperArrowOptions; value?: StepperValueOptions; reset?: StepperResetOptions | null };
type PeriodResetRoot = { querySelector?: (selector: string) => unknown };
type PeriodArrowRoot = {
  dataset?: Record<string, string | undefined>;
  addEventListener?: (type: string, listener: (event: KeyboardEvent) => void) => void;
  querySelector?: (selectors: string) => unknown;
};

function attrsHtml(attrs: Attrs = {}): string {
  return Object.entries(attrs)
    .filter(([, value]) => value !== undefined && value !== null && value !== false)
    .map(([name, value]) => (value === true ? ` ${name}` : ` ${name}="${esc(String(value))}"`))
    .join('');
}

function arrowHtml(dir: 'prev' | 'next', { id, label, title = false, keys, attrs }: StepperArrowOptions = {}): string {
  if (!label) throw new Error(`period-stepper: der Pfeil "${dir}" braucht einen Namen mit Objekt`);
  return `<button type="button" class="btn btn--icon period-stepper__${dir}"${attrsHtml({
    id,
    'aria-label': label,
    title: title ? label : undefined,
    'aria-keyshortcuts': keys,
    ...attrs,
  })}><i data-lucide="chevron-${dir === 'prev' ? 'left' : 'right'}" aria-hidden="true"></i></button>`;
}

/**
 * @param o
 * @param o.prev
 * @param o.next
 * @param o.value
 *        der Wert zwischen den Pfeilen; `text` ist Klartext und wird escaped
 * @param [o.reset]
 *        `current: true` rendert ihn verborgen (laufender Zeitraum ist zu sehen)
 * @returns Markup: prev, value, next, reset - in dieser Reihenfolge
 */
export function periodStepperHtml({ prev, next, value = {}, reset = null }: PeriodStepperOptions): string {
  const valueHtml = `<span class="period-stepper__value${value.className ? ` ${esc(value.className)}` : ''}"${attrsHtml({
    id: value.id,
    'aria-live': value.live ? 'polite' : undefined,
    ...value.attrs,
  })}>${esc(value.text ?? '')}</span>`;
  const resetHtml = reset ? `<button type="button" class="btn btn--secondary period-stepper__reset${reset.className ? ` ${esc(reset.className)}` : ''}${reset.current ? ' is-current' : ''}"${attrsHtml({
    id: reset.id,
    'aria-keyshortcuts': reset.keys,
    inert: reset.current ? true : undefined,
    ...reset.attrs,
  })}>${esc(reset.label)}</button>` : '';
  return `
          ${arrowHtml('prev', prev)}
          ${valueHtml}
          ${arrowHtml('next', next)}
          ${resetHtml}`;
}

/**
 * Zieht den Reset auf den Stand nach: verborgen, wenn der laufende Zeitraum zu
 * sehen ist. Die EINE Fassung der Regel, die vorher in calendar.js, meals.js,
 * budget.js und housekeeping.js je einmal stand.
 *
 * @param root  Wurzel, in der der Stepper steht
 * @param o
 * @param o.reset        Selektor des Reset-Knopfs
 * @param o.isCurrent   ist der laufende Zeitraum zu sehen?
 * @param [o.prev]       Selektor des Zurueck-Pfeils (Fokus-Uebergabe)
 * @param [o.next]       Selektor des Weiter-Pfeils (Ersatz, falls der erste fehlt)
 * @returns der Reset-Knopf
 */
export function syncPeriodReset(
  root: PeriodResetRoot | null,
  { reset, isCurrent, prev = '.period-stepper__prev', next = '.period-stepper__next' }: { reset: string; isCurrent: boolean; prev?: string; next?: string },
): HTMLElement | null {
  const btn = (root?.querySelector?.(reset)) as HTMLElement | null;
  if (!btn) return null;
  // `typeof document` statt eines nackten Bezeichners: Testumgebungen ohne DOM
  // stubben `document` nicht immer, und ein nackter Bezeichner wirft dort
  // schon beim Werteauswerten.
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (isCurrent && active === btn) {
    (((root!.querySelector!(prev) || root!.querySelector!(next)) as HTMLElement | null))?.focus();
  }
  btn.classList.toggle('is-current', Boolean(isCurrent));
  btn.inert = Boolean(isCurrent);
  // Der Wert nennt, ob man neben dem laufenden Zeitraum steht (layout.css
  // faerbt ihn dort, wo der Reset auf dem Wert liegt statt daneben).
  btn.parentElement?.querySelector?.('.period-stepper__value')?.classList.toggle('period-stepper__value--away', !isCurrent);
  return btn;
}

/**
 * Der Zeitraum hat gewechselt: tauscht den Inhalt des Traegers und blendet ihn
 * in Schrittrichtung ein. Die EINE Stelle, an der die Stepper-Module ihren
 * Inhaltswechsel einhaengen - die Regeln (kein Endzustand an einer Animation,
 * reduzierte Bewegung, Abbruch durch den naechsten Schritt) stehen in
 * utils/content-swap.ts.
 *
 * @param host   Traeger des Zeitraum-Inhalts (ueberlebt den Tausch)
 * @param step         > 0 weiter, < 0 zurueck; beim Reset die Richtung
 *                     zum laufenden Zeitraum, 0 = nur Blende
 * @param update zeichnet den neuen Zeitraum (synchron)
 * @returns
 */
export function swapPeriod(host: Element | null | undefined, step: number, update: (() => void) | null): Animation | null {
  return swapContent(host, update, { direction: step });
}

/**
 * Welche Pfeiltaste zurueck und welche vor heisst: die, die auf den Knopf
 * zeigt. In einer RTL-Locale steht „zurueck" rechts (wie im Kalender).
 *
 * @param [rtl]
 * @returns
 */
export function periodArrowKeys(rtl: boolean = typeof document !== 'undefined' && document.documentElement?.dir === 'rtl'): { prev: string; next: string } {
  return rtl ? { prev: 'ArrowRight', next: 'ArrowLeft' } : { prev: 'ArrowLeft', next: 'ArrowRight' };
}

/**
 * PFEILTASTEN AM ZEITRAUM-STEPPER (Critique R21, Persona Alex). Wer per Tab auf
 * einem Pfeil, dem Wert oder "Heute" steht, blaettert mit Links/Rechts -
 * vorher half nur Enter auf genau dem richtigen Pfeil, und wer weiter wollte,
 * musste erst hinueber tabben. Gefragt wird die Taste, die auf den Knopf
 * zeigt (RTL gespiegelt); ausgeloest wird der Knopf selbst (`click()`), also
 * derselbe Weg, dieselbe Ansage, dieselbe Sperre wie mit der Maus. Der Fokus
 * bleibt, wo er war.
 *
 * Am Traeger des Steppers (dem Eltern-Element der Pfeile), je Traeger nur
 * einmal - NICHT am Seitencontainer des Routers: der ueberlebt den
 * Seitenwechsel, und im Kalender gelten die Pfeile schon seitenweit
 * (shell/router/shortcuts.ts, SHORTCUTS mit `bareFocusOnly`) - dort schluege jeder Druck
 * doppelt an.
 *
 * @param root  Traeger der Pfeile
 */
export function wirePeriodArrowKeys(root: PeriodArrowRoot | null): void {
  if (!root || root.dataset?.periodKeys) return;
  root.dataset!.periodKeys = '1';
  root.addEventListener!('keydown', (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const part = (e.target as Element | null)?.closest?.('.period-stepper__prev, .period-stepper__next, .period-stepper__reset, .period-stepper__value');
    const group = part?.parentElement;
    if (!group) return;
    const keys = periodArrowKeys(getComputedStyle(group).direction === 'rtl');
    const dir = e.key === keys.prev ? 'prev' : 'next';
    const btn = group.querySelector<HTMLButtonElement>(`.period-stepper__${dir}`);
    if (!btn || btn.disabled || btn.hidden || btn.inert) return;
    e.preventDefault();
    btn.click();
  });
}
