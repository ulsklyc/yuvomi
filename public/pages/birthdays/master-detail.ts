/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { mountMasterDetail } from '/utils/master-detail.ts';
import { state } from './state.ts';
import { mayChangeBirthday } from './common.ts';
import { openBirthdayModal } from './dialogs/birthday-form.ts';
import { renderBirthdayPane, openBirthdaySheet } from './views/detail.ts';
import { openBirthdayFromQueryNarrow } from './deep-link.ts';

/**
 * Der Kopf klebt in #main-content; die Detailspalte klebt darunter und misst
 * ihn dafuer (wie Inventar - Geburtstage haben keinen eigenen Scrollport, und
 * der Kopf bricht in langen Locales um).
 */
function syncBirthdaysHeadBlock(page: HTMLElement | null) {
  const head = page?.querySelector<HTMLElement>('.birthdays-toolbar');
  if (!head) return;
  page!.style.setProperty('--birthdays-head-block', `${head.offsetHeight}px`);
  syncBirthdaysDetailTop(page);
}

/**
 * In Ruhe steht der Hinweissatz zwischen Kopf und Spalte, beim Kleben nicht
 * mehr - die Hoehe rechnet deshalb ab der GEMESSENEN Oberkante (wie Inventar,
 * syncDetailTop). Eine ausgeblendete Spalte (unter der Schwelle) misst nichts.
 */
function syncBirthdaysDetailTop(page: HTMLElement | null) {
  const detail = page?.querySelector<HTMLElement>('.split-view__detail');
  if (!detail || !detail.getClientRects().length) return;
  page!.style.setProperty('--birthdays-detail-top', `${Math.round(detail.getBoundingClientRect().top)}px`);
}

export function mountBirthdaysDetail(signal?: AbortSignal) {
  const root = state._container?.querySelector<HTMLElement>('.birthdays-split');
  if (!root) return;
  const find = (id: string) => state.birthdays.find((item) => String(item.id) === String(id));
  state._md = mountMasterDetail({
    root,
    signal,
    // `deepLinkNarrow` bleibt aus: unter der Schwelle loest die SEITE den
    // Link ein (openBirthdayFromQueryNarrow unten), weil der Parameter dort
    // nach dem Einloesen aus der Adresse gehoert.
    renderDetail: (id, body) => renderBirthdayPane(id, body),
    // Unter der Schwelle das Leseblatt (E7), bei Nur-lesen die Leseansicht.
    openNarrow: (id) => {
      const birthday = find(id);
      if (birthday) openBirthdaySheet(birthday);
    },
    onEnter: (id) => {
      const birthday = find(id);
      if (birthday && mayChangeBirthday(birthday)) openBirthdayModal({ mode: 'edit', birthday });
    },
  });
  const handle = state._md;
  signal?.addEventListener('abort', () => { if (state._md === handle) state._md = null; }, { once: true });
  openBirthdayFromQueryNarrow(state._md, find);
  const page = state._container!.querySelector<HTMLElement>('.birthdays-page');
  syncBirthdaysHeadBlock(page);
  let frame = 0;
  document.getElementById('main-content')?.addEventListener('scroll', () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; syncBirthdaysDetailTop(page); });
  }, { passive: true, signal });
  const head = page?.querySelector('.birthdays-toolbar');
  if (head && typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => syncBirthdaysHeadBlock(page));
    ro.observe(head);
    signal?.addEventListener('abort', () => ro.disconnect(), { once: true });
  }
}
