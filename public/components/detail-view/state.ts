/**
 * Module: what is open right now (phase 4, R3)
 * Purpose: the one read view that takes late rows, the open popover and the open sheet. One object,
 *          because the parts write it: an imported `let` cannot be assigned.
 * Dependencies: ./types.ts
 */
import type { ActivePopover } from './types.ts';

export const detailState: {
  popover: ActivePopover | null;
  viewSeq: number;
  activeToken: number;
  sheet: { token: number; key: string | null } | null;
} = {
  popover: null,

  // Jede geöffnete Ansicht bekommt eine Nummer; nur die zuletzt geöffnete nimmt
  // nachgereichte Zeilen an. Sonst schriebe eine verspätete Serverantwort in die
  // Ansicht, die der Nutzer inzwischen geöffnet hat.
  viewSeq: 0,
  activeToken: 0,

  // Das offene Blatt und WESSEN Leseansicht es zeigt (`opts.key`, z.B.
  // `contact:42`). Wird dieselbe Auswahl in die Detailspalte befoerdert
  // (Fenster breiter, utils/master-detail.ts), geht genau dieses Blatt zu -
  // sonst stuende das Detail doppelt da, und das Overlay blockierte die Spalte.
  // Der Schluessel ist die Grenze: ein Blatt eines anderen Eintrags oder eines
  // fremden Moduls bleibt stehen.
  sheet: null,
};
