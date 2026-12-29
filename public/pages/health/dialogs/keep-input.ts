/**
 * Redraws the row editor of a dialog without losing what stands in its form.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

/**
 * An undo or a failed delete puts a row back while the person may be typing the
 * next one: every draw makes fresh fields, so their values and the focus are
 * carried over (#3698). With `edited`, only the fields it names keep their value;
 * the others show what the redraw brought.
 */
export function redrawKeepingInput(host: Element, fields: string[], redraw: () => void, edited: (sel: string) => boolean = () => true) {
  const field = (sel: string) => host.querySelector<HTMLInputElement>(sel);
  // The time picker exposes only a finished value. Unfinished text stays in the input inside it.
  const rawOf = (el: HTMLInputElement | null) => el?.querySelector?.<HTMLInputElement>('.ydp__input')?.value;
  const typed = fields.map((sel) => {
    const el = field(sel);
    return { value: edited(sel) ? el?.value : undefined, raw: rawOf(el) };
  });
  const active = host.ownerDocument?.activeElement;
  // The time field is a custom element: the focus stands on the input inside it.
  const focused = fields.find((sel) => active?.closest?.(sel));
  redraw();
  fields.forEach((sel, i) => {
    const el = field(sel);
    const snap = typed[i];
    if (!el || snap.value === undefined) return;
    el.value = snap.value;
    const raw = rawOf(el);
    if (snap.raw !== undefined && raw !== snap.raw) {
      const inner = el.querySelector<HTMLInputElement>('.ydp__input');
      if (inner) inner.value = snap.raw;
    }
  });
  if (focused) field(focused)?.focus();
}
