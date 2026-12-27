/**
 * The modules public/router.ts imports for their side effect alone, at its
 * top: they register a custom element every page may draw without importing
 * it. Today `<yuvomi-datepicker>`; without it every date field of a master
 * was an empty element whose `.value` read undefined, and the meal-plan
 * import never asked for its preview (#3286). A new `import '/...'` at the
 * top of the router belongs here as well.
 */
export const ROUTER_COMPONENTS = ['/components/datepicker/index.js'];
