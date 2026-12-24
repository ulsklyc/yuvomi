/**
 * The cycle history, discovery and footer.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { dateText, dateRangeText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { flowLevel } from '/shared/health-cycle/vocabulary.ts';
import { cycleStats } from '/shared/health-cycle/stats.ts';
import { periodFlowSummary } from '/shared/health-cycle/bleeding-pain.ts';
import { fmtNum } from '../format.ts';
import { cycle, cycleSettings } from './cycle-model.ts';
import type { CyclePrediction } from './cycle-model.ts';
import { disclaimerMarkup } from '../ui-parts.ts';

// --------------------------------------------------------
// Perioden-Verlauf
// --------------------------------------------------------

/** @param {boolean} canEdit Die Zeile bleibt ganz, nur ihr Bearbeiten-Knopf haengt daran (#1265). */
export function cycleHistoryMarkup(canEdit: boolean) {
  const asc = [...cycle.periods].sort((a, b) => (a.start_date < b.start_date ? -1 : 1));
  const nextStartById = new Map();
  for (let i = 0; i < asc.length - 1; i += 1) nextStartById.set(asc[i].id, asc[i + 1].start_date);
  const rows = [...asc].reverse();

  if (!rows.length) return nothing;
  // DAS NACHTRAGEN STEHT AM VERLAUF (R22, D12): eine vergangene Periode
  // gehoert in die Liste der vergangenen, nicht in den Kopf der Seite.
  const addBtn = canEdit
    ? html`<button type="button" class="btn btn--ghost btn--sm" data-action="cycle-add-period"><i data-lucide="plus" aria-hidden="true"></i>${t('health.cycle.add')}</button>`
    : nothing;

  // B-2: dieselbe avgPeriod wie der Kalender/die Vorhersage - eine offene
  // (laufende) Periode nutzt sie für periodFlowSummary()s Spannenberechnung
  // (siehe dessen Dokblock/periodDateRange() in health-cycle/).
  const { avgPeriod } = cycleStats(cycle.periods, cycleSettings(), todayKey());

  return html`
    <section class="cycle-history">
      <div class="cycle-history__head">
        <h3 class="cycle-section__title u-section-title">${t('health.cycle.history.title')}</h3>
        ${addBtn}
      </div>
      <ul class="cycle-history__list">${rows.map((p) => {
        const start = String(p.start_date).slice(0, 10);
        const end = p.end_date ? String(p.end_date).slice(0, 10) : null;
        const rangeLabel = end ? dateRangeText(start, end) : dateText(start);
        const lenDays = end ? (Math.round((Date.parse(`${end}T00:00Z`) - Date.parse(`${start}T00:00Z`)) / 86400000) + 1) : null;
        const nextStart = nextStartById.get(p.id);
        const cycleLen = nextStart ? Math.round((Date.parse(`${String(nextStart).slice(0, 10)}T00:00Z`) - Date.parse(`${start}T00:00Z`)) / 86400000) : null;
        const meta = [];
        if (lenDays != null) meta.push(t('health.cycle.unit.days', { value: fmtNum(lenDays), count: lenDays }));
        else meta.push(t('health.cycle.history.ongoing'));
        if (cycleLen != null) meta.push(t('health.cycle.history.cycleLength', { value: fmtNum(cycleLen), count: cycleLen }));
        // B-2: nur ein Chip, wenn im Zeitraum dieser Periode wirklich ein
        // Flow-Wert geloggt wurde (periodFlowSummary() liefert sonst null).
        const flowSummary = periodFlowSummary(p, cycle.logs, avgPeriod);
        if (flowSummary) {
          const level = flowLevel(flowSummary.heaviest);
          meta.push(t('health.cycle.history.flowHeaviest', { value: level ? t(level.labelKey) : flowSummary.heaviest }));
        }
        // DIE ZEILE OEFFNET (R23 S11b, wie Trainings-Log seit S9): der
        // Koerper ist der Knopf, sein Name ist der Inhalt (Zeitraum, Dauer).
        const body = html`
              <span class="cycle-history__range">${rangeLabel}</span>
              <span class="cycle-history__meta">${meta.map((m) => html`<span class="cycle-history__chip">${m}</span>`)}</span>`;
        const main = canEdit
          ? html`<button type="button" class="list-row__main list-row__main--interactive cycle-history__body" data-cycle-edit="${p.id}">${body}</button>`
          : html`<span class="list-row__main cycle-history__body">${body}</span>`;
        return html`
          <li class="list-row cycle-history__row">
            <span class="cycle-history__dot" aria-hidden="true"></span>
            ${main}
          </li>`;
      })}</ul>
    </section>`;
}

/**
 * @param {boolean} canEdit Der CSV-Export bleibt IMMER - er liest nur (GET, und
 *   der Server misst ihn als Lesezugriff). Einfuhr, Einstellungen und der
 *   Entdeck-Hinweis (er erklaert das Antippen einer Kalenderzelle, die es bei
 *   `read` nicht mehr gibt) haengen am Schreibrecht (#1265).
 */
/**
 * EIN Hinweis am Ende, nicht zwei (A6 P2-4). Wird das fruchtbare Fenster
 * gezeigt, ersetzt sein Hinweis (Kalendermethode, keine Verhuetung, keine
 * aerztliche Beratung) den allgemeinen - er sagt dasselbe und mehr. Er stand
 * vorher neben der Statistik, der allgemeine zusaetzlich hier.
 */
/**
 * DER ZYKLUS-TIPP IST EIN LINK (Critique R21, a5). Er stand als Satz mit zwei
 * Links aus einem Locale-String mit rohem HTML ("Tipp: ... unter Einstellungen
 * -> Module -> Kalender abonnieren; ... ueber Anpassen einblenden"), und der
 * erste fuehrte in ein seit R14 aufgeloestes Blatt: der Zyklus-Feed steht im
 * Gesundheitsblatt (registry.js, `feed-cycle`). Jetzt ein Link mit eigenem
 * Text dorthin - ohne HTML im Locale. Der Satz zur Uebersichtskachel darunter
 * ist seit R23 (distill) weg: "Anpassen" erklaert seine Kacheln selbst.
 */
function cycleDiscoveryMarkup() {
  return html`
    <div class="cycle-hint cycle-discovery-hint">
      <a class="cycle-discovery-hint__link" href="/settings/modules/health?section=feed-cycle" data-cycle-feed-link>${t('health.cycle.feedLink')}</a>
    </div>`;
}

export function cycleFooterMarkup(canEdit: boolean, prediction: CyclePrediction | null = null) {
  const q = cycle.personId ? `?user_id=${encodeURIComponent(cycle.personId)}` : '';
  const fertilityNote = prediction?.trackFertility && prediction.hasData && !prediction.isPregnant
    ? html`<p class="health-disclaimer">${t(prediction.ovulationConfirmed ? 'health.cycle.fertilityDisclaimerConfirmed' : 'health.cycle.fertilityDisclaimer')}</p>`
    : null;
  return html`
    <div class="cycle-footer">
      <a class="btn btn--ghost btn--sm" href="/api/v1/health/export/cycle${q}" download>
        <i data-lucide="download" aria-hidden="true"></i>${t('health.cycle.export.csv')}
      </a>
      ${canEdit ? html`<button class="btn btn--ghost btn--sm" data-action="cycle-import"><i data-lucide="upload" aria-hidden="true"></i>${t('health.cycle.import.button')}</button>` : nothing}
      ${canEdit ? html`<button class="btn btn--ghost btn--sm" data-action="cycle-settings"><i data-lucide="settings-2" aria-hidden="true"></i>${t('health.cycle.settings.open')}</button>` : nothing}
    </div>
    ${canEdit ? cycleDiscoveryMarkup() : nothing}
    ${fertilityNote ?? disclaimerMarkup()}`;
}
