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
import { withChosenPeople } from '/utils/people-picker.ts';
import { periodStepperHtml } from '/utils/period-stepper.ts';
import { pickHealthPerson, readHealthPerson, readHealthPersonParam, writeHealthPerson } from '/utils/health-person.ts';
import { healthState } from '../state.ts';
import type { AreaState, HealthMember, HealthUser } from '../types.ts';
import { areaLoadingMarkup, mountAreaLoadError } from '../common.ts';
import { RANGE_LABELS, VITAL_RANGES, type VitalRange, type VitalSeries } from '../charts.ts';
import { canEditFor } from '../access.ts';
import { readOnlyBannerMarkup, wirePersonSwitcher, wireTablistKeys } from '../ui-parts.ts';
import { vitals } from '../vitals-state.ts';
import { beginLoad, commitPendingDelete, markPendingDelete, pendingDeletes, withoutPendingDeletes } from '../undo-delete.ts';
import { restoreOrReload } from '../reload.ts';
import { refreshHealthFab } from '../fab.ts';
import { refreshVitalSheet, stepAnchor, vitalPeriodText } from './vital-sheet.ts';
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
export async function loadHealthMembers(view: Pick<AreaState, 'members' | 'personId' | 'meId'>, user: HealthUser | null, { search = globalThis.location?.search ?? '' } = {}) {
  if (!view.members.length) {
    const res = await api.get('/family/members');
    view.members = withChosenPeople(res.data || [], user?.id ? [user] : []) as HealthMember[];
  }
  const requested = readHealthPersonParam(search);
  const requestedAllowed = requested != null && view.members.some((m) => Number(m.id) === requested);
  if (requestedAllowed) {
    view.personId = requested;
    writeHealthPerson(view.meId, requested);
    return;
  }
  // EINE PERSON FUER DAS GANZE MODUL (R23, D4): jeder Bereich startet bei der
  // Person, die zuletzt irgendwo in der Gesundheit gewaehlt wurde - nicht bei
  // seiner eigenen Erinnerung und nicht wieder bei mir.
  view.personId = pickHealthPerson({ members: view.members, meId: view.meId, stored: readHealthPerson(view.meId) });
}

/**
 * Ein schon geladener Bereich, dessen Person nicht mehr die der Sitzung ist
 * (anderswo umgeschaltet, auch im Fasten): beim naechsten Oeffnen neu laden,
 * statt die alte Person zu zeigen. Wird von jedem maybeMount*() gefragt.
 */
export function adoptSessionPerson(view: AreaState) {
  if (!view.loaded || !view.members.length) return;
  const want = pickHealthPerson({ members: view.members, meId: view.meId, stored: readHealthPerson(view.meId) });
  if (want != null && want !== view.personId) view.loaded = false;
}

async function mountVitals() {
  draw(vitals.root!, areaLoadingMarkup('vitals', 'chart'));

  try {
    await loadHealthMembers(vitals, healthState.healthUser);
    await loadVitals();
    vitals.error = false;
  } catch (err) {
    console.error('[Health] vitals mount error:', err);
    vitals.error = err;
  }
  vitals.loaded = true;
  renderVitalsShell();
}

async function loadVitals() {
  const query = vitals.personId ? `?user_id=${encodeURIComponent(vitals.personId)}` : '';
  const load = beginLoad('vitals');
  const res = await api.get(`/health/vitals${query}`);
  vitals.rows = withoutPendingDeletes('vitals', res.data || [], load);
}

/** Der eine Zeitraum-Stepper der Vitalwerte (R24 G5 P2-6): blaettert Kacheln und Diagramm. */
function vitalStepperMarkup() {
  const series = computeVitalSeries(vitals.rows, { type: vitals.selectedType || VITAL_METRICS[0].type, range: vitals.range as VitalRange, anchor: vitals.anchor }) as unknown as VitalSeries;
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
  vitals.root.replaceChildren();

  if (vitals.error) {
    mountAreaLoadError(vitals, 'vitals', mountVitals);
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
    await loadVitals();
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
  const [row] = vitals.rows.splice(idx, 1);
  markPendingDelete('vitals', id);
  renderVitalsShell();
  scheduleUndoableDelete({
    commit: ({ keepalive }: { keepalive?: boolean } = {}) => commitPendingDelete('vitals', id, () => api.delete(`/health/vitals/${id}`, { keepalive })),
    restore: (err) => restoreOrReload(err, 'health.vitals.saveError', reloadVitals,
      () => { pendingDeletes.vitals.delete(id); vitals.rows.splice(idx, 0, row); renderVitalsShell(); }),
    message: t('health.vitals.measurementDeleted'),
  });
}

/** Werte-Tab neu laden, ohne gewaehlte Metrik und Zeitraum zu verstellen. */
export async function reloadVitals() {
  try {
    await loadVitals();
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
  try {
    await loadVitals();
    vitals.error = false;
  } catch (err) {
    console.error('[Health] vitals reload error:', err);
    vitals.error = err;
  }
  renderVitalsShell();
}
