/**
 * Golden master page: the documents page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 5;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/documents/index.js',
  style: '/styles/documents.css',
  states: {
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    'member': { role: 'member' },
    'child': { role: 'child' },
    // Reads, never writes: no folder button, no selection.
    'caregiver': { role: 'caregiver' },
    // No display state: a display has no documents scope (server/display-scopes.js).
    'member-none': { role: 'member_none', rejects: /^ApiError: Du hast keinen Zugriff auf dieses Modul\.$/ },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/documents', { error: 'Internal server error.', code: 500 }, 500]],
      rejects: /^ApiError: Internal server error\.$/,
    },
    // The other views and places (the active list of all folders is the default).
    'admin-grid': { role: 'admin', actions: ['.documents-view-toggle [data-view="grid"]'] },
    'admin-archived': { role: 'admin', actions: ['[data-tab-id="archived"]'] },
    'admin-subfolder': { role: 'admin', actions: ['[data-folder-toggle="1"]', '#documents-folder-browser [data-folder-select="2"]'] },
    'admin-mobile-browser': { role: 'admin', device: 'mobile', actions: ['#documents-folder-toggle'] },
    // The page's own dialogs (plan E3); the documents of the seed below are 21 and 22.
    'admin-new-document': { role: 'admin', actions: ['#fab-new-document'] },
    'admin-new-folder': { role: 'admin', actions: ['#documents-folder-add'] },
    'admin-viewer': { role: 'admin', actions: ['[data-action="view"][data-id="21"]'] },
    // Through the row menu: the viewer's own edit button closes the viewer first, and its
    // closing timer outlasts the settle window.
    'admin-edit': { role: 'admin', actions: ['[data-action="menu"][data-id="21"]', '#documents-context-menu [data-action="edit"]'] },
  },
};

/**
 * A folder with a subfolder and two documents of the admin's own: one in the
 * subfolder, about the member, with a description and a category of its own;
 * one in the parent folder. The folder browser, the breadcrumb, the category
 * and person facets and the edit dialog then draw something filled. Small
 * fixed contents, fixed stamps (no SQLite clock); names without the search
 * token, so the search masters do not see them; no expiry, so the overview
 * countdowns stay as they were.
 * @param {{ db: import('../page-golden-pages.js').Database, ids: Record<string, number> }} options
 */
export function seed({ db, ids }) {
  const admin = ids.admin;
  const stamp = '2026-02-20T10:00:00Z';
  const insertFolder = db.prepare(`
    INSERT INTO family_document_folders (name, parent_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?) RETURNING id
  `);
  const folder = insertFolder.get('golden.folder', null, admin, stamp, stamp).id;
  const subfolder = insertFolder.get('golden.subfolder', folder, admin, stamp, stamp).id;
  const insertDocument = db.prepare(`
    INSERT INTO family_documents (name, description, category, visibility, original_name, mime_type, file_size, content_data,
                                  created_by, created_at, updated_at, folder_id, subject_user_id)
    VALUES (?, ?, ?, 'private', ?, 'text/plain', ?, ?, ?, ?, ?, ?, ?)
  `);
  const content = Buffer.from('golden\n', 'utf8');
  insertDocument.run('golden.policy', 'golden.policy.description', 'insurance', 'golden-policy.txt', content.length, content,
    admin, stamp, stamp, subfolder, ids.member);
  insertDocument.run('golden.receipt', null, 'warranty', 'golden-receipt.txt', content.length, content,
    admin, stamp, stamp, folder, null);
}
