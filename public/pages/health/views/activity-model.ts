/**
 * The activity state and its intensity and type choices.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { todayKey } from '/shared/date.js';
import { ACTIVITY_TYPES } from '/utils/health-activity.js';
import type { ActivityState } from '../types.ts';

// ========================================================
// AKTIVITÄT-TAB
// ========================================================

// Aktivität-View-Zustand. Je Person eine Trainingseinheiten-Liste; die
// Wochenübersicht (Summen + Balken-Chart) und das Log werden clientseitig aus
// weekSummary/activityTotals über den gewählten Wochen-Anker abgeleitet.
export const activity: ActivityState = {
  meId: null,
  personId: null,
  members: [],
  rows: [],
  anchor: todayKey(),
  loaded: false,
  error: false,
  root: null,
};

/* INTENSITAET IST EINE AUSWAHL, KEIN FREITEXT (Critique 2026-10-16). Das
 * Feld war ein Textfeld, der Bestand (Demo, Import) schreibt aber die Werte
 * `low`/`moderate`/`high` - in der Liste stand dann englisches „high" in
 * deutscher Oberflaeche. Jetzt waehlt man aus drei uebersetzten Stufen und
 * speichert weiter genau diese Schluessel. Ein freier Altwert, der keine
 * Stufe ist, bleibt als eigene Option stehen und gewaehlt - Speichern
 * verliert ihn nicht, die Liste zeigt ihn wie geschrieben. */
const INTENSITY_LEVELS = ['low', 'moderate', 'high'];

export function intensityLabel(value: string | null) {
  const key = String(value ?? '').trim().toLowerCase();
  return INTENSITY_LEVELS.includes(key) ? t(`health.activity.intensity.${key}`) : String(value ?? '');
}

export function intensityOptionsHtml(current: string | null | undefined) {
  const raw = String(current ?? '').trim();
  const known = INTENSITY_LEVELS.includes(raw.toLowerCase()) ? raw.toLowerCase() : '';
  const legacy = raw && !known ? html`<option value="${raw}" selected>${raw}</option>` : nothing;
  return html`<option value="" ?selected=${!raw}>${t('health.activity.intensity.none')}</option>${
    INTENSITY_LEVELS.map((level) => html`<option value="${level}" ?selected=${known === level}>${t(`health.activity.intensity.${level}`)}</option>`)}${
    legacy}`;
}

// --------------------------------------------------------
// Erfassungs-Modal (Anlegen/Bearbeiten inkl. Löschen)
// --------------------------------------------------------

export function activityTypeSelectMarkup(current: string | null) {
  // Preset-Wert oder „custom" (Freitext); ein unbekannter gespeicherter type
  // (z. B. früher als Freitext angelegt) wählt automatisch die Freitext-Option.
  const isPreset = ACTIVITY_TYPES.some((a) => a.value === current);
  const options = ACTIVITY_TYPES.map((a) =>
    html`<option value="${a.value}" ?selected=${a.value === current}>${t(a.labelKey)}</option>`);
  const customSelected = current != null && !isPreset;
  return html`
    <option value="" disabled ?selected=${current == null}>${t('health.activity.field.typePlaceholder')}</option>
    ${options}
    <option value="__custom__" ?selected=${customSelected}>${t('health.activity.type.custom')}</option>`;
}
