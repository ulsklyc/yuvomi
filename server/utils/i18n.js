/**
 * Server-i18n - Übersetzungen für serverseitig erzeugte Inhalte (#631, #632)
 *
 * Die Anzeigesprache eines Nutzers lebt im localStorage und ist dem Server nicht
 * bekannt. Für Inhalte, die der Server *speichert* statt nur ausliefert, reicht
 * das nicht: Geburtstags-Termine landen als Zeile in `calendar_events` und gehen
 * von dort in die REST-API, den ICS-Feed, den CalDAV-/Google-Outbound und den
 * FTS-Suchindex. Jeder dieser Kanäle sieht den gespeicherten Titel, keiner
 * durchläuft die clientseitige Übersetzung in `public/utils/birthday-event.ts`.
 *
 * Deshalb hat der Haushalt eine eigene Datensprache (`language` in sync_config,
 * siehe resolveHouseholdLocale) - analog zu `currency`, `date_format` und
 * `week_start`, die ebenfalls haushaltweit sind. Sie bestimmt, in welcher Sprache
 * serverseitig erzeugte Titel und Beschreibungen abgelegt werden.
 *
 * Die Übersetzungen kommen aus denselben `public/locales/*.json`, die auch der
 * Client lädt - sie werden als Daten gelesen (readFileSync), nicht importiert.
 * Die Schichtgrenze aus `test/test-layer-boundary.js` bleibt damit gewahrt, und
 * die Übersetzungen können nicht auseinanderlaufen. Der eine Modul-Import über
 * `public/` hinweg ist der Partikel-Auflöser fürs Koreanische: eine reine
 * Funktion, die dort in der Liste der geteilten Module steht, damit die Regel
 * nicht zweimal formuliert ist.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveKoreanParticles } from '../../public/shared/korean-particles.ts';

const LOCALES_DIR = fileURLToPath(new URL('../../public/locales/', import.meta.url));

// Referenz-Locale für fehlende Keys - dieselbe Rolle wie fallbackTranslations in
// public/i18n.js: `de` ist vollständig, jede andere Datei darf Lücken haben.
const REFERENCE_LOCALE = 'de';

// Default-Datensprache, wenn der Haushalt keine gesetzt und keine Region gewählt
// hat. Englisch, weil das exakt dem Verhalten vor der Preference entspricht
// ("Birthday: <Name>") - ein Bestandshaushalt erlebt so keinen stillen Wechsel.
const DEFAULT_LOCALE = 'en';

// Die Form, die BCP-47 fuer einen Locale-Dateinamen zulaesst: Sprache, optional
// Schrift, optional Region - `de`, `fil`, `pt-BR`, `zh-Hant`, `sr-Latn-RS`.
//
// Dieselbe Naht ist hier zweimal gerissen, beide Male an einer Laengenangabe,
// die genau den Bestand beschrieb statt die Regel. Erst forderte der
// Regionscode in preferences.js `{2}` und wies `fil-PH` ab; dann forderte
// dieses Muster `{2}` und verlor `fil.json` (#1322), waehrend das Auswahlmenue
// Filipino weiter anbot, weil es seine Optionen aus SUPPORTED_LOCALES im
// Frontend baut - `isSupportedLocale('fil')` war false und das Speichern
// antwortete mit 400. Nach `{2,3}` waere `zh-Hant.json` das dritte Mal gewesen.
//
// Die Erweiterung kostet nichts, solange sie eine Form beschreibt und keine
// beliebige Datei durchlaesst: `README.json` oder ein `de-de.json` mit
// kleingeschriebener Region bleiben draussen, sonst gaebe die Liste einem
// Nicht-Locale den Rang einer Sprache. Der Test dazu nagelt beide Richtungen
// fest, weil der Bestand selbst keine einzige dieser Formen traegt.
const LOCALE_FILE_RE = /^([a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2})?)\.json$/;

/**
 * Der Locale-Code eines Dateinamens, oder null. Exportiert, weil der Bestand
 * die Erweiterung kaum misst: bis auf `pt-BR.json` (#1437) heissen alle
 * Dateien `xx.json` oder `xxx.json`, ein Test ueber getSupportedLocales() liefe
 * an jeder Schrift-Form vorbei. getSupportedLocales() ruft genau diese Funktion, es gibt also keinen
 * zweiten Pfad, der auseinanderlaufen koennte.
 */
export function localeFromFileName(file) {
  return file.match(LOCALE_FILE_RE)?.[1] ?? null;
}

// Die gespeicherte Region des Haushalts, in derselben BCP-47-Form: Sprache,
// optional Schrift, dann die Region. Die Region ist hier NICHT optional - ein
// blosser Sprachcode ist keine Region, und `region` soll genau die Frage
// beantworten, wo der Haushalt lebt.
//
// Ein Muster und nicht vier: dieselbe Form stand bis 20.09.2026 an vier Stellen
// im Server (Schreibpruefung in preferences.js, Sprachableitung, Zahlenformat,
// Regionsabfrage), jede mit einem eigenen Literal. Ein solcher Satz Kopien
// wandert nie vollstaendig - als `fil-PH` die Erweiterung auf `{2,3}` erzwang,
// blieb die Locale-Dateiliste zurueck, und genau daraus wurde #1322.
const REGION_RE = /^([a-z]{2,3})(?:-[A-Z][a-z]{3})?-[A-Z]{2}$/;

/** Ist `region` ein vollstaendiger Regions-Tag? `custom` zaehlt hier NICHT. */
export function isRegionTag(region) {
  return typeof region === 'string' && REGION_RE.test(region);
}

/**
 * Die spezifischste unterstuetzte Locale einer Region, oder null: erst der
 * volle Tag, dann ohne den jeweils letzten Subtag - `pt-BR` -> `pt-BR`,
 * `pt-PT` -> `pt`, `zh-Hant-TW` -> `zh-Hant` -> `zh`, `fil-PH` -> `fil`.
 * Dieselbe Richtung wie pickLocale() in public/i18n.js fuer Browser-Tags.
 *
 * Bis #1437 stand hier der blosse Sprachteil, weil jede Locale-Datei einen
 * reinen Sprachcode trug. Mit `pt-BR.json` schrieb ein brasilianischer
 * Haushalt seine Geburtstagstitel dann auf europaeischem Portugiesisch,
 * obwohl die passende Datei daneben lag.
 */
export function regionLocale(region) {
  if (!isRegionTag(region)) return null;
  const teile = region.split('-');
  while (teile.length) {
    const tag = teile.join('-');
    if (isSupportedLocale(tag)) return tag;
    teile.pop();
  }
  return null;
}

let supportedLocales = null;
const localeCache = new Map();

/**
 * Alle Sprachen, für die eine Locale-Datei existiert. Die Dateien sind die
 * Wahrheit - so kann die Server-Liste nicht von SUPPORTED_LOCALES in
 * public/i18n.js abweichen, wenn dort eine Sprache dazukommt.
 * @returns {string[]} sortierte ISO-639-1-Codes
 */
export function getSupportedLocales() {
  if (supportedLocales) return supportedLocales;
  try {
    supportedLocales = readdirSync(LOCALES_DIR)
      .map(localeFromFileName)
      .filter(Boolean)
      .sort();
  } catch {
    supportedLocales = [DEFAULT_LOCALE];
  }
  if (!supportedLocales.length) supportedLocales = [DEFAULT_LOCALE];
  return supportedLocales;
}

/** Ist `locale` eine Sprache mit vorhandener Locale-Datei? */
export function isSupportedLocale(locale) {
  return typeof locale === 'string' && getSupportedLocales().includes(locale);
}

/**
 * Sprachcodes, die eine vorhandene Locale meinen, aber anders heissen: `no` ist
 * die Makrosprache Norwegisch, `nn` (Nynorsk) hat keine eigene Datei. Beide
 * fallen auf `nb`. Das Gegenstueck heisst in public/i18n.js genauso; kein Import
 * verbindet die beiden (Schichtgrenze), test:language-lists haelt sie gleich.
 */
const LANGUAGE_ALIAS = Object.freeze({ no: 'nb', nn: 'nb' });

/**
 * Die spezifischste unterstuetzte Locale eines frei eingegebenen Sprach-Tags,
 * oder null. Fuer Werte, die von aussen kommen (`?lang=` der API): Gross- und
 * Kleinschreibung und `_` statt `-` werden in BCP-47-Form gebracht, dann faellt
 * wie bei regionLocale() Subtag fuer Subtag weg - `pt_br` -> `pt-BR`,
 * `pt-PT` -> `pt`, `DE-de` -> `de`.
 *
 * #1523: Vorher hielt jede Stelle, die so einen Wert annimmt, ihre eigene Liste
 * (Budget-Kategorien, die OpenAPI-Beschreibung), und keine wuchs mit, als
 * Sprachen dazukamen. Diese Funktion liest dieselben Dateien wie
 * getSupportedLocales() und hat keine Liste, die zurueckbleiben koennte.
 */
export function supportedLocaleFor(tag) {
  if (typeof tag !== 'string') return null;
  const teile = tag.trim().replace(/_/g, '-').split('-');
  // Sprache aus Buchstaben, danach Schrift oder Region - auch numerisch (`es-419`).
  if (!/^[A-Za-z]{2,8}$/.test(teile[0]) || teile.slice(1).some((teil) => !/^[A-Za-z0-9]{1,8}$/.test(teil))) return null;
  teile[0] = teile[0].toLowerCase();
  for (let i = 1; i < teile.length; i++) {
    const teil = teile[i];
    teile[i] = teil.length === 4
      ? teil[0].toUpperCase() + teil.slice(1).toLowerCase()
      : teil.toUpperCase();
  }
  const sprache = teile[0];
  const rest = teile.slice(1);
  const treffer = matchSubtags(teile);
  if (treffer) return treffer;
  // Rueckfall ueber den Alias, erst nachdem der Tag selbst nichts fand.
  if (Object.hasOwn(LANGUAGE_ALIAS, sprache)) return matchSubtags([LANGUAGE_ALIAS[sprache], ...rest]);
  return null;
}

/**
 * Regionen, die eine Schrift implizieren: `?lang=zh-TW` meint Traditionell,
 * nicht das vereinfachte `zh`. Dieselbe Zuordnung wie REGION_SCRIPT in
 * public/i18n.js, lang-init.js und beiden Installern (Review #1670); eine
 * Schrift, die im Tag steht (`zh-Hans-HK`), schlaegt die der Region.
 */
const REGION_SCRIPT = Object.freeze({ TW: 'Hant', HK: 'Hant', MO: 'Hant' });

/** Vom vollen Tag abwaerts die erste unterstuetzte Locale, oder null. Verbraucht `teile`. */
function matchSubtags(teile) {
  const traegtSchrift = teile.slice(1).some((teil) => teil.length === 4);
  while (teile.length) {
    const kandidat = teile.join('-');
    if (isSupportedLocale(kandidat)) return kandidat;
    const letzter = teile[teile.length - 1];
    if (!traegtSchrift && teile.length > 1 && Object.hasOwn(REGION_SCRIPT, letzter)) {
      const mitSchrift = `${teile[0]}-${REGION_SCRIPT[letzter]}`;
      if (isSupportedLocale(mitSchrift)) return mitSchrift;
    }
    teile.pop();
  }
  return null;
}

/**
 * Übersetzungsobjekt einer Sprache, gecacht. Liefert bei fehlender oder
 * kaputter Datei `null` statt zu werfen - eine Übersetzung darf nie der Grund
 * sein, warum ein Route-Handler 500 wirft.
 */
function loadLocale(locale) {
  if (localeCache.has(locale)) return localeCache.get(locale);
  let data = null;
  if (isSupportedLocale(locale)) {
    try {
      data = JSON.parse(readFileSync(path.join(LOCALES_DIR, `${locale}.json`), 'utf8'));
    } catch {
      data = null;
    }
  }
  localeCache.set(locale, data);
  return data;
}

/** Dot-Notation in verschachteltem Objekt auflösen (wie public/i18n.js). */
function resolveKey(obj, key) {
  return key.split('.').reduce((o, k) => (o != null ? o[k] : undefined), obj);
}

/**
 * Übersetzt einen Key in die angegebene Sprache. Platzhalter-Syntax `{{name}}`,
 * identisch zu t() im Frontend.
 *
 * Fallback-Kette: Zielsprache → Englisch → Referenz-Locale → der Key selbst.
 * Englisch steht vor `de`, weil es die Default-Datensprache ist: fehlt ein Key
 * einmal in der schwedischen Datei, ist ein englischer Titel die kleinere
 * Überraschung als ein deutscher. Heute greift die Kette nicht, weil `test:i18n`
 * Schlüsselgleichheit über alle Locales erzwingt - sie ist die Absicherung für
 * den Fall, dass diese Zusage einmal gelockert wird.
 *
 * Ohne `count`-Pluralisierung; ein Text, der zaehlt, nimmt `translateCount()`.
 *
 * @param {string} locale  ISO-639-1-Code
 * @param {string} key     Dot-Notation, z. B. 'birthdays.calendarEventTitle'
 * @param {object} params  Platzhalter-Werte
 * @returns {string}
 */
export function translate(locale, key, params = {}) {
  const chain = [isSupportedLocale(locale) ? locale : DEFAULT_LOCALE, DEFAULT_LOCALE, REFERENCE_LOCALE];

  let str;
  let strLocale;
  for (const candidate of chain) {
    const hit = resolveKey(loadLocale(candidate), key);
    // Ein Key, der auf einen Teilbaum zeigt, ist ein Aufruffehler und kein Text.
    // Ohne diese Prüfung würde das replaceAll unten mit einem TypeError brechen -
    // ausgerechnet in einer Funktion, die nie werfen soll.
    if (typeof hit === 'string') { str = hit; strLocale = candidate; break; }
  }
  if (str === undefined) return key;

  // Ein Durchgang mit Callback statt einer Schleife aus replaceAll(string, string).
  // Zwei Gründe, beide an echten Namen nachvollziehbar:
  //   - Ein String-Ersatz interpretiert `$&`, `` $` `` und `$$`. Ein Kind namens
  //     "A $& B" wurde zu "A {{name}} B", und `` $` `` zog sogar den Text vor dem
  //     Treffer in den Namen ("X $` Y" → "X Geburtstag:  Y").
  //   - Nacheinander ersetzt, wird ein bereits eingesetzter Wert vom nächsten
  //     Platzhalter erneut durchsucht: ein Name "{{date}}" verwandelte sich beim
  //     date-Durchgang in das Datum.
  // Unbekannte Platzhalter bleiben stehen, statt zu verschwinden - so ist ein
  // fehlender Parameter im Ergebnis sichtbar und nicht still weggekürzt.
  const fill = (text) => text.replace(/\{\{(\w+)\}\}/g, (placeholder, name) => (
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : placeholder
  ));
  // Koreanisch schreibt hinter einen Platzhalter beide Formen der Partikel
  // (`{{name}}이(가)`), weil die richtige am eingesetzten Wort hängt (#1607).
  // Dieselbe Regel wie in t() (public/i18n.js), aus derselben Datei: aufgelöst
  // wird an der Vorlage, der eingesetzte Wert bleibt, wie er ist.
  // Es entscheidet die Sprache des GELIEFERTEN Texts, nicht die angefragte:
  // fällt ein koreanischer Key auf en oder de zurück, ist der Text kein
  // Koreanisch. Jede andere Sprache zahlt genau diesen einen Vergleich.
  return strLocale === 'ko' ? resolveKoreanParticles(str, fill) : fill(str);
}

/**
 * `translate()` for a text that counts: the plural form of `params.count` in the language, by the
 * `_one`/`_two`/`_few`/`_many` keys t() in the browser takes; without one, the key itself.
 * @param {string} locale
 * @param {string} key
 * @param {Record<string, unknown> & { count: number }} params
 * @returns {string}
 */
export function translateCount(locale, key, params) {
  const lang = isSupportedLocale(locale) ? locale : DEFAULT_LOCALE;
  const form = `${key}_${new Intl.PluralRules(lang).select(params.count)}`;
  return translate(lang, typeof resolveKey(loadLocale(lang), form) === 'string' ? form : key, params);
}

const VALID_DATE_FORMATS = ['mdy', 'dmy', 'ymd', 'mdy_dot', 'dmy_dot', 'dmy_slash', 'dmy_dash', 'ymd_dot', 'ymd_slash'];

/**
 * Formatiert einen lokalen Datums-Key (YYYY-MM-DD) nach der Haushalts-Einstellung
 * `date_format`. Portiert formatDateParts() aus public/i18n.js, damit ein Datum
 * in einer gespeicherten Beschreibung genauso aussieht wie in der Oberfläche.
 *
 * Arbeitet bewusst auf dem String statt auf einem Date: `new Date('2026-03-01')`
 * ist UTC-Mitternacht und kippt westlich von UTC auf den Vortag.
 *
 * @param {string} dateKey     'YYYY-MM-DD'
 * @param {string} dateFormat  einer aus VALID_DATE_FORMATS
 * @returns {string}           formatiertes Datum, '' bei ungültiger Eingabe
 */
export function formatDateKey(dateKey, dateFormat = 'dmy') {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey ?? ''));
  if (!match) return '';
  const [, year, month, day] = match;
  switch (VALID_DATE_FORMATS.includes(dateFormat) ? dateFormat : 'dmy') {
    case 'mdy':       return `${month}/${day}/${year}`;
    case 'mdy_dot':   return `${month}.${day}.${year}`;
    case 'dmy_dot':   return `${day}.${month}.${year}`;
    case 'dmy_slash': return `${day}/${month}/${year}`;
    case 'dmy_dash':  return `${day}-${month}-${year}`;
    case 'ymd':       return `${year}-${month}-${day}`;
    case 'ymd_dot':   return `${year}.${month}.${day}`;
    case 'ymd_slash': return `${year}/${month}/${day}`;
    default:          return `${day}.${month}.${year}`;
  }
}

function cfgValue(database, key) {
  try {
    return database.prepare('SELECT value FROM sync_config WHERE key = ?').get(key)?.value ?? null;
  } catch {
    return null;
  }
}

/**
 * Datensprache des Haushalts.
 *
 * Reihenfolge: explizit gesetzte `language` → spezifischste Locale der
 * `region` (`de-DE` → `de`, `pt-BR` → `pt-BR`) → Englisch. Die Ableitung aus der Region ist der Grund,
 * warum die meisten Haushalte nichts einstellen müssen: wer seine Region auf
 * "Deutschland" gesetzt hat, bekommt deutsche Titel, ohne davon zu wissen.
 *
 * `ignoreExplicit` überspringt die erste Stufe und liefert, was die Automatik
 * ergäbe. Das braucht die Einstellungsseite für ihr "Automatisch (…)"-Label:
 * sonst nennt es bei explizit gewählter Sprache genau diese und verspricht dem
 * Nutzer eine Automatik, die er so nicht bekäme.
 *
 * Bewusst die *gespeicherte* Region, nicht die aus den Formaten abgeleitete:
 * ändert jemand nach der Regionswahl ein Format von Hand, springt der
 * Region-Dropdown auf "Benutzerdefiniert", während `sync_config.region` auf der
 * zuletzt gewählten Region stehen bleibt (#486 - genau dafür wurde sie
 * eingeführt). Die Datensprache folgt dann weiter dieser Wahl. Das ist die
 * bessere Antwort als der Gegenvorschlag, die Region bei jeder Formatänderung
 * zu verwerfen: ein anderes Datumsformat ist keine Aussage über die Sprache, und
 * ein deutscher Haushalt fiele dadurch auf englische Titel zurück. Der Preis ist
 * ein Dropdown, das "Benutzerdefiniert" zeigt, während das Sprach-Label eine
 * Region nennt - eine Erklärungslücke, kein falscher Wert.
 *
 * @param {object} database  better-sqlite3-Connection
 * @param {{ ignoreExplicit?: boolean }} options
 * @returns {string}
 */
export function resolveHouseholdLocale(database, { ignoreExplicit = false } = {}) {
  if (!ignoreExplicit) {
    const explicit = cfgValue(database, 'language');
    if (isSupportedLocale(explicit)) return explicit;
  }

  const ausDerRegion = regionLocale(cfgValue(database, 'region'));
  if (ausDerRegion) return ausDerRegion;

  return DEFAULT_LOCALE;
}

/**
 * Sprache, Datumsformat und Währung des Haushalts in einem Zug - alles drei
 * steckt in sync_config und wird von Aufrufern fast immer zusammen gebraucht.
 * @param {object} database
 * @returns {{ locale: string, dateFormat: string, currency: string }}
 */
export function resolveHouseholdFormats(database) {
  const dateFormat = cfgValue(database, 'date_format');
  return {
    locale: resolveHouseholdLocale(database),
    dateFormat: VALID_DATE_FORMATS.includes(dateFormat) ? dateFormat : 'dmy',
    currency: cfgValue(database, 'currency') || 'EUR',
  };
}

/**
 * Formatiert einen Betrag als Währung, wie es der Client mit `money()` tut.
 *
 * Die Zahlformatierung folgt der **Region**, nicht der Sprache - ein
 * deutschsprachiger Haushalt in der Schweiz schreibt `1'234.50`. Der Client
 * macht dasselbe über `getFormatLocale()`; hier ist die Region der volle
 * BCP-47-Tag aus sync_config, mit der Datensprache als Rückfall.
 *
 * Fehlerhafte Währungscodes lassen `Intl` werfen - dann bleibt die nackte Zahl
 * übrig, was besser ist als ein 500 aus einer Beschriftung.
 *
 * @param {number} amount
 * @param {{ locale: string, currency: string, region?: string|null }} opts
 * @returns {string}
 */
export function formatMoney(amount, { locale, currency, region = null }) {
  const numberLocale = isRegionTag(region) ? region : locale;
  try {
    return new Intl.NumberFormat(numberLocale, { style: 'currency', currency }).format(amount);
  } catch {
    return String(amount);
  }
}

/** Gespeicherte Region des Haushalts (voller BCP-47-Tag) oder null. */
export function householdRegion(database) {
  const region = cfgValue(database, 'region');
  return isRegionTag(region) ? region : null;
}

export { DEFAULT_LOCALE, REFERENCE_LOCALE };
