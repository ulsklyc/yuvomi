/**
 * Lookups and sentences more than one part of the waste page reads: types, schedules, the read-only rule, preset labels.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { t } from '/i18n.js';
import { isNavModuleReadOnly } from '/permissions.ts';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { state } from './state.ts';
import type { TypePreset } from './constants.ts';
import type { WasteOccurrence, WasteSchedule, WasteType } from './types.ts';

export function schedulesForType(typeId: number) {
  return state.schedules.filter((s) => s.type_id === typeId);
}

export function typeById(id: number | null | undefined) {
  return state.types.find((t2) => t2.id === id) || null;
}

/**
 * Darf dieser Nutzer im Abfuhr-Modul schreiben?
 *
 * Die VERBINDLICHE Sperre liegt am Server - das zentrale Gate an /api/v1
 * (server/index.js) beantwortet jedes POST/PUT/DELETE unter /waste mit 403,
 * sobald das Modul auf „Nur lesen" steht. Diese Abfrage hier ist die ehrliche
 * UI-Entsprechung dazu, nicht die Sperre selbst: ohne sie trug die Seite fuer
 * einen Nur-lesen-Nutzer vier Kopfknoepfe, jedes Zeilenmenue und jeden
 * Typ-Knopf voll bedienbar, und JEDER dieser Wege endete erst im ausgefuellten
 * Formular an einem 403. Zum Vergleich: components/task-detail/subtasks.ts.
 *
 * Als Funktion und nicht als Konstante, weil ein Rechtewechsel (Admin passt
 * Modulrechte an) ohne Reload ankommt und jedes Re-Render neu fragen soll.
 */
export function readOnly() {
  return isNavModuleReadOnly('waste');
}

// Jede `data-action` dieser Seite, die NICHT schreibt. Der delegierte Handler
// laesst im Nur-lesen-Modus genau diese durch und blockt den Rest. Eine
// Positivliste, damit eine spaeter ergaenzte Schreib-Aktion standardmaessig
// gesperrt ist statt standardmaessig offen - die Markup-Unterdrueckung unten
// ist die erste Verteidigungslinie, das hier die zweite (eine veraltete oder
// per Devtools wiederbelebte Schaltflaeche findet denselben Riegel).
export const READ_SAFE_ACTIONS = new Set(['open-source', 'toggle-upcoming-rest']);

/**
 * LEERE ARTEN IN EINER ZEILE (Critique R24, G2-Entsorgung-P3-2). Vier Karten
 * wiederholten "Noch kein Termin fuer diese Abfallart." und "+ Termin
 * hinzufuegen" - die Seite bestand zur Haelfte aus derselben Aussage. Arten
 * ohne Termin und ohne anstehende Abholung (und nicht archiviert) stehen jetzt
 * gesammelt in EINER Karte: "Ohne Termin", ihre Namen (jeder oeffnet seine
 * Art) und EINE Handlung, die nach der Art fragt.
 */
export function isUnscheduledType(type: WasteType, schedules: WasteSchedule[] = state.schedules, occurrences: WasteOccurrence[] = state.occurrences) {
  return !type.archived
    && !schedules.some((schedule) => schedule.type_id === type.id)
    && !occurrences.some((occ) => occ.type_id === type.id);
}

export function presetLabel(preset: TypePreset) {
  return t(`waste.preset${preset.key.charAt(0).toUpperCase()}${preset.key.slice(1)}`);
}

// -------------------------------------------------------------------------
// Occurrence move / skip / restore
// -------------------------------------------------------------------------

/**
 * "Termin fuer „Restmuell“ gespeichert." (Critique R24, G2-Quer-P2-2): der Satz
 * nennt die Abfallart, um deren Termin es ging - "Termin gespeichert" sagte
 * nach Anlegen, Verschieben und Auslassen dasselbe. Ohne Namen bleibt er kurz.
 * @param {string|null|undefined} name
 */
export function scheduleSavedSentence(name: string | null | undefined) {
  return name ? t('waste.scheduleSavedNamed', { name }) : t('waste.scheduleSavedToast');
}

/** Der Rumpf eines Dialogs als Zeichnung (openModal({ mount })): die Vorlage ist schon gebaut, wenn der Dialog aufgeht. */
export function dialogBody(markup: Markup) {
  return (body: HTMLElement) => draw(body, markup);
}
