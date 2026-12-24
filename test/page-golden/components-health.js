/**
 * Golden master page: the fasting components of the health page (test/test-page-golden.js runs it)
 * Purpose: Phase 4 R3 moves public/components/ to TypeScript and lit-html. The health
 *          master `admin-fasting` drew the running fast of the seed only: the goal
 *          presets, the custom goal, the notifications, the editor with its rating,
 *          the statistics (public/components/health-fasting-insights.ts), a fast
 *          past one day (the day segments of public/components/fasting-dial.ts) and
 *          one past the fourteen days the dial draws (its "+N days" label) stood in no
 *          master. The fasting reads are stubbed with answers the routes
 *          gave (test/fixtures/page-golden-stubs/fasting.json), so no row of the seed
 *          changes and the health tile of the overview, whose masters must not move,
 *          keeps its fast. A new page is a new file here plus its masters; see the
 *          head of test/test-page-golden.js.
 */
import { readFileSync } from '../read-source.js';


/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 63;

const FASTING = JSON.parse(readFileSync(new URL('../fixtures/page-golden-stubs/fasting.json', import.meta.url), 'utf8'));
/**
 * The page reads all areas from one request on entry (#2360), which would answer with the fast of
 * the seed. Without a key it asks the area route, and that one is stubbed here.
 * @type {[string, string, unknown, number]}
 */
const NO_SUMMARY = ['GET', '/api/v1/health/summary', { data: {} }, 200];
/** Three completed fasts, none running: goal presets, statistics and history. @type {Array<[string, string, unknown, number]>} */
const HISTORY = [
  NO_SUMMARY,
  ['GET', '/api/v1/health/fasting/state', FASTING.history.state, 200],
  ['GET', '/api/v1/health/fasting/stats', FASTING.history.stats, 200],
];
/** A fast running for 30 hours towards 36. @type {Array<[string, string, unknown, number]>} */
const LONG = [NO_SUMMARY, ['GET', '/api/v1/health/fasting/state', FASTING.long.state, 200]];
/**
 * The same fast started 16 days and 4 hours before the frozen clock, without a goal: the dial
 * draws fourteen days and names the two completed days beyond them (`additionalDays` in
 * public/utils/health-fasting.ts). Only the start and the goal of the captured row differ.
 * @type {Array<[string, string, unknown, number]>}
 */
const WEEKS = [NO_SUMMARY, ['GET', '/api/v1/health/fasting/state', {
  data: {
    ...FASTING.long.state.data,
    active: { ...FASTING.long.state.data.active, start_at: '2026-02-23T05:30:00.000Z', goal_minutes: null },
  },
}, 200]];
const FASTING_TAB = '[data-md-id="fasting"]';

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/health/index.js',
  style: '/styles/health.css',
  navModule: 'health',
  states: {
    // The width state every page draws, here the fasting history on the tablet.
    'admin-tablet': { role: 'admin', device: 'tablet', stubs: HISTORY, actions: [FASTING_TAB] },
    'admin-fasting-history': { role: 'admin', stubs: HISTORY, actions: [FASTING_TAB] },
    'admin-fasting-edit-record': { role: 'admin', stubs: HISTORY, actions: [FASTING_TAB, '[data-fast-edit="1"]'] },
    'admin-fasting-settings': { role: 'admin', actions: [FASTING_TAB, '[data-fasting-settings]'] },
    'admin-fasting-edit-start': { role: 'admin', actions: [FASTING_TAB, '[data-fasting-edit-start]'] },
    'admin-fasting-long': { role: 'admin', stubs: LONG, actions: [FASTING_TAB] },
    'admin-fasting-weeks': { role: 'admin', stubs: WEEKS, actions: [FASTING_TAB] },
  },
};
