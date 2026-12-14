// Silent: a template literal that is not lit's (no lit-html import).
const html = (/** @type {TemplateStringsArray} */ s, /** @type {string[]} */ ...v) => s.join('') + v.join('');
export const out = html`<${'p'}>${'x'}</p><textarea>${'y'}</textarea>`;
