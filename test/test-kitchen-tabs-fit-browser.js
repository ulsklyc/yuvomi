/**
 * Modul: Der Suchschalter der Kuechenleiste ist 24px breit und trifft 44px (#2043) - Browser-Sonde
 * Zweck: Die Leiste traegt vier Tabs mit Zaehlern UND eine Trailing-Zone mit
 *        Suchschalter. Bei 375px passt das nur, wenn der Schalter wirklich
 *        24px breit ist.
 * Ausfuehren: npm run test:kitchen-tabs-fit-browser (haengt an test:document-guards)
 *
 * WARUM IM BROWSER. Die Unit-Probe in test-kitchen-cascade.js rechnet mit
 * Deklarationen, und genau daran ist der erste Versuch vorbeigelaufen: das
 * Modul deckelte den Knopf mit `max-width: 24px`, waehrend `.btn--icon` in
 * layout.css `min-width: var(--target-base)` setzt. In CSS gewinnt `min-width`
 * gegen `max-width` - der Knopf blieb 48px breit, die Leiste brauchte 398px
 * von 375, und die Deklaration sagte trotzdem 24. Eine gerechnete Breite kann
 * das nicht sehen; der Browser schon. Seitdem traegt die Shell die Groesse
 * (`.btn--icon-tight`), und hier wird sie GEMESSEN.
 *
 * ZWEITE MESSUNG: die Trefferflaeche. 24px ist der WCAG-2.5.8-Boden, nicht die
 * Flaeche, die ein Finger bekommen soll - ein ::before zieht sie auf
 * --target-base. Gepruefte wird sie mit elementFromPoint an ihren Raendern,
 * nicht an der inset-Deklaration: eine Flaeche, die rechnerisch da ist, aber
 * von einem Nachbarn verdeckt wird, trifft nicht.
 *
 * DIE SONDE PRUEFT ZUERST, DASS SIE ETWAS MISST: ohne die Variante ist der
 * Knopf wieder --target-base breit und die Leiste braucht genau die 24px mehr.
 * Steht beides nicht in der Gegenprobe, misst die Sonde die falsche Kante.
 *
 * WAS HIER NICHT GEPRUEFT WIRD, UND WARUM: die absolute Zusage „374,3px von
 * 375". `--font-sans` ist ein System-Stack (tokens.css) - auf dem iPhone ist
 * das SF Pro Text, in headless Chrome auf einem Linux-Runner die dort
 * installierte Ersatzschrift. Die ist breiter, und die Leiste laeuft in dieser
 * Sonde deshalb auch mit den 24px ueber. Eine absolute Breitenzusage waere hier
 * also eine Zusage ueber die Schriften des Runners, nicht ueber die App. Die
 * kalibrierten Wortbreiten stehen in test-kitchen-cascade.js (`WORD`), gemessen in
 * der echten Schrift; diese Sonde haelt das, was von der Maschine unabhaengig
 * ist: die GERENDERTE Breite des Knopfes, die Trefferflaeche, und dass die
 * Variante der Leiste genau die Differenz der beiden Zielgroessen spart.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { tempDir } from './tmp-dir.js';
import { styleTags } from './read-source.js';

const SHEETS = ['tokens', 'reset', 'layout', 'typography', 'sub-tabs', 'kitchen-tabs'];

/* Die vier Kuechen-Tabs mit den Zaehlern, die Einkauf und Vorrat tragen - der
 * aktive Tab zeigt seinen nicht. Rezepte ist aktiv, weil Rezepte und Vorrat
 * die Zone fuellen und Rezepte das laengere Wort hat. */
const TABS = [
  { label: 'Mahlzeiten', badge: null },
  { label: 'Rezepte', badge: null, active: true },
  { label: 'Einkauf', badge: '23' },
  { label: 'Vorrat', badge: '12' },
];

const tab = ({ label, badge, active }) => `<a class="sub-tab${active ? ' sub-tab--active' : ''}" href="#"${active ? ' aria-current="page"' : ''}>`
  + `<span class="sub-tab__label">${label}</span> `
  + `<span class="sub-tab__badge"${badge ? '' : ' hidden'}>${badge ?? ''}</span></a>`;

/* `btn--icon-tight` ist die Variante, um die es geht. Die Gegenprobe nimmt sie
 * dem Knopf wieder weg, deshalb steht die Leiste zweimal auf der Seite.
 *
 * Die Klassen sind die von renderSubTabs(): `sub-tabs-bar kitchen-tabs-bar`.
 * Darauf kommt es an - `.sub-tabs-bar` traegt `overflow-x: auto` und
 * `.sub-tab` traegt `flex-shrink: 0`, also SCROLLT die Leiste, statt Labels zu
 * kuerzen. Siegel und Titel stehen mit in der Probe, weil die echte Leiste sie
 * baut; mobil nimmt ihnen kitchen-tabs.css die Breite (`display: none`). */
const bar = (id, tightClass) => `<div id="${id}" class="kitchen-tabs-host">
  <nav class="sub-tabs-bar kitchen-tabs-bar" aria-label="Kueche">
    <span class="module-seal module-seal--head" aria-hidden="true"><i data-lucide="utensils"></i></span>
    <span class="sub-tabs-bar__title" aria-hidden="true">Kueche</span>
    ${TABS.map(tab).join('\n    ')}
    <div class="kitchen-tabs-bar__trailing">
      <button type="button" class="btn btn--icon ${tightClass} btn--ghost recipes-search-toggle" aria-label="Suche">
        <i data-lucide="search" aria-hidden="true"></i>
      </button>
    </div>
  </nav>
</div>`;

const PAGE = `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${styleTags(SHEETS)}
<style>
  /* Das Seitenpolster der Shell, in dem die Leiste steht (--space-4 je Seite). */
  .kitchen-tabs-host { padding-inline: var(--space-4); }
</style>
</head><body>
${bar('host-tight', 'btn--icon-tight')}
${bar('host-plain', '')}
</body></html>`;

/** @type {any} */
let browser;
/** @type {string} */
let url;

before(async () => {
  // tempDir() raeumt beim Prozessende weg (test/tmp-dir.js, test:tmp-clean).
  const file = join(tempDir('yuvomi-kitchen-fit-'), 'bar.html');
  writeFileSync(file, PAGE);
  url = pathToFileURL(file).href;
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
});

/**
 * Misst eine der beiden Leisten bei 375px am FINGER: `hover: none` schaltet
 * --target-base in tokens.css auf --target-lg (48px), und das ist der Fall,
 * in dem die Leiste zu breit wurde.
 */
async function measure(hostId) {
  const page = await browser.newPage();
  try {
    // `hasTouch`/`isMobile` statt emulateMediaFeatures: Puppeteer kennt
    // `hover` dort nicht, und die uebrigen Sonden des Repos stellen den Finger
    // genauso ein (test-dashboard-surface-browser.js).
    await page.setViewport({
      width: 375, height: 760, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    });
    await page.goto(url);
    await page.evaluate(() => document.fonts.ready);
    return await page.evaluate((hostId) => {
      // Nur die gemessene Leiste steht auf der Seite - die andere wuerde mit
      // ihrer eigenen Breite nichts verfaelschen, aber elementFromPoint soll
      // eindeutig sein.
      for (const host of document.querySelectorAll('.kitchen-tabs-host')) {
        if (host.id !== hostId) host.remove();
      }
      const host = document.getElementById(hostId);
      const nav = host.querySelector('.kitchen-tabs-bar');
      const btn = host.querySelector('.kitchen-tabs-bar__trailing .btn--icon');
      const r = btn.getBoundingClientRect();

      // Die Trefferflaeche, wie sie der Finger findet: vom ::before nach oben
      // und unten gezogen. Gesucht wird der aeusserste Punkt auf der
      // Mittelachse des Knopfes, der noch den Knopf trifft.
      const x = Math.round(r.left + r.width / 2);
      const hits = (y) => {
        const el = document.elementFromPoint(x, y);
        return !!el && (el === btn || btn.contains(el));
      };
      let top = Math.round(r.top + r.height / 2);
      let bottom = top;
      while (top > 0 && hits(top - 1)) top -= 1;
      while (bottom < window.innerHeight - 1 && hits(bottom + 1)) bottom += 1;

      return {
        // Die gerenderte Breite des Knopfes - der Wert, den die Deklaration
        // behauptete und nicht lieferte.
        width: Math.round(r.width * 10) / 10,
        height: Math.round(r.height * 10) / 10,
        // Die gemessene Trefferflaeche, nicht die gerechnete.
        hitHeight: bottom - top + 1,
        // Laeuft die Leiste ueber? scrollWidth > clientWidth heisst: sie scrollt.
        barScrollWidth: nav.scrollWidth,
        barClientWidth: nav.clientWidth,
        overflow: nav.scrollWidth - nav.clientWidth,
        targetBase: getComputedStyle(document.documentElement).getPropertyValue('--target-base').trim(),
      };
    }, hostId);
  } finally {
    await page.close();
  }
}

test('der Suchschalter misst gerenderte 24px, nicht die 48px der Shell-Basis', async () => {
  const m = await measure('host-tight');

  // Die Vorbedingung des Falls: am Finger steht --target-base auf 48px.
  assert.equal(m.targetBase, '48px',
    `am Finger muss --target-base 48px sein, gemessen: ${m.targetBase}`);

  assert.ok(Math.abs(m.width - 24) <= 0.5,
    `der Schalter ist ${m.width}px breit, erwartet werden 24px (--space-6). `
    + 'Deckelt ein Modul ihn wieder mit max-width, gewinnt min-width aus .btn--icon '
    + 'und der Knopf steht still auf --target-base.');
  assert.ok(Math.abs(m.height - 24) <= 0.5,
    `der Schalter ist ${m.height}px hoch, erwartet werden 24px`);
});

test('die Trefferflaeche des 24px-Schalters erreicht --target-base', async () => {
  const m = await measure('host-tight');

  // 24px ist der WCAG-Boden der SICHTBAREN Taste; der Finger bekommt
  // --target-base, gezogen vom ::before der Zone.
  assert.ok(m.hitHeight >= 44,
    `die Trefferflaeche ist ${m.hitHeight}px hoch, mindestens 44px werden getroffen `
    + '(::before der Trailing-Zone). Verdeckt ein Nachbar sie, faellt der Wert hier und nicht in der Deklaration.');
});

test('die Gegenprobe: ohne die Variante kostet der Schalter die Leiste genau die Differenz', async () => {
  const tight = await measure('host-tight');
  const plain = await measure('host-plain');

  assert.ok(Math.abs(plain.width - parseFloat(plain.targetBase)) <= 0.5,
    `ohne btn--icon-tight muss der Schalter wieder --target-base (${plain.targetBase}) breit sein, `
    + `gemessen: ${plain.width}px. Tut er das nicht, misst die Sonde nicht die Breite des Knopfes.`);

  // Der Gewinn der Variante, unabhaengig von der Schrift des Runners: die
  // Leiste braucht genau die Differenz der beiden Zielgroessen weniger.
  const gewinn = plain.barScrollWidth - tight.barScrollWidth;
  const erwartet = plain.width - tight.width;
  assert.ok(Math.abs(gewinn - erwartet) <= 1,
    `die Variante muss der Leiste ${erwartet}px sparen, gemessen: ${gewinn}px `
    + `(${plain.barScrollWidth}px ohne, ${tight.barScrollWidth}px mit). Spart sie nichts, `
    + 'steht der Knopf nicht in der Zone, die die Breite der Leiste bestimmt.');
});

/* DIE ZONE DECKT NUR AB, WAS HINTER IHR DURCHSCROLLT (#3848). Ihr Grund und ihr
 * weicher Rand lagen auch dann auf dem letzten Tab, wenn die Leiste Platz hatte
 * und nichts scrollte. Den Zustand meldet dieselbe Klasse wie in der App
 * (`has-fade-end`, utils/scroll-fade.ts); hier setzt ihn die Sonde nach der
 * gemessenen Breite. */
/** @param {number} width @param {string} [dir] */
async function cover(width, dir = 'ltr') {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width, height: 760, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.goto(url);
    await page.evaluate(() => document.fonts.ready);
    return await page.evaluate((/** @type {string} */ dir) => {
      document.documentElement.dir = dir;
      const nav = /** @type {HTMLElement} */ (document.querySelector('#host-tight .kitchen-tabs-bar'));
      const zone = /** @type {HTMLElement} */ (nav.querySelector('.kitchen-tabs-bar__trailing'));
      const read = () => {
        const hidden = nav.scrollWidth - nav.clientWidth - Math.abs(nav.scrollLeft);
        nav.classList.toggle('has-fade-end', hidden > 0.5);
        const style = getComputedStyle(zone);
        return { hidden, shadow: style.boxShadow, ground: style.backgroundColor };
      };
      const start = read();
      nav.scrollLeft = (dir === 'rtl' ? -1 : 1) * nav.scrollWidth;
      return { start, end: read() };
    }, dir);
  } finally {
    await page.close();
  }
}

const CLEAR = 'rgba(0, 0, 0, 0)';

test('#3848: hat die Leiste Platz, liegt nichts von der Zone auf dem letzten Tab', async () => {
  for (const dir of ['ltr', 'rtl']) {
    const { start } = await cover(600, dir);
    assert.ok(start.hidden <= 0.5, `bei 600px darf nichts ueberlaufen, gemessen: ${start.hidden}px`);
    assert.deepEqual([start.shadow, start.ground], ['none', CLEAR], dir);
  }
});

test('#3848: scrollt die Leiste, deckt die Zone die Tabs ab, bis das Ende erreicht ist', async () => {
  for (const dir of ['ltr', 'rtl']) {
    const { start, end } = await cover(300, dir);
    assert.ok(start.hidden > 2, `bei 300px muss die Leiste ueberlaufen, gemessen: ${start.hidden}px`);
    assert.notEqual(start.shadow, 'none', dir);
    assert.notEqual(start.ground, CLEAR, dir);
    // Der weiche Rand liegt auf der Seite der Tabs: links, von rechts nach links rechts.
    const x = Number(/(-?[\d.]+)px/.exec(start.shadow.replace(/^\w+\([^)]*\)/, ''))?.[1]);
    assert.ok(dir === 'rtl' ? x > 0 : x < 0, `${dir}: ${start.shadow}`);
    assert.ok(end.hidden <= 0.5);
    assert.deepEqual([end.shadow, end.ground], ['none', CLEAR], `${dir}: am Ende steht der letzte Tab frei`);
  }
});

/* DIE LUPE STEHT AM ENDE DER LEISTE (#3861). Mit Platz liegt er zwischen dem letzten
 * Tab und der Lupe, sonst beruehrt sie die Kapsel eines aktiven "Vorrat". Ohne
 * Platz bleibt alles, wie es war: die Zone waechst nicht, die Leiste wird nicht
 * breiter. Gemessen je Tab der Kueche; Mahlzeiten und Einkauf haben keine Lupe. */
/** @param {number} width @param {number} active @param {string} dir */
async function place(width, active, dir) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width, height: 760, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.goto(url);
    await page.evaluate(() => document.fonts.ready);
    return await page.evaluate((/** @type {number} */ active, /** @type {string} */ dir) => {
      document.documentElement.dir = dir;
      const host = /** @type {HTMLElement} */ (document.querySelector('#host-tight'));
      // As in the app: the bar spans the window and carries the inline pad itself.
      host.style.padding = '0';
      const nav = /** @type {HTMLElement} */ (host.querySelector('.kitchen-tabs-bar'));
      const tabs = [...nav.querySelectorAll('.sub-tab')];
      tabs.forEach((el, i) => {
        el.classList.toggle('sub-tab--active', i === active);
        const badge = /** @type {HTMLElement} */ (el.querySelector('.sub-tab__badge'));
        badge.hidden = i === active || !badge.textContent;
      });
      const zone = /** @type {HTMLElement} */ (nav.querySelector('.kitchen-tabs-bar__trailing'));
      const lens = zone.querySelector('.btn--icon');
      if (active === 0 || active === 2) zone.replaceChildren();
      nav.scrollLeft = (dir === 'rtl' ? -1 : 1) * nav.scrollWidth;
      const last = tabs[tabs.length - 1].getBoundingClientRect();
      const box = lens?.isConnected ? lens.getBoundingClientRect() : null;
      const bar = nav.getBoundingClientRect();
      const px = (/** @type {number} */ value) => Math.round(value * 10) / 10;
      return {
        overflow: nav.scrollWidth - nav.clientWidth,
        zone: px(zone.getBoundingClientRect().width),
        pad: parseFloat(getComputedStyle(nav).paddingInlineEnd),
        pill: parseFloat(getComputedStyle(nav).getPropertyValue('--space-1')),
        gap: box ? px(dir === 'rtl' ? last.left - box.right : box.left - last.right) : null,
        edge: box ? px(dir === 'rtl' ? box.left - bar.left : bar.right - box.right) : null,
      };
    }, active, dir);
  } finally {
    await page.close();
  }
}

test('#3861: hat die Leiste Platz, steht die Lupe am Seitenrand und frei neben dem letzten Tab', async () => {
  for (const dir of ['ltr', 'rtl']) {
    for (const active of [1, 3]) {
      const m = await place(600, active, dir);
      const name = `${dir}, Tab ${active}: ${JSON.stringify(m)}`;
      assert.equal(m.overflow, 0, name);
      assert.ok(Math.abs(Number(m.edge) - m.pad) < 1, name);
      assert.ok(Number(m.gap) > m.pill, name);
    }
  }
});

test('#3861: ohne Platz bleibt die Zone so breit wie die Lupe mit ihrem Rand, ohne Lupe nimmt sie keinen', async () => {
  for (const dir of ['ltr', 'rtl']) {
    for (const active of [1, 3]) {
      const m = await place(280, active, dir);
      const name = `${dir}, Tab ${active}: ${JSON.stringify(m)}`;
      assert.ok(m.overflow > 2, name);
      assert.equal(m.zone, 24 + m.pad, name);
      assert.ok(Math.abs(Number(m.edge) - m.pad) < 1, name);
      assert.ok(Math.abs(Number(m.gap) + 2) < 1, `${name} - am Ende der Leiste liegt die Lupe wie bisher am letzten Tab`);
    }
    for (const active of [0, 2]) {
      for (const width of [280, 600]) assert.equal((await place(width, active, dir)).zone, 0, `${dir}, Tab ${active}, ${width}px`);
    }
  }
});
