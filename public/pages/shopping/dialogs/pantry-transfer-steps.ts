/**
 * Part of the shopping page; step-by-step stock row chooser for moving
 * checked shopping items into Pantry (#1630).
 *
 * Unlike the default bulk dialog, this mode processes one checked shopping
 * item per step:
 *   - Plain word filter finds candidate stock rows (no similarity score),
 *     with the exact match preselected and a search field for all stock rows.
 *   - Nothing is merged without explicit user confirmation.
 *   - Each step books immediately via POST /pantry/import-shopping (using
 *     `target_item_id` for an existing row or `create_new: true` for a new
 *     row). Splitting one purchase across several rows stays possible.
 *   - Once a shopping item is fully placed, the client removes it through
 *     DELETE /shopping/{listId}/items/checked with its id, the path that keeps
 *     the purchase history. The pantry route never touches shopping tables.
 *   - Closing mid-split asks once and offers "create the remainder as a new
 *     row". A reduced quantity is NEVER written back to the shopping item.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t, getNumberFormat } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { openModal, closeModal, askOverModal, captureModalContext } from '/components/modal/index.ts';
import { mountFooter } from '/components/modal/footer.ts';
import { refreshKitchenBadges } from '/utils/kitchen-tabs.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { randomIdempotencyKey, doseOutcomeUnknown as outcomeUnknown } from '/utils/health-meds.ts';
import { showToast } from '/utils/toast-show.ts';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { PANTRY_UNITS, convertPantryQuantity, normalizePantryQuantity, pantryQuantityLabel } from '/shared/pantry-units.ts';
import {
  filterPantryCandidateRows,
  isExactMatchRow,
  preselectExactMatchRow,
} from '/utils/pantry-row-filter.ts';
import type { PantryRowCandidate } from '/utils/pantry-row-filter.ts';
import { shopHooks, state } from '../state.ts';
import { pantryUnitWords, parseShoppingQuantity } from '../quantity.ts';
import { readOnly } from '../access.ts';
import { checkedOf } from '../sync.ts';
import { renderTabs } from '../views/tabs.ts';
import type { ShoppingItem } from '../types.ts';

export type PantryStockForSteps = {
  items: PantryRowCandidate[];
  locations: { id: number | string; name: string }[];
};

type StepChoice =
  | { kind: 'existing'; itemId: number }
  | { kind: 'new' };

export type StepSessionState = {
  queue: ShoppingItem[];
  index: number;
  /** What the shopping item says was bought; `named` when it names a unit itself. */
  bought: { quantity: number; unit: string; named: boolean };
  remainingQty: number;
  /** The chosen unit does not convert ("3 packs" in kg): the first booking is all of it. */
  remainderUnknown: boolean;
  entryQty: number;
  entryUnit: string;
  newLocationId: string;
  expiresOn: string;
  search: string;
  choice: StepChoice | null;
  placedForCurrentItem: number;
  /** Shopping items with at least one booking - what the closing toast counts. */
  bookedCount: number;
  busy: boolean;
  error: string;
};

type MidSplitDecision = 'create-new' | 'close-anyway' | 'keep';

/**
 * True when the raw shopping quantity text explicitly names a known unit word
 * (e.g. "2 pcs", "500 g"), false for empty text or a bare number ("2").
 */
export function hasExplicitUnitText(raw: string | null | undefined, unitWords: Map<string, string>): boolean {
  const text = String(raw ?? '').trim();
  if (!text) return false;
  const match = text.match(/^\D*[\d.,٬٫٠-٩۰-۹]+\s*([\p{L}]+\.?)/u);
  if (!match) return false;
  const word = match[1].toLocaleLowerCase().replace(/\.$/, '');
  return unitWords.has(word);
}

function defaultLocationForItem(item: ShoppingItem, pantry: PantryStockForSteps): string {
  const counts = new Map<string, number>();
  for (const row of pantry.items) {
    if (row.location_id == null || row.category !== item.category) continue;
    const key = String(row.location_id);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (best) return best[0];
  return pantry.locations.length ? String(pantry.locations[0].id) : '';
}

function formatQty(value: number): string {
  return String(normalizePantryQuantity(value, { fallback: 0 }));
}

/** Amount and unit as the pantry writes them: number format of the region, unit in the right number. */
function amountText(value: number, unit: string): string {
  return pantryQuantityLabel(value, unit, { t, formatNumber: (n) => getNumberFormat({ maximumFractionDigits: 2 }).format(n) });
}

function unitLabel(unit: string): string {
  const key = `pantry.units.${unit}`;
  const label = t(key);
  return label === key ? unit : label;
}

function initStepForItem(
  session: StepSessionState,
  pantry: PantryStockForSteps,
  unitWords: Map<string, string>,
): void {
  const item = session.queue[session.index];
  if (!item) return;
  const parsed = parseShoppingQuantity(item.quantity, unitWords);
  const explicitUnit = hasExplicitUnitText(item.quantity, unitWords);
  const candidates = filterPantryCandidateRows(pantry.items, item.name, '');
  const preselected = preselectExactMatchRow(candidates, item.name, parsed.unit, explicitUnit);

  session.remainingQty = normalizePantryQuantity(parsed.quantity, { fallback: 1 });
  session.entryQty = session.remainingQty;
  session.entryUnit = preselected && !explicitUnit ? preselected.unit : parsed.unit;
  session.bought = { quantity: session.remainingQty, unit: session.entryUnit, named: explicitUnit };
  session.remainderUnknown = false;
  session.newLocationId = defaultLocationForItem(item, pantry);
  session.expiresOn = '';
  session.search = '';
  session.choice = preselected ? { kind: 'existing', itemId: preselected.id } : { kind: 'new' };
  session.placedForCurrentItem = 0;
  session.error = '';
}

export function createStepSession(
  checked: ShoppingItem[],
  pantry: PantryStockForSteps,
  unitWords: Map<string, string>,
): StepSessionState {
  const session: StepSessionState = {
    queue: checked.map((item) => ({ ...item })),
    index: 0,
    bought: { quantity: 1, unit: 'pcs', named: false },
    remainingQty: 1,
    remainderUnknown: false,
    entryQty: 1,
    entryUnit: 'pcs',
    newLocationId: '',
    expiresOn: '',
    search: '',
    choice: null,
    placedForCurrentItem: 0,
    bookedCount: 0,
    busy: false,
    error: '',
  };
  initStepForItem(session, pantry, unitWords);
  return session;
}

/**
 * Another unit before the first booking. What was bought is converted; where the
 * item names no unit its number stands. The amount follows unless one was typed.
 */
export function setEntryUnit(session: StepSessionState, unit: string): void {
  const typed = session.entryQty !== session.remainingQty;
  const { quantity, unit: from, named } = session.bought;
  const whole = named ? convertPantryQuantity(quantity, from, unit) : quantity;
  const rounded = normalizePantryQuantity(whole ?? 0, { fallback: 0 });
  session.entryUnit = unit;
  session.remainderUnknown = rounded <= 0;
  if (session.remainderUnknown) {
    // "4 g" in kg is nothing the pantry can store: not 4 kg either.
    if (whole !== null && !typed) session.entryQty = 0;
    return;
  }
  session.remainingQty = rounded;
  if (!typed) session.entryQty = rounded;
}

/**
 * True when a typed best-before date can be stored: on a new row, or on a
 * chosen row that has none. A row that carries a date keeps it on the server,
 * so the field is not offered there instead of dropping the input silently.
 */
function takesExpiry(session: StepSessionState, pantry: PantryStockForSteps): boolean {
  const choice = session.choice;
  if (choice?.kind !== 'existing') return true;
  const { itemId } = choice;
  return !pantry.items.find((row) => row.id === itemId)?.expires_on;
}

/**
 * Pure helper computing the exact POST /pantry/import-shopping item payload
 * for the current step, or an inline error string when invalid.
 */
export function buildStepPayload(
  session: StepSessionState,
  pantry: PantryStockForSteps,
): { payload: Record<string, unknown> } | { error: string } {
  const item = session.queue[session.index];
  if (!item) return { error: t('common.errorGeneric') };
  const qty = normalizePantryQuantity(session.entryQty, { fallback: 0 });
  if (!Number.isFinite(qty) || qty <= 0) {
    return { error: t('shopping.toPantryNothing') };
  }
  if (!session.choice) {
    return { error: t('shopping.toPantryNothing') };
  }
  if (session.choice.kind === 'existing') {
    const { itemId } = session.choice;
    const target = pantry.items.find((row) => row.id === itemId);
    if (!target) return { error: t('common.errorGeneric') };
    if (target.unit !== session.entryUnit) {
      return {
        error: t('shopping.toPantryStepUnitMismatchError', {
          targetUnit: unitLabel(target.unit),
          entryUnit: unitLabel(session.entryUnit),
        }),
      };
    }
    return {
      payload: {
        shopping_item_id: item.id,
        quantity: qty,
        unit: session.entryUnit,
        target_item_id: target.id,
        expires_on: takesExpiry(session, pantry) ? session.expiresOn || null : null,
      },
    };
  }
  return {
    payload: {
      shopping_item_id: item.id,
      quantity: qty,
      unit: session.entryUnit,
      location_id: Number(session.newLocationId) || null,
      expires_on: session.expiresOn || null,
      create_new: true,
    },
  };
}

/**
 * Apply a completed step booking to the local pantry snapshot so subsequent
 * splits and items immediately see the updated quantities and new rows.
 */
function applyBookingToLocalPantry(
  pantry: PantryStockForSteps,
  item: ShoppingItem,
  session: StepSessionState,
  qty: number,
  change: { pantry_item_id?: number; kind?: string; quantity_added?: number; expires_set?: boolean } | undefined,
): void {
  if (!change || !change.pantry_item_id) return;
  if (change.kind === 'merged') {
    const row = pantry.items.find((r) => r.id === change.pantry_item_id);
    if (row) {
      row.quantity = normalizePantryQuantity(Number(row.quantity) + Number(change.quantity_added ?? qty), { fallback: 0 });
      if (change.expires_set && session.expiresOn) row.expires_on = session.expiresOn;
    }
    return;
  }
  if (change.kind === 'added') {
    const locId = Number(session.newLocationId) || null;
    const loc = locId == null ? null : pantry.locations.find((l) => String(l.id) === String(locId));
    pantry.items.push({
      id: change.pantry_item_id,
      name: item.name,
      quantity: qty,
      unit: session.entryUnit,
      location_id: locId,
      location_name: loc?.name ?? null,
      expires_on: session.expiresOn || null,
    });
  }
}

/**
 * Remove a fully placed shopping item. The pantry route never touches shopping
 * tables. False when the item stays on the list: it is in stock already, so the
 * user is told to remove it there. One that another device unticked or removed
 * meanwhile is not deleted; the list refreshes itself.
 */
async function removeFinishedShoppingItem(item: ShoppingItem, listId: number | string | null, container: HTMLElement): Promise<boolean> {
  const stillListed = () => {
    showToast(t('shopping.toPantryStepStillListed', { name: item.name }), 'danger', 10000);
    return false;
  };
  if (readOnly()) return stillListed();
  try {
    const res = await api.delete(`/shopping/${listId}/items/checked`, { body: JSON.stringify({ ids: [item.id] }) });
    if (!res?.deleted) return true;
    shopHooks.acknowledgeOwnChange?.(res);
  } catch {
    return stillListed();
  }
  const beforeLen = state.items.length;
  state.items = state.items.filter((i) => i.id !== item.id);
  if (state.items.length < beforeLen) {
    if (listId != null) shopHooks.updateListCounter?.(Number(listId), -1, -1);
    shopHooks.updateItemsList?.(container);
    renderTabs(container);
  }
  return true;
}

/**
 * Ask the user what to do with a half-distributed item when closing mid-split.
 * Never writes a reduced quantity back to the shopping item.
 */
function askMidSplitClose(item: ShoppingItem, remainingQty: number, entryUnit: string): Promise<MidSplitDecision> {
  return askOverModal(() => new Promise<MidSplitDecision>((resolve) => {
    let settled = false;
    const finish = (decision: MidSplitDecision) => {
      if (settled) return;
      settled = true;
      resolve(decision);
    };

    const body = html`
      <p class="pantry-step__midsplit-body">
        ${t('shopping.toPantryStepMidSplitBody', {
          name: item.name,
          remaining: amountText(remainingQty, entryUnit),
        })}
      </p>
      <div class="modal-panel__footer modal-panel__footer--plain pantry-step__midsplit-footer">
        <button type="button" class="btn btn--secondary" data-midsplit="keep">${t('shopping.toPantryStepMidSplitKeep')}</button>
        <button type="button" class="btn btn--secondary" data-midsplit="close">${t('shopping.toPantryStepMidSplitClose')}</button>
        <button type="button" class="btn btn--primary" data-midsplit="create-new">${t('shopping.toPantryStepMidSplitCreateNew')}</button>
      </div>`;

    const handle = openModal({
      title: t('shopping.toPantryStepMidSplitTitle'),
      size: 'sm',
      dirtyGuard: false,
      mount: (el: HTMLElement) => draw(el, body),
      onClose: () => finish('keep'),
      onSave(panel) {
        panel.querySelector('[data-midsplit="create-new"]')?.addEventListener('click', () => {
          finish('create-new');
          handle.close({ force: true });
        });
        panel.querySelector('[data-midsplit="close"]')?.addEventListener('click', () => {
          finish('close-anyway');
          handle.close({ force: true });
        });
        panel.querySelector('[data-midsplit="keep"]')?.addEventListener('click', () => {
          finish('keep');
          handle.close({ force: true });
        });
      },
    });
  }));
}

/**
 * The rows offered for the current item: the word filter (or the search), and
 * always the chosen row, so a search can never hide what "Book" would write to.
 */
function offeredRows(session: StepSessionState, pantry: PantryStockForSteps): PantryRowCandidate[] {
  const item = session.queue[session.index];
  const rows = filterPantryCandidateRows(pantry.items, item.name, session.search);
  const choice = session.choice;
  if (choice?.kind !== 'existing' || rows.some((row) => row.id === choice.itemId)) return rows;
  const chosen = pantry.items.find((row) => row.id === choice.itemId);
  return chosen ? [chosen, ...rows] : rows;
}

function rowsMarkup(
  session: StepSessionState,
  pantry: PantryStockForSteps,
  locationLabel: (name: string) => string,
): Markup {
  const item = session.queue[session.index];
  const rows = offeredRows(session, pantry);
  if (!rows.length) return html`<p class="pantry-step__empty">${t('shopping.toPantryStepNoMatches')}</p>`;

  return html`${rows.map((row) => {
    const selected = session.choice?.kind === 'existing' && session.choice.itemId === row.id;
    const exact = isExactMatchRow(item.name, row.name);
    const mismatch = row.unit !== session.entryUnit;
    const locText = row.location_name ? locationLabel(row.location_name) : t('pantry.unlocated');
    const expiryText = row.expires_on ? dateText(row.expires_on) : t('shopping.toPantryStepNoExpiry');

    return html`
      <label class="pantry-step__option ${selected ? 'pantry-step__option--selected' : ''} ${mismatch ? 'pantry-step__option--mismatch' : ''}" data-row-id="${row.id}">
        <input class="pantry-step__radio" type="radio" name="pantry-step-target" ${fieldDefault(String(row.id))} ?checked=${selected}>
        <span class="pantry-step__option-main">
          <span class="pantry-step__option-title">
            <span class="pantry-step__option-name">${row.name}</span>
            ${exact ? html`<span class="pantry-step__badge">${t('shopping.toPantryStepExactMatch')}</span>` : nothing}
            ${mismatch ? html`<span class="pantry-step__badge pantry-step__badge--warn">${t('shopping.toPantryStepUnitMismatch')}</span>` : nothing}
          </span>
          <span class="pantry-step__option-meta">
            <span>${locText}</span>
            <span>${expiryText}</span>
            <span>${amountText(row.quantity, row.unit)}</span>
          </span>
        </span>
      </label>`;
  })}`;
}

/**
 * The dialog for one item. Drawn when the item or what was booked changes;
 * typing, searching and choosing update it in place (rowsMarkup, syncChoice),
 * so focus and the phone keyboard stay where they are.
 */
function stepMarkup(
  session: StepSessionState,
  pantry: PantryStockForSteps,
  locationLabel: (name: string) => string,
): Markup {
  const item = session.queue[session.index];
  if (!item) return nothing;
  const selectedNew = session.choice?.kind === 'new';
  const placed = session.placedForCurrentItem > 0;

  const unitOptions = PANTRY_UNITS.map((u) => html`
    <option value="${u}" ?selected=${u === session.entryUnit}>${unitLabel(u)}</option>
  `);
  const locationOptions = [
    html`<option value="" ?selected=${session.newLocationId === ''}>${t('pantry.unlocated')}</option>`,
    ...pantry.locations.map((loc) => html`
      <option value="${loc.id}" ?selected=${String(loc.id) === session.newLocationId}>${locationLabel(loc.name)}</option>
    `),
  ];
  const searchLabel = t('shopping.toPantryStepSearch');

  const canSkip = !placed && session.index + 1 < session.queue.length;

  return html`
    <div class="pantry-step" data-item-id="${item.id}">
      <div class="pantry-step__header" tabindex="-1">
        <span class="pantry-step__progress">${t('shopping.toPantryStepProgress', { current: session.index + 1, total: session.queue.length })}</span>
        <strong class="pantry-step__item-name">${item.name}${item.quantity ? html` <span class="pantry-step__item-raw">(${item.quantity})</span>` : nothing}</strong>
      </div>

      ${placed ? html`
        <p class="pantry-step__split-status" role="status">
          ${t('shopping.toPantryStepSplitStatus', {
            placed: amountText(session.placedForCurrentItem, session.entryUnit),
            remaining: amountText(session.remainingQty, session.entryUnit),
          })}
        </p>
      ` : nothing}

      <div class="pantry-step__fields">
        <div class="form-group">
          <label class="form-label" for="pantry-step-qty">${t('pantry.quantityLabel')}</label>
          <input id="pantry-step-qty" class="form-input pantry-step__qty" type="number" min="0" step="any" inputmode="decimal"
                 ${fieldDefault(formatQty(session.entryQty))}>
        </div>
        <div class="form-group">
          <label class="form-label" for="pantry-step-unit">${t('pantry.unitLabel')}</label>
          <!-- Fixed once something is booked: the remainder is counted in this unit. -->
          <select id="pantry-step-unit" class="form-input" ?disabled=${placed}>${unitOptions}</select>
        </div>
      </div>

      <div class="pantry-step__search">
        ${foreign(renderPageSearch({
          id: 'pantry-step-search',
          label: searchLabel,
          placeholder: searchLabel,
          value: session.search,
          clearLabel: t('common.searchClear'),
        }))}
      </div>

      <fieldset class="pantry-step__candidates">
        <legend class="sr-only">${t('shopping.toPantryStepMode')}</legend>
        <div class="pantry-step__rows">${rowsMarkup(session, pantry, locationLabel)}</div>

        <label class="pantry-step__option pantry-step__option--new ${selectedNew ? 'pantry-step__option--selected' : ''}">
          <input class="pantry-step__radio" type="radio" name="pantry-step-target" value="__new" ?checked=${selectedNew}>
          <span class="pantry-step__option-main">
            <span class="pantry-step__option-name">${t('shopping.toPantryStepCreateNew')}</span>
            <span class="pantry-step__option-meta">${t('shopping.toPantryStepCreateNewHint')}</span>
          </span>
        </label>
      </fieldset>

      <div class="form-group pantry-step__location-group" ?hidden=${!selectedNew}>
        <label class="form-label" for="pantry-step-location">${t('pantry.locationLabel')}</label>
        <select id="pantry-step-location" class="form-input">${locationOptions}</select>
      </div>
      <div class="form-group pantry-step__expires-field" ?hidden=${!takesExpiry(session, pantry)}>
        <label class="form-label" for="pantry-step-expires">${t('shopping.toPantryStepBestBefore')}</label>
        <yuvomi-datepicker type="date" id="pantry-step-expires" label="${t('shopping.toPantryStepBestBefore')}" value="${session.expiresOn}"></yuvomi-datepicker>
      </div>

      <p class="pantry-step__error" role="alert" ?hidden=${!session.error}>${session.error}</p>
    </div>

    <div class="modal-panel__footer modal-panel__footer--plain">
      <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
      ${canSkip ? html`<button type="button" class="btn btn--secondary" id="pantry-step-skip">${t('shopping.toPantryStepSkip')}</button>` : nothing}
      <button type="button" class="btn btn--primary" id="pantry-step-confirm">${t('shopping.toPantryStepBook')}</button>
    </div>`;
}

/** The parts of an open step that change without a redraw. */
function stepView(
  session: StepSessionState,
  localPantry: PantryStockForSteps,
  locationLabel: (name: string) => string,
  body: () => HTMLElement | null,
) {
  // The dialog lifts the footer out of the body onto the panel: search there.
  const find = <T extends HTMLElement>(selector: string) =>
    (body()?.closest('.modal-panel') ?? body())?.querySelector<T>(selector) ?? null;

  const showError = (message: string) => {
    session.error = message;
    const el = find('.pantry-step__error');
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
  };

  const setBusy = (busy: boolean) => {
    session.busy = busy;
    // What was sent is what the answer is counted against.
    const step = find('.pantry-step');
    if (step) step.inert = busy;
    for (const id of ['#pantry-step-confirm', '#pantry-step-skip']) {
      const button = find<HTMLButtonElement>(id);
      if (button) button.disabled = busy;
    }
  };

  /** Marks the chosen option and shows the fields that belong to it. */
  const syncChoice = () => {
    for (const radio of body()?.querySelectorAll<HTMLInputElement>('.pantry-step__radio') ?? []) {
      radio.closest('.pantry-step__option')?.classList.toggle('pantry-step__option--selected', radio.checked);
    }
    const location = find('.pantry-step__location-group');
    if (location) location.hidden = session.choice?.kind !== 'new';
    const expires = find('.pantry-step__expires-field');
    if (expires) expires.hidden = !takesExpiry(session, localPantry);
  };

  const wireRadios = (root: ParentNode) => {
    for (const radio of root.querySelectorAll<HTMLInputElement>('.pantry-step__radio')) {
      radio.addEventListener('change', () => {
        session.choice = radio.value === '__new'
          ? { kind: 'new' }
          : { kind: 'existing', itemId: Number(radio.value) };
        showError('');
        syncChoice();
      });
    }
  };

  const paintRows = () => {
    const rows = find('.pantry-step__rows');
    if (!rows) return;
    draw(rows, rowsMarkup(session, localPantry, locationLabel));
    wireRadios(rows);
  };

  return { find, showError, setBusy, wireRadios, paintRows };
}

/**
 * The chosen row went away or changed its unit on another device: read the stock
 * again. A row that is gone is no longer offered. Answers the sentence to show.
 */
async function refusedTarget(err: unknown, session: StepSessionState, localPantry: PantryStockForSteps): Promise<string> {
  const sentence = errorSentence(err, 'common.errorGeneric');
  const reason = (err as { data?: { reason?: string } })?.data?.reason;
  if (reason !== 'pantry_target_not_found' && reason !== 'pantry_unit_mismatch') return sentence;
  const choice = session.choice;
  if (choice?.kind !== 'existing') return sentence;
  const others = localPantry.items.filter((row) => row.id !== choice.itemId);
  localPantry.items = reason === 'pantry_target_not_found' ? others
    : await api.get('/pantry').then((res) => res.data as PantryRowCandidate[], () => others);
  if (!localPantry.items.some((row) => row.id === choice.itemId)) {
    session.choice = { kind: 'new' };
    return sentence;
  }
  const built = buildStepPayload(session, localPantry);
  return 'error' in built ? built.error : sentence;
}

export function openPantryTransferSteps(
  checked: ShoppingItem[],
  pantry: PantryStockForSteps,
  container: HTMLElement,
  locationLabel: (name: string) => string,
): void {
  if (!checked.length) return;
  const listId = state.activeListId;
  const unitWords = pantryUnitWords(PANTRY_UNITS);
  const localPantry: PantryStockForSteps = {
    items: pantry.items.map((row) => ({ ...row })),
    locations: pantry.locations.map((loc) => ({ ...loc })),
  };
  const session = createStepSession(checked, localPantry, unitWords);
  let askingMidSplit = false;
  let bodyEl: HTMLElement | null = null;
  let modalContext: ReturnType<typeof captureModalContext> | null = null;
  // One Idempotency-Key per booking, as in the take dialog: a second tap after an
  // answer that never came must not book twice.
  let attempt = { key: '', sent: '' };
  let stillListed = false;

  const { find, showError, setBusy, wireRadios, paintRows } = stepView(session, localPantry, locationLabel, () => bodyEl);

  const paint = () => {
    if (!bodyEl) return;
    draw(bodyEl, stepMarkup(session, localPantry, locationLabel));
    wireControls(bodyEl);
    // The redrawn footer replaces the one on the panel; on the first draw openModal does this.
    const panel = bodyEl.closest<HTMLElement>('.modal-panel');
    if (panel && modalContext) mountFooter(panel);
    setBusy(session.busy);
  };

  /** A new item or a new remainder: redraw, and keep the keyboard in the dialog. */
  const paintStep = () => {
    paint();
    find('.pantry-step__header')?.focus?.();
  };

  const advanceOrFinish = async () => {
    // Skip what another device has unticked or removed in the meantime.
    const open = (id: number) => state.items.some((i) => i.id === id && checkedOf(i));
    session.index += 1;
    while (session.index < session.queue.length && !open(session.queue[session.index].id)) {
      session.index += 1;
    }
    if (session.index >= session.queue.length) {
      closeModal({ force: true, context: modalContext });
      // A success would clear the warning that an item is still on the list.
      if (session.bookedCount > 0 && !stillListed) {
        showToast(t('shopping.toPantryDone', { count: session.bookedCount }), 'success');
      }
      return;
    }
    initStepForItem(session, localPantry, unitWords);
    paintStep();
  };

  /** One booking, one request. False when the server skipped the item. */
  const book = async (item: ShoppingItem, payload: Record<string, unknown>): Promise<boolean> => {
    const sent = JSON.stringify(payload);
    if (attempt.sent !== sent) attempt = { key: randomIdempotencyKey(), sent };
    let res;
    try {
      res = await api.post('/pantry/import-shopping', { list_id: listId, items: [payload] }, { headers: { 'Idempotency-Key': attempt.key } });
      // A 200 whose body broke off (#3307): booked or not, nobody knows.
      if (!res?.data) throw Object.assign(new Error('The take-over answered without a readable receipt.'), { status: 0 });
    } catch (err) {
      if (!outcomeUnknown(err as { status?: number })) attempt = { key: '', sent: '' };
      throw err;
    }
    attempt = { key: '', sent: '' };
    if (!((res.data?.added ?? 0) + (res.data?.merged ?? 0))) return false;
    const qty = Number(payload.quantity);
    applyBookingToLocalPantry(localPantry, item, session, qty, res.data?.changes?.[0]);
    refreshKitchenBadges();
    if (session.placedForCurrentItem === 0) session.bookedCount += 1;
    session.placedForCurrentItem = normalizePantryQuantity(session.placedForCurrentItem + qty, { fallback: 0 });
    session.remainingQty = session.remainderUnknown ? 0
      : normalizePantryQuantity(Math.max(0, session.remainingQty - qty), { fallback: 0 });
    return true;
  };

  const bookCurrentStep = async () => {
    if (session.busy) return;
    const item = session.queue[session.index];
    if (!item) return;

    const built = buildStepPayload(session, localPantry);
    if ('error' in built) {
      showError(built.error);
      return;
    }

    setBusy(true);
    showError('');
    try {
      if (!await book(item, built.payload)) {
        setBusy(false);
        showError(t('shopping.toPantryNothing'));
        return;
      }

      if (session.remainingQty <= 0) {
        if (!await removeFinishedShoppingItem(item, listId, container)) stillListed = true;
        session.busy = false;
        await advanceOrFinish();
        return;
      }

      session.busy = false;
      session.entryQty = session.remainingQty;
      session.expiresOn = '';
      session.search = '';
      paintStep();
    } catch (err) {
      session.error = await refusedTarget(err, session, localPantry);
      session.busy = false;
      paint();
    }
  };

  // Every way out that the user takes (Cancel, X, Escape, backdrop, swipe,
  // Back) asks here first. False keeps the dialog open.
  const handleBeforeClose = async (): Promise<boolean> => {
    // A booking is on its way: the remainder is not known yet.
    if (askingMidSplit || session.busy) return false;
    if (session.placedForCurrentItem <= 0 || session.remainingQty <= 0) return true;
    const item = session.queue[session.index];
    if (!item) return true;

    askingMidSplit = true;
    try {
      const decision = await askMidSplitClose(item, session.remainingQty, session.entryUnit);
      if (decision === 'keep') return false;
      if (decision === 'close-anyway') return true;

      // The remainder becomes a new row, then the finished shopping item is
      // removed (never patched to a smaller quantity).
      setBusy(true);
      const stored = await book(item, {
        shopping_item_id: item.id,
        quantity: session.remainingQty,
        unit: session.entryUnit,
        location_id: Number(session.newLocationId) || null,
        expires_on: session.expiresOn || null,
        create_new: true,
      });
      if (!stored) {
        setBusy(false);
        showError(t('shopping.toPantryNothing'));
        return false;
      }
      // Busy until the dialog is gone: the amount in the field is booked already.
      if (await removeFinishedShoppingItem(item, listId, container) && !stillListed) {
        showToast(t('shopping.toPantryDone', { count: session.bookedCount }), 'success');
      }
      return true;
    } catch (err) {
      setBusy(false);
      showError(errorSentence(err, 'common.errorGeneric'));
      return false;
    } finally {
      askingMidSplit = false;
    }
  };

  const wireControls = (root: HTMLElement) => {
    root.querySelector('#pantry-step-qty')?.addEventListener('input', (e: Event) => {
      session.entryQty = Number((e.currentTarget as HTMLInputElement).value);
      showError('');
    });
    root.querySelector('#pantry-step-unit')?.addEventListener('change', (e: Event) => {
      setEntryUnit(session, (e.currentTarget as HTMLSelectElement).value);
      const amount = find<HTMLInputElement>('#pantry-step-qty');
      if (amount) amount.value = formatQty(session.entryQty);
      showError('');
      paintRows();
    });
    root.querySelector('#pantry-step-expires')?.addEventListener('change', (e: Event) => {
      session.expiresOn = (e.currentTarget as HTMLInputElement).value;
    });
    root.querySelector('#pantry-step-location')?.addEventListener('change', (e: Event) => {
      session.newLocationId = (e.currentTarget as HTMLSelectElement).value;
    });
    wirePageSearch(root, {
      id: 'pantry-step-search',
      delay: 0,
      onQuery: (query) => {
        session.search = query;
        paintRows();
      },
    });
    wireRadios(root);
    root.querySelector('#pantry-step-skip')?.addEventListener('click', () => {
      if (session.busy || session.placedForCurrentItem > 0) return;
      void advanceOrFinish();
    });
    root.querySelector('#pantry-step-confirm')?.addEventListener('click', () => {
      void bookCurrentStep();
    });
  };

  openModal({
    title: t('shopping.toPantryTitle'),
    size: 'lg',
    dirtyGuard: false,
    beforeClose: handleBeforeClose,
    mount: (body: HTMLElement) => {
      bodyEl = body;
      paint();
    },
    onSave() {
      modalContext = captureModalContext();
    },
  });
}
