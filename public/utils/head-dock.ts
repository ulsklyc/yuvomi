/**
 * The docked title of a header that scrolls with its page, and the controls that make room for it.
 */

import { dockFoldables, dockFoldMenu, syncDockFoldCount } from './dock-fold.ts';
import { DOCK_TITLE_MIN_WIDTH } from './head-measure.ts';
import type { HeadLine } from './head-measure.ts';

// NIE EIN KOPF OHNE ORTSANGABE (Re-Critique 2026-09-27, R9 M9). Die Regel
// darueber liess den Titel lieber weg, als den Kopf pendeln zu lassen - in
// den Aufgaben hiess das: angedockt standen Lupe, Ansicht, Filter und
// „..." da, und kein Wort, wo man ist (A1 P2-4). Wo die Bar-Zeile die
// Kontrollen eines Moduls traegt und es ein Werkzeugmenue hat, weichen
// angedockt die Kontrollen: sie falten ins „..." (als Eintraege mit
// demselben Namen, Ansichten als Einfachauswahl), die Suche bleibt, und
// der Titel bekommt den Platz. Die Zeile aendert dabei nur ihre Breite,
// nie ihre Hoehe (`--dock-fold-bar-h`) - das negative `top` bleibt gueltig.
//
// GEFALTET GEMESSEN WIRD NICHT NEU ENTSCHIEDEN: angedockt sind die
// Kontrollen weg, die Zeile hat Platz, und eine neue Rechnung hiesse
// „nicht mehr falten" - die Kontrollen kaemen zurueck, der Platz ginge,
// und das Ganze pendelte. Entschieden wird im ausgeklappten Zustand.
export function foldDockActions(toolbar: HTMLElement, { actions, dockable, lastLine, innerWidth, usedWidth, roomForDockTitle }: {
  actions: Element | null;
  /** scrollende Architektur, mit Lead-Zone und Seitentitel */
  dockable: boolean;
  lastLine: HeadLine | null;
  innerWidth: number;
  usedWidth: number;
  roomForDockTitle: boolean;
}): boolean {
  const docked = toolbar.classList.contains('is-docked');
  const wasFolded = toolbar.classList.contains('page-toolbar--dock-fold');
  let fold = false;
  if (dockable && actions) {
    if (wasFolded && docked) {
      fold = true;
      // Rendert das Modul seine Aktionen angedockt neu (Ansicht gewechselt,
      // Filterzahl geaendert), kaemen die neuen Knoepfe ungefaltet dazu und
      // braechen die Zeile um. Nur ergaenzen: die schon gefalteten sind
      // unsichtbar und fielen aus `dockFoldables` heraus.
      for (const el of dockFoldables(actions)) el.setAttribute('data-dock-fold', '');
    } else if (!roomForDockTitle && lastLine?.els.includes(actions) && dockFoldMenu(actions)) {
      const foldable = dockFoldables(actions);
      const actionsGap = parseFloat(getComputedStyle(actions).columnGap) || 0;
      const freed = foldable.reduce((sum, el) => sum + el.getBoundingClientRect().width + actionsGap, 0);
      fold = foldable.length > 0 && innerWidth - (usedWidth - freed) >= DOCK_TITLE_MIN_WIDTH;
      if (fold) {
        for (const el of actions.children) el.toggleAttribute('data-dock-fold', foldable.includes(el));
        toolbar.style.setProperty('--dock-fold-bar-h', `${Math.round(actions.getBoundingClientRect().height)}px`);
      }
    }
  }
  if (!fold && wasFolded) {
    for (const el of actions?.children ?? []) el.removeAttribute('data-dock-fold');
    toolbar.style.removeProperty('--dock-fold-bar-h');
  }
  toolbar.classList.toggle('page-toolbar--dock-fold', fold);
  syncDockFoldCount(dockFoldMenu(actions)?.trigger, fold ? [...actions!.children].filter((el) => el.hasAttribute('data-dock-fold')) : []);
  return fold;
}

// DER ANGEDOCKTE TITEL - nur in der scrollenden Architektur.
//
// Dort wandert der Large Title aus dem Bild, statt einzuklappen: die Höhe
// des Kopfes darf sich nicht ändern (Begründung am negativen `top` in collapsing-header.ts),
// und ein schrumpfender Titel wäre genau das. Übrig blieb eine Leiste aus
// Icons, die nicht mehr beantwortet, wo man ist - der Zweck, für den ein
// kollabierender Titel überhaupt existiert. In der gedeckelten Architektur
// stellt sich die Frage nicht; dort klappt der echte Titel ein.
//
// Apples Antwort ist der zweite, kleine Titel IN der Leiste. Hier trägt ihn
// ein eigenes Element, weil das <h1> in der Lead-Zone bleiben muss: es wird
// nur angedockt sichtbar und macht mit `flex-basis: 0` (layout.css) nie
// eine eigene Zeile auf - die einmal gemessene Lead-Zone bleibt gültig.
// `aria-hidden`, denn das <h1> darüber ist und bleibt der Seitentitel; ein
// zweiter im Baum wäre eine Dublette.
// WIEVIEL PLATZ DIE BAR-ZEILE ÜBRIG LÄSST, entscheidet, ob er überhaupt
// hineinpasst. Vier von fünf Modulen lassen ihn stehen (auf 375px zwischen
// 94px und 343px), aber wo die letzte Zeile eine Tab-Leiste ist, füllt die
// sie ganz: der Titel begann dort eine SECHSTE Zeile, und mit ihr sprangen
// Kopfhöhe und Lead-Zone beim Andocken (Belohnungen 110→145px,
// Haushaltshilfe 122→157px). Das ist exakt die Oszillation, gegen die das
// negative `top` gewählt wurde. Gemessen statt aufgezählt, damit die Regel
// auch beim sechsten Modul noch gilt. Was dann geschieht, steht in
// collapsing-header.ts.
export function createDockTitle(toolbar: HTMLElement): {
  element: () => HTMLElement | null;
  place: (heading: Element, anchor: Element | null) => void;
  remove: () => void;
  destroy: () => void;
} {
  let dockTitle: HTMLElement | null = null;
  return {
    element: () => dockTitle,
    place: (heading, anchor) => {
      if (!dockTitle) {
        dockTitle = document.createElement('span');
        dockTitle.className = 'page-toolbar__dock-title';
        dockTitle.setAttribute('aria-hidden', 'true');
      }
      // NUR SCHREIBEN, WENN SICH ETWAS ÄNDERT: der MutationObserver in
      // collapsing-header.ts beobachtet den Teilbaum und ruft `update` erneut auf. Ein
      // bedingungsloses textContent tauscht den Textknoten jedes Mal aus und
      // triggert sich damit selbst.
      const text = (heading.textContent as string).trim();
      if (dockTitle.textContent !== text) dockTitle.textContent = text;
      if (dockTitle.parentElement !== toolbar || dockTitle.nextElementSibling !== anchor) {
        toolbar.insertBefore(dockTitle, anchor);
      }
    },
    remove: () => { if (dockTitle?.parentElement) dockTitle.remove(); },
    destroy: () => {
      dockTitle?.remove();
      dockTitle = null;
    },
  };
}
