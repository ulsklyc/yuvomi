/**
 * Module: theme of the shell (phase 4, B2, decision E2)
 * Purpose: The chosen light/dark theme and the status bar colour of the installed app. The router
 *          registers these functions (registerTheme) before the first page; `window.yuvomi` hands
 *          out the same functions.
 * Dependencies: ./slot.ts.
 */
import { shellSlot } from './slot.ts';

interface ThemeShell {
  /** 'light', 'dark' or anything else for the system theme; fades where the browser can. */
  applyTheme: (value: string) => void;
  /** The theme-color meta tags in standalone mode; without darkColor both get lightColor. */
  setThemeColor: (lightColor: string, darkColor?: string) => void;
  /** The status bar colour of the current route, after a page or dialog set its own. */
  restoreThemeColor: () => void;
}

const slot = shellSlot<ThemeShell>('theme');

export const registerTheme = slot.register;
/** For shared parts that also run without a router: null there (./slot.ts, peek). */
export const peekTheme = slot.peek;

export const applyTheme = (value: string): void => slot.get().applyTheme(value);
export const setThemeColor = (lightColor: string, darkColor?: string): void => slot.get().setThemeColor(lightColor, darkColor);
export const restoreThemeColor = (): void => slot.get().restoreThemeColor();
