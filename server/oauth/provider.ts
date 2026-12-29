/**
 * Module: the OAuth server for AI app connections (#4175)
 * Purpose: `oidc-provider`, configured for one job - an app gets an opaque
 *          token for `<BASE_URL>/mcp` after a person agreed on our own page.
 *
 * THE LIBRARY IS LOADED ON THE FIRST ADMITTED REQUEST, by dynamic import: an
 * instance that never turned the switch on never loads it.
 *
 * CONSENT EVERY TIME: the policy has one prompt, and only an answer given to
 * THIS request resolves it (`result.consent`). The grant of an earlier consent
 * is never looked up, and the adapter keeps no session of the library.
 * Measured without that: a second start in the same browser got a code for the
 * person before.
 *
 * WHO MAY: `mayUseAiConnection()` is asked in `findAccount`, which the library
 * calls when the request is resumed, at the exchange and at every refresh.
 *
 * REFRESH TOKENS go to every app whose registration lists the grant type. The
 * published documents of Claude, ChatGPT and VS Code all do, and none of them
 * mentions `offline_access`. An app without a secret gets a new refresh token
 * each time (reuse is then a sign of theft); one with a secret keeps its own.
 *
 * AN ERROR IS SHOWN HERE for an app that only describes itself: anybody can
 * write such a description, so an address in it is no place to send a person
 * unasked. The library sends every error there once the address matches; the
 * middleware `errorsStayHere` takes that back. What goes to the app is an
 * approval, or a refusal the person pressed. An app an administrator registered
 * gets its errors.
 *
 * WHAT A STRANGER CAN CAUSE: anybody may name an address as `client_id`. The
 * only things fetched are that document and the keys it names, what failed is
 * not asked for again for half a minute, and the answer is one fixed sentence,
 * so that nobody can look at foreign addresses through this server.
 *
 * NOTHING SECRET IN THE LOG: only the name and code of an error and the name
 * of the route, never a message or an address of a request.
 *
 * Dependencies: oidc-provider (dynamic), adapter.ts, keys.ts, document-fetch.ts, own-page.ts
 */

import { timingSafeEqual } from 'node:crypto';
import type { OidcClient, OidcContext, Provider } from 'oidc-provider';
import { mayUseAiConnection } from '../authorize/index.ts';
import { createLogger } from '../logger.js';
import { createAdapter, hashKey } from './adapter.ts';
import { describesItself, isAllowedRedirectUri, shownApp } from './clients.ts';
import { createFailureMemory, fetchDocument, onlyMeaningful, rememberFailures, MAX_DOCUMENT_BYTES } from './document-fetch.ts';
import { cookieKey, signingKey } from './keys.ts';
import {
  ACCESS_TOKEN_SECONDS, ASSERTION_SECONDS, CLOCK_TOLERANCE_SECONDS, CODE_SECONDS, CONNECTION_SECONDS, REQUEST_SECONDS, epochSeconds,
} from './lifetimes.ts';
import { errorPage, wantsPage, type PageError } from './own-page.ts';
import { revokeConnections, type OAuthDatabase } from './revoke.ts';
import { MODULE_SCOPES } from './scopes.ts';

const log = createLogger('OAuth');

export const ROUTES = {
  authorization: '/oauth/authorize',
  token: '/oauth/token',
  revocation: '/oauth/revoke',
  jwks: '/oauth/jwks',
} as const;
export const DISCOVERY = '/.well-known/oauth-authorization-server';

/** The origin all addresses are built from; `aiConnectionsEnabled()` has checked its shape. */
export const publicOrigin = (): string => new URL(String(process.env.BASE_URL).trim()).origin;
/** The one resource a token is good for. */
export const mcpResource = (): string => `${publicOrigin()}/mcp`;

/** The hash of what the app sent against the stored hash, in constant time. */
function compareHashedSecret(this: OidcClient, actual: string): boolean {
  const sent = Buffer.from(hashKey(String(actual)));
  const stored = Buffer.from(String(this.clientSecret));
  return sent.length === stored.length && timingSafeEqual(sent, stored);
}

const off = { enabled: false };

/** Did the person press "refuse" for the request this answer belongs to? */
const pressedRefuse = (ctx: OidcContext) => ctx.oidc?.entities.Interaction?.result?.error === 'access_denied';

/** What the page says about an error of the two addresses a browser opens. */
function pageError(ctx: OidcContext, error: Error & { error?: string; expose?: boolean }): PageError {
  if (!error.expose) return 'error-server-failed';
  if (pressedRefuse(ctx)) return 'error-refused-here';
  if (error.name === 'SessionNotFound') return 'error-request-gone';
  if (error.error === 'access_denied') return 'error-not-allowed';
  if (error.error === 'invalid_client') {
    const clientId = ctx.oidc?.params?.client_id ?? new URLSearchParams(ctx.req.url?.split('?')[1]).get('client_id');
    return typeof clientId === 'string' && describesItself(clientId) ? 'error-app-unreachable' : 'error-unknown-app';
  }
  return 'error-bad-request';
}

type Options = { connection: () => OAuthDatabase };

async function buildProvider({ connection }: Options): Promise<Provider> {
  const { Provider: Library, errors, interactionPolicy } = await import('oidc-provider');
  const origin = publicOrigin();
  const resource = mcpResource();
  const { Check, Prompt } = interactionPolicy;
  const grantOf = (ctx: OidcContext) => ctx.oidc?.result?.consent?.grantId;
  /** Never longer than the consent itself. */
  const untilGrantEnds = (ctx: OidcContext, most: number) => {
    const end = ctx?.oidc?.entities?.Grant?.exp;
    return end === undefined ? most : Math.max(1, Math.min(most, end - epochSeconds()));
  };

  const provider = new Library(origin, {
    adapter: createAdapter(connection, (kind) => {
      if (kind === 'ReplayDetection') return new errors.InvalidClientAuth('client assertion tokens must only be used once');
      if (kind === 'Interaction') return new errors.SessionNotFound('interaction session not found');
      return new errors.InvalidGrant('no longer valid');
    }),
    jwks: { keys: [signingKey(connection())] },
    routes: ROUTES,
    scopes: ['offline_access'],
    responseTypes: ['code'],
    clientAuthMethods: ['none', 'client_secret_basic', 'client_secret_post', 'private_key_jwt'],
    enabledJWA: { clientAuthSigningAlgValues: ['RS256', 'PS256', 'ES256', 'Ed25519', 'EdDSA'] },
    clockTolerance: CLOCK_TOLERANCE_SECONDS,
    // The row of a used assertion lives as long as the assertion, so its end has to be near.
    assertJwtClientAuthClaimsAndHeader: (_ctx: OidcContext, claims: { exp?: unknown }) => {
      if (!(Number(claims.exp) <= epochSeconds() + ASSERTION_SECONDS)) throw new errors.InvalidClientAuth('exp is too far ahead');
    },
    // Only means something for pairwise subjects, which are not offered. `false`: accepted unread.
    sectorIdentifierUriValidate: () => false,
    clientDefaults: { id_token_signed_response_alg: 'ES256' },
    pkce: { required: () => true },
    clientBasedCORS: () => true, // the token address takes no cookie
    cookies: {
      keys: [cookieKey()],
      names: { session: 'yuvomi_oauth_session', interaction: 'yuvomi_oauth_request', resume: 'yuvomi_oauth_resume' },
      long: { httpOnly: true, sameSite: 'lax', signed: true },
      // The consent page asks for its request under another path.
      short: { httpOnly: true, sameSite: 'lax', signed: true, path: '/' },
    },
    fetch: onlyMeaningful(rememberFailures(fetchDocument)),
    fetchResponseBodyLimits: {
      'client_id metadata document': MAX_DOCUMENT_BYTES,
      jwks_uri: MAX_DOCUMENT_BYTES,
    },
    features: {
      devInteractions: off,
      dPoP: off,
      pushedAuthorizationRequests: off,
      rpInitiatedLogout: off,
      userinfo: off,
      clientIdMetadataDocument: {
        enabled: true,
        ack: 'draft-03',
        allowFetch: () => true, // document-fetch.ts decides
        allowClient: (_ctx: OidcContext, client: OidcClient) => client.redirectUris.every(isAllowedRedirectUri),
      },
      revocation: {
        enabled: true,
        allowedPolicy: (_ctx: OidcContext, client: OidcClient, token: { clientId: string }) => token.clientId === client.clientId,
      },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => resource,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx: OidcContext, asked: string) => {
          if (asked !== resource) throw new errors.InvalidTarget('unknown resource');
          return {
            scope: MODULE_SCOPES.join(' '), audience: resource, accessTokenFormat: 'opaque', accessTokenTTL: ACCESS_TOKEN_SECONDS,
          };
        },
      },
    },
    findAccount: (_ctx: OidcContext, accountId: string) => (mayUseAiConnection(connection(), Number(accountId))
      ? { accountId, claims: () => ({ sub: accountId }) }
      : undefined),
    interactions: {
      url: (_ctx: OidcContext, request: { uid: string }) => `/connect?request=${request.uid}`,
      policy: [new Prompt(
        { name: 'consent', requestable: true },
        // Stored with the request: the person sees, and the connection keeps, what the app said at the start.
        (ctx) => ({ app: shownApp(String(ctx.oidc?.client?.clientId), ctx.oidc?.client?.clientName) }),
        new Check('consent_every_time', 'a person has to agree', (ctx) => !grantOf(ctx)),
      )],
    },
    loadExistingGrant: (ctx: OidcContext) => {
      const grantId = grantOf(ctx);
      return grantId ? provider.Grant.find(grantId) : undefined;
    },
    issueRefreshToken: (_ctx: OidcContext, client: OidcClient) => client.grantTypeAllowed('refresh_token'),
    rotateRefreshToken: (ctx: OidcContext) => ctx.oidc?.client?.clientAuthMethod === 'none',
    revokeGrantPolicy: () => true,
    expiresWithSession: () => false,
    ttl: {
      AccessToken: (ctx: OidcContext) => untilGrantEnds(ctx, ACCESS_TOKEN_SECONDS),
      AuthorizationCode: CODE_SECONDS,
      Grant: CONNECTION_SECONDS,
      Interaction: REQUEST_SECONDS,
      RefreshToken: (ctx: OidcContext) => untilGrantEnds(ctx, CONNECTION_SECONDS),
      Session: REQUEST_SECONDS,
      IdToken: CODE_SECONDS,
    },
    renderError: (ctx: OidcContext, out: { error: string; error_description?: string }) => {
      ctx.type = 'json';
      ctx.body = { error: out.error, error_description: out.error_description };
    },
  });

  // The addresses come from Host and X-Forwarded-Proto; http.ts sets both from BASE_URL.
  provider.proxy = true;
  // Rows hold the hash of a secret. Without this the hash itself would open the door.
  provider.Client.prototype.compareClientSecret = compareHashedSecret;

  const { Client } = provider;
  const find = Client.find;
  const failures = createFailureMemory();
  const unusable = () => new errors.InvalidClient('the description of the app could not be used');
  Client.find = async function findClient(id: string) {
    if (typeof id !== 'string' || !describesItself(id)) return find.call(Client, id);
    if (failures.has(id)) throw unusable();
    try {
      return await find.call(Client, id);
    } catch (error) {
      if (!(error as { expose?: boolean }).expose) throw error; // a fault of ours
      failures.add(id);
      throw unusable();
    }
  };

  /** What went wrong at an address a browser opens, by request. */
  const wrong = new WeakMap<OidcContext, Error>();
  provider.on('authorization.error', (ctx, error) => { wrong.set(ctx, error); });
  provider.on('server_error', (ctx, error) => { wrong.set(ctx, error); });
  provider.use(async function errorsStayHere(ctx, next) {
    await next();
    const error = wrong.get(ctx);
    if (!error) return;
    // The app will not come for its code any more, so nothing may stay open. An answer that was
    // picked up before ("not found") belongs to the request that did, whose code works.
    const grantId = ctx.oidc?.entities.Interaction?.result?.consent?.grantId;
    if (grantId && error.name !== 'SessionNotFound') revokeConnections(connection(), { grantHash: hashKey(grantId) });
    const toTheApp = ctx.status === 303;
    if (toTheApp && (!ctx.oidc?.client?.clientIdMetadataDocument || pressedRefuse(ctx))) return;
    if (wantsPage(ctx.req)) {
      ctx.status = 303;
      ctx.redirect(errorPage(pageError(ctx, error)));
    } else if (toTheApp) {
      const { error: code, error_description: description } = error as { error?: string; error_description?: string };
      ctx.remove('Location');
      ctx.status = 400;
      ctx.body = { error: code ?? 'server_error', error_description: description };
    }
  });

  // What the library announces beyond what this server offers.
  provider.use(async (ctx, next) => {
    await next();
    if (ctx.path !== DISCOVERY || !ctx.body?.issuer) return;
    ctx.body = {
      issuer: ctx.body.issuer,
      authorization_endpoint: ctx.body.authorization_endpoint,
      token_endpoint: ctx.body.token_endpoint,
      revocation_endpoint: ctx.body.revocation_endpoint,
      jwks_uri: ctx.body.jwks_uri,
      scopes_supported: [...MODULE_SCOPES, 'offline_access'],
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ctx.body.token_endpoint_auth_methods_supported,
      token_endpoint_auth_signing_alg_values_supported: ctx.body.token_endpoint_auth_signing_alg_values_supported,
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    };
  });

  const report = (error: Error & { code?: unknown }, ctx?: OidcContext) => {
    log.error(`${ctx?.oidc?.route ?? 'request'} failed: ${error?.name ?? 'Error'}${typeof error?.code === 'string' ? ` ${error.code}` : ''}`);
  };
  provider.on('server_error', (ctx, error) => report(error, ctx));
  provider.on('error', report); // without a listener the library prints the stack
  return provider;
}

/**
 * One provider per origin and signing key: a restored database brings its own
 * key, and a changed BASE_URL its own addresses.
 */
export function createProviderCache(options: Options): () => Promise<Provider> {
  let current: { id: string; provider: Promise<Provider> } | null = null;
  return async function currentProvider() {
    const id = `${publicOrigin()} ${signingKey(options.connection()).kid}`;
    if (current?.id !== id) current = { id, provider: buildProvider(options) };
    const entry = current;
    try {
      return await entry.provider;
    } catch (error) {
      if (current === entry) current = null; // tried again by the next request
      throw error;
    }
  };
}
