/**
 * Module: safeUrl() - the one gate for URL attribute bindings (Phase 3, E5)
 * Purpose: a URL that reaches an `href`, `src`, `action`, `formaction` or
 *          `xlink:href` binding of a lit-html template goes through here.
 * Dependencies: none (DOM-free, runs in Node and in the browser)
 *
 * WHY A GATE AND NOT ESCAPING. A template binding writes the attribute through
 * the DOM: no markup is parsed, so no quote or angle bracket can break out.
 * What remains is the URL context itself - `javascript:` runs script when
 * followed, `data:` documents carry their own - and escaping does nothing
 * against that (OWASP XSS Prevention Cheat Sheet, URL contexts: validate the
 * scheme against an allowlist). lit-html does not filter it either: its
 * sanitizer hook is a no-op unless the app installs a policy.
 *
 * ALLOWLIST: http, https, mailto, tel and relative references. Anything else -
 * `javascript:`, `data:`, `vbscript:`, `blob:`, `file:`, unknown schemes, and
 * what does not parse - becomes SAFE_URL_FALLBACK.
 *
 * THE PARSER OF THE BROWSER, NOT A REGEX. `new URL(value, base)` is the WHATWG
 * URL Standard parser, the one the browser runs when it follows the attribute:
 * it drops leading/trailing C0 controls and spaces and every ASCII tab and
 * newline, and lower-cases the scheme. A disguise such as `java\tscript:` or
 * `\u0000javascript:` is therefore classified exactly as the browser will
 * read it; a hand-written pattern would be a second, diverging parser. The
 * base is a fixed https origin under the reserved `.invalid` TLD: a value
 * without a scheme of its own inherits `https:` from it and counts as relative.
 *
 * A SCHEME GATE, NOT A REDIRECT GATE. `//other.example` is https to another
 * host and passes, like `https://other.example` does. Whether a link may leave
 * the app is a product question for the caller, not an XSS question.
 *
 * THE VALUE PASSES UNCHANGED. A relative reference must resolve against the
 * document, not against the fixed base, so the input is returned as given;
 * the browser parses it the same way this function did.
 *
 * FALLBACK `about:blank`: defined by the URL Standard, inert in every URL
 * attribute (no request for `src`, no script for `href`, no submit target for
 * `action`). `#` would request the page itself as an image in `src` and move
 * the fragment in `href`.
 */

export const SAFE_URL_FALLBACK = 'about:blank';

const ALLOWED_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/** Fixed base for parsing: a value without a scheme inherits `https:` and is relative. */
const PARSE_BASE = 'https://safe-url.invalid/';

/**
 * The URL itself when its scheme is allowed or it is relative, else
 * SAFE_URL_FALLBACK. A `URL` object counts by its text; any other non-string
 * value is refused (no implicit `toString()` that could hide a scheme).
 */
export function safeUrl(value: unknown): string {
  const text = value instanceof URL ? value.href : value;
  if (typeof text !== 'string') return SAFE_URL_FALLBACK;
  let parsed: URL;
  try {
    parsed = new URL(text, PARSE_BASE);
  } catch {
    return SAFE_URL_FALLBACK;
  }
  return ALLOWED_SCHEMES.has(parsed.protocol) ? text : SAFE_URL_FALLBACK;
}
