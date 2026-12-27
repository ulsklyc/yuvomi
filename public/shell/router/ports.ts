/**
 * Module: calls against the layers of the router (phase 4, R4)
 * Purpose: The parts under shell/router/ import downwards only. Where a lower part has to call a
 *          higher one (the more sheet closes and the navigation is drawn again), it calls the
 *          function here; the entry registers the real ones before the first page.
 * Dependencies: ../slot.ts. A call before the registration throws, see there.
 */
import { shellSlot } from '../slot.ts';
import type { NavItem } from './state.ts';

export interface RouterPorts {
  rebuildNavigation: (opts?: { updateLabels?: boolean }) => void;
  updateNav: (path: string | null, opts?: { instant?: boolean }) => void;
  refreshCurrentRoute: () => void;
  renderAppShell: (container: HTMLElement) => void;
  endPage: () => void;
  renderError: (container: HTMLElement | null, err: unknown, opts?: { page?: string | null; home?: boolean }) => void;
  showHelpModal: () => void;
  navItems: (opts?: { catalog?: boolean }) => NavItem[];
  syncThirdPartyModules: (opts?: { forceLocales?: boolean }) => Promise<void>;
  confirmAndLogout: () => Promise<boolean>;
  syncSidebarAccount: () => void;
  syncSidebarTools: () => void;
  refreshModuleCounts: () => Promise<boolean>;
  buildMoreSheetBody: () => HTMLElement[];
  initSearch: (container: HTMLElement) => (() => void) | null;
}

const slot = shellSlot<RouterPorts>('router/ports');

export const registerRouterPorts = slot.register;

export const rebuildNavigation: RouterPorts['rebuildNavigation'] = (...args) => slot.get().rebuildNavigation(...args);
export const updateNav: RouterPorts['updateNav'] = (...args) => slot.get().updateNav(...args);
export const refreshCurrentRoute: RouterPorts['refreshCurrentRoute'] = (...args) => slot.get().refreshCurrentRoute(...args);
export const renderAppShell: RouterPorts['renderAppShell'] = (...args) => slot.get().renderAppShell(...args);
export const endPage: RouterPorts['endPage'] = (...args) => slot.get().endPage(...args);
export const renderError: RouterPorts['renderError'] = (...args) => slot.get().renderError(...args);
export const showHelpModal: RouterPorts['showHelpModal'] = (...args) => slot.get().showHelpModal(...args);
export const navItems: RouterPorts['navItems'] = (...args) => slot.get().navItems(...args);
export const syncThirdPartyModules: RouterPorts['syncThirdPartyModules'] = (...args) => slot.get().syncThirdPartyModules(...args);
export const confirmAndLogout: RouterPorts['confirmAndLogout'] = (...args) => slot.get().confirmAndLogout(...args);
export const syncSidebarAccount: RouterPorts['syncSidebarAccount'] = (...args) => slot.get().syncSidebarAccount(...args);
export const syncSidebarTools: RouterPorts['syncSidebarTools'] = (...args) => slot.get().syncSidebarTools(...args);
export const refreshModuleCounts: RouterPorts['refreshModuleCounts'] = (...args) => slot.get().refreshModuleCounts(...args);
export const buildMoreSheetBody: RouterPorts['buildMoreSheetBody'] = (...args) => slot.get().buildMoreSheetBody(...args);
export const initSearch: RouterPorts['initSearch'] = (...args) => slot.get().initSearch(...args);
