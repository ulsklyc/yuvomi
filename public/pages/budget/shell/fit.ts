/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { budgetMod } from '../state.ts';

// Umschalter-Leisten, die im Panel sitzen, werden von renderBody() mit-neugebaut.
// Ohne Rückgabe des Fokus endet die Tastaturnavigation nach dem ersten
// Pfeildruck im Nichts - der Nutzer müsste sich von vorn durchtabben.
export function refocusSegmented(barSelector: string): void {
  budgetMod._container!.querySelector<HTMLElement>(`${barSelector} .segmented__item.is-active`)?.focus();
}

// --------------------------------------------------------
// Uebersicht: Seitenleiste nur anheften, wenn sie ganz hineinpasst
// --------------------------------------------------------

/* STICKY NUR, WENN DIE LEISTE IN DEN SCROLLPORT PASST.
 * Ab ~960px Container steht die Bilanz samt Kategorien rechts neben den
 * Buchungen und bleibt beim Scrollen stehen (budget.css, .budget-overview).
 * Eine angeheftete Leiste, die hoeher ist als der Scrollport, zeigte ihr
 * unteres Ende aber erst am Listenende - mit vielen Kategorien oder auf einem
 * niedrigen Fenster waeren die letzten Kategorien dann fast unerreichbar. Die
 * Hoehe der Leiste haengt an den Daten (Kategorienzahl, Hinweiszeile), nicht am
 * Fenster, deshalb misst ein ResizeObserver statt einer Media-Query. Ohne
 * Klasse scrollt die Leiste einfach mit - derselbe EINE Scrollport. */
export function watchAsideFit(panel: Element | null): void {
  budgetMod._asideFit?.disconnect();
  budgetMod._asideFit = null;
  const aside = panel?.querySelector<HTMLElement>('.budget-overview__aside');
  if (!aside || typeof ResizeObserver === 'undefined') return;
  const check = () => {
    if (!aside.isConnected) { budgetMod._asideFit?.disconnect(); budgetMod._asideFit = null; return; }
    aside.classList.toggle('budget-overview__aside--pinned', aside.offsetHeight <= panel!.clientHeight);
  };
  budgetMod._asideFit = new ResizeObserver(check);
  budgetMod._asideFit.observe(panel!);
  budgetMod._asideFit.observe(aside);
}

// --------------------------------------------------------
// Kopf: der Stepper weicht, wenn der Titel neben ihm nicht ganz steht
// --------------------------------------------------------

const HEAD_OWN_ROW = 'budget-nav--period-own-row';

/* DER STEPPER BEKOMMT EINE EIGENE ZEILE, WENN DER TITEL SIE BRAUCHT (#2443).
 * Neben dem 192px-Stepper bleiben dem Large Title Breite minus 264px. #2440
 * legte den Stepper nur unter 390px darunter, und ab 390px stand der Titel in
 * elf Sprachen gekuerzt (es "Presupuesto" 195px in 126px bei 390, in 166px
 * bei 430). Der Titel bleibt gross (DESIGN.md, Kopfregel mobil), also misst
 * der Kopf jetzt den Titel selbst, in jeder Breite und Sprache.
 *
 * GEMESSEN WIRD DIE EINE ZEILE, NICHT DER GERADE GEZEIGTE ZUSTAND (Hysterese):
 * die Klasse geht fuer die Messung kurz ab, der Titel steht dann so, wie er
 * neben dem Stepper stuende, und `scrollWidth > clientWidth` heisst gekuerzt.
 * In der eigenen Zeile passt jeder Titel - wer dort misst, schaltet sofort
 * zurueck und flackert. Beides geschieht im selben Rueckruf vor dem Bild, die
 * Zwischenstellung wird nie gemalt.
 *
 * EINGEKLAPPT WIRD NICHT GEMESSEN (R19): der Titel ist dann aus dem Bild, die
 * Regel in budget.css gilt nur `:not(.is-collapsed)`, und die Klasse haelt den
 * Stand von oben. Beobachtet werden der Kopf (Breite, Einklappen) und der Slot
 * des Zeitraums: auf der Aufteilung traegt er nichts, und der Reiterwechsel
 * aendert seine Breite, nicht die des Kopfs. Der Monatswechsel aendert keine
 * der beiden - das Label hat eine feste Breite (budget.css, R16). */
export function syncHeadFit(nav: Element | null): void {
  if (!nav?.isConnected || nav.classList.contains('is-collapsed')) return;
  const title = nav.querySelector(':scope > .page-toolbar__title');
  if (!title) return;
  const had = nav.classList.contains(HEAD_OWN_ROW);
  nav.classList.remove(HEAD_OWN_ROW);
  // Ein verborgener Kopf (0px) sagt nichts; er meldet sich, sobald er steht.
  const cut = title.clientWidth > 0 ? title.scrollWidth > title.clientWidth : had;
  nav.classList.toggle(HEAD_OWN_ROW, cut);
}

export function watchHeadFit(nav: Element | null): void {
  budgetMod._headFit?.disconnect();
  budgetMod._headFit = null;
  syncHeadFit(nav);
  if (!nav || typeof ResizeObserver === 'undefined') return;
  budgetMod._headFit = new ResizeObserver(() => {
    if (!nav.isConnected) { budgetMod._headFit?.disconnect(); budgetMod._headFit = null; return; }
    syncHeadFit(nav);
  });
  budgetMod._headFit.observe(nav);
  const slot = nav.querySelector(':scope > .budget-nav__month');
  if (slot) budgetMod._headFit.observe(slot);
}
