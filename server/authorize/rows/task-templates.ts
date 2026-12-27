/**
 * Module: row visibility of task templates (#1278)
 * Purpose: a template is 'all' (the household) or 'private' (its creator), with no
 *          admin bypass - the task rule without the assignees a template has none of.
 * Erasable TS syntax only (runs through type stripping, no build).
 */

import { normalizeVisibility } from './assignees.ts';

/** WHERE fragment (without a leading AND): the templates under `alias` the viewer `bind` sees. */
export function taskTemplateVisibleWhere(alias: string, bind: string = '?'): string {
  return `(${alias}.visibility = 'all' OR ${alias}.created_by = ${bind})`;
}

/** The level of a task made from a template: what came from a private one stays private. */
export function templateTaskVisibility(template: { visibility: string }, requested: unknown): string {
  return template.visibility === 'private' ? 'private' : normalizeVisibility(requested);
}
