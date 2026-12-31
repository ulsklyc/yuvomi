/**
 * Module: the scopes of an AI app connection (#4175)
 * Purpose: translate between the scope string of the protocol and the level per
 *          module that a person agrees to. Unknown names are dropped, never
 *          granted. Write includes read, as in server/scopes.js#tokenAllows.
 *
 * Dependencies: server/scopes.js
 */

import { AI_SCOPE_MODULES } from '../scopes.js';

type Level = 'read' | 'write';
/** Module key to the level asked for, chosen or granted. */
export type ModuleLevels = Record<string, Level>;

const MODULES: readonly string[] = AI_SCOPE_MODULES;

export const MODULE_SCOPES: readonly string[] = MODULES.flatMap((module) => [`${module}:read`, `${module}:write`]);

/** The levels a scope string names. */
export function levelsOf(scope: string): ModuleLevels {
  const names = new Set(scope.split(' '));
  const levels: ModuleLevels = {};
  for (const module of MODULES) {
    if (names.has(`${module}:write`)) levels[module] = 'write';
    else if (names.has(`${module}:read`)) levels[module] = 'read';
  }
  return levels;
}

/** The scopes of these levels, `read` named next to `write`. */
export function scopesOf(levels: ModuleLevels): string[] {
  return MODULES.flatMap((module) => {
    if (levels[module] === 'write') return [`${module}:read`, `${module}:write`];
    return levels[module] === 'read' ? [`${module}:read`] : [];
  });
}

/**
 * What the library gets to see of the scope an app asked for. An app that names
 * no module of ours (no scope at all, or only `openid`) asks to read all of
 * them; the person still decides about each.
 */
export function normalizeScope(scope: string | null): string {
  const asked = scopesOf(levelsOf(scope ?? ''));
  const modules = asked.length > 0 ? asked : MODULES.map((module) => `${module}:read`);
  const offline = (scope ?? '').split(' ').includes('offline_access');
  return [...modules, ...(offline ? ['offline_access'] : [])].join(' ');
}

/** The lower of the two levels per module; a module missing in one is missing in the result. */
export function intersect(a: ModuleLevels, b: ModuleLevels): ModuleLevels {
  const levels: ModuleLevels = {};
  for (const module of MODULES) {
    if (!Object.hasOwn(a, module) || !Object.hasOwn(b, module)) continue;
    if (a[module] === 'write' && b[module] === 'write') levels[module] = 'write';
    else if ([a[module], b[module]].every((level) => level === 'read' || level === 'write')) levels[module] = 'read';
  }
  return levels;
}
