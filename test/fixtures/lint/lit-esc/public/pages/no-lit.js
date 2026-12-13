// A file without lit-html: esc() in a template literal is the string API, not this rule.
import { esc } from '../utils/html.js';
/** @param {TemplateStringsArray} strings @param {unknown[]} values */
const html = (strings, ...values) => String.raw(strings, ...values);
export const markup = html`<p>${esc('a & b')}</p>`;
