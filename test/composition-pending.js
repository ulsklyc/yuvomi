/**
 * Test infrastructure: the pages behind the app shell that do not meet the composition contract yet
 * (docs/PAGE-COMPOSITION.md). ONE list for its two readers: test-frontend-audit.js leaves these pages out
 * of its blocks, test-page-frame.js compares it with the pages that are really drawn without a frame -
 * a page added here without need, or one that has moved, goes red there. The list only shrinks.
 */
export const COMPOSITION_PENDING = Object.freeze(['meals', 'settings', 'shopping']);
