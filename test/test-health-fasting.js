import test from 'node:test';
import assert from 'node:assert/strict';
import { fastingHelpHtml } from '../public/components/fasting-help.ts';
import { renderFastingStats } from '../public/components/health-fasting-insights.ts';
import {
  normalizeGoalHours,
  fastingTimerModel,
  fastingDialModel,
  formatFastingDuration,
  formatFastingClock,
  fastingClockModel,
  fastingDisplayModel,
  fastingServerDate,
  fastingServerClock,
  fastingCompletionCalendarHint,
  fastingHistoryQuery,
  fastingStatsQuery,
  shouldLoadFastingStats,
} from '../public/utils/health-fasting.ts';
import { withLocales } from './i18n-env.js';

test('journal filters stay out of stats requests and completion hints name their calendar', () => {
  const view = { self: 1, subject: 2, from: '2026-09-01', to: '2026-09-30' };
  assert.equal(fastingHistoryQuery(view), '?user_id=2&from=2026-09-01&to=2026-09-30');
  assert.equal(fastingStatsQuery(view), '?user_id=2');
  assert.equal(fastingCompletionCalendarHint('Europe/Prague'), 'health.fasting.completedFrom / health.fasting.completedTo: settings.timezoneLabel - Europe/Prague');
  assert.equal(fastingCompletionCalendarHint(''), '');
});

test('insights reload only when absent or after a failed request', () => {
  assert.equal(shouldLoadFastingStats(undefined, false), true);
  assert.equal(shouldLoadFastingStats(null, true), true);
  assert.equal(shouldLoadFastingStats({ currentStreak: 2 }, false), false);
});

test('help markup remains importable without a DOM and escapes labels with unique associations', () => {
  const first = fastingHelpHtml('<Goal>', ['Full guidance']), second = fastingHelpHtml('Goal', ['Full guidance']);
  assert.match(first, /^<yuvomi-fasting-help>/);
  assert.match(first, /<\/yuvomi-fasting-help>$/);
  assert.match(first, /&lt;Goal&gt;/);
  assert.match(first, /data-lucide="info"/);
  assert.notEqual(first.match(/id="([^"]+)"/)[1], second.match(/id="([^"]+)"/)[1]);
});

test('insights transport errors leave an explicit fallback instead of hiding the journal', () => {
  assert.equal(renderFastingStats(null), '');
  const fallback = renderFastingStats(null, { error: true });
  assert.match(fallback, /role="status"/);
  assert.match(fallback, /fasting-stats/);
});

test('partial weekly goal coverage pluralizes by recorded goals, not all fasts', () => {
  const empty = { count: 0, totalMinutes: 0, averageMinutes: 0 };
  const markup = renderFastingStats({
    allTime: empty, year: empty, last30Days: empty,
    currentStreak: 0, longestStreak: 0,
    weekly: [{ date: '2026-09-18', count: 2, totalMinutes: 120, goalMinutes: 60, goalCount: 1, hasRecord: true }],
  });
  assert.match(markup, /health\.fasting\.goalCoverage\{&quot;count&quot;:1,&quot;records&quot;:1,&quot;total&quot;:2\}/);
});

test('goal normalization accepts whole hours 1 through 336 and null', () => {
  assert.equal(normalizeGoalHours(null), null);
  assert.equal(normalizeGoalHours('16'), 960);
  assert.throws(() => normalizeGoalHours('16.5'), /whole hours/);
  assert.throws(() => normalizeGoalHours(337), /336/);
});

test('completed-entry defaults require a valid server clock', () => {
  assert.equal(fastingServerDate('2026-09-14T10:20:30.000Z').toISOString(), '2026-09-14T10:20:30.000Z');
  assert.throws(() => fastingServerDate(), /FASTING_SERVER_TIME_UNAVAILABLE/);
  assert.throws(() => fastingServerDate('not-a-date'), /FASTING_SERVER_TIME_UNAVAILABLE/);
});

test('derived server clock advances by device elapsed time after capture', () => {
  let deviceNow = Date.parse('2026-09-15T09:57:00.000Z');
  const serverNow = fastingServerClock('2026-09-15T10:00:00.000Z', () => deviceNow);

  assert.equal(serverNow(), Date.parse('2026-09-15T10:00:00.000Z'));
  deviceNow += 90_000;
  assert.equal(serverNow(), Date.parse('2026-09-15T10:01:30.000Z'));
});

test('display preference cannot count down without a goal and progress always fills forward', () => {
  const active = { start_at: '2026-01-01T00:00:00Z', goal_minutes: 60 };
  const now = Date.parse('2026-01-01T00:30:00Z');
  assert.equal(fastingDisplayModel(active, null, 'auto', now).mode, 'remaining');
  assert.equal(fastingDisplayModel(active, null, 'remaining', now).displaySeconds, 1800);
  assert.equal(fastingDisplayModel(active, null, 'elapsed', now).progress, 50);
  assert.equal(fastingDisplayModel({ ...active, goal_minutes: null }, null, 'remaining', now).mode, 'elapsed');
  const over = fastingDisplayModel(active, null, 'remaining', now + 3600000);
  assert.equal(over.displaySeconds, 0);
  assert.equal(over.overtime, 1800);
  assert.equal(over.progress, 100);
});


test('timer uses instants and marks an over-goal fast without stopping it', () => {
  const model = fastingTimerModel({
    startAt: '2026-09-13T08:00:00.000Z',
    goalMinutes: 960,
    now: new Date('2026-09-14T02:30:00.000Z'),
  });
  assert.deepEqual(model, {
    elapsedMinutes: 1110,
    dayCount: 0,
    goalReached: true,
    goalDeltaMinutes: 150,
  });
});

test('dial caps explicit segments at fourteen and zones only belong to day one', () => {
  const model = fastingDialModel({
    elapsedMinutes: 15 * 1440 + 90,
    goalMinutes: 14 * 1440,
    zoneMode: 'educational',
  });
  assert.equal(model.visibleDaySegments.length, 14);
  assert.equal(model.additionalDays, 1);
  assert.ok(model.zones.every((zone) => zone.day === 1));
});

test('dial reserves future goal days and uses neutral overlapping educational phases', () => {
  assert.equal(fastingDialModel({ elapsedMinutes: 60, goalMinutes: 4320 }).visibleDaySegments.length, 3);
  const zones = fastingDialModel({ zoneMode: 'educational' }).zones;
  assert.equal(zones[0].key, 'health.fasting.zoneMeal');
  assert.ok(zones[1].startMinute < zones[0].endMinute);
  assert.equal(fastingDialModel({ zoneMode: 'timer' }).zones.length, 0);
});

// Interface language and region are set apart (test/i18n-env.js), otherwise the
// test cannot see which of them supplies the word: with both left at `de` it
// compared against Intl('de'), and "1 Tg. 1 Std. 7 Min." under an English
// interface stayed green (#1365). The word belongs to the person, the number to
// the household.
test('duration formatter preserves days and minutes in the interface language with region digits', async () => {
  const duration = 25 * 60 + 7;
  await withLocales({ language: 'en', region: 'de-DE' }, () => {
    assert.equal(formatFastingDuration(duration), '1 day 1 hr 7 min');
    assert.equal(formatFastingDuration(1000 * 24 * 60 + 60), '1.000 days 1 hr', 'grouping from the region');
    assert.equal(formatFastingDuration(0), '0 min');
  });
  await withLocales({ language: 'de', region: 'de-DE' }, () => {
    assert.equal(formatFastingDuration(duration), '1 Tg. 1 Std. 7 Min.');
  });
  await withLocales({ language: 'en', region: 'ar-SA' }, () => {
    assert.equal(formatFastingDuration(duration), '١ day ١ hr ٧ min');
  });
  await withLocales({ language: 'fr', region: 'de-CH' }, () => {
    assert.equal(formatFastingDuration(1000 * 24 * 60 + 60), "1'000\u202fj 1\u202fh");
  });
});

test('clock ticks within the first minute and never wraps total hours', () => {
  assert.equal(formatFastingClock(1), '00:00:01');
  assert.equal(formatFastingClock(3661), '01:01:01');
  assert.equal(formatFastingClock(360061), '100:01:01');
  assert.equal(formatFastingClock(-1), '00:00:00');
});

test('running and idle clocks use their own anchors and expose remaining goal time', () => {
  const now = Date.parse('2026-09-14T10:00:01Z');
  const active = { start_at: '2026-09-13T08:00:00Z', goal_minutes: 2880 };
  const running = fastingClockModel(active, null, now);
  assert.equal(running.seconds, 93601);
  assert.equal(running.days, 1);
  assert.equal(running.remaining, 79199);
  assert.equal(running.reached, false);
  const completed = fastingClockModel(null, { end_at: '2026-09-14T10:00:00Z' }, now);
  assert.equal(completed.seconds, 1);
  assert.equal(completed.remaining, null);
  assert.equal(fastingClockModel(null, null, now).hasAnchor, false);
  assert.equal(fastingClockModel({ ...active, goal_minutes: 60 }, null, now).reached, true);
});

/* DER FASTEN-RING (Critique 2026-09-26, A6 P2-3): einmal gebaut, danach wandert
 * nur die Laenge der Spur - frueher schrieb der Takt jede Minute das ganze SVG
 * neu, eine Transition konnte so nie greifen. Gemessen wird ueber den AUFRUFER
 * (updateFastingClock), nicht ueber den Helfer allein: der Takt ist es, der
 * neu baut oder nicht. Die Stubs zaehlen, wie oft der Ring-Traeger geleert wird. */
function dialHost() {
  const host = {
    dataset: {}, rebuilds: 0, traces: [],
    replaceChildren() { host.rebuilds += 1; host.traces = []; },
    insertAdjacentHTML(_where, html) {
      host.html = html;
      host.traces = [...html.matchAll(/<circle class="(fasting-dial__trace[^"]*)"[^>]*stroke-dasharray="([^"]+)"/g)]
        .map(([, cls, dash]) => {
          const classes = new Set(cls.split(' '));
          const attrs = new Map([['stroke-dasharray', dash]]);
          return {
            getAttribute: (n) => attrs.get(n) ?? null,
            setAttribute: (n, v) => { attrs.set(n, String(v)); },
            classList: { toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); }, contains: (c) => classes.has(c) },
          };
        });
    },
    querySelectorAll: (sel) => (sel === '.fasting-dial__trace' ? host.traces : []),
  };
  return host;
}

function clockRoot(dial) {
  const node = () => ({ hidden: false, textContent: '00:00:00', dataset: {}, style: { setProperty() {} } });
  const parts = {
    '[data-fasting-timer]': node(), '[data-fasting-clock-label]': node(), '[data-fasting-days]': node(),
    '[data-fasting-announcement]': node(), '.fasting-clock-switch': node(), '[data-fasting-progress]': node(),
    '[data-fasting-segments]': dial,
  };
  return { parts, querySelector: (sel) => parts[sel] ?? null, querySelectorAll: () => [] };
}

/** The stand-in as the clock takes it: it reads through querySelector(All) only. @param {unknown} root */
const asRoot = (root) => /** @type {HTMLElement} */ (root);
const NO_FASTS = { count: 0, totalMinutes: 0, averageMinutes: 0 };

test('the fasting dial is built once and only its trace length moves with the clock', async () => {
  {
    const { updateFastingClock } = await import('../public/components/fasting-controls.ts');
    const dial = dialHost();
    const root = clockRoot(dial);
    const start = Date.parse('2026-09-26T00:00:00Z');
    const active = { start_at: new Date(start).toISOString(), goal_minutes: 960 };
    const RealNow = Date.now;
    try {
      Date.now = () => start + 2 * 3600e3;
      updateFastingClock(asRoot(root), active, null, {});
      assert.equal(dial.rebuilds, 1, 'the first tick builds the dial');
      const first = dial.traces[0].getAttribute('stroke-dasharray');
      Date.now = () => start + 2 * 3600e3 + 1000;
      updateFastingClock(asRoot(root), active, null, {});
      Date.now = () => start + 3 * 3600e3;
      updateFastingClock(asRoot(root), active, null, {});
      assert.equal(dial.rebuilds, 1, 'later ticks of the same shape do not rewrite the SVG');
      assert.notEqual(dial.traces[0].getAttribute('stroke-dasharray'), first, 'the trace length follows the clock');
      assert.match(dial.traces[0].getAttribute('stroke-dasharray'), /^12\.5 87\.5$/, '3 h of a one-day dial');
    } finally { Date.now = RealNow; }
  }
});

test('a resting fasting clock shows no zeros, no day and no elapsed/remaining switch', async () => {
  {
    const { updateFastingClock } = await import('../public/components/fasting-controls.ts');
    const root = clockRoot(dialHost());
    updateFastingClock(asRoot(root), null, null, {});
    assert.equal(root.parts['[data-fasting-timer]'].hidden, true, 'no fast ever: no 00:00:00');
    assert.equal(root.parts['[data-fasting-days]'].hidden, true, 'no running fast: no "day 0"');
    assert.equal(root.parts['.fasting-clock-switch'].hidden, true, 'nothing to switch while resting');
    assert.equal(root.parts['[data-fasting-announcement]'].textContent, '', 'no "since last fast: 00:00:00"');
    assert.ok(!/00:00:00/.test(root.parts['[data-fasting-timer]'].textContent));
    // Gegenprobe: laeuft ein Fasten, ist alles wieder da.
    const running = clockRoot(dialHost());
    updateFastingClock(asRoot(running), { start_at: new Date(Date.now() - 3600e3).toISOString(), goal_minutes: 960 }, null, {});
    assert.equal(running.parts['[data-fasting-timer]'].hidden, false);
    assert.equal(running.parts['[data-fasting-days]'].hidden, false);
    assert.equal(running.parts['.fasting-clock-switch'].hidden, false);
    // Nach einem Fasten zaehlt die Zeit seitdem, aber es gibt keinen Fastentag.
    const since = clockRoot(dialHost());
    updateFastingClock(asRoot(since), null, { end_at: new Date(Date.now() - 3600e3).toISOString() }, {});
    assert.equal(since.parts['[data-fasting-timer]'].hidden, false);
    assert.match(since.parts['[data-fasting-timer]'].textContent, /^01:00:0\d$/);
    assert.equal(since.parts['[data-fasting-days]'].hidden, true);
  }
});

test('the fasting day is an ordinal: the first day of a fast reads "day 1", never "day 0"', async () => {
  // Critique 2026-09-26: eine Stunde nach dem Start stand "Tag 0". Das Modell
  // zaehlt VOLLE Tage (`days`, 0 am ersten Tag) - die Anzeige nennt den
  // laufenden Tag und rechnet deshalb eins drauf.
  const { updateFastingClock } = await import('../public/components/fasting-controls.ts');
  const start = Date.parse('2026-09-26T08:00:00Z');
  const active = { start_at: new Date(start).toISOString(), goal_minutes: 2880 };
  const RealNow = Date.now;
  const dayAt = /** @param {number} hours */ (hours) => {
    Date.now = () => start + hours * 3600e3;
    const root = clockRoot(dialHost());
    updateFastingClock(asRoot(root), active, null, {});
    return root.parts['[data-fasting-days]'].textContent;
  };
  try {
    assert.equal(dayAt(1), 'health.fasting.elapsedDays{"days":1}', 'first hour: day 1');
    assert.equal(dayAt(23.9), 'health.fasting.elapsedDays{"days":1}', 'still the first day');
    assert.equal(dayAt(24), 'health.fasting.elapsedDays{"days":2}', 'after 24 h the second day begins');
    assert.equal(dayAt(49), 'health.fasting.elapsedDays{"days":3}');
  } finally { Date.now = RealNow; }
});

// ---------------------------------------------------------------------------
// Kanon D6 (Runde 7, Re-Critique 2026-09-27 A6 P2-5): Fasten spricht die
// Grammatik der Gesundheit - Personen-Pille, Schalter, kein Doppelname.
// ---------------------------------------------------------------------------

const { fastingPreferencesHtml } = await import('../public/components/fasting-controls.ts');
const { withHealth } = await import('./health-harness.js');
const { sheet } = await import('./css-cascade.js');

/* Die Fastenseite, wie die Gesundheit sie zeichnet (test/health-harness.js):
 * zwei Personen im Haushalt, ein beendetes Fasten im Verlauf - oder keins. */
const FAST = { id: 11, revision: 1, start_at: '2026-06-10T18:00:00Z', end_at: '2026-06-11T10:00:00Z', start_tzid: 'America/New_York', goal_minutes: 960, rating: 4 };
const fastenSeite = /** @param {{ active?: Record<string, unknown> | null, history?: Array<Record<string, unknown>> }} [opts] */ ({ active = null, history = [FAST] } = {}) => ({
  route: '/health/fasting', capabilities: { health_use_fasting: 'allow' },
  answers: {
    '/family/members': { data: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Bo' }] },
    '/health/fasting/state': { data: { active, history, canWrite: true, settings: {} } },
    '/health/fasting/stats': { data: { allTime: { count: history.length }, year: {}, last30Days: {}, weekly: [] } },
  },
});
const fastenWurzel = (container) => {
  const root = container.querySelector('[data-fasting-shell]')?.parentElement;
  assert.ok(root, 'das Fasten ist gezeichnet');
  return root;
};

test('fasting reminders are switches (role=switch on the shared .toggle track), not bare checkboxes', () => {
  const html = fastingPreferencesHtml({ default_goal_minutes: 16 * 60, remind_goal: true, remind_next_start: false });
  for (const hook of ['data-fasting-remind-goal', 'data-fasting-remind-next']) {
    const input = html.match(new RegExp(`<input[^>]*${hook}[^>]*>`))?.[0];
    assert.ok(input, `${hook} fehlt`);
    assert.match(input, /role="switch"/, `${hook} ist kein Schalter`);
    const row = html.slice(html.lastIndexOf('<label', html.indexOf(hook)), html.indexOf('</label>', html.indexOf(hook)));
    assert.match(row, /class="toggle-row toggle-row--switch"/, `${hook} steht nicht in der geteilten Schalterzeile`);
    assert.match(row, /toggle__track/, `${hook} hat keine .toggle-Bahn`);
  }
  assert.match(html.match(/<input[^>]*data-fasting-remind-goal[^>]*>/)[0], /\bchecked\b/);
  assert.doesNotMatch(html.match(/<input[^>]*data-fasting-remind-next[^>]*>/)[0], /\bchecked\b/);
});

// Sichtbarer Text einer Ueberschrift: Tags wiederholt entfernen, bis nichts mehr
// greift - ein einzelner replace-Lauf liesse verschachtelte Reste stehen.
/** @param {string} markup */
function textOf(markup) {
  let text = markup;
  let prev;
  do { prev = text; text = text.replace(/<[^<>]*>/g, ''); } while (text !== prev);
  return text.replace(/[<>]/g, '').trim();
}

test('a fasting help button never repeats the heading it explains (no "Your goal, button Your goal")', () => {
  const html = fastingPreferencesHtml({}) + renderFastingStats({ allTime: NO_FASTS, year: NO_FASTS, last30Days: NO_FASTS, currentStreak: 0, longestStreak: 0, weekly: [] });
  const headings = [...html.matchAll(/<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/g)];
  assert.ok(headings.length >= 3, 'Ueberschriften nicht gefunden - der Test misst nichts');
  for (const [, tag, inner] of headings) {
    assert.doesNotMatch(inner, /<button|yuvomi-fasting-help/, `<${tag}> enthaelt den Infoknopf - sein Name wird Teil der Ueberschrift`);
  }
  for (const button of html.matchAll(/<button class="fasting-help__button"[^>]*aria-label="([^"]*)"/g)) {
    const name = button[1];
    assert.ok(!headings.some(([, , inner]) => textOf(inner) === name),
      `der Infoknopf "${name}" heisst wie seine Ueberschrift`);
  }
  // Die Presets nennt die Ueberschrift per aria-labelledby, nicht ein zweites Mal als Text.
  // Seit R14 P3 eine .segmented-Leiste (radiogroup) statt einer Knopfgruppe.
  assert.match(html, /class="segmented fasting-presets" role="radiogroup" aria-labelledby="[^"]+"/);
});

test('fasting picks the person with the shared health pill, not a full-width native select', async () => {
  await withHealth(fastenSeite(), ({ container }) => {
    const kopf = /** @type {import('./fake-dom.js').FakeElement} */ (container.querySelector('[data-fasting-shell]'));
    assert.equal(kopf.querySelectorAll('select').length, 0, 'natives Personen-Select ist zurueck');
    const pille = kopf.querySelectorAll('.health-person-switcher');
    assert.equal(pille.length, 1, 'das Fasten nutzt die Pille der Gesundheit');
    assert.match(/** @type {string} */ (/** @type {import('./fake-dom.js').FakeElement} */ (pille[0].querySelector('.health-person-switcher__trigger')).getAttribute('aria-label')), /^health\.fasting\.person: Ada/, 'mit dem eigenen Label, die eigene Person gewaehlt');
  });
});

/* R14 P3 (A6 P2-1): FASTEN SPRICHT DEN DIALEKT DER GESUNDHEIT. Ohne je gefastet
 * zu haben zeigte die Seite 9 Nullwerte und 7 „Kein Eintrag"-Kaesten; die
 * Einstellungen (2 Schalter, 2 Selects) standen mitten im Inhalt, die Ziel-Chips
 * toggelten btn--primary/secondary, der Verlauf trug Textknoepfe ohne Objekt
 * und den rohen tzid je Zeile, der Filter zwei native Datumsfelder und den
 * Hinweis „Zeitzone des Haushalts - Europe/Berlin". */
test('R14 P3: ohne ein einziges Fasten EIN Leerzustand - keine Statistik, kein Filter', async () => {
  const { fastingSections } = await import('../public/utils/health-fasting.ts');
  const leer = fastingSections({ active: null, stats: { allTime: { count: 0 } }, statsError: false, rows: [], filtered: false });
  assert.deepEqual(leer, { stats: false, history: false, empty: true });
  const laeuft = fastingSections({ active: { id: 1 }, stats: { allTime: { count: 0 } }, statsError: false, rows: [], filtered: false });
  assert.equal(laeuft.stats, false, 'ein laufendes erstes Fasten hat noch keine Statistik');
  assert.deepEqual(fastingSections({ active: null, stats: { allTime: { count: 1 } }, statsError: false, rows: [{ id: 1 }], filtered: false }),
    { stats: true, history: true, empty: false });
  assert.deepEqual(fastingSections({ active: null, stats: { allTime: { count: 3 } }, statsError: false, rows: [], filtered: true }),
    { stats: true, history: true, empty: false }, 'ein Filter ohne Treffer behaelt seinen Filter');
  assert.equal(fastingSections({ active: null, stats: null, statsError: true, rows: [{ id: 1 }], filtered: false }).stats, true,
    'ein Ladefehler bleibt als Hinweis sichtbar');
});

test('R14 P3: Ziel als .segmented, Einstellungen im Blatt, Verlauf mit row-action, Kanon-Datumsfeld, kein tzid', () => {
  const html = fastingPreferencesHtml({ default_goal_minutes: 16 * 60 });
  const bar = html.match(/<div class="segmented fasting-presets" role="radiogroup" aria-labelledby="[^"]+">([\s\S]*?)<\/div>/);
  assert.ok(bar, 'die Ziel-Wahl ist eine .segmented-Leiste mit radiogroup');
  const items = [...bar[1].matchAll(/<button type="button" class="segmented__item([^"]*)" role="radio" aria-checked="(true|false)"[^>]*data-tab-id="([^"]*)"/g)];
  assert.ok(items.length >= 3, 'Segmente mit role=radio und data-tab-id');
  assert.deepEqual(items.filter((m) => m[2] === 'true').map((m) => m[3]), ['16'], 'genau das gewaehlte Ziel ist gecheckt');
  assert.doesNotMatch(html, /btn--primary|aria-pressed/, 'kein Knopf-Umfaerben als Auswahl');
});

test('R14 P3: am gezeichneten Fasten - Kanon-Datumsfeld, row-action mit Objektname, kein tzid, Einstellungen im Blatt', async () => {
  await withHealth(fastenSeite(), ({ container }) => {
    const root = fastenWurzel(container);
    assert.equal(root.querySelectorAll('input[type="date"]').length, 0, 'native Datumsfelder');
    assert.equal(root.querySelectorAll('yuvomi-datepicker[data-fasting-from]').length, 1, 'der Filter nimmt das Kanon-Datumsfeld');
    assert.doesNotMatch(root.textContent, /health\.fasting\.completionCalendarHint|America\/New_York/, 'kein Zonen-Hinweis, kein roher tzid');
    const zeile = root.querySelectorAll('.fasting-history__row');
    assert.equal(zeile.length, 1, 'das Fasten steht im Verlauf');
    // #1800: Loeschen steht im Mehr-Knopf, der das Fasten nennt.
    for (const [knopf, schluessel] of [['[data-fast-edit="11"]', 'common.editNamed'], ['.row-action--more', 'common.moreActionsNamed']]) {
      const el = zeile[0].querySelector(knopf);
      assert.ok(el, `${knopf} in der Zeile`);
      assert.ok(el.classList.contains('row-action'), `${knopf} ist eine row-action`);
      assert.match(el.getAttribute('aria-label'), new RegExp(`^${schluessel.replace('.', '\\.')}\\{"name":"health\\.fasting\\.title \\d`), `${knopf} nennt das Fasten`);
    }
    const loeschen = zeile[0].querySelector('[data-fast-delete="11"]');
    assert.ok(loeschen?.classList.contains('popover-menu__item--danger'), 'Loeschen ist der Gefahr-Eintrag im Menue');
    assert.ok(!loeschen.classList.contains('row-action'), 'kein dauerhaft sichtbarer Papierkorb');
    assert.equal(root.querySelectorAll('[data-fasting-preferences]').length, 0, 'die Einstellungen stehen nicht mitten im Inhalt');
    assert.equal(root.querySelectorAll('[data-fasting-settings]').length, 1, 'ein Weg ins Einstellungsblatt');
  });
});

// Critique 2026-10-16: vor dem ersten Fasten stand ein 254px-Ring ohne Wert als
// Held, der Leerzustand des Verlaufs lag unter der Tab-Leiste (y=676). Ohne
// laufendes und ohne letztes Fasten faellt der Ring weg (Verlauf bei y=366).
test('Fasten leer: kein leerer Ring als Held (Critique 2026-10-16)', async () => {
  const css = sheet('health.css');
  const held = /** @param {Parameters<typeof fastenSeite>[0]} stand */ async (stand) => withHealth(fastenSeite(stand), ({ container }) => {
    const hero = fastenWurzel(container).querySelector('section.fasting-hero');
    assert.ok(hero, 'die Heldenkarte ist gezeichnet');
    return { idle: hero.classList.contains('fasting-hero--idle'), ring: css.value(hero.querySelector('.fasting-dial'), 'display') };
  });
  assert.deepEqual(await held({ history: [] }), { idle: true, ring: 'none' }, 'ohne laufendes und ohne letztes Fasten kein Ring');
  const nachFasten = await held({ history: [FAST] });
  assert.equal(nachFasten.idle, false, 'nach einem Fasten steht der Ring');
  assert.notEqual(nachFasten.ring, 'none');
  const laeuft = await held({ history: [], active: { id: 12, revision: 1, start_at: '2026-06-11T18:00:00Z', start_tzid: 'Europe/Berlin', goal_minutes: 960 } });
  assert.equal(laeuft.idle, false, 'ein laufendes erstes Fasten zeigt seinen Ring');
  assert.notEqual(laeuft.ring, 'none');
});

// Die Ziel-Leiste auf der gezeichneten Seite: die gleitende Kapsel wie jede
// Segmentleiste, die Wahl faerbt keinen Knopf um.
test('R14 P3: die gezeichnete Ziel-Leiste traegt die Kapsel, die Wahl ist ein Radio, kein umgefaerbter Knopf', async () => {
  await withHealth({ ...fastenSeite(), writes: Object.fromEntries(['put', 'patch', 'post'].map((m) => [m, async (_p, body) => ({ data: { .../** @type {Record<string, unknown>} */ (body) } })])) }, async ({ container }) => {
    const leiste = fastenWurzel(container).querySelector('[data-fasting-goal-host] .fasting-presets');
    assert.ok(leiste, 'Reichweite: die Ziel-Leiste steht');
    assert.ok(leiste.classList.contains('has-seg-indicator'), 'die Leiste traegt die gleitende Kapsel');
    assert.equal(leiste.querySelectorAll(':scope > .seg-indicator').length, 1, 'genau eine Kapsel');
    leiste.querySelector('[data-fasting-preset="16"]').click();
    // Im Moment der Wahl, vor dem Speichern: die Leiste markiert per Radio.
    assert.deepEqual(leiste.querySelectorAll('[aria-checked="true"]').map(/** @param {import('./fake-dom.js').FakeElement} b */ (b) => b.getAttribute('data-tab-id')), ['16'], 'gewaehlt ist das Ziel');
    assert.equal(leiste.querySelectorAll('.btn--primary, [aria-pressed]').length, 0, 'kein Knopf-Umfaerben als Auswahl');
    await new Promise((r) => setTimeout(r, 20));
  });
});

// Der Ring an der gezeichneten Seite, durch die Kaskade des Fastenblatts.
test('the fasting ring is a real stroke with round ends whose trace moves by transition', async () => {
  const { DESKTOP, stylesheet } = await import('./css-cascade.js');
  const { readFileSync } = await import('./read-source.js');
  const css = sheet('fasting-controls.css');
  const blatt = /** @param {string} name */ (name) => readFileSync(new URL(`../public/styles/${name}`, import.meta.url), 'utf8');
  const mitReset = stylesheet('../public/styles/health.css', `${blatt('reset.css')}\n${blatt('health.css')}`);
  await withHealth(fastenSeite(), async ({ container }) => {
    const spur = fastenWurzel(container).querySelector('.fasting-dial__svg circle.fasting-dial__trace');
    assert.ok(spur, 'Reichweite: die Spur des Rings ist gezeichnet');
    const ruhig = { env: { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-reduced-motion': 'reduce' } } };
    assert.ok(Number(css.value(spur, 'stroke-width', { env: DESKTOP })) >= 8, 'stroke of about 10/120, not a 3/120 hairline');
    assert.equal(css.value(spur, 'stroke-linecap', { env: DESKTOP }), 'round');
    const dauer = /^stroke-dasharray\s+(\d+)ms\s+\S/.exec(css.value(spur, 'transition', { env: DESKTOP }) ?? '');
    assert.ok(dauer && Number(dauer[1]) > 0, 'the trace moves by transition, on the token scale');
    assert.equal(css.value(spur, 'transition', ruhig), 'none', 'reduced motion: the trace jumps');
    // `hidden` muss gegen die display-Regeln der Traeger gewinnen, sonst bleibt
    // der Ruhezustand bei Nullen stehen, obwohl das Attribut gesetzt ist.
    // Seit R21 S9a die EINE globale [hidden]-Regel (reset.css, D13), gerechnet
    // mit dem Blatt, das den Uhrteilen ihr display gibt.
    const tage = fastenWurzel(container).querySelector('[data-fasting-days]');
    assert.ok(tage, 'Reichweite: die Tageszahl der Uhr steht');
    // Die Kaskade merkt sich den Wert je Element: zwei Elemente, nicht eins umgeschaltet.
    tage.setAttribute('hidden', '');
    assert.equal(mitReset.value(tage, 'display', { env: DESKTOP }), 'none', '[hidden] hides the clock parts');
    const { parseHtml } = await import('./fake-dom.js');
    const sichtbar = parseHtml('<div><span class="fasting-dial__days"></span></div>').children[0].children[0];
    assert.equal(mitReset.value(sichtbar, 'display', { env: DESKTOP }), 'block', 'sichtbar traegt sie ihr display');
  });
});
