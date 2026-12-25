import { nothing, render } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { Directive, PartType, directive } from 'lit-html/directive.js';
import type { ChildPart, ElementPart, PartInfo } from 'lit-html/directive.js';

// How pages draw lit-html templates (Phase 4, step 2c).
//
// Every draw makes fresh nodes, exactly as the markup strings did before:
// a template is rendered into a new DocumentFragment, and the fragment goes
// where the string went (replace the children, or one of the four
// insertAdjacent positions). The page still wires its listeners with
// querySelector after each draw; a lit render that reused the nodes would
// wire them twice. Rendering into the same container across states (with
// @event bindings) is a change of behaviour and comes in its own step.
//
// Markup that only exists as a string outside this folder (icons, the empty
// row, the avatar stack) enters a template through `foreign()`, which parses
// it into nodes at render time (docs/frontend-templates.md, "Foreign markup").

/** What a renderer of the overview returns: a template, or `nothing`. */
export type Markup = TemplateResult | typeof nothing;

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

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Parses foreign SVG markup (children of an <svg>) into nodes of `doc`: the
 * holder is an <svg>, so `<line>`, `<text>`, `<g>` come out in the SVG
 * namespace, as they did when the string was parsed inside its <svg>.
 */
function parseForeignSvg(markup: string, doc: Document): ChildNode[] {
  const holder = doc.createElementNS(SVG_NS, 'svg');
  holder.insertAdjacentHTML('afterbegin', markup);
  return [...holder.childNodes];
}

/**
 * THE ICONS OF A DRAW ARRIVE MATERIALISED (#3319). A render function with
 * several callers that left `createIcons` to them showed empty buttons for
 * the caller that forgot it (#668); the frontend-audit rule against that
 * only sees `insertAdjacentHTML`/`replaceChildren`, not a draw. So the draw
 * itself turns the Lucide placeholders of the nodes it made into SVGs,
 * before they go anywhere: the rule holds for every lit page by
 * construction. Only the drawn nodes are scanned, never the target, and
 * only through the scoped createIcons of lucide-scope.js. The
 * nodes are fresh and lit never draws into them again, so replacing an
 * `<i>` breaks no part. A caller's own `createIcons` afterwards stays
 * harmless (the scoped Lucide replaces an SVG with the same SVG). Without
 * the global (a node test, a page before lucide.min.js) the placeholders
 * stay, as before.
 *
 * EXCEPT WHERE A LIST DRAWS ITS ICONS IN SIGHT ORDER (R20/R22): the task and
 * shopping lists leave the placeholders of every row past the first screen
 * for later tasks (`drawIconsInSightOrder` in utils/stagger.ts, `drawRowIcons` in
 * utils/row-fill.ts, both look for `i[data-lucide]`) - 200 rows held the
 * frame of the switch 100-210 ms at 4x CPU. Such a caller passes
 * `{ icons: false }` and owns its icons; nobody else does.
 */
function materialiseIcons(drawn: DocumentFragment) {
  // Only the scoped createIcons of public/lucide-scope.js (marked `scoped`):
  // the bundled Lucide 0.469 has no root and scans the whole document.
  const create = (globalThis as unknown as { lucide?: { createIcons?: ScopedCreateIcons } }).lucide?.createIcons;
  if (!create?.scoped || !drawn.querySelector('[data-lucide]')) return;
  create({ el: drawn });
}

/** `lucide.createIcons` as public/lucide-scope.js patches it: it stays under `el`. */
type ScopedCreateIcons = ((options: { el: ParentNode }) => void) & { scoped?: boolean };

/** How a draw hands over its Lucide placeholders. */
export interface DrawOptions {
  /**
   * `false`: leave every `<i data-lucide>` as it is, for a caller that draws
   * them itself in sight order (see materialiseIcons). Default `true`.
   */
  icons?: boolean;
}

/**
 * The markup as a fresh fragment of `doc`, its Lucide icons materialised
 * unless told otherwise: the one path behind `draw()` and `elementsOf()`.
 * Exported for directives that own the moment their icons appear, such as
 * `deferredReveal()` (utils/swipe-reveal.ts, the one caller outside this
 * file). It is not a second draw path for pages: a page draws through
 * `draw()` or `elementsOf()`.
 */
export function fragmentOf(value: Markup, doc: Document, { icons = true }: DrawOptions = {}): DocumentFragment {
  // lit's own fragment: nothing else writes into it before it is inserted.
  const drawn = doc.createDocumentFragment();
  render(value, drawn, { creationScope: doc });
  if (icons) materialiseIcons(drawn);
  return drawn;
}

/**
 * Draws `value` at `target` with fresh nodes: `replace` stands in for
 * `replaceChildren()` plus `insertAdjacentHTML('afterbegin', html)`, the other
 * positions for `insertAdjacentHTML(position, html)`.
 */
export function draw(target: Element, value: Markup, position: DrawPosition = 'replace', options: DrawOptions = {}) {
  const frag = fragmentOf(value, docOf(target), options);
  if (position === 'replace') target.replaceChildren(frag);
  else if (position === 'afterbegin') target.prepend(frag);
  else if (position === 'beforeend') target.append(frag);
  else if (position === 'beforebegin') target.before(frag);
  else target.after(frag);
}

/** The elements the markup draws, created in `doc` and not yet in the document. */
export function elementsOf(value: Markup, doc: Document = document, options: DrawOptions = {}): HTMLElement[] {
  return [...fragmentOf(value, doc, options).children] as HTMLElement[];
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

class ForeignSvgMarkup extends Directive {
  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.CHILD) throw new Error('foreignSvg() belongs in child position');
  }

  render(_markup: string): unknown {
    return nothing;
  }

  override update(part: ChildPart, [markup]: [string]) {
    const scope = part.options?.creationScope as Document | undefined;
    return parseForeignSvg(markup, typeof scope?.createElement === 'function' ? scope : document);
  }
}

/**
 * Foreign markup for the inside of an <svg> (a chart helper outside the page
 * that still returns its grid or axis labels as a string): parsed in an <svg>
 * holder, so its elements are SVG elements. `foreign()` parses in a <div>,
 * where `<line>` would be an unknown HTML element.
 */
export const foreignSvg = directive(ForeignSvgMarkup);

/**
 * `lazyImage()`'s own gate (#3164): its argument is always meant to be the
 * `data:image/...` URL an upload produced, never anything a browser would
 * fetch or run. `safeUrl()` refuses every `data:` scheme outright (right for
 * an `href`), so this checks the one thing that matters here: the scheme is
 * `data:` and its media type starts with `image/`. `new URL()` is the WHATWG
 * parser the browser itself uses, so a disguised value (`\u0000data:...`,
 * stray whitespace) is read exactly as the browser would read it, the same
 * reasoning `safeUrl()` documents (utils/safe-url.ts).
 */
function isDataImageUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return parsed.protocol === 'data:' && /^image\//i.test(parsed.pathname);
}

class LazyImage extends Directive {
  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.CHILD) throw new Error('lazyImage() belongs in child position');
  }

  render(_src: string, _alt?: string): unknown {
    return nothing;
  }

  override update(part: ChildPart, [src, alt = '']: [string, string?]) {
    const scope = part.options?.creationScope as Document | undefined;
    const img = (typeof scope?.createElement === 'function' ? scope : document).createElement('img');
    if (isDataImageUrl(src)) img.setAttribute('src', src);
    img.setAttribute('alt', alt);
    img.setAttribute('loading', 'lazy');
    return img;
  }
}

/**
 * An uploaded picture (avatar, birthday photo, quick-link image) as
 * `<img src alt="" loading="lazy">` in child position. The picture is stored
 * as a `data:image/...` URL, which `safeUrl()` refuses for every URL binding
 * of a template (LIT-URL); for an image it is no script, but `src` only gets
 * set when the value really is a `data:image/...` URL (`isDataImageUrl`,
 * #3164) - anything else (an external URL, `javascript:`, a non-image `data:`
 * document) draws no `src` at all. The node is built the way the quick-links
 * manager builds its face (`faceInner`), with the same attributes the markup
 * strings wrote. The argument is the URL itself, a string, so `sameMarkup`
 * compares it like any other value. An optional second argument is the alt
 * text, for a picture that names someone and still loads lazily (the
 * rotation pool of the tasks dialog); without it the alt is empty.
 */
export const lazyImage = directive(LazyImage);

class NamedImage extends Directive {
  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.CHILD) throw new Error('namedImage() belongs in child position');
  }

  render(_src: string, _alt: string): unknown {
    return nothing;
  }

  override update(part: ChildPart, [src, alt]: [string, string]) {
    const scope = part.options?.creationScope as Document | undefined;
    const img = (typeof scope?.createElement === 'function' ? scope : document).createElement('img');
    img.setAttribute('src', src);
    img.setAttribute('alt', alt);
    return img;
  }
}

/**
 * An uploaded picture that names someone (the avatar of a person in a row or
 * a profile) as `<img src alt>`, the alt text being the name, without
 * `loading`: what the markup strings of those places wrote. Same reason as
 * `lazyImage()`: the picture is a `data:` URL, which `safeUrl()` refuses.
 * Both arguments are strings, so `sameMarkup` compares them.
 */
export const namedImage = directive(NamedImage);

/**
 * Attributes a directive sets on the element it is bound to (`<div ${dir()}>`):
 * what a markup string wrote as a run of attributes (` data-a="1" data-b="2"`).
 * A null value leaves the attribute out. The subclass names the attributes for
 * its arguments; its arguments are primitives, so `sameMarkup` compares them.
 */
export abstract class ElementAttributes extends Directive {
  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.ELEMENT) throw new Error(`${this.constructor.name} belongs on an element`);
  }

  render(..._args: unknown[]): unknown {
    return nothing;
  }

  protected abstract attributes(args: unknown[]): Record<string, string | null>;

  override update(part: ElementPart, args: unknown[]) {
    for (const [name, value] of Object.entries(this.attributes(args))) {
      if (value == null) part.element.removeAttribute(name);
      else part.element.setAttribute(name, value);
    }
    return nothing;
  }
}

class ImageSource extends ElementAttributes {
  override render(_url: string): unknown {
    return nothing;
  }

  protected attributes([url]: unknown[]) {
    return { src: String(url) };
  }
}

/**
 * The `src` of an uploaded picture on an `<img>` that carries its own class
 * and alt text (`<img class="avatar" ${imageSource(url)} alt=${name}>`): the
 * picture is a `data:` URL, which `safeUrl()` refuses for a URL binding
 * (LIT-URL); for an image it is no script. `namedImage()`/`lazyImage()` build
 * the whole node and set no class. The argument is a string, so `sameMarkup`
 * compares it. Also the `src` of a subscription logo.
 */
export const imageSource = directive(ImageSource);

/** True for a value that draws nothing: `nothing`, null, undefined. */
export function isEmptyMarkup(value: Markup | null | undefined) {
  return value == null || value === nothing;
}

class FieldDefault extends ElementAttributes {
  override render(_value: string): unknown {
    return nothing;
  }

  protected attributes([value]: unknown[]) {
    return { value: String(value) };
  }
}

/**
 * The `value` attribute of an `<input>` (`<input type="checkbox" ${fieldDefault(id)}>`),
 * as the markup string wrote it: the default value. `value=${v}` on an input
 * is LIT-BINDING (the default, not what the field shows once the user typed);
 * that is exactly what a dialog drawn once per open wants - its fields start
 * at the stored value and are never drawn again while open. A checkbox or
 * radio submits this value. The argument is a string, so `sameMarkup`
 * compares it.
 */
export const fieldDefault = directive(FieldDefault);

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
