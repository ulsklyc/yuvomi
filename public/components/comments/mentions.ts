/**
 * Module: people offered behind an @ (phase 4, R3, lit-html)
 * Purpose: the list under the comment field, its keys, and the name it puts into the text.
 * Dependencies: /shared/mentions.ts (applyMention), /utils/tactile.ts (IME)
 */
import { html } from 'lit-html';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import { applyMention } from '/shared/mentions.ts';
import { isImeComposing } from '/utils/tactile.ts';
import type { CommentContext, CommentPerson } from './types.ts';

/**
 * Vorschläge beim Tippen eines @.
 *
 * Komfort, keine Bedingung: wer den Namen ausschreibt, wird genauso erwähnt -
 * gelesen wird am Ende der Text, nicht die Auswahl (shared/mentions.ts).
 */
export function wireMentionSuggest(field: HTMLTextAreaElement, ctx: CommentContext) {
  let box: HTMLElement | null = null;
  let matches: CommentPerson[] = [];
  let active = 0;

  const close = () => { box?.remove(); box = null; matches = []; };

  /** Das angefangene @-Wort links vom Cursor, oder null. */
  const currentQuery = () => {
    const upto = field.value.slice(0, field.selectionStart);
    const at = upto.lastIndexOf('@');
    if (at === -1) return null;
    if (at > 0 && /[\p{L}\p{N}_]/u.test(upto[at - 1])) return null;
    const typed = upto.slice(at + 1);
    // Ein Zeilenumbruch beendet die Suche; ein Leerzeichen darf drin bleiben,
    // weil Anzeigenamen zwei Wörter haben können.
    if (/[\n\r]/.test(typed) || typed.length > 40) return null;
    return { at, typed };
  };

  const apply = (user: CommentPerson) => {
    // Die Frage wird hier NOCH EINMAL gestellt, statt sich auf den Stand vom
    // letzten Tastendruck zu verlassen: liegt der Cursor inzwischen woanders,
    // gibt es nichts zu ersetzen, und ein blindes Einfuegen zerschnitte den
    // Text an einer Stelle, die niemand gemeint hat.
    const next = applyMention(field.value, field.selectionStart, user.display_name);
    if (!next) { close(); return; }
    field.value = next.text;
    field.setSelectionRange(next.caret, next.caret);
    close();
    field.focus();
  };

  const render = () => {
    // mousedown statt click: ein Klick käme erst nach dem blur, und das
    // schließt die Liste, bevor der Treffer übernommen wäre.
    const options = html`${matches.map((user, index) => html`<button type="button" class="${
      index === active ? 'task-comment__suggest-item is-active' : 'task-comment__suggest-item'}" role="option" aria-selected="${String(index === active)}"
      @mousedown=${(e: Event) => { e.preventDefault(); apply(user); }}>${user.display_name}</button>`)}`;
    if (box) { draw(box, options); return; }
    [box] = elementsOf(html`<div class="task-comment__suggest" role="listbox">${options}</div>`);
    field.parentElement!.appendChild(box);
  };

  /** Vorschlaege zur aktuellen Cursorposition neu bestimmen. */
  const sync = () => {
    const query = currentQuery();
    if (!query) { close(); return; }
    const needle = query.typed.toLowerCase();
    matches = ctx.users!
      .filter((u) => u.display_name && u.display_name.toLowerCase().startsWith(needle))
      .slice(0, 6);
    active = 0;
    if (!matches.length) { close(); return; }
    render();
  };

  field.addEventListener('input', sync);

  // Der Cursor wandert auch ohne Eingabe - mit Pfeiltasten, per Klick, per
  // Auswahl. Ohne diese beiden Zeilen bliebe die Liste offen, waehrend sie sich
  // laengst auf ein anderes Wort bezieht: Enter fuegte den Namen dann an der
  // NEUEN Position ein (aus „@Ann" mit Cursor hinter dem zweiten Zeichen wurde
  // „@Anna nn"), und am Textanfang verschluckte sie stumm den Zeilenumbruch.
  field.addEventListener('keyup', (e) => {
    // While the list is open, keydown keeps ArrowUp and ArrowDown from moving
    // the caret: they move the choice, and sync() would put it back on the
    // first name (#3713). The other keys do move the caret.
    if (box && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) sync();
  });
  field.addEventListener('click', sync);

  field.addEventListener('keydown', (e) => {
    if (!box || !matches.length) return;
    if (e.key === 'ArrowDown')      { e.preventDefault(); active = (active + 1) % matches.length; render(); }
    else if (e.key === 'ArrowUp')   { e.preventDefault(); active = (active - 1 + matches.length) % matches.length; render(); }
    else if ((e.key === 'Enter' && !isImeComposing(e)) || e.key === 'Tab') { e.preventDefault(); apply(matches[active]); }
    else if (e.key === 'Escape')    { e.stopPropagation(); close(); }
  });

  field.addEventListener('blur', () => setTimeout(close, 0));
}
