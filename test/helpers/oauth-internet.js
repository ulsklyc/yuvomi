/**
 * A pretended internet for the documents of AI apps (#4175): names and addresses
 * come from fake-net.js, the documents from a TLS server on this machine, and
 * everything between is the real connection. No test touches the network.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { join } from 'node:path';
import tls from 'node:tls';
import { installFakeNet } from './fake-net.js';
import { tempDir } from '../tmp-dir.js';

export const PUBLIC = '93.184.216.34';

/** @typedef {{ status?: number, headers?: Record<string, string>, body?: unknown, answer?: (res: import('node:http').ServerResponse) => void }} Page */

export async function startInternet() {
  const dir = tempDir('oauth-tls');
  const [keyFile, certFile] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=yuvomi-test',
    '-addext', 'subjectAltName=DNS:claude.ai,DNS:chatgpt.com,DNS:*.example.net,DNS:victim.example', '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), readFileSync(certFile, 'utf8')]);
  const net = installFakeNet();

  /** What was asked, by address. @type {string[]} */
  const asked = [];
  /** @type {Map<string, Page>} */
  const pages = new Map();
  const web = https.createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (req, res) => {
    const url = `https://${req.headers.host}${req.url}`;
    asked.push(url);
    const page = pages.get(url);
    if (!page) return void req.socket.destroy();
    if (page.answer) return page.answer(res);
    res.writeHead(page.status ?? 200, page.headers);
    return void res.end(typeof page.body === 'string' || Buffer.isBuffer(page.body) ? page.body : JSON.stringify(page.body));
  });
  await new Promise((resolve) => { web.listen(0, '127.0.0.1', () => resolve(undefined)); });
  const webPort = /** @type {import('node:net').AddressInfo} */ (web.address()).port;
  const internet = {
    /** The name of this address leads to the server, at a public address if nothing else is said. */
    name(/** @type {string} */ url, addresses = [PUBLIC]) { net.host(new URL(url).hostname, addresses, { 443: webPort }); },
    set(/** @type {string} */ url, /** @type {Page} */ page) { this.name(url); pages.set(url, page); },
  };
  const close = () => { web.closeAllConnections(); web.close(); net.restore(); };
  return { asked, certFile, close, internet, net, pages, webPort };
}
