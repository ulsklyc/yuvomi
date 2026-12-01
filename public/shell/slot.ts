/**
 * Module: one slot of the shell (phase 4, B2, decision E2)
 * Purpose: The shell's functions live in the router, which pages must not import (it would pull
 *          the whole app into every page and close a cycle). So the router registers them here at
 *          start, and a page imports the shell module instead of reading `window.yuvomi`: an import
 *          is a static edge that dependency-cruiser, knip and tsc see, a global is not.
 * Dependencies: none.
 *
 * A CALL BEFORE THE REGISTRATION THROWS. The router registers before it draws the first page, so a
 * call without a registration is a wiring fault (a harness that forgot its stub, a module that runs
 * shell code at import time). A silent no-op would hide it.
 */

export interface ShellSlot<T extends object> {
  register: (impl: T) => void;
  get: () => T;
}

export function shellSlot<T extends object>(name: string): ShellSlot<T> {
  let impl: T | null = null;
  return {
    register(next: T) { impl = next; },
    get(): T {
      if (!impl) throw new Error(`shell/${name}: called before the router registered it`);
      return impl;
    },
  };
}
