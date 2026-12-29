/**
 * Part of the calendar sheet (modules-calendar.ts): which place the holidays belong to.
 * Purpose: naming and sorting the countries and regions, and what is saved while a source has not
 *          answered yet. Pure functions, no DOM.
 */
import { getLocale } from '/i18n.js';

export type HolidayEntry = { isoCode: string; name: string; schoolHolidays?: boolean };
type HolidayCodeEntry = { isoCode: string };
export type HolidayLocation = { country: string | null; subdivision: string | null };
export type DiscoveryResult<T = unknown> = { ok: boolean; value: T | null };
type DiscoveryError = { message?: string };

/**
 * Eine Auswahlliste in der UI-Sprache sortieren (#1723). Der Server sortiert
 * nach dem Namen, den ER kennt; sobald die Seite die Namen uebersetzt oder in
 * einer anderen Sprache anfragt, stimmt dessen Reihenfolge nicht mehr.
 * Gibt eine neue Liste zurueck, die Eingabe bleibt unberuehrt.
 */
export function sortHolidayEntries(entries: HolidayEntry[] | null | undefined, locale: string = getLocale()): HolidayEntry[] {
  const list: HolidayEntry[] = Array.isArray(entries) ? [...entries] : [];
  let compare = (a: string, b: string) => a.localeCompare(b);
  try {
    compare = new Intl.Collator([locale]).compare;
  } catch {
    // Eine Sprache, die Intl nicht annimmt, kostet die Feinheiten der Sortierung, nicht die Liste.
  }
  return list.sort((a, b) => compare(String(a?.name ?? ''), String(b?.name ?? '')));
}

/**
 * Die Feiertagslaender in der UI-Sprache (#1723). Der Server liefert englische
 * Namen (OpenHolidays ohne Sprachwunsch, dazu die lokal berechneten Laender),
 * die Seite druckte sie in jeder Sprache so. Der Name entsteht hier aus dem
 * ISO-Code, wie bei Sprachen (personal-appearance.ts) und Waehrungen
 * (currency.js); was Intl nicht benennen kann, behaelt den Namen des Servers.
 * `fallback: 'none'` ist dafuer noetig: sonst gaebe `of()` fuer ein
 * unbekanntes Land den Code zurueck und der Servername kaeme nie zum Zug.
 * Alle uebrigen Felder (`schoolHolidays`) reisen mit.
 */
export function localizeHolidayCountries(countries: HolidayEntry[] | null | undefined, locale: string = getLocale()): HolidayEntry[] {
  let displayNames: Intl.DisplayNames | null = null;
  try {
    displayNames = new Intl.DisplayNames([locale], { type: 'region', fallback: 'none' });
  } catch {
    // Ohne DisplayNames bleiben die Namen des Servers stehen.
  }
  const named = (Array.isArray(countries) ? countries : []).map((entry) => {
    let name: string | null = null;
    try {
      name = displayNames?.of(entry.isoCode) || null;
    } catch {
      // `of()` wirft bei einem Code, der keine Region sein kann.
    }
    return name ? { ...entry, name } : { ...entry };
  });
  return sortHolidayEntries(named, locale);
}

export function shouldApplySubdivisionResponse({
  requestId,
  latestRequestId,
  requestedCountry,
  currentCountry,
}: {
  requestId: number;
  latestRequestId: number;
  requestedCountry: unknown;
  currentCountry: unknown;
}) {
  return requestId === latestRequestId && requestedCountry === currentCountry;
}

export function ensureHolidayLayerSelection({ showPublic, showSchool }: { showPublic: boolean; showSchool: boolean }) {
  if (!showPublic && !showSchool) {
    return { showPublic: true, showSchool: false };
  }
  return { showPublic, showSchool };
}

/**
 * Ob "Speichern" die Termine gleich holen muss (#3575): nur ein anderer Ort hat
 * andere, und ohne Land oder ohne Ebene gibt es nichts zu holen.
 */
export function holidayPlaceNeedsSync(
  next: { holiday_country: string | null; holiday_subdivision: string | null; holiday_show_public: boolean; holiday_show_school?: boolean },
  saved: { persistedCountry: string | null; persistedSubdivision: string | null },
) {
  if (!next.holiday_country || (!next.holiday_show_public && !next.holiday_show_school)) return false;
  return next.holiday_country !== saved.persistedCountry
    || (next.holiday_subdivision || null) !== (saved.persistedSubdivision || null);
}

/**
 * #965: die lokal berechneten Laender (US/CA/GB/AU/NZ, server-seitig ohne
 * Datenquelle fuer Schulferien) tragen `schoolHolidays: false` im Land-
 * Dropdown-Eintrag. Ohne Land oder ohne diesen Eintrag (jedes normale
 * OpenHolidays-Land) gilt die Ebene als verfuegbar - das Flag ist eine
 * Ausnahmemarkierung, keine Positivliste.
 */
export function countrySchoolHolidaysAvailable(countries: HolidayEntry[] | null | undefined, countryCode: string | null | undefined) {
  if (!countryCode) return true;
  const entry = Array.isArray(countries) ? countries.find((c) => c?.isoCode === countryCode) : null;
  return entry?.schoolHolidays !== false;
}

/**
 * Fehlt fuer die Schulferien noch die Region (#3575)? Ohne sie zeigt der Server
 * nur, was im ganzen Land gilt. Wo es keine Regionen gibt, sondern nur Gruppen
 * (Belgien), ist die Gruppe die Region. Solange der Ort noch laedt oder seine
 * Quelle nicht antwortet, wird nichts behauptet.
 */
export function schoolHolidaysNeedRegion({ showSchool, placeReady, region, regionCount, group, groupCount }: {
  showSchool: boolean;
  placeReady: boolean;
  region: string;
  regionCount: number;
  group: string;
  groupCount: number;
}) {
  if (!showSchool || !placeReady || region) return false;
  return regionCount > 0 || (groupCount > 0 && !group);
}

export function isHolidayValueResolved(entries: HolidayCodeEntry[] | null | undefined, persistedValue: string | null | undefined) {
  return !persistedValue ||
    (Array.isArray(entries) && entries.some((entry) => entry?.isoCode === persistedValue));
}

export function isHolidayCountryResolved(countries: HolidayCodeEntry[] | null | undefined, persistedCountry: string | null | undefined) {
  return isHolidayValueResolved(countries, persistedCountry);
}

export function applyHolidaySubdivisionSelection(discoveryState: { subdivisionReady: boolean }) {
  discoveryState.subdivisionReady = true;
}

export function resolveHolidayLocation({
  countryReady,
  subdivisionReady,
  selectedCountry,
  selectedSubdivision,
  persistedCountry,
  persistedSubdivision,
}: {
  countryReady: boolean;
  subdivisionReady: boolean;
  selectedCountry: string;
  selectedSubdivision: string;
  persistedCountry: string | null | undefined;
  persistedSubdivision: string | null | undefined;
}): HolidayLocation {
  const country = countryReady
    ? selectedCountry || null
    : persistedCountry || null;
  const subdivision = subdivisionReady
    ? selectedSubdivision || null
    : country === persistedCountry
      ? persistedSubdivision || null
      : null;

  return { country, subdivision };
}

/**
 * Welche Schulferien-Gruppe gespeichert wird. Solange die Gruppensuche fuer den
 * gewaehlten Ort nicht bestaetigt ist (sie laeuft noch oder ist gescheitert),
 * bleibt die gespeicherte Gruppe stehen: ein versteckter, leerer Picker ist
 * keine Auskunft, dass es keine Gruppe gibt. Sonst loeschte ein kurzer
 * Netzfehler beim naechsten Speichern still die gewaehlte Gemeinschaft, und alle
 * belgischen Ferien-Regime kaemen zurueck (Review zu PR #1186). Die gespeicherte
 * Gruppe gilt nur fuer den Ort, an dem sie gespeichert wurde.
 */
export function resolveHolidayGroup({
  groupReady,
  pickerShown,
  selectedGroup,
  location,
  persistedCountry,
  persistedSubdivision,
  persistedGroup,
}: {
  groupReady: boolean;
  pickerShown: boolean;
  selectedGroup: string;
  location: HolidayLocation;
  persistedCountry: string | null | undefined;
  persistedSubdivision: string | null | undefined;
  persistedGroup: string | null | undefined;
}): string | null {
  if (!groupReady) {
    const samePlace = location.country === (persistedCountry || null)
      && location.subdivision === (persistedSubdivision || null);
    return samePlace ? persistedGroup || null : null;
  }
  // Eine Gruppe gibt es unter einer Subdivision (CH-BE-VS) oder, bei einem Land
  // ohne Subdivisionen, am Land selbst (BE-FR, D#1182) - dann steht der Picker
  // sichtbar da, obwohl keine Region gewaehlt ist.
  return (location.subdivision || pickerShown) ? selectedGroup || null : null;
}

export async function runHolidayDiscovery<T>(
  load: () => Promise<T>,
  onError: (error: DiscoveryError) => void,
): Promise<DiscoveryResult<T>> {
  try {
    return { ok: true, value: await load() };
  } catch (error) {
    onError(error as DiscoveryError);
    return { ok: false, value: null };
  }
}

/**
 * Soll nach der Regionssuche eines Landwechsels eine Gruppensuche starten?
 * Nein, wenn inzwischen ein anderes Land gewaehlt ist oder die Antwort ueberholt
 * wurde - der neuere Wechsel besitzt den Gruppenzustand. Und nein, wenn die
 * Regionssuche gescheitert ist: dann haelt resolveHolidayLocation() den
 * gespeicherten Ort, und eine Suche ohne Region wuerde "keine Gruppe"
 * bestaetigen und die gespeicherte loeschen (Review zu PR #1186).
 * Am Land gefragt wird nur fuer ein Land mit Schulferien-Quelle: die lokal
 * berechneten Laender (US, CA, AU, NZ, BR, GB) fuehrt OpenHolidays nicht, eine
 * Anfrage dort waere ein sicherer Fehlschlag (countrySchoolHolidaysAvailable()).
 * @returns {{countryLevel: boolean}|null}
 */
export function groupLookupAfterSubdivisions({
  discovery,
  requestedCountry,
  currentCountry,
  subdivisionCount,
  schoolHolidaysAvailable = true,
}: {
  discovery: DiscoveryResult;
  requestedCountry: string;
  currentCountry: string;
  subdivisionCount: number;
  schoolHolidaysAvailable?: boolean;
}) {
  if (requestedCountry !== currentCountry) return null;
  if (!discovery.ok || discovery.value === null) return null;
  return { countryLevel: subdivisionCount === 0 && schoolHolidaysAvailable !== false };
}

export const MAX_HOLIDAY_EXTRA_REGIONS = 9;

export type HolidayRegionRef = {
  country: string;
  subdivision?: string | null;
  group?: string | null;
};

/** Unique identity key for deduplicating configured holiday regions. */
export function holidayRegionKey(region: HolidayRegionRef): string {
  return `${region.country}|${region.subdivision || ''}|${region.group || ''}`;
}

/** True when candidate matches an existing holiday region. */
export function hasHolidayRegion(regions: HolidayRegionRef[], candidate: HolidayRegionRef): boolean {
  const key = holidayRegionKey(candidate);
  return regions.some((r) => holidayRegionKey(r) === key);
}

/** Picks the first palette colour not already in use, wrapping to the first entry. */
export function pickNextHolidayRegionColor(usedColors: string[], palette: string[]): string {
  const used = new Set(usedColors.filter(Boolean).map((c) => c.toUpperCase()));
  return palette.find((c) => !used.has(c.toUpperCase())) ?? palette[0];
}

/** Short display label for a stored holiday region using localized country names when loaded. */
export function holidayRegionLabel(region: HolidayRegionRef, countries: HolidayEntry[] = []): string {
  const countryName = countries.find((c) => c.isoCode === region.country)?.name ?? region.country;
  const parts = [countryName];
  if (region.subdivision) parts.push(region.subdivision);
  if (region.group) parts.push(region.group);
  return parts.join(' · ');
}
