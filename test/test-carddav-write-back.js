/**
 * Test: CardDAV write-back (#1760, first step: edits)
 * Purpose: an edit to a contact from a CardDAV address book reaches the card on
 *          the server and nothing else of that card changes. Real routes, real
 *          sync, real tsdav over HTTP against test/caldav-fake-server.js.
 *          Every name and number is made up.
 * Run: node test/test-carddav-write-back.js
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createContactsMealsApp } from './contacts-meals-app.js';
import { startFakeDavServer } from './caldav-fake-server.js';
import { freshTestDbPath } from './tmp-db.js';

freshTestDbPath('carddav-write-back');
process.env.SESSION_SECRET = 'carddav-write-back-secret-32-bytes-long';

// Everything the server logs while the suite runs, to look for contact data.
/** @type {string[]} */
const logged = [];
for (const name of /** @type {const} */ (['log', 'info', 'warn', 'error', 'debug'])) {
  console[name] = (...args) => { logged.push(args.map(String).join(' ')); };
}
for (const stream of [process.stdout, process.stderr]) {
  const write = /** @type {any} */ (stream.write.bind(stream));
  stream.write = /** @type {any} */ ((/** @type {any} */ chunk, /** @type {any[]} */ ...rest) => { logged.push(String(chunk)); return write(chunk, ...rest); });
}

const db = await import('../server/db.js');
db.init();
const conn = db.get();
const sync = await import('../server/services/cardav-sync.js');
const { _setRemoteFetch } = await import('../server/utils/remote-fetch.js');

const app = await createContactsMealsApp({
  mount: ['cardav', 'contacts'],
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => { const id = Number(req.headers['x-user'] ?? 1); req.authUserId = id; req.authRole = id === 1 ? 'admin' : 'member'; req.session = { userId: id }; next(); },
});
const http = app.listen(0, '127.0.0.1');
await new Promise((r) => http.once('listening', () => r(undefined)));
const base = `http://127.0.0.1:${http.address().port}/api/v1/contacts`;
const dav = /** @type {any} */ (await startFakeDavServer());

/** @param {string} method @param {string} path @param {object} [body] @param {number} [user] 1 is the admin, 2 a member */
async function api(method, path, body, user = 1) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', 'x-user': String(user) }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const CARD = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'PRODID:-//Example//Phone 1.0//EN',
  'UID:uid-1',
  'N:Example;Ada;;Dr.;',
  'FN:Ada Example',
  'item1.EMAIL;TYPE=INTERNET;X-CUSTOM="a:b":ada@example.org',
  'item1.X-ABLabel:_$!<Other>!$_',
  'TEL;TYPE=CELL;TYPE=pref:+1 555 0100',
  'TEL;TYPE=WORK:+1 555 0101',
  'ADR;TYPE=HOME:;;1 Example Way;Sampletown;;12345;Nowhere',
  'BDAY:1980-02-03',
  'NOTE:first line\\nsecond\\, line\\; end',
  'CATEGORIES:Friends,Chess',
  'X-SOCIALPROFILE;type=example:http://example.org/ada?with=a very long valu',
  ' e that is folded across two lines',
  'PHOTO;ENCODING=b;TYPE=PNG:iVBORw0KGgo=',
  'REV:20200101T000000Z',
  'END:VCARD',
  '',
].join('\r\n');

/** @param {number} accountId */
const settleFlush = (accountId) => sync.flushContactWriteBack(accountId);
let books = 0;

/**
 * A server with one card, synced, with write-back on or off.
 * @returns {Promise<any>}
 */
async function scene(card = CARD, { writeBack = true } = {}) {
  dav.allowAll();
  dav.convertsCards(false);
  conn.prepare('DELETE FROM contacts WHERE carddav_uid IS NOT NULL').run();
  conn.prepare('DELETE FROM carddav_accounts').run();
  const book = dav.addCollection(`book${++books}`, { kind: 'addressbook' });
  dav.putObject(book, 'one.vcf', card);
  const accountId = Number(conn.prepare('INSERT INTO carddav_accounts (name, carddav_url, username, password) VALUES (?, ?, ?, ?)')
    .run('Example', dav.url, 'u', 'secret-pw').lastInsertRowid);
  const bookId = Number(conn.prepare('INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name) VALUES (?, ?, ?)')
    .run(accountId, book, 'Book').lastInsertRowid);
  await sync.syncAccount(accountId);
  if (writeBack) assert.equal((await api('PUT', `/cardav/addressbooks/${bookId}/write-back`, { enabled: true })).status, 200);
  const row = () => conn.prepare("SELECT * FROM contacts WHERE carddav_uid = 'uid-1'").get();
  const server = (name = 'one.vcf') => dav.getObject(book, name)?.data;
  const puts = () => dav.requests.filter((/** @type {any} */ r) => r.method === 'PUT' && r.path.startsWith(new URL(book).pathname));
  return { accountId, bookId, book, row, server, puts, id: row().id };
}

/**
 * The body the form sends for this contact: the whole record.
 * @param {number} id
 * @returns {Promise<any>}
 */
async function formBody(id) {
  const c = (await api('GET', `/${id}`)).body.data;
  return {
    name: c.name, category: c.category, phone: c.phone, email: c.email, address: c.address, notes: c.notes,
    birthday: c.birthday, birthday_year_unknown: c.birthday_year_unknown === 1,
    firstName: c.first_name ?? '', lastName: c.last_name ?? '', middleName: c.middle_name ?? '',
    namePrefix: c.name_prefix ?? '', nameSuffix: c.name_suffix ?? '',
    phones: c.phones.map((/** @type {any} */ p) => ({ label: p.label, value: p.value, isPrimary: p.isPrimary })),
    emails: c.emails.map((/** @type {any} */ p) => ({ label: p.label, value: p.value, isPrimary: p.isPrimary })),
  };
}

/** @param {any} scn @param {object} change */
async function edit(scn, change) {
  const body = { ...await formBody(scn.id), ...change };
  const res = await api('PUT', `/${scn.id}`, body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  await settleFlush(scn.accountId);
  return res.body.data;
}

const errors = async () => (await api('GET', '/cardav/accounts')).body.data[0].writeErrors;
const noRev = (/** @type {string} */ card) => card.replace(/REV:.*\r?\n/, '');

before(() => { conn.prepare("INSERT OR IGNORE INTO users (id, username, display_name, password_hash, role) VALUES (1, 'a', 'Admin', 'x', 'admin')").run(); });
after(async () => { http.close(); await dav.close(); });

describe('CardDAV write-back: the switch', () => {
  it('is off until an admin switches it on', async () => {
    const s = await scene(CARD, { writeBack: false });
    await edit(s, { notes: 'local only' });
    assert.equal(s.puts().length, 0);
    assert.equal(s.server(), CARD);
  });

  it('switching on does not send what already differed', async () => {
    const s = await scene(CARD, { writeBack: false });
    await edit(s, { notes: 'changed before the switch' });
    await api('PUT', `/cardav/addressbooks/${s.bookId}/write-back`, { enabled: true });
    await sync.syncAccount(s.accountId);
    assert.equal(s.puts().length, 0);
    await edit(s, { nameSuffix: 'Jr.' });
    assert.ok(s.server().includes('NOTE:first line\\nsecond\\, line\\; end'));
    assert.ok(s.server().includes('N:Example;Ada;;Dr.;Jr.'));
  });

  it('switching off forgets what still waits', async () => {
    const s = await scene();
    dav.refuse({ method: 'PUT', status: 503 });
    await edit(s, { notes: 'waiting' });
    assert.ok(s.row().carddav_dirty);
    await api('PUT', `/cardav/addressbooks/${s.bookId}/write-back`, { enabled: false });
    assert.equal(s.row().carddav_dirty, null);
    assert.deepEqual(await errors(), []);
  });

  it('is the admin\'s alone, and once on it writes what a member edits', async () => {
    const s = await scene(CARD, { writeBack: false });
    const path = `/cardav/addressbooks/${s.bookId}/write-back`;
    assert.equal((await api('PUT', path, { enabled: true }, 2)).status, 403);
    assert.equal((await api('GET', '/cardav/accounts', undefined, 2)).status, 403);
    assert.equal((await api('PUT', path, { enabled: true })).status, 200);
    const res = await api('PUT', `/${s.id}`, { ...await formBody(s.id), notes: 'by a member' }, 2);
    assert.equal(res.status, 200);
    await settleFlush(s.accountId);
    assert.ok(s.server().includes('NOTE:by a member'));
  });

  it('answers never carry the pending mark', async () => {
    const s = await scene();
    dav.refuse({ method: 'PUT', status: 503 });
    const answer = await edit(s, { notes: 'waiting' });
    const list = (await api('GET', '/')).body.data.find((/** @type {any} */ c) => c.id === s.id);
    for (const contact of [answer, list]) {
      assert.deepEqual(Object.keys(contact).filter((k) => /^carddav_(dirty|write)/.test(k)), []);
    }
  });
});

describe('CardDAV write-back: what is written', () => {
  it('the record sent back unchanged writes nothing', async () => {
    const s = await scene();
    const seen = dav.requests.length;
    await edit(s, {});
    // Not even a read: nothing of the server is asked about an unchanged contact.
    assert.equal(dav.requests.length, seen);
    assert.equal(s.row().carddav_dirty, null);
  });

  it('changes only the edited lines, with If-Match, everything else as text', async () => {
    const s = await scene();
    const body = await formBody(s.id);
    const etag = dav.getObject(s.book, 'one.vcf').etag;
    await edit(s, {
      lastName: 'Sample', name: 'Ada Sample',
      phones: body.phones.map((/** @type {any} */ p) => (p.value === '+1 555 0100' ? { ...p, value: '+1 555 0199' } : p)),
      phone: '+1 555 0199',
      email: 'ada@example.net',
      emails: [{ ...body.emails[0], value: 'ada@example.net' }],
      birthday: '1981-03-04',
      notes: 'new; note, with\nlines',
    });
    assert.equal(s.puts().length, 1);
    assert.equal(s.puts()[0].headers['if-match'], etag);
    assert.match(s.puts()[0].headers.authorization, /^Basic /);
    const got = dav.requests.filter((/** @type {any} */ r) => r.method === 'GET').pop();
    assert.equal(got.headers['accept-encoding'], 'identity');
    assert.equal(noRev(s.server()), noRev(CARD)
      .replace('N:Example;Ada;;Dr.;', 'N:Sample;Ada;;Dr.;')
      .replace('FN:Ada Example', 'FN:Ada Sample')
      .replace(':ada@example.org', ':ada@example.net')
      .replace('pref:+1 555 0100', 'pref:+1 555 0199')
      .replace('BDAY:1980-02-03', 'BDAY:1981-03-04')
      .replace('NOTE:first line\\nsecond\\, line\\; end', 'NOTE:new\\; note\\, with\\nlines'));
    assert.match(s.server(), /REV:\d{8}T\d{6}Z\r\n/);
    assert.equal(s.row().carddav_dirty, null);
    // What came back in is what went out: the next sync writes nothing.
    await sync.syncAccount(s.accountId);
    assert.equal(s.puts().length, 1);
  });

  it('removing an e-mail takes its group label, adding a number appends a line', async () => {
    const s = await scene();
    const body = await formBody(s.id);
    await edit(s, {
      email: null, emails: [],
      phones: [...body.phones, { label: 'home', value: '+1 555 0102', isPrimary: false }],
    });
    assert.equal(noRev(s.server()), noRev(CARD)
      .replace('item1.EMAIL;TYPE=INTERNET;X-CUSTOM="a:b":ada@example.org\r\nitem1.X-ABLabel:_$!<Other>!$_\r\n', '')
      .replace('END:VCARD', 'TEL;TYPE=HOME:+1 555 0102\r\nEND:VCARD'));
  });

  it('a tel: address stays one, its extension unescaped', async () => {
    const scn = await scene(['BEGIN:VCARD', 'VERSION:4.0', 'UID:uid-1', 'FN:Ada Example', 'TEL;VALUE=uri;TYPE=work:tel:+15550100;ext=5', 'END:VCARD', ''].join('\r\n'));
    await edit(scn, { phones: [{ label: 'work', value: 'tel:+15550100;ext=6', isPrimary: true }] });
    assert.match(scn.server(), /\r\nTEL;VALUE=uri;TYPE=work:tel:\+15550100;ext=6\r\n/);
  });

  it('a yearless birthday in vCard 4.0 with bare line feeds keeps its form', async () => {
    const card = 'BEGIN:VCARD\nVERSION:4.0\nUID:uid-1\nFN:Bo Sample\nBDAY:--0704\nTEL;VALUE=uri;TYPE=cell:tel:+15550103\nX-UNKNOWN;P=1:kept\\,\nEND:VCARD\n';
    const s = await scene(card);
    await edit(s, { birthday: '2000-08-09', birthday_year_unknown: true });
    assert.equal(s.server(), card.replace('BDAY:--0704', 'BDAY:--0809'));
  });

  it('a long note is folded at 75 octets and reads back whole', async () => {
    const s = await scene();
    const note = 'Zoë '.repeat(60).trim();
    await edit(s, { notes: note });
    for (const line of s.server().split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
    assert.equal(/** @type {any} */ (sync.parseVCard(s.server())).notes, note);
  });

  it('a server that converts on GET (sabre/dav) is asked for the version it stores', async () => {
    for (const version of ['4.0', '3.0']) {
      const card = ['BEGIN:VCARD', `VERSION:${version}`, 'UID:uid-1', 'FN:Ada Example', 'X-PHONETIC:ay-da', 'NOTE:old', 'END:VCARD', ''].join('\r\n');
      const s = await scene(card);
      dav.convertsCards(true);
      await edit(s, { notes: 'new' });
      assert.equal(s.server(), card.replace('NOTE:old', 'NOTE:new'), version);
    }
  });

  it('a card that is not UTF-8 is not touched', async () => {
    const s = await scene();
    const latin1 = Buffer.from(CARD.replace('Sampletown', 'M\u00fchlweg'), 'latin1');
    dav.putObject(s.book, 'one.vcf', latin1);
    await edit(s, { notes: 'mine' });
    assert.equal(s.puts().length, 0);
    assert.equal((await errors())[0].reason, 'unsupported');
  });

  it('removing a value leaves the label of a group that still holds another', async () => {
    const card = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:uid-1', 'FN:Ada Example',
      'item1.TEL:+1 555 0100', 'item1.EMAIL:ada@example.org', 'item1.X-ABLabel:Desk', 'END:VCARD', ''].join('\r\n');
    const s = await scene(card);
    await edit(s, { email: null, emails: [] });
    assert.equal(s.server(), card.replace('item1.EMAIL:ada@example.org\r\n', ''));
  });

  it('a parameter with a stray quote does not cost the line its property', async () => {
    const card = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:uid-1', 'FN:Ada Example', 'TEL;X-NOTE=5" screen:+1 555 0100', 'END:VCARD', ''].join('\r\n');
    const s = await scene(card);
    await edit(s, { phone: '+1 555 0199', phones: [{ label: 'other', value: '+1 555 0199', isPrimary: true }] });
    assert.equal(s.server(), card.replace('0100', '0199'));
  });

  it('a line break in a number does not become a line of the card', async () => {
    const s = await scene(['BEGIN:VCARD', 'VERSION:4.0', 'UID:uid-1', 'FN:Ada Example', 'END:VCARD', ''].join('\r\n'));
    await edit(s, { phones: [{ label: 'work', value: 'tel:+15550100\r\nNOTE:injected', isPrimary: true }] });
    assert.doesNotMatch(s.server(), /^NOTE:/m);
  });

  it('the address and the category are left as the server has them', async () => {
    const s = await scene();
    await edit(s, { address: 'somewhere else', category: 'doctor' });
    assert.equal(s.puts().length, 0);
    assert.equal(s.server(), CARD);
  });

  it('a merged contact and a household member are not written', async () => {
    for (const column of ["carddav_origin = 'merged'", 'family_user_id = 1']) {
      const s = await scene();
      conn.prepare(`UPDATE contacts SET ${column} WHERE id = ?`).run(s.id);
      await edit(s, { notes: 'stays here' });
      assert.equal(s.puts().length, 0, column);
      conn.prepare('DELETE FROM contacts WHERE id = ?').run(s.id);
    }
  });

  it('a card with only a full name is renamed, not restructured by a save', async () => {
    const card = 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:uid-1\r\nN:;;;;\r\nFN:Example Support Desk\r\nEND:VCARD\r\n';
    const s = await scene(card);
    await edit(s, {});
    // The form guesses parts from a name that has none stored.
    await edit(s, { firstName: 'Example Support', lastName: 'Desk' });
    assert.equal(s.puts().length, 0);
    await edit(s, { name: 'Example Support Line', firstName: 'Example Support', lastName: 'Line' });
    assert.equal(s.server(), card.replace('N:;;;;', 'N:Line;Example Support;;;').replace('Desk', 'Line'));
  });

  it('a server that rewrites the card starts no loop', async () => {
    const s = await scene();
    await edit(s, { notes: 'mine' });
    dav.putObject(s.book, 'one.vcf', s.server().replace('NOTE:mine', 'NOTE:mine (tidied by the server)'));
    await sync.syncAccount(s.accountId);
    await sync.syncAccount(s.accountId);
    assert.equal(s.puts().length, 1);
    assert.equal(s.row().notes, 'mine');
  });
});

describe('CardDAV write-back: conflicts and failures', () => {
  it('a field changed on both sides stays as it is on the server, the others go', async () => {
    const s = await scene();
    dav.putObject(s.book, 'one.vcf', CARD.replace('NOTE:first line\\nsecond\\, line\\; end', 'NOTE:written elsewhere'));
    await edit(s, { notes: 'written here', birthday: '1981-03-04' });
    assert.ok(s.server().includes('NOTE:written elsewhere\r\n'));
    assert.ok(s.server().includes('BDAY:1981-03-04\r\n'));
    assert.deepEqual(await errors(), [{ contactId: s.id, name: 'Ada Example', reason: 'conflict' }]);
    assert.equal(s.row().notes, 'written here');
    assert.equal(s.row().carddav_dirty, null);
  });

  it('when every edited field conflicts, nothing is sent', async () => {
    const s = await scene();
    dav.putObject(s.book, 'one.vcf', CARD.replace('NOTE:first line\\nsecond\\, line\\; end', 'NOTE:written elsewhere'));
    await edit(s, { notes: 'written here' });
    assert.equal(s.puts().length, 0);
    assert.equal((await errors())[0].reason, 'conflict');
  });

  it('a card deleted on the server is not created again', async () => {
    const s = await scene();
    dav.putObject(s.book, 'other.vcf', CARD.replace('UID:uid-1', 'UID:uid-2').replaceAll('ada@', 'eve@').replaceAll('555 010', '555 020'));
    dav.removeObject(s.book, 'one.vcf');
    await edit(s, { notes: 'late' });
    assert.equal(s.puts().length, 0);
    assert.equal((await errors())[0].reason, 'gone');
  });

  it('an address book that lists nothing is not read as a deletion', async () => {
    const s = await scene();
    dav.removeObject(s.book, 'one.vcf');
    await edit(s, { notes: 'kept' });
    assert.ok(s.row().carddav_dirty);
    assert.equal((await errors())[0].reason, 'unreachable');
  });

  it('a card moved to another address is found by its UID', async () => {
    const s = await scene();
    dav.removeObject(s.book, 'one.vcf');
    dav.putObject(s.book, 'moved.vcf', CARD);
    await edit(s, { notes: 'follows' });
    assert.ok(s.server('moved.vcf').includes('NOTE:follows'));
    assert.equal(s.server(), undefined);
  });

  it('a read-only book keeps the edit, names it on the account, and takes it later', async () => {
    const s = await scene();
    dav.refuse({ method: 'PUT', status: 403 });
    await edit(s, { notes: 'kept' });
    for (let i = 0; i < 6; i++) await sync.syncAccount(s.accountId);
    assert.equal(s.row().notes, 'kept');
    assert.ok(s.row().carddav_dirty);
    assert.equal(s.row().carddav_write_attempts, 0);
    assert.equal((await errors())[0].reason, 'refused');
    dav.allowAll();
    await sync.syncAccount(s.accountId);
    assert.ok(s.server().includes('NOTE:kept'));
    assert.deepEqual(await errors(), []);
  });

  it('gives up on a card that keeps answering 412, after five attempts', async () => {
    const s = await scene();
    dav.refuse({ method: 'PUT', status: 412 });
    await edit(s, { notes: 'never' });
    for (let i = 0; i < 8; i++) await sync.syncAccount(s.accountId);
    assert.equal(s.puts().length, 5);
    assert.equal(s.row().carddav_dirty, null);
    assert.equal((await errors())[0].reason, 'conflict');
  });

  it('a waiting edit is not overwritten by the sync that cannot send it', async () => {
    const s = await scene();
    const body = await formBody(s.id);
    dav.refuse({ method: 'PUT', status: 503 });
    const phones = body.phones.map((/** @type {any} */ p) => (p.value === '+1 555 0101' ? { ...p, value: '+1 555 0177' } : p));
    await edit(s, { phones });
    await sync.syncAccount(s.accountId);
    assert.ok((await formBody(s.id)).phones.some((/** @type {any} */ p) => p.value === '+1 555 0177'));
  });

  it('an edit made while the one before it is being sent goes out too', async () => {
    const s = await scene();
    let release = () => {};
    let reached = () => {};
    const held = new Promise((r) => { release = () => r(undefined); });
    const sending = new Promise((r) => { reached = () => r(undefined); });
    let first = true;
    _setRemoteFetch(async (url, init) => {
      if (init?.method === 'PUT' && first) { first = false; reached(); await held; }
      return fetch(url, init);
    });
    try {
      assert.equal((await api('PUT', `/${s.id}`, { ...await formBody(s.id), notes: 'first' })).status, 200);
      await sending;
      assert.equal((await api('PUT', `/${s.id}`, { ...await formBody(s.id), notes: 'second' })).status, 200);
      release();
      await settleFlush(s.accountId);
      await settleFlush(s.accountId);
    } finally {
      _setRemoteFetch(null);
    }
    assert.ok(s.server().includes('NOTE:second\r\n'));
    assert.equal(s.puts().length, 2);
    assert.equal(s.row().carddav_dirty, null);
    assert.deepEqual(await errors(), []);
  });

  it('two edits that both wait are both sent', async () => {
    const s = await scene();
    dav.refuse({ method: 'PUT', status: 503 });
    await edit(s, { notes: 'first' });
    await edit(s, { birthday: '1981-03-04' });
    dav.allowAll();
    await sync.syncAccount(s.accountId);
    assert.ok(s.server().includes('NOTE:first\r\n'));
    assert.ok(s.server().includes('BDAY:1981-03-04\r\n'));
  });

  it('removing the account while an edit waits leaves nothing to send', async () => {
    const s = await scene();
    dav.refuse({ method: 'PUT', status: 503 });
    await edit(s, { notes: 'orphaned' });
    assert.equal((await api('DELETE', `/cardav/accounts/${s.accountId}`)).status, 200);
    assert.equal(s.row().carddav_dirty, null);
  });

  it('a server that does not answer is named on the account at once', async () => {
    const s = await scene();
    dav.refuse({ method: 'PROPFIND', status: 503 });
    await edit(s, { notes: 'later' });
    assert.equal((await errors())[0].reason, 'unreachable');
    assert.ok(s.row().carddav_dirty);
  });

  it('a refused password is named as a refusal, not as an unreachable server', async () => {
    const s = await scene();
    dav.refuse({ method: 'PROPFIND', status: 401 });
    await edit(s, { notes: 'later' });
    assert.equal((await errors())[0].reason, 'refused');
    assert.ok(s.row().carddav_dirty);
  });

  it('a card it cannot patch safely is not touched', async () => {
    const card = 'BEGIN:VCARD\r\nVERSION:2.1\r\nUID:uid-1\r\nN:Sample;Cy\r\nNOTE;ENCODING=QUOTED-PRINTABLE:a=3Db\r\nEND:VCARD\r\n';
    const s = await scene(card);
    await edit(s, { notes: 'mine' });
    assert.equal(s.server(), card);
    assert.equal((await errors())[0].reason, 'unsupported');
  });

  it('logs ids and statuses, never what is in a card or the password', () => {
    const all = logged.join('\n');
    assert.match(all, /Writing contact \d+ failed/);
    for (const secret of ['Ada', '555 01', 'ada@example', 'secret-pw', 'written here']) {
      assert.ok(!all.includes(secret), `a log line carries "${secret}"`);
    }
  });
});
