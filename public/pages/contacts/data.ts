/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { Contact, ContactCategory } from './types.ts';
import { api } from '/api.js';
import { countryFromRegion } from '/utils/phone.ts';
import { peekResource, readResource, resourceVersion } from '/utils/resource-store.ts';
import { state } from './state.ts';
import { byName, catSortIndex } from './common.ts';

const CONTACTS_KEY = '/contacts';
const CATEGORIES_KEY = '/contacts/categories';
const META_KEY = '/contacts/meta';
const PREFERENCES_KEY = '/preferences';

type ContactsPayload = { data: Contact[] };
type CategoriesPayload = { data?: ContactCategory[] };
type MetaPayload = { data?: { categoryColors?: string[] } };
type PreferencesPayload = { data?: { region?: string | null } };

/** The four answers the page stands on. */
export type ContactsAnswers = {
  contacts: ContactsPayload;
  categories: CategoriesPayload;
  meta: MetaPayload | null | undefined;
  preferences: PreferencesPayload | null | undefined;
};

function read<T>(key: string): Promise<T> {
  return readResource<T>(key, () => api.getWithSource(key)).then((res) => res.data);
}

/** The categories as the server has them now (after a category change or a refused one). */
export async function fetchFreshContactCategories(): Promise<ContactCategory[]> {
  return (await read<CategoriesPayload>(CATEGORIES_KEY))?.data ?? [];
}

/** The answers of an earlier visit of this session, if list and categories are both there. */
export function lastContacts(): ContactsAnswers | null {
  const contacts = peekResource<ContactsPayload>(CONTACTS_KEY);
  const categories = peekResource<CategoriesPayload>(CATEGORIES_KEY);
  if (!contacts?.data || !categories?.data) return null;
  return {
    contacts,
    categories,
    meta: peekResource<MetaPayload>(META_KEY),
    preferences: peekResource<PreferencesPayload>(PREFERENCES_KEY),
  };
}

/** Kontakte, Kategorien, Kategorie-Toene und das Default-Land der Telefonanzeige laden. */
export async function fetchContacts(): Promise<ContactsAnswers> {
  for (;;) {
    const version = resourceVersion(CONTACTS_KEY);
    const [contacts, categories, meta, preferences] = await Promise.all([
      read<ContactsPayload>(CONTACTS_KEY),
      read<CategoriesPayload>(CATEGORIES_KEY),
      // Die waehlbaren Kategorie-Toene kommen vom Server, damit Auswahl und
      // Annahme dieselbe Liste sind (Begruendung am Endpoint).
      read<MetaPayload>(META_KEY).catch(() => null),
      // Region → Default-Land für die Telefon-Anzeige. Fehlschlag ist unkritisch:
      // ohne Default-Land werden nur +-Vorwahl-Nummern formatiert, Rest bleibt roh.
      read<PreferencesPayload>(PREFERENCES_KEY).catch(() => null),
    ]);
    // Something was saved while these were on their way: ask again, so that the
    // older list does not take the person's own change back.
    if (resourceVersion(CONTACTS_KEY) !== version) continue;
    return { contacts, categories, meta, preferences };
  }
}

/** Puts the answers into the page state; says whether anything the list shows has changed. */
export function applyContacts({ contacts, categories, meta, preferences }: ContactsAnswers): boolean {
  const shown = () => JSON.stringify([state.contacts, state.categories, state.categoryColors, state.defaultCountry]);
  const before = shown();
  state.defaultCountry = countryFromRegion(preferences?.data?.region);
  state.categories = categories.data ?? [];
  state.categoryColors = meta?.data?.categoryColors ?? [];
  if (state.activeCategory && !state.categories.some((c) => c.key === state.activeCategory)) {
    state.activeCategory = null;
  }
  // Der Server sortiert mit SQLite-NOCASE (ASCII-only); nach jeder lokalen
  // Änderung sortiert die Seite dagegen mit localeCompare. Damit die Reihenfolge
  // nicht zwischen Reload und Bearbeiten springt (Umlaut-Nachnamen), gilt hier
  // durchgehend die Locale-Sortierung (#535).
  state.contacts = contacts.data
    .filter((c) => !state.pendingDeletes.has(c.id))
    .sort((a, b) => catSortIndex(a.category) - catSortIndex(b.category) || byName(a, b));
  return shown() !== before;
}
