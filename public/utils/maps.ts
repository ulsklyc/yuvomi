/**
 * Module: an address on this device - open it in a maps app, or copy it (#2535)
 * Purpose: the one place that builds a maps link. Built locally; nothing leaves
 *          the device before someone taps it (#1110).
 */

import { fmtLocation } from '/utils/html.ts';
import { copyText } from '/utils/clipboard.ts';

export interface MapsLink {
  href: string;
  /** A web page, to be opened in a new window. A `geo:` URI is not one. */
  external: boolean;
}

const LINK = /:\/\/|\bwww\./i;

/** Does the text carry a link, as stored or as shown (an escaped line break before `www.` ends only there)? */
const carriesLink = (address: string) => LINK.test(address) || LINK.test(fmtLocation(address));

type Device = { userAgent?: string; platform?: string; maxTouchPoints?: number };

/**
 * The maps link for a free-text address, or null when there is nothing to
 * search for. A value carrying a link is not searched either: it is a meeting
 * room on the web, and its token is none of a maps provider's business.
 * Android hands `geo:` to whichever maps app the person uses; iOS
 * and iPadOS (which reports itself as a Mac with a touch screen) get Apple Maps.
 *
 * These links are set through the DOM, not through a template binding, so
 * `safeUrl()` keeps refusing `geo:` for everyone else.
 */
export function mapsLink(address: string | null | undefined, device: Device = navigator): MapsLink | null {
  // One line, also for an ICS-escaped or multi-line value.
  const query = encodeURIComponent(fmtLocation(address ?? '').trim());
  if (!query || carriesLink(address ?? '')) return null;
  const userAgent = device.userAgent ?? '';
  if (/iPhone|iPad|iPod/.test(userAgent) || (device.platform === 'MacIntel' && (device.maxTouchPoints ?? 0) > 1)) {
    return { href: `https://maps.apple.com/?q=${query}`, external: true };
  }
  if (/Android/.test(userAgent)) return { href: `geo:0,0?q=${query}`, external: false };
  return { href: `https://www.openstreetmap.org/search?query=${query}`, external: true };
}

export function openInMaps(address: string | null | undefined): void {
  const link = mapsLink(address);
  if (!link) return;
  if (link.external) window.open(link.href, '_blank', 'noopener');
  // Same window: a new one would stay behind, empty, after the app took over.
  else window.location.href = link.href;
}

/**
 * What "Copy address" hands out for a location: the line as shown. A text with a
 * link only loses its iCalendar escapes: tidying `;` and `,` would change the link.
 */
export function locationToCopy(location: string | null | undefined): string {
  const raw = location ?? '';
  if (!carriesLink(raw)) return fmtLocation(raw).trim();
  return raw.replace(/\\([Nn,;\\])/g, (_, char: string) => (/n/i.test(char) ? '\n' : char)).trim();
}

export function copyAddress(address: string): Promise<void> {
  return copyText(address, 'common.addressCopied', 'common.copyAddress');
}
