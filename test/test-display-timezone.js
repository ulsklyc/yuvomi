/**
 * Modul: Anzeigezone (#829 Teil 3)
 * Zweck: Die Anzeige folgt der Haushaltszone statt der des Browsers - und die
 *        Regel, die entscheidet, WAS umgerechnet wird.
 *
 *        Teil 1+2 (v2.34.0) haben die fuenf serverseitigen Uhren auf
 *        `householdTimeZone(database)` zusammengefuehrt. Die sechste war die
 *        Anzeige: der Browser rechnet einen extern synchronisierten Termin
 *        (Instant, `…Z`) in SEINE Zone um, waehrend ein von Hand angelegter
 *        (zonenlose Wanduhrzeit) stehenbleibt. Zwei Termine derselben Uhrzeit
 *        landeten so auf zwei verschiedenen Zeiten - aber nur auf einem Geraet,
 *        das nicht in der Zone des Haushalts steht.
 *
 *        Deckt ab:
 *          - die Regel: umgerechnet wird nur, was seine Zone SELBST traegt
 *            (Gegenprobe: eine Wanduhrzeit, die faelschlich umgerechnet wuerde,
 *            zeigte eine andere Zahl als die eingetippte)
 *          - ohne Einstellung aendert sich nichts - Bestandshaushalte behalten
 *            exakt das Browser-Verhalten
 *          - `todayKey()` ist der Tag der Haushaltszone, nicht der des Browsers
 *          - `toLocalDateKey`/`parseLocalDateKey` bleiben ein Paar: der
 *            Round-Trip darf die Zone NICHT sehen, sonst kippt jeder Datums-Key
 *          - die Verbraucher folgen ihr: die Formatierer aus i18n.ts, Tag und
 *            Uhrzeit eines Termins, Router und Einstellungsblatt
 *
 *        Dass kein Frontend-Modul sich eine zweite Uhr baut, halten die harten
 *        Lint-Regeln BROWSER-CLOCK und ZONE-FORMATTER
 *        (scripts/oxlint-rules/browser-clock.mjs). Dass die Gesundheits-Dialoge
 *        ihr "jetzt" aus der Haushaltszone nehmen, misst test:health-nav.
 *
 *        Die Browser-Zone wird explizit gesetzt. In der UTC-CI faellt kein
 *        Kalendertag um, ein Test ohne Vorgabe waere gruen und blind - dieselbe
 *        Falle wie bei test-household-timezone.js und
 *        test-calendar-timezone-window.js (#824).
 * Ausfuehren: npm run test:display-timezone
 */
process.env.TZ = 'America/Toronto';   // UTC-5/-4: ein Abend-Instant faellt hier auf den Vortag

import test from 'node:test';
import assert from 'node:assert/strict';
import { settle, withStage } from './overview-harness/stage.js';
import { useLivePublic } from './live-public-loader.js';

useLivePublic();

const tz = await import('../public/shared/timezone.ts');
test('explicit recorded zone retains fold offset and rejects a missing local hour', () => {
  assert.equal(typeof tz.wallTimeInstant, 'function');
  assert.equal(tz.wallTimeInstant('2025-10-26T02:35:00', 'Europe/Prague', '2025-10-26T01:30:00Z'), '2025-10-26T01:35:00.000Z');
  assert.equal(tz.wallTimeInstant('2025-10-26T02:35:00', 'Europe/Prague', '2025-10-26T00:30:00Z'), '2025-10-26T00:35:00.000Z');
  assert.throws(() => tz.wallTimeInstant('2025-03-30T02:30:00', 'Europe/Prague'), /wall time/);
  assert.equal(tz.wallTimeValue('2025-10-26T01:30:00.123Z', 'Europe/Prague'), '2025-10-26T02:30:00');
  assert.equal(tz.wallTimeInstant('2025-10-26T02:30:00', 'Europe/Prague', '2025-10-26T01:30:00.123Z'), '2025-10-26T01:30:00.123Z');
});
const dateUtils = await import('../public/shared/date.ts');

const {
  displayTimeZone, hasExplicitZone, isInstant, isValidTimeZone,
  setDisplayTimeZone, todayKey, zonedDateKey, zonedFields, zonedTimeKey, zonedWeekday,
} = tz;

// localStorage gibt es in Node nicht; setDisplayTimeZone haelt den Wert deshalb
// zusaetzlich im Prozess-Cache. Genau dieser Rueckfall wird hier benutzt.
const withZone = (zone, fn) => {
  setDisplayTimeZone(zone);
  try { return fn(); } finally { setDisplayTimeZone(null); }
};

// --------------------------------------------------------
// Die Regel: umgerechnet wird nur, was seine Zone selbst traegt
// --------------------------------------------------------

test('hasExplicitZone trennt die zwei Speicherformen in start_datetime', () => {
  assert.equal(hasExplicitZone('2026-08-21T19:00:00Z'), true);
  assert.equal(hasExplicitZone('2026-08-21T19:00:00+02:00'), true);
  assert.equal(hasExplicitZone('2026-08-21T19:00:00+0200'), true);
  // Die andere Form: zonenlose Wanduhrzeit, wie der Termin-Dialog sie schreibt.
  assert.equal(hasExplicitZone('2026-08-21T19:00'), false);
  assert.equal(hasExplicitZone('2026-08-21'), false);
});

test('isInstant: nur Date, Zahl und zonenbehafteter String sind Zeitpunkte', () => {
  assert.equal(isInstant(new Date()), true);
  assert.equal(isInstant(1_755_800_000_000), true);
  assert.equal(isInstant('2026-08-21T19:00:00Z'), true);
  assert.equal(isInstant('2026-08-21T19:00'), false);
  assert.equal(isInstant('2026-08-21'), false);
});

test('eine zonenlose Wanduhrzeit wird GELESEN, nicht gerechnet', () => {
  // Der Kern der Regel. Wer "19:00" eingetippt hat, meinte 19:00 - in jeder
  // Zone. Eine Umrechnung machte daraus eine andere Zahl.
  withZone('Asia/Tokyo', () => {
    assert.equal(zonedTimeKey('2026-08-21T19:00'), '19:00');
    assert.equal(zonedDateKey('2026-08-21T19:00'), '2026-08-21');
  });
  // Gegenprobe mit einer Zone auf der anderen Seite von UTC: dieselbe Antwort.
  // Ohne diese Haelfte koennte der Test auch gruen sein, wenn Tokio zufaellig
  // die Zone waere, in der die Rechnung aufgeht.
  withZone('America/Los_Angeles', () => {
    assert.equal(zonedTimeKey('2026-08-21T19:00'), '19:00');
    assert.equal(zonedDateKey('2026-08-21T19:00'), '2026-08-21');
  });
});

test('ein reines Datum hat keine Uhrzeit und bleibt in jeder Zone derselbe Tag', () => {
  for (const zone of ['Asia/Tokyo', 'America/Los_Angeles', 'UTC', 'Pacific/Kiritimati']) {
    withZone(zone, () => {
      assert.equal(zonedDateKey('2026-08-21'), '2026-08-21', `Zone ${zone}`);
    });
  }
});

test('ein Instant wird in die Anzeigezone umgerechnet', () => {
  // 2026-08-21T23:30Z ist in Tokio bereits der 22. um 08:30.
  withZone('Asia/Tokyo', () => {
    assert.equal(zonedDateKey('2026-08-21T23:30:00Z'), '2026-08-22');
    assert.equal(zonedTimeKey('2026-08-21T23:30:00Z'), '08:30');
  });
  // ...und in Los Angeles noch der 21. um 16:30.
  withZone('America/Los_Angeles', () => {
    assert.equal(zonedDateKey('2026-08-21T23:30:00Z'), '2026-08-21');
    assert.equal(zonedTimeKey('2026-08-21T23:30:00Z'), '16:30');
  });
});

test('derselbe Zeitpunkt aus beiden Speicherformen zeigt dieselbe Uhrzeit', () => {
  // Das ist die Zusicherung, um die es #829 geht. Ein Termin um 19:00 Berliner
  // Zeit, einmal lokal angelegt (Wanduhr) und einmal ueber Google
  // hereinsynchronisiert (Instant), muss auf demselben Schirm dieselbe Uhrzeit
  // zeigen - auch wenn der Browser in Toronto steht.
  withZone('Europe/Berlin', () => {
    assert.equal(zonedTimeKey('2026-08-21T19:00'), '19:00');
    assert.equal(zonedTimeKey('2026-08-21T17:00:00Z'), '19:00');   // Sommerzeit: UTC+2
  });
});

test('ueber die DST-Grenze folgt der Offset der Zone, nicht einem Fixwert', () => {
  withZone('Europe/Berlin', () => {
    assert.equal(zonedTimeKey('2026-01-15T17:00:00Z'), '18:00');   // Winter: UTC+1
    assert.equal(zonedTimeKey('2026-07-15T17:00:00Z'), '19:00');   // Sommer: UTC+2
  });
});

// --------------------------------------------------------
// Ohne Einstellung aendert sich nichts
// --------------------------------------------------------

test('ohne Einstellung ist die Anzeigezone null - also die des Browsers', () => {
  setDisplayTimeZone(null);
  assert.equal(displayTimeZone(), null);
  // process.env.TZ ist America/Toronto: 23:30Z ist dort der 21. um 19:30.
  assert.equal(zonedDateKey('2026-08-21T23:30:00Z'), '2026-08-21');
  assert.equal(zonedTimeKey('2026-08-21T23:30:00Z'), '19:30');
});

test('ohne Einstellung liefert zonedFields exakt die Browser-Getter', () => {
  setDisplayTimeZone(null);
  const d = new Date('2026-08-21T23:30:45Z');
  assert.deepEqual(zonedFields(d), {
    year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(),
    hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds(),
  });
});

test('eine unbekannte oder unsinnige Zone faellt zurueck statt zu werfen', () => {
  setDisplayTimeZone('Mars/Olympus_Mons');
  assert.equal(displayTimeZone(), null);
  setDisplayTimeZone('');
  assert.equal(displayTimeZone(), null);
  setDisplayTimeZone(undefined);
  assert.equal(displayTimeZone(), null);
  assert.equal(isValidTimeZone('Europe/Berlin'), true);
  assert.equal(isValidTimeZone('nonsense'), false);
});

// --------------------------------------------------------
// todayKey - die Frage an die Uhr
// --------------------------------------------------------

test('todayKey liefert den Tag der Haushaltszone, nicht den des Browsers', () => {
  // 2026-08-22T02:30Z: in Toronto (Browser) noch der 21. um 22:30, in Berlin
  // schon der 22. um 04:30.
  const now = new Date('2026-08-22T02:30:00Z');
  withZone('Europe/Berlin', () => {
    assert.equal(todayKey(now), '2026-08-22');
  });
  // Gegenprobe: ohne Einstellung waere die Zusicherung falsch - genau das ist
  // der Fehler, den Teil 3 behebt.
  setDisplayTimeZone(null);
  assert.equal(todayKey(now), '2026-08-21');
});

test('date.js exportiert todayKey und reicht die Anzeigezone durch', () => {
  withZone('Asia/Tokyo', () => {
    const viaDateUtils = dateUtils.todayKey();
    assert.equal(viaDateUtils, todayKey());
    assert.match(viaDateUtils, /^\d{4}-\d{2}-\d{2}$/);
  });
});

// --------------------------------------------------------
// Das Paar toLocalDateKey/parseLocalDateKey darf die Zone NICHT sehen
// --------------------------------------------------------

test('der Round-Trip Key -> Date -> Key ueberlebt jede Anzeigezone', () => {
  // toLocalDateKey ist ein KONVERTER, kein Blick auf die Uhr: parseLocalDateKey
  // baut ein Date in der Browser-Zone, und nur wenn die Rueckrichtung dieselbe
  // Zone liest, kommt der Schluessel unveraendert zurueck. Haette man beide auf
  // die Haushaltszone umgestellt, kippte jedes Datum in der App um einen Tag.
  const keys = ['2026-01-01', '2026-08-21', '2026-12-31', '2026-03-29'];
  for (const zone of ['Asia/Tokyo', 'America/Los_Angeles', 'Pacific/Kiritimati', null]) {
    withZone(zone, () => {
      for (const key of keys) {
        assert.equal(
          dateUtils.toLocalDateKey(dateUtils.parseLocalDateKey(key)), key,
          `Zone ${zone}, Key ${key}`
        );
      }
    });
  }
});

test('addLocalDays und monthPeriodKeys bleiben zonenfest', () => {
  withZone('Pacific/Kiritimati', () => {
    assert.equal(dateUtils.addLocalDays('2026-08-31', 1), '2026-09-01');
    assert.deepEqual(dateUtils.monthPeriodKeys('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  });
});

// --------------------------------------------------------
// Kleinkram, der schon einmal falsch war
// --------------------------------------------------------

test('Mitternacht wird nicht als Stunde 24 durchgereicht', () => {
  // Manche ICU-Locales geben Mitternacht als '24'. Die Korrektur gilt NUR fuer
  // die Stunde - auf den Tag angewandt wuerde sie den 24. eines Monats auf 0
  // setzen (dieselbe Falle wie in server/utils/timezone.js).
  withZone('Europe/Berlin', () => {
    assert.equal(zonedTimeKey('2026-08-23T22:00:00Z'), '00:00');
    assert.equal(zonedDateKey('2026-08-23T22:00:00Z'), '2026-08-24');
    const f = zonedFields('2026-08-23T22:00:00Z');
    assert.equal(f.day, 24, 'der 24. darf nicht mit der Stunden-Korrektur kollidieren');
  });
});

test('zonedWeekday zaehlt wie getDay (0=Sonntag) und folgt der Zone', () => {
  withZone('Asia/Tokyo', () => {
    // 2026-08-21T23:30Z ist in Tokio Samstag, der 22.
    assert.equal(zonedWeekday('2026-08-21T23:30:00Z'), 6);
  });
  withZone('America/Los_Angeles', () => {
    // ...und dort noch Freitag, der 21.
    assert.equal(zonedWeekday('2026-08-21T23:30:00Z'), 5);
  });
});

test('unlesbare Werte geben leer zurueck statt zu werfen', () => {
  for (const bad of [null, undefined, '', 'kein datum', NaN, new Date('x')]) {
    assert.equal(zonedFields(bad), null, String(bad));
    assert.equal(zonedDateKey(bad), '');
    assert.equal(zonedTimeKey(bad), '');
  }
});

// --------------------------------------------------------
// Die Verbraucher
// --------------------------------------------------------

test('/night-hours.js liest dieselbe Stunde wie nowFields() (#2234)', async () => {
  // Die Gegenprobe zur Ausnahme von ZONE-FORMATTER: das Skript laeuft vor jedem
  // Modul und kann shared/timezone.ts nicht importieren. Die Stunde, nach der die Wand im ersten
  // Bild abdunkelt, ist die, nach der der Router es danach tut.
  await import('../public/night-hours.js');
  const core = globalThis.yuvomiNightHours;
  const tz = await import('../public/shared/timezone.ts');
  const zones = ['Europe/Berlin', 'Asia/Kolkata', 'Asia/Kathmandu', 'America/St_Johns', 'Pacific/Chatham', 'UTC'];
  const off = [];
  for (const zone of zones) {
    for (let hour = 0; hour < 48; hour += 1) {
      // Zwei Tage in Viertelstunden-Versatz: Mitternacht, halbe und
      // Dreiviertel-Zonen, ein Sommerzeit-Wechsel (Europa, 25.10.2026).
      const now = new Date(Date.UTC(2026, 9, 24, hour, 15 * (hour % 4)));
      const want = tz.zonedFields(now, zone).hour;
      const got = core.hourIn(now, zone);
      if (want !== got) off.push(`${zone} ${now.toISOString()}: ${got} statt ${want}`);
    }
  }
  assert.deepEqual(off, []);
  assert.equal(core.hourIn(new Date(), 'Not/AZone'), new Date().getHours(), 'unbekannte Zone: Geraeteuhr');
});

test('die Formatierer der App zeigen einen Zeitpunkt in der Haushaltszone', async () => {
  await withPreferences({}, async () => {
    const { formatDate, formatDayMonth, formatTime } = await import('../public/i18n.ts');
    const shown = () => [formatDate('2026-08-21T23:30:00Z'), formatDayMonth('2026-08-21T23:30:00Z'), formatTime('2026-08-21T23:30:00Z')];
    assert.deepEqual(withZone('Asia/Tokyo', shown), ['22.08.2026', '22.08.', '08:30']);
    assert.deepEqual(withZone('America/Los_Angeles', shown), ['21.08.2026', '21.08.', '16:30']);
    // Eingetippt ist eingetippt: Wanduhrzeit, Datums-Key und Uhrzeit bleiben stehen.
    assert.deepEqual(withZone('Asia/Tokyo', () => [formatDate('2026-08-21'), formatTime('2026-08-21T19:00'), formatTime('09:00')]), ['21.08.2026', '19:00', '09:00']);
  });
});

test('der Kalender liest Tag und Uhrzeit eines Termins ueber die Anzeigezone', async () => {
  const { localDate, localTime } = await import('../public/pages/calendar/dates.ts');
  const read = (/** @type {string} */ start) => [localDate(start), localTime(start)];
  assert.deepEqual(withZone('Asia/Tokyo', () => read('2026-08-21T23:30:00Z')), ['2026-08-22', '08:30']);
  assert.deepEqual(withZone('America/Los_Angeles', () => read('2026-08-21T23:30:00Z')), ['2026-08-21', '16:30']);
  assert.deepEqual(withZone('Asia/Tokyo', () => read('2026-08-21T19:00')), ['2026-08-21', '19:00']);
  assert.deepEqual(withZone('Asia/Tokyo', () => read('2026-08-21')), ['2026-08-21', '00:00'], 'ganztaegig');
});

/**
 * Buehne mit der echten Netzschicht: `/preferences` antwortet mit `preferences`,
 * ein PUT schreibt hinein.
 * @param {Record<string, unknown>} preferences
 * @param {(page: any) => Promise<void>} fn
 */
async function withPreferences(preferences, fn) {
  const answer = (/** @type {unknown} */ body) => ({ ok: true, status: 200, headers: { get: () => null, has: () => false }, json: async () => body });
  await withStage({
    globals: {
      Element: class {}, HTMLElement: class {}, customElements: { define() {}, get() {} },
      // Das Ereignis des Knotens weist sein `target` nicht zu, der Baum der Buehne setzt es.
      CustomEvent: class { constructor(/** @type {string} */ type, /** @type {object} */ init = {}) { Object.assign(this, { type }, init); } },
      fetch: async (/** @type {string} */ url, /** @type {{ method?: string, body?: string }} */ init = {}) => {
        if (String(url).startsWith('/locales/')) return answer({ settings: { hintWithCurrent: 'Zurzeit: {{value}}.' } });
        if (!String(url).includes('/preferences')) return answer({ data: [] });
        if (init.method === 'PUT') Object.assign(preferences, JSON.parse(init.body ?? '{}'));
        return answer({ data: { ...preferences } });
      },
    },
  }, async (page) => {
    /** @type {any} */ (page.doc).cookie = '';
    try { await fn(page); } finally { setDisplayTimeZone(null); }
  });
}

test('beim Start gilt die gewaehlte Haushaltszone; ohne Wahl bleibt es beim Browser, nicht bei der TZ des Containers', async () => {
  for (const [timezone, shown] of [['Asia/Tokyo', 'Asia/Tokyo'], [null, null]]) {
    await withPreferences({ timezone, timezone_effective: 'Europe/Berlin' }, async () => {
      const { routerState } = await import('../public/shell/router/state.ts');
      const { syncPreferencesOnce } = await import('../public/shell/router/session-sync.ts');
      const { registerRouterPorts } = await import('../public/shell/router/ports.ts');
      registerRouterPorts(/** @type {any} */ ({ updateNav() {}, rebuildNavigation() {}, syncSidebarTools() {}, syncSidebarAccount() {} }));
      setDisplayTimeZone('America/Los_Angeles');
      routerState._preferencesLoaded = false;
      await syncPreferencesOnce();
      assert.equal(displayTimeZone(), shown);
    });
  }
});

test('ein Zonenwechsel gilt sofort: die Anzeige folgt, die Seite zeichnet neu, das Blatt zeigt danach die Wahl', async () => {
  const preferences = { timezone: null, timezone_effective: 'Europe/Berlin' };
  await withPreferences(preferences, async ({ doc, window }) => {
    const { render } = await import('../public/settings/pages/personal-appearance.ts');
    const { resetPreferencesCache } = await import('../public/settings/preferences-cache.ts');
    const open = async () => {
      resetPreferencesCache();
      const container = doc.createElement('div');
      doc.body.append(container);
      await render(container, /** @type {any} */ ({ user: { id: 1, role: 'admin' } }));
      return container;
    };
    const chosen = (/** @type {any} */ container) => container.querySelectorAll('#timezone-select option').filter((/** @type {any} */ o) => o.selected).map((/** @type {any} */ o) => o.getAttribute('value'));
    /** @type {unknown[]} */
    const heard = [];
    window.addEventListener('timezone-changed', (/** @type {any} */ event) => heard.push([event.detail.timezone, displayTimeZone()]));

    const { initI18n } = await import('../public/i18n.ts');
    await initI18n();
    const container = await open();
    assert.deepEqual(chosen(container), [''], 'automatisch');
    assert.match(container.querySelector('#timezone-hint').textContent, /Europe\/Berlin/, '"Automatisch" nennt die Zone, die gerade gilt');
    const select = container.querySelector('#timezone-select');
    select.value = 'Asia/Tokyo';
    select.dispatchEvent({ type: 'change', bubbles: true });
    await settle();
    assert.deepEqual(heard, [['Asia/Tokyo', 'Asia/Tokyo']], 'wer auf das Ereignis neu zeichnet, liest schon die neue Zone');

    setDisplayTimeZone(null);
    assert.deepEqual(chosen(await open()), ['Asia/Tokyo'], 'v2.34.0: das Feld stand nach dem Speichern wieder auf automatisch');
    assert.equal(displayTimeZone(), 'Asia/Tokyo', 'das Blatt spiegelt, was der Server sagt');
  });
});

test('the closed zone select stands with its value at once, the 420 zones follow or come with the first reach for it (#2359)', async () => {
  const { render } = await import('../public/settings/pages/personal-appearance.ts');
  const { resetPreferencesCache } = await import('../public/settings/preferences-cache.ts');
  /** The sheet with its frames held back; `paint()` lets them come. */
  const withSheet = (/** @type {string | null} */ timezone, /** @type {(sheet: any) => Promise<void>} */ fn) => {
    const preferences = { timezone, timezone_effective: timezone ?? 'Europe/Berlin' };
    return withPreferences(preferences, async ({ doc }) => {
      /** @type {(() => void)[]} */
      const frames = [];
      const real = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = (/** @type {any} */ cb) => { frames.push(cb); return 0; };
      try {
        resetPreferencesCache();
        const container = doc.createElement('div');
        doc.body.append(container);
        await render(container, /** @type {any} */ ({ user: { id: 1, role: 'admin' } }));
        const select = container.querySelector('#timezone-select');
        await fn({
          select, preferences,
          values: () => select.querySelectorAll('option').map((/** @type {any} */ o) => o.getAttribute('value')),
          chosen: () => [select.value, select.querySelector('option[selected]')?.textContent.trim()],
          paint: async () => { for (const cb of frames.splice(0)) cb(); await new Promise((r) => { setTimeout(r, 5); }); await settle(); },
        });
      } finally { globalThis.requestAnimationFrame = real; }
    });
  };
  await withSheet('America/New_York', async ({ values, chosen, paint }) => {
    assert.deepEqual([values(), chosen()], [['', 'UTC', 'America/New_York'], ['America/New_York', 'New York']], 'the first picture');
    await paint();
    assert.ok(values().length > 300 && values().includes('Asia/Tokyo'), `then every zone: ${values().length}`);
    assert.deepEqual(chosen(), ['America/New_York', 'New York']);
  });
  for (const type of ['focus', 'pointerdown']) {
    await withSheet('America/New_York', async ({ select, values, chosen }) => {
      select.dispatchEvent({ type });
      assert.ok(values().length > 300, `${type}: list, letters and arrows know every zone, before the frame`);
      assert.deepEqual(chosen(), ['America/New_York', 'New York']);
    });
  }
  // A value chosen before the zones came is not taken back by them: not while it is
  // being saved, and not after the save.
  await withSheet('America/New_York', async ({ select, preferences, values, chosen, paint }) => {
    select.value = 'UTC';
    const { fetch } = globalThis;
    /** @type {(value?: unknown) => void} */
    let answer = () => {};
    globalThis.fetch = /** @type {any} */ (async (/** @type {any[]} */ ...args) => { await new Promise((r) => { answer = r; }); return /** @type {any} */ (fetch)(...args); });
    select.dispatchEvent({ type: 'change', bubbles: true });
    await paint();
    assert.equal(preferences.timezone, 'America/New_York', 'reach: the save is still on its way');
    assert.ok(values().length > 300);
    assert.deepEqual(chosen(), ['UTC', 'UTC']);
    globalThis.fetch = fetch;
    answer();
    await paint();
    assert.equal(preferences.timezone, 'UTC');
    assert.deepEqual(chosen(), ['UTC', 'UTC']);
  });
});

test('auf timezone-changed laedt der Router die gezeigte Seite neu', async () => {
  await withPreferences({}, async ({ window }) => {
    /** @type {unknown[][]} */
    const navigated = [];
    const { registerNavigation } = await import('../public/shell/navigation.ts');
    const { routerState } = await import('../public/shell/router/state.ts');
    // Der Horcher haengt am Fenster dieser Buehne: ein eigener Stand des Moduls.
    const url = new URL('../public/shell/router/nav-update.ts?zone', import.meta.url).href;
    await import(url);
    registerNavigation(/** @type {any} */ ({ navigate: async (/** @type {unknown[]} */ ...args) => { navigated.push(args.slice(0, 2)); } }));
    const before = routerState.currentPath;
    routerState.currentPath = '/calendar';
    try {
      window.dispatchEvent(new CustomEvent('timezone-changed', { detail: { timezone: 'Asia/Tokyo' } }));
      await new Promise((resolve) => setTimeout(resolve, 5)); // refreshCurrentRoute() zeichnet im naechsten Task
      assert.deepEqual(navigated, [['/calendar', false]]);
    } finally { routerState.currentPath = before; }
  });
});

// --------------------------------------------------------------------------
// Wanduhrzeit der Haushaltszone -> Zeitpunkt (#1522)
//
// Der Erinnerungsvorlauf in Kalender und Aufgaben rechnet von einer
// Wanduhrzeit der Haushaltszone auf `remind_at`, einen Zeitpunkt. Der Server
// tut dasselbe mit `localToUTCPrecise()` (#1300, #1341) - Dialog und Server
// muessen denselben Anker haben, sonst wandert ein gespeicherter Vorlauf beim
// naechsten Verschieben. Deshalb der Vergleich gegen die Serverfunktion selbst,
// nicht gegen abgeschriebene Erwartungswerte: ueber Zonen mit beiden
// Vorzeichen, halben und Dreiviertelstunden (Chatham, Lord Howe mit einer
// 30-Minuten-Umstellung), und ueber die Umstelltage im Viertelstundenraster.
// --------------------------------------------------------------------------

test('wallTimeToInstantMs rechnet wie localToUTCPrecise - auch in Luecke und Doppelstunde', async () => {
  const { localToUTCPrecise } = await import('../server/utils/timezone.js');
  const zones = [
    'Europe/Berlin', 'America/New_York', 'Pacific/Chatham', 'Australia/Lord_Howe',
    'Asia/Kolkata', 'Pacific/Honolulu', 'UTC',
  ];
  const days = ['2026-03-08', '2026-03-29', '2026-04-05', '2026-09-18', '2026-09-27', '2026-10-04', '2026-10-25', '2026-11-01'];
  const pad = (n) => String(n).padStart(2, '0');
  let compared = 0;
  let gaps = 0;
  let folds = 0;
  const wrong = [];
  for (const zone of zones) {
    for (const day of days) {
      for (let minute = 0; minute < 24 * 60; minute += 15) {
        const wall = `${day}T${pad(Math.floor(minute / 60))}:${pad(minute % 60)}:00`;
        const expected = Date.parse(localToUTCPrecise(wall, zone));
        const actual = tz.wallTimeToInstantMs(wall, zone);
        compared += 1;
        const candidates = tz.wallTimeCandidates(wall, zone).length;
        if (candidates === 0) gaps += 1;
        if (candidates > 1) folds += 1;
        if (actual !== expected) wrong.push(`${zone} ${wall}: ${new Date(actual).toISOString()} statt ${new Date(expected).toISOString()}`);
      }
    }
  }
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} Abweichungen vom Server`);
  // Ohne diese Zaehler waere der Vergleich auch dann gruen, wenn das Raster an
  // den Umstellungen vorbeiliefe - genau dort liegen die zwei Sonderfaelle.
  assert.ok(gaps >= 4, `das Raster trifft nicht existierende Ortszeiten (${gaps})`);
  assert.ok(folds >= 4, `das Raster trifft doppelte Ortszeiten (${folds})`);
  assert.ok(compared > 5000);
});

test('wallTimeToInstantMs traegt einen Sekundenbruchteil genau einmal - wie der Server (#1658)', async () => {
  // Der Spiegel las den Offset wie der Server an einem Zeitpunkt MIT
  // Millisekunden gegen eine Wanduhr in ganzen Sekunden: der Bruchteil kam
  // doppelt bis dreifach an. Verglichen wird wieder gegen die Serverfunktion
  // UND gegen einen ausgeschriebenen Wert - zwei gleich falsche Seiten waeren
  // sich sonst einig.
  const { localToUTCPrecise } = await import('../server/utils/timezone.js');
  assert.equal(
    new Date(tz.wallTimeToInstantMs('2031-07-15T11:00:00.250', 'Europe/Berlin')).toISOString(),
    '2031-07-15T09:00:00.250Z',
  );
  assert.equal(
    new Date(tz.wallTimeToInstantMs('2031-07-15T11:00:00.750', 'America/New_York')).toISOString(),
    '2031-07-15T15:00:00.750Z',
  );
  const pad = (n) => String(n).padStart(2, '0');
  const wrong = [];
  for (const [zone, day] of [['Europe/Berlin', '2031-03-30'], ['Europe/Berlin', '2031-10-26'], ['America/New_York', '2031-03-09'], ['America/New_York', '2031-11-02']]) {
    for (let minute = 0; minute < 24 * 60; minute += 15) {
      const wall = `${day}T${pad(Math.floor(minute / 60))}:${pad(minute % 60)}:00`;
      for (const [suffix, extra] of [['.250', 250], ['.999', 999]]) {
        const actual = tz.wallTimeToInstantMs(`${wall}${suffix}`, zone);
        const whole = tz.wallTimeToInstantMs(wall, zone) + extra;
        const server = Date.parse(localToUTCPrecise(`${wall}${suffix}`, zone));
        if (actual !== whole || actual !== server) wrong.push(`${zone} ${wall}${suffix}: ${actual} / ganze Sekunde ${whole} / Server ${server}`);
      }
    }
  }
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} Abweichungen`);
});

test('wallTimeToInstantMs: Formen, Rueckfall und unlesbare Werte', () => {
  // Minuten ohne Sekunden, ein reines Datum als Mitternacht - wie
  // `storedToInstantMsPrecise` auf dem Server.
  assert.equal(tz.wallTimeToInstantMs('2026-09-18T09:00', 'Europe/Berlin'), Date.parse('2026-09-18T07:00:00Z'));
  assert.equal(tz.wallTimeToInstantMs('2026-09-18', 'Europe/Berlin'), Date.parse('2026-09-17T22:00:00Z'));
  // Ein Wert mit eigener Zone ist bereits ein Zeitpunkt und wird nicht umgerechnet.
  assert.equal(tz.wallTimeToInstantMs('2026-09-18T09:00:00Z', 'Europe/Berlin'), Date.parse('2026-09-18T09:00:00Z'));
  assert.equal(tz.wallTimeToInstantMs('2026-09-18T09:00:00+02:00', 'America/New_York'), Date.parse('2026-09-18T07:00:00Z'));
  // Ohne gesetzte Haushaltszone bleibt es beim Browser (hier America/Toronto) -
  // dieselbe Regel wie ueberall in dieser Datei.
  assert.equal(displayTimeZone(), null);
  assert.equal(tz.wallTimeToInstantMs('2026-09-18T09:00'), new Date('2026-09-18T09:00').getTime());
  assert.equal(tz.wallTimeToInstantMs('2026-09-18T09:00'), Date.parse('2026-09-18T13:00:00Z'));
  // Mit gesetzter Zone gilt sie auch ohne ausdruecklichen Parameter.
  assert.equal(withZone('Europe/Berlin', () => tz.wallTimeToInstantMs('2026-09-18T09:00')), Date.parse('2026-09-18T07:00:00Z'));
  for (const bad of ['', null, undefined, 'kein Datum', '2026-13-45T09:00']) {
    assert.equal(tz.wallTimeToInstantMs(bad, 'Europe/Berlin'), null, `${String(bad)} ist unlesbar`);
  }
});

/* Die Health-Formulare (Vitalwert, Aktivitaet, Ernaehrung) belegen ihr
 * datetime-local-Feld mit "jetzt" vor. Der Server liest den Wert als Wanduhr des
 * HAUSHALTS (`wallClockInput()` in server/routes/health/helpers.js). Gebaut wurde
 * er aber aus `toLocalDateKey(date)` plus `date.getHours()`, also in der Zone des
 * Geraets - der Guard oben sah es nicht, weil `new Date()` erst als Argument in
 * den Helfer ging. Auf Reisen speicherte "Speichern" ohne Korrektur einen um die
 * Zonendifferenz verschobenen Zeitpunkt, oft auf dem falschen Tag.
 */
test('nowDateTimeValue: "jetzt" fuer ein datetime-local-Feld in der Anzeigezone', () => {
  assert.equal(typeof tz.nowDateTimeValue, 'function', 'shared/timezone.ts exportiert nowDateTimeValue');
  // 2026-06-15 02:30 UTC: in Toronto (Browser) noch der 14., in Tokio 11:30 am 15.
  const instant = new Date(Date.UTC(2026, 5, 15, 2, 30, 0));
  withZone('Asia/Tokyo', () => {
    assert.equal(tz.nowDateTimeValue(instant), '2026-06-15T11:30');
  });
  // Ohne Haushaltszone bleibt es beim Browser, wie vor #829.
  assert.equal(tz.nowDateTimeValue(instant), '2026-06-14T22:30');
});
