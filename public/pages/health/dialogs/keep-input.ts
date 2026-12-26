/**
 * Redraws the row editor of a dialog without losing what stands in its form.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

/**
 * An undo or a failed delete puts a row back while the person may be typing the
 * next one: every draw makes fresh fields, so their values and the focus are
 * carried over (#3698).
 */
export function redrawKeepingInput(host: Element, fields: string[], redraw: () => void) {
  const field = (sel: string) => host.querySelector<HTMLInputElement>(sel);
  const typed = fields.map((sel) => field(sel)?.value);
  const active = host.ownerDocument?.activeElement;
  // The time field is a custom element: the focus stands on the input inside it.
  const focused = fields.find((sel) => active?.closest?.(sel));
  redraw();
  fields.forEach((sel, i) => {
    const el = field(sel);
    if (el && typed[i] !== undefined) el.value = typed[i];
  });
  if (focused) field(focused)?.focus();
}
