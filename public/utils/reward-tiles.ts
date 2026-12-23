/**
 * Module: rewards - the bar a child can count (#1359)
 * Purpose: one tile per point towards a chosen goal. One progressbar with one
 *          sentence for screen readers; the tiles themselves are decoration.
 *          Styles: `.reward-tiles` in styles/layout/selection-and-drag.css (rewards page and dashboard).
 * Dependencies: lit-html
 */

import { html } from 'lit-html';
import type { Markup } from './lit-draw.ts';

export function rewardTiles(tiles: { total: number; filled: number }, name: string, sentence: string): Markup {
  return html`<div class="reward-tiles" role="progressbar" aria-label="${name}"
       aria-valuenow="${tiles.filled}" aria-valuemin="0" aria-valuemax="${tiles.total}"
       aria-valuetext="${sentence}">${Array.from({ length: tiles.total }, (_, i) => html`<span
       class="reward-tiles__tile${i < tiles.filled ? ' reward-tiles__tile--filled' : ''}"></span>`)}</div>`;
}
