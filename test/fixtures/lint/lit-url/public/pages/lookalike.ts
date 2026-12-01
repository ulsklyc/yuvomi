// LIT-URL fixture (#3050): safeUrl() counts only from public/utils/safe-url, relative or
// root-absolute, never from another module of the same name.
import { html } from 'lit-html';
import { safeUrl } from './safe-url.ts';
// @ts-expect-error - the app resolves '/utils/' against public/; tsc under test/ does not
import { safeUrl as rootSafeUrl } from '/utils/safe-url.ts';

const url = 'javascript:alert(1)';
export const red = [
  html`<a href=${safeUrl(url)}>x</a>`, // url-40
];
// Silent: the real module, imported the way the app does.
export const silent = [
  html`<a href=${rootSafeUrl(url)}>x</a>`,
];
