import { openSchemaDb } from './helpers/schema-db.js';
import http from 'node:http';
import zlib from 'node:zlib';
import { localToUTCOccurrence, shiftDateKey, todayKey, utcDateKey, utcToWall } from '../server/utils/timezone.js';
import { matchesRRuleByday, nextOccurrence } from '../server/services/recurrence.js';
import { writeDefaultAssignees } from '../server/services/default-assignees.js';
import { eventThread } from '../server/services/event-comments.ts';
import { normalizeUrl, checkSSRF, isPrivateNetworkAllowed, fetchAndParse } from '../server/services/ics-subscription.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}: ${err.message}`); failed++; }
}
async function atest(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}: ${err.message}`); failed++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'Assertion failed'); }
async function assertThrows(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg || 'expected throw');
}
const ENV_FLAG = 'ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK';

const db = openSchemaDb(); // volles Schema aus der Baseline (test/helpers/schema-db.js)

const uid1 = db.prepare(`INSERT INTO users (username,display_name,password_hash,role) VALUES ('admin','Admin','x','admin')`).run().lastInsertRowid;
const uid2 = db.prepare(`INSERT INTO users (username,display_name,password_hash) VALUES ('maria','Maria','x')`).run().lastInsertRowid;

console.log('\n[ICS-Subscription-Test] DB-Schema\n');

let subId;

test('Abonnement anlegen', () => {
  subId = db.prepare(`INSERT INTO ics_subscriptions (name,url,color,shared,created_by) VALUES ('Feiertage','https://x.com/de.ics','#FF3B30',0,?)`).run(uid1).lastInsertRowid;
  assert(subId > 0);
});

test('Geteiltes Abonnement anlegen', () => {
  const id = db.prepare(`INSERT INTO ics_subscriptions (name,url,color,shared,created_by) VALUES ('Schulferien','https://x.com/school.ics','#34C759',1,?)`).run(uid2).lastInsertRowid;
  assert(id > 0);
});

test('ICS-Event einfügen (external_source=ics)', () => {
  const id = db.prepare(`INSERT INTO calendar_events (title,start_datetime,all_day,external_source,external_calendar_id,subscription_id,created_by) VALUES ('Neujahr','2026-01-01',1,'ics','neujahr@test',?,?)`).run(subId, uid1).lastInsertRowid;
  assert(id > 0);
});

test('Doppelte UID in gleicher Subscription verletzt UNIQUE', () => {
  let threw = false;
  try { db.prepare(`INSERT INTO calendar_events (title,start_datetime,all_day,external_source,external_calendar_id,subscription_id,created_by) VALUES ('Dup','2026-01-01',1,'ics','neujahr@test',?,?)`).run(subId, uid1); }
  catch { threw = true; }
  assert(threw, 'UNIQUE should fire');
});

test('Gleiche UID in anderer Subscription erlaubt', () => {
  const sub2 = db.prepare(`INSERT INTO ics_subscriptions (name,url,color,created_by) VALUES ('Sub2','https://b.com/b.ics','#000',?)`).run(uid1).lastInsertRowid;
  const id = db.prepare(`INSERT INTO calendar_events (title,start_datetime,all_day,external_source,external_calendar_id,subscription_id,created_by) VALUES ('Neujahr2','2026-01-01',1,'ics','neujahr@test',?,?)`).run(sub2, uid1).lastInsertRowid;
  assert(id > 0);
});

test('user_modified Default ist 0', () => {
  const ev = db.prepare(`SELECT user_modified FROM calendar_events WHERE subscription_id = ?`).get(subId);
  assert(ev.user_modified === 0);
});

test('user_modified auf 1 setzen', () => {
  db.prepare(`UPDATE calendar_events SET user_modified = 1 WHERE subscription_id = ?`).run(subId);
  assert(db.prepare(`SELECT user_modified FROM calendar_events WHERE subscription_id = ?`).get(subId).user_modified === 1);
});

test('Sichtbarkeitsfilter: privates Abo unsichtbar für anderen User', () => {
  const rows = db.prepare(`
    SELECT e.id FROM calendar_events e
    JOIN ics_subscriptions s ON s.id = e.subscription_id
    WHERE e.external_source = 'ics' AND (s.shared = 1 OR s.created_by = ?)
  `).all(uid2);
  const ids = rows.map(r => r.id);
  const neujahr = db.prepare(`SELECT id FROM calendar_events WHERE external_calendar_id = 'neujahr@test' AND subscription_id = ?`).get(subId);
  assert(!ids.includes(neujahr.id), 'privates Abo nicht sichtbar für uid2');
});

test('Cascade delete: Subscription löschen entfernt Events', () => {
  const tmp = db.prepare(`INSERT INTO ics_subscriptions (name,url,color,created_by) VALUES ('Tmp','https://t.com/t.ics','#999',?)`).run(uid1).lastInsertRowid;
  db.prepare(`INSERT INTO calendar_events (title,start_datetime,all_day,external_source,external_calendar_id,subscription_id,created_by) VALUES ('TmpEv','2026-06-01',1,'ics','tmp@test',?,?)`).run(tmp, uid1);
  db.prepare(`DELETE FROM ics_subscriptions WHERE id = ?`).run(tmp);
  assert(db.prepare(`SELECT count(*) as c FROM calendar_events WHERE subscription_id = ?`).get(tmp).c === 0, 'cascade failed');
});

test('external_source CHECK blockiert ungültige Werte', () => {
  let threw = false;
  try { db.prepare(`INSERT INTO calendar_events (title,start_datetime,external_source,created_by) VALUES ('Bad','2026-01-01','invalid',?)`).run(uid1); }
  catch { threw = true; }
  assert(threw, 'CHECK should reject invalid external_source');
});

console.log('\n[ICS-Subscription-Test] URL-Validierung & Private-Network-Opt-in\n');

await (async () => {
  // --- Flag-Parsing (isPrivateNetworkAllowed) ---
  for (const [val, expected] of [['true', true], ['1', true], ['  true  ', true],
    ['false', false], ['0', false], ['yes', false], ['', false]]) {
    test(`isPrivateNetworkAllowed('${val}') === ${expected}`, () => {
      process.env[ENV_FLAG] = val;
      assert(isPrivateNetworkAllowed() === expected);
    });
  }
  test('isPrivateNetworkAllowed() ohne env === false', () => {
    delete process.env[ENV_FLAG];
    assert(isPrivateNetworkAllowed() === false);
  });

  // --- normalizeUrl: Default (Flag aus) ---
  delete process.env[ENV_FLAG];
  test('https bleibt erhalten', () => {
    assert(normalizeUrl('https://x.com/cal.ics') === 'https://x.com/cal.ics');
  });
  test('webcal wird zu https gemappt', () => {
    assert(normalizeUrl('webcal://x.com/cal.ics') === 'https://x.com/cal.ics');
  });
  test('http wirft ohne Flag', () => {
    let threw = false;
    try { normalizeUrl('http://x.com/cal.ics'); } catch { threw = true; }
    assert(threw, 'http sollte ohne Flag abgelehnt werden');
  });
  test('ftp wirft immer', () => {
    let threw = false;
    try { normalizeUrl('ftp://x.com/cal.ics'); } catch { threw = true; }
    assert(threw);
  });

  // --- normalizeUrl: Flag an ---
  process.env[ENV_FLAG] = 'true';
  test('http erlaubt mit Flag', () => {
    assert(normalizeUrl('http://192.168.1.50:8989/feed/calendar.ics')
      === 'http://192.168.1.50:8989/feed/calendar.ics');
  });
  test('https weiterhin erlaubt mit Flag', () => {
    assert(normalizeUrl('https://x.com/cal.ics') === 'https://x.com/cal.ics');
  });
  test('ftp wirft auch mit Flag', () => {
    let threw = false;
    try { normalizeUrl('ftp://x.com/cal.ics'); } catch { threw = true; }
    assert(threw);
  });
  delete process.env[ENV_FLAG];

  // --- checkSSRF: Flag an überspringt Private-IP-Prüfung (early return, kein DNS) ---
  process.env[ENV_FLAG] = 'true';
  await atest('checkSSRF überspringt private IP mit Flag', async () => {
    await checkSSRF('http://192.168.1.50:8989/feed/calendar.ics');
    await checkSSRF('http://127.0.0.1/cal.ics');
  });
  delete process.env[ENV_FLAG];

  // --- checkSSRF: literale private IPs werden ohne Flag geblockt (kein DNS nötig) ---
  delete process.env[ENV_FLAG];
  await atest('checkSSRF blockt literale IPv4-Loopback', () =>
    assertThrows(() => checkSSRF('https://127.0.0.1/cal.ics')));
  await atest('checkSSRF blockt literales privates IPv4-Netz', () =>
    assertThrows(() => checkSSRF('https://192.168.0.1/cal.ics')));
  await atest('checkSSRF blockt Link-Local/Cloud-Metadata 169.254.169.254', () =>
    assertThrows(() => checkSSRF('https://169.254.169.254/latest/meta-data/')));
  await atest('checkSSRF blockt literales IPv6-Loopback [::1]', () =>
    assertThrows(() => checkSSRF('https://[::1]/cal.ics')));
  await atest('checkSSRF blockt IPv4-mapped-IPv6 auf private IPv4', () =>
    assertThrows(() => checkSSRF('https://[::ffff:192.168.0.1]/cal.ics')));
  await atest('checkSSRF lässt literale öffentliche IP durch', async () => {
    await checkSSRF('https://8.8.8.8/cal.ics');
  });

  // --- fetchAndParse: echter HTTP-Round-Trip über den neuen node-nativen Client ---
  // Verifiziert, dass der Ersatz von node-fetch (server/utils/http.js) den ICS-Body,
  // Status/ETag/Last-Modified und die 304-Kurzform verhaltensgleich liefert. Flag
  // gesetzt, damit checkSSRF/Lookup das 127.0.0.1-Testziel zulassen (die Anti-Rebinding-
  // Prüfung selbst ist in test:http und test:ssrf abgedeckt).
  const SAMPLE_ICS = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN',
    'BEGIN:VEVENT', 'UID:evt-1@test', 'DTSTART:20260714T090000Z',
    'DTEND:20260714T100000Z', 'SUMMARY:Zahnarzt für M(ä)ria', 'END:VEVENT',
    'END:VCALENDAR', '',
  ].join('\r\n');

  await atest('fetchAndParse: liefert Events + ETag/Last-Modified (Body korrekt dekodiert)', async () => {
    process.env[ENV_FLAG] = '1';
    const server = http.createServer((req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/calendar; charset=utf-8',
        ETag: '"v1"',
        'Last-Modified': 'Mon, 14 Jul 2026 08:00:00 GMT',
      });
      res.end(Buffer.from(SAMPLE_ICS, 'utf8'));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address();
      const result = await fetchAndParse(`http://127.0.0.1:${port}/cal.ics`, null, null);
      assert(result.notModified === false, 'notModified sollte false sein');
      assert(result.newEtag === '"v1"', `ETag falsch: ${result.newEtag}`);
      assert(result.newLastModified === 'Mon, 14 Jul 2026 08:00:00 GMT', 'Last-Modified falsch');
      assert(Array.isArray(result.events) && result.events.length === 1, 'genau 1 Event erwartet');
      // Umlaute im Body müssen als UTF-8-Text ankommen (kein Uint8Array.toString-Trap):
      assert(result.events[0].summary === 'Zahnarzt für M(ä)ria', `Summary falsch: ${result.events[0].summary}`);
    } finally {
      await new Promise((r) => server.close(r));
      delete process.env[ENV_FLAG];
    }
  });

  await atest('fetchAndParse: 304 wird als notModified erkannt (If-None-Match gesendet)', async () => {
    process.env[ENV_FLAG] = '1';
    let seenIfNoneMatch = null;
    const server = http.createServer((req, res) => {
      seenIfNoneMatch = req.headers['if-none-match'] || null;
      res.writeHead(304);
      res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address();
      const result = await fetchAndParse(`http://127.0.0.1:${port}/cal.ics`, '"v1"', null);
      assert(result.notModified === true, 'notModified sollte true sein');
      assert(seenIfNoneMatch === '"v1"', `If-None-Match nicht gesendet: ${seenIfNoneMatch}`);
    } finally {
      await new Promise((r) => server.close(r));
      delete process.env[ENV_FLAG];
    }
  });

  // #4232: a network chunk may end inside a multi-byte character. The server sends
  // the body in two parts with a pause, so the client reads them as two chunks;
  // compressed answers are flushed there, so the decompressed chunks split too.
  const COMPRESSORS = { identity: null, gzip: zlib.createGzip, deflate: zlib.createDeflate, br: zlib.createBrotliCompress };
  const TITLE = 'Würzburg 5 € 🎉';

  /**
   * @param {import('node:http').RequestListener} handler
   * @param {(url: string) => Promise<void>} run
   */
  async function withFeed(handler, run) {
    process.env[ENV_FLAG] = '1';
    const server = http.createServer(handler);
    await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)));
    try {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
      await run(`http://127.0.0.1:${port}/cal.ics`);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(() => r(null)));
      delete process.env[ENV_FLAG];
    }
  }

  for (const [encoding, createCompressor] of Object.entries(COMPRESSORS)) {
    await atest(`fetchAndParse: a chunk ending inside a 2, 3 or 4 byte character keeps it (${encoding}, #4232)`, async () => {
      const ics = Buffer.from(SAMPLE_ICS.replace('Zahnarzt für M(ä)ria', TITLE), 'utf8');
      /** @type {string[]} */
      const wrong = [];
      for (const [char, width] of /** @type {[string, number][]} */ ([['ü', 2], ['€', 3], ['🎉', 4]])) {
        const at = ics.indexOf(Buffer.from(char, 'utf8'));
        for (let inside = 1; inside < width; inside++) {
          await withFeed((req, res) => {
            res.writeHead(200, createCompressor ? { 'Content-Encoding': encoding } : {});
            const zip = createCompressor?.();
            zip?.pipe(res);
            const out = zip ?? res;
            out.write(ics.subarray(0, at + inside));
            zip?.flush();
            setTimeout(() => out.end(ics.subarray(at + inside)), 20);
          }, async (url) => {
            const [event] = (await fetchAndParse(url, null, null)).events ?? [];
            if (event?.summary !== TITLE) wrong.push(`${char} after byte ${inside}: ${event?.summary}`);
          });
        }
      }
      assert(wrong.length === 0, wrong.join(' | '));
    });
  }

  await atest('fetchAndParse: the size limit counts bytes and stops while the feed is still being sent', async () => {
    // 5 MB + 1 characters, 10 MB + 2 bytes, no Content-Length, never ended.
    await withFeed((req, res) => {
      res.writeHead(200);
      res.write(Buffer.from('ü'.repeat(5 * 1024 * 1024 + 1), 'utf8'));
    }, async (url) => {
      let code = null;
      try { await fetchAndParse(url, null, null); } catch (err) { code = /** @type {{ code?: string }} */ (err).code; }
      assert(code === 'calendar_ics_too_large', `code: ${code}`);
    });
  });
})();

// ---------------------------------------------------------------------------
// Wiederholte Läufe über einen unveränderten Kalender.
// Der ETag-Kurzschluss (notModified) greift nur, wenn der Server einen ETag
// mitschickt. Ohne ihn kommt bei jedem Lauf der komplette Kalender erneut an
// und lief bis dahin ungebremst in den Upsert.
// ---------------------------------------------------------------------------

console.log('\n[ICS-Subscription-Test] Unveränderte Läufe schreiben nicht\n');

await (async () => {
  const { MIGRATIONS } = await import('../server/db.js');
  const dbModule = await import('../server/db.js');
  const { sync } = await import('../server/services/ics-subscription.js');

  // Eigene, voll migrierte DB: der Upsert braucht den UNIQUE-Index aus
  // Migration 12, damit ON CONFLICT überhaupt greift. Hier better-sqlite3
  // statt node:sqlite, weil withTx() die transaction()-Methode des
  // Produktionstreibers nutzt.
  const { default: Database } = await import('better-sqlite3-multiple-ciphers');
  const migratedDb = () => {
    const d = new Database(':memory:');
    d.pragma('foreign_keys = ON');
    d.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY, description TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')))`);
    for (const m of MIGRATIONS) {
      if (typeof m.up === 'function') m.up(d); else d.exec(m.up);
      if (typeof m.afterUp === 'function') m.afterUp(d);
      d.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)')
        .run(m.version, m.description);
    }
    d.prepare(`INSERT INTO users (username, display_name, password_hash, role)
               VALUES ('owner', 'Owner', 'x', 'admin')`).run();
    return d;
  };
  const syncDb = migratedDb();

  // Datum relativ zum Testlauf: syncOne() importiert nur das Fenster von sechs
  // Monaten zurück bis zwölf Monate voraus. Ein fest verdrahtetes Datum fiele
  // irgendwann hinten heraus und ließe die Tests scheitern, ohne dass sich am
  // Produktionscode etwas geändert hätte.
  const inDays = (n) => {
    const d = new Date(Date.now() + n * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10).replace(/-/g, '');
  };
  const DAY = inDays(30);

  const icsWith = (summary) => [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN',
    'BEGIN:VEVENT', 'UID:sync-1@test', `DTSTART:${DAY}T090000Z`,
    `DTEND:${DAY}T100000Z`, `SUMMARY:${summary}`, 'END:VEVENT',
    'END:VCALENDAR', '',
  ].join('\r\n');

  // Server ohne ETag/Last-Modified: erzwingt den vollen Durchlauf pro Sync.
  let body = icsWith('Zahnarzt');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8' });
    res.end(Buffer.from(body, 'utf8'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  process.env[ENV_FLAG] = '1';
  dbModule._setTestDatabase(syncDb);
  try {
    const subId = syncDb.prepare(`
      INSERT INTO ics_subscriptions (name, url, color, created_by)
      VALUES ('Testabo', ?, '#123456', 1)
    `).run(`http://127.0.0.1:${port}/cal.ics`).lastInsertRowid;

    await atest('Erster Sync legt den Termin an', async () => {
      await sync(subId);
      const n = syncDb.prepare(
        'SELECT COUNT(*) AS n FROM calendar_events WHERE subscription_id = ?'
      ).get(subId).n;
      assert(n === 1, `erwartet 1 Termin, waren ${n}`);
    });

    // 4S: jeder Lauf liest die Verbindung neu. Nach einem Restore (neue
    // Datenbank hinter db.get()) schreibt der naechste Lauf in die neue.
    await atest('Nach dem Wechsel der Datenbank schreibt der Sync in die neue', async () => {
      const swapped = migratedDb();
      try {
        const swappedId = swapped.prepare(`
          INSERT INTO ics_subscriptions (name, url, color, created_by)
          VALUES ('Neu', ?, '#123456', 1)
        `).run(`http://127.0.0.1:${port}/cal.ics`).lastInsertRowid;
        dbModule._setTestDatabase(swapped);
        await sync(swappedId);
        const n = swapped.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE subscription_id = ?').get(swappedId).n;
        assert(n === 1, `neue Datenbank hat ${n} Termine statt 1`);
      } finally {
        dbModule._setTestDatabase(syncDb);
        swapped.close();
      }
    });

    await atest('Zweiter Sync über unveränderte Daten fasst keine Zeile an', async () => {
      // last_sync/etag-Update der Subscription zählt mit, deshalb nur die
      // Termin-Tabelle betrachten: ihre Zeilen dürfen unangetastet bleiben.
      const before = syncDb.prepare(
        'SELECT id, title, start_datetime, color FROM calendar_events WHERE subscription_id = ? ORDER BY id'
      ).all(subId);
      const changesBefore = syncDb.prepare('SELECT total_changes() AS n').get().n;
      // total_changes() allein genügt nicht: ein INSERT mit ON CONFLICT, dessen
      // DO UPDATE unterdrückt wird, meldet changes = 0, verbraucht aber trotzdem
      // eine AUTOINCREMENT-Rowid und schreibt sqlite_sequence fort.
      const seqBefore = syncDb.prepare(
        "SELECT seq FROM sqlite_sequence WHERE name = 'calendar_events'"
      ).get()?.seq ?? null;

      // Der Logger schreibt info über console.info (server/logger.js) - ein
      // leerer Kanal beweist, dass die Zusammenfassung auf debug bleibt.
      const realInfo = console.info;
      const infoLines = [];
      console.info = (...args) => infoLines.push(args.join(' '));
      try { await sync(subId); } finally { console.info = realInfo; }
      assert(infoLines.length === 0,
        `unveränderter Sync meldete sich auf info: ${JSON.stringify(infoLines)}`);

      const after = syncDb.prepare(
        'SELECT id, title, start_datetime, color FROM calendar_events WHERE subscription_id = ? ORDER BY id'
      ).all(subId);
      const delta = syncDb.prepare('SELECT total_changes() AS n').get().n - changesBefore;

      const seqAfter = syncDb.prepare(
        "SELECT seq FROM sqlite_sequence WHERE name = 'calendar_events'"
      ).get()?.seq ?? null;

      assert(before.length === 1, 'Vorbedingung: der Termin muss vorliegen');
      assert(JSON.stringify(before) === JSON.stringify(after), 'Termin wurde verändert');
      // Genau eine Änderung ist erlaubt: das last_sync/etag-UPDATE der Subscription.
      assert(delta <= 1, `unveränderter Sync schrieb ${delta} Zeilen statt höchstens 1`);
      assert(seqAfter === seqBefore,
        `Rowid verbraucht, obwohl nichts zu tun war: ${seqBefore} -> ${seqAfter}`);
    });

    // Gegenprobe: der Vergleich darf echte Änderungen nicht wegfiltern.
    await atest('Geänderter Titel kommt weiterhin an', async () => {
      body = icsWith('Zahnarzt (verschoben)');
      await sync(subId);
      const row = syncDb.prepare(
        'SELECT title FROM calendar_events WHERE subscription_id = ?'
      ).get(subId);
      assert(row.title === 'Zahnarzt (verschoben)', `Titel blieb "${row.title}"`);
    });

    // D#2330 (Variante A): der Feed-Stand liegt in feed_original. Jeder Sync
    // schreibt ihn, auch an einen lokal geänderten Termin, dessen Felder der
    // Sync nicht anfasst. Sonst stünde beim Zurücksetzen ein veralteter Wert da.
    await atest('Sync schreibt feed_original auch an lokal geänderte Termine', async () => {
      syncDb.prepare("UPDATE calendar_events SET title = 'Lokal', user_modified = 1 WHERE subscription_id = ?").run(subId);
      body = icsWith('Zahnarzt (Feed neu)');
      await sync(subId);
      const row = syncDb.prepare(
        'SELECT title, feed_original FROM calendar_events WHERE subscription_id = ?'
      ).get(subId);
      assert(row.title === 'Lokal', `lokale Änderung ging verloren: "${row.title}"`);
      assert(row.feed_original, 'feed_original blieb leer');
      assert(JSON.parse(row.feed_original).title === 'Zahnarzt (Feed neu)',
        `feed_original hält "${JSON.parse(row.feed_original).title}"`);
    });

    // Altbestand: vor der Migration gesyncte Zeilen haben kein feed_original.
    // Der nächste Sync füllt es nach, ohne den lokalen Stand zu verwerfen.
    await atest('Sync füllt feed_original für Altbestand nach', async () => {
      syncDb.prepare("UPDATE calendar_events SET feed_original = NULL WHERE subscription_id = ?").run(subId);
      await sync(subId);
      const row = syncDb.prepare(
        'SELECT title, feed_original FROM calendar_events WHERE subscription_id = ?'
      ).get(subId);
      assert(row.feed_original, 'feed_original wurde nicht nachgefüllt');
      assert(row.title === 'Lokal', `lokale Änderung ging verloren: "${row.title}"`);
    });

    // #3145: eine Abendserie stand einen Tag zu frueh. Der naechste Sync rueckt
    // die vorhandenen Zeilen an ihren Tag, statt sie neu anzulegen - an ihnen
    // haengen Zuweisungen und Erinnerungen.
    await atest('Sync rueckt falsch datierte Serienzeilen an ihren Tag (#3145)', async () => {
      const monday = new Date(Date.now() + 30 * 86400000);
      monday.setUTCDate(monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7));
      const day = (/** @type {number} */ n) => utcDateKey(new Date(monday.getTime() + n * 86400000));
      body = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
        'BEGIN:VEVENT', 'UID:series@google.com',
        `DTSTART;TZID=America/Chicago:${day(0).replace(/-/g, '')}T190000`,
        `DTEND;TZID=America/Chicago:${day(0).replace(/-/g, '')}T200000`,
        'RRULE:FREQ=WEEKLY;WKST=SU;BYDAY=MO;COUNT=2', 'SUMMARY:Practice',
        'END:VEVENT', 'END:VCALENDAR', '',
      ].join('\r\n');
      const id = syncDb.prepare(`
        INSERT INTO ics_subscriptions (name, url, color, created_by) VALUES ('Google', ?, '#123456', 1)
      `).run(`http://127.0.0.1:${port}/cal.ics`).lastInsertRowid;
      // So hat der Fehler die Zeile geschrieben: Schluessel Montag, Start Sonntag 19:00 Chicago.
      const oldId = syncDb.prepare(`
        INSERT INTO calendar_events
          (title, start_datetime, external_calendar_id, external_source, subscription_id, created_by)
        VALUES ('Practice', ?, ?, 'ics', ?, 1)
      `).run(`${day(7)}T01:00:00Z`, `series@google.com__${day(7)}`, id).lastInsertRowid;

      await sync(id);

      const rows = syncDb.prepare(
        'SELECT id, start_datetime, external_calendar_id AS uid FROM calendar_events WHERE subscription_id = ? ORDER BY uid'
      ).all(id);
      const local = rows.map((/** @type {any} */ r) => new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', hourCycle: 'h23',
      }).format(new Date(r.start_datetime)));
      assert(local.join(' | ') === `${day(0)}, 19 | ${day(7)}, 19`, `Ortszeiten: ${local.join(' | ')}`);
      assert(rows[1].id === oldId && rows[1].uid === `series@google.com__${day(7)}`,
        `die Zeile wurde ersetzt: ${JSON.stringify(rows)}`);
      body = icsWith('Zahnarzt');
    });

    // #3145, mehrere Wochentage: der Tag im Schluessel der Zeile von gestern ist
    // der von heute minus eins. Allein nach dem Schluessel wanderte jede Zeile
    // mit ihren Personen und Erinnerungen einen Termin weiter.
    {
      const ZONE = 'America/Chicago';
      // Der Montag vor der naechsten Zeitumstellung (mindestens 14 Tage voraus):
      // die alte Rechnung behielt ueber sie hinweg die UTC-Uhrzeit des DTSTART.
      const offsetAt = (/** @type {string} */ date) => localToUTCOccurrence(`${date}T19:00:00`, ZONE).slice(11, 13);
      let change = shiftDateKey(todayKey(syncDb), 14);
      while (offsetAt(change) === offsetAt(shiftDateKey(change, -1))) change = shiftDateKey(change, 1);
      const monday = shiftDateKey(change, -6);
      const d = (/** @type {number} */ n) => shiftDateKey(monday, n);
      const compact = (/** @type {string} */ date) => date.replaceAll('-', '');
      const oldClock = localToUTCOccurrence(`${monday}T19:00:00`, ZONE).slice(10);
      // Zwei Wochen Montag bis Freitag, als Ortstage ab `monday`.
      const DAYS = [0, 1, 2, 3, 4, 7, 8, 9, 10, 11];
      // So zaehlte die alte Rechnung dieselbe Regel: zehn UTC-Tage MO-FR ab
      // Dienstag. Die Zeile `uid__Tag` zeigte den Vorabend.
      const OLD = [1, 2, 3, 4, 7, 8, 9, 10, 11, 14];
      const feed = (/** @type {string} */ uid, /** @type {string[]} */ extra = [], /** @type {string[]} */ more = []) => [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`,
        `DTSTART;TZID=${ZONE}:${compact(monday)}T190000`, `DTEND;TZID=${ZONE}:${compact(monday)}T200000`,
        'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=10', ...extra, 'SUMMARY:Practice', 'END:VEVENT',
        ...more, 'END:VCALENDAR', '',
      ].join('\r\n');
      const wallOf = (/** @type {string} */ start) => /** @type {{date: string, time: string}} */ (utcToWall(start, ZONE));
      const local = (/** @type {string} */ start) => {
        const wall = wallOf(start);
        return `${wall.date} ${wall.time.slice(0, 5)}`;
      };
      const rowsOf = (/** @type {any} */ id) => /** @type {any[]} */ (syncDb.prepare(`
        SELECT e.id, e.external_calendar_id AS uid, e.title, e.start_datetime AS start,
               (SELECT group_concat(user_id) FROM event_assignments a WHERE a.event_id = e.id) AS people,
               (SELECT group_concat(remind_at) FROM reminders r WHERE r.entity_type = 'event' AND r.entity_id = e.id) AS reminders
        FROM calendar_events e WHERE e.subscription_id = ? ORDER BY e.start_datetime, e.id
      `).all(id));
      /** Ein Abo mit den Zeilen der alten Rechnung, jede mit Person und Erinnerung. */
      const subscribed = (/** @type {string} */ uid) => {
        const id = syncDb.prepare(`
          INSERT INTO ics_subscriptions (name, url, color, created_by) VALUES (?, ?, '#123456', 1)
        `).run(uid, `http://127.0.0.1:${port}/cal.ics`).lastInsertRowid;
        const ids = OLD.map((n) => {
          const start = `${d(n)}${oldClock}`;
          const row = syncDb.prepare(`
            INSERT INTO calendar_events
              (title, start_datetime, external_calendar_id, external_source, subscription_id, created_by, feed_original)
            VALUES ('Practice', ?, ?, 'ics', ?, 1, ?)
          `).run(start, `${uid}__${d(n)}`, id, JSON.stringify({ start_datetime: start })).lastInsertRowid;
          syncDb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)').run(row);
          syncDb.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('event', ?, ?, 1)`)
            .run(row, `${d(n)}T00:00:00Z`);
          return row;
        });
        return { id, ids };
      };
      const expected = (/** @type {number[]} */ days) => days.map((n) => `${d(n)} 19:00`).join(' | ');
      const shown = (/** @type {any[]} */ rows) => rows.map((r) => local(r.start)).join(' | ');

      await atest('Sync: Zeilen einer Serie mit mehreren Wochentagen behalten Tag, Personen und Erinnerungen (#3145)', async () => {
        body = feed('multi@test');
        const { id, ids } = subscribed('multi@test');
        await sync(id);
        const rows = rowsOf(id);
        assert(shown(rows) === expected(DAYS), shown(rows));
        assert(rows.every((r) => r.uid === `multi@test__${wallOf(r.start).date}`), JSON.stringify(rows));
        // Die alte Zeile 0 zeigte Montag, die erste Woche bis Donnerstag (0..3)
        // bleibt an ihrem Tag, ebenso die zweite (5..8).
        for (const [now, was] of [[0, 0], [1, 1], [2, 2], [3, 3], [5, 5], [6, 6], [7, 7], [8, 8]]) {
          assert(rows[now].id === ids[was] && rows[now].people === '1' && rows[now].reminders,
            `Zeile ${now}: ${JSON.stringify(rows[now])} statt ${ids[was]}`);
        }
        // Freitag gab es vorher nicht, und der Sonntagabend ist kein Vorkommen.
        assert(!ids.includes(rows[4].id) && !ids.includes(rows[9].id), JSON.stringify(rows));
        assert(!rows.some((r) => r.id === ids[4] || r.id === ids[9]), 'Sonntagszeile blieb');

        const before = JSON.stringify(rows);
        const changes = syncDb.prepare('SELECT total_changes() AS n').get().n;
        await sync(id);
        assert(JSON.stringify(rowsOf(id)) === before, 'zweiter Sync hat Zeilen veraendert');
        const delta = syncDb.prepare('SELECT total_changes() AS n').get().n - changes;
        assert(delta <= 1, `zweiter Sync schrieb ${delta} Zeilen`);
      });

      await atest('Sync: eine neu angelegte Zeile bekommt die Standard-Person, auch unter einem alten Schluessel (#3145)', async () => {
        body = feed('default@test');
        const { id } = subscribed('default@test');
        syncDb.prepare('DELETE FROM event_assignments WHERE event_id IN (SELECT id FROM calendar_events WHERE subscription_id = ?)').run(id);
        writeDefaultAssignees(syncDb, 'subscription', id, [1]);
        await sync(id);
        const got = rowsOf(id).map((r) => r.people ?? '-').join('');
        assert(got === '----1----1', got);
      });

      await atest('Sync: eine von Hand geaenderte Zeile laesst keinen Tag doppelt und keinen aus (#3145)', async () => {
        body = feed('edited@test');
        const { id, ids } = subscribed('edited@test');
        // Die Zeile, die Dienstag zeigte, von Hand umbenannt.
        syncDb.prepare("UPDATE calendar_events SET title = 'Mine', user_modified = 1 WHERE id = ?").run(ids[1]);
        await sync(id);
        const rows = rowsOf(id);
        assert(shown(rows) === expected(DAYS), shown(rows));
        assert(rows[1].id === ids[1] && rows[1].title === 'Mine' && rows[1].uid === `edited@test__${d(1)}`,
          JSON.stringify(rows[1]));
      });

      await atest('Sync: eine geaenderte Zeile ohne Vorkommen bleibt als eigener Eintrag stehen (#3145)', async () => {
        body = feed('extra@test');
        const { id, ids } = subscribed('extra@test');
        // Die Zeile am Sonntagabend: ihr Schluessel ist der zweite Montag.
        syncDb.prepare("UPDATE calendar_events SET title = 'Mine', user_modified = 1 WHERE id = ?").run(ids[4]);
        await sync(id);
        await sync(id);
        const rows = rowsOf(id);
        const kept = rows.find((r) => r.id === ids[4]);
        assert(kept && kept.title === 'Mine' && kept.people === '1', JSON.stringify(rows));
        assert(shown(rows.filter((r) => r !== kept)) === expected(DAYS), shown(rows));
      });

      await atest('Sync: eine geaenderte Zeile hinter dem Serienende haelt die Uebernahme nach Start nicht offen (#3145)', async () => {
        body = feed('open@test');
        const { id, ids } = subscribed('open@test');
        // Die letzte alte Zeile: ihr Schluessel ist kein Tag der Serie mehr.
        syncDb.prepare("UPDATE calendar_events SET title = 'Mine', user_modified = 1 WHERE id = ?").run(ids[9]);
        await sync(id);
        const kept = rowsOf(id).find((r) => r.id === ids[9]);
        assert(kept?.title === 'Mine' && kept.people === '1', JSON.stringify(kept));
        // Der Anbieter schiebt die Serie erst auf 23:45, dann auf 00:30 am selben Tag.
        const old = rowsOf(id).filter((r) => r !== kept && r.id !== ids[9]).map((r) => r.id);
        body = feed('open@test').replaceAll('T190000', 'T234500');
        await sync(id);
        body = feed('open@test').replaceAll('T190000', 'T003000');
        await sync(id);
        const rows = rowsOf(id).filter((r) => r.id !== ids[9]);
        assert(JSON.stringify(rows.map((r) => r.id)) === JSON.stringify(old), JSON.stringify(rows));
      });

      // Kommentare gehoeren der Serie (#3799): der Trigger auf calendar_events
      // nimmt sie mit der Zeile weg, an der sie zufaellig haengen.
      const READER = { userId: 1, wall: false };
      const commentOn = (/** @type {any} */ row, /** @type {string} */ text) => syncDb.prepare(
        "INSERT INTO comments (entity_type, entity_id, user_id, comment) VALUES ('calendar_event', ?, 1, ?)"
      ).run(row, text);
      const commentsAt = (/** @type {any} */ row) => {
        const thread = eventThread(syncDb, row, READER);
        if (!thread) throw new Error(`kein Faden fuer Zeile ${row}`);
        return syncDb.prepare("SELECT entity_id, comment FROM comments WHERE entity_type = 'calendar_event' ORDER BY id").all()
          .filter((/** @type {any} */ c) => thread.ids.includes(c.entity_id)).map((/** @type {any} */ c) => c.comment).join(',');
      };

      await atest('Sync: Kommentare einer weggefallenen Zeile bleiben an der Serie (#3145, #3799)', async () => {
        body = feed('talk@test');
        const { id, ids } = subscribed('talk@test');
        commentOn(ids[4], 'Sonntag');
        commentOn(ids[0], 'Montag');
        await sync(id);
        const rows = rowsOf(id);
        assert(!rows.some((r) => r.id === ids[4]), 'die Sonntagszeile sollte weg sein');
        assert(commentsAt(rows[0].id) === 'Sonntag,Montag', commentsAt(rows[0].id));
      });

      await atest('Sync: eine geaenderte Zeile ohne Vorkommen bleibt im Gespraech der Serie (#3145, #3799)', async () => {
        body = feed('talk-extra@test');
        const { id, ids } = subscribed('talk-extra@test');
        syncDb.prepare("UPDATE calendar_events SET title = 'Mine', user_modified = 1 WHERE id = ?").run(ids[4]);
        commentOn(ids[4], 'Mine');
        commentOn(ids[0], 'Montag');
        await sync(id);
        assert(commentsAt(ids[4]) === 'Mine,Montag', `am eigenen Eintrag: ${commentsAt(ids[4])}`);
        assert(commentsAt(ids[0]) === 'Mine,Montag', `an der Serie: ${commentsAt(ids[0])}`);
        // Zurueckgesetzt kennt der Feed sie nicht mehr: sie geht, ihr Kommentar bleibt.
        syncDb.prepare('UPDATE calendar_events SET user_modified = 0 WHERE id = ?').run(ids[4]);
        await sync(id);
        assert(!rowsOf(id).some((r) => r.id === ids[4]), 'die zurueckgesetzte Zeile sollte weg sein');
        assert(commentsAt(ids[0]) === 'Mine,Montag', `nach dem Zuruecksetzen: ${commentsAt(ids[0])}`);
      });

      await atest('Sync: abgesagte und verschobene Vorkommen bei mehreren Wochentagen (#3145)', async () => {
        body = feed('moved@test', [`EXDATE;TZID=${ZONE}:${compact(d(1))}T190000`], [
          'BEGIN:VEVENT', 'UID:moved@test', `RECURRENCE-ID;TZID=${ZONE}:${compact(d(2))}T190000`,
          `DTSTART;TZID=${ZONE}:${compact(d(5))}T120000`, 'SUMMARY:Moved', 'END:VEVENT',
        ]);
        const { id, ids } = subscribed('moved@test');
        await sync(id);
        const rows = rowsOf(id);
        const series = rows.filter((r) => !r.uid.includes('::'));
        assert(shown(series) === expected([0, 3, 4, 7, 8, 9, 10, 11]), shown(series));
        assert(series[0].id === ids[0] && series[1].id === ids[3] && series[1].people === '1', JSON.stringify(series));
        const moved = rows.filter((r) => r.uid.includes('::'));
        assert(moved.length === 1 && local(moved[0].start) === `${d(5)} 12:00`, JSON.stringify(moved));
      });
    }
    body = icsWith('Zahnarzt');

    // #3145, Regeln ohne eigenen Tag: die alte Rechnung klemmte im kurzen Monat
    // den UTC-Tag, die neue den Ortstag. Der Abstand der beiden ist nicht fest,
    // und der Start rueckt um 25 Stunden.
    {
      // Im Fenster des Abgleichs (6 Monate zurueck, 12 voraus) und laenger als ein
      // Jahr, damit jede jaehrliche Serie an jedem Tag mindestens eine Zeile hat.
      const FROM = shiftDateKey(todayKey(syncDb), -150);
      const HORIZON = shiftDateKey(todayKey(syncDb), 330);
      /** Ein Abo mit den Zeilen, die die Rechnung auf UTC-Tagen schrieb. */
      const legacyRows = (/** @type {{ uid: string, zone: string, start: string, rule: string, count?: number, oldRule?: string }} */ { uid, zone, start, rule, count = Infinity, oldRule = rule }) => {
        const first = localToUTCOccurrence(start, zone);
        const [anchor, clock] = [first.slice(0, 10), first.slice(10)];
        body = [
          'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`,
          `DTSTART;TZID=${zone}:${start.replace(/[-:]/g, '')}`, `RRULE:${rule}${count < Infinity ? `;COUNT=${count}` : ''}`,
          'SUMMARY:Rent', 'END:VEVENT', 'END:VCALENDAR', '',
        ].join('\r\n');
        const id = syncDb.prepare(`
          INSERT INTO ics_subscriptions (name, url, color, created_by) VALUES (?, ?, '#123456', 1)
        `).run(uid, `http://127.0.0.1:${port}/cal.ics`).lastInsertRowid;
        const rows = [];
        let seen = 0;
        for (let day = /** @type {string | null} */ (anchor); day && day <= HORIZON && seen < count; day = nextOccurrence(day, oldRule, { anchor })) {
          if (!matchesRRuleByday(day, oldRule)) continue;
          seen++;
          if (day < FROM) continue;
          const old = `${day}${clock}`;
          const row = syncDb.prepare(`
            INSERT INTO calendar_events
              (title, start_datetime, external_calendar_id, external_source, subscription_id, created_by, feed_original)
            VALUES ('Rent', ?, ?, 'ics', ?, 1, ?)
          `).run(old, `${uid}__${day}`, id, JSON.stringify({ start_datetime: old })).lastInsertRowid;
          syncDb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)').run(row);
          syncDb.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('event', ?, ?, 1)").run(row, old);
          rows.push({ id: row, day, start: old });
        }
        return { id, rows };
      };
      const after = (/** @type {any} */ id) => /** @type {any[]} */ (syncDb.prepare(`
        SELECT e.id, e.title, e.start_datetime AS start, e.external_calendar_id AS uid,
               (SELECT count(*) FROM event_assignments a WHERE a.event_id = e.id) AS people,
               (SELECT count(*) FROM reminders r WHERE r.entity_type = 'event' AND r.entity_id = e.id) AS reminders
        FROM calendar_events e WHERE e.subscription_id = ? ORDER BY e.start_datetime
      `).all(id));

      for (const { name, day, ...series } of [
        { name: 'monatlich am 1., 00:30 Berlin', uid: 'first', zone: 'Europe/Berlin', start: '2026-10-01T00:30:00', rule: 'FREQ=MONTHLY', day: '01' },
        { name: 'monatlich am 30., 19:00 Chicago', uid: 'thirtieth', zone: 'America/Chicago', start: '2026-10-30T19:00:00', rule: 'FREQ=MONTHLY', day: '30' },
        { name: 'jaehrlich am 29. Februar, 00:30 Berlin', uid: 'leap', zone: 'Europe/Berlin', start: '2024-02-29T00:30:00', rule: 'FREQ=YEARLY', day: '29' },
        { name: 'jaehrlich am 28. Februar, 19:00 Chicago', uid: 'leap-west', zone: 'America/Chicago', start: '2025-02-28T19:00:00', rule: 'FREQ=YEARLY', day: '28' },
        // `BYMONTHDAY=-1` wandte die alte Rechnung bei abweichendem UTC-Tag nicht an.
        { name: 'am Monatsletzten, 00:30 Berlin', uid: 'last', zone: 'Europe/Berlin', start: '2026-10-31T00:30:00', rule: 'FREQ=MONTHLY;BYMONTHDAY=-1', oldRule: 'FREQ=MONTHLY', day: '31' },
        { name: 'am Monatsletzten ab dem 30., 08:00 Tokyo', uid: 'last-east', zone: 'Asia/Tokyo', start: '2026-06-30T08:00:00', rule: 'FREQ=MONTHLY;BYMONTHDAY=-1', oldRule: 'FREQ=MONTHLY', day: '31' },
        { name: 'am Monatsletzten, 19:00 Chicago', uid: 'last-west', zone: 'America/Chicago', start: '2026-10-31T19:00:00', rule: 'FREQ=MONTHLY;BYMONTHDAY=-1', oldRule: 'FREQ=MONTHLY', day: '31' },
      ]) {
        await atest(`Sync: ${name} - jede Zeile bleibt mit Person und Erinnerung (#3145)`, async () => {
          const { id, rows } = legacyRows(series);
          assert(rows.length > 0, 'keine alte Zeile im Fenster');
          // Bei nur einer Zeile bleibt sie, wie sie ist: ihr Tag wird geprueft.
          const edited = rows.length > 1 ? rows[rows.length - 1].id : null;
          if (edited) syncDb.prepare("UPDATE calendar_events SET title = 'Mine', user_modified = 1 WHERE id = ?").run(edited);
          await sync(id);
          const now = after(id);
          for (const row of rows) {
            const kept = now.find((r) => r.id === row.id);
            assert(kept && kept.people === 1 && kept.reminders === 1, `${row.day} verloren: ${JSON.stringify(now)}`);
            if (row.id === edited) { assert(kept.title === 'Mine', JSON.stringify(kept)); continue; }
            const wall = /** @type {{date: string}} */ (utcToWall(kept.start, series.zone));
            const last = shiftDateKey(`${shiftDateKey(`${wall.date.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1).slice(8);
            assert(wall.date.slice(8) === (day < last ? day : last), `${row.day} steht am ${wall.date}`);
          }
          // Je Monat ein Vorkommen: die geaenderte Zeile hat keine Schwester bekommen.
          const months = now.map((r) => /** @type {{date: string}} */ (utcToWall(r.id === edited
            ? JSON.parse(syncDb.prepare('SELECT feed_original AS f FROM calendar_events WHERE id = ?').get(r.id).f).start_datetime
            : r.start, series.zone)).date.slice(0, 7));
          assert(new Set(months).size === months.length, `doppelt: ${months.join(' ')}`);
          const before = JSON.stringify(now);
          await sync(id);
          assert(JSON.stringify(after(id)) === before, 'zweiter Sync hat Zeilen veraendert');
        });
      }

      // Lord Howe stellt um 30 Minuten um, Troll um zwei Stunden.
      for (const [zone, time] of [['Australia/Lord_Howe', '00:30:00'], ['Antarctica/Troll', '00:30:00']]) {
        await atest(`Sync: Wochentage ueber die Umstellung in ${zone} (#3145)`, async () => {
          const clockAt = (/** @type {string} */ date) => localToUTCOccurrence(`${date}T${time}`, zone).slice(11, 16);
          const utcDayAt = (/** @type {string} */ date) => localToUTCOccurrence(`${date}T${time}`, zone).slice(0, 10);
          let change = shiftDateKey(todayKey(syncDb), -120);
          // Der Montag muss in UTC auf dem Vortag liegen, sonst gab es den Fehler nicht.
          while (clockAt(change) === clockAt(shiftDateKey(change, -1)) || utcDayAt(shiftDateKey(change, -6)) === shiftDateKey(change, -6)) {
            change = shiftDateKey(change, 1);
          }
          do change = shiftDateKey(change, -1); while (new Date(`${change}T00:00:00Z`).getUTCDay() !== 1);
          const { id, rows } = legacyRows({
            uid: zone, zone, start: `${change}T${time}`, rule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', count: 10,
          });
          await sync(id);
          const now = after(id);
          assert(now.length === 10, `${now.length} Zeilen`);
          let kept = 0;
          for (const row of rows) {
            // Dasselbe Vorkommen, hoechstens um die Umstellung verschoben.
            const stays = now.find((r) => Math.abs(Date.parse(r.start) - Date.parse(row.start)) <= 2 * 3600000);
            if (!stays) continue;
            kept++;
            assert(stays.id === row.id && stays.people === 1 && stays.reminders === 1,
              `${row.start}: Zeile ${stays.id} statt ${row.id}`);
          }
          assert(kept === 8, `${kept} Tage verglichen`);
        });
      }

      // #4076: die alten Zeilen im Winter liegen um 23:30 auf dem Tag ihres
      // Schluessels und sehen richtig aus. Ohne eine Zeile aus der Sommerzeit
      // verraet nur der letzte Abgleich vor Migration 321, dass sie alt sind.
      for (const [name, lastSync, follows] of /** @type {const} */ ([
        ['vor Migration 321: jede bleibt bei ihrem Vorkommen', '2020-01-01T00:00:00.000Z', true],
        ['danach: es zaehlt allein der Schluessel', null, false],
      ])) {
        await atest(`Sync: nur Winterzeilen, zuletzt abgeglichen ${name} (#4076)`, async () => {
          const zone = 'Europe/Berlin';
          const hourAt = (/** @type {string} */ date) => localToUTCOccurrence(`${date}T00:30:00`, zone).slice(11, 13);
          let change = shiftDateKey(todayKey(syncDb), -120);
          while (!(hourAt(change) === '23' && hourAt(shiftDateKey(change, -1)) === '22')) change = shiftDateKey(change, 1);
          let first = shiftDateKey(change, -1);
          while (new Date(`${first}T00:00:00Z`).getUTCDay() !== 1) first = shiftDateKey(first, -1);
          const uid = `winter-${follows}`;
          const { id, rows } = legacyRows({
            uid, zone, start: `${first}T00:30:00`, rule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', count: 15,
          });
          const winter = rows.filter((r) => r.day >= change);
          for (const row of rows) if (row.day < change) syncDb.prepare('DELETE FROM calendar_events WHERE id = ?').run(row.id);
          const off = [];
          for (let day = first; day < change; day = shiftDateKey(day, 1)) off.push(`EXDATE;TZID=${zone}:${day.replaceAll('-', '')}T003000`);
          body = body.replace('SUMMARY:Rent', [...off, 'SUMMARY:Rent'].join('\r\n'));
          assert(winter.length > 5 && winter.every((r) => utcToWall(r.start, zone)?.date === r.day), JSON.stringify(winter));
          syncDb.prepare('UPDATE ics_subscriptions SET last_sync = ? WHERE id = ?').run(lastSync ?? new Date().toISOString(), id);
          await sync(id);
          const now = after(id);
          let kept = 0;
          for (const row of winter) {
            const stays = now.find((r) => (follows
              ? Math.abs(Date.parse(r.start) - Date.parse(row.start)) <= 3600000 : r.uid === `${uid}__${row.day}`));
            if (!stays) continue;
            kept++;
            assert(stays.id === row.id && stays.people === 1 && stays.reminders === 1, `${row.start}: Zeile ${stays.id} statt ${row.id}`);
          }
          assert(kept > 5, `${kept} Zeilen verglichen`);
        });
      }

      // #4086: Start in den Stunden um eine Umstellung. Die Zeile der alten Lesart
      // rueckt an ihren Zeitpunkt und bleibt dieselbe, auch als Vorkommen.
      for (const [name, rule] of [['Einzeltermin', ''], ['Serie', 'RRULE:FREQ=WEEKLY;COUNT=3'], ['Serie mit Wochentag', 'RRULE:FREQ=WEEKLY;BYDAY=SU;COUNT=3']]) {
        await atest(`Sync: Berlin 01:30 am Tag der Umstellung, ${name} - Person und Erinnerung bleiben (#4086)`, async () => {
          const zone = 'Europe/Berlin';
          const offset = (/** @type {string} */ date) => localToUTCOccurrence(`${date}T12:00:00`, zone).slice(11, 13);
          let day = shiftDateKey(todayKey(syncDb), -150);
          while (!(offset(day) === '10' && offset(shiftDateKey(day, -1)) === '11')) day = shiftDateKey(day, 1);
          const right = `${day}T00:30:00Z`, wrong = `${shiftDateKey(day, -1)}T23:30:00Z`;
          const uid = `near-${rule.length}`;
          body = [
            'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`, `DTSTART;TZID=${zone}:${day.replaceAll('-', '')}T013000`,
            ...(rule ? [rule] : []), 'SUMMARY:Night', 'END:VEVENT', 'END:VCALENDAR', '',
          ].join('\r\n');
          const id = syncDb.prepare(`
            INSERT INTO ics_subscriptions (name, url, color, created_by, last_sync) VALUES (?, ?, '#123456', 1, ?)
          `).run(uid, `http://127.0.0.1:${port}/cal.ics`, new Date().toISOString()).lastInsertRowid;
          const key = !rule ? uid : `${uid}__${rule.includes('BYDAY') ? day : shiftDateKey(day, -1)}`;
          const row = syncDb.prepare(`
            INSERT INTO calendar_events
              (title, start_datetime, external_calendar_id, external_source, subscription_id, created_by, feed_original)
            VALUES ('Night', ?, ?, 'ics', ?, 1, ?)
          `).run(wrong, key, id, JSON.stringify({ start_datetime: wrong })).lastInsertRowid;
          syncDb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)').run(row);
          syncDb.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('event', ?, ?, 1)").run(row, wrong);
          await sync(id);
          const now = after(id);
          assert(now.length === (rule ? 3 : 1), JSON.stringify(now));
          assert(now[0].id === row && now[0].start === right && now[0].people === 1 && now[0].reminders === 1, JSON.stringify(now));
          const at = syncDb.prepare("SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?").get(row).remind_at;
          assert(Date.parse(at) === Date.parse(right), `Erinnerung ${at}`);
          assert(now.every((r) => utcToWall(r.start, zone)?.time === '01:30:00'), JSON.stringify(now));
          await sync(id);
          assert(JSON.stringify(after(id)) === JSON.stringify(now), 'zweiter Sync hat Zeilen veraendert');
        });
      }

      // Verschiebt der Anbieter die Uhrzeit, bleibt jedes Vorkommen auf seinem Tag
      // bei seiner Zeile. Allein nach dem naechsten Start naehme es die des Vortags.
      const inDays = (/** @type {number} */ n) => shiftDateKey(todayKey(syncDb), n).replaceAll('-', '');
      let monday = 20;
      while (new Date(`${shiftDateKey(todayKey(syncDb), monday)}T00:00:00Z`).getUTCDay() !== 1) monday++;
      for (const { name, rule, was, now } of [
        { name: 'taeglich in UTC, 23:00 auf 01:00', rule: 'FREQ=DAILY;COUNT=3', was: `:${inDays(20)}T230000Z`, now: `:${inDays(20)}T010000Z` },
        { name: 'taeglich in Lagos, 23:30 auf 01:15', rule: 'FREQ=DAILY;COUNT=3', was: `;TZID=Africa/Lagos:${inDays(20)}T233000`, now: `;TZID=Africa/Lagos:${inDays(20)}T011500` },
        { name: 'jeden Wochentag in Berlin, 23:30 auf 01:15', rule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=5', was: `;TZID=Europe/Berlin:${inDays(monday)}T233000`, now: `;TZID=Europe/Berlin:${inDays(monday)}T011500` },
        { name: 'jeden Wochentag in Chicago, 23:30 auf 00:15', rule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=5', was: `;TZID=America/Chicago:${inDays(monday)}T233000`, now: `;TZID=America/Chicago:${inDays(monday)}T001500` },
        { name: 'woechentlich ohne BYDAY in Chicago, 19:00 auf 20:30', rule: 'FREQ=WEEKLY;COUNT=3', was: `;TZID=America/Chicago:${inDays(20)}T190000`, now: `;TZID=America/Chicago:${inDays(20)}T203000` },
      ]) {
        await atest(`Sync: Uhrzeit im Feed verschoben, ${name} - jede Zeile bleibt (#3145)`, async () => {
          const feed = (/** @type {string} */ start) => [
            'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${name}`, `DTSTART${start}`, `RRULE:${rule}`,
            'SUMMARY:Shift', 'END:VEVENT', 'END:VCALENDAR', '',
          ].join('\r\n');
          const id = syncDb.prepare(`
            INSERT INTO ics_subscriptions (name, url, color, created_by) VALUES (?, ?, '#123456', 1)
          `).run(name, `http://127.0.0.1:${port}/cal.ics`).lastInsertRowid;
          body = feed(was);
          await sync(id);
          const before = after(id);
          for (const row of before) {
            syncDb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)').run(row.id);
            syncDb.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('event', ?, ?, 1)").run(row.id, row.start);
          }
          body = feed(now);
          await sync(id);
          const then = after(id);
          assert(before.length > 2 && JSON.stringify(then.map((r) => r.id)) === JSON.stringify(before.map((r) => r.id)),
            `${JSON.stringify(before)} -> ${JSON.stringify(then)}`);
          assert(then.every((r) => r.people === 1 && r.reminders === 1), JSON.stringify(then));
          assert(then.every((r, i) => r.start !== before[i].start), 'die neue Uhrzeit kam nicht an');
        });
      }
      body = icsWith('Zahnarzt');
    }

    await atest('Migration 321 leert ETag und Last-Modified der Abos (#3145)', async () => {
      const m = /** @type {any} */ (MIGRATIONS.find((/** @type {{version: number}} */ x) => x.version === 321));
      assert(m, 'Migration 321 fehlt');
      const id = syncDb.prepare(`
        INSERT INTO ics_subscriptions (name, url, color, created_by, etag, last_modified)
        VALUES ('E', 'https://x.com/e.ics', '#000000', 1, '"abc"', 'Wed, 01 Jan 2026 00:00:00 GMT')
      `).run().lastInsertRowid;
      syncDb.exec(m.up);
      const row = syncDb.prepare('SELECT etag, last_modified FROM ics_subscriptions WHERE id = ?').get(id);
      assert(row.etag === null && row.last_modified === null, JSON.stringify(row));
    });

    await atest('Titles stored garbled are read again although the feed has not changed (#4232)', async () => {
      const m = /** @type {any} */ (MIGRATIONS.find((/** @type {{description: string}} */ x) => x.description.includes('#4232')));
      assert(m, 'the migration is missing');
      const feed = http.createServer((req, res) => {
        if (req.headers['if-none-match'] === '"same"') { res.writeHead(304); res.end(); return; }
        res.writeHead(200, { ETag: '"same"' });
        res.end(Buffer.from(icsWith('Würzburg'), 'utf8'));
      });
      await new Promise((r) => feed.listen(0, '127.0.0.1', () => r(null)));
      const { port: feedPort } = /** @type {import('node:net').AddressInfo} */ (feed.address());
      try {
        const id = syncDb.prepare(`
          INSERT INTO ics_subscriptions (name, url, color, created_by)
          VALUES ('G', ?, '#000000', 1)
        `).run(`http://127.0.0.1:${feedPort}/cal.ics`).lastInsertRowid;
        const title = () => /** @type {{ title: string }} */ (syncDb.prepare('SELECT title FROM calendar_events WHERE subscription_id = ?').get(id)).title;
        await sync(id);
        syncDb.prepare("UPDATE calendar_events SET title = 'W\uFFFD\uFFFDrzburg' WHERE subscription_id = ?").run(id);
        await sync(id);
        assert(title() === 'W\uFFFD\uFFFDrzburg', `the 304 should have kept the row: ${title()}`);
        syncDb.exec(m.up);
        await sync(id);
        assert(title() === 'Würzburg', title());
      } finally {
        await new Promise((r) => feed.close(() => r(null)));
      }
    });

    // Migration 273: Altbestand bekommt ein leeres ETag und Last-Modified, damit
    // der nächste Abruf den vollen Feed (200) statt 304 liefert.
    await atest('Migration 273 leert ETag und Last-Modified der Abos', async () => {
      const m = MIGRATIONS.find((x) => x.version === 273);
      assert(m, 'Migration 273 fehlt');
      const altId = syncDb.prepare(`
        INSERT INTO ics_subscriptions (name, url, color, created_by, etag, last_modified)
        VALUES ('Alt', 'https://x.com/alt.ics', '#000000', 1, '"abc"', 'Wed, 01 Jan 2026 00:00:00 GMT')
      `).run().lastInsertRowid;
      m.up(syncDb);
      const r = syncDb.prepare('SELECT etag, last_modified FROM ics_subscriptions WHERE id = ?').get(altId);
      assert(r.etag === null && r.last_modified === null,
        `ETag blieb: ${JSON.stringify(r)}`);
    });

    // One run over a feed has an allowance, shared by all its series. Above it
    // the whole run is refused: cutting it short would show the missing events as
    // deleted. The numbers stay small enough that the old code only gets slow.
    {
      const day = (/** @type {number} */ offset) => shiftDateKey(todayKey(syncDb), offset).replaceAll('-', '');
      const feed = (/** @type {string[]} */ events) => ['BEGIN:VCALENDAR', ...events, 'END:VCALENDAR'].join('\r\n');
      const event = (/** @type {string} */ uid, /** @type {string} */ start, rule = '') => `BEGIN:VEVENT\r\nUID:${uid}\r\nSUMMARY:${uid}\r\nDTSTART;VALUE=DATE:${start}\r\n${rule ? `RRULE:${rule}\r\n` : ''}END:VEVENT`;
      const list = (/** @type {number} */ n, /** @type {(i: number) => string} */ make) => Array.from({ length: n }, (_, i) => make(i));
      const bodies = { limited: feed([event('stays', day(1)), event('stays-too', day(2))]), beside: feed([event('beside', day(3))]) };
      // No kept connection: building a large feed below holds the event loop for seconds, the
      // server's own clock closes the idle socket meanwhile, and Node before 26.15.1 hands it
      // out once more (read ECONNRESET).
      const feeds = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/calendar', Connection: 'close' });
        res.end(req.url?.includes('beside') ? bodies.beside : bodies.limited);
      });
      await new Promise((r) => { feeds.listen(0, '127.0.0.1', () => r(undefined)); });
      const feedPort = /** @type {import('node:net').AddressInfo} */ (feeds.address()).port;
      const subscribe = (/** @type {string} */ name) => Number(syncDb.prepare("INSERT INTO ics_subscriptions (name, url, color, created_by) VALUES (?, ?, '#123456', 1)")
        .run(name, `http://127.0.0.1:${feedPort}/${name}.ics`).lastInsertRowid);
      const titles = (/** @type {number} */ id) => syncDb.prepare('SELECT title FROM calendar_events WHERE subscription_id = ? ORDER BY title LIMIT 5').all(id).map((/** @type {any} */ r) => r.title).join();
      const refusal = async (/** @type {number} */ id) => {
        try { await sync(id, { rethrowFetch: true }); return null; } catch (err) { return /** @type {any} */ (err); }
      };
      const limited = subscribe('limited');
      try {
        await sync(limited);
        await atest('Limit: a feed whose series become too many occurrences is refused as a whole, and its events stay', async () => {
          assert(titles(limited) === 'stays,stays-too', titles(limited));
          bodies.limited = feed(list(100, (i) => event(`daily-${i}`, day(-170), 'FREQ=DAILY')));
          const refused = await refusal(limited);
          assert(refused?.code === 'calendar_ics_too_many_events' && /more than 50000 occurrences/.test(refused.message), String(refused));
          assert(titles(limited) === 'stays,stays-too', `the former state is gone: ${titles(limited)}`);
        });
        await atest('Limit: the run over all subscriptions goes on with the next one', async () => {
          const beside = subscribe('beside');
          await sync();
          assert(titles(beside) === 'beside', titles(beside));
          assert(titles(limited) === 'stays,stays-too', titles(limited));
        });
        await atest('Limit: too many entries are refused as well', async () => {
          const tomorrow = day(1);
          bodies.limited = feed(list(25_001, (i) => event(`e${i}`, tomorrow)));
          const refused = await refusal(limited);
          assert(refused?.code === 'calendar_ics_too_many_events' && /more than 25000 entries/.test(refused.message), String(refused));
          assert(titles(limited) === 'stays,stays-too', titles(limited));
        });
        await atest('Limit: a large real feed passes - 300 weekly series, five years old, and 3000 single events', async () => {
          bodies.limited = feed([
            ...list(300, (i) => event(`week-${i}`, day(-5 * 365 + (i % 7)), 'FREQ=WEEKLY')),
            ...list(3000, (i) => event(`single-${i}`, day((i % 500) - 150))),
          ]);
          const refused = await refusal(limited);
          assert(refused === null, String(refused));
          const n = syncDb.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE subscription_id = ?').get(limited).n;
          assert(n > 3000 + 300 * 75 && n < 3000 + 300 * 80, `${n} events`);
        });
      } finally {
        syncDb.prepare('DELETE FROM ics_subscriptions').run();
        await new Promise((r) => { feeds.close(() => r(undefined)); });
      }
    }

    // #2566: ein Feed, der nicht ausliefert, galt beim Anlegen und beim
    // Aktualisieren-Knopf als Erfolg - syncOne() schluckte den Abruffehler.
    // Wer wartet, erfaehrt ihn jetzt; der Scheduler bleibt still.
    const { create } = await import('../server/services/ics-subscription.js');
    const dead = http.createServer((req, res) => { res.writeHead(404); res.end('gone'); });
    await new Promise((r) => dead.listen(0, '127.0.0.1', r));
    const deadUrl = `http://127.0.0.1:${dead.address().port}/cal.ics`;
    try {
      let deadId;
      await atest('Anlegen meldet den gescheiterten ersten Abruf mit seinem Fall', async () => {
        const out = await create(syncDb, 1, { name: 'Tot', url: deadUrl, color: '#123456', shared: 0 });
        deadId = out.sub.id;
        assert(out.syncError, 'syncError fehlt, der Abruffehler wurde geschluckt');
        assert(out.syncError.code === 'calendar_ics_http_status' && out.syncError.params?.status === 404,
          `Fall/Status falsch: ${JSON.stringify({ code: out.syncError.code, params: out.syncError.params })}`);
      });
      await atest('Manueller Sync wirft den Abruffehler', async () => {
        let thrown = null;
        try { await sync(deadId, { rethrowFetch: true }); } catch (err) { thrown = err; }
        assert(thrown?.code === 'calendar_ics_http_status', `kein Wurf: ${thrown?.message ?? thrown}`);
      });
      await atest('Scheduler-Lauf bleibt still', async () => {
        await sync(deadId);
      });

      // 4S: create() reicht seine Verbindung an den ersten Abruf weiter. Ein
      // Fehler dort landete still in syncError; der Feed muss ankommen.
      // Eine zweite Datenbank neben der von db.get(): Abo und Termin muessen
      // in der uebergebenen landen, nichts in der globalen.
      await atest('Anlegen holt den Feed ueber die eigene Verbindung', async () => {
        const own = migratedDb();
        try {
          const before = syncDb.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
          const out = await create(own, 1, { name: 'Lebt', url: `http://127.0.0.1:${port}/cal.ics`, color: '#123456', shared: 0 });
          assert(out.syncError === null, `syncError: ${JSON.stringify(out.syncError)}`);
          const n = own.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE subscription_id = ?').get(out.sub.id).n;
          assert(n === 1, `erwartet 1 Termin, waren ${n}`);
          const after = syncDb.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
          assert(after === before, `globale Datenbank bekam ${after - before} Termine`);
        } finally {
          own.close();
        }
      });

      // Die Antworten der Route: der Fall reist als reason/params, das Abo
      // steht trotzdem (201), der Knopf bekommt 400 statt 200.
      process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
      const { createCalendarApp } = await import('./calendar-app.js');
      const app = await createCalendarApp({
        mount: ['calendar'],
        auth: (req, _res, next) => {
          req.authUserId = 1; req.authRole = 'admin'; req.session = { userId: 1, role: 'admin' };
          next();
        },
      });
      const api = app.listen(0, '127.0.0.1');
      await new Promise((r) => api.on('listening', r));
      const base = `http://127.0.0.1:${api.address().port}/api/v1/calendar`;
      try {
        await atest('POST /subscriptions: 201 mit syncReason und syncParams', async () => {
          const res = await fetch(`${base}/subscriptions`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Tot2', url: deadUrl, color: '#123456' }),
          });
          const json = await res.json();
          assert(res.status === 201, `Status ${res.status}`);
          assert(json.syncReason === 'calendar_ics_http_status' && json.syncParams?.status === 404,
            `Fall fehlt: ${JSON.stringify(json)}`);
          assert(json.syncError === 'HTTP 404', `syncError als Text fuer API-Aufrufer: ${JSON.stringify(json.syncError)}`);
        });
        await atest('POST /subscriptions/:id/sync: 400 mit reason statt 200', async () => {
          const res = await fetch(`${base}/subscriptions/${deadId}/sync`, { method: 'POST' });
          const json = await res.json();
          assert(res.status === 400 && json.reason === 'calendar_ics_http_status' && json.params?.status === 404,
            `Antwort: ${res.status} ${JSON.stringify(json)}`);
        });
        // Ein Abruf ohne benannten Fall (Verbindung abgelehnt, Zeitueberschreitung)
        // traegt Adresse und Port im Text: mit erlaubtem privatem Netz waere der
        // Text ein Port-Scanner. Er bleibt im Log (Security-Review an #2568).
        await atest('POST /subscriptions: ein Abruf ohne Fall gibt keinen Rohtext heraus', async () => {
          const closed = http.createServer();
          await new Promise((r) => closed.listen(0, '127.0.0.1', r));
          const closedPort = closed.address().port;
          await new Promise((r) => closed.close(r));
          const res = await fetch(`${base}/subscriptions`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Zu', url: `http://127.0.0.1:${closedPort}/cal.ics`, color: '#123456' }),
          });
          const json = await res.json();
          assert(res.status === 201 && json.syncReason === null && typeof json.syncError === 'string',
            `Antwort: ${res.status} ${JSON.stringify(json)}`);
          assert(!json.syncError.includes(String(closedPort)) && !/ECONNREFUSED/.test(json.syncError),
            `Rohtext reist mit: ${json.syncError}`);
        });
        // 4S: Sync-Antwort und Loeschen laufen ueber die Verbindung der Route.
        const liveId = syncDb.prepare(`
          INSERT INTO ics_subscriptions (name, url, color, created_by)
          VALUES ('Route', ?, '#123456', 1)
        `).run(`http://127.0.0.1:${port}/cal.ics`).lastInsertRowid;
        await atest('POST /subscriptions/:id/sync: 200 mit dem Abo und seinen Personen', async () => {
          const res = await fetch(`${base}/subscriptions/${liveId}/sync`, { method: 'POST' });
          const json = await res.json();
          assert(res.status === 200 && json.data?.id === liveId && Array.isArray(json.data?.default_assignee_user_ids),
            `Antwort: ${res.status} ${JSON.stringify(json)}`);
        });
        await atest('POST /subscriptions/:id/sync: a feed that has grown over the limit answers 400 with its reason, and the events stay', async () => {
          const stored = () => JSON.stringify(syncDb.prepare('SELECT id, title FROM calendar_events WHERE subscription_id = ? ORDER BY id').all(liveId));
          const [former, before] = [body, stored()];
          assert(before !== '[]', 'the subscription has no events to keep');
          body = Array.from({ length: 25_001 }, (_, i) => `BEGIN:VEVENT\r\nUID:g${i}\r\nDTSTART;VALUE=DATE:20260301\r\nEND:VEVENT\r\n`).join('');
          try {
            const res = await fetch(`${base}/subscriptions/${liveId}/sync`, { method: 'POST' });
            const json = await res.json();
            assert(res.status === 400 && json.reason === 'calendar_ics_too_many_events' && !('params' in json), `${res.status} ${JSON.stringify(json)}`);
            assert(stored() === before, stored());
          } finally { body = former; }
        });
        await atest('DELETE /subscriptions/:id: 204 und das Abo ist weg', async () => {
          const res = await fetch(`${base}/subscriptions/${liveId}`, { method: 'DELETE' });
          assert(res.status === 204, `Status ${res.status}`);
          const row = syncDb.prepare('SELECT id FROM ics_subscriptions WHERE id = ?').get(liveId);
          assert(!row, 'Abo steht noch');
        });
      } finally {
        await new Promise((r) => api.close(r));
      }
    } finally {
      await new Promise((r) => dead.close(r));
    }
  } finally {
    dbModule._resetTestDatabase();
    delete process.env[ENV_FLAG];
    await new Promise((r) => server.close(r));
    syncDb.close();
  }
})();

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
