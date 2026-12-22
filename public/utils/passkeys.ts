/** Browser WebAuthn API, without a runtime frontend dependency. */
import { t } from '/i18n.js';

type CredentialDescriptorJSON = { id: string; type: PublicKeyCredentialType; transports?: AuthenticatorTransport[] };
type CreatePasskeyOptions = Omit<PublicKeyCredentialCreationOptions, 'challenge' | 'user' | 'excludeCredentials'> & {
  challenge: string;
  user: Omit<PublicKeyCredentialUserEntity, 'id'> & { id: string };
  excludeCredentials?: CredentialDescriptorJSON[];
};
type UsePasskeyOptions = Omit<PublicKeyCredentialRequestOptions, 'challenge' | 'allowCredentials'> & {
  challenge: string;
  allowCredentials?: CredentialDescriptorJSON[];
};
type PasskeyErrorLike = { name?: string; status?: number; data?: { reason?: string } } | null;

export function passkeysSupported(): boolean {
  return window.isSecureContext && typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials;
}
/** @param value */
export function decodeBase64url(value: string): Uint8Array<ArrayBuffer> {
  const normal = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(normal + '='.repeat((4 - normal.length % 4) % 4)), c => c.charCodeAt(0));
}
/** @param value */
export function encodeBase64url(value: ArrayBuffer | Uint8Array<ArrayBuffer>): string {
  return btoa(Array.from(new Uint8Array(value), byte => String.fromCharCode(byte)).join(''))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
/** @param result */
function serialize(result: Credential | null) {
  if (!result) throw new Error(t('passkeys.cancelled'));
  const credential = result as PublicKeyCredential;
  const source = credential.response as AuthenticatorAttestationResponse | AuthenticatorAssertionResponse;
  const response: Record<string, string | string[]> = {};
  response.clientDataJSON = encodeBase64url(source.clientDataJSON);
  if ('attestationObject' in source) {
    response.attestationObject = encodeBase64url(source.attestationObject);
    if (source.getTransports) response.transports = source.getTransports();
  } else {
    response.authenticatorData = encodeBase64url(source.authenticatorData);
    response.signature = encodeBase64url(source.signature);
    if (source.userHandle != null) response.userHandle = encodeBase64url(source.userHandle);
  }
  return { id: credential.id, rawId: encodeBase64url(credential.rawId), type: credential.type,
    response, clientExtensionResults: credential.getClientExtensionResults() };
}
/** @param options */
export async function createPasskey(options: CreatePasskeyOptions) {
  const publicKey = { ...options, challenge: decodeBase64url(options.challenge),
    user: { ...options.user, id: decodeBase64url(options.user.id) },
    excludeCredentials: (options.excludeCredentials ?? []).map(c => ({ ...c, id: decodeBase64url(c.id) })) };
  return serialize(await navigator.credentials.create({ publicKey }));
}
/** @param options */
export async function usePasskey(options: UsePasskeyOptions) {
  const publicKey = { ...options, challenge: decodeBase64url(options.challenge),
    allowCredentials: (options.allowCredentials ?? []).map(c => ({ ...c, id: decodeBase64url(c.id) })) };
  return serialize(await navigator.credentials.get({ publicKey }));
}
/** @param value */
export function passkeyErrorText(value: unknown): string {
  const error = value as PasskeyErrorLike;
  if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return t('passkeys.cancelled');
  if (error?.name === 'InvalidStateError') return t('passkeys.alreadyRegistered');
  if (error?.data?.reason === 'passkey_reauth_required') return t('passkeys.reauthenticate');
  if (error?.data?.reason === 'passkey_policy') return t('passkeys.policy');
  if (error?.status === 429) return t('passkeys.tooManyAttempts');
  return t('passkeys.failed');
}
