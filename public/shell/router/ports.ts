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
  updateNav: (path: string | null, opts?: { instant?: boolean }) => void;
  navItems: (opts?: { catalog?: boolean }) => NavItem[];
}

const slot = shellSlot<RouterPorts>('router/ports');

export const registerRouterPorts = slot.register;

export const updateNav: RouterPorts['updateNav'] = (...args) => slot.get().updateNav(...args);
export const navItems: RouterPorts['navItems'] = (...args) => slot.get().navItems(...args);
