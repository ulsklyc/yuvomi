/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { Contact, ContactCategory } from './types.ts';
import { api } from '/api.js';
import { countryFromRegion } from '/utils/phone.ts';
import { readResource } from '/utils/resource-store.ts';
import { state } from './state.ts';
import { byName, catSortIndex } from './common.ts';

const CATEGORIES_KEY = '/contacts/categories';
const META_KEY = '/contacts/meta';
const PREFERENCES_KEY = '/preferences';

type CategoriesPayload = { data?: ContactCategory[] };
type MetaPayload = { data?: { categoryColors?: string[] } };
type PreferencesPayload = { data?: { region?: string | null } };

function sortContacts(list: Contact[]): Contact[] {
  // Der Server sortiert mit SQLite-NOCASE (ASCII-only); nach jeder lokalen
  // Änderung sortiert die Seite dagegen mit localeCompare. Damit die Reihenfolge
  // nicht zwischen Reload und Bearbeiten springt (Umlaut-Nachnamen), gilt hier
  // durchgehend die Locale-Sortierung (#535).
  return [...list].sort((a, b) =>
    catSortIndex(a.category) - catSortIndex(b.category) || byName(a, b)
  );
}

/**
 * Fetches `/contacts/categories` bypassing the in-memory cache so the shared
 * resource store stays up to date after a category mutation or a 404/conflict.
 */
export async function fetchFreshContactCategories(): Promise<ContactCategory[]> {
  const res = await readResource<CategoriesPayload>(
    CATEGORIES_KEY,
    () => api.getWithSource(CATEGORIES_KEY),
    { fresh: true },
  );
  return res.data?.data ?? [];
}

function applyCategories(next: ContactCategory[]): boolean {
  if (JSON.stringify(state.categories) === JSON.stringify(next)) return false;
  state.categories = next;
  if (state.activeCategory && !state.categories.some((c) => c.key === state.activeCategory)) {
    state.activeCategory = null;
  }
  return true;
}

/** Kontakte, Kategorien, Kategorie-Toene und das Default-Land der Telefonanzeige laden. */
export async function loadContacts({ signal, onMasterDataFresh }: {
  signal?: AbortSignal;
  onMasterDataFresh?: () => void;
} = {}) {
  let catsRefreshed = false;
  let metaRefreshed = false;
  let prefsRefreshed = false;
  const notify = () => {
    if (signal?.aborted) return;
    onMasterDataFresh?.();
  };
  const [res, catRes, metaRes, prefsRes] = await Promise.all([
    api.get('/contacts'),
    readResource<CategoriesPayload>(CATEGORIES_KEY, () => api.getWithSource(CATEGORIES_KEY), {
      signal,
      onFresh: (payload) => {
        catsRefreshed = true;
        if (applyCategories(payload?.data ?? [])) {
          state.contacts = sortContacts(state.contacts);
          notify();
        }
      },
    }),
    // Die waehlbaren Kategorie-Toene kommen vom Server, damit Auswahl und
    // Annahme dieselbe Liste sind (Begruendung am Endpoint).
    readResource<MetaPayload>(META_KEY, () => api.getWithSource(META_KEY), {
      signal,
      onFresh: (payload) => {
        metaRefreshed = true;
        const nextColors = payload?.data?.categoryColors ?? [];
        if (JSON.stringify(state.categoryColors) !== JSON.stringify(nextColors)) {
          state.categoryColors = nextColors;
          notify();
        }
      },
    }).catch(() => null),
    // Region → Default-Land für die Telefon-Anzeige. Fehlschlag ist unkritisch:
    // ohne Default-Land werden nur +-Vorwahl-Nummern formatiert, Rest bleibt roh.
    readResource<PreferencesPayload>(PREFERENCES_KEY, () => api.getWithSource(PREFERENCES_KEY), {
      signal,
      onFresh: (payload) => {
        prefsRefreshed = true;
        const nextCountry = countryFromRegion(payload?.data?.region);
        if (state.defaultCountry !== nextCountry) {
          state.defaultCountry = nextCountry;
          notify();
        }
      },
    }).catch(() => null),
  ]);
  if (signal?.aborted) return;
  if (!prefsRefreshed) state.defaultCountry = countryFromRegion(prefsRes?.data?.data?.region);
  if (!catsRefreshed) state.categories = catRes.data?.data ?? [];
  if (!metaRefreshed) state.categoryColors = metaRes?.data?.data?.categoryColors ?? [];
  state.contacts = sortContacts(res.data as Contact[]);
}
