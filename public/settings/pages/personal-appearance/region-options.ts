/**
 * Module: appearance sheet, choices of language and region
 * Purpose: the options of the selects for language, region, currency, zone and formats, and
 *          the hint line under each: a short name in the select, the full one in the hint.
 * Dependencies: lit-html, /i18n.js, /utils/region-presets.ts, /components/currency-select.ts,
 *          /shared/currency-codes.ts, ./common.ts.
 */
import { html } from 'lit-html';
import { getLocale, getSupportedLocales, t } from '/i18n.js';
import { currencyName, currencyShortLabel } from '/components/currency-select.ts';
import { CURRENCY_CODES } from '/shared/currency-codes.ts';
import type { Markup } from '/utils/lit-draw.ts';
import {
  CUSTOM_REGION,
  REGION_CODES,
  SHORT_NAME_COUNTRIES,
  SHORT_NAME_LANGUAGES,
  languageLabel,
  languageShortKey,
  languageShortLabel,
  regionLabel,
  regionShortLabel,
} from '/utils/region-presets.ts';
import { safeStorageGet } from './common.ts';

const DATE_FORMATS = [
  ['mdy', 'MM/DD/YYYY'],
  ['dmy', 'DD.MM.YYYY'],
  ['dmy_slash', 'DD/MM/YYYY'],
  ['dmy_dash', 'DD-MM-YYYY'],
  ['ymd', 'YYYY-MM-DD'],
  ['mdy_dot', 'MM.DD.YYYY'],
  ['ymd_dot', 'YYYY.MM.DD'],
  ['ymd_slash', 'YYYY/MM/DD'],
];

/** One choice of a select; `selected` is the state it opens with. */
function choice(value: string, label: string | undefined, selected: boolean): Markup {
  return html`<option value="${value}" ?selected=${selected}>${label}</option>`;
}

export function formatOptions(selected: string | null | undefined): Markup[] {
  return DATE_FORMATS.map(([value, label]) => choice(value, label, selected === value));
}

/**
 * Die Zeitzonen-Optionen: "Automatisch" plus alle IANA-Zonen, nach Region
 * gruppiert.
 *
 * Die Liste kommt aus dem ICU des BROWSERS und nicht vom Server - sie hat
 * einige hundert Einträge, und sie über die Preferences-Antwort zu schicken
 * hiesse, diesen Ballast in jeden Settings-Aufruf zu legen, obwohl jeder
 * Browser sie selbst besitzt. Der Server prüft den gewählten Wert trotzdem
 * gegen sein eigenes ICU (#829); eine Zone, die nur der Browser kennt,
 * bekommt ein 400 statt still zu landen.
 *
 * Die erste Option speichert den leeren Wert und stellt damit auf den Rückfall
 * zurück (TZ → Systemzone → UTC). Die Zone, die dann tatsächlich gilt, nennt
 * die Hinweiszeile (`timezoneHintText`) - sonst wäre "Automatisch" eine Zusage
 * ohne Inhalt. Bis R21 stand sie im Label selbst und wurde mobil gekappt
 * ("Automatisch (Eur…").
 */
function timeZoneList(selected: string | null | undefined): string[] {
  let zones: string[] = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { zones = []; }
  // Eine gespeicherte Zone, die dieses ICU nicht (mehr) kennt, muss sichtbar
  // bleiben: sonst zeigte das Feld "Automatisch", während der Server weiter die
  // alte Zone benutzt - ein Select, das die Wahrheit verschweigt.
  if (selected && !zones.includes(selected)) zones = [...zones, selected].sort();
  return zones;
}

const zoneArea = (zone: string): string => (zone.includes('/') ? zone.slice(0, zone.indexOf('/')) : 'Other');
// Was nach der Region (der optgroup) uebrig bleibt: "Argentina/Buenos Aires".
const zoneRest = (zone: string): string => (zone.includes('/') ? zone.slice(zone.indexOf('/') + 1) : zone).replace(/_/g, ' ');

/**
 * Name einer Zone in der Auswahl (#2166): die Stadt ("New Salem" statt
 * "North Dakota/New Salem", das am Telefon gekappt war). Teilen sich zwei
 * Zonen einer Gruppe die Stadt, behalten beide den Rest mit Zwischenstufe -
 * die Liste bleibt unterscheidbar. Der volle Name steht dann in der
 * Hinweiszeile (`timezoneHintText`).
 */
function timeZoneLabels(zones: string[]): Map<string, string> {
  const city = (zone: string) => zone.slice(zone.lastIndexOf('/') + 1).replace(/_/g, ' ');
  const seen = new Map<string, number>();
  for (const zone of zones) {
    const key = `${zoneArea(zone)}/${city(zone)}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return new Map(zones.map((zone): [string, string] => [zone, seen.get(`${zoneArea(zone)}/${city(zone)}`)! > 1 ? zoneRest(zone) : city(zone)]));
}

/** `short`: only automatic, UTC and the zone in force - what the closed select shows (#2359). */
export function timeZoneOptions(selected: string | null | undefined, { short = false }: { short?: boolean } = {}): Markup {
  const zones = timeZoneList(selected);
  const labels = timeZoneLabels(zones);

  const auto = choice('', t('settings.timezoneAuto'), !selected);

  // UTC von Hand davor. `Intl.supportedValuesOf('timeZone')` fuehrt WEDER `UTC`
  // NOCH ein einziges `Etc/*` - und UTC ist ausgerechnet der Auslieferungs-
  // Default dieser App. Ohne diese Zeile ist die eine Zone nicht waehlbar, die
  // ein Admin ausdruecklich festnageln will, damit die Anzeige nicht mit `TZ`
  // mitwandert. Steht vor den Gruppen statt in einer eigenen "Other"-Gruppe mit
  // genau einem Eintrag: sie ist der Sonderfall, nicht eine Region.
  const utc = choice('UTC', 'UTC', selected === 'UTC');

  const groups = new Map<string, string[]>();
  for (const zone of zones) {
    if (zone === 'UTC') continue; // steht schon oben
    if (short && zone !== selected) continue;
    const area = zoneArea(zone);
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area)!.push(zone);
  }
  const body = [...groups.entries()].map(([area, list]) => {
    const opts = list.map((zone) => (
      // Das Label laesst die Region weg - die steht schon an der optgroup, und
      // "America > America/New York" liest sich wie ein Fehler. Seit #2166
      // auch eine Zwischenstufe ("Argentina/", "North Dakota/"): die Stadt
      // allein, siehe `timeZoneLabels`. Der VALUE bleibt die volle IANA-Kennung.
      choice(zone, labels.get(zone), zone === selected)
    ));
    return html`<optgroup label="${area}">${opts}</optgroup>`;
  });

  return html`${auto}${utc}${body}`;
}

const withLanguage = (region: string, language: string): string => t('settings.regionWithLanguage', { region, language });

/** Voller Name einer Region ("Vereinigte Arabische Emirate", "Kanada (Französisch)"). */
function regionFullName(code: string): string {
  return regionLabel(code, getLocale(), withLanguage);
}

/**
 * Name einer Region in der Auswahl (#2151): kurz genug fuer die geschlossene
 * Auswahl am Telefon ("VAE", "Kanada (FR)"). Der volle Name steht dann in der
 * Hinweiszeile (`regionHintText`).
 */
function regionShortName(code: string): string {
  return regionShortLabel(code, getLocale(), {
    countryName: (country) => (SHORT_NAME_COUNTRIES.includes(country) ? t(`settings.regionShort.${country}`) : null),
    withLanguage,
  });
}

/**
 * Die Hinweiszeile der Region: beginnt mit dem vollen Namen, wenn die Auswahl
 * nur die Kurzform zeigt - dasselbe Muster wie Datensprache und Zone (R21).
 */
export function regionHintText(code: string): string {
  if (!REGION_CODES.includes(code)) return t('settings.regionHint');
  const full = regionFullName(code);
  return hintWithCurrent(t('settings.regionHint'), full === regionShortName(code) ? null : full);
}

export function regionOptions(selectedRegion: string): Markup {
  const locale = getLocale();
  // Nach dem angezeigten Namen sortieren, nicht nach der Reihenfolge in
  // REGION_PRESETS: die ist nach Sprachfamilie gruppiert und war bei einem
  // Dutzend Einträgen noch überschaubar. Mit der Amerika-Abdeckung sind es
  // über 60 - da findet man "Spanisch (Peru)" nur alphabetisch wieder.
  // Die Herleitung der Region bleibt von der Sortierung unberührt, sie liest das Objekt.
  const presets = [...REGION_CODES]
    .map((code) => ({ code, label: regionShortName(code) }))
    .sort((a, b) => a.label.localeCompare(b.label, locale))
    .map(({ code, label }) => choice(code, label, selectedRegion === code));
  return html`${presets}${choice(CUSTOM_REGION, t('settings.regionCustom'), selectedRegion === CUSTOM_REGION)}`;
}

function localeLabel(locale: string): string {
  return languageLabel(locale, getLocale());
}

/**
 * Name einer Sprache in den beiden Sprachwahlen, kurz (#2151, siehe
 * `languageShortLabel`). Der volle Name (`localeLabel`) steht in der
 * Hinweiszeile der Datensprache.
 */
function localeShortLabel(locale: string): string {
  return languageShortLabel(locale, getLocale(), (tag) => (
    SHORT_NAME_LANGUAGES.includes(tag) ? t(`settings.languageShort.${languageShortKey(tag)}`) : null
  ));
}

export function localeOptions(): Markup {
  const storedLocale = safeStorageGet('yuvomi-locale');
  return html`${choice('system', t('settings.localeSystem'), !storedLocale)}${
    getSupportedLocales().map((locale) => choice(locale, localeShortLabel(locale), storedLocale === locale))}`;
}

/**
 * DER WERT IST KURZ, DAS DETAIL STEHT VORN IN DER HINWEISZEILE (R21, Critique
 * 2026-10-21, Entscheidung Ulas): mobil hat die geschlossene Auswahl rund
 * 180 px, und "Automatisch (Englisch)" endete dort als "Automatisch (Engl…" -
 * abgeschnitten genau an der Stelle, die sagt, was gilt. Die Zeile sagt jetzt
 * "Automatisch", die Hinweiszeile beginnt mit "Zurzeit: Englisch." (bis R24
 * "Gerade Englisch." - G6-Einst-P3-6: neben deutscher Oberflaeche las sich
 * das wie "sogar Englisch"; jetzt dieselbe Form wie in jeder anderen Sprache).
 *
 * Ohne `current` bleibt der Hinweis, wie er ist: eine ausdrücklich gewählte
 * Sprache oder Zone steht schon vollständig in der Auswahl. Seit #2151 gilt
 * dasselbe fuer Region und Sprache in Kurzform: "VAE" in der Auswahl,
 * "Zurzeit: Vereinigte Arabische Emirate." vorn im Hinweis.
 */
export function hintWithCurrent(hint: string, current: string | null): string {
  return current ? t('settings.hintWithCurrent', { value: current, hint }) : hint;
}

/**
 * Die Hinweiszeile der Datensprache. Bei "automatisch" nennt sie die Sprache,
 * auf die die Automatik fiele - `language_auto`, nicht `language_effective`.
 * Bei explizit gewählter Sprache sind die beiden verschieden, und
 * `language_effective` würde dort genau die gewählte Sprache als
 * Automatik-Ergebnis ausgeben.
 */
export function dataLanguageHintText(selected: string | null | undefined, auto_: string | undefined): string {
  if (!selected) return hintWithCurrent(t('settings.dataLanguageHint'), localeLabel(auto_ || 'en'));
  const full = localeLabel(selected);
  return hintWithCurrent(t('settings.dataLanguageHint'), full === localeShortLabel(selected) ? null : full);
}

/**
 * Die Hinweiszeile der Haushaltszone: bei "automatisch" mit der Zone, die gilt.
 * Eine gewaehlte Zone, die in der Auswahl nur als Stadt steht ("New Salem"),
 * nennt hier ihren vollen Namen (#2166).
 */
export function timezoneHintText(selected: string | null | undefined, effective: string | null | undefined): string {
  if (!selected) return hintWithCurrent(t('settings.timezoneHint'), effective || 'UTC');
  const short = timeZoneLabels(timeZoneList(selected)).get(selected);
  return hintWithCurrent(t('settings.timezoneHint'), short === zoneRest(selected) ? null : selected.replace(/_/g, ' '));
}

/**
 * Die Waehrungen der Auswahl (#2166): Code und Symbol ("GBP £"), der Code
 * haelt jede Option unterscheidbar. "AED - Dirham der Vereinigten Arabischen
 * Emirate" war am Telefon in 17 von 26 Sprachen gekappt; der volle Name steht
 * jetzt vorn in der Hinweiszeile (`currencyHintText`). Der Kreditdialog im
 * Budget hat die volle Breite und behaelt "Code - Name".
 */
export function currencyOptions(selected: string | null | undefined): Markup[] {
  return CURRENCY_CODES.map((code) => choice(code, currencyShortLabel(code), code === selected));
}

/** Die Hinweiszeile der Waehrung: beginnt mit ihrem vollen Namen. */
export function currencyHintText(code: string | null | undefined): string {
  return hintWithCurrent(t('settings.currencyHint'), code ? currencyName(code) : null);
}

/**
 * Optionen für die Datensprache des Haushalts (#631, #632). Der leere Wert steht
 * für "automatisch"; welche Sprache das gerade ist, sagt die Hinweiszeile
 * (`dataLanguageHintText`).
 */
export function dataLanguageOptions(selected: string | null | undefined): Markup {
  return html`${choice('', t('settings.dataLanguageAuto'), !selected)}${
    getSupportedLocales().map((locale) => choice(locale, localeShortLabel(locale), selected === locale))}`;
}
