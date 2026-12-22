/**
 * Cycle vocabulary: the closed value lists (flow, symptoms, mood, mucus, tests, intimacy,
 * contraception, units), the phases and the default lengths. No import on purpose: the API
 * schema reads these lists and must load without node_modules.
 * Pure and DOM-free like every part of shared/health-cycle/; label keys are translated by the UI.
 */

/** Eine Zeile aus cycle_periods, soweit die Rechnung sie liest. */
export interface CyclePeriod {
  id?: number | null;
  start_date?: string | null;
  end_date?: string | null;
}

/** Ein Symptom-Eintrag, wie ihn die Datenbank oder ein Formular liefert. */
export interface RawSymptomEntry {
  key?: string | null;
  intensity?: number | string | null;
}

/** Ein normalisierter Symptom- oder Stimmungs-Eintrag. */
export interface SymptomEntry {
  key: string;
  intensity: number | null;
}

/** Eine Zeile aus cycle_day_logs, soweit die Rechnung sie liest. */
export interface CycleDayLog {
  log_date?: string | null;
  flow?: string | null;
  symptoms?: string | Array<string | RawSymptomEntry> | null;
  feelings?: string[] | null;
  mood?: string | null;
  note?: string | null;
  cervix_mucus?: string | null;
  lh_test?: string | null;
  pregnancy_test?: string | null;
  basal_temp?: number | string | null;
  basal_temp_unit?: string | null;
}

/** Die cycle_settings-Zeile, soweit die Rechnung sie liest; `{}` heisst Vorgaben. */
export interface CycleSettingsInput {
  cycle_length_avg?: number | string | null;
  period_length_avg?: number | string | null;
  luteal_length?: number | string | null;
  track_fertility?: number | boolean | null;
  perimenopause_mode?: number | boolean | null;
  pregnancy_mode?: number | boolean | null;
  pregnancy_due_date?: string | null;
  contraception?: string | null;
  show_pms?: number | boolean | null;
}

// --------------------------------------------------------
// Preset-Definitionen
// --------------------------------------------------------
// `value` ist der stabile DB-Schlüssel (kein lokalisierter Text). `rank` ordnet
// die Blutungsstärke für die Farb-/Höhenabstufung im UI.
export const FLOW_LEVELS = Object.freeze([
  { value: 'spotting', labelKey: 'health.cycle.flow.spotting', rank: 1 },
  { value: 'light',    labelKey: 'health.cycle.flow.light',    rank: 2 },
  { value: 'medium',   labelKey: 'health.cycle.flow.medium',   rank: 3 },
  { value: 'heavy',    labelKey: 'health.cycle.flow.heavy',    rank: 4 },
]);

export const FLOW_VALUES = Object.freeze(FLOW_LEVELS.map((f) => f.value));

/** Preset-Definition zu einem Flow-Wert oder null. */
export function flowLevel(value: unknown) {
  return FLOW_LEVELS.find((f) => f.value === value) || null;
}

// Symptome (Mehrfachauswahl je Tag, seit Phase 2 mit optionaler 1-3-
// Intensitaet je Auswahl). Icon = Lucide-Name. `hasIntensity` steht an jedem
// Eintrag (nicht als globale Regel), damit ein Preset ohne sinnvolle Abstufung
// (kaeme eines dazu) sie auslassen koennte, ohne die Form der Liste zu aendern.
export const SYMPTOM_TYPES = Object.freeze([
  { value: 'cramps',        labelKey: 'health.cycle.symptom.cramps',        icon: 'zap',            hasIntensity: true },
  { value: 'headache',      labelKey: 'health.cycle.symptom.headache',      icon: 'brain',           hasIntensity: true },
  { value: 'backache',      labelKey: 'health.cycle.symptom.backache',      icon: 'move-vertical',   hasIntensity: true },
  { value: 'bloating',      labelKey: 'health.cycle.symptom.bloating',      icon: 'circle-dot',      hasIntensity: true },
  { value: 'tender_breasts', labelKey: 'health.cycle.symptom.tenderBreasts', icon: 'heart',          hasIntensity: true },
  { value: 'acne',          labelKey: 'health.cycle.symptom.acne',          icon: 'sparkle',         hasIntensity: true },
  { value: 'fatigue',       labelKey: 'health.cycle.symptom.fatigue',       icon: 'battery-low',     hasIntensity: true },
  { value: 'nausea',        labelKey: 'health.cycle.symptom.nausea',        icon: 'thermometer',     hasIntensity: true },
  { value: 'cravings',      labelKey: 'health.cycle.symptom.cravings',      icon: 'cookie',          hasIntensity: true },
  { value: 'insomnia',      labelKey: 'health.cycle.symptom.insomnia',      icon: 'moon',            hasIntensity: true },
  { value: 'constipation',  labelKey: 'health.cycle.symptom.constipation',  icon: 'circle-dashed',   hasIntensity: true },
  { value: 'diarrhea',      labelKey: 'health.cycle.symptom.diarrhea',      icon: 'droplets',        hasIntensity: true },
  { value: 'joint_pain',    labelKey: 'health.cycle.symptom.jointPain',     icon: 'bone',             hasIntensity: true },
  { value: 'dizziness',     labelKey: 'health.cycle.symptom.dizziness',     icon: 'waves',            hasIntensity: true },
  { value: 'hot_flashes',   labelKey: 'health.cycle.symptom.hotFlashes',    icon: 'thermometer-sun',  hasIntensity: true },
  { value: 'swelling',      labelKey: 'health.cycle.symptom.swelling',      icon: 'glass-water',      hasIntensity: true },
  { value: 'libido_change', labelKey: 'health.cycle.symptom.libidoChange',  icon: 'flame',            hasIntensity: true },
  { value: 'discharge_change', labelKey: 'health.cycle.symptom.dischargeChange', icon: 'droplet',     hasIntensity: true },
  { value: 'appetite_change', labelKey: 'health.cycle.symptom.appetiteChange', icon: 'utensils',      hasIntensity: true },
  { value: 'concentration_difficulty', labelKey: 'health.cycle.symptom.concentrationDifficulty', icon: 'brain-circuit', hasIntensity: true },
]);

export const SYMPTOM_VALUES = Object.freeze(SYMPTOM_TYPES.map((s) => s.value));

// Abstufung einer Symptom-Auswahl (1-3, optional). Kein 4./5. Grad - drei
// Stufen sind schnell antippbar und decken, was ein Tagesprotokoll braucht;
// mehr waere eine klinische Skala, die dieses Modul nicht sein will (siehe
// "kein Medizinprodukt" in docs/SPEC.md).
export const INTENSITY_LEVELS = Object.freeze([
  { value: 1, labelKey: 'health.cycle.intensity.mild' },
  { value: 2, labelKey: 'health.cycle.intensity.moderate' },
  { value: 3, labelKey: 'health.cycle.intensity.severe' },
]);

/** labelKey zu einer Intensitaet (1-3) oder null, wenn keine gueltige Stufe. */
export function symptomIntensityLabelKey(intensity: unknown): string | null {
  const level = INTENSITY_LEVELS.find((l) => l.value === Number(intensity));
  return level ? level.labelKey : null;
}

const SYMPTOM_KEY_RE = /^[a-z0-9_]{1,32}$/;

/**
 * Normalisiert eine Symptom-Auswahl zu `{ key, intensity }[]`, dedupliziert
 * nach `key` (letzter Eintrag gewinnt) und klemmt `intensity` auf 1-3 oder
 * `null`. Nimmt sowohl das aktuelle Array-Format
 * (`[{ key, intensity }, ...]`) als auch, für Abwärtskompatibilität mit vor
 * Phase 2 gespeicherten Werten, einen Komma-String oder ein reines
 * String-Array ohne Intensität entgegen - beide ergeben `intensity: null`.
 * Unbekannte/unlesbare Einträge werden still verworfen, nicht als Fehler
 * gemeldet: dieselbe Haltung wie die frühere `normalizeSymptoms()`.
 */
export function normalizeSymptomEntries(raw: unknown): SymptomEntry[] {
  if (raw === undefined || raw === null || raw === '') return [];
  const list: Array<string | RawSymptomEntry | null> = typeof raw === 'string' ? raw.split(',') : (Array.isArray(raw) ? raw : []);
  const byKey = new Map<string, SymptomEntry>();
  for (const item of list) {
    const isObj = item !== null && typeof item === 'object';
    const key = String(isObj ? (item.key ?? '') : item).trim().toLowerCase();
    if (!SYMPTOM_KEY_RE.test(key)) continue;
    const n = isObj ? Number(item.intensity) : NaN;
    const intensity = Number.isInteger(n) && n >= 1 && n <= 3 ? n : null;
    byKey.set(key, { key, intensity });
  }
  return [...byKey.values()];
}

/** Preset-Definition zu einem Symptom-Wert oder null (unbekannt/entfernt). */
export function symptomType(value: unknown) {
  return SYMPTOM_TYPES.find((s) => s.value === value) || null;
}

// Stimmung (Einfachauswahl je Tag).
export const MOOD_TYPES = Object.freeze([
  { value: 'great',     labelKey: 'health.cycle.mood.great',     icon: 'smile' },
  { value: 'good',      labelKey: 'health.cycle.mood.good',      icon: 'smile-plus' },
  { value: 'neutral',   labelKey: 'health.cycle.mood.neutral',   icon: 'meh' },
  { value: 'sensitive', labelKey: 'health.cycle.mood.sensitive', icon: 'cloud-drizzle' },
  { value: 'sad',       labelKey: 'health.cycle.mood.sad',       icon: 'frown' },
  { value: 'irritable', labelKey: 'health.cycle.mood.irritable', icon: 'flame' },
  { value: 'anxious',   labelKey: 'health.cycle.mood.anxious',   icon: 'wind' },
]);

export const MOOD_VALUES = Object.freeze(MOOD_TYPES.map((m) => m.value));

/** Preset-Definition zu einem Mood-Wert oder null. */
export function moodType(value: unknown) {
  return MOOD_TYPES.find((m) => m.value === value) || null;
}

// --------------------------------------------------------
// Geschlossene Wertelisten, EIN
// Zuhause statt DREIER Kopien (server/routes/health/cycle.js +
// public/pages/health.js hielten je eine eigene, plus die hormonelle
// Teilmenge unten in dieser Datei) - dasselbe Vorbild wie FLOW_LEVELS/
// MOOD_TYPES oben. server/routes/health/cycle.js importiert die *_VALUES
// (dasselbe Muster wie sein bestehender MOOD_VALUES-Import), health.js
// importiert die *_TYPES (labelKeys bleiben, wie sie waren).
// --------------------------------------------------------

export const CERVIX_MUCUS_TYPES = Object.freeze([
  { value: 'dry',      labelKey: 'health.cycle.mucus.dry' },
  { value: 'sticky',   labelKey: 'health.cycle.mucus.sticky' },
  { value: 'creamy',   labelKey: 'health.cycle.mucus.creamy' },
  { value: 'watery',   labelKey: 'health.cycle.mucus.watery' },
  { value: 'eggwhite', labelKey: 'health.cycle.mucus.eggwhite' },
]);

export const CERVIX_MUCUS_VALUES = Object.freeze(CERVIX_MUCUS_TYPES.map((m) => m.value));

// LH- und Schwangerschaftstest teilen sich dieselben zwei Ergebnisse
// und denselben labelKey-Namensraum (health.cycle.test.<value>) - kein
// eigenes _TYPES-Objekt noetig, der labelKey ist aus dem Wert selbst
// ableitbar (siehe Aufrufstellen in health.js).
export const TEST_RESULT_VALUES = Object.freeze(['negative', 'positive']);

// Einheit der Basaltemperatur: Celsius oder Fahrenheit, in Kleinbuchstaben.
// EINE Liste fuer das Einheiten-Select des Tages-Logs, die Wertebereiche je
// Einheit in server/routes/health/cycle.js und das OpenAPI-Dokument (#2810).
export const BASAL_TEMP_UNITS = Object.freeze(['c', 'f']);

// Hart privat (siehe server/routes/health/cycle.js GET /cycle/logs und
// docs/SPEC.md, Abschnitt "Owner-only axis").
export const INTIMACY_TYPES = Object.freeze([
  { value: 'protected',   labelKey: 'health.cycle.intimacy.protected' },
  { value: 'unprotected', labelKey: 'health.cycle.intimacy.unprotected' },
  { value: 'solo',        labelKey: 'health.cycle.intimacy.solo' },
]);

export const INTIMACY_VALUES = Object.freeze(INTIMACY_TYPES.map((i) => i.value));

// Dieselbe geschlossene Auswahl wie zuvor server/routes/health/cycle.js#
// CONTRACEPTION_VALUES (Quelle der Wahrheit fuer die Validierung bleibt hier) -
// 'none' ist ein bewusst gewaehlter Wert ("keine Verhuetung", explizit
// angegeben) und bleibt von der leeren Option ("nicht angegeben", `null` in
// der DB) unterschieden. `hormonal` steht direkt an jedem Eintrag - die
// hormonelle Teilmenge (HORMONAL_CONTRACEPTION_VALUES) leitet sich daraus ab,
// statt eine zweite, von Hand synchron zu haltende Liste zu sein.
export const CONTRACEPTION_TYPES = Object.freeze([
  { value: 'none',         labelKey: 'health.cycle.settings.contraceptionOptions.none',         hormonal: false },
  { value: 'pill',         labelKey: 'health.cycle.settings.contraceptionOptions.pill',         hormonal: true },
  { value: 'hormonal_iud', labelKey: 'health.cycle.settings.contraceptionOptions.hormonal_iud', hormonal: true },
  { value: 'copper_iud',   labelKey: 'health.cycle.settings.contraceptionOptions.copper_iud',   hormonal: false },
  { value: 'implant',      labelKey: 'health.cycle.settings.contraceptionOptions.implant',      hormonal: true },
  { value: 'injection',    labelKey: 'health.cycle.settings.contraceptionOptions.injection',    hormonal: true },
  { value: 'patch',        labelKey: 'health.cycle.settings.contraceptionOptions.patch',        hormonal: true },
  { value: 'ring',         labelKey: 'health.cycle.settings.contraceptionOptions.ring',         hormonal: true },
  { value: 'condom',       labelKey: 'health.cycle.settings.contraceptionOptions.condom',       hormonal: false },
  { value: 'other',        labelKey: 'health.cycle.settings.contraceptionOptions.other',        hormonal: false },
]);

export const CONTRACEPTION_VALUES = Object.freeze(CONTRACEPTION_TYPES.map((c) => c.value));

// Die HORMONELLE Teilmenge unterdrueckt typischerweise den Eisprung -
// eine Kupferspirale, Kondom, "keine" oder "andere" aendern am Zyklus selbst
// nichts. `null`/unbekannt zaehlt nicht dazu. suppressesFertility() (unten)
// liest ausschliesslich diese abgeleitete Liste.
export const HORMONAL_CONTRACEPTION_VALUES = Object.freeze(
  CONTRACEPTION_TYPES.filter((c) => c.hormonal).map((c) => c.value),
);

// Phasen-Schlüssel (auch als Teil von i18n-Keys: health.cycle.phase.<key>).
export const PHASE = Object.freeze({
  MENSTRUATION: 'menstruation',
  FOLLICULAR: 'follicular',
  FERTILE: 'fertile',
  OVULATION: 'ovulation',
  LUTEAL: 'luteal',
});

export type CyclePhase = (typeof PHASE)[keyof typeof PHASE];

// Voreinstellungen, wenn (noch) keine Historie/Einstellung vorliegt.
export const DEFAULT_CYCLE = 28;

export const DEFAULT_PERIOD = 5;

export const DEFAULT_LUTEAL = 14;

export const FERTILE_WINDOW_DAYS = 6; // Eisprungtag + 5 Tage davor

export const MAX_HISTORY = 6;         // gleitender Mittelwert über bis zu 6 Zyklen

// Allgemein ueblicher Zykluslaenge-Bereich (Phase 4d), Standardliteratur (z.B.
// ACOG-nahe Quellen) - bewusst ZUSAETZLICH zum SELBSTBEZUEGLICHEN `regular`/
// `variation` in cycleStats() (Abweichung vom eigenen Mittel), nicht dessen
// Ersatz: die beiden beantworten verschiedene Fragen ("liegt das im
// allgemein ueblichen Bereich" vs. "ist DEIN Zyklus fuer DICH konsistent").
export const TYPICAL_CYCLE_RANGE = Object.freeze({ min: 24, max: 38 });
