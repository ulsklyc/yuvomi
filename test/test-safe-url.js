/**
 * Module: safeUrl() - the one gate for URL attribute bindings (Phase 3, P2, E5)
 * Purpose: hold the scheme allowlist of public/utils/safe-url.ts. lit-html
 *          writes a bound `href`/`src`/`action`/`formaction`/`xlink:href` as it
 *          is and does not filter `javascript:` (its sanitizer hook is a no-op
 *          unless an app installs one), so every URL that reaches such a
 *          binding goes through safeUrl(): http, https, mailto, tel and
 *          relative references pass unchanged, everything else becomes the
 *          inert `about:blank`.
 * Run: npm run test:safe-url
 *
 * The cases follow the WHATWG URL parser, which safeUrl() uses itself: it drops
 * leading and trailing C0 controls and spaces and every ASCII tab and newline
 * before it reads the scheme, and it lower-cases the scheme. That is exactly
 * what the browser does when it follows the attribute, so a disguise the
 * parser sees through is one the browser sees through as well.
 *
 * Character references (`&#106;avascript:`) are no case: a binding sets the
 * attribute value through the DOM (setAttribute), which never decodes them -
 * the value stays the literal text `&#106;avascript:`, a relative path.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { safeUrl, SAFE_URL_FALLBACK } = await import('../public/utils/safe-url.ts');

test('the fallback is the inert about:blank', () => {
  assert.equal(SAFE_URL_FALLBACK, 'about:blank');
});

test('http, https, mailto and tel pass unchanged', () => {
  for (const url of [
    'https://example.org/path?q=1#top',
    'http://192.168.1.10:8080/',
    'HTTPS://EXAMPLE.ORG/',
    'mailto:ada@example.org',
    'tel:+49301234567',
  ]) assert.equal(safeUrl(url), url, url);
});

test('relative references pass unchanged', () => {
  for (const url of ['/dashboard', 'notes/3', '../up', '?tab=2', '#section', '', './a:b']) {
    assert.equal(safeUrl(url), url, JSON.stringify(url));
  }
});

test('a protocol-relative or backslash reference is https to another host and passes (a scheme gate, not a redirect gate)', () => {
  assert.equal(safeUrl('//evil.example/x'), '//evil.example/x');
  assert.equal(safeUrl('/\\evil.example/x'), '/\\evil.example/x');
});

test('script and data schemes become about:blank', () => {
  for (const url of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'data:image/svg+xml;base64,PHN2Zy8+',
    'vbscript:msgbox(1)',
    'blob:https://example.org/uuid',
    'file:///etc/passwd',
    'ftp://example.org/',
  ]) assert.equal(safeUrl(url), SAFE_URL_FALLBACK, url);
});

test('mixed case does not disguise a scheme', () => {
  for (const url of ['JaVaScRiPt:alert(1)', 'JAVASCRIPT:alert(1)', 'DaTa:text/html,x', 'VBScript:x']) {
    assert.equal(safeUrl(url), SAFE_URL_FALLBACK, url);
  }
});

test('leading controls and spaces, embedded tabs and newlines do not disguise a scheme', () => {
  for (const url of [
    ' javascript:alert(1)',
    '\u0000javascript:alert(1)',
    '\u0001\u001fjavascript:alert(1)',
    '\tjavascript:alert(1)',
    '\njavascript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'java\rscript:alert(1)',
    'javascript\t:alert(1)',
    '  \t\njavascript:alert(1)  ',
  ]) assert.equal(safeUrl(url), SAFE_URL_FALLBACK, JSON.stringify(url));
});

test('a character reference stays text and is no scheme (bindings do not decode entities)', () => {
  // As an attribute value set through the DOM this is a relative path that
  // starts with "&#106;" - harmless. A colon after a `&...;` prefix is not a
  // scheme either, because "&" is not a scheme character.
  assert.equal(safeUrl('&#106;avascript:alert(1)'), '&#106;avascript:alert(1)');
});

test('what is not a string becomes about:blank; a URL object counts by its text', () => {
  for (const value of [null, undefined, 42, {}, ['javascript:alert(1)'], { toString: () => 'javascript:alert(1)' }]) {
    assert.equal(safeUrl(/** @type {any} */ (value)), SAFE_URL_FALLBACK, String(value));
  }
  assert.equal(safeUrl(/** @type {any} */ (new URL('https://example.org/a'))), 'https://example.org/a');
  assert.equal(safeUrl(/** @type {any} */ (new URL('javascript:alert(1)'))), SAFE_URL_FALLBACK);
});

test('an unparseable value becomes about:blank', () => {
  assert.equal(safeUrl('http://[::1'), SAFE_URL_FALLBACK);
  assert.equal(safeUrl('https://exa mple.org/'), SAFE_URL_FALLBACK);
});
