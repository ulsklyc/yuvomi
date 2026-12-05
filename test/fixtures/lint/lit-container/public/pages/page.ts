// LIT-CONTAINER fixture: the container of render() has one writer, lit.
import { html, render as draw } from 'lit-html';

const body = document.createElement('div');
const panel = { body };
draw(html`<p>a</p>`, body);
draw(html`<p>b</p>`, panel.body);
body.append(document.createElement('footer')); // container-1
body.replaceChildren(); // container-2
body.insertAdjacentHTML('beforeend', '<p></p>'); // container-3
body.textContent = ''; // container-4
panel.body.appendChild(document.createElement('i')); // container-5
body.innerText = ''; // container-6
body['textContent'] = ''; // container-9
body['append'](document.createElement('i')); // container-10
// Silent: beside the container, not in it.
body.insertAdjacentElement('afterend', document.createElement('i'));
body.insertAdjacentHTML('beforebegin', '<i></i>');

// Silent: an own element beside lit's content, a read, an element that is no container.
const host = document.createElement('div');
const footer = document.createElement('footer');
const outer = document.createElement('section');
outer.append(host, footer);
draw(html`<p>c</p>`, host);
footer.textContent = 'x';
void body.textContent; void body.querySelector('p');

// The same spelling in another scope is another element (Codex on #3045): silent.
export function elsewhere() {
  const host = document.createElement('div');
  host.append(document.createElement('i'));
}
class Drawn { body = document.createElement('div'); draw() { draw(html`<p>d</p>`, this.body); } }
class Plain { body = document.createElement('div'); fill() { this.body.append(document.createElement('i')); } }
// The same field in the same class is the same element: red.
class Both {
  body = document.createElement('div');
  draw() { draw(html`<p>e</p>`, this.body); }
  fill() { this.body.append(document.createElement('i')); } // container-8
}
void Drawn; void Plain; void Both;
// A function that stands before the alias it uses (Codex on #3045).
const late = document.createElement('div');
export function before() { lateDraw(html`<p>f</p>`, late); }
const lateDraw = draw;
late.append(document.createElement('i')); // container-11
