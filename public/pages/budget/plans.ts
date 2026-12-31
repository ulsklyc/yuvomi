/**
 * Modul: Budgetplan-View (geplantes/geschätztes Budget, Discussion #468)
 * Zweck: Plan-Tab — Monats-Sparziel als Fortschrittsring, Ausgabenkategorien als
 *        Soll/Ist-Balken, Set/Edit/Delete via Modal. Monatsgebunden über die
 *        globale Budget-Monatsnavigation (ctx.month).
 */
import { api } from '/api.js';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldError } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { vibrate, isImeComposing } from '/utils/tactile.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { emptyStateHTML, mountLoadError } from '/utils/empty-state.ts';
import { amountToInput, parseAmountInput } from '/utils/money.ts';
import { amountFieldError } from '/utils/amount-field.ts';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { amountAttrs } from '/utils/amount-attrs.ts';
import { isNavModuleReadOnly } from '/permissions.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { optionalAttr } from './attrs.ts';
import { conversionText } from '/utils/budget-conversion.ts';
import { formatMonthLabel } from './format.ts';

interface BudgetCategoryOption {
  key: string;
  name?: string;
  [key: string]: any;
}

interface PlanRow {
  category: string;
  planned: number;
  actual: number;
  remaining: number;
  ratio: number;
  over: boolean | null;
  /** The month has an amount of its own (#1001). */
  own?: boolean;
  /** The steady amount, sent where it differs from `planned` or `own` is set. */
  steady?: number | null;
  [key: string]: any;
}

interface PlanSavings {
  planned: number;
  actual: number;
  remaining: number;
  ratio: number;
  met: boolean | null;
  income?: number;
  own?: boolean;
  steady?: number | null;
  [key: string]: any;
}

/** What a save or delete acts on: the viewed month alone, or the steady amount. */
type PlanScope = 'month' | 'steady';

interface PlansData {
  isCurrentMonth: boolean;
  /** Another month than the current one, measured against its own amounts. */
  recorded?: boolean;
  plans: PlanRow[];
  savings: PlanSavings | null;
  [key: string]: any;
}

interface PlansCtx {
  user?: any;
  currency: string;
  month: string;
  budgetMode: string;
  scope: string;
  formatAmount: (n: number, currency?: string) => string;
  categoryLabel: (category: any) => string;
  expenseCategories: BudgetCategoryOption[];
  categoryColor?: (category: string) => string | null;
  categoryTexture?: (category: string) => string | null;
  /** The days the answer covers (#2063). */
  onPeriod?: (period: { from: string; to: string }) => void;
}

interface PlansView {
  month: string;
  data: PlansData | null;
  error: unknown;
  ctx: PlansCtx | null;
  root: Element;
}

const view: PlansView = { month: '', data: null, error: false, ctx: null, root: null as unknown as Element };

/**
 * Darf dieser Nutzer Budgets setzen? (#1265 P7)
 *
 * Derselbe Modulname wie in budget.js - der Plan-Tab ist ein Teil davon, nur in
 * eigener Datei. Jede Zeile dieses Tabs war ein Knopf, der den Bearbeiten-Dialog
 * oeffnete, und jeder Weg darin schreibt (setzen, aendern, loeschen). Bei
 * `budget: read` bleibt der Tab eine Auskunft: Soll, Ist und Auslastung.
 */
function readOnly(): boolean {
  return isNavModuleReadOnly('budget');
}

export async function renderPlans(panel: Element | null, ctx: PlansCtx): Promise<void> {
  view.ctx = ctx;
  view.root = panel!;
  view.month = ctx.month;
  renderShell();
  await load();
}

function fmt(v: number): string { return view.ctx!.formatAmount(v); }

async function load(): Promise<void> {
  const body = view.root.querySelector<HTMLElement>('#budget-plan-body')!;
  // Gleiche Ladewahrnehmung wie im Budget-Tab statt leerer Fläche.
  if (body) {
    draw(body, html`${foreign(renderSkeletonList({ rows: 4, lines: 2 }))}`);
  }
  try {
    // Im personal-Modus rechnet der Plan gegen die gewaehlte Ansicht (Mein
    // Budget / Haushalt), wie Uebersicht und Berichte (#659).
    const scope = view.ctx?.budgetMode === 'personal' ? `&scope=${view.ctx!.scope}` : '';
    const res = await api.get(`/budget/plans?month=${view.month}${scope}`);
    view.data = res.data;
    view.error = false;
    if (res.data?.period) view.ctx?.onPeriod?.(res.data.period);
  } catch (err) {
    console.error('[Budget] plans load error:', err);
    view.data = null;
    // Das Fehlerobjekt selbst, nicht nur `true`: `mountLoadError` liest daraus
    // den Statuscode - die einzige Angabe, die dem Selbsthoster hier weiterhilft.
    view.error = err;
  }
  renderBody(body);
}

function renderShell(): void {
  draw(view.root, html`
    <div class="budget-plan app-page app-page--reading page-measure--narrow" data-composition="reading">
      <div id="budget-plan-body"></div>
    </div>
  `);
}

// Auslastung → Ton: unter Plan grün, knapp (>85 %) amber, über Plan rot.
//
// GENAU AUF PLAN IST KEINE WARNUNG (R20, Re-Critique 2026-10-17 A4 P3). Eine
// feste Miete ist am Monatsersten zu 100 % gebucht und bleibt es; sie stand den
// ganzen Monat in Bernstein mit Warndreieck, obwohl nichts mehr kommt. Amber
// heisst "kurz davor" - wer den Plan genau trifft, ist angekommen, nicht knapp.
function toneForRatio(ratio: number, over: boolean | null): 'over' | 'near' | 'under' {
  if (over) return 'over';
  if (ratio > 0.85 && ratio < 1) return 'near';
  return 'under';
}

function renderBody(body: HTMLElement): void {
  if (view.error) {
    body.replaceChildren();
    mountLoadError(body, {
      title: t('budget.statsError'),
      description: t('budget.statsErrorDescription'),
      error: view.error,
      retryLabel: t('budget.statsRetry'),
      onRetry: () => load(),
    });
    return;
  }

  const d = view.data!;
  draw(body, html`
    ${d.isCurrentMonth || d.recorded ? nothing : html`
      <p class="budget-plan__historic-note">
        <i data-lucide="info" class="icon-md" aria-hidden="true"></i>${t('budget.planHistoricNote')}
      </p>`}
    ${d.conversion ? html`<p class="budget-conversion-note">${conversionText(d.conversion)}</p>` : nothing}
    ${/* DER PLAN BEGINNT MIT DEM PLAN (R21 S7, Critique a4). Ohne Sparziel
          stand mobil zuerst die Aufforderung, eines zu setzen - eine 117px-
          Karte vor dem ersten Kategorie-Budget. Ein gesetztes Ziel ist Zustand
          und steht vorn; die Aufforderung steht hinter den Kategorien. Breit
          setzt das Raster sie ohnehin in die Seitenspalte (`dense`). */ nothing}
    ${d.savings ? renderSavingsCard(d.savings) : nothing}
    <div class="budget-plan__section">
      <!-- KEIN ZWEITES „+ BUDGET FESTLEGEN" IM KOERPER (Re-Critique
           2026-09-27, A5 / R10 L11): der Budget-FAB nennt auf diesem Reiter
           genau diese Handlung (TAB_CAPS.plan in budget.js) und ruft
           openAddPlan() direkt - ein Knopf fuer eine Handlung. -->
      <div class="budget-plan__section-head">
        <h2 class="budget-plan__section-title u-section-title">${t('budget.planCategoryBudgets')}</h2>
      </div>
      <div id="budget-plan-rows" class="row-carrier">${renderRows(d.plans)}</div>
    </div>
    ${d.savings ? nothing : renderSavingsCard(d.savings)}
  `);
  wire(body);
}

function renderSavingsCard(savings: PlanSavings | null): Markup {
  // DIE ANTWORT FOLGT DEM DATENSATZ (#1253): ein gesetztes Sparziel ist Zustand
  // und bleibt - als Karte, nicht als Knopf. Ein nicht gesetztes ist nur die
  // Aufforderung, eines zu setzen, und die faellt bei `budget: read` weg.
  const ro = readOnly();
  if (!savings) {
    if (ro) return nothing;
    return html`
      <button type="button" class="budget-plan-savings budget-plan-savings--empty" id="budget-plan-savings">
        <div class="budget-plan-savings__prompt">
          <i data-lucide="piggy-bank" aria-hidden="true"></i>
          <div>
            <div class="budget-plan-savings__prompt-title">${t('budget.planSavingsSetTitle')}</div>
            <div class="budget-plan-savings__prompt-desc">${t('budget.planSavingsSetDesc')}</div>
          </div>
        </div>
        <span class="budget-plan-savings__prompt-cta">${t('budget.planSetGoal')} <i data-lucide="chevron-right" aria-hidden="true"></i></span>
      </button>`;
  }

  const ratio = Math.max(0, Math.min(1, savings.ratio));
  const pct = Math.round(savings.ratio * 100);
  // Sparziel: erreichen/übertreffen ist gut (grün), knapp darunter amber, im Minus rot.
  const tone = savings.met == null
    ? 'near'
    : savings.met ? 'under' : (savings.actual < 0 ? 'over' : 'near');
  const R = 52, C = 2 * Math.PI * R;
  const dash = (ratio * C).toFixed(2);

  const status = savings.met == null
    ? ''
    : savings.met
      ? t('budget.planSavingsMet')
      : savings.actual < 0
        ? t('budget.planSavingsNegative')
        : t('budget.planSavingsShort', { amount: fmt(Math.max(0, savings.remaining)) });

  // lit bindet keinen Tag-Namen: Kasten (`read`) und Knopf teilen den Inhalt.
  const inner = html`
      <div class="budget-plan-savings__ring">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle class="budget-plan-savings__ring-track" cx="60" cy="60" r="${R}" fill="none" stroke-width="10" />
          <circle class="budget-plan-savings__ring-fill" cx="60" cy="60" r="${R}" fill="none" stroke-width="10"
                  stroke-linecap="round" stroke-dasharray="${dash} ${C.toFixed(2)}"
                  transform="rotate(-90 60 60)" />
        </svg>
        <span class="budget-plan-savings__ring-pct">${pct}%</span>
      </div>
      <div class="budget-plan-savings__detail">
        <div class="budget-plan-savings__label">${t('budget.planSavingsGoal')}</div>
        <div class="budget-plan-savings__amounts">
          <strong>${fmt(savings.actual)}</strong>
          <span>/ ${fmt(savings.planned)}</span>
        </div>
        ${status ? html`<div class="budget-plan-savings__status budget-plan-savings__status--${tone}">${status}</div>` : nothing}
        ${savings.own ? html`<div class="budget-plan-savings__status">${t('budget.planOwnMonth')}</div>` : nothing}
      </div>
      ${ro ? nothing : html`<i data-lucide="pencil" class="budget-plan-savings__edit" aria-hidden="true"></i>
      <span class="sr-only">${t('budget.planEditAction')}</span>`}`;
  return ro
    ? html`<div class="budget-plan-savings budget-plan-savings--tone-${tone} budget-plan-savings--static">${inner}</div>`
    : html`<button type="button" class="budget-plan-savings budget-plan-savings--tone-${tone}" id="budget-plan-savings">${inner}</button>`;
}

function renderRows(plans: PlanRow[]): Markup | Markup[] {
  const ro = readOnly();
  if (!plans.length) {
    // „Lege pro Kategorie ein Budget fest" ist eine Anleitung zu einem Weg,
    // den es bei `budget: read` nicht gibt - der Titel allein ist die Auskunft.
    return html`${foreign(emptyStateHTML({
      className: 'budget-plan__empty',
      icon: 'target',
      title: t('budget.planEmptyTitle'),
      description: ro ? '' : t('budget.planEmptyDesc'),
    }))}`;
  }
  // Die Zeile wird bei `budget: read` vom Knopf zum Kasten: Soll, Ist und Rest
  // sind die Auskunft, das „Bearbeiten" dahinter ist der Schreibweg.
  return plans.map((p: PlanRow) => {
    const tone = toneForRatio(p.ratio, p.over);
    const pct = Math.max(0, Math.min(100, Math.round(p.ratio * 100)));
    // over === null: vergangener Monat, kein Urteil (#1005). Ein „noch X uebrig"
    // waere hier falsch - der Plan von heute galt damals nicht.
    const foot = p.over === null
      ? ''
      : p.over
        ? t('budget.planOverBy', { amount: fmt(Math.abs(p.remaining)) })
        : t('budget.planLeft', { amount: fmt(Math.max(0, p.remaining)) });
    // DIE KATEGORIE BEHAELT IHRE FARBE (Critique 2026-10-16, D9): der Balken
    // traegt die Identitaetsfarbe der Kategorie wie in Uebersicht und
    // Statistik; der ZUSTAND (knapp, ueber Plan) steht als Text mit Icon in der
    // Fusszeile, nicht als umgefaerbter Balken. Vorher war „Wohnen" hier amber.
    const fill = view.ctx!.categoryColor?.(p.category);
    const texture = view.ctx!.categoryTexture?.(p.category) ?? null;
    const stateIcon = p.over === null ? '' : p.over ? 'circle-alert' : tone === 'near' ? 'triangle-alert' : '';
    // lit bindet keinen Tag-Namen: Kasten (`read`) und Knopf teilen den Inhalt.
    const inner = html`
        <div class="budget-plan-row__top">
          <span class="budget-plan-row__label">${view.ctx!.categoryLabel(p.category)}</span>
          <span class="budget-plan-row__amounts"><strong>${fmt(p.actual)}</strong> / ${fmt(p.planned)}</span>
          ${ro ? nothing : html`<i data-lucide="pencil" class="budget-plan-row__edit icon-sm" aria-hidden="true"></i>`}
        </div>
        <div class="budget-plan-row__track">
          <div class="budget-plan-row__fill" style="--plan-scale:${pct / 100}"></div>
        </div>
        ${foot ? html`<div class="budget-plan-row__foot">${stateIcon ? html`<i data-lucide="${stateIcon}" class="icon-sm" aria-hidden="true"></i>` : nothing}<span>${foot}</span></div>` : nothing}
        ${p.own ? html`<div class="budget-plan-row__foot"><span>${t('budget.planOwnMonth')}</span></div>` : nothing}
        ${ro ? nothing : html`<span class="sr-only">${t('budget.planEditAction')}</span>`}`;
    const paint = [optionalAttr('style', fill ? `--plan-fill:${fill}` : ''), optionalAttr('data-texture', texture ?? '')];
    return ro
      ? html`<div class="budget-plan-row budget-plan-row--tone-${tone} budget-plan-row--static" data-category="${p.category}" ${paint[0]} ${paint[1]}>${inner}</div>`
      : html`<button type="button" class="budget-plan-row budget-plan-row--tone-${tone}" data-category="${p.category}" ${paint[0]} ${paint[1]}>${inner}</button>`;
  });
}

function wire(body: Element): void {
  // Alle drei Verdrahtungen hier schreiben - ein `return` nimmt nichts Lesendes
  // mit. Das Markup oben traegt bei `read` ohnehin keinen Haken mehr; dies ist
  // der Riegel fuer einen Knoten aus einem aelteren Render.
  if (readOnly()) return;
  body.querySelector('#budget-plan-savings')?.addEventListener('click', () =>
    openPlanEditor({ category: '__savings__', savings: true }));
  body.querySelectorAll<HTMLElement>('.budget-plan-row').forEach((row) =>
    row.addEventListener('click', () => openPlanEditor({ category: row.dataset.category as string })));
}

// Kategorie-Auswahl für einen neuen Plan (nur Kategorien ohne bestehenden Plan).
// Der Weg dorthin ist der Budget-FAB (budget.js addHandler, Reiter „plan").
// Ohne geladenen Plan (Laden laeuft oder schlug fehl) gibt es nichts, wogegen
// die freien Kategorien zu rechnen waeren - dann tut der Knopf nichts.
export function openAddPlan(): void {
  if (readOnly()) return;
  if (!view.data || !view.ctx) return;
  const planned = new Set((view.data?.plans || []).map((p) => p.category));
  const options = (view.ctx!.expenseCategories || []).filter((c) => !planned.has(c.key));
  if (!options.length) {
    // 'info' ist kein gestylter Toast-Typ (es gibt nur success/danger/warning) —
    // der Aufruf landete stumm im Default-Stil. Neutrale Meldung, also 'default'.
    showToast(t('budget.planAllCategoriesBudgeted'), 'default');
    return;
  }
  const optionItems = options.map((c) =>
    html`<option value="${c.key}">${view.ctx!.categoryLabel(c)}</option>`);
  const month = view.month;
  const content = html`
      <div class="form-group">
        <label class="form-label" for="plan-category">${t('budget.categoryLabel')}</label>
        <select class="form-input" id="plan-category">${optionItems}</select>
      </div>
      ${planScopeField(month, view.data.isCurrentMonth ? 'steady' : 'month')}
      ${planAmountField('')}
      <div class="modal-panel__footer modal-panel__footer--plain">
        <div></div>
        <div class="modal-panel__footer-group">
          <button class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button class="btn btn--primary" id="plan-save">${t('common.add')}</button>
        </div>
      </div>`;
  openModal({
    staged: true, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: t('budget.planAddBudget'),
    mount: (body: HTMLElement) => draw(body, content),
    onSave: (panel: HTMLElement) => {
      panel.querySelector<HTMLInputElement>('#plan-amount')?.focus();
      const save = () => savePlan(panel, panel.querySelector<HTMLSelectElement>('#plan-category')!.value, month);
      panel.querySelector('#plan-save')!.addEventListener('click', save);
      bindEnter(panel, save);
    },
  });
}

// Bestehenden Plan bzw. Sparziel bearbeiten (mit Löschen).
function openPlanEditor({ category, savings = false }: { category: string; savings?: boolean }): void {
  if (readOnly()) return;
  const month = view.month;
  const row = savings ? view.data?.savings : view.data?.plans?.find((p) => p.category === category);
  const title = savings ? t('budget.planSavingsGoal') : view.ctx!.categoryLabel(category);
  // What each scope holds: the month is measured against `planned`, the steady
  // amount differs from it where the answer says so.
  const amounts: Record<PlanScope, number | null> = {
    month: row?.planned ?? null,
    steady: row?.steady !== undefined ? row.steady : row?.planned ?? null,
  };
  const initial: PlanScope = row?.own || !view.data!.isCurrentMonth ? 'month' : 'steady';
  // Only what exists in the chosen scope can be removed from it.
  const removable = (scope: PlanScope) => (scope === 'month' ? !!row?.own : amounts.steady != null);
  const content = html`
      ${savings ? html`<p class="form-hint" style="margin-bottom:var(--space-3)">${t('budget.planSavingsHint')}</p>` : nothing}
      ${planScopeField(month, initial)}
      ${planAmountField(amounts[initial] ?? '')}
      <div class="modal-panel__footer modal-panel__footer--plain">
        ${removable('month') || removable('steady') ? html`<button type="button" class="btn btn--danger-outline" id="plan-delete" ?hidden=${!removable(initial)}>
          <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
        </button>` : html`<div></div>`}
        <div class="modal-panel__footer-group">
          <button class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button class="btn btn--primary" id="plan-save">${t('common.save')}</button>
        </div>
      </div>`;
  openModal({
    title,
    mount: (body: HTMLElement) => draw(body, content),
    onSave: (panel: HTMLElement) => {
      const input = panel.querySelector<HTMLInputElement>('#plan-amount')!;
      input.focus();
      input.select();
      const scopeSelect = panel.querySelector<HTMLSelectElement>('#plan-scope')!;
      let shown = initial;
      scopeSelect.addEventListener('change', () => {
        const scope = scopeOf(panel);
        const text = (value: number | null) => amountToInput(value ?? '', view.ctx!.currency);
        // A typed amount stays; an untouched one follows the choice.
        if (input.value === text(amounts[shown])) input.value = text(amounts[scope]);
        shown = scope;
        const remove = panel.querySelector<HTMLElement>('#plan-delete');
        if (remove) remove.hidden = !removable(scope);
      });
      panel.querySelector('#plan-delete')?.addEventListener('click', (e) => {
        const btn = e.currentTarget as HTMLButtonElement;
        if (btn.disabled) return;        // Doppel-Klick-Schutz gegen doppeltes DELETE
        btn.disabled = true;
        const scope = scopeOf(panel);
        deletePlan(category, scope, month, amounts[scope]).finally(() => { btn.disabled = false; });
      });
      const save = () => savePlan(panel, category, month, amounts);
      panel.querySelector('#plan-save')!.addEventListener('click', save);
      bindEnter(panel, save);
    },
  });
}

function scopeOf(panel: HTMLElement): PlanScope {
  return panel.querySelector<HTMLSelectElement>('#plan-scope')?.value === 'month' ? 'month' : 'steady';
}

function planScopeField(month: string, selected: PlanScope): Markup {
  return html`
    <div class="form-group">
      <label class="form-label" for="plan-scope">${t('budget.planScopeLabel')}</label>
      <select class="form-input" id="plan-scope">
        <option value="steady" ?selected=${selected === 'steady'}>${t('budget.planScopeSteady')}</option>
        <option value="month" ?selected=${selected === 'month'}>${t('budget.planScopeMonth', { month: formatMonthLabel(month) })}</option>
      </select>
    </div>`;
}

function planPath(category: string, scope: PlanScope, month: string): string {
  const base = `/budget/plans/${encodeURIComponent(category)}`;
  return scope === 'month' ? `${base}/months/${month}` : base;
}

function planAmountField(value: number | string): Markup {
  return html`
    <div class="form-group">
      <label class="form-label" for="plan-amount">${t('budget.planMonthlyAmount')}${foreign(REQUIRED_MARK)}</label>
      <input id="plan-amount" class="form-input" ${amountAttrs(view.ctx!.currency, value)} required />
    </div>`;
}

function bindEnter(panel: HTMLElement, fn: () => void): void {
  panel.querySelector<HTMLInputElement>('#plan-amount')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !isImeComposing(e)) { e.preventDefault(); fn(); }
  });
}

async function savePlan(panel: HTMLElement, category: string, month: string,
  originals: Record<PlanScope, number | null> | null = null): Promise<void> {
  if (readOnly()) return;
  const scope = scopeOf(panel);
  // Fehler am Feld statt als ortloser Toast (geteiltes Muster, Critique P1),
  // mit dem benannten Grund (D1): gruppiert, keine Zahl, nicht positiv oder
  // mehr Stellen, als die Waehrung kennt. Ein unangetasteter Bestandswert,
  // der schon vorher neben dem Raster lag, bleibt speicherbar.
  const problem = amountFieldError(panel.querySelector<HTMLInputElement>('#plan-amount'), view.ctx!.currency, {
    required: true,
    // 0 is an amount for one month ("nothing this time"), not a steady one.
    sign: scope === 'month' ? 'nonNegative' : 'positive',
    original: originals?.[scope] ?? null,
  });
  if (problem) {
    reportFieldError(...problem);
    return;
  }
  const amount = parseAmountInput(panel.querySelector<HTMLInputElement>('#plan-amount')!.value);
  const btn = panel.querySelector<HTMLButtonElement>('#plan-save')!;
  // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der Anfrage
  // aufgegangen ist (#1997).
  const modalContext = captureModalContext();
  btn.disabled = true;
  try {
    await api.put(planPath(category, scope, month), { amount });
    vibrate(10);
    closeModal({ force: true, context: modalContext });
    await reloadAfterSave(() => load());
    refocusAfterRender();
    showToast(t('budget.planSavedToast'), 'success');
  } catch (err) {
    console.error('[Budget] plan save error:', err);
    btn.disabled = false;
    showToast(t('budget.loadError'), 'danger');
  }
}

// Löschen mit Undo statt Bestätigungsdialog: ein Plan ist eine Zahl, kein Datum
// mit Verlauf — er ist in zwei Klicks wieder gesetzt und reißt nichts mit sich.
// Damit folgt der Plan-Tab demselben Modell wie Einträge, Darlehen und Raten;
// eine Vorab-Bestätigung bleibt nur, wo Löschen kaskadiert (Konten).
async function deletePlan(category: string, scope: PlanScope, month: string, previous: number | null): Promise<void> {
  if (readOnly()) return;
  const modalContext = captureModalContext();
  try {
    await api.delete(planPath(category, scope, month));
    vibrate(10);
    closeModal({ force: true, context: modalContext });
    await load();
    refocusAfterRender();
    showToast(t('budget.planRemovedToast'), 'default', 5000, async () => {
      if (previous == null) return;
      try {
        await api.put(planPath(category, scope, month), { amount: previous });
        await reloadAfterSave(() => load());
        refocusAfterRender();
      } catch (err) {
        console.error('[Budget] plan restore error:', err);
        showToast(t('common.unknownError'), 'danger');
      }
    });
  } catch (err) {
    console.error('[Budget] plan delete error:', err);
    showToast(t('budget.loadError'), 'danger');
  }
}

/**
 * Messflaeche fuer die Nur-lesen-Regel (#1265 P7): die drei Renderer sind reine
 * Funktionen ueber `view`, das der Test mit `ctx` fuellt.
 */
export const __test: Record<string, any> = { readOnly, renderSavingsCard, renderRows, view, openAddPlan, openPlanEditor, toneForRatio };
