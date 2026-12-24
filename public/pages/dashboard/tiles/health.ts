import { html, nothing } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { moduleAccess } from '/permissions.ts';
import { formatTime, t } from '/i18n.js';
import { relativeDateLabel } from '/utils/day-label.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { PHASE } from '/shared/health-cycle/vocabulary.ts';
import { predictCycle } from '/shared/health-cycle/prediction.ts';
import { NUTRIENTS, nutrientProgress } from '/utils/health-nutrition.ts';
import { fastingClockSwitchHtml, finishFasting, startFasting, fastingError, startFastingClock } from '/components/fasting-controls.ts';
import type { FastingAnchor, FastingSettings } from '/components/fasting-controls.ts';
import { refocusAfterRender } from '/components/modal.js';
import { TILE_GEOMETRY } from '/utils/dashboard-widgets.ts';
import { cardEmptyRowHtml } from '/utils/empty-state.ts';
import { TILE_PARTS, emptySpan, tileColumns, tileSpan } from '../tile-grid.ts';
import { emptyRouteAction, widgetEmpty, widgetHeader } from '../tile-parts.ts';
import { foreign } from '../markup.ts';
import { fmtDashNum } from './schedule.ts';

export interface HealthCaredFor {
  userId: number;
  displayName: string;
  openCount: number;
  nextDose?: { time?: string | null; name?: string | null } | null;
}

export interface HealthData {
  hasMeds?: boolean;
  dosesTotal?: number | string | null;
  dosesTaken?: number | string | null;
  dosesSkipped?: number | string | null;
  lowStockCount?: number | string | null;
  nextDose?: { time?: string | null; name: string } | null;
  caredFor?: HealthCaredFor[];
}

export function visibleCaredFor(health: HealthData | null | undefined, options?: { scope?: string }): HealthCaredFor[] {
  if (options?.scope === 'mine') return [];
  return (Array.isArray(health?.caredFor) ? health.caredFor : [])
    .filter((entry) => Number(entry?.openCount) > 0);
}

export function healthPersonRoute(userId: number | string): string {
  return `/health/meds?person=${encodeURIComponent(String(userId))}`;
}

export function formatNextDoseText(nextDose: { time?: string | null; name?: string | null } | null | undefined): string {
  if (!nextDose?.name) return '';
  return `${nextDose.time ? `${formatTime(nextDose.time)} ` : ''}${nextDose.name}`;
}

export interface CycleData {
  periods?: object[];
  settings?: object;
}

type CyclePhase = (typeof PHASE)[keyof typeof PHASE];

interface CyclePrediction {
  hasData: boolean;
  phase: CyclePhase;
  cycleDay: number;
  avgCycle: number;
  nextStart: string;
  daysUntilNext: number;
}

export interface FastingData {
  active?: FastingAnchor & { id: number, revision?: number };
  lastCompleted?: FastingAnchor;
  settings?: FastingSettings;
}

export interface NutritionData {
  target?: Record<string, number | null | undefined> | null;
  totals?: Record<string, number | null | undefined> | null;
  entryCount?: number | string | null;
}

// --------------------------------------------------------
// Gesundheit-Widget (heutige Medikamenten-Dosen)
// --------------------------------------------------------

function renderCareRows(caredFor: HealthCaredFor[]) {
  if (!caredFor.length) return nothing;
  return html`<div class="health-widget__care">${caredFor.map((entry) => {
    const route = healthPersonRoute(entry.userId);
    const nextText = formatNextDoseText(entry.nextDose);
    return html`<a class="health-widget__care-row" href=${safeUrl(route)} data-route=${route}>
      <span class="health-widget__care-name">${entry.displayName}</span>
      <span class="health-widget__care-count">${t('dashboard.metricDoses', { count: entry.openCount })}</span>
      ${nextText ? html`<span class="health-widget__care-next">${nextText}</span>` : nothing}
      <i data-lucide="chevron-right" class="icon-sm health-widget__care-chevron" aria-hidden="true"></i>
    </a>`;
  })}</div>`;
}

export function renderHealthWidget(health: HealthData | null | undefined, size = '2x1', options: { scope?: string } = {}) {
  const caredFor = visibleCaredFor(health, options);
  if (!health?.hasMeds && !caredFor.length) {
    return html`<div class="widget widget--health" ${emptySpan(size)}>
      ${widgetHeader('health', t('nav.health'), null, '/health')}
      ${widgetEmpty(t('dashboard.healthNoMeds'), emptyRouteAction('/health', t('common.add')), 'health')}
    </div>`;
  }

  const total = Number(health?.dosesTotal) || 0;
  const taken = Number(health?.dosesTaken) || 0;
  const lowStock = Number(health?.lowStockCount) || 0;
  const pct = total > 0 ? Math.max(0, Math.min(1, taken / total)) : 0;
  const allTaken = total > 0 && taken >= total;

  const lowChip = health?.hasMeds && lowStock > 0
    ? html`<div class="health-widget__refill"><i data-lucide="package" aria-hidden="true"></i><span>${t('dashboard.healthRefill', { count: lowStock })}</span></div>`
    : nothing;

  let main: TemplateResult | typeof nothing = nothing;
  if (health?.hasMeds) {
    if (total === 0) {
      main = html`<div class="health-widget__none">
        <i data-lucide="coffee" class="health-widget__none-icon" aria-hidden="true"></i>
        <span>${t('dashboard.healthNoDosesToday')}</span>
      </div>`;
    } else {
      const status = allTaken
        ? html`<div class="health-widget__status health-widget__status--done"><i data-lucide="check" aria-hidden="true"></i>${t('dashboard.healthAllTaken')}</div>`
        : health?.nextDose
          ? html`<div class="health-widget__next">
              <span class="health-widget__next-time">${health.nextDose.time}</span>
              <span class="health-widget__next-name">${health.nextDose.name}</span>
            </div>`
          : nothing;
      main = html`
        <div class="health-widget__progress">
          <div class="health-widget__bar" role="img" aria-label="${t('dashboard.healthDosesProgress', { taken, total })}">
            <div class="health-widget__bar-fill${allTaken ? ' health-widget__bar-fill--done' : ''}" style="--dose-scale:${pct}"></div>
          </div>
          <div class="health-widget__count"><strong>${taken}</strong>/${total}</div>
        </div>
        ${status}
      `;
    }
  }

  const careHeight = caredFor.length
    ? caredFor.length * TILE_PARTS.healthCareRow + (caredFor.length - 1) * TILE_PARTS.healthCareGap
    : 0;
  const ownHeight = health?.hasMeds
    ? (total === 0 ? TILE_PARTS.healthNone : TILE_PARTS.healthProgress + (allTaken || health?.nextDose ? TILE_PARTS.statusLine : 0))
      + (lowStock > 0 ? TILE_PARTS.statusChip : 0)
    : 0;
  const sectionGap = health?.hasMeds && caredFor.length ? TILE_PARTS.healthCareGap : 0;
  const span = tileSpan(() => ({
    body: TILE_PARTS.statusPad + ownHeight + sectionGap + careHeight,
  }), size);
  return html`<div class="widget widget--health" ${span}>
    ${widgetHeader('health', t('nav.health'), null, '/health')}
    <div class="widget__body">
      <div class="health-widget">${main}${lowChip}${renderCareRows(caredFor)}</div>
    </div>
  </div>`;
}

// --------------------------------------------------------
// Zyklus-Widget (owner-only, opt-in)
// --------------------------------------------------------
// Strikt privat: Die Vorhersage wird client-seitig aus den nutzer-eigenen
// /health/cycle/*-Endpunkten berechnet (siehe render()) und fließt NIE in den
// familienweiten /dashboard-Payload. Zeigt Phase + Zyklustag (Mini-Ring) und die
// nächste Periode als Countdown — die eine glanceable Zahl für den Alltag.

const CYCLE_WIDGET_PHASE_KEYS: Record<CyclePhase, string> = {
  [PHASE.MENSTRUATION]: 'health.cycle.phase.menstruation',
  [PHASE.FOLLICULAR]:   'health.cycle.phase.follicular',
  [PHASE.FERTILE]:      'health.cycle.phase.fertile',
  [PHASE.OVULATION]:    'health.cycle.phase.ovulation',
  [PHASE.LUTEAL]:       'health.cycle.phase.luteal',
};

// Phasenfarbe für den Ring-Bogen; Follikel-/Lutealphase tragen den Modul-Akzent.
const CYCLE_WIDGET_PHASE_COLOR: Partial<Record<CyclePhase, string>> = {
  [PHASE.MENSTRUATION]: 'var(--cycle-period)',
  [PHASE.FERTILE]:      'var(--cycle-fertile)',
  [PHASE.OVULATION]:    'var(--cycle-ovulation)',
};

function cycleWidgetCountdown(prediction: CyclePrediction) {
  const d = prediction.daysUntilNext;
  if (d === 0) return t('health.cycle.status.today');
  if (d < 0) return t('health.cycle.status.overdue', { count: Math.abs(d) });
  return t('health.cycle.status.inDays', { count: d });
}

export function renderCycleWidget(cycle: CycleData | null | undefined, size = '2x1') {
  // cycle: { periods, settings } (owner-only) | null (Ladefehler) | undefined (Kachel versteckt)
  // predictCycle() is typed `Object` via JSDoc; the fields here are the ones this tile reads.
  const prediction = (cycle
    ? predictCycle(cycle.periods || [], cycle.settings || {})
    : { hasData: false }) as CyclePrediction;

  // Ohne Historie: Onboarding-Empty statt Fehlerkachel — führt in den Zyklus-Flow.
  if (!prediction.hasData) {
    return html`<div class="widget widget--cycle" ${emptySpan(size)}>
      ${widgetHeader('cycle', t('health.cycle.title'), null, '/health/cycle')}
      ${widgetEmpty(t('health.cycle.emptyTitle'), emptyRouteAction('/health/cycle', t('health.cycle.add')), 'cycle')}
    </div>`;
  }

  const phaseLabel = t(CYCLE_WIDGET_PHASE_KEYS[prediction.phase] || CYCLE_WIDGET_PHASE_KEYS[PHASE.FOLLICULAR]);
  const dayText = t('health.cycle.ring.cycleDay', { day: prediction.cycleDay });
  const countdown = cycleWidgetCountdown(prediction);
  // Dieselbe Stufung wie jedes kommende Datum der Uebersicht (#1454); sagt der
  // Zaehler schon „heute", steht das Wort nicht zweimal da.
  const nextLabel = relativeDateLabel(prediction.nextStart);
  const cycleDate = nextLabel && nextLabel.toLowerCase() !== countdown.toLowerCase()
    ? html`<span class="cycle-widget__date">${nextLabel}</span>`
    : nothing;
  const phaseColor = CYCLE_WIDGET_PHASE_COLOR[prediction.phase] || 'var(--module-health)';

  // Mini-Fortschrittsring: Zyklustag / Ø-Zyklus als einzelner Bogen in Phasenfarbe.
  const R = 26;
  const C = 2 * Math.PI * R;
  const frac = Math.min(1, Math.max(0, prediction.cycleDay / Math.max(1, prediction.avgCycle)));
  const lit = (frac * C).toFixed(2);
  const gap = (C - frac * C).toFixed(2);

  const ring = html`
    <svg class="cycle-widget__ring" viewBox="0 0 64 64" role="img" aria-label="${phaseLabel} · ${dayText}">
      <circle class="cycle-widget__ring-track" cx="32" cy="32" r="${R}" fill="none" stroke-width="6" />
      <circle class="cycle-widget__ring-arc" cx="32" cy="32" r="${R}" fill="none" stroke="${phaseColor}"
        stroke-width="6" stroke-linecap="round" stroke-dasharray="${lit} ${gap}" transform="rotate(-90 32 32)" />
      <text class="cycle-widget__ring-num" x="32" y="32" text-anchor="middle" dominant-baseline="central">${prediction.cycleDay}</text>
    </svg>`;

  // Ring neben Phase, Countdown und ggf. Datum - die hoehere der beiden Spalten.
  const span = tileSpan(() => ({
    body: TILE_PARTS.statusPad + Math.max(TILE_PARTS.cycleRing, TILE_PARTS.cycleInfo + (cycleDate !== nothing ? TILE_PARTS.cycleDate : 0)),
  }), size);
  return html`<div class="widget widget--cycle" ${span}>
    ${widgetHeader('cycle', t('health.cycle.title'), null, '/health/cycle')}
    <div class="widget__body">
      <div class="cycle-widget" data-phase="${prediction.phase}">
        ${ring}
        <div class="cycle-widget__info">
          <span class="cycle-widget__phase">${phaseLabel}</span>
          <span class="cycle-widget__next">
            <span class="cycle-widget__next-label">${t('health.cycle.status.nextPeriod')}</span>
            <span class="cycle-widget__countdown">${countdown}</span>
          </span>
          ${cycleDate}
        </div>
      </div>
    </div>
  </div>`;
}

/* DAS ZIFFERBLATT BEGLEITET DEN SATZ, ES TRAEGT IHN NICHT (DW-P3-5). Der Ring
 * der Gesundheitsseite stand hier in ganzer Groesse (224px) und trug Satz und
 * Uhr in seiner Mitte - am Telefon 374px Kachel fuer "Bereit fuer deinen
 * naechsten Fastenstart", und daneben ein zweiter GEFUELLTER Primaerknopf
 * neben "+ Neu". Jetzt ein kleiner Ring (hoechstens 120px, ohne Stundenmarken)
 * NEBEN dem Satz, wie ein Ring in den Health-Widgets; Uhr und Tag stehen als
 * Text daneben, und "Fasten starten/beenden" ist sekundaer: der eine gefuellte
 * Knopf des Schirms ist das Anlegen. Die Selektoren der Uhr (`data-fasting-*`)
 * gelten fuer die ganze Kachel, nicht nur fuer den Ring. */
export function renderFastingWidget(fasting: FastingData | null | undefined, size = '2x1') {
  if (!fasting) throw new Error('fasting widget slice failed to load');
  const active = fasting.active;
  const writable = moduleAccess('health') === 'write';
  const span = tileSpan((s: string) => ({
    body: (active ? TILE_PARTS.fastingActive : TILE_PARTS.fasting)[tileColumns(s) >= 2 ? 'wide' : 'narrow'],
  }), size);
  return html`<div class="widget widget--fasting" ${span}>${widgetHeader('fasting', t('health.fasting.title'), null, null, null, 'health')}
    <div class="fasting-widget">
      <div class="fasting-dial fasting-dial--segmented" data-fasting-progress><div data-fasting-segments></div></div>
      <div class="fasting-widget__controls">
        <div class="fasting-widget__status">
          <span class="fasting-widget__meta" data-fasting-clock-label></span>
          <strong class="fasting-widget__timer" data-fasting-timer>00:00:00</strong>
          <span class="fasting-widget__meta" data-fasting-days></span>
        </div>
        ${foreign(fastingClockSwitchHtml())}
        ${active ? html`<span class="fasting-widget__remaining" data-fasting-remaining></span>` : nothing}
        <p class="sr-only" role="status" aria-live="polite" data-fasting-announcement></p>
        <div class="fasting-widget__actions">${writable ? html`<button type="button" class="btn btn--secondary btn--sm" data-fasting-widget-action>${t(active ? 'health.fasting.finish' : 'health.fasting.start')}</button>` : html`<p class="form-hint">${t('health.fasting.readOnly')}</p>`}<a href="/health/fasting#history" class="btn btn--ghost btn--sm">${t('health.fasting.history')}</a></div>
      </div>
      <p class="form-hint fasting-widget__error" role="alert" data-fasting-widget-error></p>
    </div></div>`;
}

// `refresh` ist der stille Abgleich der Seite: Starten und Beenden lassen die
// Uebersicht stehen (DW-P1-2), statt sie ueber das Skelett neu aufzubauen.
//
// IM ANPASSEN-MODUS STARTET UND BEENDET DIE KACHEL NICHTS (Review p11, B5) -
// wie jeder andere Kachelinhalt dort (wireLinks: "dort zieht man Kacheln, man
// bearbeitet ihren Inhalt nicht"). Der Knopf war der eine, der weiter schrieb:
// der Server fastete, aber der stille Abgleich schweigt waehrend des
// Anpassens, und die Kachel bot nach "Starten" weiter "Fasten starten" an -
// auch nach "Abbrechen", das aus den alten Daten neu baut. Er steht dort
// gesperrt; die Uhr laeuft weiter.
export function wireFastingWidget(container: HTMLElement, refresh: () => unknown, fasting: FastingData | null | undefined, signal: AbortSignal, { editing = false }: { editing?: boolean } = {}) {
  const root = container.querySelector('.fasting-widget');
  if (!root || !fasting) return () => {};
  const action = root.querySelector<HTMLButtonElement>('[data-fasting-widget-action]');
  if (editing && action) action.disabled = true;
  if (!editing) action?.addEventListener('click', async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      if (fasting.active) await finishFasting(fasting.active, refresh, () => !signal.aborted);
      else if (await startFasting()) { await refresh(); refocusAfterRender(); }
    } catch (error) {
      if (root.isConnected) root.querySelector('[data-fasting-widget-error]')!.textContent = fastingError(error);
    } finally { button.disabled = false; }
  }, { signal });
  return startFastingClock(root as HTMLElement, fasting.active, fasting.lastCompleted, fasting.settings, { refresh });
}

// --------------------------------------------------------
// Naehrwerte-Widget (opt-in, #1326)
// --------------------------------------------------------

/**
 * `nutrition` kommt fertig gerechnet aus `/dashboard` - dieselbe Bilanz, die
 * auch `/health/nutrition/summary` liefert (services/health-nutrition.js). Hier
 * wird nichts zusammengezaehlt: eine zweite Rechnung waere eine zweite Zahl,
 * und die Kachel wuerde dem Tab widersprechen.
 *
 * DREI ZUSTAENDE, NICHT ZWEI, und der mittlere ist der, der sonst verloren geht:
 *   - kein Ziel gesetzt (`target === null`) -> die Kachel sagt das und bietet
 *     an, eines zu setzen. NICHT "0 von 0", was wie ein erreichtes Ziel
 *     aussaehe.
 *   - ein Ziel gesetzt, aber noch nichts erfasst -> Balken bei 0. Das ist eine
 *     Aussage ueber den Tag, keine ueber das Ziel.
 *   - ein Ziel von 0 (etwa Zucker) -> ein echtes Ziel, gegen das gemessen wird.
 *     `nutrientProgress()` haelt diesen Fall von "kein Ziel" getrennt.
 */
export function renderNutritionWidget(nutrition: NutritionData | null | undefined, size = '2x1') {
  if (nutrition === null || nutrition === undefined) throw new Error('nutrition widget slice failed to load');
  const target = nutrition.target;
  const writable = moduleAccess('health') === 'write';

  if (!target) {
    return html`<div class="widget widget--nutrition" ${emptySpan(size)}>
      ${widgetHeader('nutrition', t('health.nutrition.title'), null, '/health/nutrition')}
      ${widgetEmpty(t('dashboard.nutritionNoTarget'), writable ? emptyRouteAction('/health/nutrition', t('health.nutrition.targetSet')) : null, 'nutrition')}
    </div>`;
  }

  // Nur die Naehrwerte mit Ziel: eine Zeile "- von -" waere eine Zeile, die
  // nichts sagt und doch Platz nimmt. Wer nur Energie und Eiweiss verfolgt,
  // bekommt zwei Balken, nicht acht.
  const rows = NUTRIENTS
    .filter((n) => target[n.key] !== null && target[n.key] !== undefined)
    .map((n) => {
      const value = Number(nutrition.totals?.[n.key] ?? 0);
      const progress = nutrientProgress(value, target[n.key]);
      const text = t('health.nutrition.ofTarget', {
        value: fmtDashNum(value), target: fmtDashNum(target[n.key]), unit: t(n.unitKey),
      });
      return html`<li class="nutrition-widget__row">
        <span class="nutrition-widget__label">${t(n.labelKey)}</span>
        <span class="nutrition-widget__bar${progress.over ? ' nutrition-widget__bar--over' : ''}"
              role="img" aria-label="${t(n.labelKey)}: ${text}">
          <span class="nutrition-widget__fill" style="--nutrition-scale:${progress.ratio}"></span>
        </span>
        <span class="nutrition-widget__value">${text}</span>
      </li>`;
    });

  const body = rows.length
    ? html`<ul class="nutrition-widget__rows">${rows}</ul>`
    : foreign(cardEmptyRowHtml(t('dashboard.nutritionNoTarget')));

  // Eine Zeile je Naehrwert mit Ziel (Wort, Zahl, Balken darunter), dann die Zaehlzeile.
  const span = tileSpan(() => ({
    body: TILE_PARTS.nutritionPad + (rows.length
      ? rows.length * TILE_PARTS.nutritionRow + (rows.length - 1) * TILE_PARTS.nutritionGap
      : TILE_GEOMETRY.empty) + TILE_PARTS.nutritionCount,
  }), size);
  return html`<div class="widget widget--nutrition" ${span}>
    ${widgetHeader('nutrition', t('health.nutrition.title'), null, '/health/nutrition')}
    <div class="widget__body">
      <div class="nutrition-widget">
        ${body}
        <p class="nutrition-widget__count">${t('dashboard.nutritionEntries', { count: Number(nutrition.entryCount) || 0 })}</p>
      </div>
    </div>
  </div>`;
}
