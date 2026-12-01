// A facade hides every template behind it from the template rules.
import { html, render } from 'lit-html';
export { html as template } from 'lit-html'; // unsafe-10
export * from 'lit-html/lit-html.js'; // unsafe-11
export { render }; // unsafe-12
export { repeat } from 'lit-html/directives/repeat.js';
export const draw = (el: HTMLElement) => render(html`<p></p>`, el);
