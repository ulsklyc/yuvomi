/**
 * Module: storage of the OAuth server (#4175)
 * Purpose: the adapter `oidc-provider` keeps its records with, on
 *          `oauth_records`, `oauth_connections` and `oauth_clients`.
 *
 * WHAT IS STORED: the key of a record is the token, code or cookie value
 * itself, so only its SHA-256 is written, and `jti` (the same value again) is
 * taken out of the payload. `returnTo` of a request carries its key as well.
 * The id of a grant stays readable in the payload of its tokens: the library
 * needs it, and no address accepts it.
 *
 * WHAT IS NOT STORED: a session of the library. It would let a second start in
 * the same browser answer for the person before.
 *
 * ONE USE: `consume()` is a conditional UPDATE. Of two exchanges at the same
 * time one hits the row; the other gets `invalid_grant`. The library calls the
 * adapter with `await`, so it reads and writes in two steps - the check has to
 * be in the statement. The methods here are synchronous, like the driver.
 * The same holds for the two other things that count once: a signed assertion
 * is only ever inserted, and an answered request is only picked up by the
 * DELETE that hits its row.
 *
 * ANYBODY CAN WRITE A ROW for a used assertion, with an app description and a
 * key of their own. So it lives `REPLAY_SECONDS` at most and holds nothing the
 * sender chose.
 *
 * A CONNECTION THAT ENDED ends everything below it: codes, tokens and grants
 * are only found and only written while their connection is alive.
 *
 * Dependencies: revoke.ts, lifetimes.ts, db/tx.ts; never server/db.js. The
 * connection is read per call: a restore replaces it.
 */

import { createHash } from 'node:crypto';
import { withTx } from '../db/tx.ts';
import { revokeConnections, type OAuthDatabase } from './revoke.ts';
import { epochSeconds, withinLifetime, REPLAY_SECONDS, UNATTACHED_GRANT_SECONDS } from './lifetimes.ts';

export type Payload = Record<string, unknown>;
type ConnectionRow = { id: number; created_at: string; last_used_at: string | null };
type RecordRow = { payload: string; consumed_at: number | null; expires_at: number };
type ClientRow = {
  client_id: string; name: string; secret_hash: string | null; redirect_uris: string; token_endpoint_auth_method: string;
};

/** Records that exist only below a grant. */
const GRANT_BOUND: ReadonlySet<string> = new Set(['AuthorizationCode', 'AccessToken', 'RefreshToken']);
const STORED: ReadonlySet<string> = new Set([...GRANT_BOUND, 'Grant', 'Interaction', 'ReplayDetection']);

export const hashKey = (value: string): string => createHash('sha256').update(value).digest('hex');

/** The connection of a grant, while it is neither revoked nor over. */
function liveConnection(database: OAuthDatabase, grantHash: string): ConnectionRow | undefined {
  const row = database.prepare(`
    SELECT id, created_at, last_used_at FROM oauth_connections WHERE grant_hash = ? AND revoked_at IS NULL
  `).get(grantHash) as ConnectionRow | undefined;
  return row && withinLifetime(row) ? row : undefined;
}

/** A client an administrator registered, in the words of the library. The secret is its hash. */
function clientMetadata(database: OAuthDatabase, clientId: string): Payload | undefined {
  const row = database.prepare(`
    SELECT client_id, name, secret_hash, redirect_uris, token_endpoint_auth_method
      FROM oauth_clients WHERE client_id = ? AND revoked_at IS NULL
  `).get(clientId) as ClientRow | undefined;
  if (!row) return undefined;
  return {
    client_id: row.client_id,
    client_name: row.name,
    ...(row.secret_hash === null ? {} : { client_secret: row.secret_hash }),
    redirect_uris: JSON.parse(row.redirect_uris),
    token_endpoint_auth_method: row.token_endpoint_auth_method,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };
}

/**
 * @param connection the open database, read per call
 * @param refused builds the error for a record of this kind that no longer works
 */
export function createAdapter(connection: () => OAuthDatabase, refused: (kind: string) => Error) {
  return class Adapter {
    kind: string;

    constructor(kind: string) {
      this.kind = kind;
    }

    upsert(id: string, payload: Payload, expiresIn: number): void {
      if (!STORED.has(this.kind)) return;
      const database = connection();
      if (this.kind === 'ReplayDetection') {
        const { jti: _id, iss: _sender, ...times } = payload;
        const added = database.prepare(`
          INSERT INTO oauth_records (kind, id_hash, payload, expires_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(kind, id_hash) DO NOTHING
        `).run(this.kind, hashKey(id), JSON.stringify(times), epochSeconds() + Math.min(expiresIn, REPLAY_SECONDS)) as { changes: number | bigint };
        if (Number(added.changes) !== 1) throw refused(this.kind);
        return;
      }
      const { jti: _key, returnTo: _address, ...rest } = payload;
      const grantHash = this.kind === 'Grant' ? hashKey(id)
        : typeof payload.grantId === 'string' ? hashKey(payload.grantId) : null;
      withTx(database, () => {
        const parent = grantHash === null ? undefined : liveConnection(database, grantHash);
        if (GRANT_BOUND.has(this.kind) && !parent) throw refused(this.kind);
        const ttl = this.kind === 'Grant' && !parent ? UNATTACHED_GRANT_SECONDS : expiresIn;
        database.prepare(`
          INSERT INTO oauth_records (kind, id_hash, payload, grant_hash, connection_id, expires_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(kind, id_hash) DO UPDATE SET payload = excluded.payload, expires_at = excluded.expires_at
        `).run(this.kind, hashKey(id), JSON.stringify(rest), grantHash, parent?.id ?? null, epochSeconds() + ttl);
        // A new access token is a use of the connection: the exchange and every refresh.
        if (this.kind === 'AccessToken' && parent) {
          database.prepare('UPDATE oauth_connections SET last_used_at = ? WHERE id = ?')
            .run(new Date().toISOString(), parent.id);
        }
      });
    }

    find(id: string): Payload | undefined {
      const database = connection();
      if (this.kind === 'Client') return clientMetadata(database, id);
      if (!STORED.has(this.kind)) return undefined;
      const row = database.prepare('SELECT payload, consumed_at, expires_at FROM oauth_records WHERE kind = ? AND id_hash = ?')
        .get(this.kind, hashKey(id)) as RecordRow | undefined;
      if (!row) return undefined;
      // The library allows some seconds of clock difference, which is meant for signed
      // tokens of others. The clock here is one and the same.
      if (this.kind === 'AccessToken' && row.expires_at <= epochSeconds()) return undefined;
      const payload = JSON.parse(row.payload) as Payload;
      const grantId = this.kind === 'Grant' ? id : payload.grantId;
      if (this.kind === 'Grant' || GRANT_BOUND.has(this.kind)) {
        if (typeof grantId !== 'string' || !liveConnection(database, hashKey(grantId))) return undefined;
      }
      return { ...payload, jti: id, ...(row.consumed_at === null ? {} : { consumed: row.consumed_at }) };
    }

    consume(id: string): void {
      const hit = connection().prepare(`
        UPDATE oauth_records SET consumed_at = ? WHERE kind = ? AND id_hash = ? AND consumed_at IS NULL
      `).run(epochSeconds(), this.kind, hashKey(id)) as { changes: number | bigint };
      if (Number(hit.changes) !== 1) throw refused(this.kind);
    }

    destroy(id: string): void {
      if (this.kind === 'Grant') {
        revokeConnections(connection(), { grantHash: hashKey(id) });
        return;
      }
      const hit = connection().prepare('DELETE FROM oauth_records WHERE kind = ? AND id_hash = ?')
        .run(this.kind, hashKey(id)) as { changes: number | bigint };
      if (this.kind === 'Interaction' && Number(hit.changes) !== 1) throw refused(this.kind);
    }

    revokeByGrantId(grantId: string): void {
      connection().prepare('DELETE FROM oauth_records WHERE kind = ? AND grant_hash = ?').run(this.kind, hashKey(grantId));
    }

    findByUid(): undefined {
      return undefined;
    }

    findByUserCode(): undefined {
      return undefined;
    }
  };
}
