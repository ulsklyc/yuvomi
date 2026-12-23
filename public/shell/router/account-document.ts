/**
 * Module: the account this document belongs to (utils/account-document.ts), wired to the browser
 * Purpose: navigate() and the offline start ask it before they take an account over.
 * Dependencies: none of the other parts.
 */
import { clearApiCache } from '/sw-register.ts';
import { createAccountDocument } from '/utils/account-document.ts';

export const accountDocument = createAccountDocument({
  clear: () => clearApiCache(),
  lock: () => {
    const app = document.getElementById('app');
    if (!app) return;
    // A page of the old account still stands (start from the offline state): it goes at once, and
    // with it unsaved input, which must not be saved in the name of the new account. Dialogs and
    // menus hang on the body beside #app, and a modal dialog ignores an inert ancestor.
    if (app.querySelector('.nav-bottom')) {
      app.replaceChildren();
      document.body.replaceChildren(app);
    }
    // The sign-in page stays in sight, but takes no second click and no Enter: its own
    // buttons are free again as soon as the server answered.
    app.inert = true;
  },
  open: (path) => {
    // A reload, not location.replace(): the entries behind Back belong to this document as well,
    // and a reload replaces it for all of them. An address that stands already keeps its query.
    if (path !== location.pathname) history.replaceState({ path }, '', path);
    location.reload();
  },
});
