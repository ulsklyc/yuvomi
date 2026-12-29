import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isQuickAddSupported,
  parseQuickDateTime,
  parseQuickShopping,
} from '../public/utils/quick-add/index.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
// Tuesday, 2026-03-10
const TODAY = '2026-03-10';

const SAMPLE_UNITS = new Map([
  ['g', 'g'],
  ['kg', 'kg'],
  ['ml', 'ml'],
  ['l', 'l'],
  ['pcs', 'pcs'],
  ['pc', 'pcs'],
  ['stück', 'pcs'],
  ['box', 'box'],
  ['boxes', 'box'],
  ['karton', 'box'],
  ['kartons', 'box'],
  ['can', 'can'],
  ['cans', 'can'],
  ['dose', 'can'],
  ['dosen', 'can'],
  ['pkg', 'pkg'],
  ['pack', 'pkg'],
  ['packs', 'pkg'],
  ['packung', 'pkg'],
  ['packungen', 'pkg'],
  ['bottle', 'bottle'],
  ['bottles', 'bottle'],
  ['flasche', 'bottle'],
  ['flaschen', 'bottle'],
]);

test('supported locales: de and en (with region tags) are supported; others degrade honestly', () => {
  assert.equal(isQuickAddSupported('de'), true);
  assert.equal(isQuickAddSupported('de-DE'), true);
  assert.equal(isQuickAddSupported('de_AT'), true);
  assert.equal(isQuickAddSupported('en'), true);
  assert.equal(isQuickAddSupported('en-US'), true);
  assert.equal(isQuickAddSupported('en-GB'), true);
  for (const loc of ['fr', 'es', 'it', 'ja', 'zh', 'zh-Hant', 'ar', 'ru', 'pl', '']) {
    assert.equal(isQuickAddSupported(loc), false, loc);
    const res = parseQuickDateTime('Dentist tuesday at four', { locale: loc, today: TODAY });
    assert.deepEqual(res, {
      supported: false,
      title: 'Dentist tuesday at four',
      date: null,
      time: null,
      changed: false,
    });
  }
});

test('en: ticket example "Dentist tuesday at four" resolves to next Tuesday 16:00', () => {
  // TODAY is Tuesday 2026-03-10, so "tuesday" -> next future occurrence 2026-03-17
  const res = parseQuickDateTime('Dentist tuesday at four', { locale: 'en', today: TODAY });
  assert.equal(res.supported, true);
  assert.equal(res.changed, true);
  assert.equal(res.title, 'Dentist');
  assert.equal(res.date, '2026-03-17');
  assert.equal(res.time, '16:00');
});

test('de: weekday matching today resolves to next future occurrence (+7 days)', () => {
  const res = parseQuickDateTime('Zahnarzt Dienstag 16 Uhr', { locale: 'de', today: TODAY });
  assert.equal(res.supported, true);
  assert.equal(res.changed, true);
  assert.equal(res.title, 'Zahnarzt');
  assert.equal(res.date, '2026-03-17');
  assert.equal(res.time, '16:00');
});

test('weekday ahead in the same week picks the upcoming occurrence', () => {
  assert.equal(parseQuickDateTime('Yoga thursday', { locale: 'en', today: TODAY }).date, '2026-03-12');
  assert.equal(parseQuickDateTime('Yoga Donnerstag', { locale: 'de', today: TODAY }).date, '2026-03-12');
  assert.equal(parseQuickDateTime('Brunch Sunday', { locale: 'en', today: TODAY }).date, '2026-03-15');
  assert.equal(parseQuickDateTime('Brunch Sonntag', { locale: 'de', today: TODAY }).date, '2026-03-15');
  assert.equal(parseQuickDateTime('Standup monday', { locale: 'en', today: TODAY }).date, '2026-03-16');
  assert.equal(parseQuickDateTime('Standup am Montag', { locale: 'de', today: TODAY }).date, '2026-03-16');
});

test('ambiguity rule: bare hours 1-7 default to afternoon (13:00-19:00); 8-12 stay morning/noon', () => {
  assert.equal(parseQuickDateTime('Call at 1', { locale: 'en', today: TODAY }).time, '13:00');
  assert.equal(parseQuickDateTime('Call at 4', { locale: 'en', today: TODAY }).time, '16:00');
  assert.equal(parseQuickDateTime('Call at 7', { locale: 'en', today: TODAY }).time, '19:00');
  assert.equal(parseQuickDateTime('Call at 8', { locale: 'en', today: TODAY }).time, '08:00');
  assert.equal(parseQuickDateTime('Call at 9', { locale: 'en', today: TODAY }).time, '09:00');
  assert.equal(parseQuickDateTime('Call at 12', { locale: 'en', today: TODAY }).time, '12:00');

  assert.equal(parseQuickDateTime('Anruf um 4', { locale: 'de', today: TODAY }).time, '16:00');
  assert.equal(parseQuickDateTime('Anruf um vier', { locale: 'de', today: TODAY }).time, '16:00');
  assert.equal(parseQuickDateTime('Anruf um 8 Uhr', { locale: 'de', today: TODAY }).time, '08:00');
});

test('de: minutes or "Uhr" make it a clock time, read as written; a bare hour stays afternoon', () => {
  const time = (/** @type {string} */ text, locale = 'de') => parseQuickDateTime(text, { locale, today: TODAY }).time;
  assert.equal(time('Schule 7:30'), '07:30');
  assert.equal(time('Anruf um 4:30'), '04:30');
  assert.equal(time('Schule 7 Uhr'), '07:00');
  assert.equal(time('Anruf um 7 Uhr'), '07:00');
  assert.equal(time('Anruf 7 Uhr abends'), '19:00');
  assert.equal(time('Anruf um 7'), '19:00');
  assert.equal(time('Kaffee halb vier'), '15:30');
  // English names hours on a twelve-hour clock, with minutes too.
  assert.equal(time('Call at 4:30', 'en'), '16:30');
  assert.equal(time("Call at 4 o'clock", 'en'), '16:00');
});

test('de: "Montag morgen" is Monday morning, not tomorrow', () => {
  const parse = (/** @type {string} */ text) => {
    const { title, date, time } = parseQuickDateTime(text, { locale: 'de', today: TODAY });
    return [title, date, time];
  };
  assert.deepEqual(parse('Zahnarzt Montag morgen 8 Uhr'), ['Zahnarzt', '2026-03-16', '08:00']);
  assert.deepEqual(parse('Zahnarzt am Mo. morgen um 7'), ['Zahnarzt', '2026-03-16', '07:00']);
  assert.deepEqual(parse('Zahnarzt nächsten Freitag Morgen halb 7'), ['Zahnarzt', '2026-03-13', '06:30']);
  assert.deepEqual(parse('Montag morgen Zahnarzt'), ['Zahnarzt', '2026-03-16', null]);
  // Alone, or before the weekday, the word still means tomorrow.
  assert.deepEqual(parse('Zahnarzt morgen um 7'), ['Zahnarzt', '2026-03-11', '19:00']);
  assert.deepEqual(parse('Zahnarzt morgen 8 Uhr'), ['Zahnarzt', '2026-03-11', '08:00']);
  assert.equal(parse('Das mache ich so morgen')[1], '2026-03-11');
  // A repeating morning is no single date, tomorrow least of all.
  assert.deepEqual(parse('Müll jeden Montag morgen'), ['Müll jeden Montag morgen', null, null]);
  assert.equal(parse('Müll jeden So morgen 7 Uhr')[1], null);
  // Short names, with and without a dot or a word before them, and in brackets.
  assert.deepEqual(parse('Zahnarzt Mo morgen 8 Uhr'), ['Zahnarzt', '2026-03-16', '08:00']);
  assert.deepEqual(parse('Zahnarzt am Mo morgen 8 Uhr'), ['Zahnarzt', '2026-03-16', '08:00']);
  assert.deepEqual(parse('Brunch am So morgen'), ['Brunch', '2026-03-15', null]);
  assert.deepEqual(parse('Brunch kommenden So morgen'), ['Brunch', '2026-03-15', null]);
  assert.equal(parse('Zahnarzt (Montag morgen 8 Uhr)')[1], '2026-03-16');
  // The end of a sentence is no abbreviation, and the next one starts with tomorrow.
  assert.equal(parse('Das lassen wir so. Morgen Zahnarzt 8 Uhr')[1], '2026-03-11');
  assert.equal(parse('Nicht am Montag. Morgen Zahnarzt 8 Uhr')[1], '2026-03-11');
});

test('de: a time of day named before the hour settles it', () => {
  const time = (/** @type {string} */ text) => parseQuickDateTime(text, { locale: 'de', today: TODAY }).time;
  assert.equal(time('Treffen heute Abend 7 Uhr'), '19:00');
  assert.equal(time('Treffen heute abend um 7:30'), '19:30');
  assert.equal(time('Kino Freitag Abend 8 Uhr'), '20:00');
  assert.equal(time('Treffen heute Abend 19 Uhr'), '19:00');
  assert.equal(time('Treffen heute Abend 12 Uhr'), '12:00');
  assert.equal(time('Treffen nachmittags 5 Uhr'), '17:00');
  assert.equal(time('Montagabend 7 Uhr Kino'), '19:00');
  assert.equal(time('Abendessen 7 Uhr'), '19:00');
  assert.equal(time('Abendkleid abholen 9 Uhr'), '09:00');
  assert.equal(time('Zahnarzt morgen früh um 7'), '07:00');
  assert.equal(time('Zahnarzt heute Abend 7 Uhr morgens'), '07:00');
  assert.equal(time('Treffen 7 Uhr am Abend'), '19:00');
  assert.equal(time('Heute Abend Kino mit Anna 7 Uhr'), '19:00');
  assert.equal(time('Elternabend 7 Uhr'), '19:00');
  assert.equal(time('Party heute Abend 1 Uhr'), '01:00');
  // Two times of day: the one at the hour counts.
  assert.equal(time('Von früh 7 Uhr bis abends 8 Uhr'), '07:00');
  assert.equal(time('Spieleabend absagen Montag morgen um 7'), '07:00');
  // An evening that belongs to something else, and a leading zero, leave the clock alone.
  for (const [text, clock] of [
    ['Elternabend vorbereiten 09:30', '09:30'], ['Elternabend vorbereiten 9 Uhr', '09:00'],
    ['Einkauf für Spieleabend morgen 10 Uhr', '10:00'], ['Heiligabend 11 Uhr Gottesdienst', '11:00'],
    ['Kuchen für Nachmittag backen 9 Uhr', '09:00'], ['Flug 6:15, Hotel am Abend', '06:15'],
    ['Abendkleid abholen 7:30', '07:30'], ['Nachmittagsbetreuung anmelden 07:30', '07:30'],
    ['Treffen heute Abend 07:30', '07:30'], ['Abendessen 07:00', '07:00'],
  ]) assert.equal(time(text), clock, text);
  // Sonnabend is a day, not an evening.
  assert.equal(time('Sonnabends 7 Uhr Markt'), '07:00');
  assert.equal(time('Markt am Sonnabend 7 Uhr'), '07:00');
});

test('explicit am/pm, leading zero, 24h times, German Uhr markers, and halb X', () => {
  assert.equal(parseQuickDateTime('Flight 4am', { locale: 'en', today: TODAY }).time, '04:00');
  assert.equal(parseQuickDateTime('Dinner 8pm', { locale: 'en', today: TODAY }).time, '20:00');
  assert.equal(parseQuickDateTime('Reset 12am', { locale: 'en', today: TODAY }).time, '00:00');
  assert.equal(parseQuickDateTime('Lunch 12pm', { locale: 'en', today: TODAY }).time, '12:00');
  assert.equal(parseQuickDateTime('Sync 3:15 pm', { locale: 'en', today: TODAY }).time, '15:15');
  assert.equal(parseQuickDateTime('Backup 04:00', { locale: 'en', today: TODAY }).time, '04:00');
  assert.equal(parseQuickDateTime('Backup 04:00', { locale: 'de', today: TODAY }).time, '04:00');
  assert.equal(parseQuickDateTime('Meeting 15:30', { locale: 'de', today: TODAY }).time, '15:30');
  assert.equal(parseQuickDateTime('Treffen 15 Uhr', { locale: 'de', today: TODAY }).time, '15:00');
  assert.equal(parseQuickDateTime('Joggen 6 Uhr morgens', { locale: 'de', today: TODAY }).time, '06:00');
  assert.equal(parseQuickDateTime('Kino 8 Uhr abends', { locale: 'de', today: TODAY }).time, '20:00');
  assert.equal(parseQuickDateTime('Kaffee halb vier', { locale: 'de', today: TODAY }).time, '15:30');
  assert.equal(parseQuickDateTime('Arzt um halb 10', { locale: 'de', today: TODAY }).time, '09:30');
  assert.equal(parseQuickDateTime('Lunch at noon', { locale: 'en', today: TODAY }).time, '12:00');
  assert.equal(parseQuickDateTime('Backup midnight', { locale: 'en', today: TODAY }).time, '00:00');
});

test('relative days and explicit calendar dates with rollover and invalid-date rejection', () => {
  assert.equal(parseQuickDateTime('Pay rent today', { locale: 'en', today: TODAY }).date, '2026-03-10');
  assert.equal(parseQuickDateTime('Submit taxes tomorrow', { locale: 'en', today: TODAY }).date, '2026-03-11');
  assert.equal(parseQuickDateTime('Miete heute', { locale: 'de', today: TODAY }).date, '2026-03-10');
  assert.equal(parseQuickDateTime('Steuer morgen', { locale: 'de', today: TODAY }).date, '2026-03-11');
  assert.equal(parseQuickDateTime('Paket übermorgen', { locale: 'de', today: TODAY }).date, '2026-03-12');

  // Explicit dates
  assert.equal(parseQuickDateTime('Party 15. Mai', { locale: 'de', today: TODAY }).date, '2026-05-15');
  assert.equal(parseQuickDateTime('Urlaub 05.01.', { locale: 'de', today: TODAY }).date, '2027-01-05');
  assert.equal(parseQuickDateTime('Steuer 15.04.2027', { locale: 'de', today: TODAY }).date, '2027-04-15');
  assert.equal(parseQuickDateTime('Party May 15', { locale: 'en', today: TODAY }).date, '2026-05-15');
  assert.equal(parseQuickDateTime('Trip Jan 5', { locale: 'en', today: TODAY }).date, '2027-01-05');
  assert.equal(parseQuickDateTime('Deadline 2027-05-15', { locale: 'en', today: TODAY }).date, '2027-05-15');
  assert.equal(parseQuickDateTime('Frist 2027-05-15', { locale: 'de', today: TODAY }).date, '2027-05-15');

  // Invalid dates stay in the title instead of rolling over to March 3
  const badDe = parseQuickDateTime('Treffen 31. Feb', { locale: 'de', today: TODAY });
  assert.equal(badDe.date, null);
  assert.equal(badDe.title, 'Treffen 31. Feb');
  const badEn = parseQuickDateTime('Meet Feb 31', { locale: 'en', today: TODAY });
  assert.equal(badEn.date, null);
  assert.equal(badEn.title, 'Meet Feb 31');
});

test('recurrence cues, plain titles, and short German words are NOT falsely parsed', () => {
  for (const [locale, text] of [
    ['en', 'Dentist every other Tuesday'],
    ['en', 'Standup every Monday'],
    ['en', 'Buy milk'],
    ['en', 'Read chapter 4'],
    ['en', 'Report 2026'],
    ['en', 'Call Mom so she knows'],
    ['en', 'Do it'],
    ['de', 'Putzen jeden Dienstag'],
    ['de', 'Gießen jeden zweiten Freitag'],
    ['de', 'Zahnarzt'],
    ['de', 'Meeting so bald wie möglich'],
    ['de', 'Kapitel 4 lesen'],
  ]) {
    const res = parseQuickDateTime(text, { locale, today: TODAY });
    assert.equal(res.changed, false, `${locale}: ${text} -> ${JSON.stringify(res)}`);
    assert.equal(res.date, null, `${locale}: ${text}`);
    assert.equal(res.time, null, `${locale}: ${text}`);
    assert.equal(res.title, text, `${locale}: ${text}`);
  }

  // But explicit preposition / dot works for German 2-letter weekday abbreviations
  assert.equal(parseQuickDateTime('Zahnarzt am Di', { locale: 'de', today: TODAY }).date, '2026-03-17');
  assert.equal(parseQuickDateTime('Arzt Fr. 14 Uhr', { locale: 'de', today: TODAY }).date, '2026-03-13');
  assert.equal(parseQuickDateTime('Arzt Fr. 14 Uhr', { locale: 'de', today: TODAY }).time, '14:00');
});

test('shopping parser reuses pantry unit vocabulary for leading and trailing quantities', () => {
  assert.deepEqual(
    parseQuickShopping('2kg potatoes', { unitWords: SAMPLE_UNITS }),
    { name: 'potatoes', quantity: '2 kg', changed: true },
  );
  assert.deepEqual(
    parseQuickShopping('2 kg Kartoffeln', { unitWords: SAMPLE_UNITS }),
    { name: 'Kartoffeln', quantity: '2 kg', changed: true },
  );
  assert.deepEqual(
    parseQuickShopping('3 boxes cereal', { unitWords: SAMPLE_UNITS }),
    { name: 'cereal', quantity: '3 boxes', changed: true },
  );
  assert.deepEqual(
    parseQuickShopping('2 Dosen Tomaten', { unitWords: SAMPLE_UNITS }),
    { name: 'Tomaten', quantity: '2 Dosen', changed: true },
  );
  assert.deepEqual(
    parseQuickShopping('1,5 l Milch', { unitWords: SAMPLE_UNITS }),
    { name: 'Milch', quantity: '1,5 l', changed: true },
  );
  assert.deepEqual(
    parseQuickShopping('6 eggs', { unitWords: SAMPLE_UNITS }),
    { name: 'eggs', quantity: '6', changed: true },
  );
  assert.deepEqual(
    parseQuickShopping('2x milk', { unitWords: SAMPLE_UNITS }),
    { name: 'milk', quantity: '2', changed: true },
  );
  assert.deepEqual(
    parseQuickShopping('Kartoffeln 2 kg', { unitWords: SAMPLE_UNITS }),
    { name: 'Kartoffeln', quantity: '2 kg', changed: true },
  );
  assert.deepEqual(
    parseQuickShopping('potatoes 2kg', { unitWords: SAMPLE_UNITS }),
    { name: 'potatoes', quantity: '2 kg', changed: true },
  );

  // Non-matches stay untouched
  for (const text of ['milk', '7up', '2-in-1 shampoo', '100% juice', 'iPhone 15', '2 kg']) {
    assert.deepEqual(
      parseQuickShopping(text, { unitWords: SAMPLE_UNITS }),
      { name: text, quantity: null, changed: false },
      text,
    );
  }
});

test('quick-add parser avoids toISOString and external dependencies', () => {
  const dir = join(ROOT, 'public/utils/quick-add');
  /**
   * @param {string} d
   * @returns {string[]}
   */
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((entry) => {
    const p = join(d, entry.name);
    return entry.isDirectory() ? walk(p) : [p];
  });
  for (const file of walk(dir).filter((f) => f.endsWith('.ts'))) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /toISOString\s*\(/, `${file} must not call toISOString()`);
    const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of imports) {
      assert.ok(spec.startsWith('.') || spec.startsWith('/'), `${file} must not import external package ${spec}`);
    }
  }
});

test('en: slash dates follow the household date format', () => {
  const at = (/** @type {boolean} */ dayFirst) => parseQuickDateTime('Fees 5/12', { locale: 'en', today: TODAY, dayFirst }).date;
  assert.equal(at(false), '2026-05-12');
  assert.equal(at(true), '2026-12-05');
});

test('en: sun, sat and wed are ordinary words without a preposition', () => {
  for (const text of ['Buy sun cream', 'Cat sat on the mat', 'Wed Anna and Tom']) {
    assert.equal(parseQuickDateTime(text, { locale: 'en', today: TODAY }).changed, false, text);
  }
  assert.equal(parseQuickDateTime('Picnic on sat', { locale: 'en', today: TODAY }).date, '2026-03-14');
});

/** Just enough of an element for the two wiring functions. */
/** @returns {any} */
function fakeElement(value = '') {
  /** @type {Record<string, ((event: any) => unknown)[]>} */
  const listeners = {};
  return {
    value,
    hidden: false,
    children: /** @type {unknown[]} */ ([]),
    addEventListener(/** @type {string} */ type, /** @type {(event: any) => unknown} */ fn) { (listeners[type] ??= []).push(fn); },
    fire(/** @type {string} */ type, event = {}) { return Promise.all((listeners[type] ?? []).map((fn) => fn(event))); },
    replaceChildren(/** @type {unknown[]} */ ...nodes) { this.children = nodes; },
    focus() {},
  };
}

async function wiredProposal(/** @type {any[]} */ fields = []) {
  /** @type {any} */ (globalThis).__locale = 'en';
  globalThis.document = /** @type {any} */ ({ createElement: () => fakeElement() });
  const { wireQuickAddProposal } = await import('../public/utils/quick-add/ui.ts');
  const title = fakeElement();
  const proposal = fakeElement();
  /** @type {unknown[]} */
  const written = [];
  const handle = wireQuickAddProposal({
    titleInput: title,
    proposalEl: proposal,
    fields,
    applyResult(result) {
      written.push(result);
      title.value = result.title;
      // Like the forms: writing a field fires its change event.
      if (result.time) fields.at(-1)?.fire('change');
    },
  });
  const type = async (/** @type {string} */ text) => { title.value = text; await title.fire('input'); };
  return { handle, type, written, proposal };
}

test('a text typed back after applying is kept as typed', async () => {
  const { handle, type, written } = await wiredProposal();
  await type('Tomorrow party planning');
  assert.equal(handle.tryApplyOnSubmit(), true);
  await type('Tomorrow party planning');
  assert.equal(handle.tryApplyOnSubmit(), false);
  assert.equal(written.length, 1);
});

test('a date the person set is not overwritten on save', async () => {
  const due = fakeElement();
  const { handle, type, written } = await wiredProposal([due]);
  await type('Report tomorrow');
  await due.fire('change');
  assert.equal(handle.tryApplyOnSubmit(), false);
  assert.equal(written.length, 0);
});

test('shopping: a split name typed back is added as typed, and "+" does not blur first', async () => {
  const { wireQuickAdd } = await import('../public/pages/shopping/views/quick-add.ts');
  const name = fakeElement();
  const qty = fakeElement();
  const button = fakeElement();
  const form = fakeElement();
  form.querySelector = () => button;
  /** @type {Record<string, any>} */
  const elements = { '#quick-add-form': form, '#item-name-input': name, '#item-qty-input': qty };
  wireQuickAdd(/** @type {any} */ ({ querySelector: (/** @type {string} */ sel) => elements[sel] ?? null }));

  let prevented = false;
  await button.fire('mousedown', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true);

  name.value = '7 Up';
  await name.fire('blur');
  assert.deepEqual([name.value, qty.value], ['Up', '7']);
  name.value = '7 Up';
  qty.value = '';
  await name.fire('blur');
  assert.deepEqual([name.value, qty.value], ['7 Up', '']);
});

test('a field the person set stays protected after "Apply" wrote another one (#3829)', async () => {
  const due = fakeElement();
  const time = fakeElement();
  const { handle, type, written, proposal } = await wiredProposal([due, time]);
  await due.fire('change');
  await type('Call at 4');
  await proposal.children[1].fire('click');
  assert.equal(written.length, 1, 'reach: Apply was pressed');
  await type('Call tomorrow');
  assert.equal(handle.tryApplyOnSubmit(), false, 'the chosen date is not replaced');
  assert.equal(written.length, 1);
});

test('the change events of "Apply" itself are not the person\'s', async () => {
  const time = fakeElement();
  const { handle, type, written, proposal } = await wiredProposal([time]);
  await type('Call at 4');
  await proposal.children[1].fire('click');
  await type('Call tomorrow');
  assert.equal(handle.tryApplyOnSubmit(), true);
  assert.equal(written.length, 2);
});

test('a weekday after a word that ends like a preposition is read (#3829)', () => {
  const read = (/** @type {string} */ text, /** @type {string} */ locale) => {
    const { title, date, time } = parseQuickDateTime(text, { locale, today: TODAY });
    return [title, date, time];
  };
  assert.deepEqual(read('Team Montag 16 Uhr', 'de'), ['Team', '2026-03-16', '16:00']);
  assert.deepEqual(read('Rugby Monday at 4', 'en'), ['Rugby', '2026-03-16', '16:00']);
  assert.deepEqual(read('Sport am Montag 16 Uhr', 'de'), ['Sport', '2026-03-16', '16:00']);
  assert.deepEqual(read('Montag Team 16 Uhr', 'de'), ['Team', '2026-03-16', '16:00']);
  assert.deepEqual(read('Museum 16 Uhr', 'de'), ['Museum', null, '16:00'], 'the hour likewise');
  assert.equal(read('Rosenmontag 16 Uhr', 'de')[1], null, 'a weekday inside a word is none');
});

test('shopping: a chosen suggestion is not split, until the person edits it (#3829)', async () => {
  const { wireQuickAdd, applyAutocompleteSuggestion } = await import('../public/pages/shopping/views/quick-add.ts');
  const name = fakeElement();
  const qty = fakeElement();
  const form = fakeElement();
  form.querySelector = () => null;
  /** @type {Record<string, any>} */
  const elements = { '#quick-add-form': form, '#item-name-input': name, '#item-qty-input': qty };
  const container = /** @type {any} */ ({ querySelector: (/** @type {string} */ sel) => elements[sel] ?? null });
  wireQuickAdd(container);
  applyAutocompleteSuggestion(container, /** @type {any} */ ({ dataset: { name: '7 Up', category: '', quantity: '' } }));
  await name.fire('blur');
  assert.deepEqual([name.value, qty.value], ['7 Up', '']);
  name.value = '6 Eggs';
  await name.fire('blur');
  assert.deepEqual([name.value, qty.value], ['Eggs', '6']);
});
