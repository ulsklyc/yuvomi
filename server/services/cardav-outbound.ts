/**
 * Modul: CardDAV write-back (#1760, first step: edits)
 * Zweck: An edit to a contact that came from an address book goes back to that
 *        address book, and only to that one. The pattern of the event and task
 *        outbounds: marked inside the request (`contacts.carddav_dirty`), sent
 *        afterwards, repeated by the next sync, given up after
 *        MAX_OUTBOUND_ATTEMPTS, the reason kept on the row.
 * Abhängigkeiten: utils/vcard-patch.js, utils/remote-fetch.js, calendar-outbound/policy.js
 *
 * Deletions, contacts created here, merged contacts (`carddav_origin = 'merged'`),
 * contacts of household members and photos are not written.
 *
 * No name, address or card content goes into a log line: ids and statuses only.
 */

import { createLogger } from '../logger.js';
import { clean, hasWritableChange, patchVCard, type Entry, type Parse, type Snapshot } from '../utils/vcard-patch.ts';
import { createRemoteFetch } from '../utils/remote-fetch.js';
import { sameCredentialOrigin } from '../utils/credential-origin.js';
import { davFailureAction } from './calendar-outbound/policy.js';

const log = createLogger('CardDAV-Outbound');

type Conn = ReturnType<typeof import('../db.js').get>;
type PendingRow = { id: number; uid: string; book: string; dirty: string; attempts: number };
type Failure = { status?: number };

/** A contact is written back only from here: its own book, switched on, and nobody's local record. */
const WRITABLE = `
  contacts.carddav_origin = 'remote' AND contacts.family_user_id IS NULL AND contacts.carddav_uid IS NOT NULL
  AND EXISTS (SELECT 1 FROM carddav_addressbook_selection s
               WHERE s.account_id = contacts.carddav_account_id AND s.addressbook_url = contacts.carddav_addressbook_url
                 AND s.enabled = 1 AND s.write_back = 1)`;

/** The written fields of a contact, or null when it is not written back at all. */
export function writeBackSnapshot(conn: Conn, contactId: number): Snapshot | null {
  const row = conn.prepare(`SELECT * FROM contacts WHERE id = ? AND ${WRITABLE}`).get(contactId) as Record<string, any> | undefined;
  if (!row) return null;
  // The form and the reader show the list; the single column counts only without one.
  const list = (table: 'contact_phones' | 'contact_emails', single: string | null): Entry[] => {
    const rows = conn.prepare(`SELECT label, value FROM ${table} WHERE contact_id = ? ORDER BY is_primary DESC, id`).all(contactId) as Entry[];
    const filled = rows.filter((r) => clean(r.value));
    return filled.length ? filled : (clean(single) ? [{ label: 'other', value: String(single) }] : []);
  };
  return {
    name: row.name,
    parts: {
      lastName: row.last_name, firstName: row.first_name, middleName: row.middle_name,
      namePrefix: row.name_prefix, nameSuffix: row.name_suffix,
    },
    phones: list('contact_phones', row.phone),
    emails: list('contact_emails', row.email),
    notes: row.notes,
    birthday: row.birthday ? { date: row.birthday, yearUnknown: row.birthday_year_unknown === 1 } : null,
  };
}

/**
 * Called inside the write transaction of an edit, with the snapshot taken before
 * it. A mark that already waits keeps its older `before`.
 * @returns the account to flush, if this edit has something to write
 */
export function markContactForWriteBack(conn: Conn, contactId: number, before: Snapshot | null): number | null {
  const after = before && writeBackSnapshot(conn, contactId);
  if (!after || !hasWritableChange(before, after)) return null;
  conn.prepare(`
    UPDATE contacts SET carddav_dirty = COALESCE(carddav_dirty, ?), carddav_write_attempts = 0, carddav_write_error = NULL
    WHERE id = ?
  `).run(JSON.stringify(before), contactId);
  return (conn.prepare('SELECT carddav_account_id AS id FROM contacts WHERE id = ?').get(contactId) as { id: number }).id;
}

/** Forgets pending edits and failures: the switch went off, or the link ended. */
export function dropPendingWrites(conn: Conn, accountId: number, addressbookUrl: string | null = null): void {
  conn.prepare(`
    UPDATE contacts SET carddav_dirty = NULL, carddav_write_attempts = 0, carddav_write_error = NULL
    WHERE carddav_account_id = ? AND (? IS NULL OR carddav_addressbook_url = ?)
  `).run(accountId, addressbookUrl, addressbookUrl);
}

function pending(conn: Conn, accountId: number): PendingRow[] {
  return conn.prepare(`
    SELECT id, carddav_uid AS uid, carddav_addressbook_url AS book, carddav_dirty AS dirty, carddav_write_attempts AS attempts
    FROM contacts WHERE carddav_account_id = ? AND carddav_dirty IS NOT NULL AND ${WRITABLE} ORDER BY id
  `).all(accountId) as PendingRow[];
}

/** No connection, so no contact was tried: say why, keep the marks. */
export function noteNotConnected(conn: Conn, accountId: number, err: unknown): void {
  const status = (err as Failure | undefined)?.status;
  conn.prepare(`
    UPDATE contacts SET carddav_write_error = ?
    WHERE carddav_account_id = ? AND carddav_dirty IS NOT NULL
  `).run(status === 401 || status === 403 ? 'refused' : 'unreachable', accountId);
}

export function hasPendingWrites(conn: Conn, accountId: number): boolean {
  return pending(conn, accountId).length > 0;
}

/**
 * Ends one mark. `sent` is what went out (or was found impossible): when the
 * contact was edited again meanwhile, the mark stays and starts from `sent`.
 */
function settle(conn: Conn, row: PendingRow, problem: string | null, sent: Snapshot | null = null): void {
  const now = sent && writeBackSnapshot(conn, row.id);
  const again = sent && now && hasWritableChange(sent, now);
  // Only the mark that was worked on: a switch turned off meanwhile stays off.
  conn.prepare(`
    UPDATE contacts SET carddav_dirty = ?, carddav_write_attempts = 0, carddav_write_error = ?
    WHERE id = ? AND carddav_dirty IS NOT NULL
  `).run(again ? JSON.stringify(sent) : null, problem, row.id);
  if (problem) log.warn(`Contact ${row.id} was not fully written to its address book: ${problem}.`);
}

function failed(conn: Conn, row: PendingRow, err: unknown): void {
  const status = (err as Failure | undefined)?.status;
  const reason = typeof status === 'number' ? (status === 412 ? 'conflict' : 'refused') : 'unreachable';
  const action = davFailureAction(err, row.attempts);
  if (action === 'settled') return settle(conn, row, 'gone');
  const attempts = action === 'retry' ? row.attempts + 1 : row.attempts;
  conn.prepare(`
    UPDATE contacts SET carddav_dirty = CASE WHEN ? THEN NULL ELSE carddav_dirty END,
      carddav_write_attempts = ?, carddav_write_error = ?
    WHERE id = ? AND carddav_dirty IS NOT NULL
  `).run(action === 'give-up' ? 1 : 0, attempts, reason, row.id);
  log.warn(`Writing contact ${row.id} failed (${typeof status === 'number' ? `HTTP ${status}` : 'no answer'}), ${action}.`);
}

const versionOf = (text: string): string | null => /^VERSION:(\d\.\d)/m.exec(text)?.[1] ?? null;

/** The card as text, or null: other bytes than UTF-8 would not go back as they came. */
function utf8(bytes: ArrayBuffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * The vCard version the card is stored in. PROPFIND hands out the stored bytes
 * where GET may convert them; null where a server does not answer it.
 */
async function storedVersion(request: ReturnType<typeof createRemoteFetch>, url: string, authorization: string): Promise<string | null> {
  const res = await request(url, {
    method: 'PROPFIND',
    headers: { authorization, depth: '0', 'content-type': 'application/xml; charset=utf-8' },
    body: '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav">'
      + '<d:prop><c:address-data/></d:prop></d:propfind>',
  });
  const text = await res.text();
  return res.status === 207 ? versionOf(text) : null;
}

type Write = {
  conn: Conn;
  account: { id: number; carddav_url: string; username: string; password: string };
  client: any;
  fetchObjects: (client: any, book: any) => Promise<{ url: string; data?: string }[]>;
  parse: Parse;
};

/**
 * Writes every pending edit of one account. Runs inside the account's lock
 * (`carddav:<id>`), so it never overlaps a sync of the same account. Never throws.
 */
export async function writePendingContacts({ conn, account, client, fetchObjects, parse }: Write): Promise<void> {
  if (!pending(conn, account.id).length) return;
  const request = createRemoteFetch(account.carddav_url);
  const authorization = `Basic ${Buffer.from(`${account.username}:${account.password}`).toString('base64')}`;
  const books = new Map<string, Map<string, string[]> | null>();
  let serverBooks: { url: string }[] | null = null;

  /** UID → addresses of the objects of one book, read once per run. */
  const indexOf = async (bookUrl: string): Promise<Map<string, string[]> | null> => {
    if (books.has(bookUrl)) return books.get(bookUrl) ?? null;
    serverBooks ??= await client.fetchAddressBooks();
    const book = serverBooks!.find((b) => b.url === bookUrl);
    let index: Map<string, string[]> | null = null;
    if (book) {
      index = new Map();
      for (const object of await fetchObjects(client, book)) {
        const uid = parse(object.data || '').uid;
        if (uid) index.set(uid, [...(index.get(uid) ?? []), new URL(object.url, bookUrl).href]);
      }
    }
    books.set(bookUrl, index);
    return index;
  };
  const refusal = (status: number | undefined) => Object.assign(new Error(`HTTP ${status}`), { status });

  for (const listed of pending(conn, account.id)) {
    // Read again: switched off, deleted or edited while an earlier request ran.
    const row = pending(conn, account.id).find((r) => r.id === listed.id);
    if (!row) continue;
    let index = null;
    try {
      index = await indexOf(row.book);
    } catch (err) {
      // A 404 for the book says nothing about the card: not "gone".
      failed(conn, row, (err as Failure).status === 404 ? new Error('address book not found') : err);
      continue;
    }
    // Missing from the listing: nothing is known about the card either.
    // An empty book says as little: far more often a hiccup than every card gone.
    if (!index?.size) { failed(conn, row, new Error('address book not listed')); continue; }
    try {
      const urls = index.get(row.uid) ?? [];
      if (urls.length !== 1) { settle(conn, row, urls.length ? 'ambiguous' : 'gone'); continue; }
      const [url] = urls;
      // The server of the account, or of the address book it listed: the rule of
      // the calendar client (`withAccountOrigin`).
      if (!sameCredentialOrigin(url, account.carddav_url) && !sameCredentialOrigin(url, row.book)) { settle(conn, row, 'unsupported'); continue; }

      // sabre/dav (Nextcloud) converts on GET to the vCard version `Accept`
      // names, 3.0 without one, and drops what that version does not know.
      const stored = await storedVersion(request, url, authorization);
      // The card as the server holds it now, byte for byte: a REPORT answer is
      // XML and has lost its CR line ends. Uncompressed: a compressing proxy
      // changes the ETag that `If-Match` then has to match.
      const got = await request(url, {
        headers: { authorization, accept: stored === '4.0' ? 'text/vcard; version=4.0' : 'text/vcard', 'accept-encoding': 'identity' },
      });
      if (!got.ok) throw refusal(got.status);
      const etag = got.headers.get('etag');
      const card = utf8(await got.arrayBuffer());
      if (!etag || card === null || parse(card).uid !== row.uid || (stored && versionOf(card) !== stored)) {
        settle(conn, row, 'unsupported');
        continue;
      }

      // Both marks and contact may have moved during the awaits above.
      const fresh = pending(conn, account.id).find((r) => r.id === row.id);
      if (!fresh) continue;
      const sent = writeBackSnapshot(conn, row.id);
      if (!sent) continue;
      const patched = patchVCard(card, JSON.parse(fresh.dirty), sent, parse);
      if (!patched) { settle(conn, fresh, 'unsupported'); continue; }
      if (patched.text !== card) {
        const put = await client.updateVCard({ vCard: { url, data: patched.text, etag } });
        if (put?.ok !== true) throw refusal(put?.status);
      }
      settle(conn, fresh, patched.conflicts.length ? 'conflict' : null, sent);
    } catch (err) {
      failed(conn, row, err);
    }
  }
}
