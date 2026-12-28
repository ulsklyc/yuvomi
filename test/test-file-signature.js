/**
 * Modul: Dateisignatur-Test
 * Zweck: Prüft, dass `server/utils/file-signature.js` einen falsch deklarierten
 *        Upload erkennt, einen echten durchlässt und einen Typ ohne Signatur
 *        nicht aus Versehen ablehnt (#937).
 *
 *        Die dritte Zusicherung ist die, die am leichtesten kippt: Wenn
 *        contentMatchesMime für `text/plain` je `false` liefern würde, könnte
 *        niemand mehr eine Notiz oder eine CSV hochladen - ein Ausfall, den ein
 *        Test über Binärformate allein nicht bemerkt.
 * Ausführen: node --test test/test-file-signature.js
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { contentMatchesMime, hasSignature, dataUrlContentMatches } from '../server/utils/file-signature.js';
import { readDataUrlFile } from '../server/utils/data-url-file.js';
import { ODT, ODS, ODP, DOCX, XLSX, zip, openDocument, officeOpenXml, dataUrl as fileUrl } from './opendocument-fixtures.js';

// Echte Dateiköpfe, so kurz wie möglich - der Rest der Datei spielt keine Rolle.
const HEADS = {
  'application/pdf': Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n1 0 obj', 'binary'),
  'image/png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x0d]),
  'image/jpeg': Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
  'image/webp': Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0x10, 0, 0]), Buffer.from('WEBPVP8 ')]),
  'image/gif': Buffer.from('GIF89a\x10\x00\x10\x00', 'binary'),
  'application/msword': Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  'application/vnd.ms-excel': Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]),
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
    Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]),
  [ODT]: openDocument(ODT),
  [ODS]: openDocument(ODS),
  [ODP]: openDocument(ODP),
};

test('echte Köpfe werden als ihr eigener Typ erkannt', () => {
  for (const [mime, head] of Object.entries(HEADS)) {
    assert.equal(contentMatchesMime(head, mime), true, `${mime} wurde abgelehnt`);
  }
});

test('ein Kopf gilt nicht für einen anderen Typ', () => {
  // Paarweise: jeder Kopf gegen jeden fremden Typ. OLE- und ZIP-Formate teilen
  // sich ihre Hülle - Word und Excel sind von außen dasselbe -, deshalb zählt
  // hier nur, ob die SIGNATUR abweicht, nicht der MIME-String.
  const sameShell = [
    new Set(['application/msword', 'application/vnd.ms-excel']),
    new Set([
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ]),
  ];
  const shared = (a, b) => sameShell.some((set) => set.has(a) && set.has(b));

  for (const [mimeA, head] of Object.entries(HEADS)) {
    for (const mimeB of Object.keys(HEADS)) {
      if (mimeA === mimeB || shared(mimeA, mimeB)) continue;
      assert.equal(contentMatchesMime(head, mimeB), false,
        `${mimeA}-Kopf wurde als ${mimeB} akzeptiert`);
    }
  }
});

test('der Angriff aus dem Bericht: HTML, das sich als Bild ausgibt', () => {
  const html = Buffer.from('<html><script>alert(1)</script></html>');
  assert.equal(contentMatchesMime(html, 'image/png'), false);
  assert.equal(contentMatchesMime(html, 'application/pdf'), false);
  assert.equal(contentMatchesMime(html, 'image/webp'), false);
});

test('Typen ohne Signatur passieren - Text hat keinen Kopf', () => {
  // Ginge das je auf false, wäre jede Notiz und jede CSV unhochladbar.
  assert.equal(hasSignature('text/plain'), false);
  assert.equal(hasSignature('text/csv'), false);
  for (const mime of ['text/plain', 'text/csv']) {
    assert.equal(contentMatchesMime(Buffer.from('a;b;c\n1;2;3'), mime), true);
    // Auch Inhalt, der wie HTML aussieht: eine CSV darf spitze Klammern führen.
    assert.equal(contentMatchesMime(Buffer.from('<nicht wirklich html>'), mime), true);
  }
});

test('PDF mit Vorlauf wird erkannt, PDF ohne Kennung nicht', () => {
  // Mailer und Scanner hängen Bytes vor den Header; Adobe selbst erlaubt das.
  const padded = Buffer.concat([Buffer.alloc(600, 0x20), Buffer.from('%PDF-1.4')]);
  assert.equal(contentMatchesMime(padded, 'application/pdf'), true);
  // Jenseits von 1024 Bytes ist es keine gültige Datei mehr - und nicht erkannt.
  const tooFar = Buffer.concat([Buffer.alloc(1200, 0x20), Buffer.from('%PDF-1.4')]);
  assert.equal(contentMatchesMime(tooFar, 'application/pdf'), false);
});

test('PDF: der Marker darf am Rand des Fensters stehen', () => {
  // Die erste Fassung schnitt bei genau 1024 und zerteilte damit einen Marker,
  // der bei Byte 1020 beginnt - also ausgerechnet die Dateien, fuer die die
  // Toleranz da ist. Der Rand wird deshalb einzeln geprueft.
  const at = (n) => Buffer.concat([Buffer.alloc(n, 0x20), Buffer.from('%PDF-1.4')]);
  for (const n of [0, 600, 1019, 1020, 1023, 1024]) {
    assert.equal(contentMatchesMime(at(n), 'application/pdf'), true, `Versatz ${n} abgelehnt`);
  }
  for (const n of [1025, 1200]) {
    assert.equal(contentMatchesMime(at(n), 'application/pdf'), false, `Versatz ${n} akzeptiert`);
  }
});

test('SVG wird auf seine Form geprueft, nicht durchgewunken', () => {
  // SVG ist Text und hat keine Magic Bytes, steht aber im `accept` des
  // Abo-Logos. Ohne eigene Pruefung fiele es unter "unbekannter Typ" und damit
  // unter das absichtliche `true` - HTML als SVG deklariert waere gespeichert
  // worden.
  const ok = [
    '<svg xmlns="http://www.w3.org/2000/svg"/>',
    '<?xml version="1.0"?>\n<svg viewBox="0 0 1 1"></svg>',
    '\uFEFF  \n<svg />',
    '<!-- (c) 2026 -->\n<svg></svg>',
    '<!DOCTYPE svg PUBLIC "x"><svg></svg>',
  ];
  for (const src of ok) {
    assert.equal(contentMatchesMime(Buffer.from(src), 'image/svg+xml'), true, src.slice(0, 30));
  }
  const nope = [
    '<html><script>alert(1)</script></html>',
    '<!DOCTYPE html><html><body></body></html>',
    'nur text, kein markup',
    '<?xml version="1.0"?><rss></rss>',
  ];
  for (const src of nope) {
    assert.equal(contentMatchesMime(Buffer.from(src), 'image/svg+xml'), false, src.slice(0, 30));
  }
});

test('dataUrlContentMatches liest den base64-Flag case-insensitiv', () => {
  // Ein data-URL-Leser dekodiert `;BASE64,` genauso. Ein exakter Test haette
  // sich mit einer Grossschreibung umgehen lassen - von genau dem, der etwas
  // zu verbergen hat.
  const png = 'iVBORw0KGgo=';
  assert.equal(dataUrlContentMatches(`data:image/png;BASE64,${png}`), true);
  assert.equal(dataUrlContentMatches(`data:image/png;Base64,${png}`), true);
  const html = Buffer.from('<html>').toString('base64');
  assert.equal(dataUrlContentMatches(`data:image/png;BASE64,${html}`), false,
    'Grossschreibung darf die Pruefung nicht umgehen');
});

test('leerer Inhalt erfüllt keine Signatur', () => {
  assert.equal(contentMatchesMime(Buffer.alloc(0), 'image/png'), false);
  assert.equal(contentMatchesMime(null, 'image/png'), false);
  // ...aber ein Typ ohne Signatur wird auch leer nicht von HIER abgelehnt;
  // die Längenprüfung ist Sache des Aufrufers.
  assert.equal(contentMatchesMime(Buffer.alloc(0), 'text/plain'), true);
});

test('image/jpg gilt wie image/jpeg', () => {
  // Nicht registriert, kommt aber aus älteren Clients und steht in PHOTO_RE.
  assert.equal(contentMatchesMime(HEADS['image/jpeg'], 'image/jpg'), true);
  assert.equal(contentMatchesMime(HEADS['image/png'], 'image/jpg'), false);
});

test('Groß-/Kleinschreibung des Typs spielt keine Rolle', () => {
  assert.equal(contentMatchesMime(HEADS['image/png'], 'IMAGE/PNG'), true);
});

// --------------------------------------------------------
// data-URL-Pfad (Bild-Uploads, die den String behalten)
// --------------------------------------------------------

const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;

test('dataUrlContentMatches: echtes Bild ja, vertauschter Typ nein', () => {
  assert.equal(dataUrlContentMatches(dataUrl('image/png', HEADS['image/png'])), true);
  assert.equal(dataUrlContentMatches(dataUrl('image/png', HEADS['image/jpeg'])), false);
  assert.equal(dataUrlContentMatches(dataUrl('image/webp', Buffer.from('<svg onload=alert(1)>'))), false);
});

test('dataUrlContentMatches: nur der Kopf wird dekodiert, nicht die ganze Datei', () => {
  // 4 MB Bild: die Prüfung darf nicht an der Größe hängen.
  const big = Buffer.concat([HEADS['image/png'], Buffer.alloc(4 * 1024 * 1024, 7)]);
  assert.equal(dataUrlContentMatches(dataUrl('image/png', big)), true);
});

test('dataUrlContentMatches: was keine base64-data-URL ist, ist kein Bild', () => {
  for (const bad of ['', null, undefined, 'https://example.com/x.png', 'data:image/png,roh']) {
    assert.equal(dataUrlContentMatches(bad), false, `${bad} wurde akzeptiert`);
  }
});

test('dataUrlContentMatches: Zeilenumbrüche im base64 stören nicht', () => {
  // Manche Clients falten lange data-URLs.
  const folded = dataUrl('image/png', HEADS['image/png']).replace(/,/, ',\n  ');
  assert.equal(dataUrlContentMatches(folded), true);
});

// Verdrahtung (#937): jede Route, die eine data-URL annimmt, prueft auch deren Inhalt -
// haelt die Lint-Regel UPLOAD-CONTENT (F16), ueber alle Dateien unter server/routes/.

test('readDataUrlFile: der geteilte Leser prueft Form, Typ, Leere, Grenze und Inhalt, in dieser Reihenfolge', () => {
  const limits = { allowed: new Set(['application/pdf', 'text/plain']), maxBytes: 16 };
  const url = (/** @type {string} */ mime, /** @type {Buffer} */ bytes) => `data:${mime};base64,${bytes.toString('base64')}`;
  const pdf = HEADS['application/pdf'].subarray(0, 8);
  assert.equal(readDataUrlFile('xyz', limits).fault, 'shape');
  assert.equal(readDataUrlFile(url('image/png', HEADS['image/png']), limits).fault, 'type');
  assert.equal(readDataUrlFile('data:text/plain;base64,', limits).fault, 'empty');
  assert.equal(readDataUrlFile(url('text/plain', Buffer.alloc(17, 0x61)), limits).fault, 'size');
  assert.equal(readDataUrlFile(url('application/pdf', Buffer.from('kein pdf')), limits).fault, 'content');
  const { file, fault } = readDataUrlFile(url('APPLICATION/PDF', pdf), limits);
  assert.equal(fault, null);
  assert.deepEqual({ ...file, buffer: [...file.buffer] }, { mime: 'application/pdf', base64: pdf.toString('base64'), size: 8, buffer: [...pdf] });
  // Text ohne Signatur passiert (siehe oben), die Grenze gilt inklusive.
  assert.equal(readDataUrlFile(url('text/plain', Buffer.alloc(16, 0x61)), limits).fault, null);
});

// --------------------------------------------------------
// OpenDocument (#3797)
// --------------------------------------------------------

const ALLOWED = new Set([ODT, ODS, ODP, DOCX, XLSX]);
const faultOf = (/** @type {string} */ type, /** @type {Buffer} */ bytes, /** @type {string | undefined} */ name, maxBytes = 1 << 20) =>
  readDataUrlFile(fileUrl(type, bytes), { allowed: ALLOWED, maxBytes, name }).fault;

test('OpenDocument: a ZIP, a DOCX or another kind renamed to it is refused, and the reverse', () => {
  const plain = zip([{ name: 'notes.txt', data: 'made up' }]);
  assert.equal(faultOf(ODT, plain, 'notes.odt'), 'content');
  assert.equal(faultOf(ODT, officeOpenXml(), 'letter.odt'), 'content');
  assert.equal(faultOf(ODS, openDocument(ODT), 'letter.ods'), 'content');
  assert.equal(faultOf(DOCX, openDocument(ODT), 'letter.docx'), 'content');
  assert.equal(faultOf(XLSX, openDocument(ODS), 'sheet.xlsx'), 'content');
  assert.equal(faultOf(DOCX, officeOpenXml(), 'letter.docx'), null);
});

test('OpenDocument: the mimetype entry has to be first, stored, exact and complete', () => {
  const content = { name: 'content.xml', data: 'made up' };
  const broken = {
    compressed: zip([{ name: 'mimetype', data: ODT, deflate: true }, content]),
    'not first': zip([content, { name: 'mimetype', data: ODT }]),
    longer: zip([{ name: 'mimetype', data: `${ODT}\n` }, content]),
    template: openDocument(`${ODT}-template`),
    'another name': zip([{ name: 'mimetypes', data: ODT }]),
    'cut off': openDocument(ODT).subarray(0, 60),
    'ends with the type': openDocument(ODT).subarray(0, 38 + ODT.length),
    'header only': openDocument(ODT).subarray(0, 4),
  };
  for (const [label, bytes] of Object.entries(broken)) {
    assert.equal(faultOf(ODT, bytes, 'letter.odt'), 'content', label);
  }
});

test('OpenDocument: a password-protected file keeps its readable mimetype entry and is accepted', () => {
  const locked = zip([
    { name: 'mimetype', data: ODT },
    { name: 'content.xml', data: Buffer.alloc(64, 0xa7) },
    { name: 'META-INF/manifest.xml', data: '<manifest:encryption-data/>', deflate: true },
  ]);
  assert.equal(faultOf(ODT, locked, 'secret.odt'), null);
});

test('OpenDocument: a browser that names no type is answered by the file name and the content', () => {
  for (const sent of ['', 'application/octet-stream', 'application/zip', 'application/x-zip-compressed']) {
    for (const [ext, type] of [['odt', ODT], ['ods', ODS], ['odp', ODP]]) {
      const read = readDataUrlFile(fileUrl(sent, openDocument(type)), { allowed: ALLOWED, maxBytes: 1 << 20, name: `Familie.${ext.toUpperCase()}` });
      assert.equal(read.fault, null, `${sent} ${ext}`);
      assert.equal(read.file.mime, type);
    }
  }
  const unnamed = 'application/octet-stream';
  assert.equal(faultOf(unnamed, zip([{ name: 'a', data: 'a' }]), 'a.odt'), 'content');
  assert.equal(faultOf(unnamed, officeOpenXml(), 'a.odt'), 'content');
  assert.equal(faultOf(unnamed, openDocument(ODT), 'a.zip'), 'type');
  assert.equal(faultOf(unnamed, openDocument(ODT), undefined), 'type');
  assert.equal(faultOf('', openDocument(ODT), 'a.zip'), 'shape');
});

test('OpenDocument: templates and flat XML stay refused, and the size limit holds', () => {
  const unnamed = 'application/octet-stream';
  for (const name of ['a.ott', 'a.ots', 'a.otp', 'a.fodt']) {
    assert.equal(faultOf(unnamed, openDocument(`${ODT}-template`), name), 'type', name);
  }
  assert.equal(faultOf(`${ODT}-template`, openDocument(`${ODT}-template`), 'a.ott'), 'type');
  assert.equal(faultOf('application/vnd.oasis.opendocument.text-flat-xml', Buffer.from('<office:document/>'), 'a.fodt'), 'type');
  assert.equal(faultOf(ODT, Buffer.from('<?xml version="1.0"?><office:document/>'), 'a.odt'), 'content');
  const bytes = openDocument(ODT);
  assert.equal(faultOf(ODT, bytes, 'a.odt', bytes.length), null);
  assert.equal(faultOf(ODT, bytes, 'a.odt', bytes.length - 1), 'size');
});
