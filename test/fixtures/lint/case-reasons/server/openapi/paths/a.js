// CASE-REASONS fixture (F16): every line marked `reasons-N` must be reported once, every other
// line must stay silent. withCaseReasons() lives in server/openapi/helpers.js.
import { withCaseReasons } from '../helpers.js';
import { withCaseReasons as other } from './b.js'; // reasons-1

function withCaseReasons2() { return 1; }
export const paths = [withCaseReasons, other, withCaseReasons2];
