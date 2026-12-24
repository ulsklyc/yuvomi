/**
 * The cycle bubble, ring, stats and today actions.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html, nothing, svg } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { t } from '/i18n.js';
import { dateText, dateRangeText } from '/utils/date-format.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { todayKey } from '/shared/date.ts';
import { weekdayIndex } from '/utils/health-meds.ts';
import { SYMPTOM_TYPES, symptomType, PHASE } from '/shared/health-cycle/vocabulary.ts';
import { cycleRing } from '/shared/health-cycle/calendar.ts';
import { MIN_HISTORY_GAPS, isTypicalCycleLength, daysBetween } from '/shared/health-cycle/stats.ts';
import { predictSymptomLikelihood } from '/shared/health-cycle/symptoms.ts';
import { peakPainDay } from '/shared/health-cycle/bleeding-pain.ts';
import { fmtNum } from '../format.ts';
import { CYCLE_PHASE_COLOR, CYCLE_PHASE_LABEL_KEYS, CYCLE_WEEKDAY_LABEL_KEYS, cycle, cycleOpenPeriod, cycleSettings, isOwnCycleView } from './cycle-model.ts';
import type { CyclePmsWindow, CyclePrediction, CyclePregnancyValues, CycleStatsValues } from './cycle-model.ts';

/** Der Ring aus cycleRing() - cycleRing()s JSDoc lässt `ovulationConfirmed` weg (health-cycle/). */
interface CycleRingShape {
  total: number;
  segments: Array<{ phase: string; start: number; end: number }>;
  ovulationFrac: number | null;
  currentFrac: number;
  ovulationConfirmed: boolean;
}

// --------------------------------------------------------
// "Heute"-Einblendung (C-1): EIN kompaktes Banner statt einer Kartenexplosion -
// Zyklustag + Phase (immer) plus HOECHSTENS eine zweite Zeile nach fester
// Prioritaet (ueberfaellige Periode > staerkster Schmerztag laut Muster >
// heute wahrscheinliche Symptome > PMS-Fenster > kommendes wahrscheinliches
// Symptom > fruchtbares Fenster > nichts - NIE eine Fuellphrase). Nur in der
// eigenen Ansicht (isOwnCycleView(), siehe Aufrufstellen in renderCycleShell())
// - Vorhersagen einer fremden Person zu einer "heute"-Aussage zu verdichten
// waere anmassend.
// v2 Nutzer-Feedback: symptomLikelihoodMarkup() (die Symptom-Muster-Chips)
// lebt inzwischen im Kalenderabschnitt (cycleCalendarMarkup()), nicht mehr in
// den Trends - der frühere, dort vergrabene Callout war praktisch unsichtbar.
// --------------------------------------------------------

/** SSW-Zeile einer Schwangerschaft - von cyclePregnancyMarkup() UND der
 * "Heute"-Einblendung geteilt, damit die Wochen/Tage-Berechnung nur an einer
 * Stelle steht, nicht dupliziert. */
export function cyclePregnancyWeekText(p: CyclePregnancyValues) {
  return t('health.cycle.pregnancy.week', { weeks: p.gestWeeks, days: p.gestDays });
}

// `icon` parametrisiert, welches Lucide-Zeichen die
// Bubble zeigt (Default 'sparkles', der bisherige einzige Wert) - der
// Schwangerschafts-Zweig unten baut sein "baby"-Icon damit ueber DIESELBE
// Huelle statt einer eigenen, fast identischen Wrapper-Kopie.
function cycleBubbleShell(line1Text: string, line2: Markup, icon = 'sparkles') {
  // Ohne Zeile 1 (neben dem Ring, siehe cycleBubbleMarkup) ist Zeile 2 die
  // ganze Aussage - kein leerer Absatz davor.
  return html`
    <div class="cycle-bubble" role="region" aria-label="${t('health.cycle.bubble.ariaLabel')}">
      <div class="cycle-bubble__icon" aria-hidden="true"><i data-lucide="${icon}"></i></div>
      <div class="cycle-bubble__body">
        ${line1Text ? html`<p class="cycle-bubble__line1">${line1Text}</p>` : nothing}
        ${line2}
      </div>
    </div>`;
}

// `pms` (Fix 3): vorab in renderCycleShell() EINMAL berechnet (own-gated,
// siehe dortiger Dokblock) und hier nur noch gelesen - kein zweiter
// pmsWindow()-Aufruf mehr.
/**
 * @param {boolean} canEdit Darf hier geschrieben werden? (#1265)
 *
 * DIE AUSSAGE BLEIBT, DIE HANDLUNG GEHT. Drei der sieben Prioritaeten tragen
 * einen Knopf - „Periode starten/beenden" und das Antippen zum Tages-Log. Bei
 * `health: read` faellt der Knopf weg und der Satz bleibt als Zeile stehen:
 * „deine Periode ist heute faellig" ist eine Auskunft, kein Bedienelement, und
 * sie gehoert zum Lesbaren. Ein `disabled`-Knopf waere hier das Falsche - er
 * truege Trefferflaeche und Hover weiter und verspraeche eine Buchung, die
 * nicht stattfindet (dieselbe Begruendung wie am Statushaken, #1209).
 */
export function cycleBubbleMarkup(prediction: CyclePrediction, pms: CyclePmsWindow | null, canEdit = true, { withRing = false } = {}) {
  const today = todayKey();

  // Schwangerschaft: Zeile 1 ist die SSW-Zeile (cyclePregnancyWeekText(), s.o.)
  // - keine Zeile 2, da waehrend der Schwangerschaft alle Zyklus-Vorhersagen
  // ohnehin pausiert sind (siehe predictCycle()).
  if (prediction.isPregnant) {
    const p = (prediction.pregnancy || {}) as CyclePregnancyValues;
    const line1 = p.hasDue ? cyclePregnancyWeekText(p) : t('health.cycle.pregnancy.title');
    return cycleBubbleShell(line1, nothing, 'baby');
  }

  const phaseLabel = t(CYCLE_PHASE_LABEL_KEYS[prediction.phase] || CYCLE_PHASE_LABEL_KEYS[PHASE.FOLLICULAR]);
  // NEBEN DEM RING SAGT DIE BLASE NUR, WAS DER RING NICHT SAGT (Re-Critique
  // 2026-09-27, A6 P2-4). Zyklustag und Phase stehen direkt darunter im Ring
  // (Tagesmarke + Mitte), das fruchtbare Fenster mit Datum in der Kachel
  // daneben: „Fruchtbares Fenster" stand im ersten Bild viermal. Mit Ring
  // entfaellt Zeile 1, ebenso Prioritaet 6 (fruchtbares Fenster) - und ohne
  // eigene Aussage die ganze Blase.
  const line1 = withRing ? '' : t('health.cycle.bubble.line1', { day: prediction.cycleDay, phase: phaseLabel });
  const settings = cycleSettings();

  // Prioritaet 1: Periode heute/ueberfaellig erwartet - derselbe Handlungsaufruf
  // wie die "Heute"-Aktionsleiste (cycleStartPeriodToday(), keine zweite
  // Speicherlogik). Eigener data-action-Name (cycle-bubble-start-period), damit
  // wireCycle()s einzelner querySelector(...) fuer "cycle-start-period"
  // weiterhin genau den Knopf der Aktionsleiste trifft - zwei Elemente mit
  // demselben data-action wuerden sich sonst den einen Listener teilen.
  if (prediction.daysUntilNext <= 0) {
    // Eine faellige/ueberfaellige Vorhersage UND ein
    // vergessener, noch offener Periodeneintrag (cycleOpenPeriod()) duerfen
    // NICHT gleichzeitig "Periode starten" anbieten - der Server prueft
    // Ueberschneidungen nicht, ein Tippen wuerde also eine zweite, sich
    // ueberlappende Periode anlegen. Zeile 2 wird dann zur "laeuft die noch?"-
    // Frage mit demselben Beenden-Knopf wie die Aktionsleiste darunter
    // (cycleEndPeriodToday(), KEIN zweiter Speicherpfad) - die "Periode
    // starten"-CTA erscheint nur, wenn KEINE Periode offen ist.
    const openPeriod = cycleOpenPeriod();
    if (openPeriod) {
      if (!canEdit) return cycleBubbleShell(line1, html`<p class="cycle-bubble__line2">${t('health.cycle.bubble.periodStillOpen')}</p>`);
      return cycleBubbleShell(line1, html`
        <div class="cycle-bubble__line2 cycle-bubble__line2--row">
          <span>${t('health.cycle.bubble.periodStillOpen')}</span>
          <button type="button" class="btn btn--sm btn--secondary" data-action="cycle-bubble-end-period">${t('health.cycle.today.endPeriod')}</button>
        </div>`);
    }
    const line2Text = prediction.daysUntilNext === 0
      ? t('health.cycle.bubble.periodToday')
      : t('health.cycle.bubble.periodOverdue', { count: Math.abs(prediction.daysUntilNext) });
    if (!canEdit) return cycleBubbleShell(line1, html`<p class="cycle-bubble__line2">${line2Text}</p>`);
    return cycleBubbleShell(line1, html`
      <div class="cycle-bubble__line2 cycle-bubble__line2--row">
        <span>${line2Text}</span>
        <button type="button" class="btn btn--sm btn--primary" data-action="cycle-bubble-start-period">${t('health.cycle.today.startPeriod')}</button>
      </div>`);
  }

  // Prioritaet 2 (v2, Nutzer-Feedback): heute der laut Historie staerkste
  // Schmerztag - VOR der generischen "heute wahrscheinlich"-Zeile (Prioritaet
  // 3), weil ein konkreter Schmerz-Spitzentag mehr Handlungswert traegt als
  // eine blosse Symptom-Liste. peakPainDay() rechnet rein aus der Historie
  // (siehe dort); der Vergleich gegen den AKTUELLEN Zyklustag passiert hier.
  // Musterformulierung ("laut deinem Muster"/"oft"), bewusst keine Prognose
  // ("du wirst") und keine Ratschlagszeile - dieselbe Zurueckhaltung wie die
  // uebrigen Bubble-Zeilen. Tippen oeffnet, wie Prioritaet 3, das heutige
  // Tages-Log (derselbe data-action, keine zweite Logging-Route).
  const peakPain = peakPainDay(cycle.logs, cycle.periods, settings);
  if (peakPain && peakPain.cycleDay === prediction.cycleDay) {
    const symptomLabel = t(symptomType(peakPain.symptomKey)!.labelKey);
    const text = t('health.cycle.bubble.peakPainDay', { symptom: symptomLabel });
    if (!canEdit) return cycleBubbleShell(line1, html`<p class="cycle-bubble__line2">${text}</p>`);
    return cycleBubbleShell(line1, html`
      <button type="button" class="cycle-bubble__line2 cycle-bubble__line2--action" data-action="cycle-bubble-log-today">
        <span>${text}</span>
        <i data-lucide="chevron-right" aria-hidden="true"></i>
      </button>`);
  }

  // Die verbleibenden Prioritaeten brauchen dieselbe Symptom-Wahrscheinlichkeit
  // ueber ALLE SYMPTOM_TYPES (nicht nur das im Trends-Bereich gewaehlte) - EIN
  // Durchlauf fuer diesen Render, nicht pro Fall neu. predictSymptomLikelihood()
  // rekonstruiert die Zyklen aus Perioden/Logs bei JEDEM Aufruf (siehe
  // symptomCyclePattern()/reconstructCycles() in health-cycle/); 20 Aufrufe
  // pro Render sind bei den ueblichen Datenmengen (Dutzende Perioden, Hunderte
  // Tages-Logs) unkritisch, aber unnoetig oefter als einmal wiederholt -
  // dasselbe Muster wie pmsWindow() dort, das ebenfalls ueber alle Symptome
  // iteriert.
  const likelihoods = SYMPTOM_TYPES.map((s) => ({
    symptom: s,
    result: predictSymptomLikelihood(cycle.logs, cycle.periods, settings, s.value, today),
  }));

  // Prioritaet 3: heute wahrscheinliche Symptome (bis zu drei, in SYMPTOM_TYPES-
  // Reihenfolge - keine weitere Gewichtung noetig).
  const likelyToday = likelihoods.filter((l) => l.result.isLikelyToday).slice(0, 3);
  if (likelyToday.length) {
    const names = likelyToday.map((l) => t(l.symptom.labelKey)).join(', ');
    const text = t('health.cycle.bubble.likelySymptomsToday', { symptoms: names });
    if (!canEdit) return cycleBubbleShell(line1, html`<p class="cycle-bubble__line2">${text}</p>`);
    return cycleBubbleShell(line1, html`
      <button type="button" class="cycle-bubble__line2 cycle-bubble__line2--action" data-action="cycle-bubble-log-today">
        <span>${text}</span>
        <i data-lucide="chevron-right" aria-hidden="true"></i>
      </button>`);
  }

  // Prioritaet 4: PMS-Fenster - enthaelt "heute" oder beginnt innerhalb
  // der naechsten drei Tage. `pms` kommt als Parameter (s.o.), kein
  // eigener pmsWindow()-Aufruf hier mehr.
  if (pms) {
    const startsWithinDays = daysBetween(today, pms.start);
    const containsToday = today >= pms.start && today <= pms.end;
    if (containsToday || (startsWithinDays >= 0 && startsWithinDays <= 3)) {
      const weekday = t(CYCLE_WEEKDAY_LABEL_KEYS[weekdayIndex(pms.start)]);
      return cycleBubbleShell(line1, html`<p class="cycle-bubble__line2">${t('health.cycle.bubble.pmsWindow', { weekday })}</p>`);
    }
  }

  // Prioritaet 5: naechstes wahrscheinliches Symptom - ueber alle Symptome
  // hinweg das fruehste `nextLikelyDate` innerhalb der naechsten 7 Tage.
  const upcoming = likelihoods
    .filter((l) => l.result.nextLikelyDate && daysBetween(today, l.result.nextLikelyDate) >= 0 && daysBetween(today, l.result.nextLikelyDate) <= 7)
    .sort((a, b) => (a.result.nextLikelyDate! < b.result.nextLikelyDate! ? -1 : 1))[0];
  if (upcoming) {
    const weekday = t(CYCLE_WEEKDAY_LABEL_KEYS[weekdayIndex(upcoming.result.nextLikelyDate)]);
    const symptom = t(upcoming.symptom.labelKey);
    return cycleBubbleShell(line1, html`<p class="cycle-bubble__line2">${t('health.cycle.bubble.upcomingSymptom', { weekday, symptom })}</p>`);
  }

  // Prioritaet 6: fruchtbares Fenster (nur wenn ueberhaupt verfolgt - die
  // Verhuetungs-Einstellung (contraception) schaltet trackFertility unter
  // hormoneller Verhuetung bereits ab).
  if (!withRing && prediction.trackFertility && prediction.fertileStart && today >= prediction.fertileStart && today <= prediction.fertileEnd!) {
    const key = prediction.ovulationConfirmed ? 'health.cycle.bubble.fertileConfirmed' : 'health.cycle.bubble.fertile';
    return cycleBubbleShell(line1, html`<p class="cycle-bubble__line2">${t(key, { date: dateText(prediction.fertileEnd) })}</p>`);
  }

  // Prioritaet 7: nichts Passendes - NIE eine Fuellphrase, nur Zeile 1. Neben
  // dem Ring traegt Zeile 1 nichts Neues: dann keine Blase.
  if (withRing) return nothing;
  return cycleBubbleShell(line1, nothing);
}

// --------------------------------------------------------
// Hero: Schwangerschaft (Vorhersage pausiert)
// --------------------------------------------------------

/** @param {boolean} canEdit Der Einstellungsknopf ist der einzige Schreibweg hier (#1265). */
export function cyclePregnancyMarkup(prediction: CyclePrediction, canEdit: boolean) {
  const p = (prediction.pregnancy || {}) as CyclePregnancyValues;
  const pct = Math.round((p.progress || 0) * 100);

  let detail;
  if (p.hasDue) {
    const weekLine = cyclePregnancyWeekText(p);
    const countdown = p.overdue
      ? t('health.cycle.pregnancy.overdue', { days: Math.abs(p.daysUntilDue) })
      : t('health.cycle.pregnancy.countdown', { days: p.daysUntilDue });
    detail = html`
      <div class="cycle-preg__week">${weekLine}</div>
      <div class="cycle-preg__meta">
        <span class="cycle-preg__badge">${t('health.cycle.pregnancy.trimester', { n: p.trimester })}</span>
        <span class="cycle-preg__countdown">${countdown}</span>
      </div>
      <div class="cycle-preg__bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${t('health.cycle.pregnancy.progressLabel')}">
        <span class="cycle-preg__bar-fill" style="--cycle-fill:${(pct / 100).toFixed(4)}"></span>
      </div>
      <div class="cycle-preg__due">${t('health.cycle.pregnancy.dueDate', { date: dateText(p.dueDate) })}</div>`;
  } else {
    detail = html`<p class="cycle-preg__nodate">${t('health.cycle.pregnancy.noDate')}</p>`;
  }

  return html`
    <div class="cycle-preg">
      <div class="cycle-preg__icon" aria-hidden="true"><i data-lucide="baby"></i></div>
      <div class="cycle-preg__body">
        <span class="cycle-preg__title">${t('health.cycle.pregnancy.title')}</span>
        ${detail}
        <p class="cycle-preg__paused">${t('health.cycle.pregnancy.paused')}</p>
        ${canEdit ? html`<button class="btn btn--ghost btn--sm cycle-preg__edit" data-action="cycle-settings"><i data-lucide="settings-2" aria-hidden="true"></i>${t('health.cycle.settings.open')}</button>` : nothing}
      </div>
    </div>`;
}

// --------------------------------------------------------
// Hero: Zyklus-Ring (SVG-Donut mit Phasen-Bögen + Markern)
// --------------------------------------------------------

function cyclePolar(cx: number, cy: number, r: number, frac: number) {
  const a = (frac * 360 - 90) * (Math.PI / 180);
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

export function cycleRingMarkup(prediction: CyclePrediction) {
  const ring = cycleRing(prediction as Parameters<typeof cycleRing>[0]) as CycleRingShape;
  const CX = 110, CY = 110, R = 86, SW = 20;
  const C = 2 * Math.PI * R;

  const arcs = ring.segments.map((s) => {
    const len = Math.max(0, (s.end - s.start)) * C;
    if (len <= 0.01) return nothing;
    const color = CYCLE_PHASE_COLOR[s.phase] || 'var(--module-health)';
    return svg`<circle cx="${CX}" cy="${CY}" r="${R}" fill="none" stroke="${color}" stroke-width="${SW}"
      stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-s.start * C).toFixed(2)}"
      transform="rotate(-90 ${CX} ${CY})" />`;
  });

  const markers: TemplateResult[] = [];
  if (ring.ovulationFrac != null) {
    const [ox, oy] = cyclePolar(CX, CY, R, ring.ovulationFrac);
    // Bestätigt (Temperaturanstieg, Phase 3) bekommt einen zusätzlichen
    // Aussenring - derselbe Punkt, ein sichtbar anderer Zustand, keine zweite
    // Farbe (die bliebe ohne Legende unerklärt).
    if (ring.ovulationConfirmed) {
      markers.push(svg`<circle cx="${ox.toFixed(1)}" cy="${oy.toFixed(1)}" r="8" fill="none" stroke="var(--cycle-ovulation)" stroke-width="2" />`);
    }
    markers.push(svg`<circle cx="${ox.toFixed(1)}" cy="${oy.toFixed(1)}" r="5.5" fill="var(--cycle-ovulation)" stroke="var(--color-surface)" stroke-width="2.5" />`);
  }
  const [tx, ty] = cyclePolar(CX, CY, R, ring.currentFrac);
  markers.push(svg`<circle class="cycle-ring__now" cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="7.5" fill="var(--module-health)" stroke="var(--color-surface)" stroke-width="3" />`);

  // "Day N"-Sprechblase (Flo-Vorbild): sitzt am „jetzt"-Marker, aber ausserhalb
  // des Rings, statt die Tageszahl in der ohnehin engen Ringmitte unterzubringen.
  // Eine kurze Konnektorlinie verbindet Marker und Sprechblase, exakt am selben
  // Winkel (cyclePolar mit grösserem Radius) - keine zweite, unabhängige Position.
  const [lx, ly] = cyclePolar(CX, CY, R + SW / 2 + 3, ring.currentFrac);
  const [bx, by] = cyclePolar(CX, CY, R + SW / 2 + 19, ring.currentFrac);
  markers.push(svg`<line class="cycle-ring__connector" x1="${lx.toFixed(1)}" y1="${ly.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="var(--color-border)" stroke-width="1.5" />`);
  const badgeLeftPct = (bx / 220 * 100).toFixed(2);
  const badgeTopPct = (by / 220 * 100).toFixed(2);

  const phaseLabel = t(CYCLE_PHASE_LABEL_KEYS[prediction.phase] || CYCLE_PHASE_LABEL_KEYS[PHASE.FOLLICULAR]);
  const ringAria = `${phaseLabel} · ${t('health.cycle.ring.cycleDay', { day: prediction.cycleDay })} ${t('health.cycle.ring.of', { total: ring.total })}`;

  return html`
    <div class="cycle-ring" data-phase="${prediction.phase}">
      <svg class="cycle-ring__svg" viewBox="0 0 220 220" role="img" aria-label="${ringAria}">
        <circle class="cycle-ring__track" cx="${CX}" cy="${CY}" r="${R}" fill="none" stroke-width="${SW}" />
        ${arcs}
        ${markers}
      </svg>
      <div class="cycle-ring__daybadge" style="left:${badgeLeftPct}%; top:${badgeTopPct}%" aria-hidden="true">
        <span class="cycle-ring__daybadge-label">${t('health.cycle.ring.dayBadge', { day: prediction.cycleDay })}</span>
      </div>
      <div class="cycle-ring__center">
        <span class="cycle-ring__phase">${phaseLabel}</span>
        <span class="cycle-ring__status">${`${t('health.cycle.status.nextPeriod')}: ${cycleCountdownText(prediction)}`}</span>
      </div>
    </div>`;
}

/**
 * Kompakte Legende zum Ring - nur die drei Farben, die der Ring tatsaechlich
 * zeigt (Periode immer, fruchtbares Fenster/Eisprung nur bei aktivierter
 * Fruchtbarkeitsverfolgung, siehe cycleRing()). Bewusst NICHT die volle
 * Kalender-Legende (die auch "vorhergesagt"/"heute" fuehrt, was auf dem Ring
 * keine eigene Farbe hat) - dieselbe .cycle-legend-Komponente, aber eine
 * eigene, kleinere Auswahl. Der Ring-Mittelpunkt nennt die AKTUELLE Phase
 * schon als Text; diese Legende erklaert die uebrigen Bogenfarben, die sonst
 * nur ueber die Farbe selbst zu unterscheiden waeren.
 */
export function cycleRingLegendMarkup(prediction: CyclePrediction) {
  const items = [{ cls: 'is-menstruation', key: 'health.cycle.legend.period' }];
  if (prediction.trackFertility) {
    items.push(
      { cls: 'is-fertile', key: 'health.cycle.legend.fertile' },
      { cls: 'is-ovulation', key: 'health.cycle.legend.ovulation' },
    );
  }
  return html`<div class="cycle-legend cycle-ring__legend">${items.map((i) => html`
    <span class="cycle-legend__item"><span class="cycle-legend__swatch ${i.cls}"></span>${t(i.key)}</span>`)}</div>`;
}

export function cycleCountdownText(prediction: CyclePrediction) {
  const d = prediction.daysUntilNext;
  if (d === 0) return t('health.cycle.status.today');
  if (d < 0) return t('health.cycle.status.overdue', { count: Math.abs(d) });
  return t('health.cycle.status.inDays', { count: d });
}

// --------------------------------------------------------
// Vorhersage-Statistik (Karten)
// --------------------------------------------------------

function cycleStatCardMarkup({ icon, labelKey, value, sub }: { icon: string; labelKey: string; value: string; sub?: string }) {
  return html`
    <div class="metric-card cycle-stat">
      <span class="metric-card__label cycle-stat__head"><i data-lucide="${icon}" aria-hidden="true"></i>${t(labelKey)}</span>
      <span class="metric-card__value cycle-stat__value">${value}</span>
      ${sub ? html`<span class="metric-card__note cycle-stat__sub">${sub}</span>` : nothing}
    </div>`;
}

export function cycleStatsMarkup(prediction: CyclePrediction) {
  const stats = prediction.stats;
  const tiles: TemplateResult[] = [];

  // Nächste Periode: nur das Datum — der Countdown steht bereits im Ring-Zentrum,
  // die Karte würde ihn sonst dublieren (Critique).
  //
  // Perimenopause: mit gesetztem Modus UND einer Spanne (nextStartRange,
  // siehe predictCycle()-Dokblock) zeigt die Kachel die Spanne statt des
  // einzelnen Mittelwert-Datums, mit dem Mittelwert als Unterzeile - der
  // Ring-Mittelpunkt (cycleCountdownText()) bleibt bewusst bei EINER Zahl
  // (nextStart/daysUntilNext), weil ein Countdown auf eine Spanne dort keinen
  // sinnvollen einzelnen Text ergäbe.
  //
  // EIN WERT, EINE STELLE (R24, Critique G5 P3-4): der Ring sagte „Nächste
  // Periode: in 22 Tagen", die Kachel daneben „Nächste Periode 19.11." - zwei
  // Antworten auf dieselbe Frage nebeneinander. Die Kachel steht nur noch,
  // wenn sie etwas sagt, das der Ring nicht kann: die Spanne der Perimenopause.
  const perimenopauseRange = (prediction.perimenopause && prediction.nextStartRange) ? prediction.nextStartRange : null;
  if (perimenopauseRange) {
    tiles.push(cycleStatCardMarkup({
      icon: 'calendar-heart',
      labelKey: 'health.cycle.status.nextPeriod',
      value: dateRangeText(perimenopauseRange.min, perimenopauseRange.max),
      sub: t('health.cycle.status.nextPeriodRangeSub', { date: dateText(prediction.nextStart) }),
    }));
  }

  if (prediction.trackFertility) {
    // Bestätigt (Phase 3, Temperaturanstieg) vs. vorhergesagt (Kalendermethode) -
    // derselbe Unterschied, den predictCycle()/cycleRing() schon tragen, hier nur
    // sichtbar gemacht.
    const ovulationLabel = prediction.ovulationConfirmed
      ? t('health.cycle.status.ovulationConfirmed')
      : t('health.cycle.status.ovulation');
    tiles.push(cycleStatCardMarkup({
      icon: 'sparkles',
      labelKey: 'health.cycle.status.fertileWindow',
      value: dateRangeText(prediction.fertileStart, prediction.fertileEnd),
      sub: `${ovulationLabel}: ${dateText(prediction.ovulationDate)}`,
    }));
  } else if (prediction.fertilitySuppressed === 'contraception') {
    // Ohne die fruchtbares-Fenster-Kachel bliebe die Kachel-Luecke
    // unerklaert (saehe wie ein Fehler statt einer bewussten Abschaltung aus) -
    // ein ruhiger Hinweis statt stillschweigendem Verschwinden.
    tiles.push(html`
      <div class="metric-card cycle-stat cycle-stat--note">
        <i data-lucide="info" aria-hidden="true"></i>
        <span>${t('health.cycle.status.fertilitySuppressedNote')}</span>
      </div>`);
  }

  // Regelmäßigkeit (Phase 4d): vorher nur sichtbar, wenn Fruchtbarkeit NICHT
  // verfolgt wird (prediction.trackFertility ? fertileWindow : regularity) -
  // mit Fruchtbarkeitsverfolgung an, dem Standard, war diese Kachel bisher
  // nirgends zu sehen. Jetzt immer da, unabhängig von trackFertility.
  const variationValue = stats.variation != null
    // A-4: `count` zusaetzlich zu `value` uebergeben, sonst waehlt t() nie die
    // `_one`-Variante ("1 Tage" statt "1 Tag") - value ist der fertig
    // formatierte Anzeigetext, count die rohe Zahl fuer die Pluralwahl.
    ? t('health.cycle.unit.days', { value: fmtNum(stats.variation), count: stats.variation })
    : t('health.cycle.status.notEnoughData');
  const regularitySub = stats.regular === null ? '' : t(stats.regular ? 'health.cycle.status.regular' : 'health.cycle.status.irregular');
  tiles.push(cycleStatCardMarkup({ icon: 'activity', labelKey: 'health.cycle.status.cycleVariation', value: variationValue, sub: regularitySub }));

  // Ø Zyklus + Ø Periode teilen sich EINE volle-Breite-Kachel statt zweier fast
  // identischer Tiles — bricht die „identical card grid"-Wiederholung auf.
  // Der Typisch/Untypisch-Badge (Phase 4d, allgemein üblicher Bereich statt
  // des SELBSTBEZÜGLICHEN Regelmäßigkeits-Werts oben) erscheint nur bei einer
  // echten Basis (Historie oder manuelle Einstellung) - bei einem reinen
  // Default-Wert (source: 'default'/'insufficient_history') wäre "Typisch"
  // eine unbelegte Aussage über einen Platzhalter, keine echte Einschätzung.
  const hasRealCycleBasis = stats.source === 'history' || stats.source === 'settings';
  const typical = isTypicalCycleLength(stats.avgCycle);
  const typicalBadge = hasRealCycleBasis
    ? html`<span class="cycle-stat__badge ${typical ? 'cycle-stat__badge--typical' : 'cycle-stat__badge--atypical'}">${t(typical ? 'health.cycle.trends.typical' : 'health.cycle.trends.atypical')}</span>`
    : nothing;
  const sourceText = cycleStatsSourceText(stats);
  tiles.push(html`
    <div class="metric-card cycle-stat cycle-stat--dual">
      <div class="cycle-stat__pair-row">
        <div class="cycle-stat__pair-item">
          <span class="metric-card__label cycle-stat__head"><i data-lucide="repeat" aria-hidden="true"></i>${t('health.cycle.status.avgCycle')}</span>
          <span class="metric-card__value cycle-stat__value">${t('health.cycle.unit.days', { value: fmtNum(stats.avgCycle), count: stats.avgCycle })}${typicalBadge}</span>
        </div>
        <div class="cycle-stat__pair-item">
          <span class="metric-card__label cycle-stat__head"><i data-lucide="droplet" aria-hidden="true"></i>${t('health.cycle.status.avgPeriod')}</span>
          <span class="metric-card__value cycle-stat__value">${t('health.cycle.unit.days', { value: fmtNum(stats.avgPeriod), count: stats.avgPeriod })}</span>
        </div>
      </div>
      ${sourceText ? html`<span class="metric-card__note cycle-stat__sub">${sourceText}</span>` : nothing}
    </div>`);

  // DIE KACHELN SIND KENNZAHLKARTEN (R23, D12): .metric-card aus panel.css -
  // Wertstufe, Label und Notiz wie in jeder anderen Kachel, die Stufe aus der
  // Breite der Reihe (health.css `.cycle-stats` ist ihr Container) statt 14px fett.
  return html`<div class="cycle-stats">${tiles}</div>`;
}

// Erklärt, worauf Ø Zyklus/Periode gerade beruhen — sonst nicht von der UI
// unterscheidbar, ob ein Wert aus echter Historie stammt oder (zufällig
// identisch mit dem Default) nur die Kaltstart-Annahme ist.
function cycleStatsSourceText(stats: CycleStatsValues) {
  if (stats.source === 'settings') return '';
  if (stats.source === 'history') {
    // A-5: "Basierend auf DEINEN letzten N Perioden" ist in der Fremdansicht
    // (isOwnCycleView() === false) falsch adressiert - die Person-neutrale
    // Variante sagt dasselbe ohne die zweite Person anzusprechen.
    return t(isOwnCycleView() ? 'health.cycle.stats.source.history' : 'health.cycle.stats.source.historyOther', { count: stats.count });
  }
  if (stats.source === 'insufficient_history') {
    const gapsSoFar = Math.max(0, stats.count - 1);
    const remaining = Math.max(1, MIN_HISTORY_GAPS - gapsSoFar);
    return t('health.cycle.stats.source.insufficientHistory', { count: remaining });
  }
  return t('health.cycle.stats.source.default');
}
