/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import { t } from '/i18n.js';
import { filterButtonHtml, syncFilterButton } from '/utils/filter-sheet.js';
import { html } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { catLabel, categoryIcon } from '../common.ts';

/**
 * Die Kategorien, die einen Chip bekommen: nur BELEGTE (R10 L8, A5 P2-6).
 * Zehn Chips fuer drei belegte Kategorien liessen am Desktop 65 % der Reihe
 * hinter einem Querscroller verschwinden, den eine Maus nicht bedienen kann -
 * und ein Chip, der eine leere Liste liefert, ist eine Sackgasse. Die aktive
 * Kategorie bleibt stehen, auch wenn sie leer geworden ist: sonst gaebe es
 * keinen Weg zurueck aus dem Filter. Mit hoechstens einer belegten Kategorie
 * gibt es nichts zu filtern - die Reihe bleibt leer (CSS blendet sie aus).
 */
export function filterCategoryKeys() {
  const used = new Set(state.contacts.map((c) => c.category));
  const keys = state.categories.map((c) => c.key).filter((k) => used.has(k) || k === state.activeCategory);
  return keys.length < 2 && !state.activeCategory ? [] : keys;
}

/**
 * PASST DIE REIHE NICHT, STEHT EIN FILTERKNOPF (R24, Critique G5 Kontakte-P3-2).
 * Die Chipreihe lief am Desktop in der 424px-Spalte aus dem Bild
 * („Dienstleistungen" nur per Querscroll), am Telefon schon ab „Familie".
 * Solange alle Chips in die Reihe passen und es hoechstens vier Kategorien
 * sind, bleibt sie die schnelle Facette im Scrollport (Kopfregel „wenige
 * Facetten"); sonst steht an ihrer Stelle EIN Filterknopf mit Zaehler, die
 * Kategorien als Chips im Blatt bzw. am Desktop als Popover - derselbe
 * Baustein wie die Aufteilung. Gemessen wird die Reihe selbst: schneidet sie,
 * merkt sie sich ihre Breite und versucht die Chips erst wieder, wenn sie
 * breiter geworden ist.
 */
const CONTACT_CHIP_MAX = 4;

function watchChipRow(bar: HTMLElement) {
  if (typeof ResizeObserver !== 'function' || state._chipRowObserved === bar) return;
  state._chipRowObserver?.disconnect();
  state._chipOverflowWidth = null;
  state._chipRowObserved = bar;
  state._chipRowObserver = new ResizeObserver(() => {
    if (!bar.isConnected) { state._chipRowObserver?.disconnect(); state._chipRowObserver = null; state._chipRowObserved = null; return; }
    const width = bar.clientWidth;
    if (state._chipOverflowWidth != null && width > state._chipOverflowWidth) { state._chipOverflowWidth = null; renderCategoryFilters(); }
    else if (state._chipOverflowWidth == null && bar.querySelector('[data-cat]') && bar.scrollWidth > width + 1) renderCategoryFilters();
  });
  state._chipRowObserver.observe(bar);
}

export function renderCategoryFilters() {
  const bar = state._container?.querySelector<HTMLElement>('#contacts-filters');
  if (!bar) return;
  // Die Reihe haelt ihren Platz, bis die Daten da sind (contacts.css, R23):
  // gerufen wird hier erst mit ihnen.
  bar.removeAttribute('data-pending');
  const active = state.activeCategory;
  const keys = filterCategoryKeys();
  watchChipRow(bar);
  const asButton = keys.length > CONTACT_CHIP_MAX || state._chipOverflowWidth != null;
  bar.classList.toggle('contacts-filters--button', asButton);
  // Nur neu bauen, wenn sich die Menge der Chips geaendert hat: renderList()
  // ruft hier bei jedem Tastendruck der Suche, und ein Neubau naehme einem
  // gerade fokussierten Chip den Fokus.
  const signature = `${asButton ? 'button:' : ''}${keys.join(',')}`;
  if (asButton) {
    const button = bar.querySelector<HTMLElement>('#contacts-category-filter');
    if (bar.dataset.chips === signature && button) { syncFilterButton(button, active ? 1 : 0); return; }
    bar.dataset.chips = signature;
    draw(bar, html`${foreign(filterButtonHtml({ id: 'contacts-category-filter', count: active ? 1 : 0, showLabel: true }))}`);
    if (window.lucide) window.lucide.createIcons({ el: bar });
    return;
  }
  const chips = () => bar.querySelectorAll<HTMLElement>('[data-cat]');
  if (bar.dataset.chips === signature && (chips().length > 0) === (keys.length > 0)) {
    for (const chip of chips()) {
      const on = (chip.dataset.cat || null) === (active || null);
      chip.classList.toggle('filter-chip--active', on);
      chip.classList.toggle('contact-filter-chip--active', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    return;
  }
  bar.dataset.chips = signature;
  // Stand der Fokus auf einem Chip, bekommt ihn derselbe Chip im Neubau.
  const focusedCat = bar.contains(document.activeElement) ? (document.activeElement as HTMLElement | null)?.dataset?.cat : undefined;
  if (!keys.length) { bar.replaceChildren(); return; }
  const allChip = html`<button class="filter-chip filter-chip--sm contact-filter-chip${active ? '' : ' filter-chip--active contact-filter-chip--active'}" data-cat="" aria-pressed="${active ? 'false' : 'true'}">${t('contacts.filterAll')}</button>`;
  const catChips = state.categories.filter((c) => keys.includes(c.key)).map((c) => {
    const on = active === c.key;
    return html`<button class="filter-chip filter-chip--sm contact-filter-chip${on ? ' filter-chip--active contact-filter-chip--active' : ''}" data-cat=${c.key} aria-pressed="${on ? 'true' : 'false'}">${categoryIcon(c.key)} ${catLabel(c.key)}</button>`;
  });
  draw(bar, html`${allChip}${catChips}`);
  if (window.lucide) window.lucide.createIcons({ el: bar });
  // Schneidet die Reihe, wird sie zum Knopf (siehe oben). Ohne Layout (Sonden,
  // verborgene Spalte) ist clientWidth 0 - dann bleibt es bei den Chips.
  if (bar.clientWidth > 0 && bar.scrollWidth > bar.clientWidth + 1) {
    state._chipOverflowWidth = bar.clientWidth;
    renderCategoryFilters();
    return;
  }
  if (focusedCat !== undefined) bar.querySelector<HTMLElement>(`[data-cat="${CSS.escape(focusedCat)}"]`)?.focus();
}

/**
 * DIE CHIPREIHE BLEIBT EINE REIHE, AUCH AM DESKTOP (Critique R22, D20). Bis
 * dahin brach sie am Zeigergeraet in zwei Reihen um (R10 L8: "eine Maus hat
 * keine waagerechte Geste") und kostete 1280/1440 rund 48px Hoehe ueber der
 * Liste. Jetzt scrollt sie wie mobil mit Fade an der Kante (`wireScrollFade`),
 * und das Mausrad, das nur senkrecht dreht, bewegt sie waagerecht - solange
 * es in seiner Richtung noch etwas zu zeigen gibt. Am Ende der Reihe (und
 * mit Strg zum Zoomen, oder einer echten Waagerecht-Geste vom Trackpad) geht
 * das Rad an die Seite weiter; die Seite scrollt also nie fest.
 */
export function wireWheelToRow(row: HTMLElement | null) {
  row?.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.deltaX !== 0 || e.deltaY === 0 || row.scrollWidth <= row.clientWidth) return;
    const before = row.scrollLeft;
    row.scrollLeft = before + e.deltaY;
    if (row.scrollLeft !== before) e.preventDefault();
  }, { passive: false });
}
