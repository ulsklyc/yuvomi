/**
 * The page columns of `renderPageColumns()` (utils/page-layout.js) as a lit-html template: the
 * main column and the rail, the same elements, classes and line breaks the string helper writes,
 * so a page drawn with lit keeps its markup (golden master). The parity test is in
 * test/test-page-columns-frame.js.
 */

import { html, nothing } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';

export function pageColumnsFrame({ main, rail = nothing, railFirst = false, className = '' }: { main: Markup; rail?: Markup; railFirst?: boolean; className?: string }): Markup {
  const hasRail = rail !== nothing;
  const cls = ['page-columns', railFirst && hasRail && 'page-columns--rail-first', className].filter(Boolean).join(' ');
  const mainPart = html`<div class="page-columns__main">
${main}
</div>`;
  const railPart = hasRail ? html`<div class="page-columns__rail">
${rail}
</div>` : nothing;
  return html`<div class="${cls}">
${railFirst ? railPart : mainPart}${railFirst ? mainPart : railPart}
</div>`;
}
