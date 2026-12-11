/**
 * Modul: Waste collection page (#1063 Phase 2)
 * Zweck: pure UI-logic exported from public/pages/waste.js via __test - the
 *        deep-link contract (?type=<id>&date=<YYYY-MM-DD>), the schedule
 *        origin lookup that backs move/skip/restore, and the recurrence
 *        summary / provenance badge text that make overlapping origins
 *        (invariant #3/#4) visible in the UI. Uses the shared minimal DOM
 *        stub + browser-path loader (same pattern as test-shopping-ux.js);
 *        the loader's /i18n.js stub echoes t('key', params) as
 *        "key" + JSON.stringify(params), so assertions check against that
 *        predictable shape rather than real translated text. Full modal
 *        open/save/dirty-close flows are covered by manual browser testing
 *        instead of here, since modal.js's dirty-close machinery is generic,
 *        shared, and already covered by its own tests - this repo has no
 *        jsdom dependency, and open/save/dirty-close flows need a real DOM.
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-waste-ui.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageSource } from './page-files.js';
import { markupOf, mountedMarkup } from './lit-markup.js';
import { eachRule } from './css-rules.js';

global.HTMLElement = class HTMLElement {};
global.customElements = { define() {}, get() { return undefined; } };
global.window = { matchMedia: () => ({ matches: false }), addEventListener() {}, yuvomi: {} };
global.document = {
  getElementById: () => null,
  createElement: () => Object.assign(new global.HTMLElement(), {
    style: {}, setAttribute() {}, appendChild() {}, addEventListener() {},
    classList: { add() {}, remove() {}, toggle() {} },
  }),
  addEventListener() {},
  documentElement: { lang: 'de' },
};

// The test hooks take partial rows on purpose, as they did when the page was untyped JS; the parts themselves are typed.
const { __test } = /** @type {{ __test: any }} */ (await import('../public/pages/waste/index.ts'));
const {
  findScheduleOrigin, parseDeepLinkParams, deepLinkSelectors, recurrenceSummary,
  defaultLabelSelection, unresolvedBlockingDiagnostics, buildMappingDecisions, sourceHealthBadgeInfo,
  mappingTypesChanged,
  splitUpcomingByType, deepLinkNeedsExpand, nearestOrdinalAnchorDateKey,
  TYPE_PRESETS, WASTE_TYPE_COLORS,
  isOnboarding, sectionVisibility, fabIntent,
} = __test;
// Die Renderer geben seit dem lit-Umbau Vorlagen zurueck; die Zusicherungen lesen ihr Markup.
const rendered = (/** @type {(...args: any[]) => unknown} */ fn) => (/** @type {any[]} */ ...args) => markupOf(fn(...args));
const originBadges = rendered(__test.originBadges);
const labelTypeChipsHtml = rendered(__test.labelTypeChipsHtml);
const importLabelRowHtml = rendered(__test.importLabelRowHtml);
const sourceMappingRowHtml = rendered(__test.sourceMappingRowHtml);
const typeCardHtml = rendered(__test.typeCardHtml);
const scheduleRowHtml = rendered(__test.scheduleRowHtml);
const sourceRowHtml = rendered(__test.sourceRowHtml);
const onboardingHtml = rendered(__test.onboardingHtml);

/**
 * Ob ein Tag im Markup alle genannten Attribute traegt, in beliebiger Reihenfolge:
 * lit-html setzt gebundene Attribute hinter die statischen. Ein leerer String
 * steht fuer ein nacktes Attribut, ein RegExp prueft den Wert.
 * @param {string} markup
 * @param {Record<string, string | RegExp>} attrs
 * @param {string} [tag]
 */
function tagWith(markup, attrs, tag = '[a-z][\\w-]*') {
  for (const [, inner] of markup.matchAll(new RegExp(`<(?:${tag})\\b([^>]*)>`, 'g'))) {
    const found = new Map([...inner.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(([, name, value = '']) => [name, value]));
    const all = Object.entries(attrs).every(([name, want]) => found.has(name)
      && (want instanceof RegExp ? want.test(/** @type {string} */ (found.get(name))) : found.get(name) === want));
    if (all) return true;
  }
  return false;
}

// Quelltext-Schnappschuss fuer die Zusicherungen weiter unten. Er steht VOR dem
// ersten test(): unter Node 22 beginnen registrierte Tests schon beim naechsten
// Top-Level-await zu laufen, und ein spaeter definiertes const liegt dann noch in
// der temporal dead zone (ReferenceError, nur in der 22er-CI).
const WASTE_SRC = pageSource('waste');
// Fuer die "das gibt es nicht mehr"-Zusagen: die Begruendungen im Quelltext
// NENNEN die abgeschafften Dinge ausdruecklich (`toolbar-new-btn`,
// `<input type="color">`), damit der naechste Leser weiss, warum sie fehlen.
// Ohne diesen Schnitt wuerde ausgerechnet die Erklaerung den Test ausloesen.
const WASTE_CODE = WASTE_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// -------------------------------------------------------------------------
// findScheduleOrigin - backs move/skip/restore
// -------------------------------------------------------------------------

test('findScheduleOrigin: returns the schedule id and original date for a schedule-origin occurrence', () => {
  const occurrences = [{
    key: '1:2026-01-05', date_key: '2026-01-05',
    origins: [{ kind: 'schedule', schedule_id: 10, original_date: null, moved: false }],
  }];
  const found = findScheduleOrigin('1:2026-01-05', occurrences);
  assert.equal(found.scheduleId, 10);
  assert.equal(found.originalDate, '2026-01-05', 'falls back to the occurrence date when original_date is null (unmoved)');
});

test('findScheduleOrigin: uses the recorded original_date for a moved occurrence', () => {
  const occurrences = [{
    key: '1:2026-01-14', date_key: '2026-01-14',
    origins: [{ kind: 'schedule', schedule_id: 10, original_date: '2026-01-12', moved: true }],
  }];
  const found = findScheduleOrigin('1:2026-01-14', occurrences);
  assert.equal(found.originalDate, '2026-01-12');
});

test('findScheduleOrigin: returns null for a one-off-only occurrence (nothing to move/skip)', () => {
  const occurrences = [{
    key: '1:2026-01-12', date_key: '2026-01-12',
    origins: [{ kind: 'one_off', one_off_id: 5, original_date: null, moved: false }],
  }];
  assert.equal(findScheduleOrigin('1:2026-01-12', occurrences), null);
});

test('findScheduleOrigin: returns null for an unknown key', () => {
  assert.equal(findScheduleOrigin('missing', []), null);
});

// -------------------------------------------------------------------------
// Deep-link contract: ?type=<id>&date=<YYYY-MM-DD>
// -------------------------------------------------------------------------

test('parseDeepLinkParams: reads a well-formed type + date', () => {
  assert.deepEqual(parseDeepLinkParams('?type=7&date=2026-03-01'), { typeId: 7, date: '2026-03-01' });
});

test('parseDeepLinkParams: type alone (no date) is valid', () => {
  assert.deepEqual(parseDeepLinkParams('?type=7'), { typeId: 7, date: null });
});

test('parseDeepLinkParams: no type at all yields typeId: null regardless of date', () => {
  assert.deepEqual(parseDeepLinkParams('?date=2026-03-01'), { typeId: null, date: '2026-03-01' });
  assert.deepEqual(parseDeepLinkParams(''), { typeId: null, date: null });
});

test('parseDeepLinkParams: rejects a malformed date instead of passing it through unescaped', () => {
  assert.deepEqual(parseDeepLinkParams('?type=7&date=not-a-date'), { typeId: 7, date: null });
  assert.deepEqual(parseDeepLinkParams('?type=7&date=2026-3-1'), { typeId: 7, date: null });
});

test('parseDeepLinkParams: rejects a non-positive or non-numeric type', () => {
  assert.deepEqual(parseDeepLinkParams('?type=0'), { typeId: null, date: null });
  assert.deepEqual(parseDeepLinkParams('?type=-1'), { typeId: null, date: null });
  assert.deepEqual(parseDeepLinkParams('?type=abc'), { typeId: null, date: null });
});

test('deepLinkSelectors: null when there is no type to link to', () => {
  assert.equal(deepLinkSelectors({ typeId: null, date: null }), null);
});

test('deepLinkSelectors: a type + date targets the occurrence row, with a card fallback', () => {
  const selectors = deepLinkSelectors({ typeId: 7, date: '2026-03-01' });
  assert.equal(selectors.rowSelector, '.waste-occurrence-row[data-type-id="7"][data-date="2026-03-01"]');
  assert.equal(selectors.cardSelector, '.waste-type-card[data-type-id="7"]');
});

test('deepLinkSelectors: a type alone has no row selector, only the card fallback', () => {
  const selectors = deepLinkSelectors({ typeId: 7, date: null });
  assert.equal(selectors.rowSelector, null);
  assert.equal(selectors.cardSelector, '.waste-type-card[data-type-id="7"]');
});

// -------------------------------------------------------------------------
// splitUpcomingByType / deepLinkNeedsExpand - the collapsed "rest" section
// -------------------------------------------------------------------------

function occ(typeId, dateKey) {
  return { key: `${typeId}:${dateKey}`, date_key: dateKey, type_id: typeId };
}

test('splitUpcomingByType: one primary row per type (its earliest, since occurrences arrive date-sorted), everything else in rest', () => {
  const occurrences = [
    occ(1, '2026-01-05'), occ(2, '2026-01-06'), occ(1, '2026-01-12'), occ(1, '2026-01-19'), occ(2, '2026-01-13'),
  ];
  const { primary, rest } = splitUpcomingByType(occurrences);
  assert.deepEqual(primary.map((/** @type {{ key: string }} */ o) => o.key), ['1:2026-01-05', '2:2026-01-06'], 'the first occurrence encountered per type is primary');
  assert.deepEqual(rest.map((/** @type {{ key: string }} */ o) => o.key), ['1:2026-01-12', '1:2026-01-19', '2:2026-01-13']);
});

test('splitUpcomingByType: a single occurrence per type leaves rest empty', () => {
  const { primary, rest } = splitUpcomingByType([occ(1, '2026-01-05'), occ(2, '2026-01-06')]);
  assert.equal(primary.length, 2);
  assert.equal(rest.length, 0);
});

test('deepLinkNeedsExpand: false without a type/date, or when the target is a type\'s own primary row', () => {
  const occurrences = [occ(1, '2026-01-05'), occ(1, '2026-01-12')];
  assert.equal(deepLinkNeedsExpand(occurrences, { typeId: null, date: null }), false);
  assert.equal(deepLinkNeedsExpand(occurrences, { typeId: 1, date: null }), false);
  assert.equal(deepLinkNeedsExpand(occurrences, { typeId: 1, date: '2026-01-05' }), false, 'the primary row is already visible without expanding');
});

test('deepLinkNeedsExpand: true when the target date only exists in the collapsed rest section', () => {
  const occurrences = [occ(1, '2026-01-05'), occ(1, '2026-01-12')];
  assert.equal(deepLinkNeedsExpand(occurrences, { typeId: 1, date: '2026-01-12' }), true);
});

// -------------------------------------------------------------------------
// recurrenceSummary - the text a schedule row actually shows
// -------------------------------------------------------------------------

test('recurrenceSummary: weekly, single interval, joins weekday labels', () => {
  const schedule = { recurrence_kind: 'weekly', weekdays: 'MO,TH', interval: 1 };
  const days = 'waste.weekdayMon, waste.weekdayThu';
  assert.equal(recurrenceSummary(schedule), `waste.summaryWeekly{"days":"${days}"}`);
});

test('recurrenceSummary: weekly with interval > 1 uses the interval-aware key', () => {
  const schedule = { recurrence_kind: 'weekly', weekdays: 'MO', interval: 2 };
  assert.equal(recurrenceSummary(schedule), 'waste.summaryWeeklyInterval{"interval":2,"days":"waste.weekdayMon"}');
});

test('recurrenceSummary: monthly fixed day', () => {
  const schedule = { recurrence_kind: 'monthly_fixed_day', month_day: 15, interval: 1 };
  assert.equal(recurrenceSummary(schedule), 'waste.summaryMonthly{"day":"waste.summaryMonthDayN{\\"day\\":15}"}');
});

test('recurrenceSummary: monthly last-day-of-month uses the dedicated label, not summaryMonthDayN', () => {
  const schedule = { recurrence_kind: 'monthly_fixed_day', month_day: -1, interval: 1 };
  assert.equal(recurrenceSummary(schedule), 'waste.summaryMonthly{"day":"waste.monthDayLastDay"}');
});

test('recurrenceSummary: monthly with interval > 1 uses the interval-aware key', () => {
  const schedule = { recurrence_kind: 'monthly_fixed_day', month_day: 1, interval: 3 };
  assert.equal(recurrenceSummary(schedule), 'waste.summaryMonthlyInterval{"interval":3,"day":"waste.summaryMonthDayN{\\"day\\":1}"}');
});

// -------------------------------------------------------------------------
// originBadges - provenance visibility (invariant #3/#4)
// -------------------------------------------------------------------------

test('originBadges: an unmoved, non-coalesced occurrence shows no badges', () => {
  const occurrence = { moved: false, coalesced: false, origins: [{ kind: 'schedule', moved: false }] };
  assert.equal(originBadges(occurrence), '');
});

test('originBadges: a moved occurrence names its original date', () => {
  const occurrence = {
    moved: true, coalesced: false,
    origins: [{ kind: 'schedule', moved: true, original_date: '2026-01-12' }],
  };
  assert.match(originBadges(occurrence), /waste-badge--moved/);
  assert.match(originBadges(occurrence), /waste\.movedFromBadge/);
});

test('originBadges: a coalesced occurrence names the overlap, so editing one origin never looks like it erased the other', () => {
  const occurrence = {
    moved: false, coalesced: true,
    origins: [{ kind: 'schedule', moved: false }, { kind: 'one_off', moved: false }],
  };
  assert.match(originBadges(occurrence), /waste-badge--coalesced/);
});

test('originBadges: a moved AND coalesced occurrence shows both badges', () => {
  const occurrence = {
    moved: true, coalesced: true,
    origins: [{ kind: 'schedule', moved: true, original_date: '2026-01-12' }, { kind: 'one_off', moved: false }],
  };
  const html = originBadges(occurrence);
  assert.match(html, /waste-badge--moved/);
  assert.match(html, /waste-badge--coalesced/);
});

// -------------------------------------------------------------------------
// Import wizard pure helpers (#1063 Phase 3)
// -------------------------------------------------------------------------

test('defaultLabelSelection: remembered_ignored beats remembered types beats suggested_type_id beats "create new"', () => {
  assert.deepEqual(defaultLabelSelection({ remembered_ignored: true, remembered_type_ids: [5], suggested_type_id: 9 }), { typeIds: [], createNew: false });
  assert.deepEqual(defaultLabelSelection({ remembered_ignored: false, remembered_type_ids: [5, 7], suggested_type_id: 9 }), { typeIds: [5, 7], createNew: false },
    'every remembered type of a label that names two bins (#2273)');
  assert.deepEqual(defaultLabelSelection({ remembered_ignored: false, remembered_type_ids: [], suggested_type_id: 9 }), { typeIds: [9], createNew: false });
  assert.deepEqual(defaultLabelSelection({ remembered_ignored: false, remembered_type_ids: [], suggested_type_id: null }), { typeIds: [], createNew: true });
});

test('unresolvedBlockingDiagnostics: only blocking diagnostics count, and an explicit skip resolves one', () => {
  const diagnostics = [
    { severity: 'info', code: 'cancelled_excluded', event_key: null },
    { severity: 'blocking', code: 'unbounded_recurrence', event_key: 'uid:a' },
    { severity: 'blocking', code: 'unsupported_rdate', event_key: 'uid:b' },
  ];
  assert.equal(unresolvedBlockingDiagnostics(diagnostics, []).length, 2);
  assert.equal(unresolvedBlockingDiagnostics(diagnostics, ['uid:a']).length, 1);
  assert.equal(unresolvedBlockingDiagnostics(diagnostics, ['uid:a', 'uid:b']).length, 0);
});

test('buildMappingDecisions: several types, a new type, both together, or nothing (= ignored) from each row (#2273)', () => {
  const rows = [
    { normalized_label: 'restmüll', typeIds: [5], createNew: false, newTypeName: '' },
    { normalized_label: 'bio, blaue tonne', typeIds: [5, 7, 7], createNew: false, newTypeName: '' },
    { normalized_label: 'papier', typeIds: [], createNew: true, newTypeName: 'Papier' },
    { normalized_label: 'bio, gelb', typeIds: [5], createNew: true, newTypeName: 'Gelb' },
    { normalized_label: 'sperrmüll', typeIds: [], createNew: false, newTypeName: '' },
  ];
  const { mappings, error } = buildMappingDecisions(rows);
  assert.equal(error, undefined);
  assert.deepEqual(mappings, [
    { normalized_label: 'restmüll', type_ids: [5] },
    { normalized_label: 'bio, blaue tonne', type_ids: [5, 7] },
    { normalized_label: 'papier', new_type: { name: 'Papier' } },
    { normalized_label: 'bio, gelb', type_ids: [5], new_type: { name: 'Gelb' } },
    { normalized_label: 'sperrmüll', ignored: true },
  ]);
});

test('buildMappingDecisions: a "create new" decision without a name reports an error instead of committing a blank type', () => {
  const rows = [{ normalized_label: 'papier', typeIds: [], createNew: true, newTypeName: '  ' }];
  const result = buildMappingDecisions(rows);
  assert.equal(result.error, 'missing_new_type_name');
  assert.equal(result.label, 'papier');
});

test('#2273 a label row offers every type as a chip of the canon, pressed as remembered, in a group named by the label', () => {
  __test.setStateForTest({ types: [
    { id: 1, name: 'Bio', icon: 'leaf', color: '#2E7D32', archived: false },
    { id: 2, name: 'Papier', icon: 'newspaper', color: '#1565C0', archived: false },
    { id: 3, name: 'Alt', icon: 'trash-2', color: '#666666', archived: true },
  ] });
  const html = importLabelRowHtml({ normalized_label: 'bio, blaue tonne', original_label: 'Bio, Blaue Tonne', count: 3, remembered_type_ids: [1, 2] }, 0);
  assert.ok(tagWith(html, { role: 'group', 'aria-labelledby': 'wiz-label-0' }));
  assert.match(html, /id="wiz-label-0"/);
  assert.match(html, /class="filter-chip filter-chip--active" data-type-chip="1" aria-pressed="true"/);
  assert.match(html, /class="filter-chip filter-chip--active" data-type-chip="2" aria-pressed="true"/);
  assert.doesNotMatch(html, /data-type-chip="3"/, 'an archived type that is not chosen is no offer');
  assert.ok(tagWith(html, { 'data-new-type-chip': '', 'aria-pressed': 'false' }));
  assert.ok(tagWith(html, { 'data-role': 'label-ignored', hidden: '' }), 'chosen types: no "not imported" line');
  assert.match(html, /data-role="label-new-type-name"[^>]*hidden/);

  const ignored = importLabelRowHtml({ normalized_label: 'info', original_label: 'Info', count: 1, remembered_ignored: true, remembered_type_ids: [] }, 1);
  assert.doesNotMatch(ignored, /aria-pressed="true"/);
  assert.ok(tagWith(ignored, { 'data-role': 'label-ignored' }) && !tagWith(ignored, { 'data-role': 'label-ignored', hidden: '' }), 'nothing chosen: the line says the label is not imported');

  const sheet = sourceMappingRowHtml({ id: 9, original_label: 'Bio, Blaue Tonne', type_ids: [1, 3] });
  assert.match(sheet, /data-type-chip="3" aria-pressed="true"/, 'an archived type stays visible while it is chosen');
  assert.doesNotMatch(sheet, /data-new-type-chip/, 'a source\'s mapping sheet creates no type');
  assert.match(sheet, /aria-labelledby="wsrc-mapping-9"/);
  // The discard guard of a dialog only sees fields: the choice also stands in a hidden one.
  assert.ok(tagWith(sheet, { type: 'hidden', name: 'wsrc-mapping-9-types', 'data-role': 'label-types-value', value: '1,3' }, 'input'));
  assert.ok(tagWith(html, { name: 'wiz-label-0-types', 'data-role': 'label-types-value', value: '1,2' }, 'input'));
});

test('#2273 labelTypesValue: the hidden field changes with every chip, including "new type"', () => {
  assert.equal(__test.labelTypesValue([3, 1], false), '1,3');
  assert.equal(__test.labelTypesValue([], true), 'new');
  assert.equal(__test.labelTypesValue([2], true), '2,new');
  assert.equal(__test.labelTypesValue([], false), '');
});

test('#2273 mappingTypesChanged compares the type set, not its order', () => {
  assert.equal(mappingTypesChanged({ type_ids: [1, 2] }, [2, 1]), false);
  assert.equal(mappingTypesChanged({ type_ids: [1] }, [1, 2]), true);
  assert.equal(mappingTypesChanged({ type_ids: [] }, []), false);
  assert.equal(mappingTypesChanged({ type_ids: [1] }, []), true);
});

test('sourceHealthBadgeInfo: an error takes priority over needs_refresh, and a healthy source shows nothing', () => {
  assert.equal(sourceHealthBadgeInfo({ last_error: 'boom', needs_refresh: true }).code, 'error');
  assert.equal(sourceHealthBadgeInfo({ last_error: null, needs_refresh: true }).code, 'needs-refresh');
  assert.equal(sourceHealthBadgeInfo({ last_error: null, needs_refresh: false }), null);
});

// -------------------------------------------------------------------------
// nearestOrdinalAnchorDateKey - Anker-Vorbelegung fuer Ordinal-Schedules
// (#1063 Phase 9)
// -------------------------------------------------------------------------

// Rechnet komplett auf lokalen Date-Feldern; die Zone darf am Ergebnis nichts
// aendern. Genau diese Achse war der Round-3-Fund (toISOString().slice auf
// einem lokal gebauten Datum kippt westlich von UTC einen Tag) - deshalb
// laeuft jeder Fall einmal westlich, einmal oestlich von UTC und einmal unter
// der CI-Zone selbst, nach dem Muster von test-calendar-timezone-window.js.
function inTimezone(tz, fn) {
  const prev = process.env.TZ;
  process.env.TZ = tz;
  try { fn(); } finally {
    if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
  }
}

test('nearestOrdinalAnchorDateKey: this month\'s occurrence when it is today or later, else next month\'s - in any timezone', () => {
  for (const tz of ['America/Los_Angeles', 'Pacific/Auckland', 'UTC']) {
    inTimezone(tz, () => {
      // 2026-09-13 ist ein Sonntag; der zweite Montag (14.) liegt noch vor uns ...
      assert.equal(nearestOrdinalAnchorDateKey(2, 'MO', '2026-09-13'), '2026-09-14', `zweiter Montag unter ${tz}`);
      // ... der erste Montag (7.) nicht mehr - also der erste Montag des Oktobers.
      assert.equal(nearestOrdinalAnchorDateKey(1, 'MO', '2026-09-13'), '2026-10-05', `erster Montag unter ${tz}`);
      // "Letzter Freitag": Rueckwaertssuche vom Monatsletzten (Mi, 30.09.) aus.
      assert.equal(nearestOrdinalAnchorDateKey(-1, 'FR', '2026-09-13'), '2026-09-25', `letzter Freitag unter ${tz}`);
      // Heute selbst zaehlt ("am oder nach heute"): am 14. bleibt es der 14.
      assert.equal(nearestOrdinalAnchorDateKey(2, 'MO', '2026-09-14'), '2026-09-14', `heutiges Vorkommen unter ${tz}`);
    });
  }
});

// -------------------------------------------------------------------------
// Zeilengrammatik: EIN "..."-Menue statt nackter Icon-Knoepfe (Audit UX,
// 2026-09-12). Die drei Zeilentypen boten ihre Aktionen vorher auf drei
// verschiedene Arten an; die Abholzeile fuehrte als einzige ein Menue. Diese
// Tests halten die Vereinheitlichung fest - inklusive der Bedingung, die am
// Markup selbst nicht mehr sichtbar ist: an den Enden der Liste FEHLT der
// jeweilige Pfeil, statt ausgegraut dazustehen.
// -------------------------------------------------------------------------

const TYPE = { id: 7, name: 'Restmüll', icon: 'trash-2', color: '#64748B', archived: false };

test('typeCardHtml: die drei nackten Icon-Knoepfe sind einem einzigen "..."-Menue gewichen', () => {
  const html = typeCardHtml(TYPE, 1, 3);
  // Genau ein sichtbarer Zeilenknopf, und der oeffnet das Menue.
  assert.equal((html.match(/class="row-action"/g) ?? []).length, 1);
  assert.match(html, /popovertarget="waste-type-menu-7"/);
  assert.ok(tagWith(html, { class: 'popover-menu', id: 'waste-type-menu-7', popover: '', role: 'menu' }, 'div'));
  // Review PR #1146 ("nice to have"): der Knopf muss ein geschlossenes Menue
  // ankuendigen, nicht gar keins - dieselben zwei Attribute, die
  // popoverMenuHtml() fuer sein eigenes Menue setzt.
  assert.ok(tagWith(html, { class: 'row-action', popovertarget: 'waste-type-menu-7', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }));
  // Die Aktionen liegen jetzt als beschriftete Eintraege im Menue, nicht mehr
  // als aria-label an einem Icon.
  for (const action of ['move-type-up', 'move-type-down', 'add-schedule']) {
    assert.match(html, new RegExp(`class="popover-menu__item" data-action="${action}"`), `${action} fehlt im Menue`);
  }
  // Loeschen gibt es auf Zeilenebene weiterhin nicht - das bleibt im Dialog.
  assert.doesNotMatch(html, /popover-menu__item--danger/);
});

test('typeCardHtml: der Datenschluessel jeder Aktion ueberlebt den Umzug ins Menue', () => {
  const html = typeCardHtml(TYPE, 1, 3);
  // Der delegierte Handler liest `dataset.id` bzw. `dataset.typeId` DIREKT am
  // Knoten mit data-action - ein Menueeintrag ohne diese Attribute waere still
  // wirkungslos geworden.
  assert.match(html, /data-action="move-type-up" data-id="7"/);
  assert.match(html, /data-action="add-schedule" data-type-id="7"/);
});

test('typeCardHtml: an den Enden der Liste fehlt der jeweilige Pfeil, statt tot dazustehen', () => {
  const first = typeCardHtml(TYPE, 0, 3);
  assert.doesNotMatch(first, /move-type-up/, 'die erste Abfallart kann nicht weiter nach oben');
  assert.match(first, /move-type-down/);

  const last = typeCardHtml(TYPE, 2, 3);
  assert.match(last, /move-type-up/);
  assert.doesNotMatch(last, /move-type-down/, 'die letzte Abfallart kann nicht weiter nach unten');

  // Und kein `disabled` mehr: der Eintrag ist weg, nicht ausgegraut.
  assert.doesNotMatch(first + last, /\bdisabled\b/);
});

test('typeCardHtml: bei genau einer Abfallart bleibt nur das Anlegen einer Serie uebrig', () => {
  const only = typeCardHtml(TYPE, 0, 1);
  assert.doesNotMatch(only, /move-type-up|move-type-down/, 'Sortieren gibt es bei einer einzigen Art nicht');
  assert.match(only, /data-action="add-schedule"/);
});

// R24 (Critique G2-Entsorgung-P3-2): EINE Ellipse je Karte. Die Terminzeile
// trug ein eigenes "..." mit genau einem Eintrag (Loeschen) unter dem "..."
// ihrer Art. Loeschen steht im Dialog, den die Zeile oeffnet (Fuss, mit Wort).
test('scheduleRowHtml: die Terminzeile oeffnet ihren Dialog und traegt kein eigenes Menue', () => {
  const html = scheduleRowHtml({ id: 42, type_id: 7, active: true, freq: 'weekly', weekday: 1, interval: 1 });
  assert.doesNotMatch(html, /row-action|popover/, 'kein zweites "..." in der Karte');
  assert.doesNotMatch(html, /data-action="delete-schedule"/, 'Loeschen nicht in der Zeile');
  assert.ok(tagWith(html, { 'data-action': 'edit-schedule', 'data-id': '42', role: 'button', tabindex: '0', 'aria-label': /^common\.editNamed/ }),
    'die Zeile ist der Weg in den Dialog, mit Namen');
  assert.match(WASTE_SRC, /\$\{isEdit \? html`<button type="button" class="btn btn--danger-outline" id="wsm-delete">/,
    'Loeschen steht im Fuss des Bearbeiten-Dialogs');
  assert.doesNotMatch(WASTE_SRC, /kind === 'delete-schedule'/, 'kein Handler fuer einen Knopf, den es nicht gibt');
});

test('scheduleRowHtml: eine pausierte Serie traegt ihren eigenen Chip', () => {
  const paused = scheduleRowHtml({ id: 43, type_id: 7, active: false, freq: 'weekly', weekday: 1, interval: 1 });
  assert.match(paused, /class="waste-badge waste-badge--paused"/);
  const active = scheduleRowHtml({ id: 44, type_id: 7, active: true, freq: 'weekly', weekday: 1, interval: 1 });
  assert.doesNotMatch(active, /waste-badge--paused/);
});

test('sourceRowHtml: die wechselnde Zeilenaktion traegt im Menue endlich ihren Satz', () => {
  // Zwei der drei Faelle benutzten dasselbe `refresh-cw`; welcher gemeint war,
  // stand nur im aria-label und war fuer sehende Nutzer unsichtbar.
  const url = sourceRowHtml({ id: 3, kind: 'url', name: 'Stadt', needs_mapping: false });
  assert.match(url, /popovertarget="waste-source-menu-3"/);
  assert.match(url, /data-action="refresh-source" data-id="3"/);
  assert.match(url, /waste\.refreshNowAction/, 'der Eintrag traegt seine eigene Beschriftung');
  assert.ok(tagWith(url, { class: 'row-action', popovertarget: 'waste-source-menu-3', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }));

  const needsMapping = sourceRowHtml({ id: 4, kind: 'url', name: 'Stadt', needs_mapping: true });
  assert.match(needsMapping, /data-action="review-source-mapping" data-id="4"/);

  const file = sourceRowHtml({ id: 5, kind: 'file', name: 'kalender.ics', needs_mapping: false });
  assert.match(file, /data-action="reimport-source" data-id="5"/);

  // Die Loeschung einer Quelle bleibt, wo sie war (Detail-Dialog).
  assert.doesNotMatch(url + file, /delete-source|popover-menu__item--danger/);
});

test('sourceRowHtml: jede Quelle bekommt ihr eigenes Menue', () => {
  const a = sourceRowHtml({ id: 3, kind: 'url', name: 'A', needs_mapping: false });
  const b = sourceRowHtml({ id: 9, kind: 'url', name: 'B', needs_mapping: false });
  assert.match(a, /id="waste-source-menu-3"/);
  assert.match(b, /id="waste-source-menu-9"/);
});

// -------------------------------------------------------------------------
// EINE Zeilengrammatik, auch im Bauplan (Browser-Pruefung, 2026-09-12)
//
// Die "..."-Knoepfe sassen nicht am Zeilenende, sondern klebten am Text: bei
// der Abfallart 372px zu frueh, bei der Serie 197px, bei der Quelle 354px -
// gemessen bei 1280px am gebauten Stand. Ursache war keine fehlende
// Ausrichtungsregel, sondern eine fehlende KLASSE: der Zeilenkoerper trug nur
// `list-row__main--interactive`, und dieser Modifikator traegt ausschliesslich
// die Knopf-Zuruecksetzung. `flex: 1 1 auto` und `min-width: 0` - das, was die
// Textspalte wachsen und die Bedienzone ans Ende ruecken laesst - stehen in
// der BASISKLASSE. Dieselbe Luecke stellte in allen vier Zeilentypen das
// Symbol ueber statt neben den Namen.
//
// Beide Zusagen sind reine Bauplan-Pruefungen: die Ausrichtung selbst
// entsteht im Browser. Aber genau die zwei Klassen, ohne die sie nicht
// entstehen KANN, lassen sich hier festnageln - und es ist die Art Fehler,
// die beim naechsten Umbau still zurueckkommt.
// -------------------------------------------------------------------------

test('alle vier "..."-Knoepfe kuendigen ein Menue an, auch der vorbestehende der Abholzeile (Review PR #1146)', () => {
  // popoverMenuHtml() setzt aria-haspopup="menu" aria-expanded="false" fuer
  // sein eigenes Menue; die vier `.row-action`-Knoepfe (Abholung, Serie,
  // Abfallart, Quelle) bauen ihr Markup separat und hatten diese zwei
  // Attribute keiner von ihnen - auch der Abholzeilen-Knopf nicht, der schon
  // vor diesem PR auf `main` stand.
  // R24: die Serie hat kein eigenes "..." mehr (eine Ellipse je Karte).
  const rowActionButtons = WASTE_SRC.match(/<button type="button" class="row-action"[^>]*>/g) ?? [];
  assert.equal(rowActionButtons.length, 3, 'Abholung, Abfallart und Quelle');
  for (const btn of rowActionButtons) {
    assert.match(btn, /aria-haspopup="menu"/, `${btn} kuendigt kein Menue an`);
    assert.match(btn, /aria-expanded="false"/, `${btn} traegt keinen Anfangszustand`);
  }
});

test('jede Zeile des Moduls traegt die gemeinsame Marke waste-row', () => {
  // Ohne sie greift keine der beiden Grammatik-Regeln in waste.css, denn sie
  // haengen alle an `.waste-row > .list-row__main`.
  const rows = [
    typeCardHtml({ id: 1, name: 'A', color: '#16A34A' }, 0, 1),
    scheduleRowHtml({ id: 2, type_id: 1, recurrence_kind: 'weekly', interval: 1, weekdays: 'MO', active: true }),
    sourceRowHtml({ id: 3, kind: 'url', name: 'Q', needs_mapping: false }),
  ];
  for (const html of rows) {
    assert.match(html, /class="list-row waste-row /, 'die Marke steht direkt neben .list-row');
  }
  // Und die Abholzeile, die schon vorher richtig ausgerichtet war, ebenfalls -
  // sonst faellt ausgerechnet die Referenzzeile aus der gemeinsamen Regel.
  assert.match(WASTE_SRC, /class="list-row waste-row waste-occurrence-row"/);
});

test('der Zeilenkoerper traegt IMMER die Basisklasse, --interactive nur zusaetzlich', () => {
  // Vorrat und Inventar schreiben beide Klassen nebeneinander; hier stand der
  // Modifikator allein, und die Textspalte loeste damit auf ihre Inhaltsbreite
  // auf statt zu wachsen.
  const solo = WASTE_CODE.match(/class="[^"]*list-row__main--interactive[^"]*"/g) ?? [];
  assert.ok(solo.length >= 3, 'die drei schreibbaren Zeilenkoerper muessen auffindbar bleiben');
  for (const cls of solo) {
    assert.match(cls, /list-row__main(?!--)/, `${cls} braucht die Basisklasse list-row__main`);
  }
});

// -------------------------------------------------------------------------
// Farbpalette der Abfallart (Audit UX, 2026-09-12)
// -------------------------------------------------------------------------

test('WASTE_TYPE_COLORS: jede Preset-Farbe liegt im Raster', () => {
  // Sonst setzt die Vorlagen-Auswahl im Dialog eine Farbe, zu der es keinen
  // Swatch gibt - das Raster stuende dann ohne Markierung da.
  for (const preset of TYPE_PRESETS) {
    assert.ok(WASTE_TYPE_COLORS.includes(preset.color),
      `Preset ${preset.key} (${preset.color}) fehlt in WASTE_TYPE_COLORS`);
  }
});

test('WASTE_TYPE_COLORS: eine kuratierte Auswahl ohne Dubletten und ohne Extremwerte', () => {
  assert.equal(new Set(WASTE_TYPE_COLORS).size, WASTE_TYPE_COLORS.length, 'keine doppelten Farben');
  assert.ok(WASTE_TYPE_COLORS.length >= 8, 'zu wenig Auswahl ist auch keine');
  for (const hex of WASTE_TYPE_COLORS) {
    assert.match(hex, /^#[0-9A-F]{6}$/, `${hex} ist kein normalisierter Hex-Wert`);
    // Der eigentliche Zweck der Palette: kein Weiss und kein Schwarz mehr.
    // Genau die liessen sich im freien `<input type="color">` waehlen und
    // machten das Symbol der Abfallart auf hellem bzw. dunklem Grund unsichtbar.
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    assert.ok(luminance > 0.08 && luminance < 0.72,
      `${hex} liegt ausserhalb des Helligkeitsbands der Palette (${luminance.toFixed(3)})`);
  }
});

// -------------------------------------------------------------------------
// EINE Startpalette fuer Nutzerfarben (Re-Critique 2026-09-28, P9)
// -------------------------------------------------------------------------

// Die Flaechen, auf denen ein Farbsymbol oder Swatch landet, gerechnet aus
// tokens.css selbst - Light UND Dark, Grundflaeche UND gehobene Karte. Kein
// abgeschriebener Hex hier: aendert sich ein Flaechenton, misst der Test mit.
const TOKENS_CSS = readFileSync(new URL('../public/styles/tokens.css', import.meta.url), 'utf8');
const SURFACES = [...new Set([...TOKENS_CSS.matchAll(/--_color-surface(?:-raised)?:\s*(#[0-9A-Fa-f]{6})/g)].map((m) => m[1].toUpperCase()))];
function relLum(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [x, y] = [relLum(a), relLum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function hueOf(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const mx = Math.max(r, g, b); const d = mx - Math.min(r, g, b);
  if (!d) return null;
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

test('USER_COLORS: eine Startpalette, die auf jeder Flaeche beider Themes >= 3:1 haelt', async () => {
  const { USER_COLORS } = await import('../public/utils/color.js');
  assert.ok(Array.isArray(USER_COLORS) && USER_COLORS.length >= 8, 'geteilte Palette fehlt in utils/color.js');
  assert.ok(SURFACES.length >= 4, `Flaechen aus tokens.css nicht gefunden: ${SURFACES}`);
  for (const hex of USER_COLORS) {
    for (const surface of SURFACES) {
      assert.ok(contrast(hex, surface) >= 3, `${hex} auf ${surface}: ${contrast(hex, surface).toFixed(2)}:1 < 3:1`);
    }
  }
});

test('USER_COLORS: kein Ton im Markenband (#6C3AED/#7C3AED), der Primaerknopf bleibt die eine Stimme', async () => {
  const { USER_COLORS, USER_COLOR_DEFAULT } = await import('../public/utils/color.js');
  for (const hex of USER_COLORS) {
    const hue = hueOf(hex);
    assert.ok(hue === null || hue < 245 || hue > 275, `${hex} (Hue ${hue?.toFixed(0)}) liegt im Markenband`);
  }
  assert.ok(USER_COLORS.includes(USER_COLOR_DEFAULT), 'die Vorgabe fuer neue Datensaetze ist ein Palettenmitglied');
});

test('WASTE_TYPE_COLORS ist die geteilte Palette, und Sperrmuell traegt nicht mehr die Stimme', async () => {
  const { USER_COLORS } = await import('../public/utils/color.js');
  assert.deepEqual(WASTE_TYPE_COLORS, USER_COLORS);
  assert.ok(!TYPE_PRESETS.some((/** @type {{ color: string }} */ p) => /^#7C3AED$/i.test(p.color)), 'kein Preset in #7C3AED');
});

// -------------------------------------------------------------------------
// Quelltext-Zusicherungen (Audit UX, 2026-09-12).
//
// Die folgenden Zusagen haengen an `renderPage()`/`bindEvents()` und am
// Leerzustand - alles Stellen, die einen echten DOM und einen laufenden Router
// brauchen und deshalb oben bewusst nicht nachgebaut werden (siehe Kopf).
// Geprueft wird stattdessen der Vertrag im Quelltext, so wie es
// test-frontend-audit.js fuer die geteilten Blaetter tut. Das ist schwaecher
// als ein Klick, aber deutlich staerker als gar nichts - und es faengt genau
// den Rueckschritt ab, der hier teuer waere: einen Schreib-Weg, der einem
// Nur-lesen-Mitglied ins Markup rutscht.
// -------------------------------------------------------------------------

test('die erste Abfallart traegt der FAB, jede weitere steht im Menue - kein Kopfknopf daneben (R23 D14)', () => {
  // Bis R23 stand ab 768px ein beschrifteter Kopfknopf "Abfallart hinzufuegen"
  // neben dem Primaerknopf "Termin": zwei Anlegewege im Kopf, der seltenere
  // breiter. Jetzt: ohne Abfallart heisst der FAB "Abfallart" (fabIntent),
  // danach ist sie ein Eintrag im "..."-Menue - in jeder Breite.
  assert.doesNotMatch(WASTE_SRC, /id="waste-add-type-btn"/, 'kein Kopfknopf mehr');
  assert.equal((WASTE_CODE.match(/action: 'add-type'/g) ?? []).length, 1, 'genau ein Menueeintrag');
  const wasteCss = readFileSync(new URL('../public/styles/waste.css', import.meta.url), 'utf8');
  const hides = (sel, media) => [...eachRule(wasteCss)].some((r) => r.selector.split(',').map((x) => x.trim()).includes(sel)
    && /display:\s*none/.test(r.body) && (media ? r.at.some((a) => media.test(a)) : r.at.length === 0));
  assert.ok(!hides('#waste-page-menu [data-action="add-type"]', /min-width:\s*768px/), 'der Eintrag steht in jeder Breite');
  assert.ok(hides('.waste-page--onboarding #waste-page-menu [data-action="add-type"]'), 'im Onboarding traegt der FAB den Weg');
  assert.equal(fabIntent({ types: [] }).creates, 'type', 'ohne Abfallart legt der FAB sie an');
  // Die drei uebrigen Kopf-Aktionen bleiben im Menue.
  for (const a of ['open-import', 'open-url-source', 'open-reminder-settings']) {
    assert.match(WASTE_SRC, new RegExp(`action: '${a}'`), `${a} gehoert weiter ins Ueberlaufmenue`);
  }
});

test('der neue Kopfknopf traegt bewusst KEIN toolbar-new-btn', () => {
  // Diese Klasse blendet ab 1024px den FAB aus
  // (`body:has(.toolbar-new-btn:not([hidden])) #fab-layer .page-fab`). Der FAB
  // der Abfallseite legt aber eine ABHOLUNG an, nicht eine Abfallart - mit der
  // Klasse waere die Abholung am Desktop ersatzlos verschwunden.
  assert.doesNotMatch(WASTE_CODE, /toolbar-new-btn/);
  assert.match(WASTE_SRC, /class="page-fab" id="waste-fab-new-pickup"/, 'der FAB bleibt, wo er war');
});

test('der FAB fuehrt ohne Abfallart nicht mehr ins Leere', () => {
  // Vorher: Toast, `return`, Ende - der prominenteste Knopf einer frischen
  // Installation war der einzige, der garantiert nirgendwohin fuehrte. Seit
  // der Re-Critique 2026-09-28 nennt er in diesem Zustand selbst "Abfallart"
  // (fabIntent, oben geprueft) und oeffnet genau diesen Dialog - der
  // erklaerende Toast entfiel, er legte sich ueber das Namensfeld.
  const handler = WASTE_SRC.match(/onClick: \(\) => \{[\s\S]{0,300}?\n {6}\}/);
  assert.ok(handler, 'der FAB-Handler in applyPageMode muss auffindbar bleiben');
  assert.match(handler[0], /if \(readOnly\(\)\) return;/);
  assert.match(handler[0], /creates === 'type'\) openTypeModal\(\)/);
  assert.match(handler[0], /else openScheduleModal\(null\)/, 'mit Abfallart legt der Primaerknopf den Termin an (R17/E2)');
  assert.doesNotMatch(WASTE_CODE, /addTypeFirstHint/, 'kein Umleitungs-Toast mehr');
  assert.match(WASTE_CODE, /setPageFabAction\(fab, \{[\s\S]{0,120}dockLabel: t\(intent\.dockLabelKey\)/,
    'der angedockte Knopf zieht sein Nomen mit');
});

test('beide Leerzustaende bieten ihren Weg an - und beide nur dem, der schreiben darf', () => {
  // Der Quellen-Leerzustand nannte den Weg in seiner Beschreibung, ohne ihn
  // anzubieten ("Importiere eine ICS-Datei deiner Kommune...").
  // Abfallarten: der EINE Onboarding-Block (Re-Critique 2026-09-28), dessen
  // Schreibwege am Nur-lesen-Schalter haengen (onboardingHtml, oben geprueft).
  assert.match(WASTE_SRC, /onboardingHtml\(\{ readOnly: readOnly\(\) \}\)/);
  assert.match(WASTE_SRC, /action: readOnly\(\) \? null : \{ label: t\('waste\.importFileAction'\)/);
  assert.match(WASTE_SRC, /#waste-empty-add-source'\)\?\.addEventListener\('click', \(\) => openImportWizard\(\)\)/);
});

test('jeder Schreib-Weg im Kopf bleibt hinter dem Nur-lesen-Riegel', () => {
  // Nicht "optisch versteckt", sondern gar nicht erst im Markup: das ist der
  // Unterschied, auf dem dieses Modul seit der ersten Fassung besteht.
  assert.match(WASTE_SRC, /actions: readOnly\(\) \? nothing : pageActionsFrame\(/);
  // Und die Zeilenmenues ebenso - je einmal pro Zeilentyp.
  assert.equal((WASTE_SRC.match(/\$\{ro \? '' : html`\n\s*<div class="row-actions">/g) ?? []).length, 1,
    'die Typzeile unterdrueckt ihre Aktionen ueber `ro` (die Serie hat seit R24 keine eigenen)');
  assert.match(WASTE_SRC, /list-row__main\$\{ro \? '' : ' list-row__main--interactive'\}" data-action=\$\{ro \? nothing : 'edit-schedule'\}/,
    'die Serienzeile oeffnet bei `read` nichts');
  assert.match(WASTE_SRC, /\$\{readOnly\(\) \? '' : html`\n\s*<div class="row-actions">/, 'die Quellenzeile ebenso');
});

test('der freie Farbwaehler ist aus dem Abfallart-Dialog verschwunden', () => {
  // 16,7 Millionen Farben ohne Untergrenze: Weiss oder Schwarz liessen das
  // Symbol der Abfallart auf hellem bzw. dunklem Grund verschwinden. Seit
  // Critique R24 (E6) ist es der geteilte Waehler: Familientoene, "Eigene"
  // dahinter, eine Bestandsfarbe als eigener Swatch (test:color-picker).
  assert.doesNotMatch(WASTE_CODE, /type="color"/);
  assert.doesNotMatch(WASTE_CODE, /form-input--color/);
  assert.match(WASTE_SRC, /colorPickerHtml\(\{ id: 'wtm-color', value: selColor, labelledBy: 'wtm-color-label' \}\)/);
  // Speichern liest das Wertfeld des Waehlers, nicht die Oeffnungsfarbe.
  assert.match(WASTE_SRC, /color: panel\.querySelector\('#wtm-color'\)\?\.value \|\| selColor/);
  // Die Vorlage markiert ihren Swatch ueber den Baustein.
  assert.match(WASTE_SRC, /setColorPickerValue\(panel\.querySelector\('\[data-color-picker\]'\), preset\.color\)/);
});

// -------------------------------------------------------------------------
// EIN Leerzustand statt drei (Re-Critique 2026-09-28, P4). Ohne Abfallart
// standen drei "Noch nichts"-Bloecke untereinander, der erste Weg lag bei
// y683 unter dem Toast, und der FAB hiess "Abholung", fuehrte aber in den
// Abfallart-Dialog.
// -------------------------------------------------------------------------

test('isOnboarding: nur ohne jede Abfallart, nicht beim Laden, nicht bei nur archivierten', () => {
  assert.equal(isOnboarding({ types: [], loading: false, error: null }), true);
  assert.equal(isOnboarding({ types: [], loading: true, error: null }), false, 'Skelett statt Onboarding');
  assert.equal(isOnboarding({ types: [], loading: false, error: new Error('x') }), false, 'Ladefehler bleibt Ladefehler');
  assert.equal(isOnboarding({ types: [{ id: 1, archived: true }], loading: false, error: null }), false,
    'eine archivierte Art muss wiederherstellbar bleiben - sie steht nur in der vollen Ansicht');
});

test('sectionVisibility: im Onboarding nur EIN Block, Abholungen und Quellen erst mit Daten', () => {
  const on = sectionVisibility({ types: [], loading: false, error: null });
  assert.deepEqual(on, { upcoming: false, sources: false });
  const full = sectionVisibility({ types: [{ id: 1, archived: false }], loading: false, error: null });
  assert.deepEqual(full, { upcoming: true, sources: true });
});

test('onboardingHtml: Vorlagen als direkt anlegbare Chips plus ICS-Import, ein Leerzustand', () => {
  const html = onboardingHtml({ readOnly: false, emptyHtml: '<div class="empty-state">E</div>' });
  for (const preset of TYPE_PRESETS) {
    assert.match(html, new RegExp(`data-action="create-preset-type"[^>]*data-preset="${preset.key}"`), `Chip ${preset.key} fehlt`);
  }
  assert.equal((html.match(/class="empty-state/g) || []).length, 1, 'genau ein Leerzustand');
  assert.match(html, /data-action="open-import"/, 'ICS-Import als zweiter Weg');
  assert.match(html, /role="group"[^>]*aria-label="waste\.typePresetLabel"/);
});

test('onboardingHtml: Nur-lesen bekommt den Leerzustand ohne jeden Schreibweg', () => {
  const html = onboardingHtml({ readOnly: true, emptyHtml: '<div class="empty-state">E</div>' });
  assert.doesNotMatch(html, /create-preset-type|open-import/);
  assert.equal((html.match(/class="empty-state/g) || []).length, 1);
});

test('fabIntent: ohne Abfallart nennt der FAB "Abfallart" und legt sie an', () => {
  assert.deepEqual(fabIntent({ types: [] }), { creates: 'type', labelKey: 'waste.addType', dockLabelKey: 'newLabel.wasteType' });
  assert.deepEqual(fabIntent({ types: [{ id: 1, archived: true }] }),
    { creates: 'type', labelKey: 'waste.addType', dockLabelKey: 'newLabel.wasteType' }, 'nur archivierte: keine Abholung moeglich');
  // Entscheidung R17 (E2): mit Abfallart legt der Primaerknopf den
  // WIEDERKEHRENDEN TERMIN an - bis dahin die Einzelabholung, die seltenste
  // Handlung des Moduls.
  assert.deepEqual(fabIntent({ types: [{ id: 1, archived: false }] }),
    { creates: 'schedule', labelKey: 'waste.addSchedule', dockLabelKey: 'newLabel.wasteSchedule' });
});

/* #1775: mit NUR archivierten Abfallarten ist die Seite kein Onboarding (die
 * Karten bleiben wiederherstellbar), der Eintrag "Abholung hinzufuegen" stand
 * also im Menue - und oeffnete den Abfallart-Dialog. Gemessen wird die Klasse,
 * an der waste.css den Eintrag herausnimmt, an genau diesem Zustand. */
test('#1775: sind alle Abfallarten archiviert, traegt die Seite die Klasse, die "Abholung hinzufuegen" ausblendet', () => {
  const { pageModeClasses } = __test;
  const state = (types) => ({ loading: false, error: null, types });
  const archived = pageModeClasses(state([{ id: 1, archived: true }, { id: 2, archived: 1 }]));
  assert.equal(archived['waste-page--onboarding'], false, 'kein Onboarding: die Karten muessen bleiben');
  assert.equal(archived['waste-page--no-active-type'], true, 'aber auch keine aktive Abfallart');
  assert.equal(pageModeClasses(state([]))['waste-page--no-active-type'], true, 'im Onboarding ebenso');
  assert.deepEqual(pageModeClasses(state([{ id: 1, archived: true }, { id: 2, archived: false }])),
    { 'waste-page--loading': false, 'waste-page--onboarding': false, 'waste-page--no-active-type': false },
    'eine aktive genuegt: der Eintrag steht');
  // Dieselbe Regel wie der Primaerknopf - der Eintrag fehlt genau dann, wenn
  // sein Klick eine Abfallart anlegen wuerde.
  for (const types of [[], [{ archived: true }], [{ archived: false }]]) {
    assert.equal(pageModeClasses(state(types))['waste-page--no-active-type'], fabIntent({ types }).creates === 'type');
  }
  // Verdrahtung: applyPageMode() setzt JEDE dieser Klassen, und das Blatt
  // haengt die Regel an die neue, nicht mehr nur an das Onboarding.
  assert.match(WASTE_CODE, /for \(const \[name, on\] of Object\.entries\(pageModeClasses\(state\)\)\) page\?\.classList\.toggle\(name, on\);/);
  const css = readFileSync(new URL('../public/styles/waste.css', import.meta.url), 'utf8');
  const rule = [...eachRule(css)].find((r) => r.selector.split(',').some((x) => x.trim() === '.waste-page--no-active-type #waste-page-menu [data-action="add-pickup"]'));
  assert.ok(rule && /display:\s*none/.test(rule.body));
});

// ---------------------------------------------------------------------------
// Critique R17 (E2): der Termin ist der Hauptweg, die Abholung sagt, wann sie ist
// ---------------------------------------------------------------------------

test('R17/E2: die Einzelabholung steht im Werkzeugmenue, der Termin-Dialog waehlt seine Abfallart', () => {
  const menu = WASTE_SRC.slice(WASTE_SRC.indexOf("id: 'waste-page-menu'"), WASTE_SRC.indexOf("id: 'waste-page-menu'") + 3000);
  assert.match(menu, /\{ action: 'add-pickup', label: t\('waste\.addPickup'\), icon: 'calendar-plus' \}/);
  assert.match(WASTE_CODE, /kind === 'add-pickup'\) \{[\s\S]{0,200}?else openPickupModal\(\);/, 'der Eintrag oeffnet den Dialog der Einzelabholung');
  const css = readFileSync(new URL('../public/styles/waste.css', import.meta.url), 'utf8');
  const hidden = [...eachRule(css)].filter((r) => /display:\s*none/.test(r.body))
    .flatMap((r) => r.selector.split(',').map((x) => x.trim()));
  assert.ok(hidden.includes('.waste-page--no-active-type #waste-page-menu [data-action="add-pickup"]'),
    'ohne aktive Abfallart gibt es nichts, wofuer man eine Einzelabholung eintraegt');

  // Vom Primaerknopf kommt der Dialog ohne Abfallart: vorgeschlagen wird die
  // erste aktive OHNE Termin, sonst die erste aktive.
  const types = [{ id: 1 }, { id: 2 }, { id: 3, archived: true }];
  assert.equal(__test.defaultScheduleType(types, [{ type_id: 1 }]).id, 2);
  assert.equal(__test.defaultScheduleType(types, [{ type_id: 1 }, { type_id: 2 }]).id, 1);
  assert.equal(__test.defaultScheduleType([{ id: 3, archived: true }], []), null);
  const modal = WASTE_SRC.slice(WASTE_SRC.indexOf('function openScheduleModal(type, schedule = null) {'), WASTE_SRC.indexOf('function openPickupModal('));
  assert.match(modal, /const pickType = !type;/);
  assert.match(modal, /<select class="form-input" id="wsm-type">/);
  assert.match(modal, /const typeId = typeSelect \? Number\(typeSelect\.value\) : type\.id;/);
});

test('R17/E2 + R23/D11: eine Abholung nennt Wochentag, Datum und "in N Tagen"', () => {
  // t() ist im Loader der Schluessel plus seine Parameter, formatDate() und
  // formatDayMonth() geben den Key zurueck: geprueft wird die Zusammensetzung.
  // Der Abstand kommt aus Intl.RelativeTimeFormat (getLocale() = 'de'), nicht
  // mehr aus "dashboard.daysLeft" ("2 Tage" las sich wie eine Dauer).
  const today = '2026-10-07'; // Mittwoch
  const wd = (key) => new Intl.DateTimeFormat('de', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${key}T12:00:00Z`));
  // Jede Haelfte haelt mit geschuetzten Leerzeichen zusammen; verglichen wird der Text.
  const label = (key) => __test.pickupWhenLabel(key, today).replace(/\u00a0/g, ' ');
  assert.equal(__test.pickupWhenLabel('2026-10-07', today), 'common.today', 'heute: das Wort allein');
  assert.equal(__test.pickupWhenLabel('2026-10-08', today), 'common.tomorrow');
  assert.equal(label('2026-10-09'), `${wd('2026-10-09')}, 2026-10-09 · in 2 Tagen`);
  assert.equal(label('2026-12-21'), `${wd('2026-12-21')}, 2026-12-21 · in 2 Monaten`);
  assert.equal(label('2026-10-05'), `${wd('2026-10-05')}, 2026-10-05`, 'ein vergangener Tag traegt keinen Abstand');
  assert.match(__test.pickupWhenLabel('2026-10-09', today), /^[^ ]+ · [^ ]+$/, 'umbrechen darf nur der Trenner');
  // Der Wochentag haengt am KEY, nicht an der Zone des Prozesses.
  const before = process.env.TZ;
  try {
    for (const zone of ['Pacific/Auckland', 'America/Los_Angeles']) {
      process.env.TZ = zone;
      assert.equal(label('2026-10-09'), `${wd('2026-10-09')}, 2026-10-09 · in 2 Tagen`, zone);
    }
  } finally {
    if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
  }
  const row = markupOf(__test.occurrenceRowHtml({ key: 'k', type_id: 1, type_name: 'Papier', date_key: '2099-01-02', origins: [] }));
  assert.ok(row.replace(/\u00a0/g, ' ').includes(`<span class="list-row__meta">${new Intl.DateTimeFormat('de', { weekday: 'short', timeZone: 'UTC' }).format(new Date('2099-01-02T12:00:00Z'))}, 2099-01-02 · `), 'die Abholzeile traegt das Label');
});

test('R17/E2: eine Abfallart mit anstehender Abholung sagt nicht "Noch kein Termin"', () => {
  const occurrences = [
    { type_id: 2, date_key: '2099-01-02', origins: [{ kind: 'one_off' }] },
    { type_id: 2, date_key: '2099-02-02', origins: [{ kind: 'one_off' }] },
  ];
  const wd = new Intl.DateTimeFormat('de', { weekday: 'short', timeZone: 'UTC' }).format(new Date('2099-01-02T12:00:00Z'));
  assert.ok(__test.typeWithoutScheduleLine(2, occurrences).replace(/\u00a0/g, ' ').startsWith(`waste.nextPickupLabel: ${wd}, 2099-01-02`), 'die naechste Abholung dieser Art');
  assert.equal(__test.typeWithoutScheduleLine(1, occurrences), 'waste.noSchedulesYet', 'wirklich nichts: der bisherige Satz');
  assert.match(WASTE_SRC, /const line = typeWithoutScheduleLine\(type\.id\);/, 'die Karte liest die Zeile dort (typeWithoutScheduleHtml)');
});

// R20 (Re-Critique 2026-10-17 a2 P2-5): "Noch kein Termin" ohne Inline-Aktion,
// Schnellchips nach der ersten Art weg, Tageschips umbrechend bei 390.
test('R20: ohne Termin steht der Weg daneben, die uebrigen Vorlagen bleiben, sieben Tage in einer Zeile', () => {
  __test.setStateForTest({ occurrences: [], types: [{ id: 3, name: 'Restmüll' }] });
  const html = markupOf(__test.typeWithoutScheduleHtml({ id: 3, name: 'Restmüll', archived: false }, false));
  assert.match(html, /waste\.noSchedulesYet[\s\S]*data-action="add-schedule" data-type-id="3"/, 'die Aktion steht an der Aussage');
  assert.doesNotMatch(markupOf(__test.typeWithoutScheduleHtml({ id: 3, archived: true }, false)), /add-schedule/, 'archiviert: kein Angebot');
  assert.doesNotMatch(markupOf(__test.typeWithoutScheduleHtml({ id: 3, archived: false }, true)), /add-schedule/, 'read: kein Angebot');
  const first = __test.TYPE_PRESETS[0];
  const label = `waste.preset${first.key.charAt(0).toUpperCase()}${first.key.slice(1)}`;
  const left = __test.remainingTypePresets([{ name: ` ${label.toUpperCase()} ` }]).map((/** @type {{ key: string }} */ p) => p.key);
  assert.ok(!left.includes(first.key), 'eine vorhandene Vorlage faellt aus der Zeile (Name, ohne Gross/klein)');
  assert.equal(left.length, __test.TYPE_PRESETS.length - 1);
  assert.equal(__test.remainingTypePresets([]).length, __test.TYPE_PRESETS.length);
  // Codex-Review PR #2053: die Vorlage legt den Namen in der Sprache dessen
  // an, der tippt. "Bioabfall" eines deutschen Mitglieds ist fuer ein
  // englisches dieselbe Vorlage - Symbol und Farbe tragen sie ueber Sprachen.
  const organic = __test.TYPE_PRESETS.find((/** @type {{ key: string }} */ p) => p.key === 'organic');
  const foreign = __test.remainingTypePresets([{ name: 'Bioabfall', icon: organic.icon, color: organic.color.toLowerCase() }]).map((/** @type {{ key: string }} */ p) => p.key);
  assert.ok(!foreign.includes('organic'), 'eine in einer anderen Sprache angelegte Vorlage wird erneut angeboten');
  assert.equal(foreign.length, __test.TYPE_PRESETS.length - 1);
  // Eine eigene Art mit Standardfarbe verdeckt keine Vorlage.
  assert.equal(__test.remainingTypePresets([{ name: 'Gelber Sack', icon: 'trash-2', color: '#22C55E' }]).length, __test.TYPE_PRESETS.length);
  const css = readFileSync(new URL('../public/styles/waste.css', import.meta.url), 'utf8');
  assert.match(css, /\.waste-weekday-picker \{\s*display: grid;\s*grid-template-columns: repeat\(7, minmax\(0, 1fr\)\);/, 'sieben gleiche Spalten');
  const stepper = markupOf(__test.intervalStepperHtml(1));
  assert.match(stepper, /data-interval-step="-1"[^>]*disabled/, 'an der Untergrenze ist Weniger gesperrt');
  assert.match(stepper, /<input type="number"[^>]*id="wsm-interval"[^>]*min="1" max="52"/, 'das native Feld bleibt');
  assert.match(markupOf(__test.intervalStepperHtml(52)), /data-interval-step="1"[^>]*disabled/);
});

test('create-preset-type schreibt und steht deshalb NICHT in READ_SAFE_ACTIONS', () => {
  assert.match(WASTE_CODE, /const READ_SAFE_ACTIONS = new Set\(\['open-source', 'toggle-upcoming-rest'\]\)/);
  assert.match(WASTE_CODE, /kind === 'create-preset-type'/);
});

test('Onboarding-CSS: Abholungen, Quellen, Abschnittstitel und Kopfknopf treten zurueck', () => {
  const css = readFileSync(new URL('../public/styles/waste.css', import.meta.url), 'utf8');
  const hidden = [...eachRule(css)].filter((r) => /display:\s*none/.test(r.body))
    .flatMap((r) => r.selector.split(',').map((x) => x.trim()));
  for (const sel of [
    '.waste-page--onboarding .waste-upcoming-section',
    '.waste-page--onboarding .waste-sources-section',
    '.waste-page--onboarding .waste-types-section .waste-section-title',
  ]) assert.ok(hidden.includes(sel), `${sel} fehlt`);
  // #1771: ab der Schwelle des Spaltenrasters ueberspannt der Leerzustand beide
  // Spuren, sonst steht er links der Mitte neben einer leeren Spalte. Die
  // Schwelle ist wortgleich die des Rasters (PAGE-019, test-frontend-audit.js).
  assert.match(
    css,
    /@container module-surface \(min-width: 65rem\)\s*\{\s*\.waste-page--onboarding \.page-columns__rail\s*\{\s*grid-column:\s*1 \/ -1;\s*\}\s*\}/,
    'Onboarding: die Seitenspalte ueberspannt das Raster ab 65rem',
  );
  // Seit #1775 kommen die Zustandsklassen aus pageModeClasses() - gemessen
  // wird, was die Funktion fuer das Onboarding sagt, nicht ihre Schreibweise.
  assert.equal(__test.pageModeClasses({ loading: false, error: null, types: [] })['waste-page--onboarding'], true);
  assert.equal(__test.pageModeClasses({ loading: true, error: null, types: [] })['waste-page--onboarding'], false);
  assert.match(WASTE_CODE, /Object\.entries\(pageModeClasses\(state\)\)\) page\?\.classList\.toggle\(name, on\)/);
});

// R17 (E6), Critique 2026-10-07 (A3 P1): der Termin-Dialog trug sieben rohe
// 13x13-Checkboxen in 31px-Labels und "Aktiv" als Checkbox statt als Schalter.
test('R17 E6: Wochentage sind Chips mit Zustand, "Aktiv" ist ein Schalter', () => {
  const html = markupOf(__test.weekdayPickerHtml('MO,TH'));
  const chips = [...html.matchAll(/<button type="button" class="([^"]*)" data-weekday="(\w+)"\s+aria-pressed="(true|false)">/g)];
  assert.equal(chips.length, 7, 'sieben Chips, je Wochentag einer');
  assert.ok(chips.every((m) => m[1].split(' ').includes('filter-chip')), 'der Chip des Kanons');
  assert.deepEqual(chips.filter((m) => m[3] === 'true').map((m) => m[2]), ['MO', 'TH'], 'der Zustand steht in aria-pressed');
  assert.deepEqual(chips.filter((m) => m[1].includes('filter-chip--active')).map((m) => m[2]), ['MO', 'TH'], 'und im Bild');
  assert.doesNotMatch(html, /type="checkbox"/, 'keine rohe Checkbox mehr');
  assert.match(html, /role="group" aria-labelledby="wsm-weekdays-label"/, 'die Gruppe hat einen Namen');
  assert.match(html, /<input type="hidden" name="weekdays" value="MO,TH">/, 'der Stand steht fuer den Verwerfen-Schutz in einem Feld');

  // Lesen: genau die gedrueckten Chips, in Wochenreihenfolge.
  const pressed = [{ dataset: { weekday: 'MO' } }, { dataset: { weekday: 'TH' } }];
  const root = { querySelectorAll: (sel) => (/\[aria-pressed="true"\]/.test(sel) ? pressed : []) };
  assert.deepEqual(__test.weekdayPickerValue(root), ['MO', 'TH']);

  const modal = WASTE_SRC.slice(WASTE_SRC.indexOf('function openScheduleModal(type, schedule = null) {'), WASTE_SRC.indexOf('function openPickupModal('));
  // Seit R23 (D8) die Schalterzeile der Moduldialoge (role=switch, Label links).
  assert.match(modal, /formSwitchRowHtml\(\{ label: t\('waste\.activeLabel'\), checked: schedule\?\.active !== 0, attrs: \{ id: 'wsm-active' \} \}\)/,
    '"Aktiv" ist der Schalter der Moduldialoge');
  assert.match(modal, /body\.weekdays = weekdayPickerValue\(panel\)/, 'der Speicherweg liest die Chips');
  assert.match(modal, /wireWeekdayPicker\(panel\)/, 'und die Chips sind verdrahtet');
});

// #1795, #1909: a refusal the server names by reason is said in the household
// language; everything else gets the general sentence, never the server's.
test('importErrorText: a named refusal gets its own sentence, anything else the generic one - never the server sentence', () => {
  const { importErrorText } = __test;
  assert.equal(importErrorText({ status: 409, data: { error: 'English sentence', reason: 'preview_changed' } }), 'waste.importPreviewChangedError');
  assert.equal(importErrorText({ status: 409, data: { error: 'English sentence', reason: 'source_changed' } }), 'waste.importSourceChangedError');
  assert.equal(importErrorText({ status: 400, data: { error: 'No mapping decision was given.' } }), 'common.unknownError');
  assert.equal(importErrorText({ status: 409, data: { error: 'Other', reason: 'toString' } }), 'common.unknownError', 'an inherited property name is not a refusal');
  assert.equal(importErrorText({ status: 400, data: { error: 'English', reason: 'waste_import_file_too_large', params: { limit_mb: 5 } } }),
    'waste.errorImportTooLarge{"limit_mb":5}', 'a limit carries its number into the sentence');
  assert.equal(importErrorText(new Error('offline')), 'common.unknownError');

  const wizard = WASTE_SRC.slice(WASTE_SRC.indexOf('function openImportWizard('), WASTE_SRC.indexOf('function sourceMappingRowHtml('));
  assert.match(wizard, /api\.post\(endpoint, body\);[\s\S]*?catch \(err\) \{[\s\S]*?showError\(importErrorText\(err\)\);/, 'the commit step of the wizard uses it');
});

// D5 (Critique 2026-10-16): im Onboarding standen FAB, Leerzustand UND Menue
// mit demselben ersten Schritt (Abfallart / Import). Der Import steht dort nur
// im Leerzustand, als leiser Link - das Menue nimmt ihn erst danach auf.
test('D5: im Onboarding steht der Import nur im Leerzustand, nicht zusaetzlich im Menue', () => {
  const css = readFileSync(new URL('../public/styles/waste.css', import.meta.url), 'utf8');
  const hidden = [...eachRule(css)].filter((r) => /display:\s*none/.test(r.body) && !r.at.length)
    .flatMap((r) => r.selector.split(',').map((x) => x.trim()));
  for (const action of ['add-type', 'open-import']) {
    assert.ok(hidden.includes(`.waste-page--onboarding #waste-page-menu [data-action="${action}"]`),
      `${action}: im Onboarding nicht ein zweites Mal im Menue`);
  }
  assert.match(WASTE_SRC, /class="btn btn--ghost waste-onboarding__import" data-action="open-import"/,
    'der Leerzustand behaelt den Import als leisen Link');
});

// R20 (Re-Critique 2026-10-17 a2 P2-3): CLS 0,24 mobil (gemessen bis 0,42):
// das Skelett der Seitenspalte stand unter dem der Abholungen und sprang nach
// dem Laden. Waehrend des Ladens steht die Spalte nicht da.
test('R20: waehrend des Ladens steht die Seitenspalte nicht da (kein Sprung nach dem Laden)', () => {
  const { pageModeClasses } = __test;
  assert.equal(pageModeClasses({ loading: true, error: null, types: [] })['waste-page--loading'], true);
  assert.equal(pageModeClasses({ loading: false, error: null, types: [] })['waste-page--loading'], false);
  const css = readFileSync(new URL('../public/styles/waste.css', import.meta.url), 'utf8');
  assert.match(css, /\.waste-page--loading \.page-columns__rail \{\s*display: none;/);
  const src = pageSource('waste');
  assert.match(src, /renderPage\(\);\s*_container\.querySelector\('\.waste-page'\)\?\.classList\.add\('waste-page--loading'\);/, 'die Klasse steht ab dem ersten Bild');
  assert.match(src, /if \(state\.error\) \{\s*_container\.querySelector\('\.waste-page'\)\?\.classList\.remove\('waste-page--loading'\);/, 'ein Ladefehler gibt die Spalte frei');
});

// -------------------------------------------------------------------------
// Termin-Dialog: die Beschriftung des Intervalls folgt der Wiederholung (#2138)
// -------------------------------------------------------------------------
// Der Server zaehlt `interval` bei beiden Monatsarten in Monaten, das Feld hiess
// aber immer "Alle N Wochen". Gefahren wird der echte Dialog ueber den
// Modal-Stub des Loaders: `content` ist das Markup beim Oeffnen, `onSave(panel)`
// verdrahtet die echten Zuhoerer an einem Attrappen-Panel.

function openScheduleDialog(recurrenceKind) {
  const { openScheduleModal } = __test;
  let opts = null;
  globalThis.__openModal = (o) => { opts = o; };
  try {
    openScheduleModal(TYPE, {
      id: 3, type_id: TYPE.id, recurrence_kind: recurrenceKind, anchor_date: '2026-01-05', interval: 2,
      weekdays: recurrenceKind === 'weekly' ? 'MO' : (recurrenceKind === 'monthly_ordinal_weekday' ? 'TU' : null),
      month_day: recurrenceKind === 'monthly_fixed_day' ? 15 : (recurrenceKind === 'monthly_ordinal_weekday' ? 2 : null),
      valid_until: null, active: 1,
    });
  } finally {
    delete globalThis.__openModal;
  }
  assert.ok(opts, 'der Dialog wurde geoeffnet');
  const handlers = new Map();
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        value: '', checked: false, hidden: false, textContent: '', dataset: {},
        addEventListener(type, fn) { handlers.set(`${selector}:${type}`, fn); },
        setAttribute() {}, removeAttribute() {}, getAttribute: () => null,
        classList: { add() {}, remove() {}, toggle() {} },
        querySelector: () => null, querySelectorAll: () => [],
      });
    }
    return elements.get(selector);
  };
  element('#wsm-kind').value = recurrenceKind;
  element('#wsm-ordinal-position').value = '2';
  element('#wsm-ordinal-weekday').value = 'TU';
  opts.onSave({ querySelector: element, querySelectorAll: () => [], addEventListener() {} });
  return {
    content: mountedMarkup(opts),
    sentenceKey: () => element('.wsm-interval-sentence').dataset.intervalKey,
    chooseKind(value) {
      element('#wsm-kind').value = value;
      const fn = handlers.get('#wsm-kind:change');
      assert.equal(typeof fn, 'function', '#wsm-kind hat einen change-Handler');
      fn({});
    },
  };
}

// Seit Critique R24 ist das Intervall ein Satz (utils/interval-sentence.js):
// "Alle [2] Wochen" - das Feld steht im Satz, die Gruppe heisst "Abstand".
const intervalSentenceAtOpen = (content) => {
  const m = content.match(/<div ([^>]*class="interval-sentence wsm-interval-sentence"[^>]*)>([\s\S]*?)<\/div>\s*<\/div>/);
  assert.ok(m && tagWith(`<div ${m[1]}>`, { role: 'group', 'aria-labelledby': 'wsm-interval-label', 'data-interval-key': /^[\w.]+$/ }), 'das Intervall steht als Satz-Gruppe');
  const key = /data-interval-key="([\w.]+)"/.exec(m[1]);
  assert.match(m[2], /<div class="waste-interval-stepper">[\s\S]*id="wsm-interval"[^>]*aria-labelledby="wsm-interval-label"/, 'der Stepper steht im Satz, das Feld traegt den Namen der Gruppe');
  assert.match(content, /<span class="form-label" id="wsm-interval-label">waste\.intervalLabel<\/span>/);
  return key?.[1];
};

for (const [kind, key] of [
  ['weekly', 'common.everyNWeeks'],
  ['monthly_fixed_day', 'common.everyNMonths'],
  ['monthly_ordinal_weekday', 'common.everyNMonths'],
]) {
  test(`Termin-Dialog: eine Serie "${kind}" oeffnet mit dem Intervall-Satz ${key}`, () => {
    assert.equal(intervalSentenceAtOpen(openScheduleDialog(kind).content), key);
  });
}

test('Termin-Dialog: der Wechsel der Wiederholung tauscht den Intervall-Satz mit', () => {
  const d = openScheduleDialog('weekly');
  d.chooseKind('monthly_fixed_day');
  assert.equal(d.sentenceKey(), 'common.everyNMonths');
  d.chooseKind('weekly');
  assert.equal(d.sentenceKey(), 'common.everyNWeeks');
  d.chooseKind('monthly_ordinal_weekday');
  assert.equal(d.sentenceKey(), 'common.everyNMonths');
});

// R23 S10 (Critique G2 P2/P3, D14): die Typkarte nennt nur die Regel - die
// naechste Abholung steht schon in "Naechste Abholungen"; der Leertext
// beschreibt, was darunter steht, und Nur-lesen bekommt keinen Satz ueber Vorlagen.
test('Typkarte ohne doppelte naechste Abholung, Leertext passend zu Vorlagen und Import', () => {
  const row = WASTE_CODE.slice(WASTE_CODE.indexOf('function scheduleRowHtml('), WASTE_CODE.indexOf('function typeWithoutScheduleLine('));
  assert.doesNotMatch(row, /waste\.nextPickupLabel/, 'die Serie wiederholt den Termin nicht');
  assert.match(row, /\(schedule\.active && next\) \? '' :/, 'eine Zeile darunter nur bei pausiert oder ohne Abholung');
  const ob = WASTE_CODE.slice(WASTE_CODE.indexOf('function onboardingHtml('), WASTE_CODE.indexOf('function onboardingHtml(') + 900);
  assert.match(ob, /description: ro \? '' : t\('waste\.emptyTypesDescription'\)/);
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8')).waste;
  assert.doesNotMatch(de.emptyUpcomingDescription, /Abfallart und einen Termin/, 'die Liste erscheint erst mit Abfallart - sie verlangt keine zweite');
});

// --------------------------------------------------------------------------
// Critique R24 (2026-10-28): G2-Entsorgung-P2-1 und P3-2
// --------------------------------------------------------------------------

test('R24 P2-1: der Wochentag eines neuen Termins kommt aus der ersten Abholung, "Aktiv" nur beim Bearbeiten', () => {
  assert.equal(__test.weekdayCodeOf('2026-10-28'), 'WE');
  assert.equal(__test.weekdayCodeOf('2026-11-01'), 'SU');
  assert.equal(__test.weekdayCodeOf('kein Datum'), null);
  assert.match(WASTE_SRC, /weekdayPickerHtml\(schedule\?\.weekdays \?\? weekdayCodeOf\(schedule\?\.anchor_date \?\? todayKey\(\)\)\)/,
    'ein neuer Termin hat seinen Tag vorgewaehlt - kein Fehler erst nach dem Absenden');
  assert.match(WASTE_SRC, /if \(ownWeekdays \|\| panel\.querySelector\('#wsm-kind'\)\?\.value !== 'weekly'\) return;/,
    'der Tag zieht mit der ersten Abholung mit, bis man selbst waehlt');
  assert.match(WASTE_SRC, /\$\{isEdit \? html`<div class="form-group">\n\s*\$\{foreign\(formSwitchRowHtml\(\{ label: t\('waste\.activeLabel'\)/,
    '"Aktiv" fragt nur ein bestehender Termin');
  assert.match(WASTE_SRC, /const active = panel\.querySelector\('#wsm-active'\)\?\.checked \?\? true;/, 'neu ist aktiv');
});

test('R24 P3-2: leere Abfallarten stehen in EINER Karte mit EINER Handlung', () => {
  const rest = { id: 1, name: 'Restmuell', icon: 'trash-2', color: '#6B7280', archived: 0 };
  const bio = { id: 2, name: 'Bio', icon: 'leaf', color: '#16A34A', archived: 0 };
  const glas = { id: 3, name: 'Glas', icon: 'wine', color: '#0D9488', archived: 0 };
  const alt = { id: 4, name: 'Alt', icon: 'box', color: '#000000', archived: 1 };
  const schedules = [{ id: 9, type_id: 1 }];
  const occurrences = [{ type_id: 3 }];
  assert.equal(__test.isUnscheduledType(rest, schedules, occurrences), false, 'mit Serie: eigene Karte');
  assert.equal(__test.isUnscheduledType(glas, schedules, occurrences), false, 'mit anstehender Abholung: eigene Karte');
  assert.equal(__test.isUnscheduledType(alt, schedules, occurrences), false, 'archiviert: eigene Karte zum Wiederherstellen');
  assert.equal(__test.isUnscheduledType(bio, schedules, occurrences), true);
  const html = markupOf(__test.unscheduledTypesHtml([bio, glas], false));
  assert.match(html, /waste\.typesWithoutSchedule/);
  assert.equal((html.match(/data-action="edit-type"/g) ?? []).length, 2, 'jeder Name oeffnet seine Art');
  assert.equal((html.match(/data-action="add-schedule"/g) ?? []).length, 1, 'EINE Handlung fuer alle');
  assert.doesNotMatch(html, /data-type-id/, 'sie fragt im Dialog nach der Art');
  assert.doesNotMatch(markupOf(__test.unscheduledTypesHtml([bio], true)), /<button/, 'bei `read` keine Knoepfe');
  assert.equal(markupOf(__test.unscheduledTypesHtml([])), '');
});

test('R24 P3-2: die Abholung von heute traegt "Heute rausstellen" als Etikett', async () => {
  // Derselbe Tagesschluessel wie im Code (Haushaltszone), nie toISOString().
  const { todayKey } = await import('../public/shared/date.js');
  const heute = markupOf(__test.occurrenceRowHtml({ key: 'k', type_id: 1, type_name: 'Restmuell', date_key: todayKey(), origins: [] }));
  assert.match(heute, /<span class="tag waste-today-tag">waste\.putOutToday<\/span>/);
  const morgen = markupOf(__test.occurrenceRowHtml({ key: 'k2', type_id: 1, type_name: 'Restmuell', date_key: '2099-01-01', origins: [] }));
  assert.doesNotMatch(morgen, /waste-today-tag/);
});


/* R24 S13 (Uebergabe S8, G2-Entsorgung-P3-2): seit die leeren Arten in EINER
 * Zeile "Ohne Termin" stehen, ist nicht jede Abfallart eine Karte. Hoch/
 * Runter zaehlte aber weiter ueber ALLE Arten: eine Karte vor einer leeren Art
 * tauschte mit ihr - unsichtbar, die Liste stand danach wie vorher -, und die
 * erste Karte bot "Nach oben" an, wenn eine leere Art vor ihr sortiert war.
 * Jetzt zaehlen und tauschen beide nur unter den Karten, die stehen. Die
 * leeren Arten brauchen keinen eigenen Sortierweg: sie haben keine Lage, bis
 * sie einen Termin bekommen - dann stehen sie an ihrem Platz und bekommen
 * das Menue. */
test('R24 S13: Hoch/Runter tauscht mit der naechsten stehenden Karte, nie mit einer Art ohne Termin', async () => {
  const before = { ...__test.state() };
  const type = (id, sort) => ({ id, name: `Art ${id}`, color: '#123456', icon: 'trash-2', sort_order: sort, archived: 0 });
  const puts = [];
  __test.setContainerForTest({ querySelector: () => null, querySelectorAll: () => [] });
  __test.setStateForTest({
    types: [type(1, 1), type(2, 2), type(3, 3)],
    schedules: [{ id: 11, type_id: 1 }, { id: 13, type_id: 3 }],
    occurrences: [],
  });
  globalThis.__apiStub = {
    put: async (path, body) => { puts.push([path, body.sort_order]); return { data: {} }; },
    get: async () => ({ data: [] }),
  };
  try {
    assert.ok(__test.isUnscheduledType(type(2, 2)), 'Art 2 steht in der Zeile "Ohne Termin"');
    await __test.moveType(3, 'up');
    assert.deepEqual(puts, [['/waste/types/3', 1], ['/waste/types/1', 3]],
      'Art 3 tauscht mit Art 1, der Karte darueber - nicht mit der unsichtbaren Art 2');
  } finally {
    delete globalThis.__apiStub;
    __test.setStateForTest(before);
  }
  const src = pageSource('waste');
  const render = src.slice(src.indexOf('function renderTypes('), src.indexOf('// Import sources'));
  assert.match(render, /listed\.map\(\(type, index\) => typeCardHtml\(type, index, listed\.length\)\)/,
    'Position und Grenzen des Menues zaehlen nur die stehenden Karten');
});

// --------------------------------------------------------------------------
// Phase 4 (Muell PR 2): die lit-Zwillinge der String-Helfer
// --------------------------------------------------------------------------

/**
 * Markup ohne die Unterschiede, die lit-html mitbringt und die der Browser nicht
 * sieht: Attribute sortiert (lit setzt gebundene hinter die statischen),
 * Leerraum zwischen Tags weg, Folgen von Leerraum als ein Zeichen.
 * @param {string} markup
 */
function canonical(markup) {
  return markup
    .replace(/<([a-z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*>/g, (_m, tag, attrs) => {
      const list = [...attrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)]
        .map(([, name, value = '']) => (value === '' ? name : `${name}="${value}"`)).sort();
      return `<${tag}${list.length ? ` ${list.join(' ')}` : ''}>`;
    })
    .replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim();
}

test('page frame twins: der Seitenrahmen der Entsorgung zeichnet, was die String-Helfer aus utils/page-layout.js bauen', async () => {
  const layout = await import('../public/utils/page-layout.js');
  const frame = await import('../public/pages/waste/shell.ts');
  const { html } = await import('lit-html');
  const section = (/** @type {string} */ name) => `<h2 class="u-section-title">${name}</h2><div id="${name}-list"></div>`;
  const sectionTpl = (/** @type {string} */ name) => html`<h2 class="u-section-title">${name}</h2><div id="${name}-list"></div>`;
  const strings = layout.renderAppPage({
    mode: 'dashboard', className: 'waste-page app-page--columns', legacyAlias: false,
    header: layout.renderPageHeader({ narrow: true, titleTools: true, title: layout.renderPageTitle('Titel'), actions: layout.renderPageActions('<button>m</button>') }),
    body: layout.renderPageBody({ content: layout.renderPageColumns({
      main: layout.renderListSection({ className: 'a', content: section('a') }),
      rail: [layout.renderListSection({ className: 'b', content: section('b') }), layout.renderListSection({ className: 'c', content: section('c') })].join('\n'),
    }) }),
    trailing: '<button class="page-fab">+</button>',
  });
  const twins = (/** @type {unknown} */ actions) => markupOf(frame.appPageFrame({
    mode: 'dashboard', className: 'waste-page app-page--columns',
    header: frame.pageHeaderFrame({ title: frame.pageTitleFrame('Titel'), actions }),
    body: frame.pageBodyFrame(frame.pageColumnsFrame({
      main: frame.listSectionFrame({ className: 'a', content: sectionTpl('a') }),
      rail: [frame.listSectionFrame({ className: 'b', content: sectionTpl('b') }), frame.listSectionFrame({ className: 'c', content: sectionTpl('c') })],
    })),
    trailing: html`<button class="page-fab">+</button>`,
  }));
  assert.equal(canonical(twins(frame.pageActionsFrame(html`<button>m</button>`))), canonical(strings));
  // Nur lesen: der Kopf ohne Werkzeugleiste, wie renderPageHeader mit leerem `actions`.
  const { nothing } = await import('lit-html');
  const readOnlyStrings = strings.replace(/\n?<div class="page-toolbar__actions">\n<button>m<\/button>\n<\/div>/, '');
  assert.notEqual(readOnlyStrings, strings, 'der Vergleich fuer `read` nimmt wirklich die Werkzeugleiste heraus');
  assert.equal(canonical(twins(nothing)), canonical(layout.renderAppPage({
    mode: 'dashboard', className: 'waste-page app-page--columns', legacyAlias: false,
    header: layout.renderPageHeader({ narrow: true, titleTools: true, title: layout.renderPageTitle('Titel'), actions: '' }),
    body: readOnlyStrings.slice(readOnlyStrings.indexOf('<div class="app-page__body">'), readOnlyStrings.lastIndexOf('<button class="page-fab">')),
    trailing: '<button class="page-fab">+</button>',
  })));
});

test('interval sentence twin: der Satz des Termin-Dialogs zeichnet, was intervalSentenceHtml baut', async () => {
  const { intervalSentenceHtml } = await import('../public/utils/interval-sentence.js');
  const { intervalSentenceTemplate } = await import('../public/pages/waste/dialogs/schedule.ts');
  const { html } = await import('lit-html');
  // Echte Saetze mit allen drei Teilen (vor, Satzzeichen, nach) und einem Zeichen,
  // das maskiert werden muss: der Schluessel-Stub von t() liefert nur "vor".
  const g = /** @type {any} */ (globalThis);
  g.__tDict = {
    'common.everyNWeeks_one': 'Jede {{count}}. Woche & mehr',
    'common.everyNWeeks_other': 'Alle {{count}} Wochen',
    'common.everyNMonths_other': 'Im {{count}}. Monat <neu>',
  };
  try {
    for (const key of ['common.everyNWeeks', 'common.everyNMonths', 'waste.unknownKey']) {
      for (const count of [1, 2, 5]) {
        const opts = { key, count, labelledBy: 'wsm-interval-label', className: 'wsm-interval-sentence' };
        assert.equal(
          canonical(markupOf(intervalSentenceTemplate({ ...opts, countPart: html`<input id="n">` }))),
          canonical(intervalSentenceHtml({ ...opts, countHtml: '<input id="n">' })),
          `${key} x ${count}`,
        );
      }
    }
    assert.match(markupOf(intervalSentenceTemplate({ key: 'common.everyNWeeks', count: 1, countPart: html``, labelledBy: 'l', className: 'c' })),
      /data-interval-part="suffix">\.<\/span>/, 'der Vergleich sieht wirklich ein Satzzeichen');
  } finally {
    delete g.__tDict;
  }
});
