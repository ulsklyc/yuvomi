/**
 * Testsuite: zentraler SSRF-Schutz (server/utils/ssrf.js)
 *
 * Nagelt die kanonische Klassifikationslogik fest, auf die sich ICS-Abos,
 * Abo-Logo-Suche und WebDAV-Dokumentspeicher stützen. Insbesondere die Fälle,
 * in denen die früheren drei Einzelimplementierungen auseinanderliefen
 * (IPv4-mapped-IPv6, CGN, Link-Local/Cloud-Metadaten), sind hier hart gepinnt —
 * dieser Test ist das Netz gegen erneute Drift.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isBlockedAddress,
  isBlockedHostname,
  normalizeHostname,
  readPrivateNetworkOptIn,
  createGuardedLookup,
  isLinkLocalAddress,
  withoutNat64,
  readPrivateNetworkOptOut,
  homeTargetLookup,
} from '../server/utils/ssrf.js';

test('isBlockedAddress: öffentliche IPs sind erlaubt', () => {
  assert.equal(isBlockedAddress('8.8.8.8'), false);
  assert.equal(isBlockedAddress('1.1.1.1'), false);
  assert.equal(isBlockedAddress('93.184.216.34'), false);
  assert.equal(isBlockedAddress('2606:4700:4700::1111'), false);
});

test('isBlockedAddress: private/Loopback/Link-Local IPv4 sind blockiert', () => {
  for (const ip of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255',
    '192.168.1.4', '169.254.169.254', '0.0.0.0',
  ]) {
    assert.equal(isBlockedAddress(ip), true, `${ip} muss blockiert sein`);
  }
});

test('isBlockedAddress: CGN/TEST-NET/Multicast/reserviert sind blockiert', () => {
  for (const ip of [
    '100.64.0.1',       // Carrier-Grade NAT
    '198.18.0.1',       // Benchmarking
    '192.0.2.5',        // TEST-NET-1
    '198.51.100.5',     // TEST-NET-2
    '203.0.113.5',      // TEST-NET-3
    '224.0.0.1',        // Multicast
    '240.0.0.1',        // reserviert
  ]) {
    assert.equal(isBlockedAddress(ip), true, `${ip} muss blockiert sein`);
  }
});

test('isBlockedAddress: private/Sonder-IPv6 sind blockiert', () => {
  for (const ip of ['::1', 'fd00::1', 'fc00::1', 'fe80::1', 'ff02::1', '2001:db8::1']) {
    assert.equal(isBlockedAddress(ip), true, `${ip} muss blockiert sein`);
  }
});

test('isBlockedAddress: IPv4-mapped-IPv6 wird gegen IPv4-Regeln geprüft (die alte Drift-Lücke)', () => {
  // dotted-Form
  assert.equal(isBlockedAddress('::ffff:192.168.0.1'), true);
  assert.equal(isBlockedAddress('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedAddress('::ffff:169.254.169.254'), true);
  // hex-Form (so normalisieren URL/DNS gelegentlich)
  assert.equal(isBlockedAddress('::ffff:c0a8:0001'), true); // 192.168.0.1
  assert.equal(isBlockedAddress('::ffff:a9fe:a9fe'), true);  // 169.254.169.254
  // öffentliche mapped-Adresse bleibt erlaubt
  assert.equal(isBlockedAddress('::ffff:8.8.8.8'), false);
});

test('isBlockedAddress: fail-closed bei Nicht-IP-Eingaben', () => {
  assert.equal(isBlockedAddress('not-an-ip'), true);
  assert.equal(isBlockedAddress(''), true);
  assert.equal(isBlockedAddress('example.com'), true);
});

test('isBlockedAddress: IPv6 in eckigen Klammern wird normalisiert', () => {
  assert.equal(isBlockedAddress('[::1]'), true);
  assert.equal(isBlockedAddress('[2606:4700:4700::1111]'), false);
});

test('isBlockedHostname: interne Namen sind blockiert', () => {
  for (const h of [
    'localhost', 'foo.localhost', 'nas.local', 'service.internal',
    'router.home.arpa', 'LOCALHOST',
  ]) {
    assert.equal(isBlockedHostname(h), true, `${h} muss blockiert sein`);
  }
});

test('isBlockedHostname: normale Hosts sind erlaubt', () => {
  for (const h of ['example.com', 'calendar.google.com', 'localhosting.example.com']) {
    assert.equal(isBlockedHostname(h), false, `${h} darf nicht blockiert sein`);
  }
});

test('normalizeHostname: lowercase + Klammer-Strip', () => {
  assert.equal(normalizeHostname('EXAMPLE.COM'), 'example.com');
  assert.equal(normalizeHostname('[::1]'), '::1');
  assert.equal(normalizeHostname('[2001:DB8::1]'), '2001:db8::1');
});

test('readPrivateNetworkOptIn: nur exakt true/1 aktiviert', () => {
  const KEY = 'TEST_SSRF_OPT_IN_FLAG';
  const prev = process.env[KEY];
  try {
    delete process.env[KEY];
    assert.equal(readPrivateNetworkOptIn(KEY), false);
    for (const v of ['true', ' true ', '1', ' 1 ']) {
      process.env[KEY] = v;
      assert.equal(readPrivateNetworkOptIn(KEY), true, `"${v}" muss aktivieren`);
    }
    for (const v of ['false', '0', 'yes', 'TRUE', '', 'on']) {
      process.env[KEY] = v;
      assert.equal(readPrivateNetworkOptIn(KEY), false, `"${v}" darf nicht aktivieren`);
    }
  } finally {
    if (prev === undefined) delete process.env[KEY];
    else process.env[KEY] = prev;
  }
});

// --- createGuardedLookup: Anti-Rebinding auf Verbindungsebene ---

function fakeLookup(map) {
  // map: hostname -> [{ address, family }]
  return (hostname, options, callback) => {
    const entries = map[hostname];
    if (!entries) return callback(new Error(`no fake DNS for ${hostname}`));
    if (options?.all) return callback(null, entries);
    const [first] = entries;
    return callback(null, first.address, first.family);
  };
}

test('createGuardedLookup: öffentliche Auflösung wird durchgereicht (all-Form)', (t, done) => {
  const lookup = createGuardedLookup({
    lookup: fakeLookup({ 'good.example': [{ address: '93.184.216.34', family: 4 }] }),
  });
  lookup('good.example', { all: true }, (err, addresses) => {
    assert.equal(err, null);
    assert.deepEqual(addresses, [{ address: '93.184.216.34', family: 4 }]);
    done();
  });
});

test('createGuardedLookup: private Auflösung wird geblockt', (t, done) => {
  const lookup = createGuardedLookup({
    lookup: fakeLookup({ 'evil.example': [{ address: '169.254.169.254', family: 4 }] }),
  });
  lookup('evil.example', { all: true }, (err) => {
    assert.ok(err, 'muss einen Fehler liefern');
    assert.match(err.message, /private IP/i);
    done();
  });
});

test('createGuardedLookup: Rebinding — eine private unter mehreren Adressen genügt zum Block', (t, done) => {
  const lookup = createGuardedLookup({
    lookup: fakeLookup({
      'rebind.example': [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    }),
  });
  lookup('rebind.example', { all: true }, (err) => {
    assert.ok(err);
    assert.match(err.message, /127\.0\.0\.1/);
    done();
  });
});

test('createGuardedLookup: Einzeladress-Form (kein all) liefert address + family', (t, done) => {
  const lookup = createGuardedLookup({
    lookup: fakeLookup({ 'good.example': [{ address: '93.184.216.34', family: 4 }] }),
  });
  lookup('good.example', {}, (err, address, family) => {
    assert.equal(err, null);
    assert.equal(address, '93.184.216.34');
    assert.equal(family, 4);
    done();
  });
});

test('createGuardedLookup: numerische Family-Kurzform wird akzeptiert', (t, done) => {
  const lookup = createGuardedLookup({
    lookup: fakeLookup({ 'good.example': [{ address: '93.184.216.34', family: 4 }] }),
  });
  lookup('good.example', 4, (err, address, family) => {
    assert.equal(err, null);
    assert.equal(address, '93.184.216.34');
    assert.equal(family, 4);
    done();
  });
});

test('createGuardedLookup: allowPrivate überspringt die Validierung', (t, done) => {
  const lookup = createGuardedLookup({
    allowPrivate: true,
    lookup: fakeLookup({ 'lan.example': [{ address: '192.168.1.50', family: 4 }] }),
  });
  lookup('lan.example', { all: true }, (err, addresses) => {
    assert.equal(err, null);
    assert.deepEqual(addresses, [{ address: '192.168.1.50', family: 4 }]);
    done();
  });
});

/**
 * Adoption, nicht nur Klassifikation: die Klassifikationslogik oben nuetzt
 * nichts, wenn ein Modul sie gar nicht aufruft. Genau das geschah bei
 * MealieAdapter (server/services/recipe-providers/mealie.js) - eine Version
 * lang ging es per rohem fetch() direkt am Guard vorbei, admin-only und vom
 * Betreiber bewusst zurueckgestellt (#614), bis die Generalisierung auf einen
 * zweiten Adapter (TandoorAdapter) die Luecke verdoppelte und der Review
 * einen echten SSRF+Token-Exfil-Pfad ueber Tandoors Thumbnail-Proxy fand.
 *
 * Diese Liste ist bewusst der bekannte, jetzige Bestand server-seitiger
 * Module, die eine in der DB gespeicherte, von einem Nutzer/Admin gesetzte
 * *_url-Spalte serverseitig abrufen - keine Behauptung ueber jedes kuenftige
 * Modul der App. Ein neues sollte diese Liste erweitern, sobald es denselben
 * Umstand hat (gespeicherte URL, serverseitiger Fetch).
 */
// Die Module mit gespeicherter *_url-Spalte binden den SSRF-Schutz ein: Lint-Regel SSRF-BOUND (F16).

// --- Ziele im Heimnetz (WebDAV-Backup, Immich, DMS): ab Werk offen, abschaltbar ---

test('isLinkLocalAddress: Link-Local und die Metadaten-Adresse von AWS, sonst nichts', () => {
  for (const ip of [
    '169.254.169.254', '169.254.0.1', 'fe80::1', 'fe80::1%en0', '[fe80::1]', 'fd00:ec2::254',
    '::ffff:169.254.169.254', '::ffff:a9fe:a9fe',
  ]) {
    assert.equal(isLinkLocalAddress(ip), true, `${ip} ist Link-Local`);
  }
  for (const ip of ['192.168.1.4', '10.0.0.2', '127.0.0.1', '100.100.100.200', 'fd00::1', '::1', '8.8.8.8']) {
    assert.equal(isLinkLocalAddress(ip), false, `${ip} ist ein moegliches Ziel im Heimnetz`);
  }
  assert.equal(isLinkLocalAddress('not-an-ip'), true, 'fail-closed wie isBlockedAddress');
  assert.equal(isLinkLocalAddress('64:ff9b::a9fe:a9fe'), true, 'NAT64 zaehlt als die eingebettete IPv4');
  assert.equal(isLinkLocalAddress('64:ff9b::c0a8:70a'), false);
  // Lokales NAT64 (RFC 8215) in jeder Laenge des Praefixes nach RFC 6052, und 6to4.
  for (const ip of ['64:ff9b:1::a9fe:a9fe', '64:ff9b:1:a9fe:a9:fe00::', '64:ff9b:1:a9:fe:a9fe::', '64:ff9b:1:5:a9:fea9:fe00:0', '2002:a9fe:a9fe::1']) {
    assert.equal(isLinkLocalAddress(ip), true, ip);
  }
  for (const ip of ['64:ff9b:1::c0a8:70a', '2002:5db8:d822::1', '2a02:a9fe:a9fe::1']) assert.equal(isLinkLocalAddress(ip), false, ip);
});

test('withoutNat64: die eingebettete IPv4, jede andere Adresse bleibt; isBlockedAddress sperrt den Bereich weiter ganz', () => {
  for (const [address, expected] of [
    ['64:ff9b::5db8:d822', '93.184.216.34'], ['64:FF9B:0:0:0:0:5DB8:D822', '93.184.216.34'],
    ['64:ff9b::93.184.216.34', '93.184.216.34'], ['[64:ff9b::a00:1]', '10.0.0.1'], ['64:ff9b::1', '0.0.0.1'], ['64:ff9b::', '0.0.0.0'],
    ['64:ff9b:1::5db8:d822', '64:ff9b:1::5db8:d822'], ['64:ff9b::1:5db8:d822', '64:ff9b::1:5db8:d822'],
    ['2a02::1', '2a02::1'], ['10.0.0.1', '10.0.0.1'], ['not-an-ip', 'not-an-ip'],
  ]) assert.equal(withoutNat64(address), expected, address);
  assert.equal(isBlockedAddress('64:ff9b::5db8:d822'), true, 'fuer alle anderen Integrationen unveraendert');
});

test('readPrivateNetworkOptOut: nur ein ausdrueckliches false/0 schaltet die Sperre ein', () => {
  const KEY = 'TEST_SSRF_OPT_OUT_FLAG';
  try {
    delete process.env[KEY];
    assert.equal(readPrivateNetworkOptOut(KEY), false);
    for (const v of ['false', ' FALSE ', '0', ' 0 ']) {
      process.env[KEY] = v;
      assert.equal(readPrivateNetworkOptOut(KEY), true, `"${v}" muss sperren`);
    }
    // '' reichen Portainer und Unraid fuer ein leeres Feld durch.
    for (const v of ['true', '1', '', 'flase', 'no']) {
      process.env[KEY] = v;
      assert.equal(readPrivateNetworkOptOut(KEY), false, `"${v}" darf eine laufende Anbindung nicht kappen`);
    }
  } finally {
    delete process.env[KEY];
  }
});

test('homeTargetLookup: Heimnetz offen, abgeschaltet gesperrt, Link-Local nie', async () => {
  const KEY = 'TEST_HOME_TARGET_FLAG';
  const dns = fakeLookup({
    'nas.example': [{ address: '192.168.1.50', family: 4 }],
    // So antwortet mDNS: das NAS steht auch unter seiner Link-Local-Adresse.
    'nas.local': [{ address: 'fe80::1%en0', family: 6 }, { address: '192.168.1.50', family: 4 }],
    'meta.example': [{ address: '169.254.169.254', family: 4 }],
    'cloud.example': [{ address: '93.184.216.34', family: 4 }],
  });
  /** @typedef {import('node:dns').LookupAddress} Address */
  const resolve = (/** @type {string} */ host, /** @type {{ fromEnv?: boolean }} */ opts = {}) => new Promise((done) => {
    homeTargetLookup(KEY, { lookup: dns, ...opts })(host, { all: true }, (/** @type {Error | null} */ err, /** @type {Address[]} */ addresses) => done(err ? err.name : addresses.map((a) => a.address)));
  });
  try {
    delete process.env[KEY];
    assert.deepEqual(await resolve('nas.example'), ['192.168.1.50']);
    assert.deepEqual(await resolve('nas.local'), ['192.168.1.50'], 'die Link-Local-Adresse faellt weg, das NAS bleibt');
    assert.equal(await resolve('meta.example'), 'BlockedAddressError');

    process.env[KEY] = 'false';
    assert.equal(await resolve('nas.example'), 'BlockedAddressError');
    assert.deepEqual(await resolve('cloud.example'), ['93.184.216.34']);

    // Eine Adresse aus der Umgebung hat der Betreiber selbst gesetzt.
    assert.deepEqual(await resolve('nas.example', { fromEnv: true }), ['192.168.1.50']);
    assert.equal(await resolve('meta.example', { fromEnv: true }), 'BlockedAddressError');
  } finally {
    delete process.env[KEY];
  }
});

test('homeTargetLookup: Einzeladress-Form liefert die erste erlaubte Adresse', (t, done) => {
  const lookup = homeTargetLookup('TEST_HOME_TARGET_UNSET', {
    lookup: fakeLookup({ 'nas.local': [{ address: 'fe80::1', family: 6 }, { address: '10.0.0.5', family: 4 }] }),
  });
  lookup('nas.local', {}, (/** @type {Error | null} */ err, /** @type {string} */ address, /** @type {number} */ family) => {
    assert.equal(err, null);
    assert.equal(address, '10.0.0.5');
    assert.equal(family, 4);
    done();
  });
});
