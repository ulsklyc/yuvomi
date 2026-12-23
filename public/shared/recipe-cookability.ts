/**
 * "What can I cook?" (#1688): reads the stock state of a recipe's ingredients,
 * as the server set them from the household's CONFIRMED product matches.
 *
 * An unmatched ingredient is `unknown`, never `out_of_stock`
 * (docs/DECISIONS.md, entry 7). "In stock" means the product's batches sum to
 * more than zero; recipe amounts are free text and are not compared.
 */

export type IngredientStockStatus = 'in_stock' | 'out_of_stock' | 'unknown';

/** `ready`: every ingredient in stock. `missing`: at least one matched product is out. */
export interface RecipeCookability {
  status: 'ready' | 'missing' | 'unknown' | 'no_ingredients';
  in_stock_count: number;
  out_of_stock_count: number;
  unknown_count: number;
}

export function computeRecipeCookability(
  ingredients: ReadonlyArray<{ pantry_stock_status?: IngredientStockStatus | null }>,
): RecipeCookability {
  const count = (status: IngredientStockStatus) => ingredients.filter((ing) => ing.pantry_stock_status === status).length;
  const inStock = count('in_stock');
  const outOfStock = count('out_of_stock');
  const unknown = ingredients.length - inStock - outOfStock;
  let status: RecipeCookability['status'] = 'unknown';
  if (!ingredients.length) status = 'no_ingredients';
  else if (outOfStock) status = 'missing';
  else if (!unknown) status = 'ready';
  return { status, in_stock_count: inStock, out_of_stock_count: outOfStock, unknown_count: unknown };
}
