// A facade hides every template behind it from the template rules.
import { html, render } from 'lit-html';
export { html as template } from 'lit-html'; // unsafe-10
export * from 'lit-html'; // unsafe-11
export { render }; // unsafe-12
export const h = html; // unsafe-14
export default render; // unsafe-15
export { later }; // unsafe-16
const later = html;
export const notLit = (s: string) => s;
export { repeat } from 'lit-html/directives/repeat.js';
export const draw = (el: HTMLElement) => render(html`<p></p>`, el);
