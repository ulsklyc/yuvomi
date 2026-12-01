// The same rule through a namespace import, the main file and a const alias.
import * as lit from 'lit-html';
import { html as main } from 'lit-html/lit-html.js';

const url = 'javascript:alert(1)';
const tag = lit.html;
export const red = [
  lit.html`<a href=${url}>x</a>`, // url-17
  main`<a href=${url}>x</a>`, // url-18
  tag`<a href=${url}>x</a>`, // url-19
  lit.svg`<image href=${url}></image>`, // url-20
];
