/**
 * Module: keep the place (#2994)
 * Purpose: a redraw that the person did not ask for leaves the scroll positions
 *          and the focused control where they were.
 */

/** An element named by where it sits, from the nearest ancestor with an id. */
function pathOf(el: Element, root: Element): string {
  const steps: string[] = [];
  let node: Element | null = el;
  while (node && node !== root) {
    if (node.id) { steps.unshift(`#${CSS.escape(node.id)}`); return steps.join(' > '); }
    const nth = [...(node.parentElement?.children ?? [])].indexOf(node) + 1;
    steps.unshift(`${node.localName}:nth-child(${nth})`);
    node = node.parentElement;
  }
  return [':scope', ...steps].join(' > ');
}

/** Counts that a cell carries for its layout. They change with its content and do not name it. */
const NOT_A_NAME = new Set(['data-total']);

/**
 * What a control is: its tag and data and those of everything around it, up to `root`.
 * Compared as a whole, because a near match is another task's button, and Enter on it
 * completes or moves that one.
 */
function identityOf(el: Element, root: Element): string {
  const steps: string[] = [];
  for (let node: Element | null = el; node && node !== root; node = node.parentElement) {
    const data = node.getAttributeNames().filter((name) => name === 'id' || name === 'popovertarget' || (name.startsWith('data-') && !NOT_A_NAME.has(name))).sort();
    steps.push([node.localName, ...data.map((name) => `${name}=${node!.getAttribute(name)}`)].join(' '));
  }
  return steps.join(' < ');
}

/** The one control with this identity; null if there is none, or several that cannot be told apart. */
function theOne(root: Element, tag: string, identity: string): HTMLElement | null {
  const same = [...root.querySelectorAll<HTMLElement>(tag)].filter((el) => identityOf(el, root) === identity);
  return same.length === 1 ? same[0]! : null;
}

/**
 * Runs `draw` and puts back what it took: the scroll of `root`, of everything
 * in it and around it, and the focus on a control inside it. A control that cannot
 * be told for certain gets no focus; the page's own choice then stands.
 */
export async function keepPlace(root: HTMLElement, draw: () => unknown): Promise<void> {
  const outer: Element[] = [];
  for (let node = root.parentElement; node; node = node.parentElement) outer.push(node);
  const scrolled = (el: Element) => el.scrollTop !== 0 || el.scrollLeft !== 0;
  // At 0 as well, where there is something to scroll: a day read from midnight stays
  // there although the view scrolls to its own hour on every redraw (#3937).
  const scrolls = (el: Element) => scrolled(el) || el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth;
  const inner = [root, ...root.querySelectorAll('*')].filter(scrolls)
    .map((el) => ({ path: el === root ? null : pathOf(el, root), top: el.scrollTop, left: el.scrollLeft }));
  const around = outer.filter(scrolled).map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft }));
  const active = document.activeElement;
  const focused = active && active !== root && root.contains(active) ? { tag: active.localName, identity: identityOf(active, root) } : null;
  const focus = focused && theOne(root, focused.tag, focused.identity) ? focused : null;

  await draw();

  for (const { path, top, left } of inner) {
    const el = path === null ? root : root.querySelector(path);
    if (el) { el.scrollTop = top; el.scrollLeft = left; }
  }
  for (const { el, top, left } of around) { el.scrollTop = top; el.scrollLeft = left; }
  if (focus && document.activeElement !== active) theOne(root, focus.tag, focus.identity)?.focus({ preventScroll: true });
}
