/** Ends the build of the overview early: a phase returns it where render() used to return. */
export const STOP = Symbol('stop');

/**
 * Everything one build of the overview shares between its phases and features: the
 * arguments of render() and the state of the build.
 */
export type OverviewSession = Record<string, any>;
