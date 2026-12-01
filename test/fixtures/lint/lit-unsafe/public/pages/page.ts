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

// Silent: the names as strings, a local function called unsafeHTML, lit's safe directives.
const word = 'unsafeHTML';
function unsafeLocal(text: string) { return text; }
render(html`${repeat([word], (w) => w, (w) => html`<i .value=${live(unsafeLocal(w))}></i>`)}`, document.body);
void unsafeHTML; void svgFromText; void unsafeMathML; void staticHtml; void unsafeStatic;
