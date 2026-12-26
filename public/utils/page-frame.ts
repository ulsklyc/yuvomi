/**
 * The page frame of utils/page-layout.ts as lit-html templates: `renderAppPage`,
 * `renderPageHeader`, `renderPageTitle`, `renderPageActions`, `renderPageBody`,
 * `renderPageSection` and `renderListSection`, with the same elements, classes,
 * attribute order and line breaks the string helpers write, so a page shell drawn
 * with lit keeps its markup (golden master). The parity test is in
 * test/test-page-frame.js; the columns are utils/page-columns-frame.ts.
 *
 * The slots take templates, not markup strings: a helper that still returns a
 * string enters through `foreign()` (utils/lit-draw.ts). An empty slot is
 * `nothing`, where the string helpers take ''.
 */

import { html, nothing } from 'lit-html';
import { directive } from 'lit-html/directive.js';
import { compositionModeClass } from '/utils/page-layout.ts';
import { ElementAttributes } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';

const ATTR_NAME = /^[A-Za-z][A-Za-z0-9:_.-]*$/;

/** The classes in the order the string helpers join them, without the empty ones. */
const classes = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ');

class PageAttributes extends ElementAttributes {
  protected attributes([id, ...pairs]: unknown[]) {
    const out: Record<string, string | null> = { id: id ? String(id) : null };
    for (let i = 0; i < pairs.length; i += 2) {
      const key = String(pairs[i]);
      const value = pairs[i + 1];
      // A key is checked, not escaped, as in renderAppPage: a key that is no
      // attribute name is the caller's mistake and throws.
      if (!ATTR_NAME.test(key)) throw new Error(`Invalid attribute name: ${JSON.stringify(key)}`);
      if (value == null || value === '') continue;
      out[key] = String(value);
    }
    return out;
  }
}

/**
 * The `id` and the extra attributes of the page root, after `data-composition`,
 * as renderAppPage writes them. The attributes come as flat name/value pairs,
 * primitives, so `sameMarkup` (utils/lit-draw.ts) compares them.
 */
const pageAttributes = directive(PageAttributes);

/** `renderAppPage()`: the page root with its composition mode. */
export function appPageFrame({
  mode = 'reading',
  className = '',
  id = '',
  attrs = {},
  legacyAlias = true,
  header = nothing,
  body = nothing,
  trailing = nothing,
}: {
  mode?: string;
  className?: string;
  id?: string;
  attrs?: Record<string, string | number | null | undefined>;
  legacyAlias?: boolean;
  header?: Markup;
  body?: Markup;
  trailing?: Markup;
} = {}): Markup {
  const cls = classes(compositionModeClass(mode, { legacyAlias }), className);
  return html`<div class=${cls} data-composition=${mode} ${pageAttributes(id, ...Object.entries(attrs).flat())}>
${header}${body}${trailing}
</div>`;
}

/** The slots of a header, one line apart, the empty ones left out (renderPageHeader's join). */
function lines(parts: Markup[]): unknown[] {
  return parts.filter((part) => part !== nothing).flatMap((part, i) => (i ? ['\n', part] : [part]));
}

/** `renderPageHeader()`: the toolbar with title, center, actions and bar as direct children. */
export function pageHeaderFrame({
  className = '',
  title = nothing,
  center = nothing,
  actions = nothing,
  bar = nothing,
  wrap = false,
  narrow = true,
  inGroup = false,
  capped = false,
  stacked = false,
  titleTools = false,
  foldSearch = false,
}: {
  className?: string;
  title?: Markup;
  center?: Markup;
  actions?: Markup;
  bar?: Markup;
  wrap?: boolean;
  narrow?: boolean;
  inGroup?: boolean;
  capped?: boolean;
  stacked?: boolean;
  titleTools?: boolean;
  foldSearch?: boolean;
} = {}): Markup {
  const cls = classes(
    'page-toolbar',
    wrap && 'page-toolbar--wrap',
    titleTools && 'page-toolbar--title-tools',
    foldSearch && 'page-toolbar--fold-search',
    narrow && 'page-toolbar--narrow',
    inGroup && 'page-toolbar--in-group',
    capped && 'page-toolbar--capped',
    stacked && 'page-toolbar--stacked',
    className,
  );
  return html`<div class=${cls}>
${lines([title, center, actions, bar])}
</div>`;
}

/** `renderPageTitle()`: the page's one `h1`, its text bound as text. */
export function pageTitleFrame(text: string, { className = '' }: { className?: string } = {}): Markup {
  return html`<h1 class=${classes('page-toolbar__title', className)}>${text}</h1>`;
}

/** `renderPageActions()`: the tools at the end of the header. */
export function pageActionsFrame(content: Markup, { className = '' }: { className?: string } = {}): Markup {
  return html`<div class=${classes('page-toolbar__actions', className)}>
${content}
</div>`;
}

/** `renderPageBody()`: the body under the header. */
export function pageBodyFrame({ className = '', content = nothing, id = '' }: { className?: string; content?: Markup; id?: string } = {}): Markup {
  return html`<div class=${classes('app-page__body', className)} id=${id || nothing}>
${content}
</div>`;
}

/** `renderPageSection()`: a section on the reading measure, or bleeding to the edge. */
export function pageSectionFrame({
  className = '',
  bleed = false,
  measure = true,
  content = nothing,
  id = '',
}: { className?: string; bleed?: boolean; measure?: boolean; content?: Markup; id?: string } = {}): Markup {
  const cls = classes('page-section', bleed && 'page-section--bleed', measure && !bleed && 'page-measure', className);
  return html`<section class=${cls} id=${id || nothing}>
${content}
</section>`;
}

/** `renderListSection()`: a section that carries a list. */
export function listSectionFrame({ className = '', content = nothing, id = '' }: { className?: string; content?: Markup; id?: string } = {}): Markup {
  return pageSectionFrame({ className: classes('page-section--list', className), measure: true, content, id });
}
