/**
 * Module: the toggle row - one form for every boolean choice (phase 4, R1)
 * Purpose: `toggleRowHtml()` draws a checkbox or a switch with its label, `formSwitchRowHtml()`
 *          the switch row of a dialog with its hint underneath. Before, each settings sheet had
 *          a form of its own (`toggle-row`, `settings-toggle`, the iOS switch of
 *          `toggle`/`toggle__track`, bare checkboxes) for the same choice (critique 2026-07-27).
 *          Moved out of settings/components.ts: filter sheets, dialogs and the fasting controls
 *          use these rows as well, so they are a shared component, not part of the settings.
 *          The rows are strings because their callers still build markup as strings; they
 *          move to lit-html with those callers.
 * Dependencies: /nav-icons.js (module icons), /utils/html.ts, /utils/color.ts, /utils/html-attrs.ts.
 */
import { moduleIconHTML } from '/nav-icons.ts';
import { esc } from '/utils/html.ts';
import { getReadableTextColor, safeHexColor } from '/utils/color.ts';
import { attrsHtml, type AttrValue } from '/utils/html-attrs.ts';

export interface ToggleRowOptions {
  label: string;
  checked?: boolean;
  disabled?: boolean;
  className?: string;
  /**
   * Icon before the text. The name goes through `moduleIconHTML`: a module glyph comes from
   * Yuvomi's set, anything else as a Lucide placeholder (which, as everywhere, needs a
   * `lucide.createIcons()` after it is inserted).
   */
  icon?: string | null;
  /** Rows whose context already names the switch (module lists) carry their label for screen readers only. */
  labelVisible?: boolean;
  /**
   * A colour disc instead of an icon, for rows whose subject HAS a colour of its own (a person,
   * a calendar layer). It takes a COLOUR and builds the disc itself instead of passing finished
   * markup through: a `swatchHtml` parameter would be a second escape path next to `attrs`.
   * The colour stands as a disc NEXT TO the text, never as a surface under it - the solid-tone
   * rule for free user colours (DESIGN.md): no ink carries on a freely chosen lightness.
   * `swatchLabel` fills it with initials where it is large enough.
   */
  swatchColor?: string | null;
  swatchLabel?: string;
  /**
   * Switch or check (component canon, 2026-09-26). A boolean SETTING is a switch as in Apple's
   * Settings: the state on the right, the label on the left, and flipping it acts at once. The
   * native 18px checkbox stays the default because the same row carries filter sheets
   * (calendar, tasks), whose rows are a SELECTION. `'switch'` draws the shared `.toggle` track
   * and `role="switch"`; the node stays an `input[type=checkbox]`, so readers (`.checked`,
   * `change`) do not change. Ratchet: test:control-dialect "settings-checkbox".
   */
  control?: 'checkbox' | 'switch';
  attrs?: Record<string, AttrValue>;
}

export function toggleRowHtml({
  label,
  checked = false,
  disabled = false,
  className = '',
  icon = null,
  labelVisible = true,
  swatchColor = null,
  swatchLabel = '',
  control = 'checkbox',
  attrs = {},
}: ToggleRowOptions): string {
  const isSwitch = control === 'switch';
  const rowClass = ['toggle-row', isSwitch ? 'toggle-row--switch' : '', className].filter(Boolean).join(' ');
  const iconHtml = icon ? moduleIconHTML(icon) : '';
  // The ink is computed, not set. `--color-ink-on-vivid` holds for CURATED tones whose
  // lightness is known; a freely chosen colour has no guaranteed ink. The avatar stack
  // (components/user-multi-select.ts) does the same computation, and two answers to the same
  // question would be the split that #891 cleaned up in three places.
  const swatchHex = swatchColor ? safeHexColor(swatchColor) : null;
  const swatchHtml = swatchHex
    ? `<span class="toggle-row__swatch" aria-hidden="true"`
      + ` style="--swatch-color:${swatchHex};color:${getReadableTextColor(swatchHex)}">`
      + `${esc(String(swatchLabel ?? ''))}</span>`
    : '';
  const labelClass = labelVisible ? '' : ' class="sr-only"';
  if (isSwitch) {
    const textClass = labelVisible ? 'toggle-row__label' : 'toggle-row__label sr-only';
    return `<label class="${rowClass}">`
      + iconHtml
      + swatchHtml
      + `<span class="${textClass}">${esc(String(label ?? ''))}</span>`
      + '<span class="toggle">'
      + `<input type="checkbox" role="switch"${attrsHtml({ ...attrs, checked, disabled })}>`
      + '<span class="toggle__track" aria-hidden="true"></span>'
      + '</span>'
      + '</label>';
  }
  return `<label class="${rowClass}">`
    + `<input type="checkbox"${attrsHtml({ ...attrs, checked, disabled })}>`
    + iconHtml
    + swatchHtml
    + `<span${labelClass}>${esc(String(label ?? ''))}</span>`
    + '</label>';
}

export interface FormSwitchRowOptions extends ToggleRowOptions {
  hint?: string;
  hintId?: string | null;
}

/**
 * The switch row of a DIALOG (R19, settings B7): `toggleRowHtml` as a row of the dialog's
 * `.form-rows` carrier (utils/form-row.ts), the hint underneath and linked through
 * `aria-describedby`. The counterpart of `settingSwitchRowTemplate` (settings/components.ts) for
 * the sheets, where the group (`.settings-group`) carries its own measures.
 */
export function formSwitchRowHtml({ hint = '', hintId = null, ...toggle }: FormSwitchRowOptions): string {
  const attrs = { ...(toggle.attrs ?? {}) };
  if (hint && hintId && !attrs['aria-describedby']) attrs['aria-describedby'] = hintId;
  return '<div class="form-switch">'
    + toggleRowHtml({ ...toggle, control: 'switch', attrs })
    + (hint ? `<p class="form-hint form-switch__hint"${attrsHtml({ id: hintId })}>${esc(String(hint))}</p>` : '')
    + '</div>';
}
