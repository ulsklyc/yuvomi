/**
 * The rendered reading view of a note and the category badge it shares with the card.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { renderMarkdownLight } from '/utils/html.js';
import { foreign } from '/utils/lit-draw.ts';
import { CHECKLIST_OPTS, categoryScopeLabel } from '../common.ts';
import type { Note, NoteCategory } from '../types.ts';

export function renderCategoryBadge(category: NoteCategory) {
  return html`<span class="tag note-category-badge note-category-badge--${category.scope}">
    <i data-lucide="${category.scope === 'personal' ? 'user' : 'home'}" aria-hidden="true"></i><span class="note-category-badge__name">${category.name}</span>
    <span class="sr-only"> (${categoryScopeLabel(category)})</span>
  </span>`;
}

// Gerenderte Markdown-Leseansicht (Reader-Modus, Discussion #507). Nutzt den
// gemeinsamen renderMarkdownLight-Renderer. Der Notiztitel trägt der Modal-Header
// (Recognition), daher hier nur der Inhalt.
// Der Renderer liefert einen String (geteilt mit der Dashboard-Vorschau); er
// kommt als Knoten herein (`foreign()`, docs/frontend-templates.md).
/**
 * @param content Der anzuzeigende Text
 * @param opts.live Sind die Kaestchen bedienbar? Nur wahr,
 *   wenn der gezeigte Text dem gespeicherten entspricht - der Lesemodus
 *   spiegelt sonst ungespeicherte Aenderungen, und dann zeigen seine
 *   Zeilennummern auf einen Text, den der Server noch nicht kennt (#704).
 */
export function renderNoteReadHtml(
  content: string | null | undefined,
  {
    live = false,
    editableTables = false,
    categories = [],
    note = null,
  }: { live?: boolean; editableTables?: boolean; categories?: NoteCategory[]; note?: Note | null } = {},
) {
  const mdOpts = {
    ...(live ? CHECKLIST_OPTS(note) : {}),
    ...(editableTables ? { tables: { interactive: true, menuLabel: t('markdown.tableActionsLabel') } } : {}),
  };
  const body = (content || '').trim()
    ? foreign(renderMarkdownLight(content, mdOpts))
    : html`<p class="note-read__empty">${t('notes.readEmpty')}</p>`;
  return html`${categories.length ? html`<div class="note-read__categories" role="group" aria-label="${t('noteCategories.categories')}">
    ${categories.map(renderCategoryBadge)}
  </div>` : nothing}<div class="note-read__body">${body}</div>`;
}
