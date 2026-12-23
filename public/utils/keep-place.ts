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

/** A control named by its row and its own attributes: rows move, their data stays. */
function nameOf(el: Element): string {
  const attrs = (node: Element) => [...node.attributes]
    .filter((a) => a.name === 'id' || /^data-(id|swipe-id|md-id|date|action|group-toggle)$/.test(a.name))
    .map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
  const row = el.parentElement?.closest('[data-id], [data-swipe-id], [data-md-id], [data-date]');
  return `${row ? `${attrs(row)} ` : ''}${el.localName}${attrs(el)}`;
}

/**
 * Runs `draw` and puts back what it took: the scroll of `root`, of everything
 * in it and around it, and the focus on a control inside it.
 */
export async function keepPlace(root: HTMLElement, draw: () => unknown): Promise<void> {
  const outer: Element[] = [];
  for (let node = root.parentElement; node; node = node.parentElement) outer.push(node);
  const scrolled = (el: Element) => el.scrollTop !== 0 || el.scrollLeft !== 0;
  const inner = [root, ...root.querySelectorAll('*')].filter(scrolled)
    .map((el) => ({ path: el === root ? null : pathOf(el, root), top: el.scrollTop, left: el.scrollLeft }));
  const around = outer.filter(scrolled).map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft }));
  const active = document.activeElement;
  const focus = active && root.contains(active) ? nameOf(active) : null;

  await draw();

  for (const { path, top, left } of inner) {
    const el = path === null ? root : root.querySelector(path);
    if (el) { el.scrollTop = top; el.scrollLeft = left; }
  }
  for (const { el, top, left } of around) { el.scrollTop = top; el.scrollLeft = left; }
  if (focus && (!active?.isConnected || document.activeElement !== active)) {
    root.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  }
}
