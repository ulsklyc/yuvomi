/**
 * Modul: Budget-Tracker – Budgetplan (Discussion #468)
 * Zweck: geplantes/geschätztes Monatsbudget je Ausgabenkategorie + Sparziel; Plan-vs-Ist.
 */

import express from 'express';
import { validateRequest } from '../../api/validate-request.ts';
import * as db from '../../db.js';
import { num, collectErrors } from '../../api/formats.ts';
import { budgetPeriod, budgetPeriodDays, budgetMonthOf } from '../../../public/shared/budget-period.ts';
import { householdAmounts } from '../../services/budget-household-amount.ts';
import { budgetMonthStart } from '../../services/budget-month-start.js';
import { monthPlan, setSteadyAmount, setMonthAmount } from '../../services/budget-plan-amounts.ts';
import {
  bookedOnly, cents, budgetToday, validExpenseCategoryKeys, budgetFilter, budgetCategoryExpr,
} from './helpers.js';

const router = express.Router();

// Reservierter Kategorie-Schlüssel für das Monats-Sparziel in budget_plans.
// '__savings__' kann nicht mit einem echten Kategorie-Slug kollidieren (slugify
// entfernt Unterstriche an den Rändern nicht, aber Nutzerkategorien sind lesbare
// Wörter; zusätzlich validiert das Schreiben gegen die echten Kategorie-Keys).
export const BUDGET_SAVINGS_KEY = '__savings__';

const HOUSEHOLD_WIDE = Object.freeze({
  f: Object.freeze({ clause: '', params: Object.freeze([]) }),
  c: Object.freeze({ expr: 'category', params: Object.freeze([]) }),
});

/** Prueft den Kontext von computePlanProgress; wirft bei fehlendem oder halbem. */
function planContext(context) {
  const { filter, categoryExpr, householdWide } = context || {};
  const isFilter = filter && typeof filter.clause === 'string' && Array.isArray(filter.params);
  const isExpr = categoryExpr && typeof categoryExpr.expr === 'string' && categoryExpr.expr !== ''
    && Array.isArray(categoryExpr.params);
  if (householdWide === true && filter === undefined && categoryExpr === undefined) return HOUSEHOLD_WIDE;
  if (householdWide === undefined && isFilter && isExpr) return { f: filter, c: categoryExpr };
  throw new TypeError('computePlanProgress: context needs { filter, categoryExpr } '
    + 'from budgetFilter()/budgetCategoryExpr(), or an explicit { householdWide: true }');
}

/**
 * Berechnet Plan-vs-Ist für einen Monat.
 * Plan = der Betrag dieses Monats je Ausgabenkategorie; Ist = tatsächliche Ausgaben
 * des Monats (positiv dargestellt). Das Sparziel vergleicht den geplanten Betrag
 * mit dem Netto-Saldo (Einnahmen − Ausgaben) des Monats.
 *
 * **Welcher Betrag gilt (#1001):** services/budget-plan-amounts.ts.
 *
 * **Ein Urteil (`over`/`met`) nur, wo der Betrag zum Monat gehoert (#1005):** im
 * laufenden Monat und in einem vergangenen, dessen Betrag bekannt ist (eigener
 * Monatsbetrag oder Verlauf). Sonst bleiben sie `null`.
 *
 * **Ist ist das, was der Betrachter sieht (#659).** Im personal-Modus gilt dieselbe
 * Regel wie in Summary und Statistik: `filter` aus budgetFilter() (Sichtbarkeit +
 * Mein/Haushalt-Scope), `categoryExpr` aus budgetCategoryExpr(). Fremde private
 * Buchungen zaehlen dann gar nicht, fremde 'shared_amount'-Betraege nur im
 * Sammel-Bucket '__private__'. Fuer den gibt es keinen Plan, er taucht also in
 * keiner Zeile auf und fliesst nur in Einnahmen und Saldo des Sparziels - wie
 * in der Uebersicht, wo sein Betrag zaehlt, sein Zweck aber nicht.
 *
 * **DER KONTEXT IST PFLICHT, FAIL-CLOSED.** Wer einer Person antwortet - Route,
 * Widget, Benachrichtigung -, gibt `{ filter, categoryExpr }` mit. Ein bewusst
 * betrachterloser Aufrufer sagt `{ householdWide: true }` und bekommt den ganzen
 * Haushalt ohne Sichtbarkeit (Altverhalten, identisch zum shared-Modus). Fehlt
 * beides, wirft die Funktion: ein stiller Default auf "alles" hiesse, dass ein
 * kuenftiger Aufrufer, der die Argumente vergisst, fremde private Ausgaben
 * wieder ueber ihre Kategorie-Summe verraet - und zwar gruen, ohne Fehler.
 *
 * @param {any} database
 * @param {string} month  YYYY-MM
 * @param {{ filter: {clause: string, params: any[]}, categoryExpr: {expr: string, params: any[]} }
 *        | { householdWide: true }} context
 * @returns {object} { month, isCurrentMonth, plans: [], savings: {}|null, totalPlanned, totalActual }
 */
export function computePlanProgress(database, month, context) {
  const { f, c } = planContext(context);
  const startDay = budgetMonthStart(database);
  const { from, to } = budgetPeriod(month, startDay);
  const currentMonth = budgetMonthOf(budgetToday(database, startDay), startDay);
  const isCurrentMonth = month === currentMonth;
  const { amounts, recorded } = monthPlan(database, month, { startDay, currentMonth });
  const past = month < currentMonth;
  const judged = (/** @type {boolean} */ own) => isCurrentMonth || (past && (own || recorded));
  // `own` and `steady` only where they say something `planned` does not.
  const origin = (/** @type {import('../../services/budget-plan-amounts.ts').PlanAmount} */ { planned, steady, own }) => ({
    ...(own ? { own: true } : {}),
    ...(own || steady !== planned ? { steady } : {}),
  });

  // Ist-Ausgaben je Kategorie (als positive Beträge) für den Monat.
  // GROUP BY 1, nicht GROUP BY category: bei gleichnamigem Output-Alias gewinnt
  // in SQLite die ECHTE Spalte, und der maskierte Betrag landete wieder unter
  // seiner echten Kategorie. Der Bind des Ausdrucks steht in der SELECT-Liste,
  // also VOR den WHERE-Binds.
  const household = householdAmounts(database); // in the household currency (#3785)
  const amount = household.expr();
  const spentRows = database.prepare(`
    SELECT ${c.expr} AS category, SUM(CASE WHEN ${amount} < 0 THEN -${amount} ELSE 0 END) AS spent
    FROM budget_entries WHERE date BETWEEN ? AND ?${f.clause}${bookedOnly()} AND +transfer_entry_id IS NULL GROUP BY 1
  `).all(...c.params, from, to, ...f.params);
  const spentMap = new Map(spentRows.map((r) => [r.category, cents(r.spent || 0)]));

  const plans = [];
  for (const [category, plan] of amounts) {
    if (category === BUDGET_SAVINGS_KEY) continue;
    const { planned, own } = plan;
    const actual = spentMap.get(category) || 0;
    plans.push({
      category,
      planned,
      actual,
      remaining: cents(planned - actual),
      // A month planned with 0 is used up by the first expense.
      ratio: planned > 0 ? actual / planned : Number(actual > 0),
      over: judged(own) ? actual > planned + 0.005 : null,
      ...origin(plan),
    });
  }
  // Höchste Auslastung zuerst → die Familie sieht gefährdete Budgets oben.
  plans.sort((a, b) => b.ratio - a.ratio);

  const totalPlanned = cents(plans.reduce((s, p) => s + p.planned, 0));
  const totalActual  = cents(plans.reduce((s, p) => s + p.actual, 0));

  const totals = database.prepare(`
    SELECT SUM(CASE WHEN ${amount} > 0 THEN ${amount} ELSE 0 END) AS income,
           SUM(${amount}) AS balance
    FROM budget_entries WHERE date BETWEEN ? AND ?${f.clause}${bookedOnly()} AND +transfer_entry_id IS NULL
  `).get(from, to, ...f.params);
  const income  = cents(totals.income || 0);
  const balance = cents(totals.balance || 0); // Netto-Ersparnis des Monats

  const goal = amounts.get(BUDGET_SAVINGS_KEY);
  const savings = goal ? {
    planned: goal.planned,
    actual: balance,
    remaining: cents(goal.planned - balance),
    ratio: goal.planned > 0 ? balance / goal.planned : Number(balance >= 0),
    met: judged(goal.own) ? balance >= goal.planned - 0.005 : null,
    income,
    ...origin(goal),
  } : null;

  const conversion = household.conversion(
    `date BETWEEN ? AND ?${f.clause}${bookedOnly()} AND transfer_entry_id IS NULL`, [from, to, ...f.params]);
  return {
    month, period: budgetPeriodDays(month, startDay), isCurrentMonth, plans, savings, totalPlanned, totalActual,
    ...(recorded ? { recorded: true } : {}),
    ...(conversion ? { conversion } : {}),
  };
}

/**
 * GET /api/v1/budget/plans
 * Budgetplan-Fortschritt für einen Monat: geplant vs. Ist je Kategorie + Sparziel.
 * Query: ?month=YYYY-MM (default: aktueller Monat)
 */
router.get('/plans', validateRequest(), (req, res) => {
  // `month` is `YYYY-MM` with a month 01-12 or absent: the schema refuses
  // anything else (#2810), the fallback is only the default.
  const startDay = budgetMonthStart(db.get());
  const month = req.query.month || budgetMonthOf(budgetToday(db.get(), startDay), startDay);
  // Sichtbarkeit/Scope wie Summary und Statistik (#476/#505/#659).
  res.json({
    data: computePlanProgress(db.get(), month, {
      filter: budgetFilter(req, 'budget_entries'),
      categoryExpr: budgetCategoryExpr(req, 'budget_entries'),
    }),
  });
});

const knownPlanKey = (/** @type {string} */ category) => category === BUDGET_SAVINGS_KEY || validExpenseCategoryKeys().includes(category);

/**
 * The amount of the body in cents, or the refusal already sent (null).
 * @param {any} req
 * @param {any} res
 * @param {{ zero: boolean }} options whether 0 is an amount here
 */
function planAmountOf(req, res, { zero }) {
  const vAmount = num(req.body.amount, 'Amount', { required: true });
  const errors  = collectErrors([vAmount]);
  if (errors.length) {
    res.status(400).json({ error: errors.join(' '), code: 400 });
  } else if (zero ? Number(vAmount.value) < 0 : !(Number(vAmount.value) > 0)) {
    res.status(400).json({ error: zero ? 'Amount must not be negative.' : 'Amount must be greater than zero.', code: 400 });
  } else {
    return cents(vAmount.value);
  }
  return null;
}

const today = () => budgetToday(db.get(), budgetMonthStart(db.get()));

/**
 * PUT /api/v1/budget/plans/:category
 * Legt den stetigen Monatsbetrag einer Ausgabenkategorie (oder das Sparziel via
 * BUDGET_SAVINGS_KEY) ab dem laufenden Monat fest. Body: { amount } — positiv, sonst 400.
 */
router.put('/plans/:category', validateRequest(), (req, res) => {
  const category = req.params.category;
  if (!knownPlanKey(category)) return res.status(400).json({ error: 'Invalid category.', code: 400 });
  const amount = planAmountOf(req, res, { zero: false });
  if (amount === null) return;

  setSteadyAmount(db.get(), category, amount, { today: today(), userId: req.authUserId || req.session.userId });
  res.json({ data: { category, amount } });
});

/**
 * DELETE /api/v1/budget/plans/:category
 * Entfernt den stetigen Betrag ab dem laufenden Monat.
 */
router.delete('/plans/:category', validateRequest(), (req, res) => {
  setSteadyAmount(db.get(), req.params.category, null, { today: today() });
  res.json({ data: { deleted: true } });
});

/** PUT /api/v1/budget/plans/:category/months/:month - an amount for one month; 0 is one. */
router.put('/plans/:category/months/:month', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const { category, month } = req.params;
  if (!knownPlanKey(category)) return res.status(400).json({ error: 'Invalid category.', code: 400 });
  const amount = planAmountOf(req, res, { zero: true });
  if (amount === null) return;

  setMonthAmount(db.get(), category, month, amount);
  res.json({ data: { category, month, amount } });
});

/** DELETE /api/v1/budget/plans/:category/months/:month - back to the steady amount. */
router.delete('/plans/:category/months/:month', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  setMonthAmount(db.get(), req.params.category, req.params.month, null);
  res.json({ data: { deleted: true } });
});

export default router;
