/**
 * The cycle calendar and its legend.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t, getLocale } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { parseLocalDateKey, todayKey } from '/shared/date.ts';
import { FLOW_LEVELS, flowLevel, symptomType, PHASE, normalizeSymptomEntries } from '/shared/health-cycle/vocabulary.ts';
import { buildCycleCalendar } from '/shared/health-cycle/calendar.ts';
import { predictSymptomLikelihood } from '/shared/health-cycle/symptoms.ts';
import { CYCLE_WEEKDAY_LABEL_KEYS, cycle, currentCycleReader, cycleSettings } from './cycle-model.ts';
import type { CycleCalendarCell, CyclePmsWindow } from './cycle-model.ts';
import { symptomLikelihoodMarkup } from './cycle-trends.ts';

// --------------------------------------------------------
// Monatskalender
// --------------------------------------------------------

function cycleMonthLabel(anchorKey: string) {
  const d = parseLocalDateKey(`${anchorKey.slice(0, 7)}-01`);
  try {
    return new Intl.DateTimeFormat(getLocale(), { calendar: 'gregory', month: 'long', year: 'numeric' }).format(d);
  } catch {
    return anchorKey.slice(0, 7);
  }
}

/**
 * Der Name einer Tageszelle fuer den Screenreader: das Datum UND was die Zelle
 * zeigt (Critique R17). Bis hierher nannte das Label nur das Datum; Periode,
 * Vorhersage, fruchtbares Fenster, Eisprung, Eintrag und "heute" standen allein
 * als Klassen an der Zelle, also als Farbe - wer den Kalender hoert statt
 * sieht, bekam 35 Daten und keinen einzigen Zustand.
 *
 * DIE WORTE SIND DIE DER LEGENDE. Jeder Zustand, den die Zelle als Klasse oder
 * Marker traegt, wird mit genau dem Text genannt, mit dem die Legende daneben
 * ihn erklaert - eine zweite Wortwahl waere eine zweite Legende. Die
 * Reihenfolge folgt dem Gewicht: heute, Phase (samt "vorhergesagt"),
 * Blutungsstaerke, Eintrag, dann die Zusatzmarker.
 *
 * Nur fuer die EIGENE Ansicht gebaut (die fremde ist `aria-hidden`, siehe
 * unten) - der Intimitaets-Marker steht deshalb hier nicht hinter einer
 * zweiten Sperre, sondern kommt schon own-gated herein.
 *
 * @param {object} c       Zelle aus buildCycleCalendar()
 * @param {object} marks   Zusatzmarker dieser Zelle: `symptom` ('tracked' |
 *                         'predicted' | null), `pms`, `intimacy`
 */
export function cycleDayLabel(c: CycleCalendarCell, { symptom = null, pms = false, intimacy = false }: { symptom?: string | null; pms?: boolean; intimacy?: boolean } = {}) {
  // DIE SICHTBARE ZIFFER ZUERST (R20, WCAG 2.5.3 Label in Name): die Zelle
  // zeigt „1", ihr Name begann mit „01.10.2026" - wer per Sprache „1"
  // ansagt, traf nichts. Danach das volle Datum, wie bisher.
  const parts = [String(Number(String(c.dateKey).slice(8, 10))), dateText(c.dateKey)];
  if (c.isToday) parts.push(t('health.cycle.legend.today'));
  if (c.phase === PHASE.MENSTRUATION) parts.push(t('health.cycle.legend.period'));
  else if (c.phase === PHASE.FERTILE) parts.push(t('health.cycle.legend.fertile'));
  else if (c.phase === PHASE.OVULATION) {
    parts.push(t(c.confirmed ? 'health.cycle.status.ovulationConfirmed' : 'health.cycle.legend.ovulation'));
  }
  if (c.phase && c.predicted) parts.push(t('health.cycle.legend.predicted'));
  const flow = c.flow ? flowLevel(c.flow) : null;
  if (flow) parts.push(`${t('health.cycle.flow.label')}: ${t(flow.labelKey)}`);
  if (c.hasLog) parts.push(t('health.cycle.legend.logged'));
  if (symptom) {
    // Die Legende nennt das Overlay ohne das Symptom, weil der gewaehlte Chip
    // daneben steht; ein Label steht allein und nennt es deshalb mit.
    const name = symptomType(cycle.likelihoodSymptom);
    const state = t(symptom === 'tracked' ? 'health.cycle.trends.symptomTracked' : 'health.cycle.trends.symptomPredicted');
    parts.push(name ? `${t(name.labelKey)}: ${state}` : state);
  }
  if (pms) parts.push(t('health.cycle.legend.pms'));
  if (intimacy) parts.push(t('health.cycle.intimacy.label'));
  return parts.join(', ');
}

/**
 * @param {boolean} own     Sieht diese Person ihre EIGENEN Daten? Steuert das
 *                          Lesbare (Intimitaets-Marker, PMS-Schattierung).
 * @param {boolean} canEdit Darf sie hier schreiben? Steuert allein, ob eine
 *                          Tageszelle ein Knopf ist - bei `health: read` bleibt
 *                          der Kalender vollstaendig stehen, nur antippbar ist
 *                          er nicht mehr (#1265). Dieselbe Form, die eine
 *                          fremde Ansicht schon immer bekommt.
 */
export function cycleCalendarMarkup(own: boolean, pms: CyclePmsWindow | null, canEdit = own, reader = currentCycleReader()) {
  const cal = buildCycleCalendar(cycle.anchor, {
    periods: cycle.periods, logs: cycle.logs, settings: cycleSettings(), weekStartsOn: 1,
  });

  // Symptom-Wahrscheinlichkeits-Overlay (Phase 4e): nur Zusatzmarker auf
  // DEMSELBEN Monatskalender, keine zweite Kalenderflaeche - "getrackt"
  // (Symptom an diesem Tag tatsaechlich geloggt) vs. "wahrscheinlich"
  // (Zyklustag-Muster, aber nicht geloggt), derselbe Voll-/Umriss-Kontrast
  // wie geloggte vs. vorhergesagte Periode.
  let trackedDates = null;
  let predictedDates = null;
  if (cycle.likelihoodSymptom) {
    const settings = cycleSettings();
    trackedDates = new Set(
      (cycle.logs || [])
        .filter((l) => normalizeSymptomEntries(l.symptoms as Array<{ key: string; intensity?: number }>).some((e) => e.key === cycle.likelihoodSymptom))
        .map((l) => String(l.log_date).slice(0, 10)),
    );
    predictedDates = new Set(predictSymptomLikelihood(cycle.logs, cycle.periods, settings, cycle.likelihoodSymptom, todayKey(), reader).likelyDates);
  }

  // Intimitäts-Marker NUR in der eigenen Ansicht - das Feld kommt bei
  // einer fremden Person serverseitig ohnehin nicht mit (siehe docs/SPEC.md,
  // "Owner-only axis"), das Set bleibt hier aber zusätzlich
  // durch `own` geschützt, statt sich allein auf das leere Feld zu verlassen.
  const intimacyDates = own
    ? new Set((cycle.logs || []).filter((l) => l.intimacy).map((l) => String(l.log_date).slice(0, 10)))
    : null;

  // PMS-Fenster aus dem Symptom-Muster (Util bereits vorhanden/getestet).
  // Fensterlogik siehe pmsWindow()-Dokblock (health-cycle/) - reine
  // Musterableitung, nie diagnostisch. Shading NUR auf Zellen ohne eigene
  // Phase (Menstruation/fruchtbar/Eisprung behalten ihre Farbe) - eine
  // Unterlegung unter einer bereits getönten Phasenfläche würde entweder die
  // Phasenfarbe verwaschen oder unsichtbar bleiben; ein unphasierter Tag hat
  // dagegen nichts, das die Musterfarbe verdecken könnte.
  //
  // `pms` kommt als Parameter aus renderCycleShell()
  // (dort own-gated berechnet, EINMAL statt zweimal, siehe dortiger
  // Dokblock) - in einer fremden Ansicht ist `pms` deshalb immer `null` und
  // `inPmsWindow` faellt auf `() => false` zurueck. Damit shaded/erklaert
  // die Fremdansicht kein PMS-Muster, dessen Opt-out (show_pms) und
  // luteal_length der beobachtenden Person gar nicht zustehen - dieselbe
  // Konsens-Gate wie beim Intimitäts-Marker oben (own-gated), nur schon eine
  // Ebene frueher (Berechnung statt nur Anzeige).
  const inPmsWindow: (dateKey: string) => boolean = pms ? (dateKey) => dateKey >= pms.start && dateKey <= pms.end : () => false;

  const weekdays = CYCLE_WEEKDAY_LABEL_KEYS
    .map((k) => html`<span class="cycle-cal__wd">${t(k)}</span>`);

  let hasConfirmedOvulation = false;
  let pmsVisibleInMonth = false;
  // DIE LEGENDE ERKLAERT NUR, WAS DER MONAT ZEIGT (R23 S10 distill, Critique
  // G5 P3 "Zyklus drei Legenden"). Bestaetigter Eisprung und PMS folgten der
  // Regel schon; jetzt alle Eintraege. Ein Monat ohne Vorhersage traegt keine
  // "Vorhergesagt"-Zeile, einer ohne Blutung keine Skala der Staerken.
  const seen = new Set();

  const cells = (cal.weeks.flat() as CycleCalendarCell[]).map((c) => {
    if (c.inMonth) {
      if (c.isToday) seen.add('today');
      if (c.hasLog) seen.add('logged');
      if (c.flow) seen.add(`flow:${c.flow}`);
      if (c.phase === PHASE.MENSTRUATION) seen.add(c.predicted ? 'predicted' : 'period');
      if (c.phase === PHASE.FERTILE) seen.add('fertile');
      if (c.phase === PHASE.OVULATION && !c.confirmed) seen.add('ovulation');
      if (intimacyDates?.has(c.dateKey)) seen.add('intimacy');
    }
    const cls = ['cycle-cal__day'];
    if (!c.inMonth) cls.push('is-out');
    if (c.isToday) cls.push('is-today');
    if (c.phase) cls.push(`is-${c.phase}`);
    if (c.predicted) cls.push('is-predicted');
    // T2: ein per BBT bestätigtes Fenster (Eisprung + fruchtbare Tage des
    // AKTUELLEN Zyklus) ist ein MESSWERT, keine Vorhersage mehr - dieselbe
    // Voll-/Umriss-Unterscheidung, die der Ring dafür schon nutzt (siehe
    // cycleRingMarkup(): ein zusätzlicher Aussenring am bestätigten Punkt,
    // keine zweite Farbe). `confirmed` und `predicted` schließen sich laut
    // buildCycleCalendar() gegenseitig aus.
    if (c.confirmed) { cls.push('is-confirmed'); hasConfirmedOvulation = true; }
    if (c.hasLog) cls.push('has-log');
    const symptomMark = trackedDates?.has(c.dateKey) ? 'tracked' : predictedDates?.has(c.dateKey) ? 'predicted' : null;
    if (symptomMark) cls.push(`is-symptom-${symptomMark}`);
    const pmsMark = !c.phase && inPmsWindow(c.dateKey);
    if (pmsMark) {
      cls.push('is-pms');
      if (c.inMonth) pmsVisibleInMonth = true;
    }
    const intimacyMark = Boolean(intimacyDates?.has(c.dateKey));
    // Drei Faelle, nicht zwei. `aria-hidden` gehoert der FREMDEN Ansicht, wo
    // der Kalender ohnehin nur Umriss ist. Die eigene Ansicht eines
    // Nur-lesen-Mitglieds (seit #1265 P2: own, aber kein Schreibrecht) behaelt
    // ihr Label - die Sperre nimmt die Handlung, nicht die Auskunft.
    // Ohne diese Stufe waere der eigene Kalender fuer einen Screenreader stumm,
    // obwohl die Person ihre eigenen Daten sehen darf.
    // Das Label nennt Datum UND Zustand (cycleDayLabel()), in beiden Zweigen
    // dasselbe: was die Zelle zeigt, haengt nicht am Schreibrecht.
    const label = canEdit || own
      ? cycleDayLabel(c, { symptom: symptomMark, pms: pmsMark, intimacy: intimacyMark })
      : '';
    const heart = intimacyMark
      ? html`<i data-lucide="heart" class="cycle-cal__intimacy-icon icon-sm" aria-hidden="true"></i>`
      : nothing;
    // Die Zelle ist ein Knopf (Schreibrecht), ein Bild mit Label (eigene
    // Ansicht, nur lesen) oder verborgen (fremde Ansicht): drei Vorlagen, weil
    // lit-html keinen gebundenen Tagnamen kennt (LIT-BINDING).
    const flow = c.flow ? c.flow : nothing;
    if (canEdit) {
      return html`<button class="${cls.join(' ')}" data-flow=${flow} type="button" data-cycle-day="${c.dateKey}" aria-label="${label}">
      <span class="cycle-cal__num">${c.day}</span>
      ${heart}
      ${c.hasLog ? html`<span class="cycle-cal__dot" aria-hidden="true"></span>` : nothing}
    </button>`;
    }
    if (own) {
      return html`<div class="${cls.join(' ')}" data-flow=${flow} role="img" aria-label="${label}">
      <span class="cycle-cal__num">${c.day}</span>
      ${heart}
      ${c.hasLog ? html`<span class="cycle-cal__dot" aria-hidden="true"></span>` : nothing}
    </div>`;
    }
    return html`<div class="${cls.join(' ')}" data-flow=${flow} aria-hidden="true">
      <span class="cycle-cal__num">${c.day}</span>
      ${heart}
      ${c.hasLog ? html`<span class="cycle-cal__dot" aria-hidden="true"></span>` : nothing}
    </div>`;
  });

  return html`
    <section class="cycle-cal">
      <div class="cycle-cal__head">
        <h3 class="cycle-section__title u-section-title">${t('health.cycle.calendar.title')}</h3>
        <div class="cycle-cal__nav">
          <button class="btn btn--icon" data-cycle-month="-1" aria-label="${t('health.cycle.calendar.prevMonth')}"><i data-lucide="chevron-left" aria-hidden="true"></i></button>
          <span class="cycle-cal__month">${cycleMonthLabel(cycle.anchor)}</span>
          <button class="btn btn--icon" data-cycle-month="1" aria-label="${t('health.cycle.calendar.nextMonth')}"><i data-lucide="chevron-right" aria-hidden="true"></i></button>
        </div>
      </div>
      <!-- .cycle-cal__body ist reines CSS-Layout: ein breiter Container
           rendert Gitter+Rail zweispaltig (siehe @container cycle-cal in
           health.css), ein schmaler stapelt in DERSELBEN DOM-Reihenfolge
           (Gitter, dann Legende, dann Muster-Satz) - Lese-/Tab-Reihenfolge
           bleibt unveraendert, nur das Aussehen ist responsiv. -->
      <div class="cycle-cal__body">
        <div class="cycle-cal__main">
          <div class="cycle-cal__weekdays" aria-hidden="true">${weekdays}</div>
          <!-- Bewusst OHNE role=grid: die Rolle verlangt row/gridcell-Struktur und
               verspricht Pfeiltasten-Navigation, die es hier nicht gibt. Die Tage
               sind eigenstaendige Buttons mit Datums-Label. -->
          <div class="cycle-cal__grid">${cells}</div>
        </div>
        <div class="cycle-cal__rail">
          ${cycleLegendMarkup({ hasConfirmedOvulation, showPms: pmsVisibleInMonth, own, seen })}
          ${symptomLikelihoodMarkup(reader)}
        </div>
      </div>
    </section>`;
}

function cycleLegendMarkup({ hasConfirmedOvulation = false, showPms = false, own = false, seen = null }: { hasConfirmedOvulation?: boolean; showPms?: boolean; own?: boolean; seen?: Set<unknown> | null } = {}) {
  // `seen` (cycleCalendarMarkup): was der gerenderte Monat zeigt. Ohne die
  // Menge (alte Aufrufer, Tests) steht die volle Legende.
  const shows = (what: string | undefined) => !seen || seen.has(what);
  const items: Array<{ cls: string; key: string; what?: string }> = [
    // A-9/B-1: der einfache Log-Punkt (kein Flow-Wert) bekommt endlich einen
    // eigenen Legenden-Eintrag - er stand bisher unerklärt im Kalender.
    { cls: 'cycle-legend__swatch--dot', key: 'health.cycle.legend.logged', what: 'logged' },
    { cls: 'is-menstruation', key: 'health.cycle.legend.period', what: 'period' },
    { cls: 'is-menstruation is-predicted', key: 'health.cycle.legend.predicted', what: 'predicted' },
    { cls: 'is-fertile', key: 'health.cycle.legend.fertile', what: 'fertile' },
    // T2: die Standard-Eisprung-Zelle zeigt jetzt den Umriss der Kalender-
    // methode (Vorhersage) - der Vollton ist "bestätigt" vorbehalten (s.u.).
    { cls: 'is-ovulation is-predicted', key: 'health.cycle.legend.ovulation', what: 'ovulation' },
    { cls: 'is-today', key: 'health.cycle.legend.today', what: 'today' },
  ].filter((item) => shows(item.what));
  if (hasConfirmedOvulation) {
    // Nur eingeblendet, wenn der gerade gerenderte Monat tatsächlich eine
    // bestätigte Zelle zeigt - sonst erklärt die Legende einen Zustand, der
    // gar nicht zu sehen ist (dieselbe Regel wie beim Symptom-Overlay unten).
    items.push({ cls: 'is-ovulation is-confirmed', key: 'health.cycle.status.ovulationConfirmed' });
  }
  if (cycle.likelihoodSymptom) {
    items.push(
      { cls: 'is-symptom-tracked', key: 'health.cycle.trends.symptomTracked' },
      { cls: 'is-symptom-predicted', key: 'health.cycle.trends.symptomPredicted' },
    );
  }

  const rows = items.map((i) => html`
    <span class="cycle-legend__item"><span class="cycle-legend__swatch ${i.cls}"></span>${t(i.key)}</span>`);

  // Eigener Eintrag NUR in der eigenen Ansicht (siehe cycleCalendarMarkup()).
  const heartRow = own && shows('intimacy')
    ? html`<span class="cycle-legend__item"><i data-lucide="heart" class="cycle-legend__heart-icon icon-sm" aria-hidden="true"></i>${t('health.cycle.intimacy.label')}</span>`
    : nothing;

  // Eigene Zeile statt Legenden-Item, nur wenn ein Muster im
  // gerenderten Monat tatsächlich sichtbar ist (siehe pmsVisibleInMonth).
  const pmsRow = showPms
    ? html`<span class="cycle-legend__item"><span class="cycle-legend__swatch is-pms"></span>${t('health.cycle.legend.pms')}</span>`
    : nothing;

  // B-1: eine einzige kompakte Zeile für die 4-stufige Blutungsstärke-Skala,
  // statt vier weitere Legenden-Items - "Keep the legend from exploding".
  const flows = FLOW_LEVELS.filter((f) => shows(`flow:${f.value}`));
  const flowScale = flows.length ? html`
    <div class="cycle-legend__flow-row">
      <span class="cycle-legend__flow-label">${t('health.cycle.flow.label')}</span>
      ${flows.map((f) => html`
        <span class="cycle-legend__flow-step"><span class="cycle-legend__flow-dot" data-flow="${f.value}"></span>${t(f.labelKey)}</span>`)}
    </div>` : nothing;

  if (!rows.length && heartRow === nothing && pmsRow === nothing && flowScale === nothing) return nothing;
  return html`<div class="cycle-legend">${rows}${heartRow}${pmsRow}${flowScale}</div>`;
}
