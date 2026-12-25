/**
 * How many chips fit into a month cell, from the real cell height.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { calState } from '../state.ts';

// --------------------------------------------------------
// Monatszellen-Kapazität (Audit P2)
// --------------------------------------------------------

// Render-Puffer je Zelle; wie viele Chips sichtbar bleiben, entscheidet
// fitMonthDayCells aus der realen Zellhöhe. Der Deckel begrenzt nur das DOM an
// extrem vollen Tagen (>14 Items) - "+N" zählt via data-total trotzdem korrekt.
export const MONTH_DAY_MAX_CHIPS = 14;

/**
 * Den Deckel aus dem gelesenen Custom-Property-Wert bestimmen.
 *
 * Eigene Funktion, weil hier drei Werte dasselbe bedeuten muessen: der leere
 * String (Property nirgends gesetzt), '0' (Basiswert von .month-grid) und
 * alles Unlesbare - alle drei heissen "kein Deckel". Als Ausdruck inline stand
 * das dreimal nicht da, und `parseInt('') > 0` ist NaN > 0, also genau der
 * stille Fall, der ohne diese Funktion niemand pruefen kann.
 */
export function monthDayVisibleCap(raw: string): number {
  const n = parseInt(raw, 10);
  return n > 0 ? n : Infinity;
}

// Sichtbare Chip-Zahl je Monatszelle aus der REALEN Zellhöhe ableiten. Weil
// grid-auto-rows:1fr die Zellhöhe inhaltsunabhängig macht (per Grid verteilt,
// variiert mit dem Viewport), ist die Messung stabil: Chips zu verstecken ändert
// die Zellhöhe nicht. Der letzte Platz bleibt immer für die "+N"-Zeile reserviert,
// damit nie ein Chip mittig abschneidet (vorher: festes Budget=3 clippte still).
// Measured per month row: its band bars, their lanes, and how many lanes stay shown.
interface MonthRowFit {
  bars: HTMLElement[];
  lanes: number[];
  shown: number;
}

// One month cell that carries chips. The measuring fields are filled in the passes below.
interface MonthCellFit {
  cell: HTMLElement;
  chips: HTMLElement[];
  moreRow: HTMLElement;
  total: number;
  row: MonthRowFit | null;
  spacer: HTMLElement | null;
  depth: number;
  bandLanes: number[];
  cellBottom: number;
  reserved: number;
  bottoms: number[];
  laneTop: number;
  laneStep: number;
}

export function fitMonthDayCells(grid: HTMLElement | null) {
  if (!grid) return;

  // DREI PHASEN STATT EINER SCHLEIFE MIT LESE-/SCHREIB-WECHSEL. Vorher lief je
  // Zelle Schreiben → Messen → Schreiben → Messen, über bis zu 42 Zellen also
  // mehrere erzwungene Reflows pro Durchlauf (Audit 2026-08-31, der eine
  // Thrash-Kandidat der Codebase). Jetzt schreiben alle Zellen zuerst ihren
  // Messzustand, dann misst EIN Layoutlauf alles, dann fallen die
  // Entscheidungen. Die "+N"-Zeile darf dafür vorab sichtbar sein: sie steht
  // NACH den Chips und verschiebt deren Unterkanten nicht, und ihre Höhe ist
  // einzeilig textunabhängig - die Endzustände sind mit der alten Fassung
  // identisch (leer/fitsAll → Zeile versteckt und geleert).
  // AM TELEFON NUR DIE ZAHL. Die Zelle ist dort ~50px breit, und „+2 weitere"
  // brach in der Titelfassung auf zwei Zeilen und wurde unten angeschnitten.
  // Was die weiteren sind, sagt die Tagesliste unter dem Raster; die Zelle
  // sagt nur, DASS es mehr gibt (ihr aria-label nennt die Anzahl ohnehin).
  const shortMore = Boolean(grid.closest('.month-view--split'));
  const moreText = (count: number) => (shortMore ? `+${count}` : t('calendar.moreEvents', { count }));

  // BAENDER GELTEN FUER DIE GANZE ZEILE (Re-Kritik 2026-09-25). Ein Band
  // laeuft ueber mehrere Zellen, also entscheidet nicht eine Zelle, ob seine
  // Spur steht, sondern die Zeile: alle Zellen einer Woche sind gleich hoch,
  // und eine Spur, die in einer Zelle fuer das „+N" weichen muss, weicht in
  // allen. Die Zelle haelt ihre Spuren ueber `--lanes-shown` frei.
  const rows = new Map<HTMLElement, MonthRowFit>();
  for (const row of grid.querySelectorAll<HTMLElement>('.month-grid__row--bands')) {
    row.style.removeProperty('--lanes-shown');
    const bars = [...row.querySelectorAll<HTMLElement>('.month-bands .cal-band')];
    bars.forEach((bar) => bar.classList.remove('is-clipped'));
    rows.set(row, { bars, lanes: bars.map((bar) => Number(bar.dataset.lane)) } as MonthRowFit);
  }

  const cells: MonthCellFit[] = [];
  for (const cell of grid.querySelectorAll<HTMLElement>('.month-day')) {
    const chips   = [...cell.querySelectorAll<HTMLElement>('.month-day__holiday, .month-day__event, .cal-task-chip')];
    const moreRow = cell.querySelector<HTMLElement>('.month-day__more');
    if (!moreRow) continue;
    const total = Number(cell.dataset.total) || chips.length;
    const row = rows.get(cell.parentElement!) ?? null;
    const spacer = row ? cell.querySelector<HTMLElement>('.month-day__lanes') : null;
    const depth = spacer ? parseInt(spacer.style.getPropertyValue('--lanes'), 10) || 0 : 0;
    // Die Baender, die an DIESEM Tag stehen: Spalte der Zelle gegen die
    // Spalten jedes Bands.
    // Gezaehlt werden die TAGE: vor ihnen steht die KW-Zelle der Zeile (#2878).
    const col = row ? [...cell.parentElement!.querySelectorAll(':scope > .month-day')].indexOf(cell) : -1;
    const bandLanes = row
      ? row.bars.flatMap((bar, i) => (
        col >= Number(bar.dataset.first) && col <= Number(bar.dataset.last) ? [row.lanes[i]] : []))
      : [];

    // Reset auf vollständig sichtbar für eine stabile Messung.
    chips.forEach((c) => c.classList.remove('is-clipped'));
    moreRow.hidden = !total;
    moreRow.textContent = total ? moreText(total) : '';
    if (total) cells.push({ cell, chips, moreRow, total, row, spacer, depth, bandLanes } as MonthCellFit);
  }

  // Der Deckel kommt aus dem Stylesheet, nicht aus einer zweiten Breitenabfrage
  // hier: in der Titelfassung stehen hoechstens vier Zeilen, sonst entscheidet
  // weiter allein die Zellhoehe (0/leer = kein Deckel). Wo die Grenze liegt,
  // weiss die Media Query, die auch die Zeilenhoehe setzt - ein zweites
  // `matchMedia` daneben waere dieselbe Zahl an einer zweiten Stelle. EIN
  // Lesezugriff fuers ganze Gitter, in der Messphase: er teilt sich den
  // erzwungenen Reflow mit den Zellmessungen darunter.
  const maxVisible = monthDayVisibleCap(getComputedStyle(grid).getPropertyValue('--month-day-max-visible'));

  // Messphase: der erste Zugriff erzwingt EINEN Reflow, der Rest liest mit.
  for (const item of cells) {
    const cs        = getComputedStyle(item.cell);
    item.cellBottom = item.cell.getBoundingClientRect().bottom - parseFloat(cs.paddingBottom);
    item.reserved   = item.cellBottom - item.moreRow.getBoundingClientRect().height;
    item.bottoms    = item.chips.map((c) => c.getBoundingClientRect().bottom);
    if (item.spacer) {
      const box = item.spacer.getBoundingClientRect();
      item.laneTop  = box.top;
      item.laneStep = item.depth ? box.height / item.depth : 0;
    }
  }

  // Zeilenentscheid: alle Spuren, wenn jede Zelle der Zeile alles fasst;
  // sonst so viele, wie ueber dem „+N" Platz haben.
  for (const [row, info] of rows) {
    const inRow = cells.filter((item) => item.row === info);
    const fits = (item: MonthCellFit) => item.total <= maxVisible
      && (item.chips.length ? item.bottoms[item.bottoms.length - 1] <= item.cellBottom
        : !item.spacer || item.laneTop + item.depth * item.laneStep <= item.cellBottom);
    const laneCount = Math.max(0, ...info.lanes) + 1;
    let shown = laneCount;
    if (!inRow.every(fits)) {
      for (const item of inRow) {
        if (!item.laneStep) continue;
        shown = Math.min(shown, Math.max(0, Math.floor((item.reserved - item.laneTop) / item.laneStep)));
      }
    }
    info.shown = shown;
    info.bars.forEach((bar, i) => bar.classList.toggle('is-clipped', info.lanes[i] >= shown));
    if (shown < laneCount) row.style.setProperty('--lanes-shown', String(shown));
  }

  for (const { chips, moreRow, total, bottoms, cellBottom, reserved, row, depth, laneStep, bandLanes } of cells) {
    // Weicht eine Spur, ruecken die Chips darunter um ihre Hoehe nach oben.
    const shown = row ? row.shown : 0;
    const lift = row ? (depth - Math.min(depth, shown)) * (laneStep || 0) : 0;
    const lifted = bottoms.map((bottom) => bottom - lift);
    const bandsShown = bandLanes.filter((lane) => lane < shown).length;
    const bandsHidden = bandLanes.length - bandsShown;

    // Passt alles rein (inkl. evtl. nicht gerenderter Überzähliger) UND unter den
    // Deckel? Dann fertig. Ohne die zweite Frage traete der Fall "fuenf Termine,
    // Zelle hoch genug fuer fuenf" hier durch und zeigte fuenf Zeilen ohne "+N" -
    // der Deckel muss auf BEIDEN Wegen greifen, nicht nur im Klipp-Zweig.
    const fitsAll = !bandsHidden && total <= bandsShown + chips.length && total <= maxVisible
      && (!lifted.length || lifted[lifted.length - 1] <= cellBottom);
    if (fitsAll) {
      moreRow.hidden = true;
      moreRow.textContent = '';
      continue;
    }

    // Platz für die "+N"-Zeile freihalten (einzeilig, Höhe unabhängig von N).
    let visible = 0;
    for (const bottom of lifted) {
      if (bottom <= reserved) visible += 1;
      else break;
    }
    // nie ganz leer wirken lassen - ein Band zaehlt als Inhalt
    visible = Math.max(bandsShown || !chips.length ? 0 : 1, Math.min(visible, maxVisible - bandsShown));

    chips.forEach((chip, i) => chip.classList.toggle('is-clipped', i >= visible));
    const hiddenCount = total - bandsShown - visible;
    if (hiddenCount > 0) {
      moreRow.textContent = moreText(hiddenCount);
    } else {
      moreRow.hidden = true;
      moreRow.textContent = '';
    }
  }
}

// Neurechnung per rAF drosseln: der ResizeObserver kann beim Fensterziehen
// mehrfach pro Frame feuern; ein fit pro Frame reicht.
export function scheduleMonthFit(grid: HTMLElement) {
  if (calState._monthFitRaf) return;
  calState._monthFitRaf = requestAnimationFrame(() => {
    calState._monthFitRaf = 0;
    fitMonthDayCells(grid);
  });
}
