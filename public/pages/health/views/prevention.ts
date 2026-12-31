/**
 * The prevention area: due list and records.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { DATE_STATUS_ALERT_DAYS } from '/utils/date-status.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { personSwitcherMarkup } from '/utils/health-person-switcher.ts';
import { healthState } from '../state.ts';
import type { PreventionRecordRow } from '../types.ts';

/** Eine Zeile der Faellig-Liste (GET /health/prevention/due, server/services/prevention-due.js). */
type PreventionDueRow = PreventionRecordRow & {
  type_name: string;
  icon: string;
  due_on: string;
  days_left: number;
};
import { areaEmptyHtml, areaLoadingMarkup, mountAreaLoadError } from '../common.ts';
import { canEditFor, readOnly } from '../access.ts';
import { loadPreventionTypes, prevention } from './prevention-model.ts';
import { readOnlyBannerMarkup, wirePersonSwitcher } from '../ui-parts.ts';
import { beginLoad, withoutPendingDeletes } from '../undo-delete.ts';
import { openPreventionModal } from '../dialogs/prevention.ts';
import { refreshHealthFab } from '../fab.ts';
import { adoptSessionPerson, beginPersonRead, loadHealthMembers } from './vitals.ts';

export function maybeMountPrevention(activeRoute: string) {
  if (activeRoute !== '/health/prevention') return;
  const root = healthState._container?.querySelector<HTMLElement>('[data-prevention-root]');
  if (!root) return;
  adoptSessionPerson(prevention);
  if (prevention.root === root && prevention.loaded) return;
  prevention.root = root;
  mountPrevention();
}

async function mountPrevention() {
  draw(prevention.root!, areaLoadingMarkup('prevention', 'list'));

  try {
    await loadHealthMembers(prevention, healthState.healthUser);
    await loadPreventionTypes();
    const current = await loadPreventionData();
    prevention.loaded = true;
    if (!current) return;
    prevention.error = false;
  } catch (err) {
    console.error('[Health] prevention mount error:', err);
    prevention.error = err;
  }
  prevention.loaded = true;
  renderPreventionShell();
}

/** @returns false when a newer read or another person came meanwhile; the newer read draws */
async function loadPreventionData() {
  const query = prevention.personId ? `?user_id=${encodeURIComponent(prevention.personId)}` : '';
  const load = beginLoad('prevention');
  const isCurrent = beginPersonRead(prevention);
  let records, due;
  try {
    [records, due] = await Promise.all([
      api.get(`/health/prevention/records${query}`),
      api.get(`/health/prevention/due${query}`),
    ]);
  } catch (err) {
    if (!isCurrent()) return false;
    throw err;
  }
  if (!isCurrent()) return false;
  prevention.records = withoutPendingDeletes('prevention', records.data || [], load);
  prevention.due = due.data || [];
  return true;
}

async function switchPreventionPerson() {
  try {
    if (!await loadPreventionData()) return;
    prevention.error = false;
  } catch (err) {
    console.error('[Health] prevention load error:', err);
    prevention.error = err;
  }
  renderPreventionShell();
}

export async function reloadPrevention() {
  try {
    if (!await loadPreventionData()) return;
    prevention.error = false;
  } catch (err) {
    console.error('[Health] prevention reload error:', err);
    prevention.error = err;
  }
  renderPreventionShell();
}

/** Anzeigename eines Datensatzes: der aktuelle Typname (lebt mit einer
 *  Umbenennung mit) oder, wenn der Typ geloescht wurde, die name-Momentaufnahme. */
function preventionRecordLabel(record: PreventionRecordRow) {
  const type = prevention.types.find((t2) => t2.id === record.type_id);
  return type?.name || record.name || '';
}

function preventionTypeIcon(record: PreventionRecordRow) {
  const type = prevention.types.find((t2) => t2.id === record.type_id);
  return type?.icon || 'syringe';
}

export function renderPreventionShell() {
  if (!prevention.root?.isConnected) return;

  if (prevention.error) {
    prevention.root.replaceChildren();
    mountAreaLoadError(prevention, 'prevention', mountPrevention);
    return;
  }

  const own = canEditFor(prevention.personId, prevention.meId);
  const byType = new Map();
  for (const record of prevention.records) {
    const key = record.type_id ?? `name:${record.name}`;
    if (!byType.has(key)) byType.set(key, []);
    byType.get(key).push(record);
  }
  const groups = [...byType.values()].sort((a, b) => String(b[0].given_on).localeCompare(String(a[0].given_on)));

  draw(prevention.root, html`
    ${foreign(personSwitcherMarkup(prevention.members, prevention.personId, prevention.meId,
      { menuId: 'health-person-menu-prevention', label: t('health.prevention.personsLabel') }))}
    ${readOnlyBannerMarkup(prevention.members, prevention.personId, own, prevention.meId)}
    ${preventionDueSectionMarkup()}
    ${groups.length
      ? html`<div class="health-prevention__records">${groups.map((rows) => preventionGroupMarkup(rows, own))}</div>`
      // DER LEERZUSTAND DER BEREICHE (R22, D12): Glyphe, Titel, Satz und
      // die Anlege-Aktion - ruhig (sekundaer), der FAB bleibt der Weg mit
      // Inhalt. Bis R22 ohne Aktion (D5, 2026-10-16), als einziger Bereich
      // neben Naehrwerten mit Glyphe; jetzt sprechen alle leeren Bereiche so.
      : areaEmptyHtml('/health/prevention', {
        action: own && !readOnly() ? { id: 'prevention-add-first', label: t('health.prevention.add') } : null,
      })}
  `);
  wirePrevention();
  prevention.root.querySelector('[data-action="prevention-add-first"]')?.addEventListener('click', () => openPreventionModal(null));
  refreshHealthFab();
}

/** "Faellig/ueberfaellig"-Abschnitt - nur, wenn es etwas zu zeigen gibt. */
function preventionDueSectionMarkup() {
  const items = ([...prevention.due] as PreventionDueRow[]).sort((a, b) => a.days_left - b.days_left);
  if (!items.length) return nothing;
  return html`
    <h3 class="health-prevention__due-title u-section-title">${t('health.prevention.dueTitle')}</h3>
    <ul class="health-prevention-due-list">${items.map(preventionDueRowMarkup)}</ul>`;
}

function preventionDueRowMarkup(item: PreventionDueRow) {
  const overdue = item.days_left < 0;
  const soon = !overdue && item.days_left <= DATE_STATUS_ALERT_DAYS;
  const tone = overdue ? 'overdue' : soon ? 'soon' : 'ok';
  const text = overdue
    ? t('health.prevention.overdueDays', { count: Math.abs(item.days_left) })
    : item.days_left === 0
      ? t('health.prevention.dueToday')
      : t('health.prevention.dueInDays', { count: item.days_left });
  return html`
    <li class="health-prevention-due-row health-prevention-due-row--${tone}">
      <span class="health-prevention-due-row__icon" aria-hidden="true"><i data-lucide="${item.icon || 'syringe'}"></i></span>
      <span class="health-prevention-due-row__body">
        <span class="health-prevention-due-row__name">${item.type_name}</span>
        <span class="health-prevention-due-row__date">${dateText(item.due_on)}</span>
      </span>
      <span class="health-prevention-due-row__chip">${text}</span>
    </li>`;
}

function preventionGroupMarkup(rows: PreventionRecordRow[], own: boolean) {
  const sorted = [...rows].sort((a, b) => String(b.given_on).localeCompare(String(a.given_on)));
  const label = preventionRecordLabel(sorted[0]);
  const icon = preventionTypeIcon(sorted[0]);
  return html`
    <div class="health-prevention-group">
      <h3 class="health-prevention-group__title">
        <i data-lucide="${icon}" aria-hidden="true"></i>
        <span>${label}</span>
      </h3>
      <ul class="health-prevention-row-list">${sorted.map((r) => preventionRowMarkup(r, own))}</ul>
    </div>`;
}

export function preventionRowMarkup(row: PreventionRecordRow, own: boolean) {
  const meta = [];
  if (row.dose_number != null) meta.push(t('health.prevention.field.doseShort', { value: row.dose_number }));
  if (row.provider) meta.push(row.provider);
  if (row.batch) meta.push(row.batch);
  // Eigene Klassen statt health-activity-row* (Review #1256): dieselben Regeln
  // heute (siehe health.css), aber eine Aenderung an Aktivitaeten soll die
  // Vorsorge-Zeilen nicht mehr stillschweigend mitziehen, und umgekehrt.
  const metaHtml = meta.length
    ? html`<span class="health-prevention-row__meta">${meta.map((m) => html`<span class="health-prevention-row__chip">${m}</span>`)}</span>`
    : nothing;
  const noteHtml = row.note ? html`<span class="health-prevention-row__note">${row.note}</span>` : nothing;
  // DIE ZEILE OEFFNET (R23 S11b, wie Trainings-Log und Messungen seit S9):
  // der Koerper ist der Knopf und streckt sich ueber die Zeile
  // (`.list-row__main--interactive`, list-row.css) - vorher war ein Stift am
  // Ende das einzige Ziel. Sein Name ist der Inhalt der Zeile; die Impfung
  // nennt die Gruppenueberschrift darueber.
  const body = html`
        <span class="health-prevention-row__head">
          <span class="health-prevention-row__when">${dateText(row.given_on)}</span>
        </span>
        ${metaHtml}
        ${noteHtml}`;
  const main = own
    ? html`<button type="button" class="list-row__main list-row__main--interactive health-prevention-row__body" data-prevention-edit="${row.id}">${body}</button>`
    : html`<span class="list-row__main health-prevention-row__body">${body}</span>`;
  return html`
    <li class="list-row health-prevention-row" data-record-id="${row.id}">
      ${main}
    </li>`;
}

export function wirePrevention() {
  installPopoverMenus(prevention.root!);
  wirePersonSwitcher(prevention, switchPreventionPerson);

  // Der Riegel vor der einen schreibenden Verdrahtung dieses Tabs (#1265).
  if (readOnly()) return;

  prevention.root!.querySelectorAll<HTMLElement>('[data-prevention-edit]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.preventionEdit);
      const row = prevention.records.find((r) => r.id === id);
      if (row) openPreventionModal(row);
    }));
}
