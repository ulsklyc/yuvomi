/**
 * Tests: View Transitions, ausgerechnet am Baum ihrer Bilder (R8, Phase 4).
 * Modul: public/styles/layout.css (Seitenwechsel, Region, Seitenleiste, Theme) an dem Baum aus
 *        Gruppe, altem und neuem Bild, unter dem das Stylesheet des Browsers liegt (test/css-motion.js),
 *        und an der gezeichneten Shell (test/drawn-app.js) fuer die Namen.
 *
 * WARUM: Diese Zusagen standen als Regex auf Regeltext in test-motion.js. Ob ein Bild blendet, steht aber
 * nie in EINER Regel: seine Dauer erbt es von der Gruppe, seine Fuellung auch, und ein `animation: none`
 * an der Gruppe nimmt ihm beide. Hier zaehlt, was am Ende gilt.
 *
 * Ausfuehren: npm run test:view-transition-cascade
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appCss, live, one, withPage, withShell } from './drawn-app.js';
import { DESKTOP, PHONE, px } from './css-cascade.js';
import { animationLonghands, frames, inMs, moved, pictures } from './css-motion.js';

/** @typedef {typeof PHONE} Env */
/** @param {Env} env @returns {Env} */
const reduced = (env) => ({ ...env, media: { ...env.media, 'prefers-reduced-motion': 'reduce' } });
/** @param {string} name */
const token = (name) => appCss().resolve(`var(${name})`);
/** @param {string} name */
const ms = (name) => inMs(token(name));
/** Eine laufende Bewegung - Pflicht. @param {ReturnType<ReturnType<typeof pictures>['run']>} run @param {string} what */
function running(run, what) {
  assert.ok(typeof run === 'object', `${what}: ${run} statt einer Bewegung`);
  return run;
}
/** Namen, die ein Wechsel im Bild hat; was davon das Chrome ist, steht. */
const CHROME = ['nav-sidebar', 'nav-bottom', 'nav-bottom-indicator', 'page-fab', 'kitchen-tabs'];

test('Selbstprobe: ohne eine Regel der App blendet ein Bild 250 ms, erbt von der Gruppe und haelt sein Ende', () => {
  const vt = pictures({ names: { fremd: 'both' }, env: PHONE });
  // `(*)` trifft auch einen fremden Namen; die Fuellung kommt aus dem Stylesheet des Browsers.
  assert.equal(running(vt.run('old', 'fremd'), 'altes Bild').name, 'ua-fade-out');
  assert.equal(running(vt.run('new', 'fremd'), 'neues Bild').fill, 'both');
  assert.deepEqual(animationLonghands('fade 200ms cubic-bezier(0, 0, 1, 1) 50ms both'), {
    'animation-name': 'fade', 'animation-duration': '200ms', 'animation-delay': '50ms', 'animation-timing-function': 'cubic-bezier(0, 0, 1, 1)', 'animation-fill-mode': 'both', 'animation-iteration-count': '1',
  });
  assert.equal(animationLonghands('none')['animation-name'], 'none');
});

test('eine Gruppe laeuft --duration-md auf --ease-out, nicht 250 ms auf der Kurve des Browsers, und ihre Bilder mit ihr', () => {
  // Gemessen vorher: Gruppe 250ms (UA), Bilder 200ms - die Transition stand 306-316ms und schluckte so lange Tipps.
  for (const env of [PHONE, DESKTOP]) {
    const vt = pictures({ names: { root: 'both', fremd: 'both' }, env });
    for (const name of ['root', 'fremd']) {
      for (const kind of /** @type {const} */ (['group', 'old', 'new'])) {
        const { ms: took, curve } = running(vt.run(kind, name), `${kind}(${name})`);
        assert.deepEqual([took, curve], [ms('--duration-md'), token('--ease-out')], `${kind}(${name})`);
      }
    }
  }
});

test('das Chrome steht: keine Gruppe gleitet, das alte Bild entfaellt, das neue blendet nicht', () => {
  for (const env of [PHONE, DESKTOP, reduced(PHONE)]) {
    const vt = pictures({ names: Object.fromEntries(CHROME.map((n) => [n, 'both'])), env });
    for (const name of CHROME) {
      assert.deepEqual([vt.run('group', name), vt.run('old', name), vt.run('new', name)], ['steht', 'weg', 'steht'], name);
    }
    // Der backdrop-filter der Gruppe folgt ihrem Kasten: ohne Radius blurrte ein Rechteck ueber die Rundung hinaus.
    for (const name of ['nav-bottom', 'page-fab']) assert.equal(vt.value('group', name, 'border-radius'), token('--radius-full'), `Gruppe ${name} ohne Rundung`);
  }
  // Kommt oder geht das Chrome, ist sein Bild allein: es bleibt gezeichnet.
  for (const name of CHROME) assert.notEqual(pictures({ names: { [name]: 'old' }, env: PHONE }).run('old', name), 'weg', `${name}: das einzige Bild fehlt`);
});

test('ein Bild, das unter einer stehenden Gruppe blendet, haelt sein Ende - sonst steht es im letzten Frame wieder deckend', () => {
  // Gemessen (R21): `animation: none` an der Gruppe nimmt den Bildern auch `fill-mode: both` des Browsers.
  let checked = 0;
  for (const env of [PHONE, reduced(PHONE)]) {
    for (const types of [[], ['region-forward'], ['region-back'], ['region-fade']]) {
      const names = ['root', 'page-toolbar', 'region-swap', 'sidebar-panel', 'sidebar-content', ...CHROME];
      const vt = pictures({ names: Object.fromEntries(names.map((n) => [n, 'both'])), types, env });
      for (const name of names) {
        for (const kind of /** @type {const} */ (['old', 'new'])) {
          const run = vt.run(kind, name);
          if (typeof run === 'string' || vt.run('group', name) !== 'steht') continue;
          checked += 1;
          assert.match(run.fill, /^(?:both|forwards)$/, `${types[0] ?? 'ohne Typ'}: ${kind}(${name}) blendet ohne Fuellung (Geisterframe)`);
        }
      }
    }
  }
  assert.ok(checked >= 12, `Reichweite: nur ${checked} blendende Bilder unter einer stehenden Gruppe`);
});

test('der Seitenwechsel schneidet (html.page-cut): Wurzel und Kopf zeigen nur ihr neues Bild, ohne Blende', () => {
  for (const env of [PHONE, DESKTOP, reduced(PHONE)]) {
    const names = /** @type {Record<string, 'both'>} */ ({ root: 'both', 'page-toolbar': 'both' });
    const cut = pictures({ names, classes: ['page-swapping', 'page-cut'], env });
    for (const name of Object.keys(names)) assert.deepEqual([cut.run('group', name), cut.run('old', name), cut.run('new', name)], ['steht', 'weg', 'steht'], `${name}: doppelt belichtet`);
    // Nur die Klasse schneidet: ohne sie (Theme-Wechsel) blenden dieselben Bilder.
    const theme = pictures({ names, env });
    for (const name of Object.keys(names)) for (const kind of /** @type {const} */ (['old', 'new'])) running(theme.run(kind, name), `Theme ${kind}(${name})`);
  }
  // Der eigene Typ der Kueche ist darin aufgegangen: er aendert nichts mehr.
  const plain = pictures({ names: { root: 'both', 'kitchen-tabs': 'both' }, env: PHONE });
  const kitchen = pictures({ names: { root: 'both', 'kitchen-tabs': 'both' }, types: ['kitchen'], env: PHONE });
  for (const name of ['root', 'kitchen-tabs']) for (const kind of /** @type {const} */ (['group', 'old', 'new'])) assert.deepEqual(kitchen.run(kind, name), plain.run(kind, name), `kitchen: ${kind}(${name})`);
});

test('reduzierte Bewegung: jede Gruppe steht, Wurzel und Kopf blenden kurz, die stehenden Namen gar nicht', () => {
  const names = ['root', 'page-toolbar', 'region-swap', 'sidebar-panel', 'fremd', ...CHROME];
  const vt = pictures({ names: Object.fromEntries(names.map((n) => [n, 'both'])), env: reduced(PHONE) });
  for (const name of names) assert.equal(vt.run('group', name), 'steht', `Gruppe ${name} traegt Lage und Groesse`);
  for (const name of ['root', 'page-toolbar']) {
    for (const kind of /** @type {const} */ (['old', 'new'])) assert.equal(running(vt.run(kind, name), `${kind}(${name})`).ms, ms('--duration-sm'), `${kind}(${name}): keine kurze Ersatz-Blende`);
  }
  for (const name of ['fremd', 'sidebar-panel']) for (const kind of /** @type {const} */ (['old', 'new'])) assert.equal(vt.run(kind, name), 'steht', `${kind}(${name})`);
});

test('das Siegel reist von der Kachel in den Kopf nur unter html.seal-travel, nur ueber translate und scale (#1803)', () => {
  const names = /** @type {Record<string, 'both'>} */ ({ 'module-seal': 'both' });
  for (const env of [PHONE, DESKTOP]) {
    const vt = pictures({ names, classes: ['page-swapping', 'page-cut', 'seal-travel'], env });
    assert.equal(vt.run('old', 'module-seal'), 'weg', 'das alte Siegel laege als zweites ueber dem reisenden');
    for (const [kind, prop] of /** @type {const} */ ([['group', 'translate'], ['new', 'scale']])) {
      const { name, ms: took, curve } = running(vt.run(kind, 'module-seal'), kind);
      assert.deepEqual(moved(name), [prop], `${kind}: ${name}`);
      assert.deepEqual([took, curve], [ms('--duration-md'), token('--ease-out')], kind);
    }
    // Ohne Partner im neuen Kopf steht nichts, und ein einzelnes altes Bild verblasst nicht an seinem Ort.
    const lone = pictures({ names, env });
    assert.deepEqual([lone.run('group', 'module-seal'), lone.run('old', 'module-seal'), lone.run('new', 'module-seal')], ['steht', 'weg', 'steht']);
  }
  const still = pictures({ names, classes: ['seal-travel'], env: reduced(PHONE) });
  assert.deepEqual([still.run('group', 'module-seal'), still.run('old', 'module-seal'), still.run('new', 'module-seal')], ['steht', 'weg', 'steht'], 'reduzierte Bewegung: nichts davon');
});

/** Der Weg eines Stuetzpunkts in Prozent der Region, mit eingesetzter Richtung. @param {ReturnType<typeof pictures>} vt @param {'old' | 'new'} kind @param {string} name @param {number} stop */
function travel(vt, kind, name, stop) {
  const raw = frames(name).get(stop)?.get('translate');
  assert.ok(raw, `${name}: kein Weg bei ${stop} %`);
  const value = vt.resolve(kind, 'region-swap', raw.replace(/\s+0$/, ''));
  return px(value.replace(/([\d.]+)%/g, '$1px'));
}

test('der Wechsel einer Region: vorwaerts kommt sie von der Seite, zurueck geht sie dorthin, und oben liegt, was sich ganz bewegt', () => {
  for (const [dir, sign] of /** @type {[string, number][]} */ ([['', 1], ['rtl', -1]])) {
    const at = (/** @type {string} */ type) => pictures({ names: { root: 'both', 'region-swap': 'both' }, types: [type], dir, env: PHONE });
    const forward = at('region-forward');
    const back = at('region-back');
    const arrive = running(forward.run('new', 'region-swap'), 'vorwaerts neu');
    const recede = running(forward.run('old', 'region-swap'), 'vorwaerts alt');
    const leave = running(back.run('old', 'region-swap'), 'zurueck alt');
    const comeBack = running(back.run('new', 'region-swap'), 'zurueck neu');
    const [inWay, underWay, outWay, returnWay] = [travel(forward, 'new', arrive.name, 0), travel(forward, 'old', recede.name, 100), travel(back, 'old', leave.name, 100), travel(back, 'new', comeBack.name, 0)];
    assert.ok(inWay * sign > 0, `${dir || 'ltr'}: das Neue kommt von ${inWay}`);
    assert.equal(outWay, inWay, `${dir || 'ltr'}: zurueck geht es denselben Weg hinaus`);
    // Die untere Ebene rueckt gegenlaeufig und kuerzer.
    for (const under of [underWay, returnWay]) assert.ok(under * sign < 0 && Math.abs(under) < Math.abs(inWay), `${dir || 'ltr'}: die untere Ebene rueckt ${under}`);
    assert.ok(Number(back.value('old', 'region-swap', 'z-index')) > Number(back.value('new', 'region-swap', 'z-index') ?? 0), 'zurueck liegt die alte Ebene oben');
    assert.ok(!(Number(forward.value('old', 'region-swap', 'z-index') ?? 0) > 0), 'vorwaerts liegt die neue oben');
    for (const run of [arrive, recede, leave, comeBack]) assert.deepEqual([run.ms, run.curve], [ms('--duration-lg'), token('--ease-out')], run.name);
    for (const [name, vt] of /** @type {[string, ReturnType<typeof pictures>][]} */ ([['vorwaerts', forward], ['zurueck', back], ['blende', at('region-fade')]])) {
      assert.deepEqual([vt.run('old', 'root'), vt.run('new', 'root')], ['weg', 'steht'], `${name}: eine eingefrorene Segment-Kapsel in der Wurzel`);
      assert.equal(vt.run('group', 'region-swap'), 'steht', name);
      assert.match(vt.value('group', 'region-swap', 'overflow') ?? '', /^clip visible$/, `${name}: waagerecht gleitet nichts ueber die Region hinaus, senkrecht laeuft das alte Bild aus`);
      for (const kind of /** @type {const} */ (['old', 'new'])) assert.equal(vt.value(kind, 'region-swap', 'mix-blend-mode'), 'normal', `${name}: ${kind}`);
    }
  }
});

test('der Wechsel einer Region ohne Richtung und jeder unter reduzierter Bewegung blendet nur', () => {
  for (const [env, types] of /** @type {[Env, string[]][]} */ ([[PHONE, ['region-fade']], [reduced(PHONE), ['region-forward', 'region-back', 'region-fade']]])) {
    for (const type of types) {
      const vt = pictures({ names: { root: 'both', 'region-swap': 'both' }, types: [type], env });
      for (const [kind, stop] of /** @type {['old' | 'new', number][]} */ ([['old', 100], ['new', 0]])) {
        const { name } = running(vt.run(kind, 'region-swap'), `${type}: ${kind}`);
        assert.deepEqual(moved(name), ['opacity'], `${type}: ${kind} bewegt mehr als die Deckkraft (${name})`);
        assert.equal(frames(name).get(stop)?.get('opacity'), '0', `${type}: ${kind}`);
      }
    }
  }
});

test('R24 S12: Tafel und Inhalt der Seitenleiste gleiten im Takt der Tokens, ihre Bilder werden nicht gestaucht', () => {
  const vt = pictures({ names: { 'sidebar-panel': 'both', 'sidebar-content': 'both' }, classes: ['sidebar-gliding'], env: DESKTOP });
  for (const name of ['sidebar-panel', 'sidebar-content']) {
    const { ms: took, curve } = running(vt.run('group', name), name);
    assert.deepEqual([took, curve], [ms('--duration-xl'), token('--ease-out')], name);
    for (const kind of /** @type {const} */ (['old', 'new'])) {
      assert.deepEqual([vt.value(kind, name, 'object-fit'), vt.value(kind, name, 'inline-size')], ['none', 'auto'], `${kind}(${name}) wird gestaucht`);
      assert.equal(vt.value(kind, name, 'object-position'), 'left top', `${kind}(${name})`);
    }
  }
});

// ------------------------------------------------------------------
// Wer traegt die Namen? An der gezeichneten Shell.
// ------------------------------------------------------------------

/** Die Traeger eines `view-transition-name` im Dokument: Name -> Elemente. @param {any} doc @param {ReturnType<typeof appCss>} css @param {Env} env */
function bearers(doc, css, env) {
  /** @type {Map<string, any[]>} */
  const out = new Map();
  for (const el of [doc.documentElement, ...doc.documentElement.descendants()]) {
    const name = css.value(el, 'view-transition-name', { env, state: live() });
    if (name && name !== 'none') out.set(name, [...(out.get(name) ?? []), el]);
  }
  return out;
}

const FAB = '<button type="button" class="page-fab"><svg></svg></button>';

test('das Chrome traegt seine Namen nur waehrend des Wechsels, je genau einer, und der der Kapsel sitzt am Glas selbst', async () => {
  for (const width of [390, 1280]) {
    await withShell({ width }, async ({ doc, app }) => {
      const env = width < 1024 ? PHONE : DESKTOP;
      const css = appCss();
      one(app, '#fab-layer').insertAdjacentHTML('beforeend', FAB);
      // Ein im Kopf angedockter FAB steht im Inhalt: er traegt den Namen nicht mit, ein doppelter verwirft die ganze Transition.
      one(app, '#main-content').insertAdjacentHTML('beforeend', FAB.replace('page-fab', 'page-fab page-fab--docked'));
      assert.deepEqual([...bearers(doc, css, env).keys()], [], 'in Ruhe traegt etwas einen Namen und ist damit Backdrop Root');
      const html = doc.documentElement;
      html.classList.add('page-swapping');
      const named = bearers(doc, css, env);
      for (const [name, els] of named) assert.equal(els.length, 1, `${name} steht ${els.length} mal`);
      const carrier = (/** @type {string} */ name) => { const [el] = named.get(name) ?? []; assert.ok(el, `${name} hat keinen Traeger`); return el; };
      assert.ok(carrier('nav-bottom').matches('.nav-bottom__items'));
      assert.notEqual(css.value(carrier('nav-bottom'), 'backdrop-filter', { env, state: live() }) ?? 'none', 'none', 'die Gruppe hat kein Glas zu uebernehmen');
      assert.equal(css.value(carrier('nav-bottom'), 'border-radius', { env, state: live() }), token('--radius-full'), 'die Kapsel ist anders gerundet als ihre Gruppe');
      assert.ok(carrier('nav-bottom-indicator').matches('.nav-bottom__indicator'));
      assert.ok(carrier('page-fab').matches('#fab-layer .page-fab'));
      assert.ok(carrier('nav-sidebar').matches('.nav-sidebar'));
      html.classList.remove('page-swapping');
    });
  }
});

/** Uebergaenge, die den Inhalt in jedem Frame neu auslegen, wenn die Leiste klappt. */
const SIDEWAYS = /(?:^|,\s*)(?:all|width|inline-size|margin|margin-(?:left|inline)[\w-]*|padding|padding-(?:left|inline)[\w-]*)\s/;

test('R24 S12: die Seitenleiste traegt ihre Namen nur, waehrend sie klappt, und ihr Layout springt', async () => { await withShell({ width: 1280 }, ({ doc, app }) => {
  const css = appCss();
  const at = (/** @type {any} */ el, /** @type {string} */ prop) => css.value(el, prop, { env: DESKTOP, state: live() });
  const content = one(app, '.app-content');
  const sidebar = one(app, '.nav-sidebar');
  assert.doesNotMatch(at(content, 'transition') ?? '', SIDEWAYS, 'der Inhalt wird Frame fuer Frame neu ausgelegt');
  doc.documentElement.classList.add('sidebar-gliding');
  const named = bearers(doc, css, DESKTOP);
  assert.deepEqual([...named.keys()].sort(), ['sidebar-content', 'sidebar-panel']);
  assert.ok(named.get('sidebar-panel')?.[0] === sidebar && named.get('sidebar-content')?.[0] === content, 'die Namen sitzen an Tafel und Inhalt');
  assert.equal(at(sidebar, 'transition'), 'none', 'die Breite springt im neuen Bild nicht');
  // Der Inhalt haelt auch waehrend des Klappens still.
  assert.doesNotMatch(at(content, 'transition') ?? '', SIDEWAYS);
}); });

test('die Kuechen-Leiste und der Kopf einer Seite: kein zweiter Traeger desselben Namens', async () => {
  let kitchen = 0;
  for (const name of ['meals', 'shopping', 'pantry', 'recipes', 'tasks']) {
    await withPage(name, 390, (container, doc) => {
      const css = appCss(`${name}.css`);
      const named = bearers({ documentElement: container ?? doc.documentElement }, css, PHONE);
      for (const [vtName, els] of named) assert.equal(els.length, 1, `${name}: ${vtName} steht ${els.length} mal`);
      kitchen += named.has('kitchen-tabs') ? 1 : 0;
    });
  }
  assert.ok(kitchen > 0, 'Reichweite: eine Kuechenseite mit ihrer Leiste');
});
