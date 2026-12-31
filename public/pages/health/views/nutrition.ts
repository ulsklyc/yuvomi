/**
 * The nutrition area: today and the entries.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { personSwitcherMarkup } from '/utils/health-person-switcher.ts';
import { NUTRIENTS, nutrientProgress } from '/utils/health-nutrition.ts';
import { healthState } from '../state.ts';
import type { NutritionEntryRow } from '../types.ts';

/** Eine Eintragszeile, wie die Zeilenliste ihre Naehrwert-Spalten liest (NUTRIENTS keyed). */
export type NutritionEntryFields = NutritionEntryRow & Record<string, unknown>;

/** Die Tagesbilanz, wie /health/nutrition/summary sie liefert (totals + target je Naehrstoff). */
type NutritionSummary = {
  totals?: Record<string, number | null>;
  target?: Record<string, number | null> | null;
};
import { areaEmptyHtml, areaLoadingMarkup, mountAreaLoadError } from '../common.ts';
import { fmtNum } from '../format.ts';
import { canEditFor, readOnly } from '../access.ts';
import { nutrition } from './nutrition-model.ts';
import { readOnlyBannerMarkup, wirePersonSwitcher } from '../ui-parts.ts';
import { beginLoad, withoutPendingDeletes } from '../undo-delete.ts';
import { openNutritionModal, openNutritionTargetModal } from '../dialogs/nutrition.ts';
import { refreshHealthFab } from '../fab.ts';
import { adoptSessionPerson, beginPersonRead, loadHealthMembers } from './vitals.ts';

export function maybeMountNutrition(activeRoute: string) {
  if (activeRoute !== '/health/nutrition') return;
  const root = healthState._container?.querySelector<HTMLElement>('[data-nutrition-root]');
  if (!root) return;
  adoptSessionPerson(nutrition);
  if (nutrition.root === root && nutrition.loaded) return;
  nutrition.root = root;
  mountNutrition();
}

async function mountNutrition() {
  draw(nutrition.root!, areaLoadingMarkup('nutrition', 'chart'));

  try {
    await loadHealthMembers(nutrition, healthState.healthUser);
    const current = await loadNutritionData();
    nutrition.loaded = true;
    if (!current) return;
    nutrition.error = false;
  } catch (err) {
    console.error('[Health] nutrition mount error:', err);
    nutrition.error = err;
  }
  nutrition.loaded = true;
  renderNutritionShell();
}

/** @returns false when a newer read or another person came meanwhile; the newer read draws */
async function loadNutritionData() {
  const query = nutrition.personId ? `?user_id=${encodeURIComponent(nutrition.personId)}` : '';
  // Der Tag fuer die Bilanz wird NICHT hier bestimmt: `todayKey()` im Browser
  // folgt der Geraetezone, der Server folgt der Haushaltszone - und die Zeile
  // im Tagebuch traegt die Haushaltszone. Ohne `date` antwortet die Route mit
  // ihrem eigenen `todayKey()`, und das ist der richtige Tag.
  const load = beginLoad('nutrition');
  const isCurrent = beginPersonRead(nutrition);
  let entries, summary;
  try {
    [entries, summary] = await Promise.all([
      api.get(`/health/nutrition/entries${query}`),
      api.get(`/health/nutrition/summary${query}`),
    ]);
  } catch (err) {
    if (!isCurrent()) return false;
    throw err;
  }
  if (!isCurrent()) return false;
  nutrition.entries = withoutPendingDeletes('nutrition', entries.data || [], load);
  nutrition.summary = summary.data || null;
  return true;
}

async function switchNutritionPerson() {
  try {
    if (!await loadNutritionData()) return;
    nutrition.error = false;
  } catch (err) {
    console.error('[Health] nutrition load error:', err);
    nutrition.error = err;
  }
  renderNutritionShell();
}

export async function reloadNutrition() {
  try {
    if (!await loadNutritionData()) return;
    nutrition.error = false;
  } catch (err) {
    console.error('[Health] nutrition reload error:', err);
    nutrition.error = err;
  }
  renderNutritionShell();
}

export function renderNutritionShell() {
  if (!nutrition.root?.isConnected) return;

  if (nutrition.error) {
    nutrition.root.replaceChildren();
    mountAreaLoadError(nutrition, 'nutrition', mountNutrition);
    return;
  }

  const own = canEditFor(nutrition.personId, nutrition.meId);
  const entries = [...nutrition.entries].sort((a, b) =>
    String(b.consumed_at).localeCompare(String(a.consumed_at)));

  draw(nutrition.root, html`
    ${foreign(personSwitcherMarkup(nutrition.members, nutrition.personId, nutrition.meId,
      { menuId: 'health-person-menu-nutrition', label: t('health.nutrition.personsLabel') }))}
    ${readOnlyBannerMarkup(nutrition.members, nutrition.personId, own, nutrition.meId)}
    ${/* EIN LEERZUSTAND JE BEREICH (R22 D12; R24 Critique G5 P3-6): ohne einen
         Eintrag und ohne Ziel standen „Noch kein Tagesziel gesetzt." + „Ziel
         setzen" UND darunter der Leerzustand - zwei Leerzustaende uebereinander.
         Der Ziel-Abschnitt kommt mit dem ersten Eintrag (oder steht, sobald
         ein Ziel gesetzt ist). */ nothing}
    ${entries.length || nutrition.summary?.target ? nutritionTodaySectionMarkup(own) : nothing}
    ${entries.length
      ? html`<h3 class="health-nutrition__entries-title u-section-title">${t('health.nutrition.entriesTitle')}</h3>
      <ul class="health-nutrition-row-list">${entries.map((row) => nutritionRowMarkup(row as NutritionEntryFields, own))}</ul>`
      // DER LEERZUSTAND DER BEREICHE (R22, D12) mit der Anlege-Aktion.
      : areaEmptyHtml('/health/nutrition', {
        action: own && !readOnly() ? { id: 'nutrition-add-first', label: t('health.nutrition.add') } : null,
      })}
  `);
  wireNutrition();
  nutrition.root.querySelector('[data-action="nutrition-add-first"]')?.addEventListener('click', () => openNutritionModal(null));
  refreshHealthFab();
}

/** "Heute" - die Summen gegen das Ziel. Der Kern dieses Tabs. */
function nutritionTodaySectionMarkup(own: boolean) {
  const summary = nutrition.summary as NutritionSummary | null;
  if (!summary) return nothing;
  const target = summary.target;

  // KEIN ZIEL IST NICHT ZIEL NULL. Steht gar keine Zeile da, sagt der Abschnitt
  // das und bietet an, eines zu setzen - statt acht Balken "0 von 0" zu zeigen,
  // was wie ein erreichtes Ziel aussaehe.
  const body = target
    ? html`<ul class="health-nutrition-progress">${NUTRIENTS.map((n) => nutritionProgressRowMarkup(n, summary))}</ul>`
    // EINE FLUCHT (Critique 2026-10-16): der zentrierte Leerhinweis stand
    // ueber einer linksbuendigen Erklaerung - zwei Achsen in drei Zeilen. Beide
    // Saetze stehen jetzt links unter dem Abschnittstitel.
    : html`<div class="health-nutrition-today__none">
         <p class="health-nutrition-today__none-title">${t('health.nutrition.targetNone')}</p>
         <p class="form-hint">${t('health.nutrition.targetNoneHint')}</p>
       </div>`;

  const editBtn = own
    ? html`<button type="button" class="btn btn--secondary btn--sm" data-nutrition-target
         >${t(target ? 'health.nutrition.targetEdit' : 'health.nutrition.targetSet')}</button>`
    : nothing;

  return html`
    <section class="health-nutrition-today">
      <div class="health-nutrition-today__head">
        <h3 class="u-section-title">${t('health.nutrition.todayTitle')}</h3>
        ${editBtn}
      </div>
      ${body}
    </section>`;
}

export function nutritionProgressRowMarkup(nutrient: (typeof NUTRIENTS)[number], summary: NutritionSummary) {
  const value = Number(summary.totals?.[nutrient.key] ?? 0);
  const goal = summary.target?.[nutrient.key] ?? null;
  const progress = nutrientProgress(value, goal);
  const unit = t(nutrient.unitKey);
  const label = t(nutrient.labelKey);

  const text = progress.hasTarget
    ? t('health.nutrition.ofTarget', { value: fmtNum(value), target: fmtNum(goal), unit })
    : t('health.nutrition.noTargetValue', { value: fmtNum(value), unit });

  // `aria-label` traegt denselben Satz wie die sichtbare Zeile: der Balken ist
  // ein Bild des Textes daneben, keine zusaetzliche Information.
  const bar = progress.hasTarget
    ? html`<span class="health-nutrition-progress__bar${progress.over ? ' health-nutrition-progress__bar--over' : ''}"
             role="img" aria-label="${`${label}: ${text}`}">
         <span class="health-nutrition-progress__fill" style="--nutrition-scale:${progress.ratio}"></span>
       </span>`
    : nothing;

  return html`
    <li class="health-nutrition-progress__row">
      <span class="health-nutrition-progress__label">${label}</span>
      ${bar}
      <span class="health-nutrition-progress__value">${text}</span>
    </li>`;
}

export function nutritionRowMarkup(row: NutritionEntryFields, own: boolean) {
  const meta = [];
  if (row.meal_type) meta.push(t(`health.nutrition.meal.${row.meal_type}`));
  for (const n of NUTRIENTS) {
    // NUR ANGEGEBENE WERTE. Ein `null` bleibt weg statt als "0 g" dazustehen -
    // die Mahlzeit hat nicht null Gramm Fett, es hat nur niemand eingetragen.
    if (row[n.key] === null || row[n.key] === undefined) continue;
    meta.push(`${t(n.labelKey)} ${fmtNum(row[n.key])} ${t(n.unitKey)}`);
  }
  const metaHtml = meta.length
    ? html`<span class="health-nutrition-row__meta">${meta.map((m) => html`<span class="health-nutrition-row__chip">${m}</span>`)}</span>`
    : nothing;
  const noteHtml = row.note ? html`<span class="health-nutrition-row__note">${row.note}</span>` : nothing;
  // DIE ZEILE OEFFNET (R23 S11b, wie Trainings-Log seit S9): der Koerper ist
  // der Knopf, sein Name ist der Inhalt (Mahlzeit, Zeitpunkt, Werte).
  const body = html`
        <span class="health-nutrition-row__head">
          <span class="list-row__name health-nutrition-row__title">${row.title}</span>
          <span class="health-nutrition-row__when">${nutritionWhenText(row.consumed_at)}</span>
        </span>
        ${metaHtml}
        ${noteHtml}`;
  const main = own
    ? html`<button type="button" class="list-row__main list-row__main--interactive health-nutrition-row__body" data-nutrition-edit="${row.id}">${body}</button>`
    : html`<span class="list-row__main health-nutrition-row__body">${body}</span>`;
  return html`
    <li class="list-row health-nutrition-row" data-entry-id="${row.id}">
      ${main}
    </li>`;
}

/**
 * `consumed_at` ist WANDUHRZEIT, kein Instant.
 *
 * Deshalb wird der String zerlegt statt durch `new Date()` geschickt: ein
 * `new Date('2026-09-21T23:30')` liest die Zeit in der GERAETEZONE und ergibt
 * beim Formatieren je nach Reisetaetigkeit einen anderen Tag als den, an dem
 * jemand gegessen hat.
 */
function nutritionWhenText(consumedAt: string) {
  const raw = String(consumedAt || '');
  const day = raw.slice(0, 10);
  const time = raw.slice(11, 16);
  return time ? `${dateText(day)} ${time}` : dateText(day);
}

function wireNutrition() {
  installPopoverMenus(nutrition.root!);
  wirePersonSwitcher(nutrition, switchNutritionPerson);

  // Der Riegel vor den schreibenden Verdrahtungen dieses Tabs (#1265).
  if (readOnly()) return;

  nutrition.root!.querySelector('[data-nutrition-target]')?.addEventListener('click', () => openNutritionTargetModal());

  nutrition.root!.querySelectorAll<HTMLElement>('[data-nutrition-edit]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.nutritionEdit);
      const row = nutrition.entries.find((r) => r.id === id);
      if (row) openNutritionModal(row as NutritionEntryFields);
    }));
}
