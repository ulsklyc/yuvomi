/**
 * Module: test support - typed parts that take the fakes of a suite
 * Purpose: A Node suite hands a component an object with the two methods the case needs, not a
 *          DOM node. takesFakes() keeps what the functions of a module return and leaves open what
 *          they take, so a fake needs no cast at each call; the number of arguments still counts.
 *          A generic function gives back unknown. At run time it is the module itself.
 */

/**
 * @template T
 * @typedef {{ [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: { [I in keyof A]: unknown }) => R : T[K] extends object ? TakesFakes<T[K]> : T[K] }} TakesFakes
 */

/**
 * @template T
 * @param {T} real
 * @returns {TakesFakes<T>}
 */
export const takesFakes = (real) => /** @type {TakesFakes<T>} */ (/** @type {unknown} */ (real));
