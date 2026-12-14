// A copy of the helper in a path module.
export function withCaseReasons() { return 1; } // reasons-2
export const alsoCopy = { withCaseReasons: 1 };
const withCaseReasons3 = 1;
export const x = withCaseReasons3;
export const withCaseReasonsCopy = 1;
const { withCaseReasons: renamed } = { withCaseReasons: 1 };
export const y = renamed;
