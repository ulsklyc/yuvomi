/**
 * Module: category manager - the icon of a row and of the next new entry (#1991)
 * Purpose: open the shared picker, save the choice on its own (never with the
 *          name), draw it in place and give the focus back to the button.
 * Dependencies: lit-html, /api.js, /i18n.js, /utils/lit-draw.ts, /utils/lucide-icons.ts.
 */
import { html } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { iconOrFallback } from '/utils/lucide-icons.ts';
import { showToast } from '/utils/toast-show.ts';
import type { CategoryManagerElement } from './index.ts';
import type { CategoryError, CategoryItem } from './types.ts';

export function iconGlyph(name: string): TemplateResult {
  return html`<i data-lucide=${name} class="icon-md" aria-hidden="true"></i>`;
}

/** What a row draws: its own name, or the module's default for one Lucide does not know. */
export function shownIcon(m: CategoryManagerElement, cat: CategoryItem): string {
  return iconOrFallback(cat.icon, m._iconFallback as string);
}

export function addIcon(m: CategoryManagerElement, group: string): string {
  return iconOrFallback(m._addIcons.get(group), m._iconFallback as string);
}

const rowOf = (m: CategoryManagerElement, key: string) =>
  m.querySelector?.<HTMLElement>(`.cat-row[data-key="${CSS.escape(key)}"]`);

/** The row's icon button; with a palette the colour mark stands in while its strip is closed. */
function focusRow(m: CategoryManagerElement, key: string): void {
  const row = rowOf(m, key);
  const button = row?.querySelector<HTMLElement>('[data-action="icon"]');
  if (button && !button.closest('[hidden]')) button.focus();
  else row?.querySelector<HTMLElement>('.cat-row__mark')?.focus();
}

function paintRow(m: CategoryManagerElement, key: string, name: string): void {
  rowOf(m, key)?.querySelectorAll('[data-icon-slot]').forEach((slot) => draw(slot, iconGlyph(name)));
}

/** Marked, not `disabled`: a disabled button drops the focus it was just given. */
function paintBusy(m: CategoryManagerElement, key: string): void {
  const busy = m._iconBusy.has(key);
  rowOf(m, key)?.querySelectorAll('[data-action="icon"]').forEach((button) => {
    if (busy) {
      button.setAttribute('aria-busy', 'true');
      button.setAttribute('aria-disabled', 'true');
    } else {
      button.removeAttribute('aria-busy');
      button.removeAttribute('aria-disabled');
    }
  });
}

export async function chooseIcon(m: CategoryManagerElement, key: string, owner: Element | null = null): Promise<void> {
  const cat = m._cats.find((c) => m._keyOf(c) === key);
  if (!cat || m._iconBusy.has(key)) return;
  const before = cat.icon;
  const chosen = await m._pickIcon(shownIcon(m, cat), owner);
  focusRow(m, key);
  // `undefined` is "closed without choosing", `null` the picker's "no icon".
  if (chosen === undefined || m.isConnected === false) return;
  const icon = chosen ?? (m._iconFallback as string);
  if (icon === before || m._iconBusy.has(key)) return;
  m._iconBusy.add(key);
  paintBusy(m, key);
  try {
    const res = await api.put(`${m._basePath}/${encodeURIComponent(key)}`, { icon });
    const idx = m._cats.findIndex((c) => m._keyOf(c) === key);
    if (idx >= 0) {
      const shown = m._cats[idx];
      m._cats[idx] = res.data;
      // Somebody renamed it meanwhile: the whole group, and the focus back if it was there.
      if (m._labelResolver(shown) !== m._labelResolver(res.data)) {
        const held = rowOf(m, key)?.contains(document.activeElement);
        m._renderGroup(m._groupOf(res.data));
        if (held) focusRow(m, key);
      } else {
        paintRow(m, key, shownIcon(m, res.data));
      }
    }
    showToast(t('category.iconSaved'), 'success');
    m._notifyChanged();
  } catch (err) {
    m._fail(err as CategoryError);
  } finally {
    m._iconBusy.delete(key);
    paintBusy(m, key);
  }
}

/** The choice for the entry about to be added: kept here, so a redraw does not lose it. */
export async function chooseAddIcon(m: CategoryManagerElement, group: string, owner: Element | null = null): Promise<void> {
  const chosen = await m._pickIcon(addIcon(m, group), owner);
  const button = m.querySelector?.<HTMLElement>(`.cat-add-form[data-group="${CSS.escape(group)}"] [data-action="add-icon"]`);
  button?.focus();
  if (chosen === undefined) return;
  if (chosen === null) m._addIcons.delete(group);
  else m._addIcons.set(group, chosen);
  const slot = button?.querySelector('[data-icon-slot]');
  if (slot) draw(slot, iconGlyph(addIcon(m, group)));
}
