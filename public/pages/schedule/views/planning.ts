/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { scheduleMod } from '../state.ts';
import { patternsInMemberOrder, patternRow, emptyPatternState } from './patterns.ts';
import { overrideRows, extraRows } from './occurrences.ts';
/**
 * Der Planung-Tab. OHNE eine einzige Schichtart und ohne irgendetwas Geplantes
 * (Re-Critique 2026-09-28, A2 P2-6) stand hier ein Stapel aus drei
 * Leerzustaenden - Schichtplaene, Ausnahmen, Zusatzschichten - mit je einem
 * Anlege-Knopf, der FAB "Eintrag" daneben: vier Wege in dieselbe Sackgasse,
 * nur der erste nannte die Vorbedingung. Jetzt EIN Leerzustand mit EINEM Weg
 * ("Zu den Schichtarten"), und der FAB legt dort die fehlende Schichtart an
 * (scheduleFabIntent()). Sobald es eine Schichtart gibt - oder schon etwas
 * geplant ist, etwa ein freier Tag -, kommen die drei Abschnitte zurueck.
 */
export function planningNeedsShiftTypes() {
  return !scheduleMod.state.types.length && !scheduleMod.state.patterns.length && !scheduleMod.state.overrides.length && !scheduleMod.state.extras.length;
}

export function emptyPlanningNeedsTypesState() {
  return emptyStateHTML({
    icon: 'calendar-clock',
    title: t('schedule.planningNeedsTypesTitle'),
    description: t('schedule.planningNeedsTypesDescription'),
    action: { label: t('schedule.goToShiftTypes'), icon: 'arrow-right', tone: 'secondary', attrs: { 'data-action': 'go-to-shift-types' } },
  });
}

export function planningPanel() {
  if (planningNeedsShiftTypes()) {
    return '<section class="schedule-library schedule-library--patterns"><h2 class="u-section-title">' + esc(t('schedule.patterns')) + '</h2>' + emptyPlanningNeedsTypesState() + '</section>';
  }
  return '<section class="schedule-library schedule-library--patterns"><h2 class="u-section-title">' + esc(t('schedule.patterns')) + '</h2>' + (scheduleMod.state.patterns.length ? '<div class="row-carrier">' + patternsInMemberOrder().map(patternRow).join('') + '</div>' : emptyPatternState()) + '</section>'
        // App-weite UX-Durchsicht 2026-09-12 (Batch 4, "bis zu vier
        // konkurrierende Anlege-Wege"): Override/Extra trugen bisher JE EINEN
        // Anlege-Knopf im Abschnittskopf, IMMER sichtbar - zusaetzlich zur
        // eigenen leeren-Zustand-CTA (emptyOverrideState()/
        // emptyExtraShiftsState(), nur ohne Eintraege) und zum globalen FAB
        // ("Add entry", oeffnet dasselbe Formular mit demselben Modus - siehe
        // 'open-create-override'/'open-create-extra' weiter unten, die schon
        // vorher nur openScheduleCreateModal('patterns', {mode}) aufriefen).
        // Bei leerem Abschnitt standen so ZWEI identische Knoepfe uebereinander.
        // DESIGN.md untersagt genau das ("kein zweiter Anlege-Weg neben einem
        // sichtbaren, es sei denn unter DERSELBEN Bedingung") - jetzt EIN
        // Kopf ohne eigenen Knopf, wie ihn die Muster-Sektion direkt darueber
        // schon immer hatte: der FAB bleibt der durchgehende Weg, die
        // Leerzustand-CTA bleibt der kontextuelle (nur wenn wirklich nichts
        // da ist) - nichts entfernt, nur nicht mehr doppelt angeboten.
        + '<section class="schedule-library schedule-library--overrides"><h2 class="u-section-title">' + esc(t('schedule.overrides')) + '</h2>' + overrideRows() + '</section>'
        + '<section class="schedule-library schedule-library--extras"><h2 class="u-section-title">' + esc(t('schedule.extraShifts')) + '</h2>' + extraRows() + '</section>';
}
