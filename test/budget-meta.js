/**
 * Modul: die Budget-Kategorien fuer Seiten-Harnesse (budget meta fixture)
 * Zweck: liefert, was GET /budget/meta auf einer frischen Installation
 *        antwortet, ohne server/db.js zu laden (das oeffnet beim Import eine
 *        Datenbank): dieselbe Abfrage wie loadBudgetMeta() in
 *        server/routes/budget/helpers.js, auf der Baseline samt Migrationen
 *        (test/helpers/schema-db.js).
 *
 * Gedeckt durch test:budget-categories-routes ("die Kategorien des Harness
 * sind die von loadBudgetMeta()"): weicht die Server-Abfrage ab, wird es dort rot.
 *
 * Ausfuehren: keine eigene Suite - Helfer von test/budget-harness.js.
 */
import { openSchemaDb } from './helpers/schema-db.js';

/**
 * @returns {{ categories: Record<string, unknown>[], expenseCategories: Record<string, unknown>[], incomeCategories: Record<string, unknown>[], subcategories: Record<string, Record<string, unknown>[]> }}
 */
export function budgetMeta() {
  const db = openSchemaDb();
  try {
    const categories = db.prepare(`
      SELECT key, name, type, sort_order
      FROM budget_categories
      ORDER BY type DESC, sort_order ASC, name COLLATE NOCASE ASC
    `).all().map((row) => ({ ...row }));
    const subs = db.prepare(`
      SELECT key, category_key, name, sort_order
      FROM budget_subcategories
      ORDER BY sort_order ASC, name COLLATE NOCASE ASC
    `).all().map((row) => ({ ...row }));
    /** @type {Record<string, Record<string, unknown>[]>} */
    const subcategories = {};
    for (const sub of subs) (subcategories[String(sub.category_key)] ??= []).push(sub);
    return {
      categories,
      expenseCategories: categories.filter((c) => c.type === 'expense'),
      incomeCategories: categories.filter((c) => c.type === 'income'),
      subcategories,
    };
  } finally {
    db.close();
  }
}
