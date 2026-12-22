/**
 * Modul: Vorrats-Einheiten (Pantry units)
 * Zweck: Kanonische Mengeneinheiten und Mengen-Normalisierung, geteilt zwischen
 *        Router-Validierung und Formular.
 * Abhängigkeiten: keine
 *
 * Isomorph und bewusst importfrei: der Vorrats-Router importiert diese Datei
 * direkt (Eintrag in der SHARED_ISOMORPHIC-Allowlist von test-layer-boundary.js).
 * Eine Einheit, die hier fehlt, existiert für beide Schichten nicht - genau das
 * ist der Punkt, denn ein CHECK-Constraint wäre in SQLite ein Tabellen-Rebuild.
 */

export const PANTRY_UNITS = Object.freeze([
  'pcs', 'g', 'kg', 'ml', 'l', 'pkg', 'can', 'bottle', 'jar', 'bag',
  // Zaehleinheiten aus #2607 (Tube, Rolle, Karton, Portion); hinten angehaengt,
  // damit die Reihenfolge der bestehenden Auswahl und der Woerter bleibt.
  'tube', 'roll', 'box', 'portion',
]);

export const DEFAULT_PANTRY_UNIT = 'pcs';

/**
 * Schrittweite des ±-Steppers je Einheit. Ohne sie wäre "+1" bei Mehl ein
 * ganzes Kilo und bei Zucker ein einzelnes Gramm - beides unbrauchbar.
 * Zählbares geht in Einerschritten, Gewicht und Volumen in Haushaltsportionen.
 */
export const PANTRY_UNIT_STEP: Readonly<Record<string, number>> = Object.freeze({
  pcs: 1, g: 100, kg: 0.5, ml: 100, l: 0.5,
  pkg: 1, can: 1, bottle: 1, jar: 1, bag: 1,
  tube: 1, roll: 1, box: 1, portion: 1,
});

/** Schrittweite einer Einheit; unbekannte Einheiten schreiten um 1. */
export function pantryUnitStep(unit: unknown): number {
  return PANTRY_UNIT_STEP[normalizePantryUnit(unit)] ?? 1;
}

/** Obergrenze der Menge. Verhindert, dass ein Tippfehler die Zeile sprengt. */
export const MAX_PANTRY_QUANTITY = 1_000_000;

const UNIT_SET = new Set(PANTRY_UNITS);

/**
 * Unbekannte oder leere Einheit → Default. Bewusst kein Fehler: die Einheit ist
 * Beiwerk der Menge, ein 400 dafür würde ein Speichern blockieren, dessen
 * eigentliche Nutzlast (Name + Menge) in Ordnung ist.
 * @param value
 * @returns
 */
export function normalizePantryUnit(value: unknown): string {
  const key = String(value ?? '').trim();
  return UNIT_SET.has(key) ? key : DEFAULT_PANTRY_UNIT;
}

/**
 * Menge auf zwei Nachkommastellen runden, auf [0, MAX_PANTRY_QUANTITY] klemmen.
 * Ohne das Runden schreibt der ±-Stepper Fließkomma-Artefakte in die DB
 * (0.1 + 0.2 = 0.30000000000000004) und die Zeile zeigt sie an.
 * @param value
 * @param [opts]
 * @returns
 */
export function normalizePantryQuantity(value: unknown, { fallback = 1 }: { fallback?: number } = {}): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_PANTRY_QUANTITY, Math.max(0, Math.round(n * 100) / 100));
}

/** The translation and number-formatting functions the label comes from. */
export type PantryQuantityDeps = {
  t: (key: string, params?: object) => string;
  formatNumber: (n: number) => string;
};

/**
 * Menge mit Einheit fuer die Anzeige: „6 Dosen", „1 Dose", „1,5 kg".
 *
 * DIE EINHEIT FLEKTIERT MIT DER MENGE (Re-Critique 2026-09-27, W2). Hier gab
 * es keinen geteilten Helfer; Vorrat und Uebersicht setzten je den Einheitennamen
 * hinter die Zahl, und das ist der Singular - „6 Dose", „3 Packung". Die Locale
 * traegt dafuer `pantry.units.<unit>_one|_two|_few|_many|_other`; t() waehlt die
 * Kategorie ueber Intl.PluralRules, also auch Bruchzahlen richtig („1,5 Dosen",
 * im Polnischen „1,5 puszki"). Der Basisschluessel bleibt der Name der Einheit,
 * den das Auswahlfeld ohne Menge zeigt.
 *
 * `t` und `formatNumber` kommen vom Aufrufer, damit diese Datei importfrei und
 * damit fuer den Server ladbar bleibt (siehe Dateikopf).
 *
 * @param quantity
 * @param unit
 * @param deps
 * @returns
 */
export function pantryQuantityLabel(quantity: number | string, unit: string, { t, formatNumber }: PantryQuantityDeps): string {
  const amount = Number(quantity) || 0;
  const key = `pantry.units.${unit}`;
  const label = t(key, { count: amount });
  // Rueckfall auf den Rohwert: eine Einheit ohne Locale-Key (Fremdimport,
  // direkter DB-Zugriff) stuende sonst als nackter Schluessel in der Zeile.
  return `${formatNumber(amount)} ${label === key ? String(unit ?? '') : label}`;
}

/**
 * Gewicht und Volumen in ihrer Grundeinheit (R23, D3). Nur diese beiden
 * Paare rechnen ineinander: 500 g passen zu einem Kilo im Regal, eine Dose
 * passt zu nichts als einer Dose - wie viel in ihr steckt, weiss der Vorrat nicht.
 */
const UNIT_BASE: Readonly<Record<string, readonly [string, number]>> = Object.freeze({
  g: ['g', 1], kg: ['g', 1000], ml: ['ml', 1], l: ['ml', 1000],
});

/**
 * Eine Menge in eine andere Einheit umrechnen, oder null, wenn die beiden
 * nicht zusammenpassen. Gleiche Einheit ist immer vertraeglich.
 * @param quantity
 * @param from
 * @param to
 * @returns
 */
export function convertPantryQuantity(quantity: number, from: string, to: string): number | null {
  const a = normalizePantryUnit(from);
  const b = normalizePantryUnit(to);
  if (a === b) return Number(quantity);
  const [baseA, factorA] = UNIT_BASE[a] ?? [];
  const [baseB, factorB] = UNIT_BASE[b] ?? [];
  if (!baseA || baseA !== baseB) return null;
  return (Number(quantity) * factorA) / factorB;
}

/**
 * Wie eine Rezeptzutat ihre Einheit schreibt, auf eine Vorratseinheit
 * abgebildet: „Gramm" und „gr" sind `g`, „Dosen" ist `can`. Der Wert ist
 * [Einheit, Faktor] - „dl" ist kein eigener Vorratswert, sondern 100 ml.
 *
 * Gebraucht von „Aus dem Vorrat nehmen" (server/services/pantry-take.js): eine
 * Zutatenmenge ist Freitext („200 g", „2 Dosen"), eine Vorratszeile kennt nur
 * die Einheiten oben. Bewusst eine kurze, ausdrueckliche Liste in Deutsch und
 * Englisch statt einer Aehnlichkeitssuche: was hier fehlt („1 EL", „eine
 * Prise"), wird NICHT abgebucht und als „Einheit passt nicht" gemeldet. Ein
 * geratener Abzug waere schlimmer als einer, den man von Hand nachholt.
 */
const UNIT_ALIASES: Map<string, [string, number]> = new Map(Object.entries({
  g: ['g', 1], gr: ['g', 1], gramm: ['g', 1], gram: ['g', 1], grams: ['g', 1],
  kg: ['kg', 1], kilo: ['kg', 1], kilogramm: ['kg', 1], kilogram: ['kg', 1], kilograms: ['kg', 1],
  ml: ['ml', 1], milliliter: ['ml', 1], millilitre: ['ml', 1], milliliters: ['ml', 1], millilitres: ['ml', 1],
  cl: ['ml', 10], dl: ['ml', 100],
  l: ['l', 1], ltr: ['l', 1], liter: ['l', 1], litre: ['l', 1], liters: ['l', 1], litres: ['l', 1],
  pcs: ['pcs', 1], pc: ['pcs', 1], piece: ['pcs', 1], pieces: ['pcs', 1],
  st: ['pcs', 1], stk: ['pcs', 1], 'stück': ['pcs', 1], stueck: ['pcs', 1],
  pkg: ['pkg', 1], pck: ['pkg', 1], pkt: ['pkg', 1], pack: ['pkg', 1], packs: ['pkg', 1],
  package: ['pkg', 1], packages: ['pkg', 1], packet: ['pkg', 1], packets: ['pkg', 1],
  packung: ['pkg', 1], packungen: ['pkg', 1], 'päckchen': ['pkg', 1],
  can: ['can', 1], cans: ['can', 1], dose: ['can', 1], dosen: ['can', 1],
  bottle: ['bottle', 1], bottles: ['bottle', 1], flasche: ['bottle', 1], flaschen: ['bottle', 1],
  jar: ['jar', 1], jars: ['jar', 1], glas: ['jar', 1], 'gläser': ['jar', 1],
  bag: ['bag', 1], bags: ['bag', 1], beutel: ['bag', 1], 'tüte': ['bag', 1], 'tüten': ['bag', 1],
  // Die festen Zaehleinheiten aus #3306 (#2607).
  tube: ['tube', 1], tubes: ['tube', 1], tuben: ['tube', 1],
  roll: ['roll', 1], rolls: ['roll', 1], rolle: ['roll', 1], rollen: ['roll', 1],
  box: ['box', 1], boxes: ['box', 1], boxen: ['box', 1], schachtel: ['box', 1], schachteln: ['box', 1],
  portion: ['portion', 1], portions: ['portion', 1], portionen: ['portion', 1],
}).map(([word, [unit, factor]]): [string, [string, number]] => [word, [String(unit), Number(factor)]]));

/** Einheiten, die zaehlen statt messen: eine Menge ohne Einheit („3") meint sie. */
const COUNT_UNITS = new Set(['pcs', 'pkg', 'can', 'bottle', 'jar', 'bag', 'tube', 'roll', 'box', 'portion']);

/**
 * Eine geschriebene Einheit („Gramm", „Dosen", „dl") als Vorratseinheit samt
 * Faktor, oder null, wenn sie keiner entspricht. Gelesen wird nur das ERSTE
 * Wort: „Dosen à 400 g" ist eine Dose.
 * @param text
 * @returns
 */
export function pantryUnitFromText(text: string | null | undefined): { unit: string; factor: number } | null {
  const word = String(text ?? '').trim().split(/\s+/)[0]?.toLowerCase().replace(/\.$/, '') ?? '';
  const hit = UNIT_ALIASES.get(word);
  return hit ? { unit: hit[0], factor: hit[1] } : null;
}

/**
 * Eine Zutatenmenge (Zahl + geschriebene Einheit) in der Einheit einer
 * Vorratszeile, oder null, wenn beide nicht zusammenpassen. Ohne Einheit
 * („3 Eier") passt die Zahl nur zu einer zaehlenden Vorratseinheit - drei
 * WAS von einem Liter Milch, liesse sich nicht sagen.
 * @param amount
 * @param unitText  die geschriebene Einheit, leer fuer keine
 * @param pantryUnit
 * @returns
 */
export function ingredientAmountInPantryUnit(amount: number, unitText: string | null | undefined, pantryUnit: string): number | null {
  const target = normalizePantryUnit(pantryUnit);
  if (!String(unitText ?? '').trim()) return COUNT_UNITS.has(target) ? Number(amount) : null;
  const written = pantryUnitFromText(unitText);
  if (!written) return null;
  return convertPantryQuantity(Number(amount) * written.factor, written.unit, target);
}
