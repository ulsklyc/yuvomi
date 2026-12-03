/**
 * Modul: Erste Schritte auf der Uebersicht (R23 D14, Critique G6 P2 "Nach Tour
 *        Sackgasse"). Haelt die Bedingung (nur nach dem Rundgang, nur Admin,
 *        nie an der Wand), die drei Haken und ihr Ende, die Bauform und die
 *        Verdrahtung in dashboard.js fest.
 * Ausfuehren: node --test test/test-first-steps.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import {
  FIRST_STEPS, startFirstSteps, markFirstStep, dismissFirstSteps, firstStepsModel, firstStepsHtml, firstStepsActive,
} from '../public/utils/first-steps.js';
import { parseHtml, select, stylesheet } from './css-cascade.js';
import { overviewPage } from './c3-first-steps-overview.js';

register('./test-browser-loader.mjs', import.meta.url);

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), map };
}
const admin = { id: 1, role: 'admin' };
const t = (key) => key;

test('ohne Rundgang keine Karte - Bestandshaushalte sehen sie nach einem Update nie', () => {
  const storage = memoryStorage();
  assert.equal(firstStepsModel({ user: admin, storage }), null);
  startFirstSteps(storage);
  assert.ok(firstStepsModel({ user: admin, storage }), 'nach dem Rundgang steht sie');
});

test('nur fuer Admins, nie an der Wand, nie am Display-Konto', () => {
  const storage = memoryStorage();
  startFirstSteps(storage);
  assert.equal(firstStepsModel({ user: { role: 'member' }, storage }), null);
  assert.equal(firstStepsModel({ user: admin, wall: true, storage }), null);
  assert.equal(firstStepsModel({ user: { role: 'admin', access_scope: 'display' }, storage }), null);
});

test('drei Haken: Mitglieder aus der Zahl, Module und Region aus dem genommenen Weg; erledigt endet sie', () => {
  const storage = memoryStorage();
  startFirstSteps(storage);
  assert.deepEqual(FIRST_STEPS.map((s) => s.id), ['family', 'modules', 'region']);
  let model = firstStepsModel({ user: admin, storage, memberCount: 1 });
  assert.equal(model.doneCount, 0);
  model = firstStepsModel({ user: admin, storage, memberCount: 3 });
  assert.deepEqual(model.steps.map((s) => s.done), [true, false, false], 'zwei oder mehr Mitglieder: erledigt');
  markFirstStep('modules', storage);
  markFirstStep('region', storage);
  assert.equal(firstStepsModel({ user: admin, storage, memberCount: 3 }), null, 'alles erledigt: die Karte tritt ab');
  assert.equal(firstStepsModel({ user: admin, storage, memberCount: 1 }), null, 'und kommt nicht wieder');
});

test('weggeklickt bleibt weg, auch ein zweiter Rundgang startet sie nicht neu', () => {
  const storage = memoryStorage();
  startFirstSteps(storage);
  dismissFirstSteps(storage);
  assert.equal(firstStepsModel({ user: admin, storage }), null);
  startFirstSteps(storage);
  assert.equal(firstStepsModel({ user: admin, storage }), null);
});

test('Bauform: Abhakkreis als Zeichen, Zaehler, Schliessen mit Namen, erledigt fuer den Screenreader', () => {
  const storage = memoryStorage();
  startFirstSteps(storage);
  const html = firstStepsHtml(firstStepsModel({ user: admin, storage, memberCount: 2 }), t);
  assert.match(html, /<h2 class="first-steps__title" id="first-steps-title">firstSteps\.title<\/h2>/);
  assert.match(html, /class="first-steps__count">1\/3</);
  assert.match(html, /check-ring check-ring--static first-steps__ring check-ring--done/);
  assert.match(html, /<span class="sr-only">, firstSteps\.stepDone<\/span>/);
  assert.match(html, /aria-label="firstSteps\.dismiss"/);
  for (const step of FIRST_STEPS) assert.match(html, new RegExp(`href="${step.href}" data-first-step="${step.id}"`));
  // Eine Uebersetzung mit Markup darin wird Text, nicht HTML.
  const evil = firstStepsHtml(firstStepsModel({ user: admin, storage }), () => '<img src=x onerror=alert(1)>');
  assert.doesNotMatch(evil, /<img/);
});

// --------------------------------------------------------------------------
// Die Uebersicht als Programm (test/c3-first-steps-overview.js): gemessen wird,
// was ein Admin sieht - die Karte am Container der Uebersicht, ihr Zaehler, der
// Rundgang mit seinen Knoepfen und was nach ihm gilt.
// --------------------------------------------------------------------------

/** Die Uebersicht mit `members` Mitgliedern in der Antwort von /dashboard. */
/** @param {{ members?: number } & Omit<Parameters<typeof overviewPage>[0], 'dashboard'>} options */
const overview = ({ members = 3, ...rest }) => overviewPage({
  ...rest, dashboard: () => ({ users: Array.from({ length: members }, (_, i) => ({ id: i + 1 })) }),
});

/** @type {[string, string]} */
const ACTIVE = ['yuvomi-first-steps', JSON.stringify({ active: true, dismissed: false, done: {} })];

test('Uebersicht: die Karte steht vom ersten Bild an, und den Mitglieder-Haken setzt das Laden', async () => {
  const page = await overview({ user: admin, local: [ACTIVE, ['yuvomi-onboarded', '1']], members: 3 });
  try {
    assert.equal(page.count(), '0/3', 'vor den Daten steht die Karte schon - neben dem Skelett, wie der Zonen-Hinweis');
    await page.loaded();
    assert.equal(page.count(), '1/3', 'mit den Daten zaehlen drei Mitglieder als erledigter Familien-Schritt');
    assert.equal(page.host.children.filter((c) => /class="first-steps"/.test(c.html)).length, 1, 'eine Karte, nicht zwei');
  } finally {
    page.close();
  }
  // Ein Haushalt ohne laufende Karte sieht sie auch auf der Uebersicht nicht.
  const plain = await overview({ user: admin, local: [['yuvomi-onboarded', '1']] });
  try {
    await plain.loaded();
    assert.equal(plain.card(), null);
  } finally {
    plain.close();
  }
});

test('Uebersicht: nach dem ersten Rundgang beginnt die Karte, nach einer Wiederholung aus der Hilfe nicht', async () => {
  const first = await overview({ user: { ...admin, onboarding_pending: true }, members: 2 });
  try {
    await first.loaded();
    await first.waitForTour();
    assert.equal(first.card(), null, 'waehrend des Rundgangs noch keine Karte');
    first.press('onboarding.next');
    first.press('onboarding.next');
    first.press('onboarding.done');
    assert.equal(firstStepsActive(first.localStore), true, 'der erste Rundgang startet die Ersten Schritte');
    assert.equal(first.count(), '1/3', 'die Karte steht sofort, mit dem Mitglieder-Haken aus den geladenen Daten');
  } finally {
    first.close();
  }

  const replay = await overview({ user: admin, local: [['yuvomi-onboarded', '1']], session: [['yuvomi-replay-tour', '1']] });
  try {
    await replay.loaded();
    await replay.waitForTour();
    assert.equal(replay.sessionStore.getItem('yuvomi-replay-tour'), null, 'der Wunsch aus der Hilfe gilt einmal und ist verbraucht');
    replay.press('onboarding.next');
    replay.press('onboarding.next');
    replay.press('onboarding.done');
    assert.equal(firstStepsActive(replay.localStore), false, 'eine Wiederholung startet die Karte nicht - der Haushalt laeuft schon');
    assert.equal(replay.card(), null);
  } finally {
    replay.close();
  }
});

// R23 S10 (Critique G6 P3 "Tour ohne Zurueck"): der Rundgang hat ab Schritt 2
// einen Weg zurueck; Schritt 1 bietet stattdessen das Ueberspringen.
test('Rundgang: Ueberspringen auf Schritt 1, Zurueck ab Schritt 2, und Zurueck blendet rueckwaerts', async () => {
  const page = await overview({ user: { ...admin, onboarding_pending: true } });
  try {
    await page.loaded();
    await page.waitForTour();
    assert.deepEqual(page.labels(), ['onboarding.skip', 'onboarding.next']);
    page.press('onboarding.next');
    assert.deepEqual(page.labels(), ['common.back', 'onboarding.next']);
    assert.deepEqual(page.swaps.at(-1), ['swapContent', 1], 'Weiter blendet in Leserichtung');
    page.press('common.back');
    assert.deepEqual(page.swaps.at(-1), ['swapContent', -1], 'Zurueck blendet gegen die Leserichtung');
    assert.deepEqual(page.labels(), ['onboarding.skip', 'onboarding.next'], 'wieder auf Schritt 1');
    page.press('onboarding.next');
    page.press('onboarding.next');
    assert.deepEqual(page.labels(), ['common.back', 'onboarding.done'], 'der letzte Schritt: Zurueck und Fertig');
  } finally {
    page.close();
  }
});

test('Karte: ihre Flaeche ist die Kartenflaeche der App', () => {
  const storage = /** @type {any} */ (memoryStorage());
  startFirstSteps(storage);
  const sheet = stylesheet('../public/styles/dashboard.css');
  const [card] = select(parseHtml(firstStepsHtml(firstStepsModel({ user: admin, storage }), t)), '.first-steps');
  assert.equal(sheet.value(card, 'background-color'), sheet.resolve('var(--color-surface)'));
});

// Die Hilfe bietet den Rundgang erneut an. router.js laesst sich nicht
// importieren (siehe test/router-navigate-harness.js), showHelpModal() hat
// keinen Ausgang: bis dahin bleibt hier der Text-Leser. Die Seite der
// Uebersicht, die den Wunsch einloest, misst der Test oben.
test('Hilfe: der Knopf merkt den Wunsch zum Rundgang und fuehrt zur Uebersicht', () => {
  const router = readFileSync(new URL('../public/router.js', import.meta.url), 'utf8');
  const help = router.slice(router.indexOf('function showHelpModal()'), router.indexOf('function showHelpModal()') + 6000);
  assert.match(help, /data-help-tour/);
  assert.match(help, /sessionStorage\.setItem\('yuvomi-replay-tour', '1'\)/);
  assert.match(help, /navigate\('\/'\);/);
});

test('R24: firstStepsActive sagt, ob die Karte laeuft', () => {
  const data = new Map();
  const storage = { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)) };
  assert.equal(firstStepsActive(storage), false, 'vor dem Rundgang');
  startFirstSteps(storage);
  assert.equal(firstStepsActive(storage), true, 'nach dem Rundgang');
  dismissFirstSteps(storage);
  assert.equal(firstStepsActive(storage), false, 'weggeklickt');
});
