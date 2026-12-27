/** Preload into test child servers: integrations must never leave loopback. */
import http from 'node:http';
import https from 'node:https';

// The integrations over server/utils/http.js do not go through fetch().
for (const transport of /** @type {any[]} */ ([http, https])) {
  const original = transport.request;
  transport.request = (/** @type {any} */ target, /** @type {any[]} */ ...rest) => {
    const host = target instanceof URL ? target.hostname : typeof target === 'string' ? new URL(target).hostname : (target?.hostname ?? target?.host ?? 'localhost');
    if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host)) throw new Error('External request disabled for isolated browser test.');
    return original.call(transport, target, ...rest);
  };
}

const originalFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    return Promise.reject(new Error('External fetch disabled for isolated browser test.'));
  }
  return originalFetch(input, options);
};
