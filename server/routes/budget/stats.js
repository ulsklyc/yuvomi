/**
 * Modul: Budget-Tracker – Statistik-Tab
 * Zweck: Aggregation über Woche/Monat/Jahr inkl. Vorperiode, Kategorie- und Zeitreihen.
 */

import express from 'express';
import { validateRequest } from '../../api/validate-request.ts';
import * as db from '../../db.js';
import { bookedOnly, budgetFilter, budgetCategoryExpr, budgetToday, STATS_RANGES, DATE_RE } from './helpers.js';
import { BUDGET_SAVINGS_KEY } from './plans.js';
import { monthPlan } from '../../services/budget-plan-amounts.ts';
import { computeStatsRange } from './ranges.js';
import { budgetPeriod, budgetMonthOf } from '../../../public/shared/budget-period.ts';
import { householdAmounts, roundRow } from '../../services/budget-household-amount.ts';
import { budgetMonthStart } from '../../services/budget-month-start.js';

const router = express.Router();

/**
 * Aggregiert Budget-Daten für den Statistik-Tab.
 * @param {any} database  better-sqlite3/node:sqlite-Instanz mit .prepare()
 */
export function computeStats(database, { range, anchor }, filter = { clause: '', params: [] },
                             categoryExpr = { expr: 'category', params: [] }, startDay = 1) {
  const r = computeStatsRange(range, anchor, startDay);
  const f = filter && filter.clause ? filter : { clause: '', params: [] };
  const c = categoryExpr && categoryExpr.expr ? categoryExpr : { expr: 'category', params: [] };

  // In the household currency (#3785).
  const household = householdAmounts(database);
  const amount = household.expr();

  const totalsRow = database.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN ${amount} > 0 THEN ${amount} ELSE 0 END), 0) AS income,
      COALESCE(SUM(CASE WHEN ${amount} < 0 THEN ${amount} ELSE 0 END), 0) AS expenses,
      COALESCE(SUM(${amount}), 0) AS balance
    FROM budget_entries WHERE date BETWEEN ? AND ?${f.clause}${bookedOnly()} AND +transfer_entry_id IS NULL
  `).get(r.from, r.to, ...f.params);

  const prevRow = database.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN ${amount} > 0 THEN ${amount} ELSE 0 END), 0) AS income,
      COALESCE(SUM(CASE WHEN ${amount} < 0 THEN ${amount} ELSE 0 END), 0) AS expenses,
      COALESCE(SUM(${amount}), 0) AS balance
    FROM budget_entries WHERE date BETWEEN ? AND ?${f.clause}${bookedOnly()} AND +transfer_entry_id IS NULL
  `).get(r.prevFrom, r.prevTo, ...f.params);

  // Fremde 'shared_amount'-Eintraege zaehlen in totals und series voll mit,
  // erscheinen hier aber im Sammel-Bucket (#659): eine Kategorie-Auswertung ist
  // sonst genau die Stelle, an der der verborgene Zweck wieder herausfaellt.
  const byCategory = database.prepare(`
    SELECT ${c.expr} AS category,
           COALESCE(SUM(CASE WHEN ${amount} > 0 THEN ${amount} ELSE 0 END), 0) AS income,
           COALESCE(SUM(CASE WHEN ${amount} < 0 THEN ${amount} ELSE 0 END), 0) AS expenses,
           COALESCE(SUM(${amount}), 0) AS total
    FROM budget_entries WHERE date BETWEEN ? AND ?${f.clause}${bookedOnly()} AND +transfer_entry_id IS NULL
    -- GROUP BY 1, nicht GROUP BY category: bei gleichnamigem Output-Alias
    -- gewinnt in SQLite die ECHTE Spalte, und der Sammel-Bucket bliebe leer.
    GROUP BY 1 ORDER BY ABS(SUM(${amount})) DESC
  `).all(...c.params, r.from, r.to, ...f.params);

  // Bucket-Schlüssel: bei 'day' das volle Datum, bei 'month' die ersten 7 Zeichen.
  /** @type {[import('../../../public/shared/budget-period.ts').BudgetPeriod, string][]} */
  const periods = r.granularity === 'month' ? r.bucketKeys.map((/** @type {string} */ key) => [budgetPeriod(key, startDay), key]) : [];
  const keyExpr = periods.length
    ? `CASE ${periods.map(() => 'WHEN date BETWEEN ? AND ? THEN ?').join(' ')} END`
    : 'date';
  const keyParams = periods.flatMap(([p, key]) => [p.from, p.to, key]);
  const rawSeries = database.prepare(`
    SELECT ${keyExpr} AS period,
           COALESCE(SUM(CASE WHEN ${amount} > 0 THEN ${amount} ELSE 0 END), 0) AS income,
           COALESCE(SUM(CASE WHEN ${amount} < 0 THEN ${amount} ELSE 0 END), 0) AS expenses,
           COALESCE(SUM(${amount}), 0) AS balance
    FROM budget_entries WHERE date BETWEEN ? AND ?${f.clause}${bookedOnly()} AND +transfer_entry_id IS NULL
    GROUP BY period
  `).all(...keyParams, r.from, r.to, ...f.params);

  const byPeriod = new Map(rawSeries.map((row) => [row.period, row]));
  const series = r.bucketKeys.map((period) =>
    byPeriod.get(period) || { period, income: 0, expenses: 0, balance: 0 });

  // Geplante Monatsbeträge je Ausgabenkategorie (Budgetplan). Der Reports-Tab
  // blendet daraus nur bei range='month' einen Ziel-Marker ein — dort deckt sich
  // der Zeitraum exakt mit dem Budgetmonat; Wochen/Jahre würden ein
  // Hochskalieren erfordern, das leicht in die Irre führt (daher client-seitig
  // bewusst nur im Monat genutzt). Woche und Jahr tragen den laufenden Stand.
  const currentMonth = budgetMonthOf(budgetToday(database, startDay), startDay);
  const planMonth = r.range === 'month' ? budgetMonthOf(r.from, startDay) : currentMonth;
  const plans = {};
  for (const [category, { planned }] of monthPlan(database, planMonth, { startDay, currentMonth }).amounts) {
    if (category !== BUDGET_SAVINGS_KEY) plans[category] = planned;
  }

  const noteOf = (/** @type {string} */ from, /** @type {string} */ to) => household.conversion(
    `date BETWEEN ? AND ?${f.clause}${bookedOnly()} AND transfer_entry_id IS NULL`, [from, to, ...f.params]);
  const conversion = noteOf(r.from, r.to);
  const sums = ['income', 'expenses', 'balance', 'total'];
  // Sums of stored amounts stay as they were; converted ones are rounded to cents.
  const figures = (/** @type {Record<string, any>} */ row) => (conversion ? roundRow(row, sums) : row);
  const comparison = { income: prevRow.income, expenses: prevRow.expenses, balance: prevRow.balance };
  const before = noteOf(r.prevFrom, r.prevTo);

  return {
    range: r.range, from: r.from, to: r.to,
    totals: figures({ income: totalsRow.income, expenses: totalsRow.expenses, balance: totalsRow.balance }),
    series: series.map(figures),
    byCategory: byCategory.map(figures),
    comparison: before ? { ...roundRow(comparison, sums), conversion: before } : comparison,
    plans,
    ...(conversion ? { conversion } : {}),
  };
}

/**
 * GET /api/v1/budget/stats
 * Statistik-Aggregation über Woche/Monat/Jahr.
 * Query: ?range=week|month|year&anchor=YYYY-MM-DD
 */
export function statsHandler(req, res) {
  const range  = req.query.range || 'month';
  const anchor = req.query.anchor || budgetToday(db.get(), budgetMonthStart(db.get()));
  if (!STATS_RANGES.has(range))
    return res.status(400).json({ error: 'range must be one of: week, month, year.', code: 400 });
  if (!DATE_RE.test(anchor))
    return res.status(400).json({ error: 'anchor must be in YYYY-MM-DD format.', code: 400 });

  res.json({
    data: computeStats(db.get(), { range, anchor },
      budgetFilter(req, 'budget_entries'), budgetCategoryExpr(req, 'budget_entries'), budgetMonthStart(db.get())),
  });
}

router.get('/stats', validateRequest(), statsHandler);

export default router;
