/**
 * Module: navigation of the shell (phase 4, B2, decision E2)
 * Purpose: Moving between pages and the page chrome the router owns: navigate, the global search,
 *          the page button (FAB) of a page that rebuilds itself, the client session reset after a
 *          logout, and the router's `/preferences` of the start. The router registers them
 *          (registerNavigation) before the first page; `window.yuvomi` hands out the same functions.
 * Dependencies: ./slot.ts.
 */
import { shellSlot } from './slot.ts';

/** `navigate(path)`; the second argument is the user or the pushState flag (utils/router-navigate.ts). */
export type Navigate = (path: string, userOrPushState?: object | boolean, pushState?: boolean) => Promise<void>;

interface NavigationShell {
  navigate: Navigate;
  /** The global search overlay (sidebar, more sheet and Cmd-K open the same). */
  openSearch: () => void;
  /** For a page that rebuilds itself without the router: swaps the page button like renderPage() does. */
  replacePageFab: () => Element | null;
  /** Client session state after a deliberate logout (#478); the server logout runs apart. */
  clearSession: () => void;
  /** The router's `/preferences` of the start, once (utils/start-handoff.ts); null after that. */
  takeStartPreferences: () => Promise<unknown> | null;
}

const slot = shellSlot<NavigationShell>('navigation');

export const registerNavigation = slot.register;
/** For shared parts that also run without a router: null there (./slot.ts, peek). */
export const peekNavigation = slot.peek;

export const navigate: Navigate = (path, userOrPushState, pushState) => slot.get().navigate(path, userOrPushState, pushState);
export const openSearch = (): void => slot.get().openSearch();
export const replacePageFab = (): Element | null => slot.get().replacePageFab();
export const clearSession = (): void => slot.get().clearSession();
export const takeStartPreferences = (): Promise<unknown> | null => slot.get().takeStartPreferences();
