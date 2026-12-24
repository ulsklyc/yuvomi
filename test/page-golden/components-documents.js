/**
 * Golden master page: the Paperless folders of the documents page (test/test-page-golden.js runs it)
 * Purpose: Phase 4 R3 moves public/components/ to TypeScript and lit-html.
 *          public/components/paperless-folders.ts and paperless-tags.ts stood in no
 *          master: the documents page draws them only with a Paperless account. The
 *          reads are stubbed (test/fixtures/page-golden-stubs/paperless.json says from
 *          which routes the shapes come); no row of the seed changes. A new page is a
 *          new file here plus its masters; see the head of test/test-page-golden.js.
 */
import { readFileSync } from '../read-source.js';


/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 64;

const PL = JSON.parse(readFileSync(new URL('../fixtures/page-golden-stubs/paperless.json', import.meta.url), 'utf8'));
const ROOT = '/api/v1/documents/dms/paperless';
/** @type {Array<[string, string, unknown, number]>} */
const PAPERLESS = [
  ['GET', '/api/v1/documents/meta/options', PL.meta, 200],
  ['GET', `${ROOT}/folders`, PL.folders, 200],
  ['GET', `${ROOT}/folders/1/documents`, PL.documents, 200],
  ['GET', `${ROOT}/folders/1/documents/101/tags`, PL.documentTags, 200],
  ['GET', `${ROOT}/tags`, PL.tagCatalogue, 200],
  ['GET', `${ROOT}/filter-tags`, PL.filterTags, 200],
  ['GET', `${ROOT}/saved-views`, PL.savedViews, 200],
];
const FOLDER = '[data-pl-folder="1"]';

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/documents/index.js',
  style: '/styles/documents.css',
  navModule: 'documents',
  states: {
    // The width state every page draws, here with the Paperless folder open on the tablet.
    'admin-tablet': { role: 'admin', device: 'tablet', stubs: PAPERLESS, actions: [FOLDER] },
    'admin-paperless': { role: 'admin', stubs: PAPERLESS },
    'admin-paperless-folder': { role: 'admin', stubs: PAPERLESS, actions: [FOLDER] },
    'admin-paperless-tags': { role: 'admin', stubs: PAPERLESS, actions: [FOLDER, '[data-pl-tags="101"]'] },
    // The editor of folder 1, and of a new folder: with its account and saved-view source, and
    // with the tag source (its filter list, the filter-tags read) after a choice in the source select.
    'admin-paperless-editor': { role: 'admin', stubs: PAPERLESS, actions: ['[data-pl-edit="1"]'] },
    'admin-paperless-new': { role: 'admin', stubs: PAPERLESS, actions: ['[data-pl-add]'] },
    'admin-paperless-new-tags': { role: 'admin', stubs: PAPERLESS, actions: ['[data-pl-add]', { select: '#pl-source', value: 'tags' }] },
  },
};
