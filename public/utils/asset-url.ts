/**
 * Module: the versioned address of a file the app loads by URL
 * Purpose: The build puts `path -> version` of every stylesheet and locale file
 *          into index.html (`#yuvomi-file-versions`, scripts/build/file-versions.ts).
 *          Under `?v=<version>` the server lets the browser keep the file, so a
 *          start does not ask for it again. EVERY caller that names such a file
 *          goes through here: two addresses for one file load it twice.
 *          Without the block (`npm run dev`, the test layout, Node) and for a
 *          path it does not name (extension files) the path comes back as it is.
 * Dependencies: none
 */

let versions: Record<string, unknown> | null = null;

export function assetUrl(path: string): string {
  if (versions === null) {
    if (typeof document === 'undefined') return path;
    try {
      versions = JSON.parse(document.getElementById?.('yuvomi-file-versions')?.textContent || '{}');
    } catch {
      versions = {};
    }
  }
  // DOM text that ends up in an address: only the form the build writes.
  const version = Object.prototype.hasOwnProperty.call(versions ?? {}, path) ? versions?.[path] : null;
  return typeof version === 'string' && /^[A-Za-z0-9_-]{12}$/.test(version) ? `${path}?v=${version}` : path;
}
