/**
 * The one state of the contacts page (`state`, the name the tests reach): the data the list
 * shows, the filters, the selection, and the module state that more than one part reads or
 * writes (the page container, the search field, the list with its detail column, the chip row).
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { ContactsState } from './types.ts';

export const state: ContactsState = {
  contacts:       [],
  categories:     [],
  // Die waehlbaren Kategorie-Toene, wie der Server sie ausliefert.
  categoryColors: [],
  activeCategory: null,
  searchQuery:    '',
  selectMode:     false,
  selected:       new Set(),
  pendingDeletes: new Set(),
  // Default-Land (ISO-3166-Alpha-2) für die Telefon-Anzeige/-Hilfe. Aus der
  // haushaltweiten Region abgeleitet; null → libphonenumber-js nutzt nur
  // explizite Ländervorwahlen (führendes +). Rein Anzeige, nie Speicher-Logik.
  defaultCountry: null,
  // Wer die Seite bedient - fuer die Frage, wer die E-Mail-Adressen eines
  // verknuepften Kontakts aendern darf (siehe emailsLockedFor()).
  user:           null,
  /** Der Seitencontainer des laufenden Aufbaus (render). */
  _container: null,
  /** Das Suchfeld (wirePageSearch) - "Zuruecksetzen" im Leerzustand leert es. */
  _search: null,
  // Liste + Detail (utils/master-detail.ts). Ab der Schwelle steht der Kontakt
  // der ausgewaehlten Zeile rechts neben der Liste, wie in Apples Kontakten;
  // darunter oeffnet die Zeile ihre Leseansicht wie bisher. `null`, solange die
  // Seite nicht steht - jede Stelle fragt deshalb mit `state._md?.`.
  _md: null,
  // Die Chipreihe (views/filters.ts): schneidet sie, merkt sie sich ihre
  // Breite; der Beobachter gehoert zu genau einer Reihe.
  _chipOverflowWidth: null,
  _chipRowObserver: null,
  _chipRowObserved: null,
};
