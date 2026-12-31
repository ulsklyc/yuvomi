/**
 * The one state of the birthdays page (`state`, the name the tests reach): the data the list
 * shows and the module state that more than one part reads or writes, and the hooks through
 * which the list calls up into the editor and the delete.
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import type { BirthdaysHooks, BirthdaysState } from './types.ts';

export const state: BirthdaysState = {
  birthdays: [],
  members: [],
  onlyMine: false,
  query: '',
  loading: true,
  _container: null,
  /** Wer angemeldet ist - fuer die Frage, ob ein Geburtstag der eigene ist. */
  _userId: null,
  // Liste + Detail (R10 L5): ab der Schwelle steht rechts der gewaehlte
  // Geburtstag. Ein Aufbau je Seitenaufbau (render), abgebaut mit dem Signal.
  _md: null,
  /** Das Suchfeld (wirePageSearch) - der Leerzustand einer leeren Suche leert es. */
  _search: null,
};

/**
 * Functions of a higher part that a lower part calls; index.ts installs them when it loads,
 * before render() can run. Until then each one does nothing.
 */
export const birthdaysHooks: BirthdaysHooks = {
  openBirthdayModal: () => {},
  deleteBirthday: () => {},
};
