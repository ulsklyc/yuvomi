/**
 * Module: Test network with names, on this machine
 * Purpose: Lets a test give host names real-looking addresses ("a public server", "a server in the
 *          home network", 169.254.169.254) while every socket still ends at a server on 127.0.0.1.
 *          DNS and the last step of the connection are replaced; the code under test runs
 *          unchanged, its per-connection address check included, and so does Node's own fetch().
 *
 * Usage: const net = installFakeNet();
 *        net.host('dav.example.org', ['93.184.216.34'], { 443: tlsPort, 80: plainPort });
 *        Ports per address: net.host(name, [a, b], { [a]: { 80: portA }, [b]: { 80: portB } });
 *        net.connections  -> ['93.184.216.34:443', ...]   what was connected to
 *        net.restore()
 */
import dns from 'node:dns';
import net, { isIP } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';

export function installFakeNet() {
  /** @type {Map<string, { addresses: () => string[], ports: any }>} */
  const hosts = new Map();
  /** @type {string[]} */
  const connections = [];
  /** @type {string[]} */
  const lookups = [];
  const realLookup = dns.lookup;
  const realConnect = net.Socket.prototype.connect;

  const fakeLookup = (/** @type {string} */ name, /** @type {any} */ options, /** @type {any} */ callback) => {
    if (typeof options === 'function') { callback = options; options = {}; }
    const wantsAll = typeof options === 'object' && options?.all;
    const literal = isIP(name);
    const list = literal ? [name] : hosts.get(name)?.addresses();
    if (!literal) lookups.push(name);
    process.nextTick(() => {
      if (!list) return callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${name}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: name }));
      const entries = list.map((address) => ({ address, family: isIP(address) }));
      return wantsAll ? callback(null, entries) : callback(null, entries[0].address, entries[0].family);
    });
  };

  // The local port behind an address, whichever name led there.
  const localPort = (/** @type {string} */ address, /** @type {number} */ port) => {
    for (const { addresses, ports } of hosts.values()) {
      const local = (ports[address] ?? ports)[port];
      if (typeof local === 'number' && addresses().includes(address)) return local;
    }
    return null;
  };

  dns.lookup = /** @type {any} */ (fakeLookup);
  net.Socket.prototype.connect = /** @type {any} */ (/** @this {any} @param {any} args */ function (...args) {
    const normalized = Array.isArray(args[0]);
    const options = normalized ? args[0][0] : args[0];
    const callback = normalized ? args[0][1] : args[1];
    const host = String(options?.host ?? '').replace(/^\[|\]$/g, '');
    // A plain local connection of the test itself (its own server, a proxy).
    if (typeof options !== 'object' || options.path || ['127.0.0.1', 'localhost', ''].includes(host)) {
      return realConnect.apply(this, args);
    }
    this.connecting = true;
    // Node asks no lookup for an address that is already an IP.
    const resolve = isIP(host)
      ? (/** @type {any} */ cb) => process.nextTick(cb, null, [{ address: host, family: isIP(host) }])
      : (/** @type {any} */ cb) => (options.lookup ?? fakeLookup)(host, { all: true }, cb);
    resolve((/** @type {any} */ err, /** @type {{ address: string }[]} */ entries) => {
      if (this.destroyed) return;
      if (err) { this.destroy(err); return; }
      const { address } = entries[0];
      connections.push(`${address}:${options.port}`);
      const port = address === '127.0.0.1' ? options.port : localPort(address, Number(options.port));
      if (!port) { this.destroy(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', syscall: 'connect' })); return; }
      realConnect.call(this, /** @type {any} */ ({ port, host: '127.0.0.1', autoSelectFamily: false }), callback);
    });
    return this;
  });
  syncBuiltinESMExports();

  return {
    connections,
    lookups,
    /** @param {string} name @param {string[] | (() => string[])} addresses @param {Record<number, number> | Record<string, Record<number, number>>} ports */
    host(name, addresses, ports) {
      hosts.set(name, { addresses: typeof addresses === 'function' ? addresses : () => addresses, ports });
    },
    reset() { hosts.clear(); connections.length = 0; lookups.length = 0; },
    restore() {
      dns.lookup = realLookup;
      net.Socket.prototype.connect = realConnect;
      syncBuiltinESMExports();
    },
  };
}
