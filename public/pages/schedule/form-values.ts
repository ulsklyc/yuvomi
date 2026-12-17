/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';

export const option = (value: string | number | null | undefined, label: string, selected = false): Markup => html`<option value="${String(value ?? '')}" ?selected=${selected}>${label}</option>`;

export function formData(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form));
}

export function formValue(form: HTMLFormElement, name: string, fallback = '') {
  return (form.elements?.namedItem(name) as HTMLInputElement | RadioNodeList | null | undefined)?.value || form.querySelector<HTMLInputElement>('[name="' + name + '"]')?.value || fallback;
}
