/**
 * Page: Contacts
 * Purpose: the household's contacts with a category filter, search, create, edit and delete,
 *          tel:/mailto:/maps links, a list with a detail column, a selection mode and the
 *          vCard import.
 *
 * Entry of the contacts page: render() and __test. The parts are ordered from the bottom up (a
 * part imports only parts before it): types, state, common, data, phones, birthday-link,
 * views/filters, views/list, delete, select-mode, dialogs/form-parts, dialogs/contact-form,
 * views/detail, dialogs/category-manager, dialogs/import, master-detail, refresh, shell, this entry.
 */

import type { ContactsUser } from './types.ts';
import { state } from './state.ts';
import { readOnly } from './common.ts';
import { applyContacts, fetchContacts, lastContacts } from './data.ts';
import { enhancePhones } from './phones.ts';
import { addContactToBirthdays, birthdayHref, linkContactToBirthday, openBirthdayImport } from './birthday-link.ts';
import { filterCategoryKeys, renderCategoryFilters, wireWheelToRow } from './views/filters.ts';
import { contactsEmptyStateHtml, renderContactItem, renderList, runContactMenuAction } from './views/list.ts';
import { deleteContact } from './delete.ts';
import { deleteSelected, toggleContactSelection, toolbarActionsHtml } from './select-mode.ts';
import { buildContactForm, openContactModal } from './dialogs/contact-form.ts';
import { contactCardEl, mountContactCard, openContactDetail, renderContactDetail } from './views/detail.ts';
import { CONTACT_IMPORT_BYTES, importParsedContacts, importSelectionRowMarkup, openImportSelectionModal, showImportResult } from './dialogs/import.ts';
import { mountContactsDetail } from './master-detail.ts';
import { refreshContacts } from './refresh.ts';
import { bindChrome, bindListEvents, dropFiltersForDeepLink, renderPage } from './shell.ts';

export async function render(
  container: HTMLElement,
  { user, signal }: { user?: ContactsUser | null; signal?: AbortSignal } = {},
): Promise<void> {
  state._container = container;
  state.user = user ?? null;
  state._md = null;
  dropFiltersForDeepLink();
  renderPage(container);
  bindListEvents();

  // A second visit draws the list of the last one and asks again behind it. A
  // deep link may name a contact that list does not have, and offline the page
  // waits for the service worker's copy as before.
  const known = !new URLSearchParams(location.search).has('open') && navigator.onLine !== false
    ? lastContacts() : null;
  const answers = known ?? await fetchContacts();
  if (signal?.aborted || state._container !== container) return;
  applyContacts(answers);
  renderCategoryFilters();
  renderList({ animate: !known });

  // Liste + Detail einhaengen, sobald die Zeilen stehen (master-detail.ts).
  if (!signal?.aborted) mountContactsDetail(signal);

  bindChrome(container);
  // Not awaited: the router holds the old picture until render() settles.
  if (known) void refreshContacts(container, signal);
}


/**
 * Messflaeche: reine Markup-Funktionen und der Rechte-Helfer. Die
 * Nur-lesen-Regel (#1265 P1) ist eine Aussage ueber genau dieses Markup;
 * `state` steht mit darin, weil eine Liste ohne Kontakte und Kategorien sich
 * nicht stellen liesse. `openContactDetail` kommt mit, weil ihre Aussage KEIN
 * Markup ist: welche Aktionen die Detailansicht bekommt, sieht nur der, der
 * `openDetailView` die Optionen abnimmt.
 */
export const __test = {
  renderContactItem, contactsEmptyStateHtml, toolbarActionsHtml,
  // Re-Kritik 2026-09-28: die lesenden Eintraege des Kanon-Zeilenmenues.
  runContactMenuAction,
  // R8 H14: der Auswahlkreis als Programm.
  toggleContactSelection,
  openContactDetail, readOnly, state, buildContactForm,
  // R21 D7: der Weg zum Geburtstag (die Zeilen stehen unten).
  birthdayHref,
  // #2149: unverknuepft legt dieselbe Zeile den Geburtstag an.
  addContactToBirthdays,
  // R22 D7: der Hinweis "Ein Geburtstag heisst genauso" und sein Verknuepfen.
  linkContactToBirthday,
  // Der Import-Toast und sein Sprung (#1348): die Aussage ist ein Aufruf von
  // `showToast` und ein Flag in der sessionStorage, kein Markup.
  showImportResult, openBirthdayImport,
  // Die Auswahlzeile des Imports: vorhandene Namen stehen abgewaehlt.
  importSelectionRowMarkup,
  // Liste + Detail: Karte und Zeilen der Detailspalte.
  contactCardEl, renderContactDetail,
  // R9 M12: die Karte auch im mobilen Blatt.
  mountContactCard,
  // Deep-Link gegen gemerkten Filter.
  dropFiltersForDeepLink,
  // R10 L8: nur belegte Kategorien bekommen einen Chip.
  filterCategoryKeys,
  // #1909: Speichern und Loeschen eines Kontakts, den es nicht mehr gibt.
  openContactModal, deleteContact, deleteSelected,
  // #1997: der vCard-Import schliesst nur seinen eigenen Dialog.
  openImportSelectionModal,
  // #2906: Happen nach Anzahl UND Groesse.
  importParsedContacts, CONTACT_IMPORT_BYTES,
  setContainerForTest(container: HTMLElement | null) { state._container = container; },
  // R21 S9b: Liste und Detail zeigen eine Nummer gleich.
  enhancePhones,
  // R22 D20: die Chipreihe und das Mausrad.
  wireWheelToRow,
};
