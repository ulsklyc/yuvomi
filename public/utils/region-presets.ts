/**
 * Module: region and format presets (phase 4, R1)
 * Purpose: A pure interface convenience layer over the household-wide fields currency,
 *          date_format and time_format. Moved out of settings because the router and
 *          utils/money.ts use it for number formatting (numberLocaleFor, REGION_CODES); the
 *          personal-appearance settings sheet uses the rest for its region picker.
 * Dependencies: none.
 */
// Region/format presets: a pure UI convenience layer over the household-wide
// fields currency / date_format / time_format. NO separate `region` field is
// stored - the active region is derived on load via detectRegion() from the
// three existing values.
//
// Every value must be contained in the server-side lists:
//   currency    ∈ CURRENCY_CODES        (public/shared/currency-codes.ts)
//   date_format ∈ DATE_FORMATS          (public/settings/pages/personal-appearance.ts)
//   time_format ∈ { '24h', '12h' }
// (guarded by test/test-region-presets.js).

/** The three household fields a region preset stands for. */
export interface RegionPreset {
  currency: string;
  date_format: string;
  time_format: string;
}

/** The three stored format values; each may be missing. */
export interface RegionValues {
  currency?: string;
  date_format?: string;
  time_format?: string;
}

/** A stored region code together with the three format values. */
export interface RegionPrefs extends RegionValues {
  region?: string;
}

export const CUSTOM_REGION = 'custom';

export const REGION_PRESETS: Record<string, RegionPreset> = {
  'de-DE': { currency: 'EUR', date_format: 'dmy', time_format: '24h' },
  'de-AT': { currency: 'EUR', date_format: 'dmy', time_format: '24h' },
  'de-CH': { currency: 'CHF', date_format: 'dmy', time_format: '24h' },
  'en-US': { currency: 'USD', date_format: 'mdy', time_format: '12h' },
  'en-GB': { currency: 'GBP', date_format: 'dmy_slash', time_format: '24h' },
  'en-CA': { currency: 'CAD', date_format: 'ymd', time_format: '12h' },
  'en-AU': { currency: 'AUD', date_format: 'dmy_slash', time_format: '12h' },
  'en-NZ': { currency: 'NZD', date_format: 'dmy_slash', time_format: '12h' },
  'en-PH': { currency: 'PHP', date_format: 'mdy', time_format: '12h' },
  // #1697: Singapore, CLDR default of en-SG (06/10/2026, 3:05 pm).
  'en-SG': { currency: 'SGD', date_format: 'dmy_slash', time_format: '12h' },
  'fil-PH': { currency: 'PHP', date_format: 'mdy', time_format: '12h' },
  'es-ES': { currency: 'EUR', date_format: 'dmy_slash', time_format: '24h' },
  'ca-ES': { currency: 'EUR', date_format: 'dmy_slash', time_format: '24h' },
  'es-CL': { currency: 'CLP', date_format: 'dmy_slash', time_format: '24h' },
  // America: all sovereign states of North, Central and South America plus the Caribbean.
  // Date and time formats come from the CLDR defaults of the respective locale,
  // not from estimates - which is why Panama is on mdy and Argentina on 12h.
  // Dependent territories (Aruba/AWG, Curaçao/ANG, Cayman/KYD, Bermuda/BMD) are
  // deliberately not included; whoever lives there chooses region "Benutzerdefiniert"
  // (the UI label of "custom").
  'es-MX': { currency: 'MXN', date_format: 'dmy_slash', time_format: '12h' },
  'es-AR': { currency: 'ARS', date_format: 'dmy_slash', time_format: '12h' },
  'es-BO': { currency: 'BOB', date_format: 'dmy_slash', time_format: '12h' },
  'es-CO': { currency: 'COP', date_format: 'dmy_slash', time_format: '12h' },
  'es-CR': { currency: 'CRC', date_format: 'dmy_slash', time_format: '12h' },
  'es-CU': { currency: 'CUP', date_format: 'dmy_slash', time_format: '12h' },
  'es-DO': { currency: 'DOP', date_format: 'dmy_slash', time_format: '12h' },
  'es-EC': { currency: 'USD', date_format: 'dmy_slash', time_format: '12h' },
  'es-GT': { currency: 'GTQ', date_format: 'dmy_slash', time_format: '12h' },
  'es-HN': { currency: 'HNL', date_format: 'dmy_slash', time_format: '12h' },
  'es-NI': { currency: 'NIO', date_format: 'dmy_slash', time_format: '12h' },
  'es-PA': { currency: 'PAB', date_format: 'mdy', time_format: '12h' },
  'es-PE': { currency: 'PEN', date_format: 'dmy_slash', time_format: '12h' },
  'es-PY': { currency: 'PYG', date_format: 'dmy_slash', time_format: '12h' },
  'es-SV': { currency: 'USD', date_format: 'dmy_slash', time_format: '12h' },
  'es-UY': { currency: 'UYU', date_format: 'dmy_slash', time_format: '12h' },
  'es-VE': { currency: 'VES', date_format: 'dmy_slash', time_format: '12h' },
  'fr-CA': { currency: 'CAD', date_format: 'ymd', time_format: '24h' },
  'fr-HT': { currency: 'HTG', date_format: 'dmy_slash', time_format: '24h' },
  'nl-SR': { currency: 'SRD', date_format: 'dmy_slash', time_format: '24h' },
  'en-BZ': { currency: 'BZD', date_format: 'dmy_slash', time_format: '24h' },
  'en-JM': { currency: 'JMD', date_format: 'dmy_slash', time_format: '12h' },
  'en-TT': { currency: 'TTD', date_format: 'dmy_slash', time_format: '12h' },
  'en-BS': { currency: 'BSD', date_format: 'dmy_slash', time_format: '12h' },
  'en-BB': { currency: 'BBD', date_format: 'dmy_slash', time_format: '12h' },
  'en-GY': { currency: 'GYD', date_format: 'dmy_slash', time_format: '12h' },
  // East Caribbean currency area: six states, one identical triple (XCD).
  // detectRegion() returns the same representative for them - the stored `region`
  // field nevertheless keeps the dropdown on the chosen island (#486).
  'en-AG': { currency: 'XCD', date_format: 'dmy_slash', time_format: '12h' },
  'en-DM': { currency: 'XCD', date_format: 'dmy_slash', time_format: '12h' },
  'en-GD': { currency: 'XCD', date_format: 'dmy_slash', time_format: '12h' },
  'en-KN': { currency: 'XCD', date_format: 'dmy_slash', time_format: '12h' },
  'en-LC': { currency: 'XCD', date_format: 'dmy_slash', time_format: '12h' },
  'en-VC': { currency: 'XCD', date_format: 'dmy_slash', time_format: '12h' },
  'fr-FR': { currency: 'EUR', date_format: 'dmy_slash', time_format: '24h' },
  'it-IT': { currency: 'EUR', date_format: 'dmy_slash', time_format: '24h' },
  'sv-SE': { currency: 'SEK', date_format: 'ymd', time_format: '24h' },
  'nb-NO': { currency: 'NOK', date_format: 'dmy', time_format: '24h' },
  'pl-PL': { currency: 'PLN', date_format: 'dmy', time_format: '24h' },
  'cs-CZ': { currency: 'CZK', date_format: 'dmy', time_format: '24h' },
  'uk-UA': { currency: 'UAH', date_format: 'dmy', time_format: '24h' },
  'ru-RU': { currency: 'RUB', date_format: 'dmy', time_format: '24h' },
  'be-BY': { currency: 'BYN', date_format: 'dmy', time_format: '24h' },
  'tr-TR': { currency: 'TRY', date_format: 'dmy', time_format: '24h' },
  'zh-CN': { currency: 'CNY', date_format: 'ymd', time_format: '24h' },
  // Taiwan writes 2026/11/05 and counts in 12h (上午/下午) - both CLDR
  // zh-Hant-TW. With the script subtag, so that regionLocale() falls back to zh-Hant.
  'zh-Hant-TW': { currency: 'TWD', date_format: 'ymd_slash', time_format: '12h' },
  // Hong Kong and Macau write 5/11/2026 and count in 12h - CLDR zh-Hant-HK
  // and zh-Hant-MO. Without these two, a household there would get the language
  // but not its currency (the same gap as VND before #297).
  'zh-Hant-HK': { currency: 'HKD', date_format: 'dmy_slash', time_format: '12h' },
  'zh-Hant-MO': { currency: 'MOP', date_format: 'dmy_slash', time_format: '12h' },
  'ja-JP': { currency: 'JPY', date_format: 'ymd', time_format: '24h' },
  'hi-IN': { currency: 'INR', date_format: 'dmy_slash', time_format: '12h' },
  'pt-PT': { currency: 'EUR', date_format: 'dmy_slash', time_format: '24h' },
  'pt-BR': { currency: 'BRL', date_format: 'dmy_slash', time_format: '24h' },
  'nl-NL': { currency: 'EUR', date_format: 'dmy_dash', time_format: '24h' },
  'ar-AE': { currency: 'AED', date_format: 'dmy_slash', time_format: '12h' },
  'ar-SA': { currency: 'SAR', date_format: 'dmy_slash', time_format: '12h' },
  'ko-KR': { currency: 'KRW', date_format: 'ymd', time_format: '12h' },
  'id-ID': { currency: 'IDR', date_format: 'dmy', time_format: '24h' },
  'ms-MY': { currency: 'MYR', date_format: 'dmy_slash', time_format: '12h' },
  // #841: Israel writes d.M.yyyy and counts in 24h (CLDR he-IL) - the same
  // triple as de-DE except for the currency. The ₪ sign comes from
  // Intl.NumberFormat; it is in no table of its own.
  'he-IL': { currency: 'ILS', date_format: 'dmy', time_format: '24h' },
  'fa-IR': { currency: 'IRR', date_format: 'ymd', time_format: '24h' },
  // #297: three shipped languages had not a single region - whoever set the app
  // to Greek, Hungarian or Vietnamese inevitably landed on "Benutzerdefiniert"
  // (custom) and had to guess currency, date and time one by one. All three
  // triples come from the CLDR default of the locale, not from estimates - twice
  // that was a surprise:
  //   el-GR runs on 12h (2:30 μ.μ.), although all of Europe around it writes 24h,
  //   hu-HU writes the year first (2026. 11. 05.) and is the first region at all
  //   on `ymd_dot`.
  'el-GR': { currency: 'EUR', date_format: 'dmy_slash', time_format: '12h' },
  'hu-HU': { currency: 'HUF', date_format: 'ymd_dot', time_format: '24h' },
  'vi-VN': { currency: 'VND', date_format: 'dmy_slash', time_format: '24h' },
};

// Earlier triple of a region whose preset has changed. Households store `region`
// together with the triple; without this mapping, an already saved household
// would fall back to detectRegion() after the preset change (nl-NL → de-DE:
// other number locale, wrong region in the dropdown). #1847: nl-NL changed from
// dmy to dmy_dash. The entry must stay as long as saved households can still
// carry the old triple.
const LEGACY_REGION_TRIPLES: Record<string, RegionPreset> = {
  'nl-NL': { currency: 'EUR', date_format: 'dmy', time_format: '24h' },
};

export const REGION_CODES = Object.keys(REGION_PRESETS);

// Returns the first region code whose preset matches the three values exactly,
// otherwise CUSTOM_REGION. Several regions share the same triple (e.g. de-DE and
// de-AT) - since no `region` field is stored, only one representative can be
// returned. For the formats this makes no difference.
export function detectRegion({ currency, date_format, time_format }: RegionValues = {}): string {
  for (const [code, preset] of Object.entries(REGION_PRESETS)) {
    if (
      preset.currency === currency
      && preset.date_format === date_format
      && preset.time_format === time_format
    ) {
      return code;
    }
  }
  return CUSTOM_REGION;
}

// Prefers an explicitly stored region as long as its preset still matches the
// stored format values exactly. Needed because several regions share the same
// triple (e.g. fr-FR and es-ES = EUR/dmy_slash/24h): without a stored `region`
// field, detectRegion() always returns the first hit and the dropdown jumps to
// the wrong region after saving (#486). Falls back to detectRegion() when no
// valid region is stored or its preset no longer matches the current values
// (e.g. after a manual format change).
export function resolveRegion({ region, currency, date_format, time_format }: RegionPrefs = {}): string {
  const values: RegionValues = { currency, date_format, time_format };
  const matches = (triple: RegionPreset): boolean => Boolean(triple)
    && triple.currency === values.currency
    && triple.date_format === values.date_format
    && triple.time_format === values.time_format;
  if (region && (matches(REGION_PRESETS[region]) || matches(LEGACY_REGION_TRIPLES[region]))) {
    return region;
  }
  return detectRegion(values);
}

// Returns the BCP-47 locale tag for number/currency formatting (e.g. "de-CH" →
// thousands apostrophe + point decimal separator: 123'456.78). Empty string if
// no matching region applies (then the app formats via the UI language). The
// region codes are valid BCP-47 tags themselves, so they can be used directly
// as Intl locale.
export function numberLocaleFor(prefs: RegionPrefs = {}): string {
  const region = resolveRegion(prefs);
  return REGION_CODES.includes(region) ? region : '';
}

// Countries whose default keeps the language in its name although there is only
// ONE such default: there the format follows the language, not the country
// (de-CH writes 1'234.50, fr-CH 1 234,50). "Switzerland" alone would promise
// everyone there the German-Swiss format. Countries with several defaults
// (Canada, Philippines) need no entry - `regionKeepsLanguage()` counts them.
const LANGUAGE_BOUND_COUNTRIES = ['CH'];

function countryOf(code: string): string {
  return code.slice(code.lastIndexOf('-') + 1);
}

/**
 * Does the name of this region carry its language? Yes if the country has more
 * than one preset (otherwise "Canada" and "Canada" would not be distinguishable)
 * or its language determines the format (LANGUAGE_BOUND_COUNTRIES).
 */
export function regionKeepsLanguage(code: string): boolean {
  const country = countryOf(code);
  return LANGUAGE_BOUND_COUNTRIES.includes(country)
    || REGION_CODES.filter((other) => countryOf(other) === country).length > 1;
}

/**
 * Localized display name of a region code: the COUNTRY ("de-DE" → country name,
 * e.g. "Deutschland"), for multilingual regions with the language ("de-CH" →
 * "Schweiz (Deutsch)").
 *
 * SHORT, BECAUSE THE VALUE STANDS IN THE ROW (R21, Critique 2026-10-21): on mobile
 * the closed selection has about 180 px, and "Deutsch (Deutschland)" ended there
 * as "Deutsch (Deutsch…". Whoever searches for their region searches for their
 * country - the language only says something where the country alone does not.
 *
 * `withLanguage(region, language)` sets the long form so that it follows the page
 * (t('settings.regionWithLanguage')); without it, the form "Country (language)"
 * applies. Falls back to the code if Intl.DisplayNames is not available.
 */
export function regionLabel(
  code: string,
  locale: string,
  withLanguage: (region: string, language: string) => string = (region, language) => `${region} (${language})`,
): string {
  try {
    const region = new Intl.DisplayNames([locale], { type: 'region' }).of(countryOf(code)) || code;
    if (!regionKeepsLanguage(code)) return region;
    const language = new Intl.DisplayNames([locale], { type: 'language' }).of(code.slice(0, code.indexOf('-')));
    return language ? withLanguage(region, language) : region;
  } catch {
    return code;
  }
}

/**
 * Countries whose CLDR name does not fit the closed selection in at least one
 * language (#2151). Their short form per language is under
 * `settings.regionShort.<Country>` - in languages where the full name fits, that
 * key holds the full name. test:settings-navigation keeps the list: every name
 * that overruns the character budget needs an entry here.
 */
export const SHORT_NAME_COUNTRIES = ['AE', 'AG', 'BS', 'DO', 'GB', 'HK', 'KN', 'MO', 'PH', 'SA', 'TT', 'US', 'VC'];

/**
 * Short display name of a region - what is shown in the selection (#2151).
 * The full name (`regionLabel`) is shown in the hint line as soon as it differs
 * from this one.
 *
 * WHY THE VALUE ITSELF IS SHORT: the closed selection shows the text of the chosen
 * option, and that is the same as in the list. A shorter value only for the closed
 * state exists natively only with `appearance: base-select` (not Firefox, Safari
 * only from 27) - without it, the value would be cut off there again. On mobile the
 * selection has about 145 px of text (R17: operating column 50cqi), and
 * "Vereinigte Arabische Emirate" (United Arab Emirates) ended there as
 * "Vereinigte Arabisc…".
 *
 * - Country: `countryName(Country)` (the page reads `settings.regionShort.*`),
 *   otherwise the CLDR name.
 * - Multilingual regions carry their abbreviation instead of the language
 *   ("Kanada (FR)") - the form of the language choice on pages in Canada and
 *   Switzerland, and equally short in every language. With the language spelled
 *   out ("Kanada (Französisch)", "Philippinen (Englisch)"), at least one of these
 *   regions was cut off in 13 of 26 languages.
 *
 * @param code Region code such as "fr-CA"
 * @param locale UI language
 * @param opts
 * @param opts.countryName
 * @param opts.withLanguage
 */
export function regionShortLabel(code: string, locale: string, {
  countryName = () => null,
  withLanguage = (region: string, language: string) => `${region} (${language})`,
}: {
  countryName?: (country: string) => string | null;
  withLanguage?: (region: string, language: string) => string;
} = {}): string {
  try {
    const country = countryOf(code);
    const region = countryName(country) || new Intl.DisplayNames([locale], { type: 'region' }).of(country) || code;
    if (!regionKeepsLanguage(code)) return region;
    return withLanguage(region, code.slice(0, code.indexOf('-')).toUpperCase());
  } catch {
    return code;
  }
}

/**
 * UI languages whose CLDR name does not fit the closed selection in at least one
 * language (#2151): "Portugiesisch (Brasilien)" (Portuguese (Brazil)), "Norwegisch
 * (Bokmål)" (Norwegian (Bokmål)). Short form per language under
 * `settings.languageShort.<tag without hyphen>` ("Portugiesisch (BR)",
 * "Norwegisch" - Bokmål is the only Norwegian the app has). The two Chinese
 * entries are here because their full names ("Chinesisch (vereinfacht)",
 * "Chinesisch (traditionell)" - Simplified, Traditional) overrun the budget in
 * most languages.
 */
export const SHORT_NAME_LANGUAGES = ['en-GB', 'nb', 'pt-BR', 'zh', 'zh-Hant'];

/**
 * Under which tag a UI language looks up its NAME when the code alone says too
 * little (D#1320). `zh` is Simplified, but in CLDR it is only called "Chinesisch"
 * (Chinese) - next to "Chinesisch (traditionell)" the unmarked entry read like the
 * default for all Chinese readers. Only the name follows `zh-Hans`; the code, file
 * and stored value stay `zh`.
 */
const LANGUAGE_LABEL_TAGS: Readonly<Record<string, string>> = Object.freeze({ zh: 'zh-Hans' });

/** Full name (CLDR) of a UI language in `locale`, or the code. */
export function languageLabel(tag: string, locale: string): string {
  try {
    const labelTag = Object.prototype.hasOwnProperty.call(LANGUAGE_LABEL_TAGS, tag) ? LANGUAGE_LABEL_TAGS[tag] : tag;
    return new Intl.DisplayNames([locale], { type: 'language' }).of(labelTag) || tag;
  } catch {
    return tag;
  }
}

/** Key of the short form of a UI language under `settings.languageShort`. */
export const languageShortKey = (tag: string): string => tag.replace('-', '');

/**
 * Short name of a UI language for the language pickers (#2151), short for the
 * same reason as `regionShortLabel`. The full name (CLDR) is shown in the hint
 * line of the data language.
 *
 * @param tag Language tag such as "pt-BR"
 * @param locale UI language
 * @param shortName the page reads `settings.languageShort.*`
 */
export function languageShortLabel(tag: string, locale: string, shortName: (tag: string) => string | null = () => null): string {
  try {
    return shortName(tag) || languageLabel(tag, locale);
  } catch {
    return tag;
  }
}
