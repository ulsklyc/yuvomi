/** A chart bucket is distinct from a household-created category named saving. */
export const SAVINGS_CHART_CATEGORY = '__saving__';

/** The entry fields the chart grouping reads. */
export interface BudgetChartEntry {
  category: string;
  subcategory?: string | null;
}

export function budgetChartCategory(entry: BudgetChartEntry): string {
  return entry.category === 'financial_other' && entry.subcategory === 'saving'
    ? SAVINGS_CHART_CATEGORY : entry.category;
}
