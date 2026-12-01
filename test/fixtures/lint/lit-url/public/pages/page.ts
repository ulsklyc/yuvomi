// LIT-URL fixture: a binding that starts a URL attribute goes through safeUrl(); a handler
// attribute never takes a value.
import { html as h, svg } from 'lit-html';
import { safeUrl } from '../utils/safe-url.ts';

const link = { url: 'javascript:alert(1)', name: 'x', icon: '/i.png' };
export const red = [
  h`<a href=${link.url}>x</a>`, // url-1
  h`<a href="${link.url}">x</a>`, // url-2
  h`<img src='${link.icon}' alt="">`, // url-3
  h`<form action=${link.url}></form>`, // url-4
  h`<button formaction="${link.url}"></button>`, // url-5
  h`<a .href=${link.url}>x</a>`, // url-6
  svg`<a xlink:href=${link.url}></a>`, // url-7
  h`<button onclick=${link.name}>x</button>`, // url-8
  h`<button onclick="${link.name}">x</button>`, // url-9
  h`<a title=${link.name}
      href=${link.url}>x</a>`, // url-10
];

// Silent: safeUrl() at the start, static text before the binding, an event binding, other
// attributes, a template that is not lit's, text that only looks like an attribute.
const html = (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values);
export const silent = [
  h`<a href=${safeUrl(link.url)}>x</a>`,
  h`<img src="${safeUrl(link.icon)}" alt="">`,
  h`<a href="/links/${link.name}">x</a>`,
  h`<button @click=${() => link}>x</button>`,
  h`<a title=${link.name} data-id=${link.name}>x</a>`,
  h`<p>href=${link.name}</p>`.strings.length,
  html`<a href=${link.url}>x</a>`,
];
