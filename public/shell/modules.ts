/**
 * Module: the module list of the shell (phase 4, B2, decision E2)
 * Purpose: Which modules the household switched off or hid, their order in the sidebar and the tab
 *          bar, third-party modules after an install, and the counters on navigation targets. The
 *          router holds the state and registers these functions (registerModules) before the first
 *          page; `window.yuvomi` hands out the same functions.
 * Dependencies: ./slot.ts.
 */
import { shellSlot } from './slot.ts';

interface ModulesShell {
  isModuleDisabled: (moduleName: string) => boolean;
  /** A copy of the sidebar order (settings sheets list the modules in it, #868). */
  moduleOrder: () => string[];
  setDisabledModules: (modules: string[]) => void;
  setHiddenModules: (modules: string[]) => void;
  setModuleOrder: (order: string[]) => void;
  setMobileNavOrder: (order: string[]) => void;
  /** After an install or update: reloads third-party modules and their locales. */
  refreshThirdPartyModules: () => Promise<void>;
  /** A module changed something a navigation target counts (#868). */
  invalidateModuleCounts: () => void;
  /** The overview hands in its `/dashboard` answer instead of a second request. */
  primeModuleCountsFrom: (data: unknown, opts?: { filtered?: boolean }) => void;
}

const slot = shellSlot<ModulesShell>('modules');

export const registerModules = slot.register;
/** For shared parts that also run without a router: null there (./slot.ts, peek). */
export const peekModules = slot.peek;

export const isModuleDisabled = (moduleName: string): boolean => slot.get().isModuleDisabled(moduleName);
export const moduleOrder = (): string[] => slot.get().moduleOrder();
export const setDisabledModules = (modules: string[]): void => slot.get().setDisabledModules(modules);
export const setHiddenModules = (modules: string[]): void => slot.get().setHiddenModules(modules);
export const setModuleOrder = (order: string[]): void => slot.get().setModuleOrder(order);
export const setMobileNavOrder = (order: string[]): void => slot.get().setMobileNavOrder(order);
export const refreshThirdPartyModules = (): Promise<void> => slot.get().refreshThirdPartyModules();
export const invalidateModuleCounts = (): void => slot.get().invalidateModuleCounts();
export const primeModuleCountsFrom = (data: unknown, opts?: { filtered?: boolean }): void => slot.get().primeModuleCountsFrom(data, opts);
