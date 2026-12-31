/**
 * Module: OpenDocument types
 * Purpose: the three OpenDocument formats Documents accepts, and the type of
 *          an upload the browser could not name (#3797). Client and server
 *          both read this; the bytes are checked in
 *          server/utils/file-signature.js.
 */

const BY_EXTENSION: Record<string, string> = {
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
};

export const OPENDOCUMENT_TYPES: readonly string[] = Object.freeze(Object.values(BY_EXTENSION));

/** For `accept`: a system without the MIME types still offers these files. */
export const OPENDOCUMENT_EXTENSIONS = Object.keys(BY_EXTENSION).map((ext) => `.${ext}`).join(',');

/** The server's list as `accept`, with the extensions when it takes these formats. */
export function withOpenDocumentExtensions(types: readonly string[]): string {
  const extra = OPENDOCUMENT_TYPES.some((type) => types.includes(type)) ? [OPENDOCUMENT_EXTENSIONS] : [];
  return [...types, ...extra].join(',');
}

// What a browser sends when the system knows no type for the file, or only
// sees the ZIP it is packed in.
const UNNAMED = new Set(['', 'application/octet-stream', 'application/zip', 'application/x-zip-compressed']);

/**
 * The declared type, in lower case. An unnamed one with an OpenDocument file
 * name becomes that format's type; the content check decides if it holds.
 */
export function uploadType(declared: unknown, fileName: unknown): string {
  const type = String(declared || '').split(';')[0].trim().toLowerCase();
  if (!UNNAMED.has(type)) return type;
  const ext = /\.([a-z]+)$/i.exec(String(fileName || ''))?.[1]?.toLowerCase();
  return (ext && Object.hasOwn(BY_EXTENSION, ext) && BY_EXTENSION[ext]) || type;
}
