/**
 * Modul: Gesundheit - harte Grenzen der Vitalwerte (Critique R19, 2026-10-16)
 * Zweck: Lehnt ab, was kein Mensch messen kann. 650 kg, eine Sauerstoff-
 *        saettigung ueber 100 % oder ein systolischer Wert unter dem
 *        diastolischen gingen bis hierher durch und verzerrten danach jeden
 *        Trend, jede Achse und jeden Mittelwert.
 *
 * GROSSZUEGIG, NICHT KLINISCH. Diese Grenzen fragen "ist das moeglich?", nicht
 * "ist das gesund?". Sie liegen jenseits dokumentierter Extremwerte, damit
 * keine echte, wenn auch dramatische Messung abgewiesen wird (ein Neugeborenes,
 * eine Unterkuehlung, eine entgleiste Diabetes-Einstellung). Was nur
 * ungewoehnlich ist, meldet das Formular als weichen Hinweis
 * (public/utils/health-vitals.ts, VITAL_SOFT_RANGES) - gespeichert wird es.
 *
 * Belege fuer die Raender, je Zeile:
 *   - Blutdruck: systolisch 40-300, diastolisch 20-200 mmHg. Gemessene
 *     Spitzen liegen um 370/360 mmHg nur unter Maximalbelastung im Labor;
 *     am Oberarm zuhause sind 300 mmHg die Skalengrenze ueblicher Geraete.
 *     Systolisch ist IMMER groesser als diastolisch - Gleichstand oder
 *     Umkehrung ist ein Tippfehler (vertauschte Felder).
 *   - Puls: 20-300 /min (Bradykardie bei Unterkuehlung bis Tachyarrhythmie).
 *   - Blutzucker: 10-2000 mg/dL bzw. 0,5-111 mmol/L. Der hoechste
 *     dokumentierte Wert liegt bei rund 2650 mg/dL - ueber 2000 zeigt kein
 *     Heimgeraet mehr an ("HI" ab etwa 600).
 *   - Gewicht: 0,2-700 kg bzw. 0,4-1550 lb. Frueh- und Neugeborene ab 200 g,
 *     das schwerste dokumentierte Gewicht lag bei rund 635 kg.
 *   - SpO2: 1-100 %. Ueber 100 % ist physikalisch unmoeglich.
 *   - Koerpertemperatur: 10-46 °C bzw. 50-115 °F. Ueberlebte Unterkuehlung bis
 *     13,7 °C, Hitzschlag bis rund 46,5 °C.
 *
 * Geprueft wird in der Einheit dieser Tabelle: "lbs" und "LB" zaehlen als lb,
 * "g" und "stone" werden nach kg umgerechnet (public/shared/vital-units.ts, #2375).
 * Eine Einheit, die auch dort niemand kennt, gibt es nur noch als Altzeile. Sie
 * hat keine Zahlenraender, nur die Regeln, die ohne Einheit gelten (SpO2 zwischen
 * 1 und 100, systolisch ueber diastolisch).
 */

import { VITAL_UNITS, acceptedVitalUnits, isAcceptedVitalUnit, vitalLimitReading } from '../../../public/shared/vital-units.ts';

/** Typ -> Einheit -> [min, max] fuer value_num (inklusive Raender). */
export const VITAL_HARD_LIMITS = Object.freeze({
  bp: Object.freeze({ mmHg: Object.freeze({ sys: [40, 300], dia: [20, 200] }) }),
  glucose: Object.freeze({ 'mg/dL': [10, 2000], 'mmol/L': [0.5, 111] }),
  weight: Object.freeze({ kg: [0.2, 700], lb: [0.4, 1550] }),
  spo2: Object.freeze({ '%': [1, 100] }),
  temp: Object.freeze({ '°C': [10, 46], '°F': [50, 115] }),
});

/** Puls (value_num3 am Blutdruck) in Schlaegen pro Minute. */
export const PULSE_HARD_LIMITS = Object.freeze([20, 300]);

const within = (value, [min, max]) => value >= min && value <= max;
// `type` und `unit` kommen frei vom Client: nur EIGENE Schluessel der Tabellen
// zaehlen, sonst findet "constructor" oder "toString" eine geerbte Eigenschaft
// (Review #2049) und die Pruefung wirft statt "keine Raender" zu sagen.
const own = (table, key) => (table && key != null && Object.hasOwn(table, key) ? table[key] : undefined);
const isNum = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * Prueft eine Messung gegen die harten Grenzen.
 *
 * @param {{type: string, unit?: string|null, value_num?: number|null, value_num2?: number|null, value_num3?: number|null}} m
 *   die Messung, wie sie NACH dem Speichern stuende (bei PATCH: Bestand + Aenderung)
 * @returns {null|'bp_order'|'out_of_range'} null, wenn moeglich
 */
export function vitalLimitError({ type, unit, value_num: v1, value_num2: v2, value_num3: v3 }) {
  if (type === 'bp') {
    if (isNum(v1) && isNum(v2) && v1 <= v2) return 'bp_order';
    const limits = own(VITAL_HARD_LIMITS.bp, vitalLimitReading('bp', unit).unit);
    if (limits && ((isNum(v1) && !within(v1, limits.sys)) || (isNum(v2) && !within(v2, limits.dia)))) return 'out_of_range';
    if (isNum(v3) && !within(v3, PULSE_HARD_LIMITS)) return 'out_of_range';
    return null;
  }
  if (!isNum(v1)) return null;
  // Eine Saettigung liegt in jeder Schreibweise in [1, 100], auch ohne oder
  // mit fremder Einheit - beide Raender (Review #2049: -10 und 0 gingen durch).
  if (type === 'spo2' && !within(v1, VITAL_HARD_LIMITS.spo2['%'])) return 'out_of_range';
  const reading = vitalLimitReading(type, unit, v1);
  const range = own(own(VITAL_HARD_LIMITS, type), reading.unit);
  return range && !within(reading.value, range) ? 'out_of_range' : null;
}

/**
 * Passt die Einheit zur Metrik? Ohne Einheit ist hier nichts zu pruefen (`unit`
 * ist optional; die Grenzen nehmen dann die erste, #2429), und ein Typ ohne
 * Metrik (Altzeile) hat keine Liste.
 *
 * @param {{type: string, unit?: string|null}} m
 * @returns {null|string[]} null, wenn sie passt; sonst die angenommenen
 */
export function vitalUnitError({ type, unit }) {
  if (unit === null || unit === undefined || isAcceptedVitalUnit(type, unit)) return null;
  return acceptedVitalUnits(type);
}

/**
 * Ist `type` eine der Messarten (#2429)? Beim Anlegen prueft das Schema; die
 * Route fragt nur beim PATCH, der den Typ aendert - eine Altzeile behaelt ihren.
 *
 * @param {string|null} type
 */
export const isVitalType = (type) => Object.hasOwn(VITAL_UNITS, String(type));
export const VITAL_TYPE_ERROR = `type must be one of: ${Object.keys(VITAL_UNITS).join(', ')}.`;

/**
 * Returns the error message and reason for an unaccepted unit (#2375).
 * @param {string[]} accepted - from vitalUnitError
 * @returns {{ error: string, reason: string }}
 */
export function vitalUnitRefusal(accepted) {
  const hint = accepted.length ? `Use one of: ${accepted.join(', ')}.` : 'It takes no unit.';
  return { error: `Unit not accepted for this measurement. ${hint}`, reason: 'health_vital_unit_invalid' };
}

/**
 * Answers 400 with a refusal of a new or changed measurement.
 * @param {any} res
 * @param {{ error: string, reason?: string }} refusal
 */
export function sendVitalRefusal(res, { error, reason }) {
  return res.status(400).json({ error, code: 400, reason });
}

/**
 * Lehnt eine Einheit ab, die niemand kennt (#2375). `error` nennt API-Nutzern
 * die angenommenen Einheiten, die App zeigt zum `reason` ihren Satz.
 *
 * @param {import('express').Response} res
 * @param {string[]} accepted - aus vitalUnitError
 */
export function refuseVitalUnit(res, accepted) {
  return sendVitalRefusal(res, vitalUnitRefusal(accepted));
}

/**
 * Returns the error message and reason for an impossible measurement (#1909).
 * @param {'bp_order'|'out_of_range'} kind - from vitalLimitError
 * @param {{type: string, unit?: string|null}} m - the checked measurement
 * @returns {{ error: string, reason: string }}
 */
export function vitalLimitRefusal(kind, { type, unit }) {
  if (kind === 'bp_order') {
    return { error: 'Systolic must be greater than diastolic.', reason: 'health_vital_bp_order' };
  }
  // Ohne Einheit geprueft: sagen, in welcher, sonst ist "5,5 unmoeglich" fuer
  // einen Client in mmol/L nicht zu verstehen.
  const units = own(VITAL_UNITS, type) ?? [];
  const readAs = !unit && units.length > 1 ? ` No unit was sent, so it was read as ${units[0]}.` : '';
  return { error: `Value is outside the possible range.${readAs}`, reason: 'health_vital_out_of_range' };
}

/**
 * Lehnt eine unmoegliche Messung ab, mit einem `reason` je Fall (#1909): die
 * App zeigt dazu ihren eigenen Satz (friendly-error.js, CASE_MESSAGES).
 *
 * @param {import('express').Response} res
 * @param {'bp_order'|'out_of_range'} kind - aus vitalLimitError
 * @param {{type: string, unit?: string|null}} m - die gepruefte Messung
 */
export function refuseImpossibleVital(res, kind, m) {
  return sendVitalRefusal(res, vitalLimitRefusal(kind, m));
}
