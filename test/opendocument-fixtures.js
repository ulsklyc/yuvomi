/**
 * Test helper: small ZIP packages built in code, with made-up content (#3797).
 * Run: imported by the upload suites, no suite of its own.
 */
import { crc32, deflateRawSync } from 'node:zlib';

export const ODT = 'application/vnd.oasis.opendocument.text';
export const ODS = 'application/vnd.oasis.opendocument.spreadsheet';
export const ODP = 'application/vnd.oasis.opendocument.presentation';
export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** @param {Array<{ name: string, data: string | Buffer, deflate?: boolean }>} entries */
export function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data, deflate = false } of entries) {
    const raw = Buffer.from(data);
    const body = deflate ? deflateRawSync(raw) : raw;
    // The fields a local header and a central directory record share.
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt16LE(deflate ? 8 : 0, 4);
    fields.writeUInt32LE(crc32(raw), 10);
    fields.writeUInt32LE(body.length, 14);
    fields.writeUInt32LE(raw.length, 18);
    fields.writeUInt16LE(Buffer.byteLength(name), 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), fields, Buffer.from(name), body]);
    const at = Buffer.alloc(4);
    at.writeUInt32LE(offset);
    central.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00'), fields, Buffer.alloc(10), at, Buffer.from(name)]));
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** An OpenDocument package: `mimetype` first and stored, then the content. */
export const openDocument = (/** @type {string} */ type) => zip([
  { name: 'mimetype', data: type },
  { name: 'content.xml', data: '<office:document-content>made up</office:document-content>', deflate: true },
]);

export const officeOpenXml = () => zip([
  { name: '[Content_Types].xml', data: '<Types/>', deflate: true },
  { name: 'word/document.xml', data: '<document>made up</document>', deflate: true },
]);

export const dataUrl = (/** @type {string} */ type, /** @type {Buffer} */ bytes) => `data:${type};base64,${bytes.toString('base64')}`;
