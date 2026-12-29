/**
 * The part of `oidc-provider` that server/oauth/ uses (#4175). The package
 * ships no types.
 */
declare module 'oidc-provider' {
  import type { IncomingMessage, ServerResponse } from 'node:http';

  export interface OidcClient {
    clientId: string;
    clientName?: string;
    clientSecret?: string;
    clientAuthMethod: string;
    redirectUris: string[];
    /** Set by the library on an app that identifies itself with a document. */
    clientIdMetadataDocument?: boolean;
    grantTypeAllowed(type: string): boolean;
    compareClientSecret(actual: string): boolean | Promise<boolean>;
  }

  export interface OidcGrant {
    exp: number;
    addOIDCScope(scope: string): void;
    addResourceScope(resource: string, scope: string): void;
    save(): Promise<string>;
  }

  export interface OidcInteraction {
    uid: string;
    exp: number;
    params: Record<string, unknown>;
    prompt: { details?: { app?: { name: string; host: string | null } } };
    result?: { error?: string; consent?: { grantId?: string } };
    consumed?: number;
  }

  export interface OidcContext {
    path: string;
    type: string;
    status: number;
    body: any;
    req: IncomingMessage;
    redirect(address: string): void;
    remove(header: string): void;
    oidc?: {
      route?: string;
      params?: Record<string, unknown>;
      result?: { consent?: { grantId?: string } };
      entities: { Grant?: OidcGrant; Interaction?: OidcInteraction };
      client?: OidcClient;
    };
  }

  interface Listeners {
    server_error: (ctx: OidcContext, error: Error & { code?: unknown }) => void;
    'authorization.error': (ctx: OidcContext, error: Error) => void;
    error: (error: Error & { code?: unknown }, ctx?: OidcContext) => void;
  }

  export class Provider {
    constructor(issuer: string, configuration: Record<string, unknown>);
    readonly issuer: string;
    proxy: boolean;
    Client: { prototype: OidcClient; find(id: string): Promise<OidcClient | undefined> };
    Grant: { new(properties: { accountId: string; clientId: string }): OidcGrant; find(id: string): Promise<OidcGrant | undefined> };
    AuthorizationCode: { prototype: { consume(): Promise<void> } };
    RefreshToken: { prototype: { consume(): Promise<void> } };
    use(middleware: (ctx: OidcContext, next: () => Promise<void>) => Promise<void>): this;
    on<Name extends keyof Listeners>(name: Name, listener: Listeners[Name]): this;
    callback(): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
    interactionDetails(req: IncomingMessage, res: ServerResponse): Promise<OidcInteraction>;
  }

  export const errors: {
    InvalidClient: new (description?: string) => Error;
    InvalidClientAuth: new (detail?: string) => Error;
    InvalidGrant: new (detail?: string) => Error;
    InvalidTarget: new (detail?: string) => Error;
    SessionNotFound: new (description?: string) => Error;
  };

  export const interactionPolicy: {
    Check: new (
      reason: string,
      description: string,
      check: (ctx: OidcContext) => boolean,
    ) => unknown;
    Prompt: new (
      options: { name: string; requestable: boolean },
      details: (ctx: OidcContext) => Record<string, unknown>,
      ...checks: unknown[]
    ) => unknown;
  };

  export default Provider;
}
