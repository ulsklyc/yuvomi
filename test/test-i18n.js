// Locale-Guard für die App-Locales (public/locales/).
//
// Die Gegenstücke existierten längst für den Installer (test-installer-i18n.js)
// und für die Pluralregeln (test-i18n-plural.js) - für den eigentlichen
// Schlüsselabgleich der App gab es nur den manuellen i18n-auditor-Agent. Ein
// Agent läuft, wenn jemand daran denkt; ein fehlender Schlüssel fällt sonst
// erst dem Nutzer auf, weil t() den Schlüssel selbst zurückgibt und damit
// „tasks.newTask" auf dem Button steht.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { keySetDiff, foreignReferenceVariants } from './i18n-plural-keys.js';
import { appSources } from './app-sources.js';
import { routerSource } from './page-files.js';

const LOCALES_DIR = new URL('../public/locales/', import.meta.url);
const I18N_PATH = new URL('../public/i18n.ts', import.meta.url);
const REFERENCE = 'de';

/**
 * SUPPORTED_LOCALES aus dem Quelltext von i18n.js lesen, statt die Liste hier zu
 * doppeln. Als reine Funktion, damit der Test darunter sie mit einer Eingabe
 * füttern kann, die im Repository (noch) nicht vorkommt.
 *
 * Der Leser greift jeden quotierten String ab, nicht eine Zeichenklasse. Bis
 * 20.09.2026 stand hier `/'([a-z-]+)'/g` - nur Kleinbuchstaben. Ein Code mit
 * Großbuchstaben, wie ihn BCP-47 für Schrift- und Regions-Subtags vorsieht
 * (`zh-Hant`, `pt-BR`), fiel damit still aus LOCALES heraus, und LOCALES ist die
 * Schleifenquelle jeder Schlüssel-, Platzhalter- und Pluralprüfung in dieser
 * Datei: die Locale wäre nicht etwa falsch geprüft worden, sondern gar nicht.
 *
 * Eine Zeichenklasse, die aufzählt, was erlaubt ist, sagt zu allem Unbekannten
 * stillschweigend nein. `[^']*` kann nichts verschlucken - was im Literal steht,
 * kommt auch an. Steht dort einmal etwas, das keine Locale ist, wird die Suite
 * laut falsch statt leise unvollständig, und das ist die bessere Richtung.
 */
function parseSupportedLocales(src) {
  const match = src.match(/const SUPPORTED_LOCALES = \[([^\]]+)\]/);
  assert.ok(match, 'SUPPORTED_LOCALES nicht in public/i18n.js gefunden');
  return match[1].match(/'([^']*)'/g).map(s => s.slice(1, -1));
}

function supportedLocales() {
  return parseSupportedLocales(readFileSync(I18N_PATH, 'utf8'));
}

function readLocale(locale) {
  return readFileSync(new URL(`${locale}.json`, LOCALES_DIR), 'utf8');
}

/** Verschachteltes Objekt zu Dot-Notation abflachen - so löst t() auf. */
function flatten(obj, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out.set(key, v);
  }
  return out;
}

/** Platzhalternamen einer Übersetzung: t() ersetzt ausschließlich {{name}}. */
function placeholders(value) {
  if (typeof value !== 'string') return new Set();
  return new Set([...value.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map(m => m[1]));
}

const PLURAL_SUFFIX = /_(zero|one|two|few|many)$/;

const LOCALES = supportedLocales();
const reference = flatten(JSON.parse(readLocale(REFERENCE)));
const referenceKeys = [...reference.keys()];

// Beide Seiten werden als DATEINAME sortiert, nicht die eine als Code und die
// andere als Dateiname: '-' (45) steht vor '.' (46), also sortiert 'zh-Hant'
// nach 'zh', 'zh-Hant.json' aber vor 'zh.json'. Ein Subtag-Locale hätte diesen
// Vergleich mit identischem Inhalt rot gemacht - ein deepEqual-Diff, der wie
// eine fehlende Datei aussieht, obwohl nur zwei Sortierungen aufeinandertreffen.
test('für jede unterstützte Locale existiert genau eine Locale-Datei', () => {
  const files = readdirSync(LOCALES_DIR).filter(f => f.endsWith('.json')).sort();
  assert.deepEqual(files, LOCALES.map(l => `${l}.json`).sort());
});

test('die Referenz-Locale trägt Schlüssel', () => {
  assert.ok(referenceKeys.length > 1000, `de.json hat nur ${referenceKeys.length} Schlüssel`);
});

test('jede Locale trägt die vollständige Bestätigung für verwaiste Kalender-Overrides', () => {
  const keys = [
    'calendar.overrideOrphanConfirmTitle',
    'calendar.overrideOrphanConfirmTitle_one',
    'calendar.overrideOrphanConfirmDetail',
    'calendar.overrideOrphanConfirmAction',
  ];
  for (const locale of LOCALES) {
    const values = flatten(JSON.parse(readLocale(locale)));
    for (const key of keys) {
      assert.ok(typeof values.get(key) === 'string' && values.get(key).trim(),
        `${locale}.json: ${key} fehlt oder ist leer`);
    }
    assert.ok(values.get(keys[0]).includes('{{count}}'), `${locale}.json: der Plural nennt count nicht`);
    assert.ok(values.get(keys[1]).includes('{{count}}'), `${locale}.json: der Singular nennt count nicht`);
  }
});

// Jede Locale trägt den Schlüsselsatz von de.json und darüber hinaus genau die
// Pluralvarianten, die ihre Sprache braucht (#1473): `<key>_<kategorie>` ist
// erlaubt, wenn de.json `<key>_one` hat und Intl.PluralRules(locale) die
// Kategorie kennt - `_few` in cs.json ja, `_two` in cs.json nein. Die Regel steht
// in test/i18n-plural-keys.js, weil test-frontend-audit.js denselben Abgleich
// fährt. Bis #1473 galt „jede Locale trägt jede Variante" - dann trug de.json
// `_few`, und weil de die Rückfall-Locale von t() ist, stand überall dort, wo eine
// Sprache die Variante nicht hatte, der deutsche Text.
test(`${REFERENCE}.json trägt nur Pluralvarianten, die das Deutsche selbst wählt`, () => {
  assert.deepEqual(foreignReferenceVariants(reference, REFERENCE), [],
    `${REFERENCE}.json trägt Varianten fremder Kategorien - sie gehören in die Sprachen, die sie wählen`);
});

for (const locale of LOCALES) {
  if (locale === REFERENCE) continue;

  test(`${locale}.json ist schlüsselidentisch zur Referenz ${REFERENCE}.json (plus eigene Pluralvarianten)`, () => {
    const keys = flatten(JSON.parse(readLocale(locale)));
    const { missing, extra } = keySetDiff(reference, keys, locale);
    assert.deepEqual(missing, [], `${locale}.json fehlen Schlüssel: ${missing.slice(0, 20).join(', ')}`);
    assert.deepEqual(extra, [], `${locale}.json hat überzählige Schlüssel: ${extra.slice(0, 20).join(', ')}`);
  });

  // Ein Platzhalter, den t() nicht befüllt, bleibt als rohes „{{color}}" im
  // Text stehen; einer, der fehlt, macht den Satz unvollständig, ohne dass er
  // beschädigt aussieht. Beides fällt beim Übersetzen nicht auf, weil die
  // Zeile für sich gelesen plausibel ist.
  //
  // Pluralvarianten werden gegen den Basisschlüssel geprüft, nicht gegen die
  // gleichnamige Referenzvariante: eine `_one`-Form darf {{count}} weglassen,
  // weil die Eins schon im Wort steckt („Stündlich" statt „Alle 1 Stunden"),
  // und darf ihn ebenso führen. Nur ein Platzhalter, den der Basisschlüssel
  // gar nicht kennt, ist immer ein Tippfehler.
  test(`${locale}.json nutzt dieselben Platzhalter wie die Referenz`, () => {
    const keys = flatten(JSON.parse(readLocale(locale)));
    const mismatches = [];
    // Auch die Varianten, die nur diese Locale trägt (cs `_few`): sie stehen nicht
    // in der Referenz und würden von einer Schleife über de.json nie erreicht.
    const own = [...keys.keys()].filter(k => !reference.has(k) && PLURAL_SUFFIX.test(k))
      .map(k => [k, undefined]);
    for (const [key, refValue] of [...reference, ...own]) {
      if (!keys.has(key)) continue;
      const actual = placeholders(keys.get(key));
      const variant = PLURAL_SUFFIX.test(key);
      const allowed = variant
        ? placeholders(reference.get(key.replace(PLURAL_SUFFIX, '')) ?? refValue)
        : placeholders(refValue);
      const missing = variant ? [] : [...allowed].filter(p => !actual.has(p));
      const extra = [...actual].filter(p => !allowed.has(p));
      if (missing.length || extra.length) {
        mismatches.push(`${key}: fehlt {${missing.join(',')}} überzählig {${extra.join(',')}}`);
      }
    }
    assert.deepEqual(mismatches, [], `${locale}.json:\n  ${mismatches.join('\n  ')}`);
  });
}

// Die Dateien werden von Hand und von Skripten gepflegt. JSON.stringify(o, null, 2)
// reserialisiert sie auf 2 Leerzeichen und erzeugt ein Diff über alle 3400 Zeilen,
// in dem die eine echte Änderung nicht mehr zu finden ist.
//
// GEPRÜFT WIRD DIE GANZE DATEI, NICHT IHRE ZWEITE ZEILE. Die frühere Fassung las
// genau eine Zeile je Locale und hieß trotzdem „alle Locale-Dateien sind mit 4
// Leerzeichen eingerückt". Sie hätte die 2-Leerzeichen-Reserialisierung gefunden,
// gegen die sie gebaut war - und übersah dabei acht Zeilen im inventory-Block, die
// in ALLEN 24 Dateien ganz ohne Einrückung standen (Rückstand einer früheren
// Einfügung, ab 2026-08-20 repariert). Folge war nicht bloß Unordnung: der
// JSON-Round-Trip war damit nicht mehr verlustfrei, und wer die Locales einmal
// über JSON.stringify schrieb, richtete die acht Zeilen ungewollt mit - 24 Dateien
// mit fremdem Rauschen in einem Commit, der davon nichts wissen wollte.
//
// Die Zusicherung ist deshalb die schärfstmögliche und zugleich die einfachste:
// die Datei IST, was `JSON.stringify(daten, null, 4) + '\n'` liefert. Das deckt
// Einrückung, Zeilenumbrüche, den Schluss-Umbruch und die Zeichen-Escapes in einem
// Satz - und macht das Ergänzen von Keys per Round-Trip wieder gefahrlos.
test('jede Locale-Datei ist Zeile für Zeile 4-Leerzeichen-formatiert', () => {
  const wrong = [];
  for (const locale of LOCALES) {
    const raw = readLocale(locale);
    const canonical = `${JSON.stringify(JSON.parse(raw), null, 4)}\n`;
    if (raw === canonical) continue;
    // Den ORT nennen, nicht nur die Tatsache: ohne Zeilennummer steht man vor
    // 4600 Zeilen und dem Satz „unterscheidet sich".
    const a = raw.split('\n');
    const b = canonical.split('\n');
    const i = a.findIndex((line, n) => line !== b[n]);
    wrong.push(`${locale}.json Zeile ${i + 1}: ${JSON.stringify(a[i])} statt ${JSON.stringify(b[i])}`);
  }
  assert.deepEqual(wrong, [], `nicht kanonisch 4-Leerzeichen-formatiert:\n  ${wrong.join('\n  ')}`);
});

test('alle Locale-Dateien enden mit einem Zeilenumbruch', () => {
  const wrong = LOCALES.filter(l => !readLocale(l).endsWith('\n'));
  assert.deepEqual(wrong, [], `ohne abschließenden Zeilenumbruch: ${wrong.join(', ')}`);
});

// EIN MODUL, EIN NAME - in jeder Sprache.
//
// Modulnamen leben an zwei Stellen: in `nav.*` (Sidebar, Tray, Kommandopalette,
// Dokumenttitel, Dashboard-Widget-Kopf) und in
// `settings.apiTokenScopeModules.*` (die Auswahlliste im Token-Dialog). Beide
// Listen wurden getrennt gepflegt und waren getrennt gedriftet: der Token-
// Dialog nannte die Startseite in 17 von 24 Sprachen „Dashboard", waehrend die
// Navigation sie „Uebersicht" nennt, und die Haushaltshilfe hiess dort
// „Haushalt". Kein Test konnte das sehen - beide Schluessel existierten, beide
// waren uebersetzt, sie sagten nur Verschiedenes.
//
// Geprueft wird die SCHNITTMENGE, nicht eine Liste: `weather` und `family` sind
// API-Scopes ohne eigene Route und haben deshalb keinen `nav`-Eintrag. Sie
// fallen von selbst heraus, statt als benannte Ausnahme gepflegt zu werden -
// und ein kuenftiger Scope, der eine Route bekommt, faellt automatisch unter
// die Regel.
test('jeder statisch geschriebene t()-Schlüssel steht auch in der Referenz-Locale', () => {
  // Die Gegenrichtung zu allem anderen in dieser Datei: dort wird geprüft, dass
  // die Locales untereinander deckungsgleich sind - hier, dass der CODE keinen
  // Schlüssel benutzt, den es nirgends gibt. Ein solcher Aufruf fällt in keiner
  // der anderen Prüfungen auf, weil er in KEINER Locale steht und die Dateien
  // damit weiter identisch sind. Sichtbar wird er erst im Browser, wo t() den
  // Schlüssel selbst zurückgibt: `settings.cancel` stand als Beschriftung auf
  // einem Knopf, weil der Schlüssel `common.cancel` heißt (#672).
  //
  // Bewusst nur STATISCHE Aufrufe `t('a.b')`. Zusammengesetzte Schlüssel
  // (`t(\`settings.oidcLinkError_${err}\`)`) lassen sich hier nicht auflösen;
  // sie zu erraten hieße, Rauschen zu melden, und ein Guard, der Rauschen
  // meldet, wird abgeschaltet statt befolgt.
  const files = appSources().map((file) => new URL(`../public/${file}`, import.meta.url));

  const offenders = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\bt\(\s*(['"])([a-zA-Z0-9_.]+)\1/g)) {
      const key = match[2];
      if (reference.has(key)) continue;
      // Ein Plural-Basisschlüssel darf über seine Varianten aufgelöst werden.
      if (referenceKeys.some((k) => k.startsWith(`${key}_`) && PLURAL_SUFFIX.test(k))) continue;
      const line = source.slice(0, match.index).split('\n').length;
      offenders.push(`${file.pathname.split('/public/')[1]}:${line} → ${key}`);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Diese t()-Aufrufe nennen einen Schlüssel, den de.json nicht kennt - im Browser `
    + `steht dann der Schlüssel selbst in der Oberfläche:\n${offenders.join('\n')}`,
  );
});

/**
 * Die Rueckfrage "Aenderungen verwerfen?" hat zwei Knoepfe: links der Abbruch
 * (`common.cancel`, die Vorgabe von confirmModal), rechts die Handlung. In ko,
 * it und uk trugen beide dasselbe Wort (#1607 Punkt 7), in tr war das eine der
 * Anfang des anderen - wer "Abbrechen | Abbrechen" liest, kann nicht wissen,
 * welcher Knopf die Eingaben wegwirft.
 *
 * Geprueft wird jedes Label, das ein Aufrufer als `confirmLabel` NEBEN dem
 * Vorgabe-Abbruch zeigt. Die Liste ist Handarbeit; ein neues Verwerfen-Label
 * gehoert dazu. Was der Vergleich NICHT sieht: zwei verschiedene Woerter mit
 * derselben Bedeutung (ru "Отмена" | "Отменить") - das bleibt Lesearbeit.
 */
// settings.permDiscard ist mit dem Entwurf der Rechte-Matrix entfallen (R24 E11).
const DISCARD_LABELS = ['modal.discardChanges'];

test('ein Verwerfen-Knopf heisst in keiner Sprache wie der Abbrechen-Knopf daneben', () => {
  const fold = (value, locale) => String(value ?? '').trim().toLocaleLowerCase(locale);
  const offenders = [];
  for (const locale of LOCALES) {
    const flat = flatten(JSON.parse(readLocale(locale)));
    const cancel = fold(flat.get('common.cancel'), locale);
    assert.ok(cancel, `${locale}.json: common.cancel fehlt`);
    for (const key of DISCARD_LABELS) {
      const discard = fold(flat.get(key), locale);
      assert.ok(discard, `${locale}.json: ${key} fehlt`);
      if (discard === cancel || discard.startsWith(`${cancel} `) || cancel.startsWith(`${discard} `)) {
        offenders.push(`${locale}.json: ${key} = "${flat.get(key)}" neben common.cancel = "${flat.get('common.cancel')}"`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'beide Knoepfe der Rueckfrage sagen dasselbe');
});

/**
 * Zwei Schluessel, die der Code fuer VERSCHIEDENE Zustaende waehlt, duerfen in
 * keiner Sprache denselben Text tragen - sonst sieht der Leser einen Zustand,
 * wo die Oberflaeche zwei unterscheidet.
 *
 * `dashboard.dueSoon` steht an einer Aufgabe, die MORGEN ab 22 Uhr und in
 * weniger als 24 Stunden faellig ist, `dashboard.dueToday` an einer von heute
 * (formatDueDate in pages/dashboard.js). en.json trug fuer beide "Due today",
 * seit dem ersten Locale-Commit, und 18 weitere Sprachen hatten das uebernommen:
 * die Kachel nannte ein Datum von morgen "heute faellig". Schluesselabgleich und
 * Uebersetzungs-Ratchet sahen nichts - der Schluessel existierte und war
 * uebersetzt, nur eben mit dem Text des Nachbarn.
 *
 * Die Liste ist Handarbeit und bewusst kurz: ein allgemeines "keine zwei
 * Schluessel gleich" waere voller Fehlalarme (Knopf und Titel heissen oft zu
 * Recht gleich). Ein Paar gehoert hierher, wenn EIN Codepfad zwischen beiden
 * waehlt. Was der Vergleich NICHT sieht: zwei verschiedene Woerter mit derselben
 * Bedeutung - das bleibt Lesearbeit.
 */
const DISTINCT_STATE_LABELS = [
  ['dashboard.dueSoon', 'dashboard.dueToday'],
];

test('Labels fuer verschiedene Zustaende sind in keiner Sprache textgleich', () => {
  const fold = (value, locale) => String(value ?? '').trim().toLocaleLowerCase(locale);
  const offenders = [];
  for (const locale of LOCALES) {
    const flat = flatten(JSON.parse(readLocale(locale)));
    for (const [a, b] of DISTINCT_STATE_LABELS) {
      assert.ok(fold(flat.get(a), locale), `${locale}.json: ${a} fehlt`);
      assert.ok(fold(flat.get(b), locale), `${locale}.json: ${b} fehlt`);
      if (fold(flat.get(a), locale) !== fold(flat.get(b), locale)) continue;
      offenders.push(`${locale}.json: ${a} = ${b} = "${flat.get(a)}"`);
    }
  }
  assert.deepEqual(offenders, [], 'zwei Zustaende tragen denselben Text');
});

test('Modulnamen sind in nav und in den API-Token-Scopes wortgleich', () => {
  const drift = [];
  let compared = 0;
  for (const locale of LOCALES) {
    const keys = flatten(JSON.parse(readLocale(locale)));
    for (const [key, value] of keys) {
      const match = key.match(/^settings\.apiTokenScopeModules\.(\w+)$/);
      if (!match) continue;
      const navKey = `nav.${match[1]}`;
      if (!keys.has(navKey)) continue;
      compared++;
      if (keys.get(navKey) !== value) {
        drift.push(`${locale}: ${key} = ${JSON.stringify(value)}, ${navKey} = ${JSON.stringify(keys.get(navKey))}`);
      }
    }
  }
  // Reichweiten-Nachweis: ohne ihn meldet ein Guard, dessen Selektor ins Leere
  // greift, fehlerfrei „keine Drift" ueber null verglichene Paare.
  assert.ok(compared >= 12 * LOCALES.length,
    `zu wenige Paare verglichen (${compared}) - greift der Selektor noch?`);
  assert.deepEqual(drift, [], `Modulname driftet:\n  ${drift.join('\n  ')}`);
});

// Dritte Stelle desselben Namens: der Ordner, in dem die Belege der
// Gemeinsamen Ausgaben landen. Er hiess in ELF von vierundzwanzig Sprachen
// anders als das Modul - "Geteilte Ausgaben" gegen "Gemeinsame Ausgaben",
// "Sdílené výdaje" gegen "Společné výdaje" - und keine der beiden Listen oben
// sah ihn, weil er unter `documents.*` liegt statt unter `nav.*`.
//
// WAS DIESER GUARD SEIT v157 NICHT MEHR TUT: Daten schuetzen. Bis dahin war
// der Anzeigename die Identitaet des Ordners, ein abweichender Name legte
// also einen zweiten an - genau das musste v146 einmal aufraeumen. Diese
// Aufgabe traegt jetzt `module_key` (services/document-folders.js), und eine
// Umbenennung ist folgenlos. Geblieben ist der Grund, aus dem der Name
// urspruenglich auffiel: zwei Woerter fuer dieselbe Sache verwirren, wenn die
// Oberflaeche das Modul so und seinen Ordner anders nennt.
//
// Die Liste ist bewusst kurz und benannt statt einer Regel ueber alle
// `documents.*Folder`: der Beleg-Ordner des Budgets heisst in JEDER Sprache
// "Belege" und nicht "Budget", und auch der Ordner der Haushaltshilfe traegt
// in neun Sprachen einen eigenen Namen. Eine mechanische Regel meldete diese
// vierzig gewollten Abweichungen als Fehler. Aufgenommen wird ein Ordner
// deshalb erst, wenn er den Modulnamen in allen Sprachen bereits traegt.
const FOLDER_NAMED_LIKE_MODULE = [
  ['splitExpenses.title', 'documents.splitExpensesFolder'],
  // Der Inventar-Ordner kam dazu, als PR #837 `nav.inventory` ins Filipino
  // uebersetzte und die drei uebrigen Stellen stehen liess.
  ['inventory.title', 'documents.inventoryFolder'],
  // Die Haushaltshilfe kam als dritte dazu: ihr Ordner hiess in zwoelf von
  // vierundzwanzig Sprachen anders als das Modul - "Hausreinigung" gegen
  // "Haushaltshilfe", "ハウスキーピング" gegen "家事" - und zwei davon,
  // "HouseKeeping" (en) und "HázTartás" (hu), waren schlicht vertippt.
  ['housekeeping.title', 'documents.housekeepingFolder'],
];

test('der Beleg-Ordner heisst wie das Modul, dessen Belege er traegt', () => {
  const drift = [];
  for (const locale of LOCALES) {
    const keys = flatten(JSON.parse(readLocale(locale)));
    for (const [titleKey, folderKey] of FOLDER_NAMED_LIKE_MODULE) {
      const title = keys.get(titleKey);
      const folder = keys.get(folderKey);
      assert.ok(title, `${locale}: ${titleKey} fehlt`);
      assert.ok(folder, `${locale}: ${folderKey} fehlt`);
      if (title !== folder) {
        drift.push(`${locale}: ${titleKey} ${JSON.stringify(title)}, Ordner ${JSON.stringify(folder)}`);
      }
    }
  }
  assert.deepEqual(drift, [],
    `Der Beleg-Ordner traegt einen anderen Namen als das Modul:\n  ${drift.join('\n  ')}`);
});

// Zwei Listen, eine Wahrheit. Das Frontend traegt SUPPORTED_LOCALES als Literal
// (public/i18n.js:13), der Server leitet seine Liste aus den DATEINAMEN ab
// (server/utils/i18n.js, LOCALE_FILE_RE). Bis 20.09.2026 forderte sein Muster
// genau zwei Kleinbuchstaben, waehrend `fil.json` drei hat: die Serverliste war
// 23 statt 24 lang, `isSupportedLocale('fil')` war false, das Auswahlmenue
// "Sprache gespeicherter Eintraege" bot Filipino trotzdem an (es baut seine
// Optionen aus der FRONTEND-Liste), und das Speichern antwortete mit
// "400 Ungueltige Sprache".
//
// Kein bestehender Guard sah das: der Test darueber vergleicht die Dateien mit
// der Frontend-Liste, und die beiden stimmten ueberein. Gemessen wurde nur eine
// Seite der Naht. Drei Zeilen unter dem Muster steht `{2,3}` fuer den
// Sprachteil eines Regionscodes - die Erweiterung hat die Dateiliste damals
// nicht mitgenommen.
test('Server und Frontend kennen dieselben Sprachen', async () => {
  const { getSupportedLocales, isSupportedLocale } = await import('../server/utils/i18n.js');
  const frontend = [...LOCALES].sort();
  const server = [...getSupportedLocales()].sort();
  assert.deepEqual(server, frontend,
    'Die Serverliste weicht von SUPPORTED_LOCALES ab. Eine Sprache, die die '
    + 'Oberflaeche anbietet, der Server aber nicht kennt, wird beim Speichern '
    + 'mit 400 abgewiesen.');

  const abgewiesen = frontend.filter((locale) => !isSupportedLocale(locale));
  assert.deepEqual(abgewiesen, [],
    `isSupportedLocale() weist Sprachen ab, die die Oberflaeche anbietet: ${abgewiesen.join(', ')}`);
});

// Der Leser dieser Datei ist ihr eigener blinder Fleck. LOCALES speist jede
// Schleife hier - fehlt ein Code in LOCALES, wird seine Datei nicht falsch
// geprüft, sondern übersprungen, und die Suite meldet trotzdem grün. Die
// bisherige Zeichenklasse `[a-z-]+` hätte genau das getan, sobald ein Code einen
// Großbuchstaben trägt.
//
// Gemessen am 20.09.2026 gegen die alte Fassung, mit 'zh-Hant' in
// SUPPORTED_LOCALES: stand die Datei zh-Hant.json daneben, wurde nur der
// Dateilisten-Vergleich rot - mit einem Diff über Dateinamen, der auf die Datei
// zeigt statt auf den Leser, und ohne dass eine einzige Schlüsselprüfung für
// zh-Hant gelaufen wäre. Fehlte die Datei, war die volle Suite grün: die
// Oberfläche hätte die Sprache angeboten, `isSupportedLocale` hätte sie
// abgewiesen, und das Speichern wäre mit 400 gescheitert - derselbe Ausgang wie
// bei `fil` in #1322, nur dass diesmal auch der Guard dafür nichts gesehen
// hätte, weil er seine Frontend-Seite durch denselben Leser bezieht.
//
// Deshalb prüft dieser Test den Leser als Funktion, mit Eingaben, die im
// Repository nicht vorkommen. Ein Test, der ihn nur auf den echten Bestand
// anwendet, misst wenig: dort traegt einzig `pt-BR` (#1437) Grossbuchstaben,
// und eine Schrift wie `zh-Hant` gar keiner.
test('der Leser von SUPPORTED_LOCALES verschluckt keinen Code', () => {
  const quelle = "const SUPPORTED_LOCALES = ['de', 'fil', 'zh-Hant', 'pt-BR', 'sr-Latn-RS'];";
  assert.deepEqual(parseSupportedLocales(quelle),
    ['de', 'fil', 'zh-Hant', 'pt-BR', 'sr-Latn-RS'],
    'Ein Code mit Grossbuchstaben faellt aus der Liste, die jede Pruefung hier '
    + 'durchlaeuft. Seine Locale-Datei wuerde dann ungeprueft bleiben.');

  // Die echte Liste geht durch denselben Leser - unverändert und vollzählig.
  assert.equal(LOCALES.length, new Set(LOCALES).size, 'doppelter Code in SUPPORTED_LOCALES');
  assert.ok(LOCALES.includes('fil'), 'fil fehlt - der Code aus #1322');
  assert.ok(LOCALES.includes('pt-BR'), 'pt-BR fehlt - der erste Code mit Region (#1437)');
});

// Die Serverliste entsteht aus DATEINAMEN, und das Muster dahinter hat dieselbe
// Naht schon zweimal aufgerissen - beide Male, weil es den Bestand beschrieb
// statt die Regel. `{2}` wies erst `fil-PH` als Region ab, dann verlor es
// `fil.json` (#1322). Seit 20.09.2026 beschreibt es die BCP-47-Form: Sprache,
// optional Schrift, optional Region.
//
// Geprueft wird hier `localeFromFileName`, nicht `getSupportedLocales()`: der
// Bestand traegt bis auf `pt-BR.json` (#1437) nur Dateien der Form
// `xx.json`/`xxx.json` und keine mit Schrift-Subtag, ein Test ueber die fertige
// Liste liefe also an der Erweiterung vorbei und waere gruen, egal was das
// Muster erlaubt. Der Test darunter haengt die
// Funktion an ihren Aufrufer, damit dieser Zugriff keine zweite Wahrheit wird.
test('ein Locale-Dateiname darf Schrift- und Regions-Subtags tragen', async () => {
  const { localeFromFileName } = await import('../server/utils/i18n.js');

  for (const [datei, code] of [
    ['de.json', 'de'],
    ['fil.json', 'fil'],
    ['pt-BR.json', 'pt-BR'],
    ['zh-Hant.json', 'zh-Hant'],
    ['sr-Latn-RS.json', 'sr-Latn-RS'],
  ]) {
    assert.equal(localeFromFileName(datei), code,
      `${datei} faellt aus der Serverliste. Die Oberflaeche wuerde die Sprache `
      + 'anbieten und das Speichern mit 400 antworten - der Ausgang von #1322.');
  }

  // Die Gegenrichtung gehoert dazu: ein Muster, das alles durchlaesst, gaebe
  // einer beliebigen Datei im Ordner den Rang einer Sprache. `de-de` steht
  // hier fuer die Schreibweise - BCP-47 schreibt die Region gross, und zwei
  // Schreibweisen derselben Sprache waeren zwei Eintraege in der Liste.
  for (const datei of ['README.json', 'de.txt', 'de-de.json', 'zh-HANT.json',
    'a.json', 'abcd.json', 'de-.json', '.json']) {
    assert.equal(localeFromFileName(datei), null,
      `${datei} wird als Sprache gezaehlt, obwohl es keine ist.`);
  }
});

// Der Test darueber misst eine Funktion; dieser haelt sie an ihren Aufrufer.
//
// Gemessen wird der QUELLTEXT, und das ist hier nicht die bequeme, sondern die
// einzige ehrliche Wahl. Die erste Fassung verglich getSupportedLocales() mit
// dem, was localeFromFileName ueber denselben Ordner ergibt - und war gruen,
// als getSupportedLocales() zur Gegenprobe ein eigenes, enges Muster bekam:
// solange keine einzige Datei im Bestand einen Subtag traegt, liefern ein
// weites und ein enges Muster dieselben 24 Codes. Der Vergleich konnte die
// Frage gar nicht beantworten, die er stellte.
//
// Die Frage ist selbst eine Quelltextfrage: gibt es ZWEI Muster fuer einen
// Locale-Dateinamen. Geprueft wird deshalb die Regel, nicht die Schreibweise
// eines Aufrufs - ein escaptes `\.json` steht ausschliesslich in einem Regex,
// der Dateinamen liest, waehrend die gewoehnliche Pfadbildung
// (`${locale}.json`) ohne Backslash auskommt.
test('es gibt nur EIN Muster fuer Locale-Dateinamen', () => {
  const quelle = readFileSync(new URL('../server/utils/i18n.js', import.meta.url), 'utf8');
  const muster = quelle.match(/\\\.json/g) ?? [];
  assert.equal(muster.length, 1,
    `server/utils/i18n.js traegt ${muster.length} Dateinamen-Muster statt einem. `
    + 'Ein zweites laeuft an localeFromFileName vorbei und damit an dessen Test.');
});

// Der Realitaetsanker dazu: die Liste, die der Server wirklich ausliefert.
test('die Serverliste traegt jede Locale-Datei des Ordners', async () => {
  const { getSupportedLocales } = await import('../server/utils/i18n.js');
  const dateien = readdirSync(LOCALES_DIR).filter(f => f.endsWith('.json')).length;
  assert.equal(getSupportedLocales().length, dateien,
    'Die Serverliste ist kuerzer als der Ordner - eine Datei faellt aus dem Muster.');
  assert.ok(getSupportedLocales().includes('fil'), 'fil fehlt - der Code aus #1322');
  assert.ok(getSupportedLocales().includes('pt-BR'), 'pt-BR fehlt - der erste Code mit Region (#1437)');
});

// CLAUDE.md: ueberall `-` statt Gedankenstrich, auch in UI-Texten (Kritik
// 2026-09-25: 33 Werte in 21 Locales). Die Ausnahmen sind SPRACHREGELN, keine
// Stilwahl, und stehen hier einzeln mit Grund - eine Allowlist, damit eine neue
// Uebersetzung den Strich nicht still zurueckbringt.
//  - zh: "——" ist der chinesische Gedankenstrich (破折号), ein eigenes
//    Satzzeichen; ein Bindestrich ist im chinesischen Fliesstext kein Ersatz.
//    Erlaubt ist nur die Doppelform, ein einzelner Strich bleibt ein Befund.
//    Dasselbe gilt fuer zh-Hant (破折號, Taiwans Interpunktionsnorm fuehrt ihn).
//  - ru/uk tasks.subtaskDeleteDetail: der Strich steht fuer das ausgelassene
//    Praedikat ("это — нет" = "das hier [laesst sich] nicht"); die Grammatik
//    verlangt ihn dort, ein Bindestrich waere ein Fehler.
const DASH_EXCEPTIONS = {
  zh: { allLocale: /——/g },
  'zh-Hant': { allLocale: /——/g },
  ru: { keys: new Set(['tasks.subtaskDeleteDetail']) },
  uk: { keys: new Set(['tasks.subtaskDeleteDetail']) },
};

test('kein Locale-Wert traegt einen Gedankenstrich ausser den begruendeten Sprachregeln', () => {
  const hits = [];
  for (const locale of LOCALES) {
    const rule = DASH_EXCEPTIONS[locale] || {};
    for (const [key, value] of flatten(JSON.parse(readLocale(locale)))) {
      if (rule.keys?.has(key)) continue;
      const rest = rule.allLocale ? value.replace(rule.allLocale, '') : value;
      if (/[\u2013\u2014]/.test(rest)) hits.push(`${locale}: ${key}`);
      // Der chinesische Strich steht ohne Leerzeichen zwischen den Zeichen.
      if (rule.allLocale && / ——|—— /.test(value)) hits.push(`${locale}: ${key} (Leerzeichen am ——)`);
    }
  }
  assert.deepEqual(hits, []);
});

test('jede Gedankenstrich-Ausnahme trifft einen Wert, der den Strich wirklich traegt', () => {
  // Sonst ueberlebt eine Ausnahme ihren Anlass und deckt spaeter einen neuen Strich.
  for (const [locale, rule] of Object.entries(DASH_EXCEPTIONS)) {
    const values = flatten(JSON.parse(readLocale(locale)));
    for (const key of rule.keys || []) {
      assert.match(values.get(key) ?? '', /[\u2013\u2014]/, `${locale}: ${key}`);
    }
    if (rule.allLocale) {
      assert.ok([...values.values()].some((v) => rule.allLocale.test(v)), `${locale}: keine Doppelform mehr`);
      rule.allLocale.lastIndex = 0;
    }
  }
});

// Ein leerer Wert steht als leere Beschriftung in der Oberflaeche; Schluessel und
// Platzhalter stimmen dabei. Die eine Ausnahme ist ein Zusatz, den nur manche Sprachen
// haben (timeSuffix: "Uhr") - in de, der Referenz und Rueckfall-Locale, steht er. Ein
// Wert, der kein Text ist (null, Zahl, Liste), zeichnete sich als "null" oder "3".
test('jeder Locale-Wert ist Text und nicht leer', () => {
  const hits = [];
  for (const locale of LOCALES) {
    for (const [key, value] of flatten(JSON.parse(readLocale(locale)))) {
      const mayBeEmpty = key === 'calendar.timeSuffix' && locale !== 'de';
      if (typeof value !== 'string' || (!mayBeEmpty && !value.trim())) hits.push(`${locale}: ${key}`);
    }
  }
  assert.deepEqual(hits, []);
});

// Kein Locale-Wert traegt HTML. Die Aufrufer setzen t() als Text (textContent,
// Bindung in settingRowTemplate); ein Tag in der Uebersetzung steht dann woertlich da.
// Gefunden 25.10.2026: der Apple-Passworthinweis zeigte "<strong>appleid...</strong>"
// in allen 27 Sprachen. Hervorhebung gehoert ins Markup des Aufrufers, nie in die Locale.
test('kein Locale-Wert traegt ein HTML-Tag', () => {
  const hits = [];
  for (const locale of LOCALES) {
    for (const [key, value] of flatten(JSON.parse(readLocale(locale)))) {
      if (/<\/?[a-zA-Z][^>]*>/.test(value)) hits.push(`${locale}: ${key}`);
    }
  }
  assert.deepEqual(hits, []);
});

// VERLORENE ZEICHEN. Ein Editor oder Skript, das die Datei nicht als UTF-8
// schreibt, ersetzt jedes Nicht-ASCII-Zeichen durch "?" (Byte 0x3F) oder durch
// U+FFFD. Gefunden an einem Beitrag (#2567): "Gesch??tzte Summe" in de, die neuen
// Werte in ar/ja/zh/ru nur noch "????" - und die CI war gruen, weil kein Test die
// Werte selbst liest: Schluessel und Platzhalter stimmen, und der Abgleich gegen
// Englisch faellt bei "????" nicht an.
//
// Erkannt wird das MUSTER des Schadens, nicht jedes Fragezeichen: ein echtes "?"
// am Satzende, das spanische "¿" und "?" vor einem Leerzeichen bleiben erlaubt.
//  - U+FFFD, das Ersatzzeichen eines Decoders,
//  - zwei oder mehr "?" hintereinander (ein Zeichen = ein oder mehrere Bytes),
//  - ein "?" zwischen zwei Buchstaben (das verschluckte "ä" in "Gesch?tzte"),
//  - in Sprachen ohne Lateinschrift: ein Wert aus mindestens drei "?" und sonst
//    nur Leerzeichen, Satzzeichen und Platzhaltern ("? ? ?" faellt durch das
//    Doppelmuster, ist dort aber genauso ein Text ohne ein einziges Schriftzeichen).

// Sprachen, deren Werte in einer anderen Schrift als Latein stehen. Der Test
// darunter haelt die Liste am Bestand fest, damit eine neue Sprache nicht still
// herausfaellt.
const NON_LATIN_LOCALES = ['ar', 'el', 'fa', 'hi', 'ja', 'ko', 'ru', 'uk', 'zh', 'zh-Hant'];

/** Gruende, aus denen ein Wert nach verlorenen Zeichen aussieht (leer = in Ordnung). */
function lostCharacterReasons(value, nonLatin) {
  const reasons = [];
  if (value.includes('�')) reasons.push('U+FFFD');
  if (/\?{2,}/.test(value)) reasons.push('"??"');
  if (/\p{L}\?\p{L}/u.test(value)) reasons.push('"?" zwischen Buchstaben');
  if (nonLatin) {
    const rest = value.replace(/\{\{\s*[\w.]+\s*\}\}/g, '');
    if ((rest.match(/\?/g) || []).length >= 3 && /^[\s\p{P}\p{S}]*$/u.test(rest)) {
      reasons.push('nur "?" statt Schrift');
    }
  }
  return reasons;
}

test('kein Locale-Wert hat Zeichen an ein Fragezeichen oder U+FFFD verloren', () => {
  const hits = [];
  for (const locale of LOCALES) {
    const nonLatin = NON_LATIN_LOCALES.includes(locale);
    for (const [key, value] of flatten(JSON.parse(readLocale(locale)))) {
      if (typeof value !== 'string') continue;
      const reasons = lostCharacterReasons(value, nonLatin);
      if (reasons.length) hits.push(`${locale}.json ${key} = ${JSON.stringify(value)} (${reasons.join(', ')})`);
    }
  }
  assert.deepEqual(hits, [], 'Werte mit verlorenen Zeichen - die Datei als UTF-8 speichern '
    + `und die Zeichen neu eingeben:\n  ${hits.join('\n  ')}`);
});

test('der Detektor fuer verlorene Zeichen trennt Schaden von echtem Fragezeichen', () => {
  for (const broken of ['Gesch??tzte Summe', 'Gesch?tzte Summe', 'Gesch�tzte', '????']) {
    assert.notDeepEqual(lostCharacterReasons(broken, false), [], broken);
  }
  assert.notDeepEqual(lostCharacterReasons('? ? ? {{count}}', true), [], 'nur Fragezeichen in ar');
  for (const fine of ['Wirklich löschen?', '¿Eliminar?', 'Wer? Wann?', 'Ok? {{name}}', 'Удалить?']) {
    assert.deepEqual(lostCharacterReasons(fine, true), [], fine);
  }
});

test('Chinesisch und Japanisch setzen das vollbreite Fragezeichen', () => {
  // Nach einem Schriftzeichen steht dort "？", nie das ASCII-"?": ohne Leerzeichen
  // dahinter klebt es sonst am naechsten Zeichen und sieht aus wie ein verlorenes.
  const hits = [];
  for (const locale of ['ja', 'zh', 'zh-Hant']) {
    for (const [key, value] of flatten(JSON.parse(readLocale(locale)))) {
      if (typeof value === 'string' && /[^\x00-\x7F]\?/u.test(value)) hits.push(`${locale}.json ${key}`);
    }
  }
  assert.deepEqual(hits, [], `ASCII-"?" statt "？":\n  ${hits.join('\n  ')}`);
});

test('die Liste der Sprachen ohne Lateinschrift deckt sich mit dem Bestand', () => {
  // Gezaehlt werden lateinische gegen andere Buchstaben ueber alle Werte; auf
  // main liegt der Fremdschrift-Anteil bei 0 oder ueber 0.8.
  const measured = [];
  for (const locale of LOCALES) {
    let latin = 0;
    let other = 0;
    for (const value of flatten(JSON.parse(readLocale(locale))).values()) {
      if (typeof value !== 'string') continue;
      for (const [ch] of value.matchAll(/\p{L}/gu)) {
        if (/\p{Script=Latin}/u.test(ch)) latin++;
        else other++;
      }
    }
    if (other > latin) measured.push(locale);
  }
  assert.deepEqual(measured.sort(), [...NON_LATIN_LOCALES].sort(),
    'NON_LATIN_LOCALES passt nicht zur Schrift der Locale-Dateien - neue Sprache eintragen '
    + 'oder (fehlt eine bekannte) pruefen, ob ihre Zeichen verloren gingen');
});

// Dasselbe fuer Texte, die NICHT aus einer Locale kommen: Template- und
// String-Literale im Frontend-JS (Re-Critique 2026-09-28, F7). Gefunden: der
// Halbgeviertstrich zwischen "Ueberfaellig" und Datum sowie zwischen "Heute"
// und Uhrzeit in task-fields.js und als Leerwert im Dokumentspeicher-Blatt. Kommentare zaehlen hier nicht (die
// liest kein Nutzer); was nach dem Schnitt bleibt, ist Code und Literal.
test('kein String im Frontend-JS traegt einen Gedankenstrich', async () => {
  const { withoutCommentsKeepingLines } = await import('./source-text.js');
  const root = new URL('../public/', import.meta.url);
  const files = appSources();
  const hits = [];
  for (const file of files) {
    const code = withoutCommentsKeepingLines(readFileSync(new URL(file, root), 'utf8'));
    code.split('\n').forEach((line, i) => {
      if (/[\u2013\u2014]/.test(line)) hits.push(`public/${file}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(hits, []);
});

// Re-Critique 2026-09-28 (A2 P3, R14 P12): das Datumsfeld zeigte im deutschen
// UI "DD.MM.YYYY" - englische Buchstaben fuer Tag/Monat/Jahr. Die REIHENFOLGE
// und die Trenner folgen weiter der Datumsformat-Einstellung (Region), die
// BUCHSTABEN jetzt der UI-Sprache ("TT.MM.JJJJ" wie in Apples Systemfeldern).
// Gefahren wird die echte i18n.js mit den echten Locale-Dateien.
test('dateInputPlaceholder spricht die UI-Sprache, die Reihenfolge bleibt die der Einstellung', async () => {
  const GLOBALS = ['localStorage', 'fetch', 'document', 'window', 'navigator', 'CustomEvent'];
  const saved = new Map(GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const store = new Map();
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define('localStorage', {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  });
  define('fetch', async (url) => {
    const file = String(url).replace(/^\/locales\//, '');
    return { ok: true, json: async () => JSON.parse(readFileSync(new URL(`../public/locales/${file}`, import.meta.url), 'utf8')) };
  });
  define('document', { documentElement: { lang: '', dir: '' } });
  define('window', { dispatchEvent: () => true });
  define('navigator', { languages: ['de'], language: 'de' });
  define('CustomEvent', class { constructor(type, init) { this.type = type; this.detail = init?.detail; } });
  const i18n = await import('../public/i18n.js');
  try {
    store.set('yuvomi-locale', 'de');
    await i18n.initI18n();
    assert.equal(i18n.dateInputPlaceholder(), 'TT.MM.JJJJ', 'de, Einstellung dmy');
    store.set('yuvomi-date-format', 'ymd');
    assert.equal(i18n.dateInputPlaceholder(), 'JJJJ-MM-TT', 'de, Einstellung ymd: Reihenfolge aus der Einstellung');
    store.set('yuvomi-date-format', 'dmy');
    await i18n.setLocale('en');
    assert.equal(i18n.dateInputPlaceholder(), 'DD.MM.YYYY', 'en behaelt seine Buchstaben');
    await i18n.setLocale('fr');
    assert.equal(i18n.dateInputPlaceholder(), 'JJ.MM.AAAA', 'fr: jour, mois, annee');

    // #1847: niederlaendisch DD-MM-YYYY. Schreiben, Platzhalter, Kurzform und
    // Eingabe muessen dasselbe Trennzeichen benutzen und sich umkehren lassen.
    store.set('yuvomi-date-format', 'dmy_dash');
    await i18n.setLocale('en');
    assert.equal(i18n.dateInputPlaceholder(), 'DD-MM-YYYY', 'dmy_dash: Platzhalter');
    assert.equal(i18n.formatDate('2026-03-05'), '05-03-2026', 'dmy_dash: Datum');
    assert.equal(i18n.formatDayMonth('2026-03-05'), '05-03', 'dmy_dash: Tag und Monat');
    assert.equal(i18n.getDateFormat(), 'dmy_dash', 'dmy_dash faellt nicht auf den Default zurueck');
    assert.equal(i18n.parseDateInput('05-03-2026'), '2026-03-05', 'dmy_dash: Tag vor Monat');
    assert.equal(i18n.parseDateInput('05032026'), '2026-03-05', 'dmy_dash: Ziffernfolge Tag vor Monat');
  } finally {
    await i18n.setLocale('de');
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

/* #1607: `calendar.timeSuffix` HAENGT AN EINER ZEIT MIT DOPPELPUNKT.
 * Die Aufrufer schreiben `${formatTime(...)} ${timeSuffix()}`, also „18:00" +
 * Zeitwort. Deutsch hat dafuer „Uhr". Koreanisch (시), Japanisch (時) und
 * Chinesisch (时/點) haben ein Zaehlwort fuer die STUNDE, das an der Zahl klebt
 * („18시") - hinter „18:00" ergibt es „18:00 시", zwei Schreibweisen in einer.
 * Der koreanische Wert war genau das. */
test('timeSuffix: kein Stunden-Zaehlwort hinter einer Uhrzeit mit Doppelpunkt', () => {
  const HOUR_COUNTERS = /^[시時时點点]$/u;
  for (const locale of readdirSync(LOCALES_DIR).filter((f) => f.endsWith('.json'))) {
    const suffix = JSON.parse(readFileSync(new URL(locale, LOCALES_DIR), 'utf8')).calendar.timeSuffix;
    assert.equal(typeof suffix, 'string', `${locale}: calendar.timeSuffix fehlt`);
    assert.doesNotMatch(suffix.trim(), HOUR_COUNTERS, `${locale}: "18:00 ${suffix}" mischt zwei Schreibweisen`);
  }
});

/* ZAHL UND EINHEIT BLEIBEN AUF EINER ZEILE.
 *
 * Regel: Stoesst ein Zahl-Platzhalter an eine Einheit, die als Abkuerzung oder
 * Zeichen geschrieben ist ("{{size}} MB", "{{minutes}} Min.", "{{pct}} %",
 * "{{count}} дн."), steht dazwischen ein geschuetztes Leerzeichen (U+00A0,
 * literal in der JSON-Datei) oder gar keins (ko, ja, zh schreiben die Einheit
 * oft direkt an). U+202F ist ebenfalls recht. Ein normales Leerzeichen laesst
 * den Browser "2" ans Zeilenende und "s." an den naechsten Zeilenanfang setzen -
 * auf der schmalen Tafel "Sitzung nicht erreichbar" (#2764) war das sichtbar,
 * seit #2049 steht dort U+00A0, #2766 zog zh-Hant nach.
 *
 * Nicht gemeint sind ausgeschriebene Woerter ("{{count}} Tage", "{{taken}} von
 * {{total}} Dosen") und Platzhalter ohne Zahl ("{{title}} als erledigt").
 *
 * Geltungsbereich je Schluessel (Pluralvarianten _one, _few ... inbegriffen):
 *  - ohne `locales`: de schreibt die Einheit abgekuerzt oder als Zeichen, dann
 *    gilt der Schluessel in JEDER Locale, auch wo eine Sprache das Wort
 *    ausschreibt ("{{count}} phút") - wie sessionRetryHint seit #2049.
 *  - mit `locales`: de schreibt das Wort aus ("{{count}} Tage"), nur diese
 *    Locales kuerzen ab ("{{count}} дн.", "{{interval}} mies."); dort gilt die
 *    Regel fuer alle Varianten des Schluessels, sonst nirgends.
 * `numbers` nennt die Zahl-Platzhalter, HINTER denen die Einheit steht; steht
 * ein Prozentzeichen davor (tr "%{{pct}}"), wird die Luecke davor geprueft.
 */
const NUMBER_UNIT_KEYS = new Map([
  // Groessen
  ['calendar.attachmentTooLarge', { numbers: ['size'] }],
  ['documentAttach.hint', { numbers: ['size'] }],
  ['documents.fileHint', { numbers: ['size'] }],
  ['documents.fileTooLarge', { numbers: ['size'] }],
  ['documents.folderUpload.adminLimitHint', { numbers: ['size'] }],
  ['documents.folderUpload.limitHint', { numbers: ['size'] }],
  ['health.errorCycleImportTooLarge', { numbers: ['limit_kb'] }],
  ['settings.icsErrorTooLarge', { numbers: ['limit_mb'] }],
  ['settings.installModuleFileTooLarge', { numbers: ['max'] }],
  ['settings.installModuleZipHint', { numbers: ['max'] }],
  ['waste.errorImportTooLarge', { numbers: ['limit_mb'] }],
  ['waste.errorSourceFetchTooLarge', { numbers: ['limit_mb'] }],
  // Prozent, Grad, Wind
  ['budget.chartSummary', { numbers: ['pct'] }],
  ['budget.statsDonutSummary', { numbers: ['pct'] }],
  ['dashboard.weatherFeelsLike', { numbers: ['temp', 'humidity', 'wind'] }],
  ['dashboard.weatherHighLow', { numbers: ['max', 'min'] }],
  // Zeit
  ['common.sessionRetryHint', { numbers: ['seconds'] }],
  ['budget.loanTermYearsMonths', { numbers: ['years', 'months'] }],
  ['dashboard.wallTimerMinutes', { numbers: ['count'] }],
  ['health.activity.unit.min', { numbers: ['value'] }],
  ['health.duration.h', { numbers: ['hours'] }],
  ['health.duration.hm', { numbers: ['hours', 'minutes'] }],
  ['health.duration.m', { numbers: ['minutes'] }],
  ['health.meds.prn.remainingHm', { numbers: ['hours', 'minutes'] }],
  ['health.meds.prn.remainingM', { numbers: ['minutes'] }],
  ['schedule.hoursValue', { numbers: ['value'] }],
  ['schedule.overtimeNote', { numbers: ['hours'] }],
  ['schedule.stats.overtimeNone', { numbers: ['hours'] }],
  ['schedule.stats.overtimeShort', { numbers: ['hours'] }],
  ['schedule.stats.monthsCount', { numbers: ['n'] }],
  ['schedule.stats.hoursInMonths', { numbers: ['n'] }],
  ['schedule.reminderMinutesBefore', { numbers: ['minutes'] }],
  ['settings.calendarDurationMinutes', { numbers: ['count'] }],
  ['tasks.overdueDay', { numbers: ['count'] }],
  // Strecke, Energie, Einheit als eigener Platzhalter ({{unit}}: kcal, g, km, mi)
  ['health.activity.unit.km', { numbers: ['value'] }],
  ['health.activity.unit.kcal', { numbers: ['value'] }],
  ['health.nutrition.ofTarget', { numbers: ['target'] }],
  ['health.nutrition.noTargetValue', { numbers: ['value'] }],
  ['inventory.historyOdometerValue', { numbers: ['value'] }],
  ['inventory.trackedDateDistanceHint', { numbers: ['value'] }],
  // de schreibt das Wort aus, einzelne Locales kuerzen ab
  ['settings.backupSchedulerCronHourly', { numbers: ['count'], locales: ['pl', 'ru', 'uk'] }],
  ['waste.summaryWeeklyInterval', { numbers: ['interval'], locales: ['pl', 'ru', 'uk'] }],
  ['waste.summaryMonthlyInterval', { numbers: ['interval'], locales: ['pl', 'ru', 'uk'] }],
  ['waste.summaryOrdinalWeekdayInterval', { numbers: ['interval'], locales: ['ru', 'uk'] }],
  ['inventory.warrantyMonthsValue', { numbers: ['count'], locales: ['pl', 'ru', 'uk'] }],
  ['settings.healthPreventionIntervalMonths', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['settings.healthPreventionIntervalYears', { numbers: ['count'], locales: ['uk'] }],
  ['dashboard.daysLeft', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['dashboard.pantryExpiringEmpty', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['health.cycle.history.cycleLength', { numbers: ['value'], locales: ['ru', 'uk'] }],
  ['health.cycle.pregnancy.countdown', { numbers: ['days'], locales: ['ru', 'uk'] }],
  ['health.cycle.pregnancy.overdue', { numbers: ['days'], locales: ['ru', 'uk'] }],
  ['health.cycle.status.inDays', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['health.cycle.status.overdue', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['health.cycle.trends.cyclePatternDaysBefore', { numbers: ['days'], locales: ['ru', 'uk'] }],
  ['health.cycle.trends.typicalRangeLabel', { numbers: ['max'], locales: ['ru', 'uk'] }],
  ['health.cycle.unit.days', { numbers: ['value'], locales: ['ru', 'uk'] }],
  ['health.fasting.extraDays', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['health.prevention.dueInDays', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['health.prevention.overdueDays', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['housekeeping.everyDays', { numbers: ['days'], locales: ['ru'] }],
  ['inventory.deadlineChipInDays', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['inventory.trackedDateInDays', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['inventory.trackedDateOverdueDays', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['inventory.warrantyStatusExpiringSoon', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['schedule.deletePatternDetail', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['subscriptions.dueInDays', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['subscriptions.overdueDays', { numbers: ['count'], locales: ['ru', 'uk'] }],
  ['subscriptions.reminderMeta', { numbers: ['count'], locales: ['ru', 'uk'] }],
]);

const PLURAL_VARIANT = /^_(zero|one|two|few|many|other)$/;
const escapeRe = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Leerraum, an dem der Browser umbrechen darf: alles ausser U+00A0 und U+202F. */
const hasBreakableSpace = (/** @type {string} */ gap) => /[^\S\u00a0\u202f]/u.test(gap);
/** Schluessel ohne Pluralsuffix - eine Regel gilt fuer alle Varianten. */
/** @param {string} key */
function pluralBase(key) {
  const i = key.lastIndexOf('_');
  return i > 0 && PLURAL_VARIANT.test(key.slice(i)) ? key.slice(0, i) : key;
}
/** @param {string} key @param {string} locale */
function unitKeyCovers(key, locale) {
  const spec = NUMBER_UNIT_KEYS.get(pluralBase(key));
  return spec !== undefined && (!spec.locales || spec.locales.includes(locale));
}

test('Zahl und Einheit: die Liste nennt nur Schluessel und Platzhalter, die es gibt', () => {
  const stale = [];
  for (const [key, spec] of NUMBER_UNIT_KEYS) {
    if (!reference.has(key)) { stale.push(`${key} fehlt in de.json`); continue; }
    for (const locale of spec.locales ?? []) {
      if (!LOCALES.includes(locale)) stale.push(`${key}: Locale ${locale} unbekannt`);
    }
    for (const name of spec.numbers) {
      if (!placeholders(reference.get(key)).has(name)) stale.push(`${key}: {{${name}}} fehlt in de.json`);
    }
  }
  assert.deepEqual(stale, []);
});

test('Zahl und Einheit: zwischen den geregelten Platzhaltern und ihrer Einheit bricht keine Zeile um', () => {
  const breakable = [];
  for (const locale of LOCALES) {
    for (const [key, value] of flatten(JSON.parse(readLocale(locale)))) {
      const spec = NUMBER_UNIT_KEYS.get(pluralBase(key));
      if (typeof value !== 'string' || !spec || !unitKeyCovers(key, locale)) continue;
      for (const name of spec.numbers) {
        const ph = escapeRe(`{{${name}}}`);
        const gaps = [
          ...value.matchAll(new RegExp(`${ph}(\\s+)(?=\\S)`, 'gu')),
          ...value.matchAll(new RegExp(`[%\\u066a](\\s+)${ph}`, 'gu')),
        ];
        if (gaps.some((m) => hasBreakableSpace(m[1]))) breakable.push(`${locale}:${key}:{{${name}}}`);
      }
    }
  }
  assert.deepEqual(breakable, []);
});

/* FAENGER FUER NEUE STELLEN: Platzhalter, umbrechbares Leerzeichen, dann eine
 * Einheit aus dieser Liste - in einem Schluessel oder einer Locale, die
 * NUMBER_UNIT_KEYS nicht regelt -, wird rot. Die Liste ist bewusst eng: nur
 * Abkuerzungen und Zeichen, die in keiner der Locales ein eigenes Wort sind.
 * Einzelbuchstaben ausser "h" fehlen absichtlich ("s", "a", "y", "с", "v" sind
 * in cs/es/pt/ru Praepositionen), ebenso "год" (ru: "Jahr" ausgeschrieben) und
 * Punkte ("pkt", "pts": sie zaehlen, sie messen nicht). Abgekuerzte Monate,
 * Wochen und Tage (mies., tyg., мес., дн. ...) stehen drin, weil pl/ru/uk dort
 * abkuerzen, wo de das Wort ausschreibt. Ein {{...unit}}-Platzhalter zaehlt als
 * Einheit. Ausserhalb der Liste trifft der Faenger am 15.11.2026 nichts. */
const CATCHER_UNITS = [
  '%', '\u066a', '°',
  'MB', 'KB', 'GB', 'TB', 'Mo', 'Ko', 'Go', 'МБ', 'Мб', 'КБ',
  'km', 'км', 'kg', 'кг', 'kcal', 'kkal', 'ккал',
  'h', 'Std.', 'min', 'Min', 'Min.', 'мин', 'хв', 'ч', 'dk', 'mnt', 'sek', 'godz.',
  'tyg.', 'mies.', 'дн.', 'нед.', 'тиж.', 'мес.', 'міс.',
];
const CATCHER = new RegExp(
  `\\{\\{\\w+\\}\\}(\\s+)(?:${CATCHER_UNITS.map(escapeRe).join('|')}|\\{\\{\\w*[uU]nit\\}\\})(?![\\p{L}\\p{N}])`
  + `|[%\\u066a](\\s+)\\{\\{\\w+\\}\\}`,
  'gu',
);

test('Zahl und Einheit: keine neue Stelle mit umbrechbarem Leerzeichen ausserhalb der Liste', () => {
  const unregulated = [];
  for (const locale of LOCALES) {
    for (const [key, value] of flatten(JSON.parse(readLocale(locale)))) {
      if (typeof value !== 'string') continue;
      for (const m of value.matchAll(CATCHER)) {
        if (hasBreakableSpace(m[1] ?? m[2] ?? '') &&!unitKeyCovers(key, locale)) unregulated.push(`${locale}:${key}: ${m[0]}`);
      }
    }
  }
  assert.deepEqual(unregulated, [], 'Einheit an einer Zahl: U+00A0 setzen und den Schluessel in NUMBER_UNIT_KEYS aufnehmen');
});

// D15 (Critique R21): die deutsche Oberflaeche spricht durchgehend "du". Zwei
// Saetze im Fasten (Datumsfeld, Sicherheitsdialog) siezten, mitten zwischen
// lauter du-Saetzen. "Sie" am Satzanfang kann "sie" (Dritte) sein - geprueft
// werden deshalb die Anredeformen, nicht das Wort.
test('de spricht durchgehend du (Critique R21, D15)', () => {
  const formal = /\b(?:können|koennen|möchten|müssen|sollten|dürfen|haben|sind|werden|finden) Sie\b|\b(?:Holen|Geben|Wählen|Klicken|Tippen|Bitte|Prüfen|Melden) Sie\b|\bIhnen\b/;
  const hits = [...reference].filter(([, v]) => typeof v === 'string' && formal.test(v)).map(([k]) => k);
  assert.deepEqual(hits, []);
});

// D15 (Critique R21): Anmeldung und Rundgang sprachen von "deinem
// Familienplaner" - wer allein oder zu zweit wohnt, war darin nicht gemeint.
// Der Satz nennt das Zuhause (Leitsatz "Ein Zuhause statt vieler Abos").
test('Anmeldung und Rundgang sprechen vom Zuhause, nicht vom Familienplaner (Critique R21, D15)', () => {
  const words = { de: /familienplaner/i, en: /family planner/i };
  for (const [locale, word] of Object.entries(words)) {
    const values = flatten(JSON.parse(readLocale(locale)));
    for (const key of ['login.tagline', 'onboarding.step1Body']) {
      assert.doesNotMatch(values.get(key), word, `${locale}: ${key}`);
    }
  }
});

// D15 (Critique R21, a4): der Aufklapper fuer seltene Felder hiess im
// Aufgabenblatt "Weitere Einstellungen" und im Buchungsdialog "Weitere
// Angaben" - zwei Woerter fuer denselben Baustein (advancedSection, modal.js).
// Es gibt EINEN Schluessel, und kein Modul fuehrt einen eigenen mit.
test('der Aufklapper fuer weitere Felder heisst ueberall gleich (Critique R21, D15)', () => {
  for (const key of ['modal.moreSettings', 'budget.moreDetails', 'health.cycle.dayLog.more']) {
    assert.equal(reference.has(key), false, `${key} ist ein zweites Wort fuer "Weitere Angaben"`);
  }
  assert.equal(reference.get('modal.moreDetails'), 'Weitere Angaben');
  const modal = readFileSync(new URL('../public/components/modal/advanced-section.ts', import.meta.url), 'utf8');
  assert.match(modal, /label \?\? t\('modal\.moreDetails'\)/, 'der Baustein nennt sich selbst "Weitere Angaben"');
});

// Clarify (Critique R21): die Fussnote unter den Tastenkombinationen
// entschuldigte sich ("kann hinter einem Release zurueckliegen"). Sie sagt
// jetzt, wer das Handbuch pflegt und was der Klick tut.
test('der Hinweis zum Nutzerhandbuch entschuldigt sich nicht (Critique R21)', () => {
  for (const locale of ['de', 'en']) {
    const hint = flatten(JSON.parse(readLocale(locale))).get('help.guideHint');
    assert.doesNotMatch(hint, /zurückliegen|lag behind|veraltet|out of date/i, `${locale}: ${hint}`);
  }
});

// R23 (Critique S-P3-2): Suchplatzhalter standen in fuenf Formen - "…", "...",
// " …", ohne Zeichen, "durchsuchen" neben "suchen" fuer dieselbe Seitensuche.
// EIN Muster: kein Auslassungszeichen am Ende, in keiner Sprache; im Deutschen
// heisst die Suche einer Seite "‹Gegenstand› durchsuchen".
test('Suchplatzhalter: ein Muster, kein Auslassungszeichen am Ende (R23)', () => {
  const files = readdirSync(LOCALES_DIR).filter((f) => f.endsWith('.json'));
  const isSearchKey = (key) => /(^search\.placeholder$|[sS]earch[A-Za-z]*Placeholder$|\.searchGroups$|\.searchLabel$)/.test(key);
  for (const file of files) {
    for (const [key, value] of flatten(JSON.parse(readLocale(file.replace(/\.json$/, ''))))) {
      if (!isSearchKey(key) || typeof value !== 'string') continue;
      assert.doesNotMatch(value, /(…|\.\.\.)\s*$/, `${file}: ${key} = ${value}`);
    }
  }
  const de = flatten(JSON.parse(readLocale('de')));
  for (const key of ['tasks.searchPlaceholder', 'notes.searchPlaceholder', 'recipes.searchPlaceholder', 'birthdays.searchPlaceholder',
    'documents.searchPlaceholder', 'subscriptions.searchPlaceholder', 'pantry.searchPlaceholder', 'inventory.searchPlaceholder',
    'splitExpenses.searchGroups', 'settings.searchLabel']) {
    assert.match(de.get(key), / durchsuchen$/, `de: ${key} = ${de.get(key)}`);
  }
});

// R23 S11 (Critique G2 P3 "Ansicht dreifach"): die Ansichtswahl der Aufgaben
// heisst "Ansicht", und ihre Eintraege hiessen "Listenansicht" und
// "Kanban-Ansicht" - dreimal dasselbe Wort in einer Leiste. Die Eintraege
// nennen nur noch, WAS angezeigt wird.
test('die Ansichten der Aufgaben wiederholen den Namen der Ansichtswahl nicht', () => {
  const hits = [];
  for (const locale of LOCALES) {
    const map = flatten(JSON.parse(readLocale(locale)));
    const group = String(map.get('tasks.viewToggleLabel') ?? '').trim().toLowerCase();
    if (!group) continue;
    for (const key of ['tasks.listView', 'tasks.kanbanView']) {
      const value = String(map.get(key) ?? '').toLowerCase();
      if (value.includes(group)) hits.push(`${locale}: ${key} "${map.get(key)}" enthaelt "${group}"`);
    }
  }
  assert.deepEqual(hits, []);
});

// R23 S11 (Critique G3 P3 "Listenname-Dialog Doppelpunkt"): die Fragen der
// Eingabedialoge stammten aus window.prompt() und endeten auf einen
// Doppelpunkt. Im Dialog sind sie Ueberschrift und Feldname - ohne ihn.
test('kein Eingabedialog fragt mit einem Doppelpunkt am Ende', () => {
  const hits = [];
  for (const locale of LOCALES) {
    for (const [key, value] of flatten(JSON.parse(readLocale(locale)))) {
      if (/Prompt$/.test(key) && /[:：]\s*$/.test(String(value))) hits.push(`${locale}: ${key} "${value}"`);
    }
  }
  assert.deepEqual(hits, []);
});

test('ein Wert mit Schlusspunkt am Satzende ergibt keinen doppelten Punkt', async () => {
  const GLOBALS = ['localStorage', 'fetch', 'document', 'window', 'navigator', 'CustomEvent'];
  const saved = new Map(GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const store = new Map([['yuvomi-locale', 'de']]);
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define('localStorage', {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  });
  define('fetch', async (url) => {
    const file = String(url).replace(/^\/locales\//, '');
    return { ok: true, json: async () => JSON.parse(readFileSync(new URL(`../public/locales/${file}`, import.meta.url), 'utf8')) };
  });
  define('document', { documentElement: { lang: '', dir: '' } });
  define('window', { dispatchEvent: () => true });
  define('navigator', { languages: ['de'], language: 'de' });
  define('CustomEvent', class { constructor(type, init) { this.type = type; this.detail = init?.detail; } });
  const i18n = await import('../public/i18n.js');
  try {
    await i18n.initI18n();
    await i18n.setLocale('de');
    // R23: dateText schreibt im laufenden Jahr "30.09." - vorher "30.09..".
    assert.equal(i18n.t('subscriptions.renewedNamed', { name: 'Netz', date: '30.09.' }),
      '„Netz“ bezahlt - nächste Zahlung am 30.09.');
    assert.equal(i18n.t('subscriptions.renewedNamed', { name: 'Netz', date: '30.09.2027' }),
      '„Netz“ bezahlt - nächste Zahlung am 30.09.2027.');
    // Nur der Punkt direkt hinter dem Platzhalter verschmilzt.
    assert.equal(i18n.t('housekeeping.paymentTaskDescription', { date: '30.09.', amount: '5 €' }),
      'Besuch am 30.09. Offener Betrag: 5 €.');
    // Ein fehlender Parameter bleibt samt Satzpunkt sichtbar stehen.
    assert.equal(i18n.t('subscriptions.renewedNamed', { name: 'Netz' }),
      '„Netz“ bezahlt - nächste Zahlung am {{date}}.');
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

// #2533: der Wochenstart des Haushalts liegt neben Datums- und Zeitformat in
// i18n.js, damit der Datepicker ihn ohne eigene Abfrage lesen kann. Gefahren
// wird die echte i18n.js; dazu die zwei Stellen, die ihn spiegeln.
test('getWeekStart/setWeekStart: haushaltsweiter Wochenstart fuer Komponenten (#2533)', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map();
  const define = (value) => Object.defineProperty(globalThis, 'localStorage', { value, configurable: true, writable: true });
  define({
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  });
  try {
    const i18n = await import('../public/i18n.js');
    assert.equal(i18n.getWeekStart(), 'monday', 'ohne Wert gilt Montag wie auf dem Server');
    for (const value of ['sunday', 'saturday', 'monday']) {
      i18n.setWeekStart(value);
      assert.equal(i18n.getWeekStart(), value);
    }
    i18n.setWeekStart('friday');
    assert.equal(i18n.getWeekStart(), 'monday', 'ein unbekannter Wert wird nicht geschrieben');
    store.set('yuvomi-week-start', 'tuesday');
    assert.equal(i18n.getWeekStart(), 'monday', 'ein unbekannter gespeicherter Wert faellt auf Montag');
    define({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    assert.doesNotThrow(() => i18n.setWeekStart('sunday'), 'gesperrter Storage wirft nicht');
    assert.equal(i18n.getWeekStart(), 'monday', 'gesperrter Storage liefert den Default');
  } finally {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else delete globalThis.localStorage;
  }
  const { withoutCommentsKeepingLines } = await import('./source-text.js');
  const router = withoutCommentsKeepingLines(routerSource());
  const apply = router.slice(router.indexOf('function applyStartPreferences('), router.indexOf('async function syncThirdPartyModules('));
  assert.match(apply, /setWeekStart\(res\.data\.week_start\)/, 'der Router spiegelt week_start beim Start');
  const settings = withoutCommentsKeepingLines(readFileSync(new URL('../public/settings/pages/modules-calendar/events.ts', import.meta.url), 'utf8'));
  assert.match(settings, /savePreferences\(\{ week_start: value \}\);\s*setWeekStart\(value\);/, 'die Einstellung spiegelt nach dem Speichern');
});

test('the question before reactivating an account names passkeys in every locale (#3782)', () => {
  for (const file of readdirSync(LOCALES_DIR).filter((name) => name.endsWith('.json'))) {
    const words = JSON.parse(readFileSync(new URL(file, LOCALES_DIR), 'utf8'));
    // The word as the passkey settings use it; inflected languages share its first letters.
    const word = words.passkeys.title.replace(/^Mga /, '').slice(0, 4).toLowerCase();
    assert.ok(words.settings.reactivateMemberConfirmDetail.toLowerCase().includes(word), `${file}: ${word}`);
  }
});
