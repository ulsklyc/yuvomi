/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { Contact } from './types.ts';
import { api } from '/api.js';
import { countryFromRegion } from '/utils/phone.ts';
import { state } from './state.ts';
import { byName, catSortIndex } from './common.ts';

/** Kontakte, Kategorien, Kategorie-Toene und das Default-Land der Telefonanzeige laden. */
export async function loadContacts() {
  const [res, catRes, metaRes, prefsRes] = await Promise.all([
    api.get('/contacts'),
    api.get('/contacts/categories'),
    // Die waehlbaren Kategorie-Toene kommen vom Server, damit Auswahl und
    // Annahme dieselbe Liste sind (Begruendung am Endpoint).
    api.get('/contacts/meta').catch(() => null),
    // Region → Default-Land für die Telefon-Anzeige. Fehlschlag ist unkritisch:
    // ohne Default-Land werden nur +-Vorwahl-Nummern formatiert, Rest bleibt roh.
    api.get('/preferences').catch(() => null),
  ]);
  state.defaultCountry = countryFromRegion(prefsRes?.data?.region);
  state.categories = catRes.data ?? [];
  state.categoryColors = metaRes?.data?.categoryColors ?? [];
  // Der Server sortiert mit SQLite-NOCASE (ASCII-only); nach jeder lokalen
  // Änderung sortiert die Seite dagegen mit localeCompare. Damit die Reihenfolge
  // nicht zwischen Reload und Bearbeiten springt (Umlaut-Nachnamen), gilt hier
  // durchgehend die Locale-Sortierung (#535).
  state.contacts   = [...(res.data as Contact[])].sort((a, b) =>
    catSortIndex(a.category) - catSortIndex(b.category) || byName(a, b)
  );
}
