/**
 * Module: settings components - the row, switch, dropzone, status and disclosure builders
 * Purpose: the markup helpers of the settings sheets (public/settings/pages/*.js). The `*Html()`
 *          helpers return strings, `createSettingRow()` and the `create*()` helpers return DOM
 *          nodes; `bindInstantSwitch()`, `wireFileDropzone()` and `bindDisclosure()` attach behaviour.
 * Dependencies: /i18n.js, /utils/html.js, /components/toggle-row.ts, /utils/html-attrs.ts,
 *          /utils/form-row.js, /utils/friendly-error.js, /utils/hint-fold.js (re-export).
 */
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { toggleRowHtml, type ToggleRowOptions } from '/components/toggle-row.ts';
import { attrsHtml, type AttrValue } from '/utils/html-attrs.ts';
import { formRowHtml } from '/utils/form-row.js';
import { errorSentence } from '/utils/friendly-error.js';
import { showToast } from '/utils/toast-show.js';

/** Anything `appendContent()` writes into a container: a node, or a value that becomes text. */
type ContentValue = Node | string | number | boolean | null | undefined;

let settingRowIdCounter = 0;

function appendContent(container: HTMLElement, content: ContentValue): void {
  if (content == null) return;
  if (typeof content === 'object' && typeof content.nodeType === 'number') {
    container.appendChild(content);
    return;
  }
  container.appendChild(document.createTextNode(String(content)));
}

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
  const section = document.createElement('section');
  section.className = 'settings-disclosure';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.id = `${id}-trigger`;
  trigger.className = 'settings-disclosure__trigger';
  trigger.setAttribute('aria-controls', `${id}-panel`);
  trigger.setAttribute('aria-expanded', String(expanded));
  appendContent(trigger, summary);

  const icon = document.createElement('i');
  icon.className = 'settings-disclosure__icon';
  icon.dataset.lucide = 'chevron-down';
  icon.setAttribute('aria-hidden', 'true');
  trigger.appendChild(icon);

  const panel = document.createElement('div');
  panel.id = `${id}-panel`;
  panel.className = 'settings-disclosure__panel';
  panel.setAttribute('aria-labelledby', trigger.id);
  panel.hidden = !expanded;
  appendContent(panel, content);

  trigger.addEventListener('click', () => {
    const nextExpanded = trigger.getAttribute('aria-expanded') !== 'true';
    trigger.setAttribute('aria-expanded', String(nextExpanded));
    panel.hidden = !nextExpanded;
  });

  section.append(trigger, panel);
  return section;
}

// The explanation with "Mehr dazu" (more about it) has been a shared building block since R24
// (utils/hint-fold.js); the settings keep importing it from here.
export { hintFoldHtml } from '/utils/hint-fold.js';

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

export function createToggleRow(options: ToggleRowOptions): Element | null {
  const host = document.createElement('div');
  host.insertAdjacentHTML('afterbegin', toggleRowHtml(options));
  return host.firstElementChild;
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
  // dialogs (utils/form-row.js). The classes `settings-setting-row*` stay in front - settings.css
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

/**
 * ONE FILE PICKER (critique R23, D8, G6-2): the drop zone of the backup - a large label over the
 * hidden `input[type=file]`, with dropping by drag and the chosen file underneath. The native field
 * ("choose file, none selected") stood next to it as a second dialect. Texts go through `esc()`.
 *
 * @param opts.id
 * @param opts.inputId
 * @param opts.accept
 * @param opts.title
 * @param opts.titleTouch title on touch devices
 * @param opts.hint
 * @param opts.icon Lucide icon name
 */
export function fileDropzoneHtml({ id, inputId, accept, title, titleTouch = title, hint = '', icon = 'upload-cloud' }: {
  id: string;
  inputId: string;
  accept: string;
  title: string;
  titleTouch?: string;
  hint?: string;
  icon?: string;
}): string {
  return `<label class="settings-backup-dropzone" id="${esc(id)}" for="${esc(inputId)}">`
    + `<i data-lucide="${esc(icon)}" aria-hidden="true"></i>`
    + `<span><span class="u-pointer-only">${esc(title)}</span><span class="u-touch-only">${esc(titleTouch)}</span></span>`
    + (hint ? `<small>${esc(hint)}</small>` : '')
    + '</label>'
    + `<input class="sr-only" type="file" id="${esc(inputId)}" accept="${esc(accept)}" />`
    + `<div class="settings-backup-file" data-dropzone-file="${esc(inputId)}" hidden></div>`;
}

/**
 * Wires `fileDropzoneHtml`: dragging highlights the zone, dropping puts the file into the field,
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

  // The same class pairs as `settingRowHtml()` (utils/form-row.js).
  const row = document.createElement('div');
  row.className = 'settings-setting-row form-row';

  const copy = document.createElement('div');
  copy.className = 'settings-setting-row__copy form-row__copy';

  const title = document.createElement(formControl ? 'label' : 'div') as HTMLLabelElement;
  title.className = 'settings-setting-row__label form-row__label';
  title.textContent = String(label ?? '');
  if (formControl) title.htmlFor = formControl.id;
  copy.appendChild(title);

  if (description) {
    const detail = document.createElement('p');
    detail.id = `${rowId}-description`;
    detail.className = 'settings-setting-row__description form-row__description';
    detail.textContent = String(description);
    copy.appendChild(detail);

    if (formControl) {
      const describedBy = (formControl.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter(Boolean);
      if (!describedBy.includes(detail.id)) describedBy.push(detail.id);
      formControl.setAttribute('aria-describedby', describedBy.join(' '));
    }
  }

  const controlContainer = document.createElement('div');
  controlContainer.className = 'settings-setting-row__control form-row__control';
  appendContent(controlContainer, control);

  row.append(copy, controlContainer);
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
  const summary = document.createElement('section');
  summary.className = `settings-status-summary settings-status-summary--${resolvedTone}`;

  const heading = document.createElement(level === 2 ? 'h2' : 'h3');
  heading.className = 'settings-status-summary__title';
  heading.textContent = String(title ?? '');

  const statusText = document.createElement('p');
  statusText.className = 'settings-status-summary__status';
  statusText.textContent = String(status ?? '');

  summary.append(heading, statusText);

  if (details.length) {
    const list = document.createElement('ul');
    list.className = 'settings-status-summary__details';
    for (const detail of details) {
      const item = document.createElement('li');
      // Details are either a string or { text, key }. The key makes a row addressable, so callers
      // can update it later without rebuilding the card.
      if (detail && typeof detail === 'object') {
        item.textContent = String(detail.text ?? '');
        if (detail.key) item.dataset.key = detail.key;
      } else {
        item.textContent = String(detail);
      }
      list.appendChild(item);
    }
    summary.appendChild(list);
  }

  if (action && typeof action.nodeType === 'number') {
    const actionContainer = document.createElement('div');
    actionContainer.className = 'settings-status-summary__action';
    actionContainer.appendChild(action);
    summary.appendChild(actionContainer);
  }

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
  const row = document.createElement('div');
  row.className = 'settings-info-row';

  const labelEl = document.createElement('span');
  labelEl.className = 'settings-info-label';
  labelEl.textContent = String(label ?? '');

  const valueEl = document.createElement('span');
  valueEl.className = 'settings-info-value';
  const allowedTones = new Set(['success', 'danger', 'warning']);
  if (tone != null && allowedTones.has(tone)) valueEl.classList.add(`settings-info-value--${tone}`);

  const maybeNode = value as { nodeType?: unknown } | null;
  if (maybeNode != null && typeof maybeNode === 'object' && typeof maybeNode.nodeType === 'number') {
    valueEl.appendChild(value as Node);
  } else if (code) {
    const codeEl = document.createElement('code');
    codeEl.textContent = String(value ?? '');
    valueEl.appendChild(codeEl);
  } else {
    valueEl.textContent = String(value ?? '');
  }

  row.append(labelEl, valueEl);
  return row;
}

export function createInfoList(rows: Array<InfoRowOptions | Node | null | undefined> = []): HTMLElement {
  const grid = document.createElement('div');
  grid.className = 'settings-info-grid';
  for (const row of rows) {
    if (row == null) continue;
    grid.appendChild(typeof (row as Node).nodeType === 'number' ? (row as Node) : createInfoRow(row as InfoRowOptions));
  }
  return grid;
}

export function createInlineError(message: string | null | undefined): HTMLElement {
  const error = document.createElement('p');
  error.className = 'settings-inline-error';
  error.setAttribute('role', 'alert');
  error.textContent = String(message ?? '');
  return error;
}

export function createRetryState({ message, onRetry }: {
  message: string | null | undefined;
  onRetry?: () => unknown;
}): HTMLElement {
  const state = document.createElement('div');
  state.className = 'settings-retry-state';
  state.appendChild(createInlineError(message));

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn--secondary settings-retry-state__button';
  button.textContent = t('settings.retry');
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await onRetry?.();
    } catch (error) {
      console.error('[Settings] Retry failed:', error);
    } finally {
      button.disabled = false;
    }
  });

  state.appendChild(button);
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
