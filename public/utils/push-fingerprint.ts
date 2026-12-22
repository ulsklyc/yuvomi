/**
 * Requests that may change a sign-in method and therefore send the push notice
 * to the account's devices (server/services/sign-in-changes.js). api.js adds
 * this device's fingerprint to them, so the device that made the change does
 * not receive its own notice. Every server route that reads
 * `X-Push-Subscription-Fingerprint` needs its path here (test:push holds it).
 */
export const SIGN_IN_CHANGE_PATH = /^\/auth\/(?:me\/password|reset-password|users\/\d+(?:\/devices\/sign-out)?|2fa\/(?:enable|disable|recovery-codes)|oidc\/link|passkeys\/(?:register\/verify|\d+))$/;

/** Identify the current push subscription without sending its private endpoint. */
export async function currentPushFingerprint(): Promise<string | undefined> {
  if (!globalThis.navigator?.serviceWorker || !globalThis.crypto?.subtle) return undefined;

  let timer: ReturnType<typeof setTimeout> | number | undefined;
  try {
    const lookup = async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      const sub = await registration?.pushManager?.getSubscription();
      if (!sub) return undefined;
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint));
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    };
    // Credential changes must still work when the service worker is suspended.
    return await Promise.race([lookup(), new Promise<string | undefined>(resolve => { timer = setTimeout(resolve, 250); })]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
