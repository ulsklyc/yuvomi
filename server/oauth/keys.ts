/**
 * Module: keys of the OAuth server (#4175)
 *
 * The signing key is written on first use, as the secret of the health feed.
 * The library needs one to start; access tokens are opaque and no ID token is
 * issued, so nothing an app relies on is signed with it. The cookie key is
 * derived from SESSION_SECRET: a cookie of a running request is worth nothing
 * without its row.
 *
 * Dependencies: node:crypto, SESSION_SECRET (checked at start by server/auth/session.ts)
 */

import { generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import type { OAuthDatabase } from './revoke.ts';

export type SigningKey = { kid: string } & Record<string, unknown>;

export function signingKey(database: OAuthDatabase): SigningKey {
  const read = () => database.prepare('SELECT private_jwk FROM oauth_signing_key WHERE id = 1').get() as
    | { private_jwk: string }
    | undefined;
  let row = read();
  if (!row) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = { ...privateKey.export({ format: 'jwk' }), alg: 'ES256', use: 'sig', kid: randomBytes(12).toString('hex') };
    database.prepare('INSERT OR IGNORE INTO oauth_signing_key (id, private_jwk, created_at) VALUES (1, ?, ?)')
      .run(JSON.stringify(jwk), new Date().toISOString());
    row = read();
  }
  return JSON.parse((row as { private_jwk: string }).private_jwk) as SigningKey;
}

export function cookieKey(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET is not set.');
  return Buffer.from(hkdfSync('sha256', secret, '', 'yuvomi/oauth/cookies/v1', 32)).toString('base64url');
}
