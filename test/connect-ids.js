/**
 * Test helper: ids of connection requests (#4166), one valid set and one manipulated set for every
 * suite that follows them through the sign-in (test:connect-return, test:connect-return-sso,
 * test:auth-pages-ui, test:homeassistant-auth). Values are decoded; a URL needs encodeURIComponent.
 */
export const CONNECT_ID = 'Req_0123456789-abcdefXYZ';
export const OTHER_CONNECT_ID = 'Other_0123456789-abcdef';

/** @type {[why: string, value: string][]} */
export const BAD_CONNECT_IDS = [
  ['another host', '//evil.example'],
  ['another host, long enough', '//evil.example/aaaaaaaaaaaa'],
  ['a full URL', 'https://evil.example/aaaaaaaaaa'],
  ['a script URL', 'javascript:alert(document.domain)'],
  ['a slash', 'aaaaaaaaaaaaaaaa/bbbb'],
  ['an encoded slash, encoded twice', 'aaaaaaaaaaaaaaaa%2Fbbbb'],
  ['a backslash', '\\\\evil.example\\aaaaaaaa'],
  ['a second parameter', 'aaaaaaaaaaaaaaaa&error=x'],
  ['a fragment', 'aaaaaaaaaaaaaaaa#x'],
  ['a dot', 'aaaaaaaaaaaaaaaa.b'],
  ['15 characters', 'a'.repeat(15)],
  ['65 characters', 'a'.repeat(65)],
  ['empty', ''],
  ['a line break at the end', `${'a'.repeat(16)}\n`],
  ['a line break inside', `${'a'.repeat(16)}\r\nLocation: x`],
  ['a zero byte', `${'a'.repeat(16)}\0`],
  ['a space', ` ${'a'.repeat(16)}`],
  ['a letter outside ASCII', `${'a'.repeat(16)}ä`],
];
