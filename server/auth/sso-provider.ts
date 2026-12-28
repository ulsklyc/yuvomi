/**
 * Module: Auth - the provider an SSO link belongs to
 * Purpose: keep `users.oidc_provider` current at a sign-in and report accounts
 *        whose link names another provider address. A `sub` identifies a person at
 *        one provider only; this release reports a difference and still signs in,
 *        a later one refuses it.
 * Dependencies: server/logger.js, server/services/oidc.js, server/services/homeassistant-auth.js,
 *        server/services/household-members.js, server/auth/users-shared.ts
 */

import { createLogger } from '../logger.js';
import { ssoProvider } from '../services/oidc.js';
import { HOMEASSISTANT_PROVIDER_KEY } from '../services/homeassistant-auth.js';
import { activeAccountSql } from '../services/household-members.js';
import { canSignIn } from './users-shared.ts';

const log = createLogger('Auth');

/** Providers and operators write the same address with and without the last slash. */
const issuerKey = (issuer: string | null | undefined) => String(issuer ?? '').trim().replace(/\/+$/, '');

/** The address the provider had before it moved, set by the operator. */
const previousIssuerKey = () => issuerKey(process.env.OIDC_PREVIOUS_ISSUER);

const HOW_TO_MOVE = 'If it is the same provider at a new address and it kept the identifiers of its users, '
  + 'set OIDC_PREVIOUS_ISSUER to the old address and restart.';

/**
 * Brings the provider of a linked account up to date with the one that just
 * signed the ID token. Called with the account its `sub` found.
 * @returns the account row as it is stored afterwards
 */
export function recordSsoProvider<T extends { id: number, oidc_provider?: string | null }>(
  database: any, account: T, provider: string | null,
): T {
  const stored = issuerKey(account.oidc_provider);
  const current = issuerKey(provider);
  if (!current || stored === current) return account;
  // Whoever is refused further on must not leave a binding behind.
  if (!canSignIn(database, account.id)) return account;
  if (!stored || stored === previousIssuerKey()) {
    database.prepare('UPDATE users SET oidc_provider = ? WHERE id = ?').run(provider, account.id);
    if (stored) log.info(`SSO link of user ${account.id} moved from ${account.oidc_provider} to ${provider}.`);
    return { ...account, oidc_provider: provider };
  }
  log.warn(`SSO sign-in of user ${account.id}: the account is linked to ${account.oidc_provider}, the sign-in came from ${provider}. `
    + `A later release will refuse this. ${HOW_TO_MOVE}`);
  return account;
}

/**
 * The address the ID tokens will carry, as far as the configuration tells. With
 * a discovery document or a shared Microsoft endpoint in OIDC_ISSUER only the
 * token knows it, and a count against the configured value would be wrong.
 */
function configuredIssuer(): string | null {
  const issuer = String(process.env.OIDC_ISSUER ?? '').trim();
  if (ssoProvider() !== 'oidc' || issuer.includes('/.well-known/')) return null;
  return /^https:\/\/login\.microsoftonline\.com\/(common|organizations|consumers)(\/|$)/i.test(issuer) ? null : issuer;
}

const accounts = (count: number) => `${count} ${count === 1 ? 'account' : 'accounts'}`;

/**
 * The lines for the start of the server: active accounts linked to another
 * address, and those OIDC_PREVIOUS_ISSUER still has to move. Nothing if
 * all match. Accounts of Home Assistant have identifiers of their own.
 */
export function ssoProviderNotice(database: any): string[] {
  const issuer = configuredIssuer();
  if (!issuer) return [];
  const count = (which: string, ...addresses: string[]): { count: number, example: string | null } => database.prepare(`
    SELECT COUNT(*) AS count, MIN(u.oidc_provider) AS example FROM users u
    WHERE u.oidc_sub IS NOT NULL AND ${activeAccountSql('u')} AND RTRIM(TRIM(COALESCE(u.oidc_provider, '')), '/') ${which}
  `).get(...addresses);
  const current = issuerKey(issuer);
  const previous = previousIssuerKey();
  const unknown = count('NOT IN (?, ?, ?, ?)', '', HOMEASSISTANT_PROVIDER_KEY, current, previous);
  const waiting = previous && previous !== current ? count('= ?', previous) : { count: 0 };
  const lines: string[] = [];
  if (unknown.count) {
    lines.push(`${accounts(unknown.count)} linked to another SSO provider address than OIDC_ISSUER, for example ${unknown.example}. `
      + `They still sign in; a later release will refuse this. ${HOW_TO_MOVE}`);
  }
  if (waiting.count) {
    lines.push(`${accounts(waiting.count)} still to move to the new SSO provider address, each at its next sign-in. Keep OIDC_PREVIOUS_ISSUER until then.`);
  }
  return lines;
}
