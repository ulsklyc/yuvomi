/**
 * The lab state and its flag labels.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { LAB_FLAGS } from '/utils/health-labs.js';
import type { LabsState } from '../types.ts';

// ========================================================
// LABORWERTE-TAB
// ========================================================

// Laborwerte-View-Zustand. Je Person die Befund-Liste (jeweils inkl. results[]);
// Kennzahlen (Analyten-Anzahl/Auffälligkeiten) und der Analyt-Trend werden
// clientseitig aus summarizeReport/analyteTrend abgeleitet.
export const labs: LabsState = {
  meId: null,
  personId: null,
  members: [],
  reports: [],
  selectedReportId: null,
  trendAnalyte: null,
  loaded: false,
  error: false,
  root: null,
};

// Flag-Label-Keys als vollständige Konstanten (kein Konkatenieren in t() — der
// Frontend-Audit extrahiert String-Literale direkt aus Übersetzungsaufrufen).
export const LAB_FLAG_LABEL_KEYS: Record<string, string> = {
  low: 'health.labs.flag.low',
  normal: 'health.labs.flag.normal',
  high: 'health.labs.flag.high',
};

/* OHNE BEWERTUNG BLEIBT DIE ZELLE LEER (R21, Critique 2026-10-21). Hier stand
 * ein "-" - bei einem Befund mit acht Werten und einem auffaelligen sieben
 * Striche untereinander, die lauter waren als die eine Zeile, um die es geht.
 * Die Bewertung ist die des Labors; wo sie fehlt, sagt die App nichts dazu. */
export function flagIndicatorMarkup(flag: string | null) {
  if (!flag || !LAB_FLAGS.includes(flag)) return nothing;
  const icon = flag === 'low' ? 'arrow-down' : (flag === 'high' ? 'arrow-up' : 'check');
  return html`
    <span class="health-lab-flag health-lab-flag--${flag}">
      <i data-lucide="${icon}" aria-hidden="true"></i>${t(LAB_FLAG_LABEL_KEYS[flag])}
    </span>`;
}
