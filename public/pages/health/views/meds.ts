/**
 * The medication area: loading, the shell and the person switch.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { addLocalDays, todayKey } from '/shared/date.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { personSwitcherMarkup } from '/utils/health-person-switcher.ts';
import { hasUncountedDose, refillState } from '/utils/health-meds.ts';
import { medicationEndedOn } from '/shared/medication-end.ts';
import { cardEmptyRowHtml } from '/utils/empty-state.ts';
import { healthState, healthHooks } from '../state.ts';
import type { MedicationRow, MedicationScheduleRow, MedicationLogRow } from '../types.ts';
import { areaEmptyHtml, areaLoadingMarkup, mountAreaLoadError } from '../common.ts';
import { fmtNum } from '../format.ts';
import { canEditFor, readOnly } from '../access.ts';
import { meds } from './meds-model.ts';
import { overview } from './overview-model.ts';
import { readOnlyBannerMarkup, wirePersonSwitcher, wireTablistKeys } from '../ui-parts.ts';
import { beginLoad, visibleRows, withoutPendingDeletes } from '../undo-delete.ts';
import { openMedModal } from '../dialogs/med.ts';
import { carryHistory, rereadMedLog, wireMedLog } from './meds-history.ts';
import { refreshHealthFab } from '../fab.ts';
import { adoptSessionPerson, loadHealthMembers } from './vitals.ts';
import { adherenceMarkup, doseAttempts, doseInFlight, dueTodayMarkup, ensurePrnTicker, handleDose, handlePrnDose, medLogHistoryMarkup, prnListMarkup, prnMeds } from './meds-doses.ts';

export function maybeMountMeds(activeRoute: string) {
  if (activeRoute !== '/health/meds') return;
  const root = healthState._container?.querySelector<HTMLElement>('[data-meds-root]');
  if (!root) return;
  adoptSessionPerson(meds);
  if (meds.root === root && meds.loaded) return;
  meds.root = root;
  mountMeds();
}

async function mountMeds() {
  draw(meds.root!, areaLoadingMarkup('meds', 'list'));

  try {
    await loadHealthMembers(meds, healthState.healthUser);
    const current = await loadMeds();
    meds.loaded = true;
    if (!current) return;
    meds.error = false;
  } catch (err) {
    console.error('[Health] meds mount error:', err);
    meds.error = err;
  }
  meds.loaded = true;
  renderMedsShell();
  void rereadMedLog();
}

/** Ein Zeitfenster in der Ruecknahmefrist fehlt in jeder frisch geladenen Planliste (#3698). */
export function withoutPendingSchedules(schedulesByMed: Record<number, MedicationScheduleRow[]>, load: number): Record<number, MedicationScheduleRow[]> {
  const flat = Object.values(schedulesByMed).flat();
  const kept = new Set(withoutPendingDeletes('medSchedules', flat, load).map((row) => row.id));
  return Object.fromEntries(Object.entries(schedulesByMed).map(([id, rows]) => [id, rows.filter((row) => kept.has(row.id))])) as Record<number, MedicationScheduleRow[]>;
}

let medsRead = 0;

/**
 * Reads the medications of the shown person.
 * @returns false when a newer read or another person came meanwhile (#1951): the medications of one
 * person never stand under the name of another; the newer read draws
 */
async function loadMeds() {
  const startedAt = Date.now();
  const read = ++medsRead;
  const person = meds.personId;
  const isCurrent = () => read === medsRead && person === meds.personId;
  const load = beginLoad('medSchedules');
  const query = meds.personId ? `?user_id=${encodeURIComponent(meds.personId)}` : '';
  let res;
  try {
    res = await api.get(medsWithPlansPath(query, meds.adherenceDays));
  } catch (err) {
    if (!isCurrent()) return false;
    throw err;
  }
  if (!isCurrent()) return false;
  const plans = splitMedPlans(res.data, meds.adherenceDays);
  meds.list = plans.list;
  meds.schedulesByMed = withoutPendingSchedules(plans.schedulesByMed, load);
  meds.logsByMed = Object.fromEntries(Object.entries(plans.logsByMed)
    .map(([id, rows]) => [id, visibleRows('medLogs', rows)]));
  carryHistory();
  // Der Stand ist da: offene Dosis-Versuche fuer diese Medikamente sind geklaert (#2069).
  doseAttempts.confirmedBy(startedAt, meds.list.map((m) => m.id));
  return true;
}

/**
 * Wie weit zurueck die Dosis-Eintraege eines Medikaments gelesen werden muessen.
 *
 * Grundlage ist das Adhaerenz-Fenster. Ein Bedarfsmedikament braucht mehr, wenn
 * sein Mindestabstand darueber hinausreicht (erlaubt sind bis zu 28 Tage): der
 * Countdown rechnet aus der LETZTEN Einnahme, und was ausserhalb des Fensters
 * liegt, kommt gar nicht erst an. Der Meds-Tab schriebe dann „Noch nicht
 * genommen", waehrend die Uebersicht mit ihrem groesseren Fenster gleichzeitig
 * den richtigen Zeitpunkt zeigt - und die Zeile, die vor einer zu fruehen Dosis
 * warnen soll, waere die eine, die schweigt.
 */
function medLogWindowDays(med: { prn?: 0 | 1; min_interval_hours?: number | null } | null, baseDays: number) {
  const hours = Number(med?.min_interval_hours);
  if (!med?.prn || !Number.isFinite(hours) || hours <= 0) return baseDays;
  return Math.max(baseDays, Math.ceil(hours / 24) + 1);
}

/** Das weiteste Fenster, das medLogWindowDays je verlangen kann (Server: 28 Tage Abstand). */
const MED_LOG_WINDOW_MAX_DAYS = 28 + 1;

/**
 * EINE ANFRAGE FUER ALLE MEDIKAMENTE (R23 S11, N+1). Die Liste bringt Plaene
 * und Dosis-Eintraege mit (`include=schedules,logs`); vorher kamen je
 * Medikament zwei Anfragen dazu, der Einstieg in die Gesundheit schickte 27.
 * Gelesen wird das weiteste moegliche Fenster, `splitMedPlans` schneidet jedem
 * Medikament dann sein eigenes zu - dieselbe Grenze wie vorher je Anfrage.
 * @param {string} query  `?user_id=…` oder leer
 * @param {number} baseDays
 */
export function medsWithPlansPath(query: string, baseDays: number) {
  return `/health/medications${query}${query ? '&' : '?'}${medPlanParams(baseDays)}`;
}

/** The query that attaches plans and dose entries; GET /health/summary takes the same. */
export function medPlanParams(baseDays: number) {
  const today = todayKey();
  const from = addLocalDays(today, -(Math.max(baseDays, MED_LOG_WINDOW_MAX_DAYS) - 1));
  return `include=schedules,logs&logs_from=${from}T00:00&logs_to=${today}T23:59`;
}

/** Zeitpunkt eines Dosis-Eintrags wie im Server (LOG_WHEN), auf Minuten. */
function medLogWhen(row: MedicationLogRow | null) {
  return String(row?.scheduled_at ?? row?.taken_at ?? row?.created_at ?? '').slice(0, 16);
}

/**
 * Teilt die Antwort von medsWithPlansPath in Liste, Plaene und Eintraege je
 * Medikament; die Eintraege auf das Fenster des Medikaments zugeschnitten.
 * @returns {{ list: object[], schedulesByMed: Record<number, object[]>, logsByMed: Record<number, object[]> }}
 */
export function splitMedPlans(rows: Array<MedicationRow & { schedules?: MedicationScheduleRow[]; logs?: MedicationLogRow[] }> | null, baseDays: number) {
  const today = todayKey();
  const list: MedicationRow[] = [];
  const schedulesByMed: Record<number, MedicationScheduleRow[]> = {};
  const logsByMed: Record<number, MedicationLogRow[]> = {};
  for (const { schedules, logs, ...med } of rows || []) {
    const from = `${addLocalDays(today, -(medLogWindowDays(med, baseDays) - 1))}T00:00`;
    list.push(med);
    schedulesByMed[med.id] = schedules || [];
    logsByMed[med.id] = (logs || []).filter((row) => medLogWhen(row) >= from);
  }
  return { list, schedulesByMed, logsByMed };
}

export function renderMedsShell() {
  if (!meds.root?.isConnected) return;

  if (meds.error) {
    meds.root.replaceChildren();
    mountAreaLoadError(meds, 'meds', mountMeds);
    return;
  }

  // OHNE MEDIKAMENT IST DER BEREICH LEER (R22, D12): kein "Heute ist nichts
  // faellig", keine Einnahmetreue ohne Dosen und kein "Noch keine
  // Medikamente." unter "Alle Medikamente" - der Leerzustand des Bereichs.
  if (!meds.list.length) {
    const canAdd = canEditFor(meds.personId, meds.meId) && !readOnly();
    draw(meds.root, html`
      ${foreign(personSwitcherMarkup(meds.members, meds.personId, meds.meId,
        { menuId: 'health-person-menu-meds', label: t('health.meds.personsLabel') }))}
      ${readOnlyBannerMarkup(meds.members, meds.personId, canEditFor(meds.personId, meds.meId), meds.meId)}
      ${areaEmptyHtml('/health/meds', { action: canAdd ? { id: 'meds-add-first', label: t('health.meds.add') } : null })}`);
    wireMeds();
    meds.root.querySelector('[data-action="meds-add-first"]')?.addEventListener('click', () => openMedModal(null));
    refreshHealthFab();
    return;
  }

  draw(meds.root, html`
    ${foreign(personSwitcherMarkup(meds.members, meds.personId, meds.meId,
      { menuId: 'health-person-menu-meds', label: t('health.meds.personsLabel') }))}
    ${readOnlyBannerMarkup(meds.members, meds.personId, canEditFor(meds.personId, meds.meId), meds.meId)}
    <div class="health-meds__toolbar">
      <h3 class="health-meds__section-title u-section-title">${t('health.meds.dueToday.title')}</h3>
    </div>
    <div class="health-meds__due">${dueTodayMarkup()}</div>
    ${prnMeds('meds').length ? html`
    <h3 class="health-meds__section-title u-section-title">${t('health.meds.prn.title')}</h3>
    <div class="health-meds__prn">${prnListMarkup('meds')}</div>` : nothing}
    <div class="health-meds__adherence-wrap">${adherenceMarkup()}${medLogHistoryMarkup()}</div>
    <!-- „Alle Medikamente", nicht „Medikamente": der Abschnitt stand unter dem
         gleichnamigen Tab und trug denselben Namen wie das Panel, benannte sich
         also gegen „Heute faellig" gar nicht. Gefunden vom Guard, der die
         Titelwiederholung seit Runde 5 fuer Leiste UND Abschnitt prueft. -->
    <h3 class="health-meds__section-title u-section-title">${t('health.meds.allTitle')}</h3>
    <div class="health-meds__list" id="health-meds-list">${medListMarkup()}</div>
  `);
  wireMeds();
  refreshHealthFab();
}

/**
 * BEIDE Ansichten auffrischen, die Medikamentendaten zeigen.
 *
 * Uebersicht und Medikamente sind gleichzeitig gemountet, und die weiche
 * Tab-Navigation baut ein bereits geladenes Panel nicht neu auf. Nur den
 * angefassten neu zu laden hiesse: der andere rechnet mit dem Stand von vorhin.
 * Das faellt ueberall an, wo sich etwas an Medikamenten, Plaenen oder Dosen
 * aendert - eine gebuchte Dosis verschiebt drueben den Countdown, ein
 * abgeschalteter Bedarfshaken laesst drueben einen Knopf stehen, den es nicht
 * mehr geben duerfte, und der bucht dann eine Dosis, vor der niemand mehr warnt.
 * Geladen wird nur, was auch gemountet ist; wer die Uebersicht nie geoeffnet
 * hat, zahlt nichts dafuer.
 */
export async function reloadMedViews() {
  const jobs = [];
  if (meds.root?.isConnected && meds.loaded) jobs.push(reloadMeds());
  if (overview.root?.isConnected && overview.loaded) jobs.push(healthHooks.reloadOverview!());
  await Promise.all(jobs);
}

/** Sperrt frisch gezeichnete Knoepfe, deren Buchung noch laeuft. */
function respectDoseLock(root: HTMLElement) {
  // Ein Neuaufbau waehrend einer laufenden Buchung darf keinen Knopf wieder
  // scharf machen - er entsteht ja frisch und wuesste sonst nichts davon.
  root.querySelectorAll<HTMLButtonElement>('[data-med-id]').forEach((btn) => {
    if (typeof btn.disabled !== 'boolean') return;
    if (doseInFlight.has(Number(btn.dataset.medId))) btn.disabled = true;
  });
}

/** Bindet die Bedarfsknoepfe eines Wurzelelements. */
export function wirePrn(root: HTMLElement) {
  respectDoseLock(root);
  root.querySelectorAll<HTMLButtonElement>('[data-prn-take]').forEach((btn) => {
    btn.addEventListener('click', () => handlePrnDose(btn));
  });
  if (root.querySelector('[data-prn-countdown]')) ensurePrnTicker();
}

export function medListMarkup() {
  if (!meds.list.length) {
    return html`${foreign(cardEmptyRowHtml(t('health.meds.noMeds'), { className: 'card-empty-row--surface' }))}`;
  }
  return html`${meds.list.map(medCardMarkup)}`;
}

export function medCardMarkup(med: MedicationRow) {
  const rf = refillState(med);
  const subtitle = [med.dosage_text, med.form].filter(Boolean).join(' · ');
  const own = canEditFor(meds.personId, meds.meId);

  const badges = [];
  const ended = medicationEndedOn(med, todayKey());
  if (ended) badges.push(html`<span class="tag health-med-badge--muted">${t('health.meds.badge.ended')}</span>`);
  if (!med.active) badges.push(html`<span class="tag health-med-badge--muted">${t('health.meds.badge.inactive')}</span>`);
  if (med.prn) badges.push(html`<span class="tag">${t('health.meds.badge.prn')}</span>`);

  const uncounted = hasUncountedDose(med, meds.schedulesByMed[med.id] || [], todayKey());
  let stock: Markup = nothing;
  if (rf.level !== 'none') {
    const unit = med.stock_unit ? ` ${med.stock_unit}` : '';
    // A finished course needs no refill (#1942).
    const warn = rf.below && !ended;
    const warnLabel = rf.level === 'out' ? t('health.meds.stock.out') : t('health.meds.stock.low');
    stock = html`
      <div class="health-med-card__stock${warn ? ' is-warn' : ''}">
        <i data-lucide="package" aria-hidden="true"></i>
        <span>${t('health.meds.stock.label')}: ${fmtNum(rf.stock)}${unit}</span>
        ${warn ? html`<span class="health-med-card__refill"><i data-lucide="alert-triangle" aria-hidden="true"></i>${warnLabel}</span>` : nothing}
        ${uncounted ? html`<span class="health-med-card__nodose">${t('health.meds.stock.noDose')}</span>` : nothing}
      </div>`;
  }

  const cls = `health-med-card${med.active && !ended ? '' : ' is-inactive'}`;
  const inner = html`
      <div class="health-med-card__head">
        <span class="health-med-card__name">${med.name}</span>
        <span class="health-med-card__badges">${badges}</span>
      </div>
      ${subtitle ? html`<div class="health-med-card__sub">${subtitle}</div>` : nothing}
      ${stock}`;
  // Zwei Vorlagen statt eines gebundenen Tag-Namens (LIT-BINDING): mit Recht ein Knopf, sonst ein Block.
  return own
    ? html`<button class=${cls} type="button" data-med-edit=${med.id}>${inner}</button>`
    : html`<div class=${cls}>${inner}</div>`;
}

export function wireMeds() {
  wireTablistKeys(meds.root);
  installPopoverMenus(meds.root!);
  wirePersonSwitcher(meds, switchMedsPerson);

  // Das Einnahmeprotokoll verdrahtet sich selbst, weil es allein neu zeichnet:
  // Blaettern liest nur, das Korrigieren (#701) sperrt dort derselbe Riegel.
  wireMedLog(meds.root!);

  // VOR dem Riegel, und das ist kein Versehen: wirePrn() haengt nicht nur den
  // Bedarfsknopf an, es startet ueber ensurePrnTicker() auch das Intervall, das
  // den Countdown nachfuehrt und die Zeile auf "bereit" umschaltet. Der
  // Countdown selbst wird fuer JEDEN gerendert (prnRowMarkup gated nur den
  // Knopf ueber `own`) - hinter dem Riegel bekaeme ein Nur-lesen-Mitglied
  // einen eingefrorenen Zaehler statt einer Auskunft. Der Aufruf ist gefahrlos:
  // ohne Knopf findet `[data-prn-take]` nichts zu verdrahten.
  wirePrn(meds.root!);

  // Der Riegel vor der ersten schreibenden Verdrahtung (#1265): Tastatur,
  // Menues und Personenwechsel darueber lesen, alles darunter bucht oder
  // oeffnet einen Dialog.
  if (readOnly()) return;

  meds.root!.querySelectorAll<HTMLElement>('[data-med-edit]').forEach((card) =>
    card.addEventListener('click', () => {
      const id = Number(card.dataset.medEdit);
      const med = meds.list.find((m) => m.id === id);
      if (med) openMedModal(med);
    }));

  meds.root!.querySelectorAll<HTMLButtonElement>('[data-dose-take]').forEach((btn) =>
    btn.addEventListener('click', () => handleDose(btn, 'take')));
  meds.root!.querySelectorAll<HTMLButtonElement>('[data-dose-skip]').forEach((btn) =>
    btn.addEventListener('click', () => handleDose(btn, 'skip')));
}

async function switchMedsPerson() {
  try {
    if (!await loadMeds()) return;
    meds.error = false;
  } catch (err) {
    console.error('[Health] meds load error:', err);
    meds.error = err;
  }
  renderMedsShell();
  void rereadMedLog();
}

export async function reloadMeds() {
  try {
    if (!await loadMeds()) return;
    meds.error = false;
  } catch (err) {
    console.error('[Health] meds reload error:', err);
    meds.error = err;
  }
  renderMedsShell();
  void rereadMedLog();
}
