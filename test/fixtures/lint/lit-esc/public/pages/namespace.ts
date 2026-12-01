// esc() in a binding of a namespace or aliased tag.
import * as lit from 'lit-html';
import { esc } from '../../utils/html.js';

const h = lit.html;
export const viaNamespace = lit.html`<p>${esc('a')}</p>`; // esc-6
export const viaAlias = h`<p>${esc('b')}</p>`; // esc-7
