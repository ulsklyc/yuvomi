/**
 * Module: one document belongs to one account
 * Purpose: Signing out and in are navigations in the same document, and every page module keeps
 *          what it loaded. When ANOTHER account takes over, the document is given up: the app opens
 *          the destination with a full load, so nothing the first account loaded or still waits for
 *          reaches the second. The same account goes on in the page it has.
 * Dependencies: none. The browser comes from outside, so the test runs without one
 *          (test/test-account-document.js); the app's instance is shell/router/account-document.ts.
 */

/** How long the load waits for the offline cache of the old account to be emptied. */
export const CLEAR_DEADLINE_MS = 2000;

interface AccountDocumentDeps {
  /** Empties what the browser stored of the old account. */
  clear: () => Promise<unknown>;
  /** Takes the page away from the person until the new document stands. */
  lock: () => void;
  /** Opens the address in a new document. */
  open: (path: string) => void;
  deadlineMs?: number;
}

export interface AccountDocument {
  /**
   * The account that is about to take over. `true`: the document is its own (the first account
   * or the same one). `false`: a full load of `path` is on its way, the caller stops here.
   */
  claim: (user: object | null | undefined, path: string) => boolean;
  /** A full load is on its way; nothing may draw or navigate here any more. */
  isLeft: () => boolean;
}

export function createAccountDocument({ clear, lock, open, deadlineMs = CLEAR_DEADLINE_MS }: AccountDocumentDeps): AccountDocument {
  let owner: number | string | null = null;
  let left = false;

  return {
    claim(user, path) {
      if (left) return false;
      const id = (user as { id?: number | string } | null | undefined)?.id ?? null;
      if (id === null) return true;
      if (owner === null) owner = id;
      if (String(owner) === String(id)) return true;
      left = true;
      lock();
      // A cache that hangs or fails must not keep the new account out.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, deadlineMs); });
      const cleared = Promise.resolve().then(clear).catch(() => {});
      void Promise.race([cleared, deadline]).then(() => { clearTimeout(timer); open(path); });
      return false;
    },
    isLeft: () => left,
  };
}
