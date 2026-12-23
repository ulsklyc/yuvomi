/**
 * Module: settings components - the row, switch, dropzone, status and disclosure builders
 * Purpose: the markup helpers of the settings sheets (public/settings/pages/*.js). The `*Html()`
 *          helpers return strings; the `create*()` helpers draw a template (lit-html) and return
 *          its DOM node; `bindInstantSwitch()`, `wireFileDropzone()` and `bindDisclosure()` attach behaviour.
 * Dependencies: /i18n.js, /utils/html.ts, /components/toggle-row.ts, /utils/html-attrs.ts,
 *          /utils/form-row.ts, /utils/friendly-error.ts, /utils/hint-fold.ts (re-export).
 */
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { elementsOf, foreign, type Markup } from '/utils/lit-draw.ts';
import { esc } from '/utils/html.ts';
import { toggleRowHtml, type ToggleRowOptions } from '/components/toggle-row.ts';
import { attrsHtml, type AttrValue } from '/utils/html-attrs.ts';
import { formRowHtml } from '/utils/form-row.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';

/** What a template binds as content: a node, or a value that becomes text. */
type ContentValue = Node | string | number | boolean | null | undefined;

let settingRowIdCounter = 0;

interface DisclosureOptions {
  id: string;
  summary: ContentValue;
  expanded?: boolean;
  content: ContentValue;
}

export function createDisclosure({
  id,
  summary,
  expanded = false,
  content,
}: DisclosureOptions): HTMLElement {
  const toggle = (event: Event) => {
    const trigger = event.currentTarget as HTMLElement;
    const nextExpanded = trigger.getAttribute('aria-expanded') !== 'true';
    trigger.setAttribute('aria-expanded', String(nextExpanded));
    (trigger.nextElementSibling as HTMLElement).hidden = !nextExpanded;
  };
  const [section] = elementsOf(html`<section class="settings-disclosure"
    ><button type="button" class="settings-disclosure__trigger" id="${id}-trigger" aria-controls="${id}-panel" aria-expanded="${String(expanded)}" @click=${toggle}
      >${summary}<i class="settings-disclosure__icon" data-lucide="chevron-down" aria-hidden="true"></i
    ></button
    ><div class="settings-disclosure__panel" id="${id}-panel" aria-labelledby="${id}-trigger" ?hidden=${!expanded}>${content}</div
  ></section>`);
  return section;
}

// The explanation with "Mehr dazu" (more about it) has been a shared building block since R24
// (utils/hint-fold.ts); the settings keep importing it from here.
export { hintFoldHtml } from '/utils/hint-fold.ts';

/**
 * A SWITCH TAKES EFFECT AT ONCE (component canon "Schalter in Einstellungen", re-critique
 * 2026-09-28 R15 A7 P1-1). Even when it sits in a form with "Speichern" (Save): flipping it saves,
 * and an error flips it back. The element carries `data-instant-save` in its markup for this: the
 * leave guard (settings/dirty-guard.ts) recognises it by that and does not treat it as an open,
 * unsaved state. The same pattern as the instant savers in modules-options.js, only once instead
 * of per sheet.
 *
 * @param input the switch element (null when there is none)
 * @param options.save persists the new value; a rejected promise flips the switch back
 * @param options.savedMessage toast shown after saving
 * @param options.onRevert brings the dependent state in line after a flip-back (optional)
 */
export function bindInstantSwitch(
  input: HTMLInputElement | null,
  { save, savedMessage, onRevert = () => {} }: {
    save: (checked: boolean) => Promise<unknown>;
    savedMessage: string;
    onRevert?: (checked: boolean) => void;
  },
): void {
  if (!input) return;
  input.addEventListener('change', async () => {
    const value = input.checked;
    input.disabled = true;
    try {
      await save(value);
      showToast(savedMessage, 'success');
    } catch (error) {
      input.checked = !value;
      onRevert(!value);
      showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
    } finally {
      if (input.isConnected) input.disabled = false;
    }
  });
}

/**
 * The switch of `toggleRowHtml({ control: 'switch' })` as a lit-html template, for a row that is
 * drawn again while its switch stands: the node stays, and with it the focus. The same nodes and
 * classes (test:settings-navigation holds the two together). The caller writes the `<input>`,
 * because lit binds no attribute names and the state needs its own bindings.
 */
export function switchTemplate({ label, labelVisible = true, className = '', input }: {
  label: string;
  labelVisible?: boolean;
  className?: string;
  input: Markup;
}): Markup {
  return html`<label class="${classes('toggle-row toggle-row--switch', className)}"
    ><span class="${classes('toggle-row__label', !labelVisible && 'sr-only')}">${label}</span
    ><span class="toggle">${input}<span class="toggle__track" aria-hidden="true"></span></span
  ></label>`;
}

interface SettingRowOptions {
  label: string;
  labelFor?: string | null;
  labelId?: string | null;
  labelExtra?: string;
  description?: string;
  descriptionId?: string | null;
  control?: string;
  extra?: string;
  stacked?: boolean;
  field?: boolean;
  className?: string;
  attrs?: Record<string, string | number | boolean | null>;
}

/**
 * THE GROUPED ROW AS MARKUP (critique 2026-10-07, R17 E9).
 *
 * Until then every option in the settings carried its own card: the Darstellung (appearance) sheet
 * showed ten settings in eight cards (1650px, three of them on the first screen), while "Aktive
 * Module" (active modules) next to it already had the form that Apple's Settings use - ONE carrier
 * per section, with rows inside it that have the label on the left and the control on the right.
 * These two helpers are that row; the carrier is `<div class="row-carrier settings-group">`, and a
 * hint for the whole group sits underneath it as `.settings-group__footer`.
 *
 * `createSettingRow()` below builds the same row as a node; the sheets write their markup as a
 * string, so there is a string form too. Texts (`label`, `description`) go through `esc()`;
 * `control` and `extra` are markup from the caller.
 *
 * @param options.label
 * @param options.labelFor id of the control - then the label is a `<label for>`
 * @param options.labelExtra raw HTML after the label, e.g. `REQUIRED_MARK`
 * @param options.labelId id on the label, for `aria-labelledby` of a group
 * @param options.description secondary line: a hint that concerns THIS row only
 * @param options.descriptionId
 * @param options.control markup of the control
 * @param options.extra markup under the text (error line, hidden extra hint)
 * @param options.stacked the control goes UNDER the text: segments and chip groups, which cannot stand next to a label
 * @param options.field the row carries the field error (see below)
 * @param options.className
 * @param options.attrs
 */
export function settingRowHtml({
  label,
  labelFor = null,
  labelId = null,
  labelExtra = '',
  description = '',
  descriptionId = null,
  control = '',
  extra = '',
  stacked = false,
  field = false,
  className = '',
  attrs = {},
}: SettingRowOptions): string {
  // `field`: the row carries a field error (reportFieldError, components/modal.js) - the message
  // then stands under the row, across both columns, instead of squeezing the field (layout.css,
  // `.form-row`).
  // THE SETTINGS ROW IS A FORM ROW (R18, 2026-10-07): the same building block as in the entry
  // dialogs (utils/form-row.ts). The classes `settings-setting-row*` stay in front - settings.css
  // takes the sheet's measures from them - `form-row*` comes along and brings what the row holds:
  // the borderless select, the date as a value, the composite field.
  return formRowHtml({
    label, labelFor, labelId, labelExtra, description, descriptionId, control, extra, stacked, field, className, attrs,
    variant: 'settings-setting-row',
  });
}

interface SettingSwitchRowOptions extends ToggleRowOptions {
  description?: string;
  descriptionId?: string | null;
  extra?: string;
  rowAttrs?: Record<string, AttrValue>;
  [option: string]: any;
}

/**
 * The switch row of a group: `toggleRowHtml({ control: 'switch' })` stays the label and therefore
 * the hit area of the whole row; the secondary line sits BELOW it and outside the label, otherwise a
 * screen reader would read the hint as part of the name. It is linked through `aria-describedby`.
 *
 * Takes the same options as `toggleRowHtml()`, plus `description`, `descriptionId` and `extra`.
 */
export function settingSwitchRowHtml({ description = '', descriptionId = null, extra = '', rowAttrs = {}, ...toggle }: SettingSwitchRowOptions): string {
  const attrs = { ...(toggle.attrs ?? {}) };
  if (description && descriptionId && !attrs['aria-describedby']) attrs['aria-describedby'] = descriptionId;
  const descriptionHtml = description
    ? `<p class="settings-setting-row__description"${attrsHtml({ id: descriptionId })}>${esc(String(description))}</p>`
    : '';
  return `<div class="settings-setting-row settings-setting-row--switch"${attrsHtml(rowAttrs)}>`
    + toggleRowHtml({ ...toggle, control: 'switch', attrs })
    + descriptionHtml
    + extra
    + '</div>';
}

/** What a row template takes as control or extra: a template, or foreign markup. */
type RowContent = unknown;

interface SettingRowTemplateOptions extends Omit<SettingRowOptions, 'labelExtra' | 'control' | 'extra' | 'attrs'> {
  labelExtra?: RowContent;
  control?: RowContent;
  extra?: RowContent;
  id?: string | null;
  hidden?: boolean;
}

const classes = (...names: Array<string | false>) => names.filter(Boolean).join(' ');

/** The row both templates below draw; `base` holds the class of every part, `settings-setting-row` in front in a sheet. */
function rowTemplate(base: '' | 'settings-setting-row', {
  label,
  labelFor = null,
  labelId = null,
  labelExtra = nothing,
  description = '',
  descriptionId = null,
  control = nothing,
  extra = nothing,
  stacked = false,
  field = false,
  className = '',
  id = null,
  hidden = false,
}: SettingRowTemplateOptions): Markup {
  const part = (name: string) => classes(base && `${base}${name}`, `form-row${name}`);
  const rowClass = classes(base, stacked && base && `${base}--stacked`, 'form-row', stacked && 'form-row--stacked', field && 'form-field', className);
  const name = labelFor
    ? html`<label class="${part('__label')}" id=${labelId ?? nothing} for="${labelFor}">${label}${labelExtra}</label>`
    : html`<span class="${part('__label')}" id=${labelId ?? nothing}>${label}${labelExtra}</span>`;
  const hint = description
    ? html`<p class="${part('__description')}" id=${descriptionId ?? nothing}>${description}</p>`
    : nothing;
  return html`<div class="${rowClass}" id=${id ?? nothing} ?hidden=${hidden}
    ><div class="${part('__copy')}">${name}${hint}${extra}</div
    ><div class="${part('__control')}">${control}</div
  ></div>`;
}

/**
 * `settingRowHtml()` as a lit-html template, for the sheets drawn with lit: the same nodes and
 * classes (test:settings-navigation holds the two together). Texts are bound, so a caller
 * passes them raw, without `esc()`. lit binds no attribute names, therefore the row takes the
 * attributes the sheets set (`id`, `hidden`) by name instead of a map.
 */
export function settingRowTemplate({ labelExtra = nothing, ...row }: SettingRowTemplateOptions): Markup {
  return rowTemplate('settings-setting-row', { labelExtra, ...row });
}

/** `formRowHtml()` (utils/form-row.ts) as a lit-html template: the same row in a dialog of a sheet. */
export function formRowTemplate({ labelExtra = nothing, ...row }: SettingRowTemplateOptions): Markup {
  return rowTemplate('', { labelExtra, ...row });
}

interface SettingSwitchRowTemplateOptions extends Omit<ToggleRowOptions, 'control'> {
  description?: string;
  descriptionId?: string | null;
  extra?: RowContent;
}

/**
 * `settingSwitchRowHtml()` as a lit-html template. The switch itself is the shared string row
 * (components/toggle-row.ts) and enters as foreign markup: a sheet draws it once and changes it
 * through its properties (`checked`, `disabled`), as before.
 */
export function settingSwitchRowTemplate({ description = '', descriptionId = null, extra = nothing, ...toggle }: SettingSwitchRowTemplateOptions): Markup {
  const attrs = { ...(toggle.attrs ?? {}) };
  if (description && descriptionId && !attrs['aria-describedby']) attrs['aria-describedby'] = descriptionId;
  return html`<div class="settings-setting-row settings-setting-row--switch"
    >${foreign(toggleRowHtml({ ...toggle, control: 'switch', attrs }))}${description
      ? html`<p class="settings-setting-row__description" id=${descriptionId ?? nothing}>${description}</p>`
      : nothing}${extra}</div>`;
}

/** An option of a `<select>` that may stand under an account or provider. */
export interface GroupedOption {
  value: string;
  label: string;
  group?: string | null;
}

/** The options of a target select; neighbours with the same group share one `<optgroup>`. */
export function groupedOptionsTemplate(options: GroupedOption[], current: string): Markup {
  const runs: Array<{ group: string | null; options: GroupedOption[] }> = [];
  for (const option of options) {
    const group = option.group || null;
    if (!runs.length || runs[runs.length - 1].group !== group) runs.push({ group, options: [] });
    runs[runs.length - 1].options.push(option);
  }
  return html`${runs.map((run) => {
    const items = run.options.map((option) => html`<option value="${option.value}" ?selected=${option.value === current}>${option.label}</option>`);
    return run.group ? html`<optgroup label="${run.group}">${items}</optgroup>` : items;
  })}`;
}

/**
 * ONE FILE PICKER (critique R23, D8, G6-2): the drop zone of the backup - a large label over the
 * hidden `input[type=file]`, with dropping by drag and the chosen file underneath. The native field
 * ("choose file, none selected") stood next to it as a second dialect.
 *
 * @param opts.id
 * @param opts.inputId
 * @param opts.accept
 * @param opts.title
 * @param opts.titleTouch title on touch devices
 * @param opts.hint
 * @param opts.icon Lucide icon name
 */
export function fileDropzone({ id, inputId, accept, title, titleTouch = title, hint = '', icon = 'upload-cloud' }: {
  id: string;
  inputId: string;
  accept: string;
  title: string;
  titleTouch?: string;
  hint?: string;
  icon?: string;
}): Markup {
  return html`<label class="settings-backup-dropzone" id="${id}" for="${inputId}"
    ><i data-lucide="${icon}" aria-hidden="true"></i
    ><span><span class="u-pointer-only">${title}</span><span class="u-touch-only">${titleTouch}</span></span
    >${hint ? html`<small>${hint}</small>` : nothing
  }</label
  ><input class="sr-only" type="file" id="${inputId}" accept="${accept}"
  ><div class="settings-backup-file" data-dropzone-file="${inputId}" hidden></div>`;
}

/**
 * Wires `fileDropzone`: dragging highlights the zone, dropping puts the file into the field,
 * and the chosen file stands under the zone. `onFile(file|null)` gets every change. Returns
 * `reset()` (call it after `form.reset()`).
 */
export function wireFileDropzone(root: ParentNode, inputId: string, { onFile = () => {}, describe = (file) => file.name }: {
  onFile?: (file: File | null) => void;
  describe?: (file: File) => string;
} = {}): { reset(): void } {
  const input = root.querySelector<HTMLInputElement>(`#${inputId}`);
  const dropzone = input?.previousElementSibling as HTMLElement | null | undefined;
  const selected = root.querySelector<HTMLElement>(`[data-dropzone-file="${inputId}"]`);
  if (!input || !dropzone) return { reset() {} };
  const show = (file: File | null | undefined) => {
    if (selected) {
      selected.hidden = !file;
      selected.textContent = file ? describe(file) : '';
    }
    onFile(file ?? null);
  };
  input.addEventListener('change', () => show(input.files?.[0]));
  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('settings-backup-dropzone--active');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('settings-backup-dropzone--active'));
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('settings-backup-dropzone--active');
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    show(file);
  });
  return { reset: () => show(null) };
}

export function createSettingRow({ label, description, control }: {
  label: string | null | undefined;
  description?: string | null;
  control?: Element | null;
}): HTMLElement {
  const rowId = `settings-setting-row-${++settingRowIdCounter}`;
  const formControl = control?.matches?.('input, select, textarea, button')
    ? control
    : control?.querySelector?.('input, select, textarea, button') ?? null;

  if (formControl && !formControl.id) {
    formControl.id = `${rowId}-control`;
  }

  const descriptionId = `${rowId}-description`;
  if (description && formControl) {
    const describedBy = (formControl.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(Boolean);
    if (!describedBy.includes(descriptionId)) describedBy.push(descriptionId);
    formControl.setAttribute('aria-describedby', describedBy.join(' '));
  }

  // The same class pairs as `settingRowHtml()` (utils/form-row.ts).
  const title = String(label ?? '');
  const [row] = elementsOf(html`<div class="settings-setting-row form-row"
    ><div class="settings-setting-row__copy form-row__copy"
      >${formControl
        ? html`<label class="settings-setting-row__label form-row__label" for="${formControl.id}">${title}</label>`
        : html`<div class="settings-setting-row__label form-row__label">${title}</div>`
      }${description
        ? html`<p class="settings-setting-row__description form-row__description" id="${descriptionId}">${String(description)}</p>`
        : nothing}</div
    ><div class="settings-setting-row__control form-row__control">${control}</div
  ></div>`);
  return row;
}

export function createStatusSummary({
  title,
  status,
  details = [],
  action = null,
  tone = 'neutral',
  // Heading level, not size: the size comes from `settings-status-summary__title`. Sheets where the
  // summary sits directly under the leaf title need 2, otherwise the outline jumps from h1 to h3.
  level = 3,
}: {
  title: string | null | undefined;
  status: string | null | undefined;
  details?: Array<string | { text?: string; key?: string }>;
  action?: Node | null;
  tone?: string;
  level?: number;
}): HTMLElement {
  const allowedTones = new Set(['neutral', 'success', 'warning', 'danger']);
  const resolvedTone = allowedTones.has(tone) ? tone : 'neutral';
  const name = String(title ?? '');
  // Details are either a string or { text, key }. The key makes a row addressable, so callers
  // can update it later without rebuilding the card.
  const lines = details.map((detail) => (detail && typeof detail === 'object'
    ? { text: String(detail.text ?? ''), key: detail.key }
    : { text: String(detail), key: undefined }));
  const [summary] = elementsOf(html`<section class="settings-status-summary settings-status-summary--${resolvedTone}"
    >${level === 2
      ? html`<h2 class="settings-status-summary__title">${name}</h2>`
      : html`<h3 class="settings-status-summary__title">${name}</h3>`
    }<p class="settings-status-summary__status">${String(status ?? '')}</p
    >${lines.length
      ? html`<ul class="settings-status-summary__details">${lines.map(({ text, key }) => html`<li data-key=${key || nothing}>${text}</li>`)}</ul>`
      : nothing
    }${action && typeof action.nodeType === 'number'
      ? html`<div class="settings-status-summary__action">${action}</div>`
      : nothing
  }</section>`);
  return summary;
}

/** One line of an info grid: a label, a value (text, a node, or code), and an optional tone. */
interface InfoRowOptions {
  label?: unknown;
  value?: unknown;
  tone?: 'success' | 'danger' | 'warning' | null;
  code?: boolean;
}

export function createInfoRow({ label, value, tone = null, code = false }: InfoRowOptions): HTMLDivElement {
  const toned = tone != null && ['success', 'danger', 'warning'].includes(tone) ? ` settings-info-value--${tone}` : '';
  const maybeNode = value as { nodeType?: unknown } | null;
  const isNode = maybeNode != null && typeof maybeNode === 'object' && typeof maybeNode.nodeType === 'number';
  const text = String(value ?? '');
  const shown = isNode ? value as Node : code ? html`<code>${text}</code>` : text;
  const [row] = elementsOf(html`<div class="settings-info-row"
    ><span class="settings-info-label">${String(label ?? '')}</span
    ><span class="settings-info-value${toned}">${shown}</span
  ></div>`);
  return row as HTMLDivElement;
}

export function createInfoList(rows: Array<InfoRowOptions | Node | null | undefined> = []): HTMLElement {
  const [grid] = elementsOf(html`<div class="settings-info-grid">${rows
    .filter((row) => row != null)
    .map((row) => (typeof (row as Node).nodeType === 'number' ? row as Node : createInfoRow(row as InfoRowOptions)))}</div>`);
  return grid;
}

export function createInlineError(message: string | null | undefined): HTMLElement {
  const [error] = elementsOf(html`<p class="settings-inline-error" role="alert">${String(message ?? '')}</p>`);
  return error;
}

export function createRetryState({ message, onRetry }: {
  message: string | null | undefined;
  onRetry?: () => unknown;
}): HTMLElement {
  const retry = async (event: Event) => {
    // `currentTarget` is gone after the first await.
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      await onRetry?.();
    } catch (error) {
      console.error('[Settings] Retry failed:', error);
    } finally {
      button.disabled = false;
    }
  };
  const [state] = elementsOf(html`<div class="settings-retry-state"
    >${createInlineError(message)
    }<button type="button" class="btn btn--secondary settings-retry-state__button" @click=${retry}>${t('settings.retry')}</button
  ></div>`);
  return state;
}

/**
 * Wires the expandable field of a module row (kitchen).
 *
 * The same code stood word for word in both module sheets (audit 2026-08-16). It is not a sheet
 * detail but the behaviour of a shared component: the same trigger, the same panel, the same
 * `aria-expanded` coupling.
 *
 * `aria-controls` belongs to it and was missing from both versions: the trigger said "I am
 * expanded" but not WHAT. The id is assigned here, so that no sheet has to invent one itself.
 */
export function bindDisclosure(container: ParentNode, { triggerSelector, panelSelector, id }: {
  triggerSelector: string;
  panelSelector: string;
  id?: string;
}): void {
  const trigger = container.querySelector<HTMLElement>(triggerSelector);
  const panel = container.querySelector<HTMLElement>(panelSelector);
  if (!trigger || !panel) return;

  if (id && !panel.id) {
    panel.id = id;
    trigger.setAttribute('aria-controls', id);
  }

  trigger.addEventListener('click', () => {
    const expanded = trigger.getAttribute('aria-expanded') === 'true';
    trigger.setAttribute('aria-expanded', String(!expanded));
    panel.hidden = expanded;
  });
}

/**
 * Status word of a third-party module row.
 *
 * It lives here and not in one of the two module sheets: both show the same row, only with different
 * controls. A sheet that imported it from the other one would also pull in the wrong module when opened.
 */
export function thirdPartyStatusLabel(module: { status?: string | null; enabled?: boolean | null }): string {
  if (module.status === 'error') return t('settings.thirdPartyModulesStatusError');
  return module.enabled
    ? t('settings.thirdPartyModulesStatusEnabled')
    : t('settings.thirdPartyModulesStatusDisabled');
}
