/**
 * Modul: Feiertage & Schulferien (Holidays)
 * Zweck: Fetch von der OpenHolidays API, Caching in holiday_cache-Tabelle,
 *        periodischer Sync. Kein API-Key erforderlich.
 * Quelle: https://openholidaysapi.org (open source, kostenlos)
 * Abhängigkeiten: server/utils/db-job.ts (HTTP über das fetch von Node)
 */

import { runDbJob } from '../utils/db-job.ts';
import { createLogger } from '../logger.js';
import { withTx } from '../db/tx.ts';
import { resolveHouseholdLocale } from '../utils/i18n.js';
import { sqlInList } from '../utils/sql-in-list.ts';
import { parseHolidayExtraRegions } from '../settings/values.ts';

/** @typedef {ReturnType<typeof import('../db.js').get>} Connection */

const log = createLogger('Holidays');

const BASE_URL          = 'https://openholidaysapi.org';
const FETCH_TIMEOUT_MS  = 15_000;
const SYNC_YEARS_BACK   = 1;
const SYNC_YEARS_AHEAD  = 2;
const THROTTLE_MS       = 30 * 24 * 60 * 60 * 1000;
// WARTEZEIT NACH EINEM GESCHEITERTEN SPRACH-NACHLAUF. Ein Sprachwechsel wirkt
// sofort - aber wenn der Abruf scheitert, bleibt der Merker offen, und ohne
// diese Bremse liefe bei einem Ausfall der Fremd-API alle
// SYNC_INTERVAL_MINUTES (Voreinstellung 15) ein neuer Anlauf.
const LANGUAGE_RETRY_MS = 60 * 60 * 1000;
// No request starts after this much of a run (#3994). Together with the time limit
// of the last one a run stays below the 60 seconds a restore waits for it
// (RESTORE_WAIT_TIMEOUT_MS in server/utils/restore-state.js). That holds for one run:
// a second one in the queue has its own budget.
const RUN_BUDGET_MS     = 40_000;

// Injizierbare fetch-Implementierung (Default: das fetch von Node). Nur Tests
// überschreiben dies via __setFetchImpl, um die OpenHolidays-API zu mocken.
// node-fetch stand hier noch, als es 38264f575 aus package.json nahm - es kam
// nur noch als Abhängigkeit von googleapis mit (#2006).
const nativeFetch = (...args) => globalThis.fetch(...args);
let fetchImpl = nativeFetch;
function __setFetchImpl(fn) { fetchImpl = fn ?? nativeFetch; }

// --------------------------------------------------------
// API-Abfragen
// --------------------------------------------------------

async function apiFetch(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${BASE_URL}${path}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    // `status` for the route's answer: the class, never a text (Phase 0 H).
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Alle verfügbaren Länder abrufen.
 *
 * ZUSAETZLICH ZU OPENHOLIDAYS: ein paar Laender fuehrt OpenHolidays selbst
 * nicht (#965 - u. a. die USA fehlten ganz), obwohl ihre Feiertage sich ohne
 * Fremd-API aus reiner Datumsarithmetik herleiten lassen (LOCAL_COUNTRIES
 * weiter unten). Die liefert die API selbst nachtraeglich, gewinnt der
 * API-Eintrag - unsere Liste ist ein Zusatz, keine Kopie. Jeder lokale
 * Eintrag traegt `schoolHolidays: false`: es gibt fuer keinen von ihnen eine
 * Datenquelle fuer Schulferien (die sind in den betroffenen Laendern
 * regional/bezirksweise geregelt, nicht national einheitlich), und das
 * Frontend nutzt das Feld, um den Schulferien-Schalter dafuer ehrlich
 * auszugrauen statt eine leere Ebene stillschweigend nichts synchronisieren
 * zu lassen.
 * @returns {Promise<Array<{isoCode: string, name: string, schoolHolidays?: boolean}>>}
 */
async function getCountries() {
  // FAELLT DIE API AUS, BLEIBEN DIE LOKALEN LAENDER WAEHLBAR (Review-Fund zu
  // #965): ohne diesen Fang wurde aus dem Fetch-Fehler ein 502 der Route, das
  // Frontend fiel auf eine leere Liste zurueck - und ausgerechnet die Laender,
  // die gar kein Netz brauchen, waren nicht mehr auswaehlbar. Ein Ausfall der
  // Fremd-API kostet dann nur deren eigene 36 Eintraege, nicht die lokalen.
  let raw = [];
  try {
    raw = await apiFetch('/Countries');
  } catch (err) {
    log.warn(`Fetch /Countries failed (${err.message}) - serving the locally computed countries only`);
    raw = [];
  }
  const apiCountries = (raw ?? []).map((c) => ({
    isoCode: c.isoCode,
    name: resolveName(c.name),
  }));
  const apiCodes = new Set(apiCountries.map((c) => c.isoCode));
  const local = Object.keys(LOCAL_COUNTRIES)
    .filter((isoCode) => !apiCodes.has(isoCode))
    .map((isoCode) => ({ isoCode, name: LOCAL_COUNTRIES[isoCode].name, schoolHolidays: false }));
  return [...apiCountries, ...local].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Unterteilungen (Bundesländer etc.) für ein Land abrufen.
 *
 * GB fuehrt OpenHolidays selbst nicht (siehe getCountries) - die vier
 * britischen Nationen unterscheiden sich in ihren Feiertagen zu stark fuer
 * eine gemeinsame Landesliste (Schottland kennt z. B. keinen Ostermontag,
 * Nordirland zwei zusaetzliche Feiertage), daher werden sie hier synthetisch
 * als Subdivisionen gefuehrt statt die API zu befragen.
 *
 * DIE NAMEN FOLGEN DER SPRACHE DES LESERS (#1723), nicht der Datensprache des
 * Haushalts: die Liste fuellt ein Auswahlfeld und wird nie gespeichert. Ohne
 * `locale` bleibt es bei Englisch, und was OpenHolidays in der gewuenschten
 * Sprache nicht fuehrt, kommt ueber resolveName ebenfalls englisch. Die drei
 * britischen Nationen haben nur ihren englischen Namen.
 * @param {string} countryIsoCode z.B. 'DE'
 * @param {string|null} [locale] eine unterstuetzte App-Sprache ('de', 'pt-BR');
 *   der Aufrufer prueft sie (supportedLocaleFor), hier wird nichts validiert
 * @returns {Promise<Array<{isoCode: string, name: string}>>}
 */
async function getSubdivisions(countryIsoCode, locale = null) {
  if (countryIsoCode === 'GB') return GB_SUBDIVISIONS.slice();
  const raw = await apiFetch(`/Subdivisions?countryIsoCode=${encodeURIComponent(countryIsoCode)}`);
  // OpenHolidays fuehrt Namen je SPRACHE, nicht je Locale: `pt-BR` fragt nach PT.
  const langCode = typeof locale === 'string' && locale ? locale.split('-')[0].toUpperCase() : undefined;
  // OpenHolidays fuehrt die franzoesischen Ferienzonen mit LEEREM isoCode (FR-ZA/ZB/ZC, #3575):
  // `??` liesse ihn stehen, alle drei Zonen haetten denselben leeren Wert, gespeichert wuerde
  // "keine Region", und die Auswahl zeigte danach die letzte Zone.
  return (raw ?? []).map((s) => ({
    isoCode: s.isoCode || s.code,
    name: resolveName(s.name, langCode) || s.shortName || s.isoCode || s.code,
  })).sort((a, b) => a.name.localeCompare(b.name, locale || undefined));
}

/**
 * Schulferien-Gruppen einer Subdivision abrufen. Manche Subdivisionen (v. a.
 * mehrsprachige Schweizer Kantone) teilen sich in mehrere Schulferien-Regime
 * mit abweichenden Terminen, die OpenHolidays nur über das "groups"-Feld
 * unterscheidet – z. B. CH-BE → CH-BE-VS (deutschsprachig) / CH-BE-EO (Berner
 * Jura). Erst ab zwei Gruppen ist die Auswahl relevant; bei 0/1 Gruppe gibt es
 * keine Mehrdeutigkeit und der Picker bleibt ausgeblendet. Die API liefert für
 * diese Gruppen keinen lesbaren Namen, daher wird shortName als Label genutzt. (#434)
 * Ohne Subdivision antwortet ein Land, das keine Subdivisionen fuehrt, mit
 * seinen eigenen Gruppen (Belgien, D#1182); jedes andere mit [].
 * @param {string} countryIsoCode  z.B. 'CH'
 * @param {string|null} [subdivisionCode] z.B. 'CH-BE'
 * @returns {Promise<Array<{code: string, name: string}>>}
 */
async function getGroups(countryIsoCode, subdivisionCode = null) {
  // GB hat keine Schulferien-Gruppen (kein Datenanbieter, siehe getCountries)
  // - ein Abruf gegen die echte API mit einem erfundenen Laendercode waere
  // sinnlos und koennte nur einen Fehlschlag ernten.
  if (countryIsoCode === 'GB') return [];
  const raw = await apiFetch(`/Subdivisions?countryIsoCode=${encodeURIComponent(countryIsoCode)}`);
  // NUR EIN ECHTES ARRAY IST EINE AUSKUNFT (wie beim Sync unten): eine 200 mit
  // anderem Rumpf als "keine Gruppen" zu melden, liesse die Einstellungen die
  // gespeicherte Gruppe beim naechsten Speichern loeschen (Review zu PR #1186).
  if (!Array.isArray(raw)) throw new Error('Unexpected /Subdivisions response shape');
  let groups;
  if (subdivisionCode) {
    const match = raw.find((s) => (s.code ?? s.isoCode) === subdivisionCode);
    groups = Array.isArray(match?.groups) ? match.groups : [];
  } else {
    // LAND OHNE SUBDIVISIONEN, ABER MIT GRUPPEN (D#1182): Belgien fuehrt
    // OpenHolidays ohne eine einzige Subdivision, trennt die Schulferien aber
    // nach Sprachgemeinschaft (BE-DE/BE-FR/BE-NL). Die Gruppen haengen dort am
    // Land - ohne diesen Zweig gab es nichts zu waehlen, und der Kalender
    // zeigte alle drei Regime nebeneinander. Fuehrt ein Land Subdivisionen,
    // gehoeren seine Gruppen zu ihnen (DE-MV-ABS, CH-BE-VS) und sind ohne
    // gewaehlte Region keine Antwort.
    if (raw.length > 0) return [];
    const countryGroups = await apiFetch(`/Groups?countryIsoCode=${encodeURIComponent(countryIsoCode)}`);
    if (!Array.isArray(countryGroups)) throw new Error('Unexpected /Groups response shape');
    groups = countryGroups;
  }
  return groups
    .map((g) => ({
      code: g.code ?? g.isoCode,
      name: resolveName(g.name) || g.shortName || g.code || g.isoCode,
    }))
    .filter((g) => g.code)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Den Anzeigenamen aus dem name-Array waehlen: Wunschsprache, sonst Englisch,
 * sonst die erste angebotene.
 *
 * DIE ZWEITE STUFE IST DER PUNKT. Vorher hiess die Kaskade "Wunsch, sonst die
 * erste" - und was OpenHolidays als erste liefert, ist die Landessprache. Ein
 * englischsprachiger Haushalt in Katalonien bekam damit fuer jeden Feiertag,
 * den die API nicht auf Englisch fuehrt, den spanischen Namen, ohne dass das
 * irgendwo zu sehen gewesen waere. Englisch ist die Sprache, die OpenHolidays
 * fuer nahezu jedes Land mitliefert; sie ist die bessere Auskunft als "was der
 * Server zufaellig zuerst nennt". Die erste bleibt als letzter Halt.
 *
 * @param {Array<{language, text}>} nameArr
 * @param {string} [preferLang='EN'] Sprachcode in Grossbuchstaben
 */
function resolveName(nameArr, preferLang = 'EN') {
  if (!Array.isArray(nameArr) || nameArr.length === 0) return '';
  const pick = (lang) => nameArr.find((n) => n.language === lang);
  return (pick(preferLang) ?? pick('EN') ?? nameArr[0]).text ?? '';
}

function formatIsoDate(date) {
  return date.toISOString().slice(0, 10);
}

function utcDate(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day));
}

function addDays(date, days) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utcDate(year, month, day);
}

// --------------------------------------------------------
// Lokal berechnete Feiertage (#965)
//
// OpenHolidays deckt 36 Laender ab, ueberwiegend Europa plus BR/MX/ZA - kein
// Fremddienst dazwischen bedeutet aber, dass ein fehlendes Land (die USA
// waren der gemeldete Fall) sich nur ueber eine LOKALE Liste nachruesten
// laesst, nicht ueber einen zweiten Anbieter (bewusste Entscheidung: ein
// zweiter Live-Dienst waere ein zweiter Ausfallpunkt fuer ein einzelnes Land).
// Diese Liste ist reine Datumsarithmetik - kein Netzwerk, kein Cache-Sonderfall
// - und laeuft ueber denselben Weg wie die Brasilien-Ersatzliste, die es schon
// vor #965 gab; Brasilien ist unten selbst auf dieses Schema umgestellt, damit
// seine bestehenden Tests als Gleichheitsbeweis fuer die Umstellung dienen.
//
// AUFGENOMMEN WURDE NUR, WAS SICH OHNE JAHR-FUER-JAHR-DEKRET HERLEITEN LAESST:
// feste Daten, "n-ter Wochentag", Osterversatz, plus - fuer Matariki - eine von
// der neuseeländischen Regierung bereits bis 2052 veroeffentlichte Tabelle
// (kein Mondkalender-Algorithmus, eine echte amtliche Liste). Bewusst NICHT
// aufgenommen: monderechnete Feiertage (z. B. islamische Feste - Mondsichtung,
// keine Formel), jahresweise dekretierte Bruecktage (Argentinien u. a.) und
// Feiertage, die sich je Bundesstaat/Provinz unterscheiden (US-Bundesstaaten,
// australische Bundesstaaten). Diese Laender bleiben bewusst aussen vor, statt
// eine falsche Zuversicht vorzutaeuschen - siehe die ICS-Abo-Empfehlung in den
// Einstellungen fuer genau diesen Fall.
// --------------------------------------------------------

const SUN = 0, MON = 1, TUE = 2, WED = 3, THU = 4, FRI = 5, SAT = 6;

/** n-tes Vorkommen eines Wochentags in einem Monat; n=-1 -> letztes Vorkommen. */
function nthWeekdayOfMonth(year, month, weekday, n) {
  if (n === -1) {
    const last = utcDate(year, month + 1, 0); // Tag 0 des Folgemonats = letzter Tag dieses Monats
    const diff = (last.getUTCDay() - weekday + 7) % 7;
    return addDays(last, -diff);
  }
  const first = utcDate(year, month, 1);
  const diff = (weekday - first.getUTCDay() + 7) % 7;
  return addDays(first, diff + (n - 1) * 7);
}

/**
 * Letzter Montag an oder vor `maxDay` des Monats. Fuer Kanadas Victoria Day
 * ("Monday preceding May 25", gesetzlich der Montag zwischen dem 18. und 24.
 * Mai inklusive - NICHT einfach "letzter Montag im Mai": faellt der 25. Mai
 * selbst auf einen Montag, bleibt Victoria Day trotzdem der 18., weil das
 * Gesetz "preceding May 25" sagt, nicht "on or before").
 */
function lastMondayOnOrBefore(year, month, maxDay) {
  const d = utcDate(year, month, maxDay);
  const diff = (d.getUTCDay() - MON + 7) % 7;
  return addDays(d, -diff);
}

/** US-Beobachtungsregel: Samstag -> Freitag davor, Sonntag -> Montag danach. */
function usObserved(date) {
  const dow = date.getUTCDay();
  if (dow === SAT) return addDays(date, -1);
  if (dow === SUN) return addDays(date, 1);
  return date;
}

/**
 * Kanadas Regel (Holidays Act / Bills of Exchange Act, belegt fuer Canada Day
 * woertlich im Gesetzestext, fuer die uebrigen vier per Arbeitsrecht-Praxis):
 * nur Sonntag verschiebt auf den folgenden Montag. Samstag bleibt bewusst
 * unveraendert - dafuer gibt es keine einheitliche landesweite Regel, sondern
 * abweichende Provinz-Praxis (siehe Recherche zu #965), und eine erfundene
 * Verschiebung waere schlimmer als gar keine.
 */
function sundayToMonday(date) {
  return date.getUTCDay() === SUN ? addDays(date, 1) : date;
}

/**
 * "Mondayisation" (UK/Neuseeland): faellt der Tag auf Samstag oder Sonntag,
 * gilt der naechste Montag als Feiertag.
 */
function mondayised(date) {
  const dow = date.getUTCDay();
  if (dow !== SAT && dow !== SUN) return date;
  return addDays(date, (MON - dow + 7) % 7);
}

/**
 * Verschiebungstabelle fuer ein Feiertags-PAAR an aufeinanderfolgenden Tagen
 * (Weihnachten/Boxing Day in UK und Neuseeland; Neujahr/2. Januar in
 * Schottland und Neuseeland) - amtlich bestaetigt (siehe #965-Recherche,
 * u. a. GOV.UK, mygov.scot): faellt Tag 1 auf einen Werktag, bleibt beides
 * unveraendert. Faellt Tag 1 auf Freitag, ist nur Tag 2 (Samstag) betroffen
 * und ruesckt auf den folgenden Montag. Faellt Tag 1 auf Samstag, ruecken
 * BEIDE vor - Tag 1 auf Montag, Tag 2 (Sonntag) auf Dienstag, damit sie sich
 * nicht denselben Tag teilen. Faellt Tag 1 auf Sonntag, bleibt Tag 2 (der
 * bereits Montag ist) unveraendert, und nur Tag 1 ruesckt auf Dienstag vor.
 * Kein Algorithmus rekonstruiert das zuverlaessiger als die Tabelle selbst -
 * sie deckt alle sieben moeglichen Wochentage ab.
 */
const PAIR_SHIFT_DAYS = {
  [MON]: [0, 0], [TUE]: [0, 0], [WED]: [0, 0], [THU]: [0, 0],
  [FRI]: [0, 2], [SAT]: [2, 2], [SUN]: [2, 0],
};

function mondayisedPair(day1Date) {
  const [off1, off2] = PAIR_SHIFT_DAYS[day1Date.getUTCDay()];
  return [addDays(day1Date, off1), addDays(day1Date, 1 + off2)];
}

/**
 * Namen-Kaskade fuer lokal berechnete Feiertage: dieselbe Regel wie
 * resolveName fuer API-Namen (Wunschsprache, sonst Englisch, sonst was da
 * ist) - Konsistenz ist der Punkt, nicht nur Bequemlichkeit (#946 galt genauso
 * fuer den alten Brasilien-Ersatz).
 * @param {string|Record<string,string>} names einzelner String oder Sprachcode-Map
 */
function resolveLocalName(names, langCode) {
  if (typeof names === 'string') return names;
  const lang = String(langCode || '').toUpperCase();
  return names[lang] ?? names.EN ?? Object.values(names)[0];
}

/**
 * Ein einzelnes Regel-Datum fuer ein Jahr aufloesen. `table`-Regeln ohne
 * Eintrag fuer das gefragte Jahr liefern `null` - lieber eine Luecke als ein
 * geratenes Datum (gilt fuer Matariki ausserhalb der von der neuseelaendischen
 * Regierung veroeffentlichten Jahre 2022-2052).
 */
function resolveRuleDate(rule, year) {
  switch (rule.type) {
    case 'fixed': return utcDate(year, rule.month, rule.day);
    case 'nth': return nthWeekdayOfMonth(year, rule.month, rule.weekday, rule.n);
    case 'lastMondayOnOrBefore': return lastMondayOnOrBefore(year, rule.month, rule.maxDay);
    case 'easter': return addDays(easterSunday(year), rule.offset);
    case 'table': {
      const raw = rule.dates[year];
      if (!raw) return null;
      const [m, d] = raw.split('-').map(Number);
      return utcDate(year, m, d);
    }
    default: throw new Error(`Unbekannter Regeltyp: ${rule.type}`);
  }
}

function applyObservance(date, observance) {
  switch (observance) {
    case 'us': return usObserved(date);
    case 'sundayToMonday': return sundayToMonday(date);
    case 'mondayised': return mondayised(date);
    default: return date;
  }
}

/** Ein Eintrag-Array (siehe LOCAL_COUNTRIES) fuer ein Jahr in Cache-Zeilen expandieren. */
function expandCountryEntries(entries, year, langCode) {
  const out = [];
  for (const entry of entries) {
    if (entry.rule.type === 'pair') {
      const day1 = utcDate(year, entry.rule.month, entry.rule.day1);
      const [d1, d2] = mondayisedPair(day1);
      out.push([d1, entry.names[0]], [d2, entry.names[1]]);
      continue;
    }
    const base = resolveRuleDate(entry.rule, year);
    if (!base) continue;
    out.push([applyObservance(base, entry.observance), entry.names]);
  }
  return out
    .map(([date, names]) => {
      const iso = formatIsoDate(date);
      return { startDate: iso, endDate: iso, name: resolveLocalName(names, langCode) };
    })
    .sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0));
}

// ---- Brasilien ---------------------------------------------------------
// Selbst auf das Regel-Schema umgestellt (vorher eigene brazilPublicHolidays/
// localizedBrazilHolidayName-Funktionen) - die bestehende Testsuite dieser
// Liste liefert damit den Gleichheitsbeweis, dass die Umstellung nichts
// veraendert hat.
const BR_PUBLIC_HOLIDAYS = [
  { names: { PT: 'Confraternização Universal', EN: 'Universal Brotherhood Day' }, rule: { type: 'fixed', month: 1, day: 1 } },
  { names: { PT: 'Sexta-feira Santa', EN: 'Good Friday' }, rule: { type: 'easter', offset: -2 } },
  { names: { PT: 'Tiradentes', EN: 'Tiradentes Day' }, rule: { type: 'fixed', month: 4, day: 21 } },
  { names: { PT: 'Dia do Trabalho', EN: 'Labour Day' }, rule: { type: 'fixed', month: 5, day: 1 } },
  { names: { PT: 'Independência do Brasil', EN: 'Independence Day' }, rule: { type: 'fixed', month: 9, day: 7 } },
  { names: { PT: 'Nossa Senhora Aparecida', EN: 'Our Lady of Aparecida' }, rule: { type: 'fixed', month: 10, day: 12 } },
  { names: { PT: 'Finados', EN: "All Souls' Day" }, rule: { type: 'fixed', month: 11, day: 2 } },
  { names: { PT: 'Proclamação da República', EN: 'Republic Proclamation Day' }, rule: { type: 'fixed', month: 11, day: 15 } },
  { names: { PT: 'Dia Nacional de Zumbi e da Consciência Negra', EN: 'National Zumbi and Black Consciousness Day' }, rule: { type: 'fixed', month: 11, day: 20 } },
  { names: { PT: 'Natal', EN: 'Christmas Day' }, rule: { type: 'fixed', month: 12, day: 25 } },
];

// ---- USA ------------------------------------------------------------
// 11 Bundesfeiertage. Beobachtungsregel per Executive-Order-Praxis (OPM):
// Samstag -> Freitag davor, Sonntag -> Montag danach; die "n-ter Wochentag"-
// Feiertage fallen konstruktionsbedingt nie aufs Wochenende. Nur EN-Namen -
// bewusst dokumentierte Einschraenkung, siehe PR-Beschreibung.
const US_PUBLIC_HOLIDAYS = [
  { names: "New Year's Day", rule: { type: 'fixed', month: 1, day: 1 }, observance: 'us' },
  { names: 'Martin Luther King, Jr. Day', rule: { type: 'nth', month: 1, weekday: MON, n: 3 } },
  { names: "Washington's Birthday", rule: { type: 'nth', month: 2, weekday: MON, n: 3 } },
  { names: 'Memorial Day', rule: { type: 'nth', month: 5, weekday: MON, n: -1 } },
  { names: 'Juneteenth National Independence Day', rule: { type: 'fixed', month: 6, day: 19 }, observance: 'us' },
  { names: 'Independence Day', rule: { type: 'fixed', month: 7, day: 4 }, observance: 'us' },
  { names: 'Labor Day', rule: { type: 'nth', month: 9, weekday: MON, n: 1 } },
  { names: 'Columbus Day', rule: { type: 'nth', month: 10, weekday: MON, n: 2 } },
  { names: 'Veterans Day', rule: { type: 'fixed', month: 11, day: 11 }, observance: 'us' },
  { names: 'Thanksgiving Day', rule: { type: 'nth', month: 11, weekday: THU, n: 4 } },
  { names: 'Christmas Day', rule: { type: 'fixed', month: 12, day: 25 }, observance: 'us' },
];

// ---- Kanada -----------------------------------------------------------
// 10 landesweite gesetzliche Feiertage (fuer bundesrechtlich geregelte
// Arbeitsverhaeltnisse - der ueblich zitierte Referenzsatz). EN+FR-Namen,
// wie bei Brasilien PT+EN - durchlaeuft dieselbe Sprachkaskade. Kanada fuehrt
// nur Karfreitag, keinen Ostermontag als Bundesfeiertag.
//
// BEOBACHTUNG NUR SONNTAG->MONTAG (sundayToMonday oben), UNABHAENGIG PRO TAG -
// anders als UK/Neuseeland gibt es hier KEIN Paar-Schema, das eine Kollision
// zwischen Weihnachten und Boxing Day vermeidet. Faellt Weihnachten auf einen
// Sonntag (z. B. 2022), ruecken beide - der verschobene Weihnachtstag UND der
// unveraenderte Boxing Day - auf denselben Montag (26.12.2022): zwei Zeilen,
// ein Datum. Fuer einen Familienkalender ist das unschaedlich (zwei Balken am
// selben Tag statt einer), aber bewusst dokumentiert, damit es nicht als
// uebersehener Fehler gilt - fuer Kanada ist keine Quelle gefunden worden, die
// eine UK-Stil-Kollisionsvermeidung belegt, und eine erfundene waere schlimmer
// als die dokumentierte Ueberschneidung.
// Victoria Day per Sonderregel (lastMondayOnOrBefore).
const CA_PUBLIC_HOLIDAYS = [
  { names: { EN: "New Year's Day", FR: "Jour de l'An" }, rule: { type: 'fixed', month: 1, day: 1 }, observance: 'sundayToMonday' },
  { names: { EN: 'Good Friday', FR: 'Vendredi saint' }, rule: { type: 'easter', offset: -2 } },
  { names: { EN: 'Victoria Day', FR: 'Fête de la Reine' }, rule: { type: 'lastMondayOnOrBefore', month: 5, maxDay: 24 } },
  { names: { EN: 'Canada Day', FR: 'Fête du Canada' }, rule: { type: 'fixed', month: 7, day: 1 }, observance: 'sundayToMonday' },
  { names: { EN: 'Labour Day', FR: 'Fête du Travail' }, rule: { type: 'nth', month: 9, weekday: MON, n: 1 } },
  { names: { EN: 'National Day for Truth and Reconciliation', FR: 'Journée nationale de la vérité et de la réconciliation' }, rule: { type: 'fixed', month: 9, day: 30 } },
  { names: { EN: 'Thanksgiving', FR: 'Action de grâce' }, rule: { type: 'nth', month: 10, weekday: MON, n: 2 } },
  { names: { EN: 'Remembrance Day', FR: 'Jour du Souvenir' }, rule: { type: 'fixed', month: 11, day: 11 }, observance: 'sundayToMonday' },
  { names: { EN: 'Christmas Day', FR: 'Noël' }, rule: { type: 'fixed', month: 12, day: 25 }, observance: 'sundayToMonday' },
  { names: { EN: 'Boxing Day', FR: 'Lendemain de Noël' }, rule: { type: 'fixed', month: 12, day: 26 }, observance: 'sundayToMonday' },
];

// ---- Vereinigtes Koenigreich --------------------------------------------
// Keine gemeinsame Landesliste: die vier Nationen unterscheiden sich zu
// stark (Schottland ohne Ostermontag, mit eigenem Sommertermin und 2.
// Januar; Nordirland mit zwei Zusatzfeiertagen) - je Subdivision eine
// vollstaendige eigene Liste statt eines "Basis + Zuschlag"-Schemas, das an
// der Realitaet vorbeigegangen waere. GB_SUBDIVISIONS (unten) ist die
// Auswahl dafuer; ohne gewaehlte Subdivision gilt England & Wales.
const GB_ENGLAND_WALES_HOLIDAYS = [
  { names: "New Year's Day", rule: { type: 'fixed', month: 1, day: 1 }, observance: 'mondayised' },
  { names: 'Good Friday', rule: { type: 'easter', offset: -2 } },
  { names: 'Easter Monday', rule: { type: 'easter', offset: 1 } },
  { names: 'Early May Bank Holiday', rule: { type: 'nth', month: 5, weekday: MON, n: 1 } },
  { names: 'Spring Bank Holiday', rule: { type: 'nth', month: 5, weekday: MON, n: -1 } },
  { names: 'Summer Bank Holiday', rule: { type: 'nth', month: 8, weekday: MON, n: -1 } },
  { names: ['Christmas Day', 'Boxing Day'], rule: { type: 'pair', month: 12, day1: 25 } },
];

const GB_SCOTLAND_HOLIDAYS = [
  // '2nd January' in GOV.UK-Schreibweise (bank-holidays.json), nicht '2 January'.
  { names: ["New Year's Day", '2nd January'], rule: { type: 'pair', month: 1, day1: 1 } },
  { names: 'Good Friday', rule: { type: 'easter', offset: -2 } },
  { names: 'Early May Bank Holiday', rule: { type: 'nth', month: 5, weekday: MON, n: 1 } },
  { names: 'Spring Bank Holiday', rule: { type: 'nth', month: 5, weekday: MON, n: -1 } },
  // Schottlands Sommertermin ist der ERSTE Montag im August, nicht der letzte
  // wie in England/Wales - keine Tippfehler-Variante derselben Regel.
  { names: 'Summer Bank Holiday', rule: { type: 'nth', month: 8, weekday: MON, n: 1 } },
  // St Andrew's Day IST mondayised: der St Andrew's Day Bank Holiday
  // (Scotland) Act 2007 s.1(2) verlegt ihn auf den folgenden Montag, wenn der
  // 30.11. auf ein Wochenende faellt - GOV.UK (bank-holidays.json) fuehrt
  // entsprechend 2019-12-02, 2024-12-02 und 2025-12-01 als Ersatztage. Ein
  // frueherer Kommentar hier behauptete das Gegenteil, und genau daran hing
  // der Review-Fund zu #965: 2025 (Sonntag) lag im Sync-Fenster und stand
  // einen Tag zu frueh im Kalender.
  { names: "St Andrew's Day", rule: { type: 'fixed', month: 11, day: 30 }, observance: 'mondayised' },
  { names: ['Christmas Day', 'Boxing Day'], rule: { type: 'pair', month: 12, day1: 25 } },
];

const GB_NORTHERN_IRELAND_HOLIDAYS = [
  ...GB_ENGLAND_WALES_HOLIDAYS.slice(0, -1),
  { names: "St Patrick's Day", rule: { type: 'fixed', month: 3, day: 17 }, observance: 'mondayised' },
  { names: 'Battle of the Boyne (Orangemen’s Day)', rule: { type: 'fixed', month: 7, day: 12 }, observance: 'mondayised' },
  ...GB_ENGLAND_WALES_HOLIDAYS.slice(-1),
];

const GB_SUBDIVISIONS = [
  { isoCode: 'GB-ENG', name: 'England and Wales' },
  { isoCode: 'GB-NIR', name: 'Northern Ireland' },
  { isoCode: 'GB-SCT', name: 'Scotland' },
];

function gbHolidaysFor(subdivision) {
  if (subdivision === 'GB-SCT') return GB_SCOTLAND_HOLIDAYS;
  if (subdivision === 'GB-NIR') return GB_NORTHERN_IRELAND_HOLIDAYS;
  return GB_ENGLAND_WALES_HOLIDAYS;
}

// ---- Australien ---------------------------------------------------------
// Nur landesweite Feiertage. KEINE Wochenend-Verschiebung: es gibt kein
// Bundesgesetz dafuer, jeder Bundesstaat erlaesst seine eigene Ersatztag-
// Regel (siehe #965-Recherche) - ein erfundenes bundesweites Ausweichdatum
// waere in mindestens einem Bundesstaat schlicht falsch. Feiertage, die je
// Bundesstaat variieren (Queen's/King's Birthday, Labour Day), bleiben aussen
// vor wie bei jedem anderen Land dieser Liste.
const AU_PUBLIC_HOLIDAYS = [
  { names: "New Year's Day", rule: { type: 'fixed', month: 1, day: 1 } },
  { names: 'Australia Day', rule: { type: 'fixed', month: 1, day: 26 } },
  { names: 'Good Friday', rule: { type: 'easter', offset: -2 } },
  { names: 'Easter Monday', rule: { type: 'easter', offset: 1 } },
  { names: 'Anzac Day', rule: { type: 'fixed', month: 4, day: 25 } },
  { names: 'Christmas Day', rule: { type: 'fixed', month: 12, day: 25 } },
  { names: 'Boxing Day', rule: { type: 'fixed', month: 12, day: 26 } },
];

// ---- Neuseeland -----------------------------------------------------------
// "Mondayisation" seit Holidays (Full Recognition of Waitangi Day and ANZAC
// Day) Amendment Act 2013 fuer sechs feste Termine (Neujahr/2. Januar als
// Paar, Waitangi, Anzac, Weihnachten/Boxing Day als Paar) - King's Birthday,
// Matariki und Labour Day liegen konstruktionsbedingt bereits auf einem
// Montag/Freitag und werden nie verschoben.
//
// MATARIKI IST EINE TABELLE, KEINE FORMEL: die Termine werden vom
// Matariki-Beirat anhand des Maori-Mondkalenders bestimmt und von der
// Regierung (MBIE) im Voraus bis 2052 veroeffentlicht - nicht algorithmisch
// herleitbar, aber eine echte amtliche Liste, kein Schaetzwert. Jenseits von
// 2052 liefert resolveRuleDate() bewusst `null` statt zu raten.
const NZ_MATARIKI_DATES = {
  2022: '06-24', 2023: '07-14', 2024: '06-28', 2025: '06-20', 2026: '07-10',
  2027: '06-25', 2028: '07-14', 2029: '07-06', 2030: '06-21', 2031: '07-11',
  2032: '07-02', 2033: '06-24', 2034: '07-07', 2035: '06-29', 2036: '07-18',
  2037: '07-10', 2038: '06-25', 2039: '07-15', 2040: '07-06', 2041: '07-19',
  2042: '07-11', 2043: '07-03', 2044: '06-24', 2045: '07-07', 2046: '06-29',
  2047: '07-19', 2048: '07-03', 2049: '06-25', 2050: '07-15', 2051: '06-30',
  2052: '06-21',
};

const NZ_PUBLIC_HOLIDAYS = [
  { names: ["New Year's Day", 'Day after New Year’s Day'], rule: { type: 'pair', month: 1, day1: 1 } },
  { names: 'Waitangi Day', rule: { type: 'fixed', month: 2, day: 6 }, observance: 'mondayised' },
  { names: 'Good Friday', rule: { type: 'easter', offset: -2 } },
  { names: 'Easter Monday', rule: { type: 'easter', offset: 1 } },
  { names: 'Anzac Day', rule: { type: 'fixed', month: 4, day: 25 }, observance: 'mondayised' },
  { names: "King's Birthday", rule: { type: 'nth', month: 6, weekday: MON, n: 1 } },
  { names: 'Matariki', rule: { type: 'table', dates: NZ_MATARIKI_DATES } },
  { names: 'Labour Day', rule: { type: 'nth', month: 10, weekday: MON, n: 4 } },
  { names: ['Christmas Day', 'Boxing Day'], rule: { type: 'pair', month: 12, day1: 25 } },
];

/**
 * Registry der lokal berechneten Laender. `schoolHolidays: false` in
 * getCountries() wird aus den hier gefuehrten Schluesseln abgeleitet - fuer
 * keins von ihnen existiert eine Schulferien-Quelle.
 */
const LOCAL_COUNTRIES = {
  BR: { name: 'Brazil', holidays: () => BR_PUBLIC_HOLIDAYS },
  US: { name: 'United States', holidays: () => US_PUBLIC_HOLIDAYS },
  CA: { name: 'Canada', holidays: () => CA_PUBLIC_HOLIDAYS },
  GB: { name: 'United Kingdom', holidays: (subdivision) => gbHolidaysFor(subdivision) },
  AU: { name: 'Australia', holidays: () => AU_PUBLIC_HOLIDAYS },
  NZ: { name: 'New Zealand', holidays: () => NZ_PUBLIC_HOLIDAYS },
};

function localHolidayFallback(country, type, year, langCode, subdivision) {
  if (type !== 'public') return [];
  const local = LOCAL_COUNTRIES[country];
  if (!local) return [];
  return expandCountryEntries(local.holidays(subdivision), year, langCode);
}

// --------------------------------------------------------
// Sync-Logik
// --------------------------------------------------------

/**
 * @typedef {{ country: string, subdivision: string | null, group: string | null, isPrimary: boolean, color: string | null }} ConfiguredHolidayRegion
 */

/** @param {Pick<ConfiguredHolidayRegion, 'country' | 'subdivision' | 'group'>} r */
function regionIdentity(r) {
  return `${r.country}|${r.subdivision ?? ''}|${r.group ?? ''}`;
}

/**
 * Returns the household's configured holiday regions: primary first (if set),
 * followed by unique extra regions from `holiday_extra_regions` (#3786).
 * @param {Connection} database
 * @returns {ConfiguredHolidayRegion[]}
 */
function getConfiguredRegions(database) {
  const country = database.prepare("SELECT value FROM sync_config WHERE key='holiday_country'").get()?.value || null;
  const subdivision = database.prepare("SELECT value FROM sync_config WHERE key='holiday_subdivision'").get()?.value || null;
  const group = database.prepare("SELECT value FROM sync_config WHERE key='holiday_group'").get()?.value || null;
  const extraRaw = database.prepare("SELECT value FROM sync_config WHERE key='holiday_extra_regions'").get()?.value ?? null;

  const seen = new Set();
  /** @type {ConfiguredHolidayRegion[]} */
  const all = [];
  if (country) {
    const primary = { country, subdivision, group, isPrimary: true, color: null };
    seen.add(regionIdentity(primary));
    all.push(primary);
  }
  for (const extra of parseHolidayExtraRegions(extraRaw)) {
    const key = regionIdentity(extra);
    if (seen.has(key)) continue;
    seen.add(key);
    all.push({ ...extra, isPrimary: false });
  }
  return all;
}

/**
 * Short unambiguous code shown beside holiday names when multiple regions are configured.
 * @param {ConfiguredHolidayRegion} region
 * @param {ConfiguredHolidayRegion[]} allRegions
 */
function regionDisplayCode(region, allRegions) {
  if (region.group && !region.subdivision) return region.group;
  const sharesSubdivision = region.subdivision && allRegions.some(
    (other) => other !== region && other.country === region.country && other.subdivision === region.subdivision,
  );
  if (sharesSubdivision && region.group) return region.group;
  return region.subdivision || region.country;
}

/**
 * Ein Bereich, fuer den nichts zu speichern ist - und die beiden Faelle darin
 * gehen VERSCHIEDEN aus.
 *
 * Ein GESCHEITERTER Abruf sagt nichts ueber den Bestand: der bleibt liegen,
 * dieser Bereich steht danach weiter in der alten Sprache, und `failed` haelt
 * den Sprach-Merker offen.
 *
 * Ein GEGLUECKTER Abruf mit leerem Ergebnis ist dagegen eine Auskunft: hier
 * gibt es nichts. Dann muss auch nichts liegenbleiben - sonst behielte
 * ausgerechnet dieser Bereich seine alten, fremdsprachigen Zeilen, waehrend der
 * Lauf als vollstaendig verbucht wird.
 * @param {Connection} database
 * @param {boolean} fetchFailed
 * @param {string} country
 * @param {string | null} subdivision
 * @param {'public' | 'school'} type
 * @param {number} year
 */
function finishEmpty(database, fetchFailed, country, subdivision, type, year) {
  if (fetchFailed) return { count: 0, failed: true };
  const storedSubdivision = subdivision ?? (type === 'school' ? NO_REGION : null);
  database.prepare('DELETE FROM holiday_cache WHERE type = ? AND country = ? AND year = ? AND subdivision IS ?')
    .run(type, country, year, storedSubdivision);
  return { count: 0, failed: false };
}

// SCHULFERIEN OHNE GEWAEHLTE REGION STEHEN UNTER '' IM CACHE, NICHT UNTER NULL
// (#3575). Unter NULL liegt der Bestand von davor: die Ferien aller Regionen
// eines Landes, die der Kalender zu einem Balken verschmolz. Der Lesepfad kennt
// fuer Schulferien nur noch '' und die Region, also verschwindet der falsche
// Balken sofort und nicht erst nach dem naechsten geglueckten Abruf.
const NO_REGION = '';

/**
 * Laesst sich dieser Ferien-Eintrag zeigen, wenn keine Region gewaehlt ist
 * (#3575)? Ja, wenn er im ganzen Land gilt. Dazu die Eintraege, die nur an einer
 * Gruppe haengen: Belgien fuehrt keine Regionen, seine Gemeinschaften waehlt der
 * Haushalt als Gruppe, und erst mit ihr zeigt `getForRange` sie.
 * @param {any} h  an entry as the source sends it
 */
const fitsWithoutRegion = (h) => h.nationwide === true
  || (h.groups?.length > 0 && !h.subdivisions?.length);

/**
 * Ein Jahr eines Typs holen und in den Cache legen.
 *
 * @param {Connection} database
 * @param {string} langCode Sprachcode in GROSSBUCHSTABEN, wie OpenHolidays ihn
 *   im `name`-Array fuehrt ('ES', 'EN'). Aufrufer normalisieren, nicht diese
 *   Funktion - sonst stuende dieselbe Umwandlung an zwei Stellen.
 * @returns {Promise<{count: number, failed: boolean, unreachable?: boolean}>} `failed` heisst: der
 *   Abruf ist GESCHEITERT und kein lokaler Ersatz sprang ein. Das ist etwas
 *   anderes als `count: 0` - manche Laender fuehren schlicht keine Schulferien,
 *   und diese beiden Faelle auseinanderzuhalten ist der ganze Punkt: nur der
 *   erste darf den Sprach-Merker unten zurueckhalten.
 */
async function syncYearAndType(database, country, subdivision, year, type, langCode) {
  const from = `${year}-01-01`;
  const to   = `${year}-12-31`;
  const endpoint = type === 'public' ? 'PublicHolidays' : 'SchoolHolidays';

  // OHNE languageIsoCode, UND DAS IST DER FIX ZU #946. Mit dem Parameter
  // liefert OpenHolidays je Feiertag nur EINEN Namen - und wenn es den in der
  // gefragten Sprache nicht gibt, den der Landessprache. Die Kaskade in
  // resolveName (Wunsch, sonst Englisch, sonst die erste) laeuft dann ueber ein
  // einelementiges Array und kann nichts mehr waehlen: sie bekam "Navidad"
  // gereicht und hatte keine Alternative danebenliegen. Ohne den Parameter
  // kommt das vollstaendige name-Array, und die Wahl faellt hier - wo bekannt
  // ist, welche Sprache der Haushalt lesen will. Der Preis ist eine groessere
  // Antwort fuer ein paar Dutzend Eintraege im Jahr.
  let params = `countryIsoCode=${encodeURIComponent(country)}&validFrom=${from}&validTo=${to}`;
  if (subdivision) params += `&subdivisionCode=${encodeURIComponent(subdivision)}`;

  let holidays;
  let fetchFailed = false;
  let unreachable = false;
  // KEIN LIVE-ABRUF FUER DIE LOKAL BERECHNETEN LAENDER (Review-Fund zu #965):
  // /PublicHolidays antwortet fuer sie belegt mit 200 [] (fuer BR und US
  // gemessen, GB fuehrt die API gar nicht) - der Request loeste also nur den
  // Fallback aus, der hier ohnehin die Daten liefert. Der Kurzschluss spart
  // nicht bloss vier Requests pro Lauf: er macht den Offline-Fall fuer diese
  // Laender per Konstruktion funktionsfaehig, statt ihn vom Scheitern eines im
  // Voraus bekannten sinnlosen Abrufs abhaengig zu machen. Schulferien nehmen
  // weiter den API-Weg - fuer sie gibt es keinen lokalen Ersatz, und die leere
  // Antwort bleibt dort die ehrliche Auskunft.
  if (type === 'public' && LOCAL_COUNTRIES[country]) {
    holidays = localHolidayFallback(country, type, year, langCode, subdivision);
  } else {
    try {
      holidays = await apiFetch(`/${endpoint}?${params}`);
      // NUR EIN ECHTES LEERES ARRAY IST EINE AUSKUNFT. Ein HTTP 200 mit einem
      // anderen Rumpf - ein Fehlerobjekt eines vorgeschalteten Proxys, eine
      // geaenderte Antwortform - sagt gar nichts, und seit `finishEmpty` einen
      // leeren Bereich RAEUMT, waere daraus Datenverlust geworden: der Cache
      // gelöscht, der Scope als vollstaendig verbucht, und die Feiertage 30 Tage
      // lang weg. Ein Nicht-Array zaehlt deshalb wie ein gescheiterter Abruf
      // (gefunden in der PR-Durchsicht, als Folgefehler genau dieser Aenderung).
      if (!Array.isArray(holidays)) {
        log.warn(`Fetch ${endpoint} ${country}/${subdivision ?? '-'}/${year}: unexpected response shape (${typeof holidays})`);
        fetchFailed = true;
      }
    } catch (err) {
      log.warn(`Fetch ${endpoint} ${country}/${subdivision ?? '-'}/${year}: ${err.message}`);
      fetchFailed = true;
      // No status and no broken body: the time limit or the network, not an answer.
      unreachable = !(err instanceof SyntaxError) && /** @type {{ status?: number }} */ (err).status === undefined;
      holidays = localHolidayFallback(country, type, year, langCode, subdivision);
    }
  }

  if (!Array.isArray(holidays) || holidays.length === 0) {
    holidays = localHolidayFallback(country, type, year, langCode, subdivision);
  }
  if (!Array.isArray(holidays) || holidays.length === 0) {
    return { ...finishEmpty(database, fetchFailed, country, subdivision, type, year), unreachable };
  }

  // OpenHolidays liefert für Sub-Regionen abweichende Varianten desselben
  // Feiertags/derselben Ferien als eigene, mit "Exception" getaggte Einträge
  // (z. B. Schleswig-Holstein: separate Sommer-/Herbstferien nur für die Inseln
  // Sylt, Föhr, Amrum, Helgoland, Halligen). Diese haben abweichende Start-/
  // Enddaten und lassen sich daher lesen-seitig nicht kollabieren – im Kalender
  // erscheinen sie als zweiter, früher endender/startender Ferien-Eintrag.
  // Für einen Familienkalender ist der reguläre Regions-Eintrag maßgeblich; die
  // Insel-Ausnahmen werden verworfen. (#434)
  holidays = holidays.filter((h) => !(Array.isArray(h.tags) && h.tags.includes('Exception')));
  if (type === 'school' && !subdivision) holidays = holidays.filter(fitsWithoutRegion);
  if (holidays.length === 0) return finishEmpty(database, fetchFailed, country, subdivision, type, year);

  const storedSubdivision = subdivision ?? (type === 'school' ? NO_REGION : null);
  const insert = database.prepare(`
    INSERT INTO holiday_cache (type, country, subdivision, start_date, end_date, name, year, group_code)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertAll = (rows) => withTx(database, () => {
    for (const h of rows) {
      const name = typeof h.name === 'string'
        ? h.name
        : resolveName(h.name, langCode);
      // Schulferien-Gruppe (z. B. CH-BE-VS), falls die Subdivision mehrere
      // Regime kennt. Öffentliche Feiertage tragen i. d. R. keine Gruppe → NULL,
      // gilt dann für die gesamte Subdivision. (#434)
      const groupCode = Array.isArray(h.groups) && h.groups.length > 0
        ? (h.groups[0].code ?? h.groups[0].isoCode ?? null)
        : null;
      insert.run(type, country, storedSubdivision, h.startDate, h.endDate, name, year, groupCode);
    }
  });

  // Replace only this exact (type, country, subdivision, year) scope so other
  // configured regions in the same country remain cached (#3786). Stale scopes
  // from removed or switched regions are pruned after a complete sync (#434).
  database.prepare(
    'DELETE FROM holiday_cache WHERE type = ? AND country = ? AND year = ? AND subdivision IS ?'
  ).run(type, country, year, storedSubdivision);

  insertAll(holidays);
  return { count: holidays.length, failed: false };
}

/**
 * Sync Feiertage und/oder Schulferien für das konfigurierte Land/Region.
 * Wird vom Auto-Scheduler und manuell aus den Settings aufgerufen.
 */
/**
 * ZWEI LAEUFE DUERFEN SICH NICHT VERSCHRAENKEN. Der Scheduler ruft `sync()`
 * alle SYNC_INTERVAL_MINUTES, der Knopf "Jetzt synchronisieren" ruft
 * `sync(true)` - beide ohne Absprache. Ueber die await-Punkte im Jahres-Loop
 * konnten sie sich mischen: der aeltere Lauf (alte Sprache) ueberschreibt
 * Jahre, die der neuere schon umgestellt hat, und der neuere verbucht am Ende
 * SEINEN Scope als vollstaendig. Der Cache steht dann zweisprachig da und gilt
 * fuer 30 Tage als aktuell (gefunden in der PR-Durchsicht).
 *
 * Vorher war dasselbe Rennen harmlos - es holte hoechstens ein Jahr doppelt.
 * Erst der Merker macht daraus einen festgeschriebenen Mischzustand.
 *
 * Der zweite Aufruf WARTET und laeuft dann selbst, statt das Ergebnis des
 * ersten zu bekommen: er liest seine Konfiguration erst, wenn er dran ist,
 * sieht also den neuen Stand - und stellt fest, dass nichts mehr zu tun ist,
 * wenn der erste schon alles erledigt hat.
 */
let laufenderSync = Promise.resolve();

/**
 * Als Job, der liest, auf einen Anbieter wartet und dann schreibt: waehrend
 * eines Restores beginnt er nicht, ein laufender wird abgewartet - sonst
 * schriebe er sein Ergebnis in die gerade eingespielte Datenbank (Codex-Befund
 * in #1431, siehe server/utils/restore-state.js).
 */
function sync(force = false) {
  return runDbJob((database) => syncQueued(database, force));
}

/** @param {Connection} database */
async function syncQueued(database, force = false) {
  const dran = laufenderSync.then(() => syncNow(database, force), () => syncNow(database, force));
  // Der Fehler gehoert dem Aufrufer, nicht der Warteschlange - sonst risse ein
  // gescheiterter Lauf alle nachfolgenden mit.
  laufenderSync = dran.then(() => {}, () => {});
  return dran;
}

/**
 * What the source is asked for: one entry per country and subdivision. Several
 * groups of one place (CH-BE-VS and CH-BE-EO, BE-FR and BE-NL) come with a
 * single request.
 * @param {ConfiguredHolidayRegion[]} regions
 * @returns {Map<string, { country: string, subdivision: string | null }>}
 */
function fetchPlaces(regions) {
  const places = new Map();
  for (const { country, subdivision } of regions) {
    const key = `${country}|${subdivision ?? ''}`;
    if (!places.has(key)) places.set(key, { country, subdivision });
  }
  return places;
}

/**
 * How far the incomplete runs of one scope came (#3994): `done` was fetched, `failed`
 * was asked for without success, the longest waiting first. `since` is the start of the
 * first of these runs: a month later the fetched part is due again as well.
 * @param {Connection} database
 * @returns {{ since: number, done: string[], failed: string[] } | null}
 */
function readProgress(database) {
  const raw = database.prepare("SELECT value FROM sync_config WHERE key='holiday_retry_progress'").get()?.value;
  if (!raw) return null;
  try {
    const { since, done, failed } = JSON.parse(raw);
    const usable = Number.isFinite(since) && Date.now() - since < THROTTLE_MS && Array.isArray(done) && Array.isArray(failed);
    return usable ? { since, done, failed } : null;
  } catch {
    return null; // Unreadable: the run asks for everything, as without the mark.
  }
}

/**
 * @param {Connection} database
 * @returns {Promise<{synced: number, incomplete?: boolean}>}
 */
async function syncNow(database, force = false) {
  const startedAt   = Date.now();
  const regions     = getConfiguredRegions(database);
  const showPublic  = database.prepare("SELECT value FROM sync_config WHERE key='holiday_show_public'").get()?.value === '1';
  const showSchool  = database.prepare("SELECT value FROM sync_config WHERE key='holiday_show_school'").get()?.value === '1';

  if (regions.length === 0) {
    log.debug('No holiday country configured – skipping sync.');
    return { synced: 0 };
  }

  if (!showPublic && !showSchool) {
    log.debug('Both holiday layers disabled – skipping sync.');
    return { synced: 0 };
  }

  // DIE SPRACHE KOMMT AUS DER EINSTELLUNG, NICHT AUS DEM LAND. Hier stand eine
  // Karte von Land auf Sprache: wer Spanien waehlte, bekam spanische Namen -
  // auch wenn "Sprache gespeicherter Eintraege" auf Englisch stand und der
  // Hinweis darunter ausdruecklich "Wirkt auf API, Kalender-Feed und
  // Synchronisierung" verspricht (#946). Feiertage SIND selbst erzeugte
  // Eintraege; sie fallen unter genau diese Zusage, und `resolveHouseholdLocale`
  // ist die eine Stelle, die sie beantwortet - dieselbe, aus der Geburtstage,
  // Darlehensraten und Benachrichtigungen ihre Sprache holen.
  //
  // Nur der Sprachteil: die Namen tragen `PT`, nicht `PT-BR` - bei der API wie
  // im lokalen Fallback. Eine Datensprache mit Region (pt-BR, #1437) fiele
  // sonst an jedem Namen vorbei auf Englisch.
  const langCode = resolveHouseholdLocale(database).split('-')[0].toUpperCase();

  const places = fetchPlaces(regions);
  const fetchTargets = [...places.values()];

  // WAS DEN INHALT DES CACHES BESTIMMT, IST MEHR ALS DIE SPRACHE: Sprache,
  // Land, Region und welche Ebenen ueberhaupt geholt werden. Genau diese vier
  // bilden den SCOPE, und der steht neben dem Zeitstempel.
  // Keep the single-region scope string unchanged so upgrading households do
  // not run an unnecessary re-sync (#3786).
  const first = regions[0];
  const primaryScope = [langCode, first.country, first.subdivision ?? '', showPublic ? 'P' : '', showSchool ? (first.subdivision ? 'S' : 'N') : ''].join('|');
  const scope = regions.length === 1 && first.isPrimary
    ? primaryScope
    : [primaryScope, ...regions.slice(first.isPrimary ? 1 : 0).map((r) => `${r.country}:${r.subdivision ?? ''}:${r.group ?? ''}`)].join('||');
  // 'N' statt 'S' (#3575): ohne Region holt dieser Lauf nur, was im ganzen Land
  // gilt. Ein Bestand von davor traegt 'S' und wird so einmal neu geholt.
  const lastScope = database.prepare("SELECT value FROM sync_config WHERE key='holiday_last_sync_scope'").get()?.value ?? null;
  const scopeChanged = lastScope !== scope;

  // EINE OFFENE REPARATUR GILT UNABHAENGIG DAVON, OB SICH ETWAS GEAENDERT HAT.
  // Sie entsteht nur nach einem unvollstaendigen Lauf (Abruf gescheitert oder
  // Zeitbudget verbraucht, #3994) und traegt den Scope, bei dem es blieb:
  // derselbe Scope wird eine Stunde lang nicht erneut versucht (der Scheduler laeuft alle SYNC_INTERVAL_MINUTES, Voreinstellung
  // 15 - ein Ausfall der Fremd-API darf keine Dauerschleife werden), danach
  // schon, und zwar OHNE auf die 30-Tage-Sperre zu warten.
  const retryAfterStr = database.prepare("SELECT value FROM sync_config WHERE key='holiday_retry_after'").get()?.value;
  const retryScope    = database.prepare("SELECT value FROM sync_config WHERE key='holiday_retry_scope'").get()?.value;
  const repairOpen    = Boolean(retryAfterStr) && retryScope === scope;
  if (!force && repairOpen) {
    const retryAfter = new Date(retryAfterStr);
    if (!Number.isNaN(retryAfter.getTime()) && Date.now() < retryAfter.getTime()) {
      log.debug('Holiday repair is still on hold – skipping automatic sync.');
      return { synced: 0 };
    }
  }

  // Der normale Auffrischungstakt gilt nur, wenn nichts Neues gewaehlt wurde.
  //
  // EINE OFFENE REPARATUR MUSS HIER NICHT NOCHMAL GEPRUEFT WERDEN, und das ist
  // kein Zufall, sondern der Grund, warum ein Fehlschlag den Merker LOESCHT
  // statt ihn nur nicht zu setzen: danach gilt jeder Scope als neu, also ist
  // `scopeChanged` ohnehin wahr. Eine zusaetzliche `!repairOpen`-Bedingung stand
  // hier kurz und war toter Code - sie sah aus wie ein Schutz und konnte nie
  // greifen, weil Merker und Reparaturmarke sich gegenseitig ausschliessen.
  const lastSyncStr = database.prepare("SELECT value FROM sync_config WHERE key='holiday_last_sync'").get()?.value;
  if (!force && !scopeChanged && lastSyncStr) {
    const lastSyncDate = new Date(lastSyncStr);
    if (!Number.isNaN(lastSyncDate.getTime()) && Date.now() - lastSyncDate.getTime() < THROTTLE_MS) {
      log.debug('Holidays synced recently – skipping automatic sync.');
      return { synced: 0 };
    }
  }

  const currentYear = new Date().getFullYear();
  const years = [];
  for (let y = currentYear - SYNC_YEARS_BACK; y <= currentYear + SYNC_YEARS_AHEAD; y++) {
    years.push(y);
  }

  // JAHRE, DIE NUR NOCH IM CACHE LIEGEN, KOMMEN BEI EINEM SCOPE-WECHSEL MIT.
  // Das Fenster wandert (currentYear-1 .. +2), der Cache nicht: eine
  // Installation, die 2025 lief, hat Zeilen fuer 2024 liegen, und die faellt
  // 2027 aus dem Fenster. `getForRange()` kennt keine Fenstergrenze und zeigt
  // sie beim Zurueckblaettern weiter - nach einem Sprachwechsel also in der
  // alten Sprache, unbegrenzt lange (gefunden in der PR-Durchsicht).
  if (scopeChanged) {
    const countryList = sqlInList([...new Set(fetchTargets.map((t) => t.country))]);
    const imCache = database.prepare(`SELECT DISTINCT year FROM holiday_cache WHERE country IN (${countryList.sql}) ORDER BY year`).all(countryList.param);
    for (const { year } of imCache) {
      if (!years.includes(year)) years.push(year);
    }
  }

  const enabledTypes = [...(showPublic ? ['public'] : []), ...(showSchool ? ['school'] : [])];
  /** @type {{ key: string, target: { country: string, subdivision: string | null }, year: number, type: string }[]} */
  const local = [];
  /** @type {typeof local} */
  const remote = [];
  for (const [place, target] of places) {
    for (const year of years) {
      for (const type of enabledTypes) {
        const computed = type === 'public' && Object.hasOwn(LOCAL_COUNTRIES, target.country);
        (computed ? local : remote).push({ key: `${type}|${place}|${year}`, target, year, type });
      }
    }
  }

  // A RUN AFTER AN INCOMPLETE ONE GOES ON WHERE THAT ONE STOPPED (#3994): first what
  // nobody asked for yet, then what failed, the longest waiting first. Starting at the
  // primary region again would keep all that lies behind a hanging request empty for
  // good. What was fetched is asked for again after a month, or by "Sync now" once the
  // open requests are through.
  const progress = repairOpen ? readProgress(database) : null;
  // The mark names no language. Should the process end in the middle of a run for another
  // scope, the old mark would vouch for rows that this run has already written over.
  if (!progress) database.prepare("DELETE FROM sync_config WHERE key='holiday_retry_progress'").run();
  const done = new Set(progress?.done);
  let failed = (progress?.failed ?? []).filter((key) => !done.has(key));
  const waiting = new Map(failed.map((key, at) => [key, at + 1]));
  const requests = [
    ...remote.filter(({ key }) => !done.has(key)).sort((a, b) => (waiting.get(a.key) ?? 0) - (waiting.get(b.key) ?? 0)),
    ...(force ? remote.filter(({ key }) => done.has(key)) : []),
  ];

  let total = 0;
  let anyFetched = false;
  // Rows stored for the whole country name the days of single regions too, and
  // the calendar shows them below a region. Once a year of a region is here they
  // go, unless the whole country is configured itself: the pruning below waits
  // until everything is fetched. Asked at that moment, not at the start: the whole
  // country may have been added while the run waited for an answer (#4002).
  const dropCountrywide = database.prepare("DELETE FROM holiday_cache WHERE type = ? AND country = ? AND year = ? AND (subdivision IS NULL OR subdivision = '')");
  /** @param {(typeof local)[number]} request */
  const fetchOne = async ({ target, year, type }) => {
    const res = await syncYearAndType(database, target.country, target.subdivision, year, type, langCode);
    if (!res.failed && target.subdivision && !fetchPlaces(getConfiguredRegions(database)).has(`${target.country}|`)) dropCountrywide.run(type, target.country, year);
    total += res.count;
    anyFetched ||= !res.failed;
    return res;
  };

  // Public holidays computed here need no network and always go through.
  for (const request of local) await fetchOne(request);

  // THREE LIMITS END THE REQUESTS OF A RUN; what is cached stays, and the marks below
  // let a later run go on. Two unanswered requests in a row: ten regions would otherwise
  // wait out up to 80 time limits. Not the first one already: a single request that
  // keeps hanging would then cost the run all that comes after it. Two in a row for one
  // layer end that layer: the answers of the other one would reset the first count for
  // ever (#3994). And the time budget, for a source that answers, but slowly.
  let unanswered = 0;
  /** @type {Record<string, number>} */
  const unansweredOf = { public: 0, school: 0 };
  for (const request of requests) {
    if (unanswered >= 2 || Date.now() - startedAt >= RUN_BUDGET_MS) break;
    if (unansweredOf[request.type] >= 2) continue;
    const res = await fetchOne(request);
    unanswered = res.unreachable ? unanswered + 1 : 0;
    unansweredOf[request.type] = res.unreachable ? unansweredOf[request.type] + 1 : 0;
    failed = failed.filter((key) => key !== request.key);
    if (res.failed) {
      done.delete(request.key);
      failed.push(request.key);
    } else {
      done.add(request.key);
    }
  }
  const incomplete = remote.some(({ key }) => !done.has(key));

  // After a complete sync, remove cached rows for scopes that are no longer
  // configured (e.g. switched or removed regions, #434 / #3786). While something
  // is missing keep old rows so an outage never drops existing entries. A layer
  // that is switched off keeps its rows: switching it on shows them at once,
  // the changed scope fetches them anew with the next run.
  // Only while the regions are still the ones this run started with: one that was
  // added meanwhile is no leftover, and the run queued for the change clears up (#4002).
  const placesNow = fetchPlaces(getConfiguredRegions(database));
  const samePlaces = placesNow.size === places.size && [...places.keys()].every((key) => placesNow.has(key));
  if (!incomplete && samePlaces) {
    const activeScopes = new Set();
    for (const target of fetchTargets) {
      for (const type of ['public', 'school']) {
        const storedSubdivision = target.subdivision ?? (type === 'school' ? NO_REGION : null);
        activeScopes.add(`${type}\x00${target.country}\x00${storedSubdivision === null ? '\x01NULL' : storedSubdivision}`);
      }
    }
    const cachedScopes = database.prepare('SELECT DISTINCT type, country, subdivision FROM holiday_cache').all();
    const dropScope = database.prepare('DELETE FROM holiday_cache WHERE type = ? AND country = ? AND subdivision IS ?');
    withTx(database, () => {
      for (const row of cachedScopes) {
        const key = `${row.type}\x00${row.country}\x00${row.subdivision === null ? '\x01NULL' : row.subdivision}`;
        if (!activeScopes.has(key)) dropScope.run(row.type, row.country, row.subdivision);
      }
    });
  }

  const now = new Date().toISOString();
  const remember = database.prepare(`
    INSERT INTO sync_config (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                                   updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `);
  // A run that fetched nothing is no sync: the settings page keeps the old time (#3621).
  if (anyFetched) remember.run('holiday_last_sync', now);
  // DER SPRACH-MERKER ERST NACH EINEM VOLLSTAENDIGEN LAUF. Scheitert auch nur
  // ein Jahr, steht dieser Bereich weiter in der alten Sprache - ihn trotzdem
  // als erledigt zu verbuchen hiesse, einen halb uebersetzten Cache fuer die
  // naechsten 30 Tage festzuschreiben. Genau die Sorte Fehler, bei der ein
  // Cursor ueber einen Fehlschlag hinweglaeuft und die Luecke nie wieder
  // zugeht (#839).
  const forget = database.prepare('DELETE FROM sync_config WHERE key = ?');
  if (incomplete) {
    // DER MERKER WIRD GELOESCHT, NICHT BLOSS NICHT GESETZT. Nach einem
    // Teilfehlschlag steht der Cache GEMISCHT da - einige Bereiche neu, andere
    // alt. Bliebe der alte Scope stehen, waere ein Zurueckwechseln auf ihn
    // "unveraendert", die 30-Tage-Sperre griffe, und die bereits umgestellten
    // Bereiche behielten ihre neuen Namen fuer einen Monat. Ohne Merker gilt
    // jeder Scope als neu, bis einer vollstaendig durchgelaufen ist; gegen die
    // Dauerschleife steht die Reparaturmarke.
    forget.run('holiday_last_sync_scope');
    remember.run('holiday_retry_after', new Date(Date.now() + LANGUAGE_RETRY_MS).toISOString());
    remember.run('holiday_retry_scope', scope);
    remember.run('holiday_retry_progress', JSON.stringify({ since: progress?.since ?? startedAt, done: [...done], failed }));
  } else {
    remember.run('holiday_last_sync_scope', scope);
    forget.run('holiday_retry_after');
    forget.run('holiday_retry_scope');
    forget.run('holiday_retry_progress');
  }

  // "complete" nur, wenn es das war. Genau diese Zeile hat der Melder von #946
  // zitiert, um zu zeigen, dass die Synchronisierung durchgelaufen sei - eine
  // Erfolgsmeldung ueber einem halb geholten Bestand haette ihn ein zweites Mal
  // in die Irre gefuehrt.
  const wo = fetchTargets.map((t) => `${t.country}${t.subdivision ? '/' + t.subdivision : ''}`).join(', ');
  if (incomplete) log.warn(`Holiday sync INCOMPLETE: ${total} entries for ${wo} - some requests failed or were left out, the next run goes on with them`);
  else log.info(`Holiday sync complete: ${total} entries for ${wo}`);
  return { synced: total, incomplete };
}

/**
 * Kollabiert überlappende, gleichnamige Einträge desselben Typs zu einer
 * Union-Spanne (frühester Start, spätestes Ende). Verhindert doppelte Balken,
 * wenn OpenHolidays für eine Subdivision mehrere Schulferien-Varianten mit
 * abweichenden Terminen liefert (regionale Schulkalender, z. B. CH-Kantone).
 * Nicht überlappende gleichnamige Einträge bleiben getrennt. (#434)
 * @param {Array<{id, type, start_date, end_date, name}>} rows nach start_date sortiert
 */
function mergeOverlappingByName(rows) {
  const byKey = new Map();
  for (const r of rows) {
    const key = `${r.type}\x00${r.name}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(r);
  }

  const out = [];
  for (const group of byKey.values()) {
    group.sort((a, b) => (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0));
    let cur = null;
    for (const r of group) {
      // Überlappung/Berührung (start des nächsten <= aktuelles Ende) → vereinen.
      if (cur && r.start_date <= cur.end_date) {
        if (r.end_date > cur.end_date) cur.end_date = r.end_date;
        cur.id = Math.min(cur.id, r.id);
      } else {
        cur = { ...r };
        out.push(cur);
      }
    }
  }

  out.sort((a, b) => (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0));
  return out;
}

/**
 * Feiertage/Ferien für einen Datumsbereich aus dem Cache lesen.
 * @param {Connection} database
 * @param {string} from YYYY-MM-DD
 * @param {string} to   YYYY-MM-DD
 * @returns {Array<{id: any, type: any, start_date: any, end_date: any, name: any, color: string | null, regions?: string[]}>}
 */
function getForRange(database, from, to) {
  const regions    = getConfiguredRegions(database);
  const showPublic = database.prepare("SELECT value FROM sync_config WHERE key='holiday_show_public'").get()?.value === '1';
  const showSchool = database.prepare("SELECT value FROM sync_config WHERE key='holiday_show_school'").get()?.value === '1';
  const pubColor   = database.prepare("SELECT value FROM sync_config WHERE key='holiday_public_color'").get()?.value ?? '#FF3B30';
  const schColor   = database.prepare("SELECT value FROM sync_config WHERE key='holiday_school_color'").get()?.value ?? '#34C759';

  if (regions.length === 0 || (!showPublic && !showSchool)) return [];

  const types = [];
  if (showPublic) types.push('public');
  if (showSchool) types.push('school');

  const typeList = sqlInList(types);
  const multiRegion = regions.length > 1;
  const out = [];
  // The same holiday on the same days in several regions is one entry that names
  // them all, in the colour of the first; other dates stay entries of their own.
  /** @type {Map<string, { regions?: string[] }>} */
  const sameDays = new Map();

  for (const region of regions) {
    const { country, subdivision, group, isPrimary, color } = region;
    // Eine Gruppe filtert nur das Land, zu dem sie gehoert (CH-BE-VS -> CH,
    // BE-FR -> BE). Steht nach einem Landwechsel noch eine fremde Gruppe in der
    // Konfiguration, wird sie ignoriert (#1186).
    const groupApplies = group !== null && group.startsWith(`${country}-`);
    const groupClause = groupApplies ? 'AND (group_code IS NULL OR group_code = ?)' : '';
    const groupArgs   = groupApplies ? [group] : [];
    // Ohne Region und ohne Gruppe bleibt, was an einer Gruppe haengt, draussen (#3575).
    const nationwideClause = groupApplies ? '' : 'AND group_code IS NULL';
    const hasCountrywide = regions.some((other) => other.country === country && other.subdivision === null);
    const includeCountrywideFallback = subdivision !== null && !hasCountrywide;
    const subClause = subdivision === null
      ? `((type = 'public' AND subdivision IS NULL) OR (subdivision = '' ${nationwideClause}))`
      : includeCountrywideFallback
        ? `(subdivision = ? OR (type = 'public' AND subdivision IS NULL) OR (subdivision = '' ${nationwideClause}))`
        : 'subdivision = ?';
    const subArgs = subdivision === null ? [] : [subdivision];

    const rows = database.prepare(`
      SELECT MIN(id) AS id, type, start_date, end_date, name
      FROM holiday_cache
      WHERE country = ?
        AND ${subClause}
        ${groupClause}
        AND type IN (${typeList.sql})
        AND start_date <= ?
        AND end_date   >= ?
      GROUP BY type, start_date, end_date, name
      ORDER BY start_date ASC
    `).all(country, ...subArgs, ...groupArgs, typeList.param, to, from);

    // Merge overlapping same-named entries per region: two regions with the same
    // name and other dates never collapse into one bar (#434, #3786).
    const merged = mergeOverlappingByName(rows);
    const label = multiRegion ? regionDisplayCode(region, regions) : null;
    for (const r of merged) {
      const key = [r.type, r.start_date, r.end_date, r.name].join('\x00');
      const same = sameDays.get(key);
      if (same && label) {
        if (!same.regions?.includes(label)) same.regions?.push(label);
        continue;
      }
      /** @type {{ id: any, type: any, start_date: any, end_date: any, name: any, color: string | null, regions?: string[] }} */
      const entry = {
        ...r,
        color: isPrimary ? (r.type === 'public' ? pubColor : schColor) : color,
      };
      if (label) entry.regions = [label];
      sameDays.set(key, entry);
      out.push(entry);
    }
  }

  if (multiRegion) {
    out.sort((a, b) => (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1
      : a.name < b.name ? -1 : a.name > b.name ? 1
        : (a.regions?.[0] ?? '') < (b.regions?.[0] ?? '') ? -1 : (a.regions?.[0] ?? '') > (b.regions?.[0] ?? '') ? 1 : 0));
  }
  return out;
}

export { sync, getCountries, getSubdivisions, getGroups, getForRange, __setFetchImpl };

// Reine Regel-Engine fuer #965: hand-verifizierte Jahres-Fixtures (siehe
// test-holidays.js) laufen direkt hierueber statt ueber sync()'s begrenztes
// currentYear-1..+2-Fenster - so laesst sich z. B. der Jahresgrenzfall Neujahr
// 2028 (Samstag -> Silvester 2027) unabhaengig vom aktuellen Kalenderjahr
// pruefen, in dem die Tests laufen.
export const __test = { localHolidayFallback, expandCountryEntries, LOCAL_COUNTRIES };
