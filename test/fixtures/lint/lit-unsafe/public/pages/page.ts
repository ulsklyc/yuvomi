// LIT-UNSAFE fixture: what parses a string as HTML again is red; the safe directives are silent.
import { html, render } from 'lit-html';
import { unsafeHTML } from 'lit-html/directives/unsafe-html.js'; // unsafe-1
import { unsafeSVG as svgFromText } from 'lit-html/directives/unsafe-svg.js'; // unsafe-2
import { unsafeMathML } from 'lit-html/directives/unsafe-mathml.js'; // unsafe-3
import { html as staticHtml, unsafeStatic } from 'lit-html/static.js'; // unsafe-4
import { repeat } from 'lit-html/directives/repeat.js';
import { live } from 'lit-html/directives/live.js';
export * from 'lit-html/directives/unsafe-html.js'; // unsafe-5
export { unsafeSVG } from 'lit-html/directives/unsafe-svg.js'; // unsafe-6

const text = '<b>x</b>';
export const sinks = [
  html`<div .outerHTML=${text}></div>`, // unsafe-7
  html`<iframe srcdoc=${text}></iframe>`, // unsafe-8
  html`<iframe .srcdoc="${text}"></iframe>`, // unsafe-9
  html`<div .innerHTML="<strong>${text}</strong>"></div>`, // unsafe-13
  html`<div .\u0069nnerHTML=${text}></div>`, // unsafe-17
  html`<p title=${text} .textContent=${text}></p>`,
  html`<p>.innerHTML=${text}</p>`,
];
// A function that stands before the alias it uses (Codex on #3045).
export function before(v: string) { return lateHtml`<div .innerHTML=${v}></div>`; } // unsafe-18
const lateHtml = html;

// Silent: the names as strings, a local function called unsafeHTML, lit's safe directives.
const word = 'unsafeHTML';
function unsafeLocal(text: string) { return text; }
render(html`${repeat([word], (w) => w, (w) => html`<i .value=${live(unsafeLocal(w))}></i>`)}`, document.body);
void unsafeHTML; void svgFromText; void unsafeMathML; void staticHtml; void unsafeStatic;
