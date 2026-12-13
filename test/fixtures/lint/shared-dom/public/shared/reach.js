// SHARED-DOM fixture: the marked lines reach the DOM from public/shared/, which the server loads.
export const width = window.innerWidth; // dom-1
export const title = document.title; // dom-2
export function inBrowser() { return typeof window !== 'undefined'; } // dom-3
export const viaGlobal = globalThis.document; // dom-4
export const viaSelf = self['window']; // dom-5
export const short = { document }; // dom-6

// Silent: a parameter or local of the same name, a property key, a member of another
// object, a string and this comment (window, document).
/** @param {{ title: string }} document */
export function own(document) { return document.title; }
export function local() { const window = { innerWidth: 1 }; return window.innerWidth; }
export const keys = { window: 1, document: 2 };
export const member = (/** @type {{ window?: number, document?: number }} */ opts) => opts.window ?? opts.document;
export const text = 'window.document';
export const zone = globalThis.Intl;
