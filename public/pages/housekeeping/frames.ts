/**
 * The lit-html twin of a shared string helper: the interval sentence. The attributes of an
 * amount field are the shared utils/amount-attrs.ts; the column frame of the tabs is the
 * shared utils/page-columns-frame.ts.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { html, nothing } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';
import { sentenceParts } from '/utils/interval-sentence.ts';

/* DER INTERVALL-SATZ ALS LIT-ZWILLING von `intervalSentenceHtml()`
 * (utils/interval-sentence.ts) fuer den Fall dieser Seite: ein Satzschluessel,
 * keine Einheitenwahl. Die Woerter kommen aus demselben `sentenceParts()`; der
 * Dokument-Listener des Helfers setzt sie beim Tippen wie gehabt neu. Der
 * String-Helfer nimmt das Zahlfeld als Markup-Text, hier ist es eine Vorlage.
 * Paritaetstest: test-housekeeping-ui, "Intervall-Satz-Zwilling". */
const intervalWord = (text: string, role: string): Markup => (text
  ? html`<span class="interval-sentence__word" data-interval-part=${role}>${text}</span>`
  : nothing);

export function intervalSentenceFrame({ key, count, countPart, labelledBy }: { key: string; count: number | string; countPart: Markup; labelledBy: string }): Markup {
  const { before, suffix, after } = sentenceParts(key, count);
  return html`<div class="interval-sentence" role="group" aria-labelledby=${labelledBy} data-interval-key=${key}>${intervalWord(before, 'before')}${countPart}${intervalWord(suffix, 'suffix')}${intervalWord(after, 'after')}</div>`;
}
