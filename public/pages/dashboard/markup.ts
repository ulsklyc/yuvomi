import { nothing, render } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { Directive, PartType, directive } from 'lit-html/directive.js';
import type { ChildPart, PartInfo } from 'lit-html/directive.js';

// How the overview draws lit-html templates (Phase 4, step 2c).
//
// Every draw makes fresh nodes, exactly as the markup strings did before:
// a template is rendered into a new DocumentFragment, and the fragment goes
// where the string went (replace the children, or one of the four
// insertAdjacent positions). The page still wires its listeners with
// querySelector after each draw; a lit render that reused the nodes would
// wire them twice. Rendering into the same container across states (with
// @event bindings) is a change of behaviour and comes in its own step.
//
// A string is still accepted while the page moves over, and for markup that
// only exists as a string outside this folder (icons, the empty row, the
// avatar stack): `foreign()` parses it into nodes at render time
// (docs/frontend-templates.md, "Foreign markup").

/** What a renderer of the overview returns. A string is markup from before step 2c. */
export type Markup = TemplateResult | typeof nothing | string;

/** Where `draw()` puts the markup: in place of the children, or an insertAdjacent position. */
export type DrawPosition = 'replace' | InsertPosition;

/** The document a draw creates its nodes in: the target's own, so an inert document stays inert. */
function docOf(target: Node): Document {
  return target.ownerDocument ?? document;
}

/** Parses foreign markup into nodes of `doc` (a holder element, never the inert document of a <template>). */
function parseForeign(html: string, doc: Document): ChildNode[] {
  const holder = doc.createElement('div');
  holder.insertAdjacentHTML('afterbegin', html);
  return [...holder.childNodes];
}

/** The markup as a fresh fragment of `doc`. */
function fragmentOf(value: Markup, doc: Document): DocumentFragment {
  if (typeof value === 'string') {
    const parsed = doc.createDocumentFragment();
    parsed.append(...parseForeign(value, doc));
    return parsed;
  }
  // lit's own fragment: nothing else writes into it before it is inserted.
  const drawn = doc.createDocumentFragment();
  render(value, drawn, { creationScope: doc });
  return drawn;
}

/**
 * Draws `value` at `target` with fresh nodes: `replace` stands in for
 * `replaceChildren()` plus `insertAdjacentHTML('afterbegin', html)`, the other
 * positions for `insertAdjacentHTML(position, html)`.
 */
export function draw(target: Element, value: Markup, position: DrawPosition = 'replace') {
  // A string goes in as it always did, through the target's own parser.
  if (typeof value === 'string') {
    if (position === 'replace') target.replaceChildren();
    target.insertAdjacentHTML(position === 'replace' ? 'afterbegin' : position, value);
    return;
  }
  const frag = fragmentOf(value, docOf(target));
  if (position === 'replace') target.replaceChildren(frag);
  else if (position === 'afterbegin') target.prepend(frag);
  else if (position === 'beforeend') target.append(frag);
  else if (position === 'beforebegin') target.before(frag);
  else target.after(frag);
}

/** The elements the markup draws, created in `doc` and not yet in the document. */
export function elementsOf(value: Markup, doc: Document = document): HTMLElement[] {
  return [...fragmentOf(value, doc).children] as HTMLElement[];
}

class ForeignMarkup extends Directive {
  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.CHILD) throw new Error('foreign() belongs in child position');
  }

  render(_html: string): unknown {
    return nothing;
  }

  override update(part: ChildPart, [html]: [string]) {
    const scope = part.options?.creationScope as Document | undefined;
    return parseForeign(html, typeof scope?.createElement === 'function' ? scope : document);
  }
}

/**
 * Markup that only exists as a string (a helper outside this folder), as
 * nodes in child position. The string is parsed when the template is drawn,
 * so two templates with the same foreign markup compare equal (`sameMarkup`).
 */
export const foreign = directive(ForeignMarkup);

/** A child value: a template as it is, a string from before step 2c as foreign markup. */
export function asChild(value: Markup | null | undefined) {
  if (value == null || value === '') return nothing;
  return typeof value === 'string' ? foreign(value) : value;
}

/** True for a value that draws nothing: '', `nothing`, null, undefined. */
export function isEmptyMarkup(value: Markup | null | undefined) {
  return value == null || value === '' || value === nothing;
}

/**
 * Whether two markup values draw the same DOM: the same template literal
 * (lit keeps one `strings` array per call site) with the same values, the
 * same directive with the same arguments, the same string. This is what the
 * page compared as strings before (a tile body, the today sheet).
 */
export function sameMarkup(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameMarkup(x, b[i]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ta = a as { _$litType$?: unknown; strings?: unknown; values?: unknown[]; _$litDirective$?: unknown };
  const tb = b as typeof ta;
  if (ta._$litType$ !== undefined) {
    return ta._$litType$ === tb._$litType$ && ta.strings === tb.strings && sameMarkup(ta.values, tb.values);
  }
  if (ta._$litDirective$ !== undefined) {
    return ta._$litDirective$ === tb._$litDirective$ && sameMarkup(ta.values, tb.values);
  }
  return false;
}
