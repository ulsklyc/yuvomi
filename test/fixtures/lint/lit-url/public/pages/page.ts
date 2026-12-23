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
  h`<a href=" ${link.url}">x</a>`, // url-11
  h`<a href="${safeUrl(link.icon)}${link.url}">x</a>`, // url-12
  h`<img srcset=${safeUrl(link.icon)} alt="">`, // url-13
  svg`<a><set attributeName="href" to=${link.url}></set></a>`, // url-14
  h`<a href=${fakeSafeUrl(link.url)}>x</a>`, // url-15
  h`<a href=${other.safeUrl(link.url)}>x</a>`, // url-16
  h`<a href="${safeUrl(link.name)}:alert(1)">x</a>`, // url-17
  h`<a href="java${link.url}">x</a>`, // url-18
  svg`<a><set to=${link.url} attributeName="href"></set></a>`, // url-19
  h`<a href=${safeUrl(link.name)}x:y>x</a>`, // url-20
  h`<a href="\n${link.url}">x</a>`, // url-21
  h`<a \x68ref=${link.url}>x</a>`, // url-22
  h`<a href="jav\tascript:${link.url}">x</a>`, // url-23
  h`<a href="&#106;ava${link.url}">x</a>`, // url-24
  h`<a href="${safeUrl(link.name)}\t:alert(1)">x</a>`, // url-25
  h`<a href="${safeUrl(link.name)} javascript:alert(1)">x</a>`, // url-26
  h`<a href="ja\nva${link.url}">x</a>`, // url-27
  h`<a href="javascript:${link.name}">x</a>`, // url-28
  svg`<a><animate attributeName="href" values=${safeUrl(link.url)} dur="1s"></animate></a>`, // url-29
  svg`<a><set attributeName="&#104;ref" to=${link.url}></set></a>`, // url-33
  svg`<a><animate attributeName="hr&#x65;f" values=${safeUrl(link.url)} dur="1s"></animate></a>`, // url-34
  svg`<a><set attributeName="&hfake;ref" to=${link.url}></set></a>`, // url-35
];

// A function that stands before the alias it uses, and a parameter that shadows safeUrl (Codex on #3045).
export function before(target: string) { return lateTag`<a href=${target}>x</a>`; } // url-30
export function chained(target: string) { const inner = lateTag; return inner`<a href=${target}>x</a>`; } // url-32
const lateTag = h;
export function shadowed(safeUrl: (v: string) => string, target: string) { return h`<a href=${safeUrl(target)}>x</a>`; } // url-31

function fakeSafeUrl(value: string) { return value; }
declare const other: { safeUrl: (v: string) => string };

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
  h`<a href="${safeUrl(link.icon)}/x/${link.name}">x</a>`,
  svg`<a><set attributeName="opacity" to=${link.name}></set></a>`,
  html`<a href=${link.url}>x</a>`,
  h`<p>see href=${link.name}</p>`,
  h`<a title="Open href=${link.name}" href=${safeUrl(link.url)}>x</a>`,
  h`<a href="?q=${link.name}">x</a>`,
  h`<a href="a/${link.name}">x</a>`,
  h`<a href="${safeUrl(link.icon)}#${link.name}">x</a>`,
  h`<!-- <a href=${link.name}> --><i></i>`,
  h`<a href="${safeUrl(link.icon)} ">x</a>`,
  h`<a href="https://example.test/${link.name}">x</a>`,
  h`<a href="mailto:${link.name}">x</a>`,
  h`<a href="webcal://${link.name}">x</a>`,
  svg`<a><animate attributeName="href" to=${safeUrl(link.url)} dur="1s"></animate></a>`,
  svg`<a><animate attributeName="opacity" values=${link.name} dur="1s"></animate></a>`,
];

// Silent (#3046): a parameter that shadows lit's tag, and a name that is an alias of lit's tag
// only in another function, are not lit.
type Tag = (strings: TemplateStringsArray, ...values: unknown[]) => string;
export function shadowTag(h: Tag) { return h`<a href=${link.url}>x</a>`; }
export function aliasHere() { const local = h; return local`<a href=${safeUrl(link.url)}>x</a>`; }
export function aliasThere(local: Tag) { return local`<a href=${link.url}>x</a>`; }
