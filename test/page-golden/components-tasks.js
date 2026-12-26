/**
 * Golden master page: the shared components the tasks page opens (test/test-page-golden.js runs it)
 * Purpose: Phase 4 R3 moves public/components/ to TypeScript and lit-html. Before
 *          that, every component state a page can reach without rows of its own
 *          stands here, drawn through its real caller: the tag manager and the
 *          category manager of the tasks page (no page master opened them), the
 *          document picker of the task form with a chosen document as a chip
 *          (the masters held only the empty field), and the task detail as the
 *          phone sheet (the masters held only the desktop pane), and the detail of a
 *          task with comments, documents, a checklist and a series history (stubbed
 *          reads, see RICH). It reads no rows of its own, so no master of another page
 *          moves. A new page is a new
 *          file here plus its masters; see the head of test/test-page-golden.js.
 */
import { readFileSync } from '../read-source.js';


/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 59;

/** The task form with its advanced part open (the document field sits there). */
const TASK_FORM_MORE = ['#fab-new-task', '#task-form .form-advanced__summary'];

/**
 * Task 26 of the seed as the routes answer it once it is a weekly series with a checklist in
 * its note, two tags, two linked documents, two comments (the member's, edited, and the admin's
 * own) and two completions (test/fixtures/page-golden-stubs/task-rich.json says how it was
 * captured). Stubbed for the states that open it, so no row of the seed changes and no master
 * of another page moves (a linked document is counted on the task card).
 */
const RICH = JSON.parse(readFileSync(new URL('../fixtures/page-golden-stubs/task-rich.json', import.meta.url), 'utf8'));
/** @type {Array<[string, string, unknown, number]>} */
const RICH_STUBS = [
  ['GET', '/api/v1/tasks/26', RICH.task, 200],
  ['GET', '/api/v1/tasks/26/comments', RICH.comments, 200],
  ['GET', '/api/v1/tasks/26/completions', RICH.completions, 200],
];
const OPEN_26 = '[data-action="open-task"][data-id="26"]';

/**
 * The tag manager lists the tags of the visible tasks with their count (GET /tasks/tags). The
 * seed tags no task, so without this the manager drew only its empty line and no row of it
 * stood in a master. The answer the route gave for the two tags of RICH with different counts
 * (test/fixtures/page-golden-stubs/task-tags.json; test/test-task-tags.js holds it against the
 * route): the rows, their counts and the order.
 */
const TAGS = JSON.parse(readFileSync(new URL('../fixtures/page-golden-stubs/task-tags.json', import.meta.url), 'utf8'));
/** @type {Array<[string, string, unknown, number]>} */
const TAG_STUBS = [['GET', '/api/v1/tasks/tags', TAGS.tags, 200]];
const MANAGE_TAGS = '.popover-menu__item[data-action="manage-tags"]';

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/tasks/index.js',
  style: '/styles/tasks.css',
  navModule: 'tasks',
  states: {
    // The width state every page draws, here with the tag manager open on the tablet.
    'admin-tablet': { role: 'admin', device: 'tablet', stubs: TAG_STUBS, actions: [MANAGE_TAGS] },
    'admin-tag-manager': { role: 'admin', stubs: TAG_STUBS, actions: [MANAGE_TAGS] },
    'admin-category-manager': { role: 'admin', actions: ['.popover-menu__item[data-action="manage-categories"]'] },
    'admin-attach-picker': { role: 'admin', actions: [...TASK_FORM_MORE, '[data-doc-attach-pick]'] },
    'admin-attach-chip': {
      role: 'admin',
      actions: [...TASK_FORM_MORE, '[data-doc-attach-pick]', '.doc-attach-picker__item input', '[data-picker-confirm]'],
    },
    'admin-mobile-detail': { role: 'admin', device: 'mobile', actions: [OPEN_26] },
    // The detail with everything it can hold: checklist note, tags, documents, comments, series history.
    'admin-rich-detail': { role: 'admin', stubs: RICH_STUBS, actions: [OPEN_26] },
    'admin-rich-comment-edit': {
      role: 'admin',
      stubs: RICH_STUBS,
      actions: [OPEN_26, '.task-comments__list .task-comment:last-child .task-comment__actions > :first-child'],
    },
    'admin-mobile-rich-detail': { role: 'admin', device: 'mobile', stubs: RICH_STUBS, actions: [OPEN_26] },
  },
};
