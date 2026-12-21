/**
 * The staff tab: the profiles and the visit log of the chosen person.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { html, nothing } from 'lit-html';
import { draw, fieldDefault } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { todayKey } from '/shared/date.ts';
import { state, housekeepingHooks } from '../state.ts';
import { avatarFace } from '../common.ts';
import { mayManageWorkers, readOnly } from '../access.ts';
import { pageColumnsFrame } from '/utils/page-columns-frame.ts';
import { loadStaffVisits, reportLoadError, loadData } from '../data.ts';
import { wireVisitRows, visitRow } from './visit-row.ts';
import { openStaffReadModal } from '../dialogs/staff-read.ts';

export function renderStaff(content: HTMLElement) {
  const workerRows = state.workers.map((item) => html`
    <!-- Auswahl haengt am Namens-BUTTON, nicht am article: role=button auf dem
         Container ist fuer <article> keine erlaubte Rolle und machte den
         Edit-Button zum verschachtelten Interaktiven (axe). Der article bleibt
         Maus-Klickflaeche ueber data-select-worker + Delegation. -->
    <article class="housekeeping-staff-row ${String(state.selectedStaffId || '') === String(item.id) ? 'housekeeping-staff-row--active' : ''}"
             data-select-worker="${item.id}">
      <div class="housekeeping-avatar" style="background:${item.avatar_color || 'var(--module-housekeeping)'}">
        ${avatarFace(item.avatar_data, item.display_name)}
      </div>
      <button class="housekeeping-staff-row__select" type="button">
        <strong>${item.display_name}</strong>
        <span>${item.phone || item.email || ''}</span>
      </button>
      ${!mayManageWorkers() ? html`
      <button class="row-action" type="button" data-open-worker="${item.id}"
              aria-label="${t('housekeeping.openWorkerProfile')}: ${item.display_name}">
        <i data-lucide="id-card" aria-hidden="true"></i>
      </button>` : html`
      <button class="row-action" type="button" data-edit-worker="${item.id}" aria-label="${t('common.editNamed', { name: item.display_name })}">
        <i data-lucide="edit-2" aria-hidden="true"></i>
      </button>`}
    </article>
  `);
  // Personen links, das Protokoll der gewaehlten Person ab der Split-Schwelle
  // daneben (mobil darunter, wie bisher).
  // „Haushaltshilfen" unter dem Reiter „Haushaltshilfen" nennt die Ebene ein
  // zweites Mal (#1723: Reiter und Ueberschrift tragen dasselbe Wort, vorher
  // hiess der Reiter „Personal"). Die Ueberschrift haelt die Gliederung, sie
  // steht nicht da - wie „Praemien" in den Belohnungen (test-typography.js).
  draw(content, pageColumnsFrame({
    main: html`
    <section class="housekeeping-section">
      <h2 class="sr-only">${t('housekeeping.staffTitle')}</h2>
      <div class="housekeeping-card">
      <div class="housekeeping-staff-list">
        ${workerRows.length ? workerRows : html`<p class="housekeeping-muted">${t('housekeeping.noWorkers')}</p>`}
      </div>
      </div>
    </section>`,
    rail: state.selectedStaffId ? renderStaffVisitLog() : nothing,
  }));

  content.querySelectorAll<HTMLElement>('[data-select-worker]').forEach((row) => {
    const select = async () => {
      state.selectedStaffId = row.dataset.selectWorker!;
      try {
        await loadStaffVisits();
        renderStaff(content);
      } catch (err) {
        reportLoadError(err);
      }
    };
    // Enter/Space auf dem Namens-Button feuert dessen nativen click und
    // bubbelt hierher - ein eigener keydown-Handler entfiele als Doppelung.
    row.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('[data-edit-worker], [data-open-worker]')) return;
      select();
    });
  });
  // Bei `read` fuehrt das Profil in die Leseansicht (wie der Bericht-Knopf
  // an einer Besuchszeile) - Kontaktdaten, Geburtstag, Tarif und Notizen
  // stuenden sonst nur im Bearbeiten-Dialog, und der geht bei `read` nicht auf.
  content.querySelectorAll<HTMLElement>('[data-open-worker]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const worker = state.workers.find((item) => String(item.id) === btn.dataset.openWorker);
      if (worker) openStaffReadModal(worker);
    });
  });
  content.querySelector<HTMLInputElement>('#housekeeping-staff-month')?.addEventListener('change', async (event) => {
    state.staffLogMonth = (event.currentTarget as HTMLInputElement).value || todayKey().slice(0, 7);
    try {
      await loadStaffVisits();
      renderStaff(content);
    } catch (err) {
      reportLoadError(err);
    }
  });
  // Die Besuchszeilen (Bericht lesen; Bearbeiten, Bezahlen, Loeschen im
  // Mehr-Knopf) verdrahtet wireVisitRows - bei `read` nur den Bericht.
  wireVisitRows(content, state.staffVisits, async () => {
    await loadData();
    await loadStaffVisits();
    if (content.isConnected) renderStaff(content);
  });
  // Alles darunter schreibt. Die lesenden Wege - Person waehlen, Monat, Bericht -
  // stehen deshalb davor und haengen auch bei `read`.
  if (!readOnly()) wireStaffWrites(content);
  if (window.lucide) window.lucide.createIcons({ el: content });
}

function wireStaffWrites(content: HTMLElement) {
  content.querySelectorAll<HTMLElement>('[data-edit-worker]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const worker = state.workers.find((item) => String(item.id) === btn.dataset.editWorker) || null;
      housekeepingHooks.openStaffModal(worker, content);
    });
  });
}

export function renderStaffVisitLog(): Markup {
  const worker = state.workers.find((item) => String(item.id) === String(state.selectedStaffId));
  if (!worker) return nothing;
  const rows = state.staffVisits.map((visit) => {
    /* Die Zeile des Personal-Protokolls ist DIESELBE wie die der Übersicht -
     * die drei Aktionen sind der einzige Unterschied, und sie stehen in der
     * geteilten Bedienzone. Der Zahlstatus geht dabei nicht verloren: er steht
     * in der Metazeile, wo er die Zeile beschreibt, statt nur als Beschriftung
     * eines Knopfs, der ausgegraut ist. */
    return visitRow(visit, {
      dateText: dateText(visit.check_in, { weekday: true }),
      visitDate: dateText(visit.check_in),
      showWorker: false,
      className: 'housekeeping-staff-log-row',
    });
  });
  return html`
    <section class="housekeeping-section housekeeping-staff-log">
      <div class="housekeeping-section-heading">
        <div>
          <h2 class="u-section-title">${t('housekeeping.staffLogTitle', { name: worker.display_name })}</h2>
          <span>${t('housekeeping.staffLogHint')}</span>
        </div>
        <label class="housekeeping-field housekeeping-field--inline">
          <span>${t('housekeeping.filterMonth')}</span>
          <input id="housekeeping-staff-month" type="month" ${fieldDefault(state.staffLogMonth)}>
        </label>
      </div>
      <div class="housekeeping-card">
      <div class="housekeeping-staff-log-list">
        ${rows.length ? rows : html`<p class="housekeeping-muted">${t('housekeeping.noVisitReports')}</p>`}
      </div>
      </div>
    </section>
  `;
}
