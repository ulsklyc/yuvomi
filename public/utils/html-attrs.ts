/**
 * Module: attributes of a markup string, through one escape path (phase 4, R1)
 * Purpose: `attrsHtml()` writes an attribute map as ` name="value"` pairs for markup built as a
 *          string: every value goes through `esc()`, `true` writes a boolean attribute, and
 *          `false`, `null` and `undefined` leave the attribute out. A caller passes id, name,
 *          value, data-* or aria-* here instead of hard-coding them, so there is exactly one
 *          escape path. utils/form-row.js, period-stepper.js, row-action.js and time-grid.js
 *          still carry private copies with the same behaviour; they move to this module with
 *          their files (R5).
 * Dependencies: /utils/html.js (esc).
 */
import { esc } from '/utils/html.js';

/** An attribute value; `true` writes a boolean attribute, `false` and `null` leave it out. */
export type AttrValue = string | number | boolean | null | undefined;

export function attrsHtml(attrs: Record<string, AttrValue> | null | undefined): string {
  return Object.entries(attrs ?? {})
    .filter(([, value]) => value !== false && value != null)
    .map(([name, value]) => (value === true ? ` ${name}` : ` ${name}="${esc(String(value))}"`))
    .join('');
}
