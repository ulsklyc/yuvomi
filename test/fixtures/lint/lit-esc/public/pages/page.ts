// LIT-ESC fixture: esc() inside a lit binding escapes twice.
import { html, render } from 'lit-html';
import { esc } from '../utils/html.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { map } from 'lit-html/directives/map.js';

const name = 'Tom & Jerry';
const items = [name];
render(html`<p>${esc(name)}</p>`, document.body); // esc-1
render(html`<p title=${esc(name)}></p>`, document.body); // esc-2
render(html`<ul>${items.map((i) => html`<li>${esc(i)}</li>`)}</ul>`, document.body); // esc-3
render(html`<p>${utils.esc(name)}</p>`, document.body); // esc-4
render(html`<p>${name ? esc(name) : ''}</p>`, document.body); // esc-5
// A callback whose result lit renders (#3050).
render(html`<ul>${items.map((i) => esc(i))}</ul>`, document.body); // esc-9
render(html`<ul>${items.map((i) => { return esc(i); })}</ul>`, document.body); // esc-10
render(html`<ul>${repeat(items, (i) => i, (i) => esc(i))}</ul>`, document.body); // esc-11
render(html`<ul>${map(items, (i) => esc(i))}</ul>`, document.body); // esc-12
// Silent: a handler that maps, and esc() in a callback but not in what it returns.
render(html`<button @click=${() => items.map((i) => esc(i))}>x</button>`, document.body);
render(html`<ul>${items.map((i) => { void esc(i); return i; })}</ul>`, document.body);
render(html`<p>${items.find((i) => esc(i) === name)}</p>`, document.body);
// Silent: repeat's key callback only names rows; the third argument renders (Codex on #3053).
render(html`<ul>${repeat(items, (i) => esc(i), (i) => i)}</ul>`, document.body);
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
