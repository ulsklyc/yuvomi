/**
 * Dragging a meal card to another day or meal.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { mealsState } from './state.ts';
import { readOnly } from './access.ts';
import { moveMeal } from './meal-actions.ts';

/** A meal card held down, before it moved far enough to be a drag. */
interface DragStart {
  mealId: number;
  sourceDate: string | undefined;
  sourceType: string | undefined;
  card: HTMLElement;
  slot: HTMLElement;
}

// --------------------------------------------------------
// Drag & Drop
// --------------------------------------------------------

// Ab so viel Weg wird aus einem Druecken ein Zug; darunter ist es ein Klick.
const DRAG_THRESHOLD_PX = 5;

export function wireDragDrop(grid: HTMLElement) {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let dragging: (DragStart & { ghost: HTMLElement | null }) | null = null; // { mealId, sourceDate, sourceType, ghost, card, slot }

  grid.addEventListener('pointerdown', (e: PointerEvent) => {
    // Am ANFANG der Geste (siehe wireGrid): verdrahtet wurde mit Schreibrecht,
    // inzwischen kann es fehlen.
    if (readOnly()) return;
    const card = (e.target as Element).closest<HTMLElement>('.meal-card');
    if (!card) return;
    // Die Aktionsleiste ist kein Drag-Griff. Hier standen drei Aktionen
    // namentlich, und die vierte (`open-linked-recipe`, #936) fehlte prompt:
    // ihr `pointerdown` startete ein Ziehen, das Loslassen verschob das Essen
    // in einen anderen Slot und verschluckte den Klick. Eine Liste vergisst den
    // naechsten Knopf genauso - der Container ist die Regel.
    if ((e.target as Element).closest('.meal-card__actions')) return;
    // Ein Finger (oder Stift) zieht nur am Griff, sobald die Zeile einen zeigt
    // (#1317). Ueberall sonst gehoert die Geste dem Scroller: er beansprucht sie
    // wegen `touch-action: pan-y` ohnehin und beendet den Pointer mit
    // pointercancel - ein hier begonnener Zug brach also nur ab, und das
    // preventDefault darunter liess nicht einmal den Scroll sauber anlaufen.
    // Die Maus greift weiter die ganze Karte. Wo der Griff ausgeblendet ist
    // (breites Board auf einem Tablet), bleibt es beim bisherigen Verhalten.
    if (e.pointerType !== 'mouse' && !(e.target as Element).closest('.meal-card__drag')) {
      const handle = card.querySelector('.meal-card__drag');
      if (handle && handle.getClientRects().length > 0) return;
    }

    const slot = card.closest<HTMLElement>('.meal-slot');
    if (!slot) return;

    const mealId     = parseInt(card.dataset.mealId!, 10);
    const sourceDate = slot.dataset.date;
    const sourceType = slot.dataset.type;

    e.preventDefault();
    // Der Zeiger wird am GEDRUECKTEN Element gefangen, nicht an der Karte
    // (Critique 2026-10-16, P1): ein `click` geht an das gemeinsame Ziel von
    // Druecken und Loslassen, und mit der Karte als Faenger war das das
    // `.meal-card`-div - der Oeffnen-Knopf bekam den Klick nie, ein Mausklick
    // oeffnete keinen Dialog. Die Ereignisse steigen vom Faenger weiter zur
    // Karte auf, die Listener unten bleiben deshalb dort.
    (e.target as Element).setPointerCapture(e.pointerId);

    // Ein Zug beginnt erst mit Weg. Vorher legte jeder Klick einen Geist und
    // die Zieh-Markierung an; ein Druecken ohne Weg ist ein Klick.
    const startX = e.clientX;
    const startY = e.clientY;
    let ghost: HTMLElement | null = null;
    let pending: DragStart | null = { mealId, sourceDate, sourceType, card, slot };

    function beginDrag(ev: PointerEvent) {
      if (!reducedMotion) {
        ghost = card!.cloneNode(true) as HTMLElement;
        ghost.classList.add('meal-card--ghost');
        ghost.style.width  = card!.offsetWidth + 'px';
        ghost.style.height = card!.offsetHeight + 'px';
        ghost.style.left   = (ev.clientX - card!.offsetWidth / 2) + 'px';
        ghost.style.top    = (ev.clientY - card!.offsetHeight / 2) + 'px';
        document.body.appendChild(ghost);
      }
      slot!.classList.add('meal-slot--dragging');
      dragging = { ...pending!, ghost };
      pending = null;
    }

    let lastTarget: Element | null | undefined = null;

    function onMove(ev: PointerEvent) {
      if (pending) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
        beginDrag(ev);
      }
      if (!dragging) return;
      if (ghost) {
        ghost.style.left = (ev.clientX - ghost.offsetWidth / 2) + 'px';
        ghost.style.top  = (ev.clientY - ghost.offsetHeight / 2) + 'px';
      }
      if (ghost) ghost.style.display = 'none';
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      if (ghost) ghost.style.display = '';

      const targetSlot = el?.closest('.meal-slot');
      if (targetSlot !== lastTarget) {
        lastTarget?.classList.remove('meal-slot--drop-target');
        if (targetSlot && targetSlot !== dragging.slot) {
          targetSlot.classList.add('meal-slot--drop-target');
        }
        lastTarget = targetSlot;
      }
    }

    async function onUp(ev: PointerEvent) {
      if (!dragging) { cleanup(); return; } // ohne Weg: ein Klick, er geht durch
      const { mealId, sourceDate, sourceType, slot: sourceSlot } = dragging;
      cleanup(); // setzt dragging = null - Werte daher vorher destrukturieren

      // Nach einem echten Zug ist der folgende Klick keine Bitte zum
      // Bearbeiten - auch dann nicht, wenn die Karte im eigenen Slot landet.
      // Seit der Faenger der Oeffnen-Knopf ist, erreichte ihn dieser Klick sonst.
      mealsState._suppressNextClick = true;
      setTimeout(() => { mealsState._suppressNextClick = false; }, 300);

      if (ghost) ghost.style.display = 'none';
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      if (ghost) ghost.style.display = '';

      const targetSlot = el?.closest<HTMLElement>('.meal-slot');
      if (targetSlot && targetSlot !== sourceSlot) {
        const targetDate = targetSlot.dataset.date!;
        const targetType = targetSlot.dataset.type!;
        await moveMeal(mealId, targetDate, targetType);
      }
    }

    function onCancel() { cleanup(); }

    function cleanup() {
      ghost?.remove();
      dragging?.slot?.classList.remove('meal-slot--dragging');
      lastTarget?.classList.remove('meal-slot--drop-target');
      dragging = null;
      pending = null;
      card!.removeEventListener('pointermove',   onMove);
      card!.removeEventListener('pointerup',     onUp);
      card!.removeEventListener('pointercancel', onCancel);
    }

    card.addEventListener('pointermove',   onMove);
    card.addEventListener('pointerup',     onUp);
    card.addEventListener('pointercancel', onCancel);
  });

  // Suppress click after a completed drag
  grid.addEventListener('click', (e: MouseEvent) => {
    if (mealsState._suppressNextClick) {
      e.stopImmediatePropagation();
      mealsState._suppressNextClick = false;
    }
  }, true);
}
