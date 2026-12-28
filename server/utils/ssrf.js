/**
 * Modul: SSRF-Schutz (Server-Side Request Forgery)
 * Zweck: Ein einziger, gehärteter Ort für die Klassifikation von Netzwerkzielen,
 *        die aus Nutzereingaben stammen (ICS-Abos, Abo-Logo-Suche, WebDAV-Dokument-
 *        speicher, WebDAV-Backup, Immich). Sie alle rufen URLs auf, die ein Nutzer angibt,
 *        und müssen verhindern, dass diese auf interne/private Adressen zeigen
 *        (Cloud-Metadaten 169.254.169.254, RFC1918-LAN, Loopback, …).
 *
 *        Vor der Zentralisierung existierten drei unabhängige Klassifizierer mit
 *        unterschiedlicher Stärke — der schwächste erkannte IPv4-mapped-IPv6
 *        (`::ffff:192.168.0.1`) nicht. Genau diese Drift ist der Grund für dieses
 *        Modul: EINE Klassifikationslogik, EINE Testsuite (test/test-ssrf.js).
 *
 * Kanonischer Klassifizierer: node:net BlockList. Nativ, deckt zusätzlich zu
 * RFC1918 auch Carrier-Grade-NAT (100.64/10), TEST-NET, Benchmarking (198.18/15),
 * Multicast, reservierte Bereiche sowie IPv6-Sonderpräfixe (NAT64, Teredo, 6to4,
 * ULA, Link-Local) ab und behandelt IPv4-mapped-IPv6 in beiden Schreibweisen
 * (dotted und hex) automatisch als die eingebettete IPv4.
 *
 * Abhängigkeiten: node:net, node:dns (keine externen).
 */

import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns';

/**
 * Nicht öffentlich routbare Netze. Ein Ziel, dessen IP hier hineinfällt, gilt als
 * blockiert (potenzielles SSRF). Die Liste umfasst bewusst mehr als die klassischen
 * privaten Bereiche, weil auch Loopback, Link-Local (Cloud-Metadaten!), CGN und
 * reservierte/Test-Netze keine legitimen Fetch-Ziele für Nutzer-URLs sind.
 */
const BLOCKED_SUBNETS = [
  ['0.0.0.0', 8, 'ipv4'],
  ['10.0.0.0', 8, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.0.0.0', 24, 'ipv4'],
  ['192.0.2.0', 24, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['198.18.0.0', 15, 'ipv4'],
  ['198.51.100.0', 24, 'ipv4'],
  ['203.0.113.0', 24, 'ipv4'],
  ['224.0.0.0', 4, 'ipv4'],
  ['240.0.0.0', 4, 'ipv4'],
  ['::', 128, 'ipv6'],
  ['::1', 128, 'ipv6'],
  ['64:ff9b::', 96, 'ipv6'],
  ['64:ff9b:1::', 48, 'ipv6'],
  ['100::', 64, 'ipv6'],
  ['2001::', 32, 'ipv6'],
  ['2001:2::', 48, 'ipv6'],
  ['2001:db8::', 32, 'ipv6'],
  ['2002::', 16, 'ipv6'],
  ['fc00::', 7, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
  ['ff00::', 8, 'ipv6'],
];

const BLOCKED_NETWORKS = new BlockList();
for (const [address, prefix, type] of BLOCKED_SUBNETS) {
  BLOCKED_NETWORKS.addSubnet(address, prefix, type);
}

/**
 * Hostnamen, die niemals aufgelöst werden dürfen — unabhängig davon, worauf ein
 * bösartiger/kompromittierter DNS sie zeigen ließe. `.local`/`.internal`/`.home.arpa`
 * sind reservierte interne Suffixe; `localhost` ist der offensichtliche Loopback-Name.
 */
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

/**
 * Normalisiert einen Hostnamen: kleinschreiben und die eckigen Klammern einer
 * IPv6-URL-Notation (`[::1]`) entfernen, damit isIP/BlockList die rohe Adresse sehen.
 */
export function normalizeHostname(hostname) {
  const value = String(hostname).toLowerCase();
  return value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
}

/**
 * Ist die gegebene Adresse nicht-öffentlich (privat/reserviert/Loopback/…)?
 *
 * Fail-closed: Was keine gültige IP ist (isIP === 0), gilt als blockiert. Aufrufer
 * übergeben hier bereits DNS-aufgelöste Adressen; ein Nicht-IP-Wert deutet auf einen
 * Fehler hin und darf nicht versehentlich als „öffentlich" durchrutschen.
 *
 * IPv4-mapped-IPv6 (`::ffff:192.168.0.1` und die Hex-Form `::ffff:c0a8:0001`) wird
 * von BlockList automatisch gegen die IPv4-Regeln geprüft.
 */
export function isBlockedAddress(address) {
  const normalized = normalizeHostname(address);
  const family = isIP(normalized);
  if (!family) return true;
  return BLOCKED_NETWORKS.check(normalized, family === 6 ? 'ipv6' : 'ipv4');
}

/**
 * Ist der Hostname per se blockiert (localhost / reserviertes internes Suffix)?
 * Reine Namensprüfung vor der DNS-Auflösung; die IP-Prüfung erfolgt separat über
 * isBlockedAddress auf den aufgelösten Adressen.
 */
export function isBlockedHostname(hostname) {
  const normalized = normalizeHostname(hostname);
  return (
    normalized === 'localhost'
    || BLOCKED_HOST_SUFFIXES.some(
      (suffix) => normalized === suffix.slice(1) || normalized.endsWith(suffix),
    )
  );
}

/**
 * Liest ein Opt-in-Env-Flag, das den SSRF-Schutz eines Subsystems bewusst aufhebt
 * (z. B. ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK für einen Feed im selben LAN). Nur
 * exakt `true` oder `1` (nach trim) aktivieren; alles andere lässt den Schutz aktiv.
 * Wird zur Laufzeit gelesen, damit Tests process.env vor dem Aufruf setzen können.
 */
export function readPrivateNetworkOptIn(envName) {
  const raw = process.env[envName];
  return raw !== undefined && (raw.trim() === 'true' || raw.trim() === '1');
}

/**
 * Liest einen Schalter, der ab Werk OFFEN steht: Ziele, die typischerweise im
 * Heimnetz liegen (Paperless, ein NAS fuer die Backups, Immich). Ein Opt-in wie
 * readPrivateNetworkOptIn() haette jede laufende Anbindung beim Update gekappt.
 * Nur ein ausdrueckliches `false`/`0` sperrt; ein Tippfehler oder ein leerer,
 * vom Deploy-Descriptor durchgereichter Wert laesst sie laufen.
 *
 * @param {string} envName
 * @returns {boolean} true, wenn private Ziele gesperrt sind
 */
export function readPrivateNetworkOptOut(envName) {
  const raw = (process.env[envName] ?? '').trim().toLowerCase();
  return raw === 'false' || raw === '0';
}

/**
 * Adressen, die auch im Heimnetz kein Ziel sind: Link-Local. Dort antwortet bei
 * Cloud-Anbietern der Metadaten-Dienst, der jedem Prozess des Servers dessen
 * Zugangsdaten gibt; fd00:ec2::254 ist derselbe Dienst von AWS ueber IPv6.
 */
const LINK_LOCAL = new BlockList();
LINK_LOCAL.addSubnet('169.254.0.0', 16, 'ipv4');
LINK_LOCAL.addSubnet('fe80::', 10, 'ipv6');
LINK_LOCAL.addAddress('fd00:ec2::254', 'ipv6');

/** Die 16 Bytes einer IPv6, null fuer alles andere. @param {string} address */
function ipv6Bytes(address) {
  if (isIP(address) !== 6) return null;
  // URL schreibt die Adresse in der einen kurzen Form, auch das Ende als Hex.
  // Mit Zone (fe80::1%en0) nimmt URL sie nicht; so eine Adresse traegt nie eine IPv4.
  const canonical = URL.parse(`http://[${address}]/`)?.hostname.slice(1, -1);
  if (!canonical) return null;
  const [head, tail = null] = canonical.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return groups.flatMap((group) => { const value = Number.parseInt(group, 16); return [value >> 8, value & 255]; });
}

const startsWith = (/** @type {number[] | null} */ bytes, /** @type {number[]} */ prefix) => !!bytes && prefix.every((byte, i) => bytes[i] === byte);

/**
 * Die IPv4 in einer NAT64-Adresse (64:ff9b::/96, RFC 6052), sonst die Adresse
 * selbst. In einem Netz mit DNS64 bekommt jeder IPv4-Server so eine Adresse;
 * wohin sie fuehrt, sagt allein die eingebettete.
 * @param {string} address
 */
export function withoutNat64(address) {
  const normalized = normalizeHostname(address);
  const bytes = ipv6Bytes(normalized);
  return bytes && startsWith(bytes, [0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0]) ? bytes.slice(12).join('.') : normalized;
}

// Wo die IPv4 in 64:ff9b:1::/48 steht, je nach Laenge des Praefixes (RFC 6052, 2.2).
const LOCAL_NAT64_LAYOUTS = [[6, 7, 9, 10], [7, 9, 10, 11], [9, 10, 11, 12], [12, 13, 14, 15]];

/** @param {string} address */
export function isLinkLocalAddress(address) {
  const normalized = withoutNat64(address);
  const family = isIP(normalized);
  if (!family) return true;
  if (LINK_LOCAL.check(normalized, family === 6 ? 'ipv6' : 'ipv4')) return true;
  const bytes = ipv6Bytes(normalized);
  const layouts = startsWith(bytes, [0, 0x64, 0xff, 0x9b, 0, 1]) ? LOCAL_NAT64_LAYOUTS : startsWith(bytes, [0x20, 0x02]) ? [[2, 3, 4, 5]] : [];
  return layouts.some((layout) => LINK_LOCAL.check(layout.map((i) => /** @type {number[]} */ (bytes)[i]).join('.'), 'ipv4'));
}

/**
 * Baut eine Node-style `lookup(hostname, options, callback)`-Funktion, die JEDE vom
 * DNS zurückgegebene Adresse zum Zeitpunkt des Verbindungsaufbaus gegen isBlockedAddress
 * prüft. Das schließt DNS-Rebinding aus: Ein Angreifer-DNS kann eine Vorab-Prüfung nicht
 * mit einer öffentlichen IP täuschen und beim eigentlichen Connect auf eine private IP
 * umschwenken, weil hier die Adresse validiert wird, mit der die Socket-Verbindung
 * tatsächlich aufgebaut wird.
 *
 * Übergib das Resultat an http(s).Agent({ lookup }) oder http(s).request({ lookup }).
 * Unterstützt beide Aufrufformen (`{ all: true }` → Adress-Array, sonst
 * Einzeladresse + Family) sowie die numerische Family-Kurzform von Node.
 *
 * @param {object}   [opts]
 * @param {boolean}  [opts.allowPrivate=false] Opt-in: Validierung überspringen.
 * @param {Function} [opts.lookup=dnsLookup]   Für Tests injizierbarer DNS-Lookup.
 */
/**
 * Die Ablehnung einer privaten oder gesperrten Adresse - von der Vorab-Pruefung
 * (ics-subscription.js#checkSSRF) wie vom Lookup am Verbindungsaufbau. Eine
 * eigene Klasse, damit ein Aufrufer den FALL erkennt, ohne den Wortlaut der
 * Meldung zu lesen (#1909: die Abfuhr nennt ihn dem Client als Grund). Die
 * Meldung bleibt, wie sie war.
 */
export class BlockedAddressError extends Error {
  constructor(address) {
    super(`URL resolves to a private IP address: ${address}`);
    this.name = 'BlockedAddressError';
  }
}

/**
 * @param {{
 *   allowPrivate?: boolean,
 *   lookup?: (
 *     hostname: string,
 *     options: import('node:dns').LookupAllOptions,
 *     callback: (error: NodeJS.ErrnoException|null, addresses: import('node:dns').LookupAddress[]) => void,
 *   ) => void,
 * }} [options]
 */
export function createGuardedLookup({ allowPrivate = false, lookup = dnsLookup } = {}) {
  return (hostname, options, callback) => {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    const opts = typeof options === 'number' ? { family: options } : (options || {});
    lookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err);
      if (!allowPrivate) {
        for (const entry of addresses) {
          if (isBlockedAddress(entry.address)) {
            return callback(new BlockedAddressError(entry.address));
          }
        }
      }
      if (opts.all) return callback(null, addresses);
      const [first] = addresses;
      return callback(null, first.address, first.family);
    });
  };
}

/**
 * Der Lookup fuer ein Ziel, das im Heimnetz liegen darf (WebDAV-Backup, Immich).
 *
 * Ist `envName` auf `false` gesetzt, prueft er wie createGuardedLookup() und
 * laesst nur oeffentliche Adressen zu. Sonst, und immer bei einer Adresse aus der
 * Umgebung (`fromEnv`: sie setzt der Betreiber, wie den Schalter selbst), nimmt er
 * nur Link-Local heraus. HERAUSNEHMEN statt ablehnen: per mDNS meldet sich ein NAS
 * auch unter seiner fe80-Adresse, und eine davon darf das Backup nicht stoppen.
 * Bleibt nichts uebrig, ist das Ziel gesperrt.
 *
 * @param {string} envName
 * @param {{
 *   fromEnv?: boolean,
 *   lookup?: (
 *     hostname: string,
 *     options: import('node:dns').LookupAllOptions,
 *     callback: (error: NodeJS.ErrnoException|null, addresses: import('node:dns').LookupAddress[]) => void,
 *   ) => void,
 * }} [options]
 */
export function homeTargetLookup(envName, { fromEnv = false, lookup = dnsLookup } = {}) {
  if (!fromEnv && readPrivateNetworkOptOut(envName)) return createGuardedLookup({ lookup });
  return withoutLinkLocal({ lookup });
}

/**
 * Der Teil von homeTargetLookup() ohne Schalter: private Adressen ja, Link-Local nie.
 *
 * @param {{
 *   lookup?: (
 *     hostname: string,
 *     options: import('node:dns').LookupAllOptions,
 *     callback: (error: NodeJS.ErrnoException|null, addresses: import('node:dns').LookupAddress[]) => void,
 *   ) => void,
 * }} [options]
 */
export function withoutLinkLocal({ lookup = dnsLookup } = {}) {
  return createGuardedLookup({
    allowPrivate: true,
    lookup: (hostname, options, callback) => {
      lookup(hostname, options, (err, addresses) => {
        if (err) return callback(err, []);
        const usable = addresses.filter((entry) => !isLinkLocalAddress(entry.address));
        if (addresses.length > 0 && usable.length === 0) return callback(new BlockedAddressError(addresses[0].address), []);
        return callback(null, usable);
      });
    },
  });
}

export { BLOCKED_SUBNETS, BLOCKED_HOST_SUFFIXES };
