/**
 * Page: Birthdays
 * Purpose: birthdays and name days of the household and its contacts, with reminders, a
 *          list with a detail column, and the import from contacts.
 *
 * Entry of the birthdays page: render(), the named exports the suites reach and __test. The
 * parts are ordered from the bottom up (a part imports only parts before it): types, state,
 * common, reminders, name-day, data, views/list, delete, the dialogs (read, contact-link,
 * birthday-form, import), views/detail, deep-link, master-detail, shell, this entry. The list
 * opens the editor and deletes through `birthdaysHooks` (state.ts), which this entry installs.
 */

import { state, birthdaysHooks } from './state.ts';
import { readOnly } from './common.ts';
import { birthdayPreviewHtml } from './dialogs/form-parts.ts';
import { loadData } from './data.ts';
import { birthdayItemHtml, birthdayListHtml, emptyStateHtml, renderList, wireBirthdaySwipe } from './views/list.ts';
import { deleteBirthday } from './delete.ts';
import { mayLinkContacts, contactLinkFieldHtml, fillContactLinkOptions, linkBirthdayToContact } from './dialogs/contact-link.ts';
import { openBirthdayModal } from './dialogs/birthday-form.ts';
import { importCandidateRowHtml, openImportModal } from './dialogs/import.ts';
import { contactHref, birthdayPaneSections, birthdayDetailHead, renderBirthdayPane, openBirthdaySheet } from './views/detail.ts';
import { openBirthdayFromQueryNarrow } from './deep-link.ts';
import { mountBirthdaysDetail } from './master-detail.ts';
import { importActionHtml, renderPage, bindEvents, onListClick } from './shell.ts';

export { reminderToSave } from './reminders.ts';
export { daysInNameDayMonth, normalizeNameDaySelection, renderNameDayField } from './name-day.ts';
export { ageMeta } from './common.ts';
export { countBirthdaysSoon } from './data.ts';
export { birthdayItemHtml } from './views/list.ts';

// The hooks of state.ts (birthdaysHooks): the list opens the editor and deletes through them.
birthdaysHooks.openBirthdayModal = openBirthdayModal;
birthdaysHooks.deleteBirthday = deleteBirthday;

export async function render(container: HTMLElement, context: { user?: { id: number } | null; signal?: AbortSignal } = {}) {
  state._container = container;
  state._md = null;
  state.currentUserId = context.user?.id ?? null;

  // Shell zuerst (synchron) bauen, damit das Lade-Skeleton sofort sichtbar ist
  // (der Router blendet den Wrapper bereits vor dem Daten-await ein). Danach
  // Daten laden und mit echtem Inhalt füllen.
  state.loading = true;
  renderPage();
  bindEvents();
  await loadData();
  if (context.signal?.aborted) return;
  state.loading = false;
  renderList();
  mountBirthdaysDetail(context.signal);
}

/**
 * Messflaeche der Nur-lesen-Regel (#1265 P1). `birthdayItemHtml` ist schon
 * benannt exportiert (die Lokalisierungs-Suiten nutzen sie); hier stehen die
 * Stellen dazu, deren Aussage KEIN Markup ist: welche Seiten der Wischgeste
 * verdrahtet werden, und was der Leerzustand anbietet.
 */
export const __test = {
  birthdayListHtml,
  birthdayItemHtml, emptyStateHtml, importActionHtml, wireBirthdaySwipe,
  readOnly, state,
  // Der Weg zur Leseansicht (#1348): wohin ein Tipp fuehrt und welcher Dialog
  // aufgeht, sieht nur, wer `openModal` die Optionen abnimmt.
  onListClick, openBirthdayModal,
  birthdayPreviewHtml,
  // R10 L5: die Detailspalte.
  birthdayPaneSections, birthdayDetailHead, renderBirthdayPane, contactHref,
  // R22 D7: verknuepfen im Dialog und aus dem Hinweis.
  contactLinkFieldHtml, fillContactLinkOptions, linkBirthdayToContact, mayLinkContacts, openBirthdaySheet,
  // #1821: `?open=` unter der Spaltenschwelle.
  openBirthdayFromQueryNarrow,
  // #1909: Speichern, Loeschen und Import, wenn der Server ablehnt.
  deleteBirthday, openImportModal,
  // R23 G5-P2: gleicher Name oder Tag - die Importzeile fragt statt anzulegen.
  importCandidateRowHtml,
  setContainerForTest(container: HTMLElement) { state._container = container; },
};
