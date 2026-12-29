/**
 * The vitals area: loading, the shell and the person switch.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { todayKey } from '/shared/date.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { personSwitcherMarkup } from '/utils/health-person-switcher.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { computeVitalSeries, VITAL_METRICS } from '/utils/health-vitals.ts';
import { countVital, mergeVitalRows, VITAL_LATEST, vitalSpan, vitalsPath } from '/utils/health-vitals-window.ts';
import { withChosenPeople } from '/utils/people-picker.ts';
import { periodStepperHtml } from '/utils/period-stepper.ts';
import { pickHealthPerson, readHealthPerson, readHealthPersonParam, writeHealthPerson } from '/utils/health-person.ts';
import { healthState } from '../state.ts';
import type { AreaState, HealthMember, HealthUser, VitalRow } from '../types.ts';
import { areaLoadingMarkup, mountAreaLoadError } from '../common.ts';
import { RANGE_LABELS, VITAL_RANGES, type VitalRange } from '../charts.ts';
import { canEditFor } from '../access.ts';
import { readOnlyBannerMarkup, wirePersonSwitcher, wireTablistKeys } from '../ui-parts.ts';
import { vitals, vitalPeriodFailed, vitalPeriodKey, vitalPeriodReady } from '../vitals-state.ts';
import { beginLoad, commitPendingDelete, markPendingDelete, pendingDeletes, withoutPendingDeletes } from '../undo-delete.ts';
import { restoreOrReload } from '../reload.ts';
import { refreshHealthFab } from '../fab.ts';
import { mountVitalPeriodError, refreshVitalSheet, showVitalPeriodLoading, stepAnchor, vitalPeriodText } from './vital-sheet.ts';
import { renderCards, renderDetail } from './vitals-cards.ts';

// ========================================================
// VITALWERTE-TAB
// ========================================================

// Mountet den Vitalwerte-Tab beim ersten Aktivieren (oder nach Full-Render).
export function maybeMountVitals(activeRoute: string) {
  if (activeRoute !== '/health/vitals') return;
  const root = healthState._container?.querySelector<HTMLElement>('[data-vitals-root]');
  if (!root) return;
  adoptSessionPerson(vitals);
  if (vitals.root === root && vitals.loaded) return;
  vitals.root = root;
  mountVitals();
}

/**
 * Personenliste und Startperson einer Health-Ansicht - einmal fuer alle sechs
 * Ansichten statt sechs Kopien. Die Liste sind die Haushaltsmitglieder (#1207)
 * und dazu das angemeldete Konto: ist es kein Mitglied, liest und schreibt die
 * Ansicht trotzdem unter ihm (personId = meId), und der Personen-Umschalter
 * muss dann genau diese Person nennen - nicht das erste Mitglied der Liste.
 */
export async function loadHealthMembers(view: Pick<AreaState, 'members' | 'personId' | 'meId'>, user: HealthUser | null, { search }: { search?: string } = {}) {
  const before = search ?? globalThis.location?.search ?? '';
  const storedBefore = readHealthPerson(view.meId);
  if (!view.members.length) {
    const res = await api.get('/family/members');
    view.members = withChosenPeople(res.data || [], user?.id ? [user] : []) as HealthMember[];
  }
  // EINE PERSON FUER DAS GANZE MODUL (R23, D4): jeder Bereich startet bei der
  // Person, die zuletzt irgendwo in der Gesundheit gewaehlt wurde - nicht bei
  // seiner eigenen Erinnerung und nicht wieder bei mir.
  // The address may have moved while the list was read (#4145): a person named or chosen since then
  // is the newer choice, otherwise the address this call began with still counts.
  const now = search ?? globalThis.location?.search ?? '';
  const isNewer = readHealthPersonParam(now) != null || readHealthPerson(view.meId) !== storedBefore;
  view.personId = chosenPerson(view, isNewer ? now : before);
}

const latestRead = new WeakMap<object, object>();

/**
 * Marks a read of the shown person as the newest of its view.
 * @returns whether the answer may still be taken: false once a newer read began or another person is
 * shown, so the data of one person never stand under the name of another (#4145)
 */
export function beginPersonRead(view: Pick<AreaState, 'personId'>): () => boolean {
  const read = {};
  const person = view.personId;
  latestRead.set(view, read);
  return () => latestRead.get(view) === read && view.personId === person;
}

/** The person a view shows, checked against its list: the address, else the choice of the session. */
export function chosenPerson(view: Pick<AreaState, 'members' | 'meId'>, search?: string) {
  const stored = adoptAddressPerson(view, search) ?? readHealthPerson(view.meId);
  return pickHealthPerson({ members: view.members, meId: view.meId, stored });
}

/**
 * `?person=<id>` in the address is the choice of the whole module (#1951): a link, a reload, and
 * back and forward. An id outside the list of members changes nothing.
 * @returns the person of the address, also where the browser keeps no choice (storage denied)
 */
function adoptAddressPerson(view: Pick<AreaState, 'members' | 'meId'>, search = globalThis.location?.search ?? '') {
  const requested = readHealthPersonParam(search);
  if (requested == null || !view.members.some((m) => Number(m.id) === requested)) return null;
  if (requested !== (readHealthPerson(view.meId) ?? view.meId)) writeHealthPerson(view.meId, requested);
  return requested;
}

/**
 * Ein schon geladener Bereich, dessen Person nicht mehr die der Sitzung ist
 * (anderswo umgeschaltet, auch im Fasten): beim naechsten Oeffnen neu laden,
 * statt die alte Person zu zeigen. Wird von jedem maybeMount*() gefragt.
 */
export function adoptSessionPerson(view: AreaState) {
  if (!view.loaded || !view.members.length) return;
  const want = chosenPerson(view);
  if (want != null && want !== view.personId) view.loaded = false;
}

export async function mountVitals() {
  draw(vitals.root!, areaLoadingMarkup('vitals', 'chart'));

  try {
    await loadHealthMembers(vitals, healthState.healthUser);
    const current = await loadVitals();
    vitals.loaded = true;
    if (!current) return;
    vitals.error = false;
  } catch (err) {
    console.error('[Health] vitals mount error:', err);
    vitals.error = err;
    vitals.loaded = true;
  }
  renderVitalsShell();
}

/**
 * Reads the shown person afresh: the shown period and the newest readings of
 * every type. Everything held before is dropped.
 * @returns false when a newer read started meanwhile; that one draws
 */
async function loadVitals() {
  const gen = ++vitals.gen;
  const person = vitals.personId;
  const span = vitalSpan(vitals.range, vitals.anchor);
  const load = beginLoad('vitals');
  let res;
  try {
    res = await api.get(vitalsPath(person, { span, latest: VITAL_LATEST }));
  } catch (err) {
    if (gen !== vitals.gen) return false;
    throw err;
  }
  if (gen !== vitals.gen) return false;
  vitals.unitCounts = res.unit_counts ?? null;
  vitals.rows = heldRows(res.data || [], load);
  vitals.spans = [span];
  vitals.loadedPerson = person;
  vitals.deletedSince = 0;
  return true;
}

/** An answer without the rows waiting to be deleted, in the counts too. */
function heldRows(rows: VitalRow[], load: number) {
  const kept = withoutPendingDeletes('vitals', rows, load);
  if (kept !== rows) {
    const shown = new Set(kept);
    for (const row of rows) if (!shown.has(row)) vitals.unitCounts = countVital(vitals.unitCounts, row, -1);
  }
  return kept;
}

/**
 * The period just asked for is not held yet: fetch it while the screen stays,
 * then draw.
 */
async function loadPeriod() {
  // Another person: their full read is on its way and draws itself.
  if (vitals.loadedPerson !== vitals.personId) return;
  const gen = vitals.gen;
  const span = vitalSpan(vitals.range, vitals.anchor);
  const key = vitalPeriodKey();
  const load = beginLoad('vitals');
  vitals.periodError = null;
  // The step shows at once, over the old picture (#3838).
  showVitalPeriodLoading(vitals.root!.querySelector('.health-vitals__toolbar'), ['cards', 'detail'].map((part) => vitals.root!.querySelector(`#health-vitals-${part}`)));
  refreshVitalSheet();
  try {
    const res = await api.get(vitalsPath(vitals.personId, { span }));
    if (gen !== vitals.gen) return;
    vitals.rows = mergeVitalRows(vitals.rows, withoutPendingDeletes('vitals', res.data || [], load));
    vitals.spans!.push(span);
    // A later step may still be on its way; its own answer draws then.
    if (!vitalPeriodReady()) return;
  } catch (err) {
    // Stepped on or back meanwhile: this period is not the one on screen.
    if (gen !== vitals.gen || vitalPeriodReady() || key !== vitalPeriodKey()) return;
    console.error('[Health] vitals load error:', err);
    vitals.periodError = { key, error: err };
  }
  const step = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null)?.dataset?.step : undefined;
  renderVitalsShell();
  if (step) vitals.root?.querySelector<HTMLElement>(`.health-vitals__toolbar [data-step="${step}"]`)?.focus();
}

/** Der eine Zeitraum-Stepper der Vitalwerte (R24 G5 P2-6): blaettert Kacheln und Diagramm. */
function vitalStepperMarkup() {
  const series = computeVitalSeries(vitals.rows, { type: vitals.selectedType || VITAL_METRICS[0].type, range: vitals.range as VitalRange, anchor: vitals.anchor, unitCounts: vitals.unitCounts });
  // Markup und Reihenfolge aus dem EINEN Baustein (utils/period-stepper.ts).
  return html`
      <div class="health-vitals__stepper">${foreign(periodStepperHtml({
        prev: { label: t('health.vitals.prevPeriod'), attrs: { 'data-step': '-1' } },
        value: { className: 'health-vitals__period', text: vitalPeriodText(series) },
        next: { label: t('health.vitals.nextPeriod'), attrs: { 'data-step': '1' } },
      }))}</div>`;
}

export function renderVitalsShell() {
  if (!vitals.root?.isConnected) return;
  // Back on a held period: the failed one is asked for again on the next step.
  if (vitalPeriodReady()) vitals.periodError = null;
  if (!vitals.error && !vitalPeriodReady() && !vitalPeriodFailed()) {
    loadPeriod();
    return;
  }
  vitals.root.replaceChildren();

  if (vitals.error) {
    mountAreaLoadError(vitals, 'vitals', mountVitals);
    refreshVitalSheet();
    return;
  }

  draw(vitals.root, html`
    ${foreign(personSwitcherMarkup(vitals.members, vitals.personId, vitals.meId,
      { menuId: 'health-person-menu-vitals', label: t('health.vitals.personsLabel') }))}
    ${readOnlyBannerMarkup(vitals.members, vitals.personId, canEditFor(vitals.personId, vitals.meId), vitals.meId)}
    ${/* EINE ZEITRAUM-ZEILE (R24, Critique G5 P2-6): das Segment stand als
         eigene Kapsel mit Ring ueber den Kacheln, der Stepper im Kopf des
         Diagramms darunter - zwei Orte fuer eine Frage. Jetzt das Kanon-Segment
         (.segmented, gleitende Kapsel) und EIN Stepper in derselben Zeile ueber
         Kacheln und Diagramm, wie die Woche der Aktivitaet. */ nothing}
    <div class="health-vitals__toolbar health-period-row">
      <div class="segmented health-vitals__ranges" role="tablist" aria-label="${t('health.vitals.chartTitle')}">
        ${VITAL_RANGES.map((r) => html`
          <button type="button" class="segmented__item health-vitals__range${r === vitals.range ? ' is-active' : ''}"
            data-range="${r}" data-tab-id="${r}" role="tab" aria-selected="${r === vitals.range}" tabindex="${r === vitals.range ? '0' : '-1'}">${t(RANGE_LABELS[r])}</button>`)}
      </div>
      ${vitalStepperMarkup()}
    </div>
    <div class="health-vitals__cards metric-rows" id="health-vitals-cards"></div>
    <div class="health-vitals__more" id="health-vitals-more"></div>
    <div class="health-vitals__detail" id="health-vitals-detail"></div>
  `);
  // Die Zeitraum-Leiste entsteht mit jeder Auswahl neu (renderVitalsShell):
  // der Schluessel laesst die gleitende Kapsel von der alten Stelle kommen
  // (Kanon, Runde 7 D8).
  attachSegmentIndicator(vitals.root.querySelector<HTMLElement>('.health-vitals__ranges')!, { key: 'health-vitals-range' });
  wireVitals();
  refreshHealthFab();
  renderCards();
  renderDetail();
  // A period that failed stands in for its chart: the stepper above stays, so
  // the way back to what is held is open (#3838).
  if (vitalPeriodFailed()) mountVitalPeriodError(vitals.root.querySelector<HTMLElement>('#health-vitals-detail')!);
  // Ein offenes Detailblatt liest dieselben Zeilen: nach Speichern, Loeschen
  // und Rueckgaengig zieht es mit, statt einen alten Stand zu zeigen.
  refreshVitalSheet();
}

function wireVitals() {
  wireTablistKeys(vitals.root!);
  installPopoverMenus(vitals.root!);
  wirePersonSwitcher(vitals, switchPerson);

  vitals.root!.querySelectorAll<HTMLElement>('.health-vitals__toolbar .health-vitals__range').forEach((btn) =>
    btn.addEventListener('click', () => {
      vitals.range = btn.dataset.range as string;
      renderVitalsShell();
    }));
  // Der Neuaufbau ersetzt den Knopf: der Fokus kommt an denselben Pfeil zurueck.
  vitals.root!.querySelectorAll<HTMLElement>('.health-vitals__toolbar [data-step]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const dir = btn.dataset.step;
      stepAnchor(Number(dir));
      renderVitalsShell();
      vitals.root!.querySelector<HTMLElement>(`.health-vitals__toolbar [data-step="${dir}"]`)?.focus();
    }));

}

async function switchPerson() {
  vitals.anchor = todayKey();
  try {
    if (!await loadVitals()) return;
    vitals.error = false;
  } catch (err) {
    console.error('[Health] vitals load error:', err);
    vitals.error = err;
  }
  renderVitalsShell();
}

/** Loeschen einer Messung mit Undo-Toast statt Confirm (Hausmuster). */
export function deleteVitalWithUndo(id: number) {
  const idx = vitals.rows.findIndex((r) => r.id === id);
  if (idx === -1) return;
  const held = vitals.rows;
  const person = vitals.loadedPerson;
  const [row] = held.splice(idx, 1);
  vitals.unitCounts = countVital(vitals.unitCounts, row, -1);
  markPendingDelete('vitals', id);
  renderVitalsShell();
  scheduleUndoableDelete({
    commit: async ({ keepalive }: { keepalive?: boolean } = {}) => {
      await commitPendingDelete('vitals', id, () => api.delete(`/health/vitals/${id}`, { keepalive }));
      refillLatest();
    },
    restore: (err) => restoreOrReload(err, 'health.vitals.saveError', reloadVitals, () => {
      pendingDeletes.vitals.delete(id);
      // Another person is shown: their next read brings the row back, not this list.
      if (vitals.loadedPerson !== person) return;
      // Read anew meanwhile: the row goes back to its place by time.
      if (vitals.rows === held) held.splice(idx, 0, row);
      else vitals.rows = mergeVitalRows(vitals.rows, [row]);
      vitals.unitCounts = countVital(vitals.unitCounts, row, 1);
      renderVitalsShell();
    }),
    message: t('health.vitals.measurementDeleted'),
  });
}

/**
 * Deletes use up the spare readings of the last read; before a list of the
 * newest could run short, read them again. Nothing on screen changes.
 */
async function refillLatest() {
  vitals.deletedSince += 1;
  if (!vitals.spans || vitals.deletedSince < VITAL_LATEST / 4) return;
  vitals.deletedSince = 0;
  const gen = vitals.gen;
  const load = beginLoad('vitals');
  try {
    const res = await api.get(vitalsPath(vitals.personId, { latest: VITAL_LATEST }));
    if (gen !== vitals.gen || vitals.loadedPerson !== vitals.personId) return;
    vitals.unitCounts = res.unit_counts ?? null;
    vitals.rows = mergeVitalRows(vitals.rows, heldRows(res.data || [], load));
  } catch (err) {
    console.error('[Health] vitals refill error:', err);
  }
}

/** Werte-Tab neu laden, ohne gewaehlte Metrik und Zeitraum zu verstellen. */
export async function reloadVitals() {
  try {
    if (!await loadVitals()) return;
    vitals.error = false;
  } catch (err) {
    console.error('[Health] vitals reload error:', err);
    vitals.error = err;
  }
  renderVitalsShell();
}

export async function reloadVitalsAfterSave(savedType: string) {
  vitals.selectedType = savedType;
  vitals.anchor = todayKey();
  // Saved from elsewhere and the page never drawn: it reads when it opens.
  if (!vitals.root) return;
  try {
    if (!await loadVitals()) return;
    vitals.error = false;
  } catch (err) {
    console.error('[Health] vitals reload error:', err);
    vitals.error = err;
  }
  renderVitalsShell();
}
