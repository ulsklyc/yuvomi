/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { esc } from '/utils/html.js';

export const option = (value, label, selected = false) => `<option value="${esc(String(value ?? ''))}"${selected ? ' selected' : ''}>${esc(label)}</option>`;

export function formData(form) {
  return Object.fromEntries(new FormData(form));
}

export function formValue(form, name, fallback = '') {
  return form.elements?.namedItem(name)?.value || form.querySelector('[name="' + name + '"]')?.value || fallback;
}
