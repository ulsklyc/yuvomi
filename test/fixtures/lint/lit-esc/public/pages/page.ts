// LIT-ESC fixture: esc() inside a lit binding escapes twice.
import { html, render } from 'lit-html';
import { esc } from '../utils/html.js';

const name = 'Tom & Jerry';
const items = [name];
render(html`<p>${esc(name)}</p>`, document.body); // esc-1
render(html`<p title=${esc(name)}></p>`, document.body); // esc-2
render(html`<ul>${items.map((i) => html`<li>${esc(i)}</li>`)}</ul>`, document.body); // esc-3
render(html`<p>${utils.esc(name)}</p>`, document.body); // esc-4
render(html`<p>${name ? esc(name) : ''}</p>`, document.body); // esc-5
// A function that stands before the alias it uses (Codex on #3045).
export function before() { return lateHtml`<p>${esc(name)}</p>`; } // esc-8
const lateHtml = html;

// Silent: esc() outside a template (a string for a string API), the value bound raw, esc()
// inside a handler in a binding (a string built at click time).
render(html`<button @click=${() => { document.title = esc(name); }}>x</button>`, document.body);
const forTitle = esc(name);
document.title = forTitle;
render(html`<p>${name}</p>`, document.body);
declare const utils: { esc: (s: string) => string };
