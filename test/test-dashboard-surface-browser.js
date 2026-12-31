/**
 * Modul: Flaeche und Raster der Uebersicht - Browser-Sonde
 * Zweck: misst im GERENDERTEN Dokument, was die Critique vom 23.09.2026 an der
 *        Flaeche fand: den Nachlauf am Seitenende, den mobilen Kopf, die
 *        kompakte Hoehenklasse und die Rasterloecher bei eigener Reihenfolge.
 * Ausfuehren: npm run test:dashboard-surface-browser (haengt an test:document-guards)
 *
 * WARUM IM BROWSER: alle vier Befunde sind im Stylesheet unsichtbar.
 *   - Der Nachlauf STAND im Stylesheet (`padding-block-end: 96px` an
 *     `.app-content`) und griff trotzdem nicht: `.page-transition` hat eine
 *     feste Hoehe, der Inhalt laeuft darueber hinaus, und das Polster eines
 *     Scrollports haengt am Ende seines Fluss-Kindes, nicht am Ende des
 *     Ueberlaufs. Gemessen blieben 24px statt 96px, der FAB lag am Seitenende
 *     auf der rechten Spalte. Ein Guard, der den CSS-Wert liest, war gruen.
 *   - Der Kopf brach bei 390px dreizeilig um, weil ein Element mit
 *     `flex: 0 0 100%` die Werkzeugspalte auf 187px aufblaehte - eine Regel,
 *     deren Wirkung nur die Layout-Engine kennt.
 *   - Ob das Raster Loecher hat, entscheidet der Auto-Placement-Algorithmus.
 */

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { SORTABLE_MODULE, startHarness, openPage, gotoRoute, enterDashboardWall } from './document-guards-harness.js';

/** @type {any} */
let harness;

before(async () => {
  harness = await startHarness();
});

beforeEach(async () => {
  await harness.reset();
});

after(async () => {
  await harness?.close();
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function freeze(page) {
  await page.evaluate(() => {
    document.getAnimations().forEach((a) => { try { a.finish(); } catch { /* endlos */ } });
  });
}

/* ────────────────────────────────────────────────────────────────────────────
 * 1. Der Nachlauf reitet am Inhaltsende
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Faehrt `.app-content` ans Ende und misst den Abstand zwischen der Unterkante
 * des letzten GEMALTEN Inhalts und der Unterkante des Scrollports.
 *
 * „Gemalt" heisst: ein Blatt ohne Element-Kinder oder eine Box mit Flaeche,
 * Rahmen oder Schatten. Eine transparente Huelle zaehlt nicht - `.dashboard`
 * etwa reicht mit ihrem eigenen Polster bis an die Kante und wuerde jeden
 * Nachlauf als 0 melden.
 */
async function tailAtEnd(page) {
  await freeze(page);
  const toEnd = () => page.evaluate(() => {
    const ac = document.querySelector('.app-content');
    ac.scrollTop = ac.scrollHeight;
  });
  await toEnd();
  await wait(400);
  await toEnd();
  await wait(300);
  return page.evaluate(() => {
    const ac = document.querySelector('.app-content');
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;inline-size:0;block-size:var(--shell-tail)';
    ac.append(probe);
    const shellTail = probe.getBoundingClientRect().height;
    probe.remove();

    const bottom = ac.getBoundingClientRect().bottom;
    let last = 0;
    let who = '';
    for (const el of ac.querySelectorAll('.page-transition *')) {
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed' || cs.visibility === 'hidden') continue;
      const painted = !el.children.length
        || cs.backgroundColor !== 'rgba(0, 0, 0, 0)'
        || cs.boxShadow !== 'none'
        || parseFloat(cs.borderBottomWidth) > 0;
      if (!painted) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      // Sichtbar ist nur, was kein innerer Scroller wegschneidet: die klebende
      // Einstellungs-Liste (R10) scrollt fuer sich, ihre letzten Zeilen liegen
      // rechnerisch 300px unter dem Fenster, zu sehen ist ihre Kante. Deren
      // Unterkante misst die Sonde weiter - sie ist selbst Inhalt.
      let seenBottom = r.bottom;
      for (let a = el.parentElement; a && a !== ac; a = a.parentElement) {
        if (getComputedStyle(a).overflowY !== 'visible') seenBottom = Math.min(seenBottom, a.getBoundingClientRect().bottom);
      }
      if (seenBottom <= r.top) continue;
      if (seenBottom > last) { last = seenBottom; who = String(el.className || el.tagName).slice(0, 60); }
    }
    return {
      path: location.pathname,
      shellTail: Math.round(shellTail),
      tail: Math.round(bottom - last),
      scrolls: ac.scrollHeight > ac.clientHeight + 1,
      ownScrollport: !!document.querySelector('.page-scrollport'),
      who,
    };
  });
}

/* Die Routen, auf denen `.app-content` selbst scrollt. Der Nachlauf ist dort
 * nur zu sehen, wenn eine fixierte Flaeche ihn verlangt - ausser der Uebersicht
 * (FAB am Zeiger) keine davon im Seed. Das Install-Banner ist der dritte
 * Summand und gilt auf JEDER Route; die Sonde setzt seinen Summanden so, wie es
 * `:root:has(yuvomi-install-prompt[data-shown])` tut, statt das Bauteil
 * vorzutaeuschen. Die Rechnung darueber (`--shell-tail` an `.app-content`)
 * laeuft unveraendert. */
const PAGE_SCROLL_ROUTES = ['/', '/tasks', '/settings', '/documents', '/health', '/housekeeping', '/rewards', '/birthdays'];

for (const device of ['desktop', 'mobile']) {
  test(`Nachlauf: am Seitenende liegt der volle Nachlauf unter dem letzten Inhalt (${device})`, async () => {
    const page = await openPage(harness, { device });
    const findings = [];
    const seen = [];
    for (const path of PAGE_SCROLL_ROUTES) {
      await gotoRoute(page, path);
      // Die Uebersicht bringt mobil ihren FAB am Zeiger selbst mit; dort wird
      // der echte Summand gemessen, nicht der gesetzte. Am Desktop dockt er
      // seit R14 (Re-Critique 2026-09-28, A8 P3-2) als Pille "+ Neu" im Kopf
      // - dann schwebt nichts, und die Uebersicht misst wie jede Route den
      // Summanden des Install-Banners.
      const floatingFab = await page.evaluate(() => [...document.querySelectorAll('.page-fab:not([hidden])')]
        .some((el) => getComputedStyle(el).position === 'fixed'));
      if (path !== '/' || device === 'mobile' || !floatingFab) {
        await page.evaluate(() => document.documentElement.style.setProperty('--install-prompt-tail', '96px'));
      }
      const m = await tailAtEnd(page);
      if (m.ownScrollport) continue;
      seen.push(path);
      if (m.shellTail < 1) {
        findings.push(`${path}: Reichweite - --shell-tail ist 0, es gibt nichts zu messen`);
        continue;
      }
      if (m.tail < m.shellTail - 1) {
        findings.push(`${path}: ${m.tail}px unter dem letzten Inhalt (${m.who}), verlangt ${m.shellTail}px `
          + `(scrollt: ${m.scrolls})`);
      }
    }
    await page.close();
    assert.ok(seen.length >= 6, `Reichweite: nur ${seen.length} Routen ohne eigenen Scrollport gesehen (${seen.join(', ')})`);
    assert.deepEqual(findings, [], `Der Nachlauf greift nicht:\n${findings.join('\n')}`);
  });
}

// Seit R14 (A8 P3-2) schwebt am Desktop kein FAB mehr ueber der Uebersicht:
// "Neu" ist eine Pille im Kopf. Die Regel dahinter - am Seitenende liegt keine
// schwebende Flaeche auf einem Widget - gilt weiter; gemessen wird ein
// schwebender FAB, und steht keiner da, muss die Pille im Kopf stehen.
test('Nachlauf: am Seitenende der Uebersicht liegt der FAB auf keinem Widget (desktop)', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  // Die rechte Spalte reicht bis ans Ende - der Anlassfall der Critique. Endet
  // das Raster links, liegt unter dem Knopf ohnehin nichts, und die Sonde
  // waere mit jedem Nachlauf gruen.
  await saveLayout(page, [
    { id: 'calendar', size: '2x1' },
    { id: 'tasks', size: '1x2' },
    { id: 'notes', size: '2x1' },
    { id: 'shopping', size: '2x1' },
    { id: 'birthdays', size: '1x2' },
  ]);
  await gotoRoute(page, '/');
  await tailAtEnd(page);
  const hits = await page.evaluate(() => {
    const fab = [...document.querySelectorAll('.page-fab:not([hidden])')].find((el) => getComputedStyle(el).position === 'fixed');
    if (!fab) {
      const pill = document.querySelector('.page-fab--docked:not([hidden])');
      return pill ? { docked: true, reach: true, ids: [] } : null;
    }
    const f = fab.getBoundingClientRect();
    const wrappers = [...document.querySelectorAll('.widget-wrapper')];
    const lowest = wrappers.reduce((a, w) => (w.getBoundingClientRect().bottom > (a?.getBoundingClientRect().bottom ?? -1) ? w : a), null);
    return {
      reach: !!lowest && lowest.getBoundingClientRect().right > f.left,
      ids: wrappers
        .filter((w) => {
          const r = w.getBoundingClientRect();
          return r.left < f.right && r.right > f.left && r.top < f.bottom && r.bottom > f.top;
        })
        .map((w) => w.dataset.widgetId),
    };
  });
  await page.close();
  assert.ok(hits, 'Reichweite: weder ein schwebender FAB noch die Pille "Neu" im Kopf');
  assert.ok(hits.reach, 'Reichweite: das Raster endet nicht unter dem Knopf');
  assert.deepEqual(hits.ids, [], `Am Seitenende liegt der FAB auf: ${hits.ids.join(', ')}`);
});

test('Nachlauf: eine Seite mit eigenem Scrollport behaelt ihre Hoehe (desktop)', async () => {
  // Gegenrichtung: der Nachlauf der Seitenscroller darf die Seiten, deren Root
  // `height: 100%` traegt, nicht aus dem Fenster schieben - dort scrollt
  // `.app-content` gar nicht.
  const page = await openPage(harness, { device: 'desktop' });
  const findings = [];
  for (const path of ['/notes', '/budget', '/calendar', '/contacts']) {
    await gotoRoute(page, path);
    await page.evaluate(() => document.documentElement.style.setProperty('--install-prompt-tail', '96px'));
    const m = await page.evaluate(() => {
      const ac = document.querySelector('.app-content');
      return { own: !!document.querySelector('.page-scrollport'), over: ac.scrollHeight - ac.clientHeight };
    });
    if (!m.own) findings.push(`${path}: Reichweite - kein .page-scrollport`);
    else if (m.over > 1) findings.push(`${path}: .app-content scrollt ${m.over}px, obwohl die Seite ihren Scrollport mitbringt`);
  }
  await page.close();
  assert.deepEqual(findings, [], findings.join('\n'));
});

/* ────────────────────────────────────────────────────────────────────────────
 * 2. Der Kopf der Uebersicht
 * ──────────────────────────────────────────────────────────────────────────── */

async function measureHead(page) {
  await freeze(page);
  return page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const title = q('.dashboard-overview__title');
    const lines = (text) => {
      title.textContent = text;
      const cs = getComputedStyle(title);
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
      return Math.round(title.getBoundingClientRect().height / lh);
    };
    const original = title.textContent;
    // Alle drei Tageszeiten: die Sonde darf nicht an der Uhrzeit des Laufs haengen.
    const variants = ['Guten Morgen, Linda', 'Guten Tag, Linda', 'Guten Abend, Linda'];
    const titleLines = Object.fromEntries(variants.map((v) => [v, lines(v)]));
    title.textContent = original;
    const box = (s) => {
      const el = q(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height),
        shown: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 1 && r.height > 1,
      };
    };
    const first = q('.dashboard-masthead .today-cockpit') || q('.dashboard__grid');
    return {
      titleLines,
      titleText: title.textContent.trim(),
      date: box('.dashboard-overview__date'),
      title: box('.dashboard-overview__title'),
      tools: box('.dashboard-overview__tools'),
      overview: box('.dashboard-overview'),
      updated: box('.dashboard-overview__updated'),
      weather: box('.dashboard-overview__weather'),
      firstContent: first ? Math.round(first.getBoundingClientRect().top) : null,
    };
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 375, height: 812 }]) {
  test(`Kopf mobil ${viewport.width}x${viewport.height}: Large Title einzeilig, Knoepfe in der Datumszeile`, async () => {
    const page = await openPage(harness, { device: 'mobile' });
    await page.setViewport({ ...viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await gotoRoute(page, '/');
    const m = await measureHead(page);
    await page.close();

    const umbrochen = Object.entries(m.titleLines).filter(([, n]) => n !== 1);
    assert.deepEqual(umbrochen, [], `Der Gruss bricht um: ${umbrochen.map(([t, n]) => `"${t}" ${n} Zeilen`).join(', ')}`);
    assert.ok(m.tools.bottom <= m.title.top + 1,
      `Die Werkzeuge stehen neben dem Titel statt in der Datumszeile (Werkzeuge bis ${m.tools.bottom}, Titel ab ${m.title.top})`);
    assert.ok(m.date.top < m.title.top && m.date.bottom <= m.title.top + 1, 'Das Datum steht ueber dem Titel');
    assert.ok(!m.updated?.shown, 'Der Stand-Anker gehoert der Wand, nicht dem Telefon');
    // Vorher 227px (ohne Wetterzeile) bzw. 274px (mit). Die Grenze laesst der
    // Wetterzeile Platz, die der Seed nicht immer traegt.
    assert.ok(m.firstContent !== null && m.firstContent <= 190,
      `Der erste Inhalt beginnt erst bei ${m.firstContent}px`);
  });
}

/* DIE SUMME DES HEUTE-BLATTS BRICHT UM, STATT DIE KARTE ZU VERBREITERN (#2297).
 * Mobil stand sie `nowrap` neben dem Titel. Reichte die Zeile nicht, wuchs die
 * eine Spalte des Blatts (`1fr` hat als Minimum die Min-Content-Breite des
 * Kopfes) ueber die Karte hinaus, und `overflow: hidden` schnitt jede Zeile
 * rechts ab - „Ganztaegig" und „Ueberfaellig" waren weg. Auf Deutsch reichte
 * dafuer ein Telefon mit 375px und „noch 2 Termine · 1 Aufgabe ueberfaellig".
 * Die Summe ist gesetzt statt aus dem Seed gezaehlt: die Sonde misst die
 * laengste Zeile, nicht die des Tages. */
for (const width of [375, 320]) {
  test(`Heute-Blatt ${width}px: eine lange Summe macht die Karte nicht breiter, sie bricht unter den Titel`, async () => {
    const page = await openPage(harness, { device: 'mobile' });
    await page.setViewport({ width, height: 812, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await gotoRoute(page, '/');
    await freeze(page);
    const m = await page.evaluate(() => {
      const grid = document.querySelector('.today-cockpit__grid');
      const heading = grid?.querySelector('.today-cockpit__heading');
      if (!heading) return null;
      if (!heading.querySelector('.today-cockpit__summary')) {
        heading.insertAdjacentHTML('beforeend', '<p class="today-cockpit__summary"></p>');
      }
      heading.querySelector('.today-cockpit__summary').textContent = 'noch 12 Termine · 13 Aufgaben überfällig';
      const edge = grid.getBoundingClientRect().right;
      const over = [...grid.querySelectorAll('.today-cockpit__header, .today-cockpit-card')]
        .map((el) => ({ who: el.className.split(' ')[0], by: Math.round(el.getBoundingClientRect().right - edge) }))
        .filter((o) => o.by > 0);
      const title = heading.querySelector('h2');
      const cs = getComputedStyle(title);
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
      return { over, titleLines: Math.round(title.getBoundingClientRect().height / lh) };
    });
    await page.close();

    assert.ok(m, 'Reichweite: der Seed zeigt das Heute-Blatt mit Kopf');
    assert.deepEqual(m.over, [], `Ueber die Karte hinaus: ${m.over.map((o) => `${o.who} +${o.by}px`).join(', ')}`);
    assert.equal(m.titleLines, 1, `„Heute wichtig" bricht in ${m.titleLines} Zeilen um`);
  });
}

test('Kopf desktop: nicht hoeher als vorher, Werkzeuge rechts auf Hoehe des Datums', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  await gotoRoute(page, '/');
  const m = await measureHead(page);
  await page.close();
  // Vorher 67px: Datum, Titel und darunter rechts der Stand-Anker unter den
  // Knoepfen. Ohne den Anker sind es Datum plus Titel - und seit R24 (E7 a)
  // die Wetterzeile darunter, in jeder Breite wie mobil. Sie ist die EINE Zeile,
  // die der Kopf dafuer waechst (19px Text plus 4px Abstand).
  const weatherLine = m.weather?.shown ? m.weather.height + 4 : 0;
  assert.ok(m.overview.height <= 67 + weatherLine, `Der Kopf ist am Desktop ${m.overview.height}px hoch (Wetterzeile ${weatherLine}px)`);
  assert.ok(weatherLine === 0 || m.weather.top >= m.title.bottom, 'die Wetterzeile steht unter dem Gruss');
  assert.equal(m.titleLines['Guten Morgen, Linda'], 1);
  assert.ok(Math.abs(m.tools.top - m.date.top) <= 2, 'Die Werkzeuge haengen oben, auf der Datumszeile');
  assert.ok(!m.updated?.shown, 'Kein Stand-Anker ausserhalb des Wand-Modus');
});

test('Kopf in der kompakten Hoehenklasse (640x400): nur die Datumszeile bleibt sichtbar', async () => {
  const page = await openPage(harness, { device: 'short' });
  await gotoRoute(page, '/');
  const m = await measureHead(page);
  const a11y = await page.evaluate(() => {
    const t = document.querySelector('.dashboard-overview__title');
    return { tag: t?.tagName, text: t?.textContent.trim() };
  });
  await page.close();
  assert.ok(!m.title.shown, 'Der Large Title steht in 400px Hoehe noch sichtbar da');
  assert.equal(a11y.tag, 'H2', 'Die Ueberschrift bleibt fuer Screenreader im Dokument');
  assert.ok(a11y.text.length > 0);
  assert.ok(m.date.shown && m.tools.shown, 'Datum und Werkzeuge bleiben');
  // Datumszeile (Knopf 44px) plus Polster - vorher 150px und mehr.
  assert.ok(m.overview.height <= 72, `Der Kopf ist in 400px Hoehe ${m.overview.height}px hoch`);
});

test('Wand-Modus: der Stand-Anker steht weiter auf der Wand', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  await page.evaluate(() => localStorage.setItem('yuvomi-wall-mode', '1'));
  await gotoRoute(page, '/');
  await page.waitForFunction(() => document.querySelector('.wall__updated')?.textContent.trim(), { timeout: 10000 })
    .catch(() => {});
  const stamp = await page.evaluate(() => {
    const el = document.querySelector('.wall__updated');
    const r = el?.getBoundingClientRect();
    return { text: el?.textContent.trim() ?? '', shown: !!r && r.width > 1 && r.height > 1 };
  });
  await page.evaluate(() => localStorage.removeItem('yuvomi-wall-mode'));
  await page.close();
  assert.match(stamp.text, /\d{1,2}:\d{2}/, `Kein Stand auf der Wand: "${stamp.text}"`);
  assert.ok(stamp.shown, 'Der Stand steht nicht sichtbar auf der Wand');
});

test('Wand-Modus 1280x800: Abschnittstitel aus zwei Metern lesbar, ein ruhiger Tag spricht groesser', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
  await page.evaluate(() => localStorage.setItem('yuvomi-wall-mode', '1'));
  await gotoRoute(page, '/');
  await page.waitForSelector('.wall-program__list .wall-row', { timeout: 10000 }).catch(() => {});
  await freeze(page);
  const m = await page.evaluate(() => {
    const px = (el) => (el ? parseFloat(getComputedStyle(el).fontSize) : 0);
    const list = document.querySelector('.wall-program__list');
    const rows = list ? list.children.length : 0;
    const foot = document.querySelector('.wall__foot')?.getBoundingClientRect();
    return {
      rows,
      section: px(document.querySelector('.wall__section-title')),
      rowTitle: px(document.querySelector('.wall-row__title')),
      fits: !!foot && foot.bottom <= innerHeight + 1,
    };
  });
  await page.evaluate(() => localStorage.removeItem('yuvomi-wall-mode'));
  await page.close();
  assert.ok(m.rows > 0, 'Reichweite: die Wand zeigt kein Programm');
  // Vorher 20px - an `vw` gebunden und bei 1280px gekappt.
  assert.ok(m.section >= 24, `Abschnittstitel ${m.section}px`);
  assert.ok(m.fits, 'Der Fuss mit Stand und Ausstieg liegt nicht mehr im Bild');
  if (m.rows <= 3) {
    // Vorher 32px, egal wie viel auf der Wand stand.
    assert.ok(m.rowTitle >= 40, `${m.rows} Zeilen, aber der Zeilentitel steht bei ${m.rowTitle}px`);
  }
});

/* DER AUSSTIEG LIEGT IN JEDER GROESSE IM BILD (#1559). Die Sonde darueber mass
 * nur 1280x800, wo der Fuss passt. Auf 390x844 lag `#wall-exit` bei y=832-880,
 * auf 375x667 ganz unter der Kante - erreichbar nur per Scrollen, und im
 * Ruhezustand ein graues Zeichen ohne Wort. Gemessen wird die RUHENDE Wand
 * (kein Zeiger hat sie geweckt), am Anfang des Scrollwegs, also genau das Bild,
 * das jemand nach dem Einschalten sieht. Keine Regel nach Geraeteklasse
 * (d697fa1e4): dieselbe Erwartung fuer Telefon und Wand. */
const WALL_VIEWPORTS = [
  { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { width: 375, height: 667, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
];

for (const viewport of WALL_VIEWPORTS) {
  test(`Wand-Modus ${viewport.width}x${viewport.height}: der Ausstieg liegt ganz im Bild und traegt sein Wort (#1559)`, async () => {
    const page = await openPage(harness, { device: viewport.isMobile ? 'mobile' : 'desktop' });
    await page.setViewport(viewport);
    await page.evaluate(() => localStorage.setItem('yuvomi-wall-mode', '1'));
    await gotoRoute(page, '/');
    await page.waitForSelector('.wall-program__list .wall-row', { timeout: 10000 }).catch(() => {});
    await freeze(page);
    const m = await page.evaluate(() => {
      const btn = document.getElementById('wall-exit');
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      const label = btn.querySelector('.wall__foot-btn-label');
      const lr = label?.getBoundingClientRect();
      const lcs = label ? getComputedStyle(label) : null;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        awake: document.querySelector('.wall')?.hasAttribute('data-wall-awake'),
        rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) },
        width: r.width,
        height: r.height,
        vw: document.documentElement.clientWidth,
        vh: innerHeight,
        labelText: label?.textContent.trim() ?? '',
        labelShown: !!lr && lr.width > 1 && lr.height > 1 && lcs.display !== 'none' && lcs.visibility !== 'hidden'
          && parseFloat(lcs.opacity) > 0.5,
        onTop: !!hit && btn.contains(hit),
      };
    });
    await page.evaluate(() => localStorage.removeItem('yuvomi-wall-mode'));
    await page.close();
    assert.ok(m, 'Reichweite: kein #wall-exit auf der Wand');
    assert.ok(!m.awake, 'Reichweite: die Wand ist geweckt, gemessen werden soll der Ruhezustand');
    const r = m.rect;
    assert.ok(r.top >= 0 && r.left >= 0 && r.bottom <= m.vh && r.right <= m.vw,
      `Der Ausstieg liegt nicht ganz im Bild: ${r.left}-${r.right} x ${r.top}-${r.bottom} bei ${m.vw}x${m.vh}`);
    assert.ok(m.onTop, 'Der Ausstieg ist verdeckt - ein Tipp auf seine Mitte trifft etwas anderes');
    assert.ok(m.width >= 44 && m.height >= 44, `Treffflaeche ${Math.round(m.width)}x${Math.round(m.height)}px`);
    assert.ok(m.labelShown && m.labelText.length > 0,
      `Der ruhende Ausstieg zeigt kein Wort (Beschriftung "${m.labelText}", sichtbar: ${m.labelShown})`);
  });
}

/* ZURUECK BEENDET DIE WAND (#1559). Es gab weder einen History-Eintrag noch
 * einen `popstate`-Handler: in der installierten App schloss Zurueck die App,
 * und beim naechsten Start stand die Wand wieder da. Gemessen wird, dass die
 * Geste im SELBEN Dokument bleibt (kein Ladevorgang), auf der Uebersicht
 * landet und den gemerkten Modus loescht. */
async function markDocument(page) {
  await page.evaluate(() => { window.__wallProbeDoc = true; });
}

async function afterBack(page) {
  // Verlaesst die Geste das Dokument, reisst sie den Ausfuehrungskontext mit -
  // das ist der gemessene Fehler, kein Messfehler: dann fehlt die Marke.
  await page.evaluate(() => history.back()).catch(() => {});
  await wait(900);
  await page.waitForFunction(() => document.getElementById('main-content')?.children.length > 0, { timeout: 10000 })
    .catch(() => {});
  return page.evaluate(() => ({
    sameDoc: window.__wallProbeDoc === true,
    path: location.pathname,
    wallAttr: document.documentElement.hasAttribute('data-wall-mode'),
    // Auf `about:blank` (die App ist „geschlossen") ist der Speicher gesperrt.
    stored: (() => { try { return localStorage.getItem('yuvomi-wall-mode'); } catch { return 'unlesbar'; } })(),
    wallSurface: !!document.querySelector('.dashboard--wall'),
    overview: !!document.querySelector('.dashboard-overview'),
  }));
}

test('Wand-Modus: Einschalten sagt, was das ist und wie man herauskommt; Zurueck beendet ihn (#1559)', async () => {
  const page = await openPage(harness, { device: 'mobile' });
  await page.setViewport(WALL_VIEWPORTS[0]);
  await page.evaluate(() => localStorage.removeItem('yuvomi-wall-mode'));
  await gotoRoute(page, '/');
  await markDocument(page);
  const depthBefore = await page.evaluate(() => history.length);
  await enterDashboardWall(page);
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-wall-mode'), { timeout: 5000 });
  await wait(300);
  const hint = await page.evaluate(async () => {
    const { t } = await import('/i18n.js');
    const toasts = [...document.querySelectorAll('.toast')].map((el) => el.textContent.trim());
    return { toasts, exitWord: t('dashboard.wallExit') };
  });
  const depthIn = await page.evaluate(() => history.length);
  const out = await afterBack(page);
  await page.evaluate(() => localStorage.removeItem('yuvomi-wall-mode')).catch(() => {});
  await page.close();

  assert.ok(hint.toasts.some((text) => text.includes(hint.exitWord)),
    `Kein Hinweis beim Einschalten, der den Ausstieg nennt ("${hint.exitWord}"): ${JSON.stringify(hint.toasts)}`);
  assert.equal(depthIn, depthBefore + 1, 'Die Wand legt genau EINEN History-Eintrag an');
  assert.ok(out.sameDoc, 'Zurueck hat das Dokument verlassen statt die Wand zu beenden');
  assert.equal(out.path, '/');
  assert.ok(!out.wallAttr && !out.wallSurface, 'Nach Zurueck steht noch die Wand');
  assert.equal(out.stored, null, 'Nach Zurueck ist der Modus noch gemerkt - beim naechsten Start stuende die Wand wieder da');
  assert.ok(out.overview, 'Nach Zurueck steht nicht die Uebersicht');
});

test('Wand-Modus nach einem Neustart: Zurueck beendet ihn, statt die App zu verlassen (#1559)', async () => {
  const page = await openPage(harness, { device: 'mobile' });
  await page.setViewport(WALL_VIEWPORTS[1]);
  // Der Neustart: der Modus ist gemerkt, die Seite laedt hart auf `/`.
  await page.evaluate(() => localStorage.setItem('yuvomi-wall-mode', '1'));
  await gotoRoute(page, '/');
  await markDocument(page);
  const before = await page.evaluate(() => document.documentElement.hasAttribute('data-wall-mode'));
  const out = await afterBack(page);
  await page.evaluate(() => localStorage.removeItem('yuvomi-wall-mode')).catch(() => {});
  await page.close();

  assert.ok(before, 'Reichweite: nach dem Neustart steht keine Wand');
  assert.ok(out.sameDoc, 'Zurueck hat das Dokument verlassen statt die Wand zu beenden');
  assert.equal(out.path, '/');
  assert.ok(!out.wallAttr && !out.wallSurface, 'Nach Zurueck steht noch die Wand');
  assert.equal(out.stored, null, 'Nach Zurueck ist der Modus noch gemerkt');
});

/* ────────────────────────────────────────────────────────────────────────────
 * 3. Das Raster packt dicht, auch mit eigener Reihenfolge
 * ──────────────────────────────────────────────────────────────────────────── */

async function saveLayout(page, layout) {
  await page.evaluate(async (items) => {
    const { api } = await import('/api.js');
    const { WIDGET_IDS } = await import('/utils/dashboard-widgets.js');
    // JEDE bekannte Id steht im Layout, die uebrigen ausgeblendet. Fehlt eine,
    // ergaenzt die Normalisierung sie mit ihrer Default-Sichtbarkeit - im Seed
    // war das `metrics`, und die Sonde mass ein Raster mit einer vierten Kachel.
    const visible = new Map(items.map((w) => [w.id, { ...w, visible: true }]));
    const rest = WIDGET_IDS.filter((id) => !visible.has(id)).map((id) => ({ id, size: '1x1', visible: false }));
    const cfg = [...visible.values(), ...rest].map((w, i) => ({ ...w, order: i }));
    await api.put('/preferences', { dashboard_widgets: cfg });
  }, layout);
}

/* DREI SPALTEN STEHEN SEIT DW-P2-12 (H5) ERST AB RUND 1440px. Das
 * Spaltenminimum ist 330px statt 280px; bei 1280px (Harness `desktop`) misst
 * das Raster neben der Seitenleiste 996px und legt zwei Spalten an. Die
 * Rasterfaelle hier sind Faelle in drei Spalten (eine 1x1-Kachel neben einer
 * breiten, drei Breitkacheln mit je einer freien Zelle, drei hohe Karten
 * nebeneinander) - darum fahren sie in einem Fenster, das drei Spalten hat,
 * und pruefen das als Reichweite. */
const THREE_COLUMNS = { width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false };

async function openGridPage() {
  const page = await openPage(harness, { device: 'desktop' });
  await page.setViewport(THREE_COLUMNS);
  return page;
}

/**
 * Belegt die Zellen aus den gerenderten Rechtecken - nicht aus der eigenen Rechnung.
 *
 * DIE LUECKE GEHOERT ZUR KACHEL, NICHT ZUM LOCH (U1 b). Ab 768px rechnet das
 * Raster in 4px-Spuren ohne Zeilenluecke; den Abstand zur naechsten Kachel
 * traegt der Rahmen als Aussenabstand unten und belegt dafuer
 * `--tile-gap-rows` Spuren mehr. Gemessen wird darum die Randbox (Rechteck plus
 * `margin-block-end`): sonst stuende unter jeder Kachel ein Band aus fuenf
 * leeren Spuren, und jede Kachelluecke laese sich als Loch.
 *
 * WAS EIN LOCH IST: eine leere Zelle, unter der in derselben Spalte noch eine
 * Kachel steht (`inner`), und das freie Ende einer Spalte, das laenger ist als
 * ein Kachelabstand (`ends`, F9 - eine leere Spalte neben vollen). Ein Ende bis
 * zu einem Abstand ist der ausgefranste Rand eines Rasters, dessen Kacheln so
 * hoch sind wie ihr Inhalt. Der Abstand kommt aus dem gemessenen Rand, nicht
 * aus der Rechnung der App.
 *
 * IM BEARBEITEN-MODUS ZEIGT DAS RASTER DASSELBE WIE AUSSERHALB (DW-P2-9): ein
 * Loch schliesst auch dort die Kachel darueber, und die Hoehe, die sie nur
 * dafuer bekommt, steht als Geist (`[data-ghost-block]::after`). Ein Geist, unter
 * dem in seinen Spalten noch eine Kachel steht, ist das Loch der gewaehlten
 * Groessen mitten im Raster (`filled`) - das, wofuer der Hinweis da ist. Ein
 * Geist am Ende seiner Spalte schliesst nur das Spaltenende.
 */
async function gridCells(page) {
  return page.evaluate(() => {
    const g = document.getElementById('dashboard-widget-grid');
    const cs = getComputedStyle(g);
    const colsT = cs.gridTemplateColumns.split(' ').map(parseFloat);
    const rowsT = cs.gridTemplateRows.split(' ').map(parseFloat);
    const cg = parseFloat(cs.columnGap);
    const rg = parseFloat(cs.rowGap);
    const gr = g.getBoundingClientRect();
    const offX = parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
    const offY = parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop);
    const trackAt = (tracks, gap, off) => {
      let p = 0;
      for (let i = 0; i < tracks.length; i += 1) {
        if (off < p + tracks[i] / 2) return i;
        p += tracks[i] + gap;
      }
      return tracks.length - 1;
    };
    const trackEnd = (tracks, gap, start, end) => {
      let p = 0;
      let last = start;
      for (let i = 0; i < tracks.length; i += 1) {
        if (i >= start && p + tracks[i] / 2 <= end) last = i;
        p += tracks[i] + gap;
      }
      return last;
    };
    const occ = rowsT.map(() => Array(colsT.length).fill(null));
    const order = [];
    const ghosts = [];
    let gapTracks = 0;
    for (const it of g.querySelectorAll(':scope > .widget-wrapper')) {
      const r = it.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(it).marginBlockEnd) || 0;
      const x0 = r.left - gr.left - offX;
      const y0 = r.top - gr.top - offY;
      const c0 = trackAt(colsT, cg, x0);
      const r0 = trackAt(rowsT, rg, y0);
      const c1 = trackEnd(colsT, cg, c0, x0 + r.width);
      const r1 = trackEnd(rowsT, rg, r0, y0 + r.height + gap);
      const r1Box = trackEnd(rowsT, rg, r0, y0 + r.height);
      gapTracks = Math.max(gapTracks, r1 - r1Box);
      for (let a = r0; a <= r1; a += 1) for (let b = c0; b <= c1; b += 1) occ[a][b] = it.dataset.widgetId;
      order.push(it.dataset.widgetId);
      const ghost = getComputedStyle(it, '::after');
      if (it.hasAttribute('data-ghost-block') && ghost.content !== 'none') {
        ghosts.push({ id: it.dataset.widgetId, px: Math.round(parseFloat(ghost.height) || 0), r1, c0, c1 });
      }
    }
    const filled = ghosts
      .filter((gh) => gh.px > 0 && occ.slice(gh.r1 + 1).some((row) => row.slice(gh.c0, gh.c1 + 1).some((v) => v && v !== gh.id)))
      .map((gh) => `${gh.id}: ${gh.px}px Geist ueber einer Kachel`);
    const inner = [];
    const ends = [];
    for (let ci = 0; ci < colsT.length; ci += 1) {
      let below = false;
      let end = 0;
      for (let ri = occ.length - 1; ri >= 0; ri -= 1) {
        if (occ[ri][ci]) below = true;
        else if (below) inner.unshift(`${ri}/${ci}`);
        else end += 1;
      }
      if (end > gapTracks) ends.push(`Spalte ${ci}: ${end} Spuren frei`);
    }
    return {
      cols: colsT.length,
      flow: cs.gridAutoFlow,
      order,
      inner,
      ends,
      filled,
      gapTracks,
      cells: occ,
      map: occ.map((row) => row.map((v) => (v || '.').slice(0, 8)).join(' | ')).join('\n'),
    };
  });
}

// Der Knopf steht erst mit den Daten: bis `/dashboard` antwortet, zeigt die
// Shell das Skelett ohne Werkzeuge. `settle()` gibt nach hoechstens rund 2,7s
// auf, auch wenn die Antwort noch aussteht - unter Last (volle Kette, R19) war
// das zu frueh, und `page.click` fand `#dashboard-customize-btn` nicht.
async function enterEditMode(page) {
  await page.waitForSelector('#dashboard-customize-btn', { visible: true, timeout: 15000 });
  await page.click('#dashboard-customize-btn');
  await page.waitForSelector('#dashboard-widget-grid .widget-wrapper--editing', { timeout: 10000 });
  await wait(300);
  await freeze(page);
}

// Umsortiert (calendar vor tasks): bisher schaltete das auf preserve-order, und
// die 1x1-Kachel blieb hinter der zweiten Breitkachel stehen - ein Loch rechts
// neben der ersten.
const REORDERED = [
  { id: 'calendar', size: '2x1' },
  { id: 'tasks', size: '2x1' },
  { id: 'notes', size: '1x1' },
];

test('Raster: eine eigene Reihenfolge laesst keine Loecher, in Ansicht UND Bearbeiten', async () => {
  const page = await openGridPage();
  await saveLayout(page, REORDERED);
  await gotoRoute(page, '/');
  const view = await gridCells(page);
  await enterEditMode(page);
  const edit = await gridCells(page);
  await page.close();

  assert.equal(view.cols, 3, `Reichweite: ${view.cols} Spalten statt 3`);
  assert.deepEqual(view.order, ['calendar', 'tasks', 'notes'], 'Die gespeicherte Reihenfolge bleibt die Rangfolge im Dokument');
  assert.deepEqual(view.inner, [], `Loch in der Ansicht:\n${view.map}`);
  assert.deepEqual(edit.inner, [], `Loch im Bearbeiten-Modus:\n${edit.map}`);
  assert.deepEqual(view.ends, [], `Leere Spalte in der Ansicht:\n${view.map}`);
  assert.deepEqual(edit.ends, [], `Leere Spalte im Bearbeiten-Modus:\n${edit.map}`);
  // Keine Karte springt: jede Zelle, die im Bearbeiten-Modus belegt ist, traegt
  // in der Ansicht dieselbe Kachel. Die Ansicht darf nur LEERE Zellen fuellen -
  // seit R10 (L9) waechst die Kachel vor einer Luecke in den Rest ihrer Reihe,
  // der Bearbeiten-Modus zeigt die gewaehlte Groesse und damit das Loch samt
  // Hinweis. Ein Vergleich der ganzen Karte hielt dieses Wachsen fuer Springen.
  const moved = [];
  edit.cells.forEach((row, ri) => row.forEach((id, ci) => {
    const shown = view.cells[ri]?.[ci] ?? null;
    if (id && shown !== id) moved.push(`${ri}/${ci}: ${id} -> ${shown}`);
  }));
  assert.deepEqual(moved, [], `Beim Umschalten springen Karten:\nAnsicht\n${view.map}\nBearbeiten\n${edit.map}`);
  assert.deepEqual(view.order, edit.order, 'Die Reihenfolge ist in beiden Modi dieselbe');
});

test('Raster: Ziehen und Ablegen ordnet im dichten Raster weiter um', async () => {
  const page = await openGridPage();
  await saveLayout(page, REORDERED);
  await gotoRoute(page, '/');
  await enterEditMode(page);
  // Gezogen wird am Griff ueber SortableJS (DW-P2-3, utils/sortable.ts) - mit
  // echter Maus, denn der Baustein simuliert das Ziehen selbst (forceFallback)
  // und hoert auf Zeiger-, nicht auf HTML5-Drag-Ereignisse. Er wird erst im
  // Anpassen-Modus geladen: erst warten, bis er am Raster haengt.
  await page.waitForFunction(async (/** @type {string} */ path) => {
    const { default: Sortable } = await import(path);
    return !!Sortable.get(document.getElementById('dashboard-widget-grid'));
  }, { timeout: 10000 }, SORTABLE_MODULE);
  const handle = await page.$('#dashboard-widget-grid [data-widget-id="notes"] [data-widget-drag-handle]');
  await handle.scrollIntoView();
  const from = await handle.boundingBox();
  const to = await page.$eval('#dashboard-widget-grid [data-widget-id="calendar"]', (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width * 0.25, y: r.top + r.height / 2 };
  });
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(start.x + (to.x - start.x) * i / 12, start.y + (to.y - start.y) * i / 12);
    await wait(30);
  }
  await wait(200);
  await page.mouse.up();
  await wait(400);
  await freeze(page);
  const after = await gridCells(page);
  await page.close();
  assert.deepEqual(after.order, ['notes', 'calendar', 'tasks'], `Ablegen vor "calendar" ergab ${after.order.join(', ')}`);
  assert.deepEqual(after.inner, [], `Loch nach dem Ablegen:\n${after.map}`);
  assert.deepEqual(after.ends, [], `Leere Spalte nach dem Ablegen:\n${after.map}`);
});

// EIN LOCH, DAS DIE GEWAEHLTEN GROESSEN LASSEN (U1 b). Bis p9 waren das drei
// Breitkacheln in drei Spalten (je eine freie Zelle rechts); seit die Kacheln
// so hoch sind wie ihre Daten und ein Spaltenende als Loch gilt (F9), schliesst
// eine Kachel daneben es in die Breite, und es bleibt kein Loch - der Fall war
// keiner mehr. Ein Loch entsteht jetzt, wenn eine kurze Kachel zwischen zwei
// hohen steht und danach eine breite folgt: die breite setzt sich unter die
// hohen, ueber ihr bleibt unter der Uhr ein Loch. Die Uhr schliesst es (Hoehe
// ohne Inhalt, im Bearbeiten-Modus als Geist), und der Hinweis bietet eine
// Groesse an, nach der es gar nicht erst entsteht.
const HOLED = [
  { id: 'birthdays', size: '1x2' },
  { id: 'clock', size: '1x1' },
  { id: 'tasks', size: '1x2' },
  { id: 'notes', size: '2x1' },
];

test('Raster: bleibt im Bearbeiten-Modus ein Loch, schlaegt ein Hinweis eine Groesse vor, die es schliesst', async () => {
  const page = await openGridPage();
  await saveLayout(page, HOLED);
  await gotoRoute(page, '/');
  const view = await page.evaluate(() => !!document.querySelector('.dashboard-grid-hint'));
  const shown = await gridCells(page);
  await enterEditMode(page);
  const before = await gridCells(page);
  const hint = await page.evaluate(() => {
    const el = document.querySelector('.dashboard-grid-hint');
    const btn = el?.querySelector('[data-grid-hint-apply]');
    return el ? { text: el.textContent.replace(/\s+/g, ' ').trim(), apply: !!btn } : null;
  });
  assert.equal(before.cols, 3, `Reichweite: ${before.cols} Spalten statt 3`);
  assert.ok(!view, 'Der Hinweis gehoert in den Bearbeiten-Modus, nicht in die Ansicht');
  assert.deepEqual([...shown.inner, ...shown.ends], [], `Die Ansicht zeigt das Loch:\n${shown.map}`);
  const holes = [...before.inner, ...before.filled];
  assert.ok(holes.length > 0, `Reichweite: kein Loch im Ausgangsraster\n${before.map}`);
  assert.ok(hint, `Kein Hinweis trotz Loch (${holes.join('; ')}):\n${before.map}`);
  assert.ok(hint.apply, 'Der Hinweis bietet seinen Vorschlag nicht zum Uebernehmen an');

  await page.click('.dashboard-grid-hint [data-grid-hint-apply]');
  await wait(400);
  await freeze(page);
  const after = await gridCells(page);
  const still = await page.evaluate(() => !!document.querySelector('.dashboard-grid-hint'));
  await page.close();
  assert.deepEqual([...after.inner, ...after.filled], [], `Der Vorschlag schliesst das Loch nicht:\n${after.map}`);
  assert.ok(!still, 'Der Hinweis bleibt stehen, obwohl kein Loch mehr da ist');
});

/* ────────────────────────────────────────────────────────────────────────────
 * 4. Die hohe Budget-Kachel fuellt ihre Hoehe mit Inhalt
 * ──────────────────────────────────────────────────────────────────────────── */

const BUDGET_TALL = [
  { id: 'birthdays', size: '1x2' },
  { id: 'budget', size: '1x2' },
  { id: 'tasks', size: '1x2' },
];

/** Band zwischen Ein-/Ausgaben und Fusszeile, die Kategorien (geladen/gezeigt) und die Lage der drei Karten. */
async function budgetBand(page) {
  return page.evaluate(() => {
    const card = document.querySelector('[data-widget-id="budget"]');
    const flow = card?.querySelector('.budget-widget__flow');
    const foot = card?.querySelector('.budget-widget__footer');
    if (!flow || !foot) return null;
    const rows = [...foot.querySelectorAll('li')];
    const tops = ['birthdays', 'budget', 'tasks'].map((id) => Math.round(document.querySelector(`#dashboard-widget-grid > [data-widget-id="${id}"]`)?.getBoundingClientRect().top ?? -1));
    const grid = document.getElementById('dashboard-widget-grid');
    return {
      cols: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      sideBySide: new Set(tops).size === 1,
      stretched: card.closest('.widget-wrapper')?.hasAttribute('data-col-fill') ?? false,
      band: Math.round(foot.getBoundingClientRect().top - flow.getBoundingClientRect().bottom),
      loaded: rows.length,
      shown: rows.filter((li) => getComputedStyle(li).display !== 'none').length,
    };
  });
}

test('Budget 1x2: zwischen Einnahmen/Ausgaben und Fusszeile steht kein leeres Band', async () => {
  // Drei hohe Karten nebeneinander - die Lage der Critique. Seit U1 b ist jede
  // so hoch wie ihre Daten; die Budget-Karte bekommt keine Hoehe von den
  // Nachbarn, und ihr Inhalt schliesst an.
  const page = await openGridPage();
  await saveLayout(page, BUDGET_TALL);
  await gotoRoute(page, '/');
  await freeze(page);
  const m = await budgetBand(page);
  await page.close();
  assert.ok(m, 'Reichweite: die Budget-Kachel traegt keine Buchungen oder keine Fusszeile');
  assert.ok(m.cols === 3 && m.sideBySide, `Reichweite: die drei Karten stehen nicht nebeneinander (${m.cols} Spalten)`);
  // Vorher 69px bei 1280px (90px bei 1440px): Abstand der Zeile plus ein Band,
  // das die unten verankerte Fusszeile aufgerissen hat.
  assert.ok(m.band <= 40, `Zwischen Ein-/Ausgaben und Fusszeile stehen ${m.band}px leer`);
  assert.ok(m.shown >= 2, `Die hohe Kachel nennt nur ${m.shown} Ausgabenkategorie(n)`);
});

// HOEHE WIRD INHALT (U14). Bei zwei Spalten (1280px, H5) steht die Budget-Karte
// allein neben Geburtstagen und Aufgaben und schliesst das Spaltenende (F9).
// Die gewonnene Hoehe fuellen zuerst die weiteren geladenen Kategorien; was
// danach bleibt, faellt zwischen Inhalt und Fusszeile (DESIGN.md
// "Fusszeilen-Regel") - mehr Zeilen, als geladen sind, gibt es nicht. Gegen
// 6aa1e2bb2 (F9 ohne U14) stand dort ein Band von 110px vor drei Kategorien.
test('Budget 1x2 gestreckt: die Hoehe, die sie zum Fuellen bekommt, zeigt zuerst weitere Kategorien', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  await saveLayout(page, BUDGET_TALL);
  await gotoRoute(page, '/');
  await freeze(page);
  const m = await budgetBand(page);
  await page.close();
  assert.ok(m, 'Reichweite: die Budget-Kachel traegt keine Buchungen oder keine Fusszeile');
  assert.ok(m.cols === 2 && m.stretched, `Reichweite: die Budget-Kachel ist nicht gestreckt (${m.cols} Spalten)`);
  assert.ok(m.loaded > 3, `Reichweite: nur ${m.loaded} Kategorien geladen - nichts, was die Streckung zeigen koennte`);
  assert.equal(m.shown, m.loaded, `Gestreckt zeigt die Kachel ${m.shown} von ${m.loaded} geladenen Kategorien`);
});

/* U15 (Review p11): DIE KENNZAHLREIHE IST SO HOCH, WIE IHR MODELL SAGT. Vier
 * Kennzahlen neben einer schmalen Kachel. Vorher (gemessen): bei 1330px stand
 * die 684-697px breite Reihe in drei Spalten und zwei Kachelreihen (308 statt
 * 120px), und von 768 bis 1440px brachen "Gemeinsame Ausgaben" und die Notiz
 * um (150 statt 119px) - im Anpassen-Modus fehlte die Notizzeile bzw. die
 * zweite Kachelreihe. */
const METRICS_FOUR = [
  { id: 'metrics', size: '2x1' },
  { id: 'calendar', size: '1x1' },
];

async function metricRow(page) {
  return page.evaluate(() => {
    const wrapper = document.querySelector('#dashboard-widget-grid > .widget-wrapper[data-widget-id="metrics"]');
    const row = wrapper?.querySelector(':scope > .metric-tiles');
    if (!row) return null;
    const box = wrapper.getBoundingClientRect();
    const cards = [...row.querySelectorAll(':scope > .metric-card')].map((c) => c.getBoundingClientRect());
    const notes = [...row.querySelectorAll('.metric-card__note')].map((n) => n.getBoundingClientRect());
    return {
      cards: cards.length,
      width: Math.round(row.getBoundingClientRect().width),
      cardRows: new Set(cards.map((r) => Math.round(r.top))).size,
      height: Math.round(box.height),
      modelled: Number(wrapper.dataset.spanRows) * 4,
      // Was unter der Unterkante des Rahmens liegt, ist abgeschnitten (Anpassen) oder schiebt Spuren (Normal).
      below: Math.round(Math.max(...cards.map((r) => r.bottom), ...notes.map((r) => r.bottom)) - box.bottom),
    };
  });
}

for (const width of [768, 1024, 1330, 1440]) {
  test(`Kennzahlreihe ${width}px: vier Kennzahlen stehen in einer Reihe und in der Hoehe ihres Modells, auch im Anpassen-Modus (U15)`, async () => {
    const page = await openPage(harness, { device: 'desktop' });
    await page.setViewport({ width, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await saveLayout(page, METRICS_FOUR);
    await gotoRoute(page, '/');
    await freeze(page);
    const view = await metricRow(page);
    await enterEditMode(page);
    const edit = await metricRow(page);
    await page.close();
    assert.ok(view && view.cards === 4, `Reichweite: ${view?.cards} Kennzahlen statt vier`);
    if (width === 1330) assert.ok(view.width < 700, `Reichweite: die Reihe ist ${view.width}px breit - der Fall "drei Spalten" braucht unter 700`);
    for (const [mode, m] of [['Ansicht', view], ['Anpassen', edit]]) {
      assert.equal(m.cardRows, 1, `${mode}: ${m.cardRows} Kachelreihen`);
      // Nie hoeher als das Modell; kuerzer hoechstens um die eine Stufe, die
      // fitMetricLeads einer zu breiten Zahl nimmt (Title 1 -> 2, 34 -> 27px).
      assert.ok(m.height <= m.modelled + 1 && m.height >= m.modelled - 8, `${mode}: Rahmen ${m.height}px, Modell ${m.modelled}px`);
      assert.ok(m.below <= 1, `${mode}: ${m.below}px der Kacheln liegen unter dem Rahmen`);
    }
  });
}

/* #1951: the health figure carries one row per cared-for person, so its card is taller than 119px.
 * The browser gets the block of a caregiver; the rest of the answer is the seed. */
const CARE_HEALTH = {
  hasMeds: true, dosesTotal: 3, dosesTaken: 1, dosesSkipped: 0, lowStockCount: 1,
  nextDose: { name: 'Vitamin D', time: '20:00' },
  caredFor: [['Mia', 7], ['Leo', 8], ['Emma', 9]].map(([displayName, userId]) => ({ displayName, userId, openCount: 2, nextDose: { name: 'Ibuprofen', time: '09:00' } })),
};

/** @param {import('puppeteer').Page} page @param {boolean} own */
async function careFigure(page, own) {
  await page.evaluateOnNewDocument((health) => {
    const real = window.fetch;
    window.fetch = async (...args) => {
      const res = await real(...args);
      const url = args[0] instanceof Request ? args[0].url : String(args[0]);
      if (!/\/api\/v1\/dashboard(\?|$)/.test(url) || !res.ok) return res;
      return new Response(JSON.stringify({ ...(await res.json()), health }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
  }, { ...CARE_HEALTH, ...(own ? {} : { hasMeds: false, dosesTotal: 0, nextDose: null }) });
}

for (const { width, own } of [{ width: 768, own: true }, { width: 1440, own: true }, { width: 1440, own: false }]) {
  test(`Kennzahlreihe ${width}px: the health figure with three cared-for people ${own ? 'below' : 'without'} own doses fits its model, customizing too (#1951)`, async () => {
    const page = await openPage(harness, { device: 'desktop' });
    await page.setViewport({ width, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    await saveLayout(page, METRICS_FOUR);
    await careFigure(page, own);
    await gotoRoute(page, '/');
    await freeze(page);
    const rowsOf = () => page.evaluate(() => {
      const wrapper = /** @type {HTMLElement} */ (document.querySelector('.widget-wrapper[data-widget-id="metrics"]'));
      const box = wrapper.getBoundingClientRect();
      return {
        care: wrapper.querySelectorAll('.metric-card__care-row').length,
        cut: [...wrapper.querySelectorAll('.metric-card__care-row')].filter((r) => r.getBoundingClientRect().bottom > box.bottom + 1).length,
        heads: Math.max(...[...wrapper.querySelectorAll('.metric-card__tile-head')].map((h) => h.getBoundingClientRect().bottom)) - box.top,
        values: [...wrapper.querySelectorAll('.metric-card__value')].map((v) => Math.round(v.getBoundingClientRect().top - box.top)),
      };
    });
    const view = /** @type {any} */ ({ ...(await metricRow(page)), ...(await rowsOf()) });
    await enterEditMode(page);
    const edit = /** @type {any} */ ({ ...(await metricRow(page)), ...(await rowsOf()) });
    await page.close();
    for (const [mode, m] of [['view', view], ['customizing', edit]]) {
      assert.equal(m.care, 3, `${mode}: reach`);
      assert.equal(m.cut, 0, `${mode}: ${m.cut} of 3 rows lie below the frame`);
      assert.ok(m.below <= 1, `${mode}: ${m.below}px lie below the frame`);
      assert.ok(m.height <= m.modelled + 1 && m.height >= m.modelled - 8, `${mode}: frame ${m.height}px, model ${m.modelled}px`);
      assert.equal(new Set(m.values).size, 1, `${mode}: the values stand on one line (${m.values.join(', ')})`);
      assert.ok(m.values[0] - m.heads < 8, `${mode}: the values stand below their heads`);
    }
  });
}

test('Raster: ohne Loch schweigt der Hinweis', async () => {
  const page = await openGridPage();
  await saveLayout(page, REORDERED);
  await gotoRoute(page, '/');
  await enterEditMode(page);
  const hint = await page.evaluate(() => !!document.querySelector('.dashboard-grid-hint'));
  await page.close();
  assert.ok(!hint, 'Ein Hinweis ohne Loch ist Laerm');
});

// Der Flake aus R19 als fester Fall: `/dashboard` antwortet erst nach
// `settle()`. Gegen den alten Helfer (Klick ohne Warten) rot mit "No element
// found for selector: #dashboard-customize-btn".
test('Raster: der Bearbeiten-Modus wartet auf den Knopf, auch wenn /dashboard spaet antwortet', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  await saveLayout(page, REORDERED);
  page.__yuvomiRequestInterceptor = (req) => {
    if (!/\/api\/v1\/dashboard(\?|$)/.test(req.url())) return false;
    setTimeout(() => { req.continue().catch(() => {}); }, 4000);
    return true;
  };
  await gotoRoute(page, '/');
  await enterEditMode(page);
  const editing = await page.evaluate(() => document.querySelectorAll('#dashboard-widget-grid .widget-wrapper--editing').length);
  await page.close();
  assert.ok(editing > 0, 'Reichweite: der Bearbeiten-Modus steht');
});

/* ────────────────────────────────────────────────────────────────────────────
 * Wetter: eingerichtet, aber gescheitert, verschwindet nicht (v2.70.0)
 * ──────────────────────────────────────────────────────────────────────────── */

/* Gemeldet produktiv mit Open-Meteo: die Wetterkachel fehlte im Raster, in der
 * Anpassen-Ablage UND in der Kopfzeile. Der Client machte aus jedem Fehlschlag
 * `{ data: null }`, der Renderer gab dafuer '' zurueck, und eine Kachel, die
 * `visible: true` bleibt und nichts zeichnet, ist aus der Oberflaeche heraus
 * nicht mehr erreichbar. Die Sonde antwortet an Stelle des Anbieters, damit sie
 * nicht vom Netz abhaengt. */
function answerWeather(page, reply) {
  page.__yuvomiRequestInterceptor = (req) => {
    if (!/\/api\/v1\/weather\?/.test(req.url())) return false;
    if (reply === 'abort') req.abort('failed');
    else req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(reply) });
    return true;
  };
}

async function weatherState(page) {
  return page.evaluate(() => {
    const tile = document.querySelector('#dashboard-widget-grid [data-widget-id="weather"]');
    return {
      tile: !!tile,
      unavailable: !!tile?.querySelector('.weather-widget--unavailable'),
      text: tile?.querySelector('.widget__empty')?.textContent.trim() ?? null,
      refresh: !!tile?.querySelector('#weather-refresh-btn'),
      chip: !!document.querySelector('[data-widget-show="weather"]'),
      grid: [...document.querySelectorAll('#dashboard-widget-grid > .widget-wrapper')].map((w) => w.dataset.widgetId),
    };
  });
}

for (const [label, reply] of [
  ['der Anbieter scheitert (upstream_error)', { data: null, reason: 'upstream_error' }],
  ['die Anfrage selbst scheitert (Seed hat Wetter eingerichtet)', 'abort'],
]) {
  test(`Wetter: ${label} - die Kachel bleibt im Raster und sagt es`, async () => {
    const page = await openPage(harness, { device: 'desktop' });
    answerWeather(page, reply);
    await saveLayout(page, [{ id: 'weather', size: '2x1' }, { id: 'notes', size: '1x1' }]);
    await gotoRoute(page, '/');
    const s = await weatherState(page);
    await page.close();

    assert.ok(s.grid.includes('notes'), `Reichweite: das Raster steht (${s.grid.join(', ')})`);
    assert.ok(s.tile, `die Wetterkachel fehlt im Raster (${s.grid.join(', ')})`);
    assert.ok(s.unavailable, 'die Kachel zeigt den Zustand "gerade nicht verfuegbar"');
    assert.equal(s.text, 'Wetter gerade nicht verfügbar');
    assert.ok(s.refresh, 'der Aktualisieren-Knopf bleibt als Weg zurueck');
  });
}

test('Wetter: ausgeblendet und gescheitert - die Ablage bietet die Kachel weiter an', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  answerWeather(page, { data: null, reason: 'upstream_error' });
  await saveLayout(page, [{ id: 'notes', size: '1x1' }]);
  await gotoRoute(page, '/');
  await enterEditMode(page);
  const s = await weatherState(page);
  await page.close();
  assert.ok(s.chip, 'eingerichtetes Wetter bleibt in der Anpassen-Ablage');
});

test('Wetter: nicht eingerichtet - weder im Raster noch in der Ablage, wie ein abgeschaltetes Modul', async () => {
  const page = await openPage(harness, { device: 'desktop' });
  answerWeather(page, { data: null, reason: 'not_configured' });
  await saveLayout(page, [{ id: 'weather', size: '2x1' }, { id: 'notes', size: '1x1' }]);
  await gotoRoute(page, '/');
  const view = await weatherState(page);
  await saveLayout(page, [{ id: 'notes', size: '1x1' }]);
  await gotoRoute(page, '/');
  await enterEditMode(page);
  const edit = await weatherState(page);
  await page.close();

  assert.ok(view.grid.includes('notes'), `Reichweite: das Raster steht (${view.grid.join(', ')})`);
  assert.ok(!view.tile, 'ohne Einrichtung gibt es keine Wetterkachel');
  assert.ok(edit.grid.length > 0, 'Reichweite: der Bearbeiten-Modus steht');
  assert.ok(!edit.chip, 'und auch keinen Chip, der eine leere Kachel zurueckholen wuerde');
});

/* ────────────────────────────────────────────────────────────────────────────
 * Der FAB nach einem Neuaufbau aus der Seite heraus (#1588)
 * ──────────────────────────────────────────────────────────────────────────── */

/* DIE UEBERSICHT BAUT SICH AUCH OHNE ROUTER NEU AUF - beim Verlassen des
 * Wand-Modus, nach „erneut versuchen", nach einer Aenderung aus einer Kachel.
 * Der Router hebt den FAB nur in renderPage() in die Shell-Ebene (#634) und
 * zeichnet sein Glyph erst in updateNav(); ein Neuaufbau an ihm vorbei liess
 * den Knopf im Scrollport stehen. Gemeldet am Telefon: das Plus fehlte, und die
 * Tab-Kapsel hielt ihr hinteres Ende nicht mehr frei - ihre Reserve haengt an
 * `.fab-layer .page-fab`, die fuenf Slots wurden breiter und „Mehr" lag unter
 * dem Knopf. Gemessen wird deshalb, was man sieht: wo der Knopf haengt, ob er
 * ein Glyph hat und ob ein Tab-Slot unter ihm liegt. */
async function fabOverCapsule(page) {
  await page.waitForFunction(() => {
    const fab = document.querySelector('#fab-main');
    return fab && !document.documentElement.hasAttribute('data-wall-mode');
  }, { timeout: 10000 });
  await freeze(page);
  await wait(300);
  return page.evaluate(() => {
    const fab = document.querySelector('#fab-main');
    const f = fab.getBoundingClientRect();
    const slots = [...document.querySelectorAll('.nav-bottom__items > .nav-item')];
    return {
      count: document.querySelectorAll('#fab-main').length,
      inLayer: !!fab.closest('#fab-layer'),
      glyph: !!fab.querySelector('svg'),
      slots: slots.length,
      under: slots
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && r.left < f.right - 1 && r.right > f.left + 1
          && r.top < f.bottom && r.bottom > f.top)
        .map(({ el }) => el.id || el.dataset.route || el.className),
    };
  });
}

function assertFabDocked(state, when) {
  assert.ok(state.slots >= 3, `Reichweite (${when}): nur ${state.slots} Tab-Slots gesehen`);
  // Gesammelt statt einzeln: rot soll jeder Befund auf einmal stehen, nicht
  // nur der erste.
  const findings = [];
  if (state.count !== 1) findings.push(`${state.count} Knoepfe #fab-main im Dokument`);
  if (!state.inLayer) findings.push('der FAB haengt im Scrollport statt in der Shell-Ebene');
  if (!state.glyph) findings.push('der FAB hat kein Plus');
  if (state.under.length) findings.push(`unter dem FAB liegt ein Tab-Slot (${state.under.join(', ')})`);
  assert.deepEqual(findings, [], `${when}:\n${findings.join('\n')}`);
}

/* DER UMGEKEHRTE WEG: beim Betreten bringt der Neuaufbau KEINEN FAB mit, und
 * der alte haengt schon in der Shell-Ebene neben dem Container. Geraeumt wurde
 * er bis dahin erst nach der Antwort von `/dashboard` - solange sie laeuft,
 * stand das Plus bedienbar auf einer Flaeche, die nichts anlegt. Die Anfrage
 * wird deshalb angehalten: gemessen wird der Moment, bevor die Daten da sind. */
test('FAB: beim Betreten des Wand-Modus steht keiner auf der Wand, auch solange die Daten laden (mobile, #1588)', async () => {
  const page = await openPage(harness, { device: 'mobile' });
  await page.waitForSelector('#fab-layer #fab-main');
  const held = [];
  page.__yuvomiRequestInterceptor = (req) => {
    if (!/\/api\/v1\/dashboard(\?|$)/.test(req.url())) return false;
    held.push(req);
    return true;
  };
  await enterDashboardWall(page);
  await page.waitForSelector('.wall #wall-exit');
  await wait(300);
  const state = await page.evaluate(() => ({
    wall: document.documentElement.hasAttribute('data-wall-mode'),
    fabs: document.querySelectorAll('#fab-main, #fab-layer .page-fab').length,
  }));
  const pending = held.length;
  page.__yuvomiRequestInterceptor = null;
  for (const req of held) req.continue();
  await page.close();
  assert.ok(state.wall, 'Reichweite: die Wand steht');
  assert.ok(pending >= 1, 'Reichweite: die Anfrage an /dashboard wurde gar nicht angehalten');
  assert.equal(state.fabs, 0, `auf der Wand stehen ${state.fabs} FAB, solange die Daten laden`);
});

test('FAB: nach dem Verlassen des Wand-Modus steht er in der Shell-Ebene, mit Plus, neben der Kapsel (mobile, #1588)', async () => {
  const page = await openPage(harness, { device: 'mobile' });
  assertFabDocked(await fabOverCapsule(page), 'vor dem Wand-Modus');
  await enterDashboardWall(page);
  await page.waitForSelector('.wall #wall-exit');
  // Die Wand hat sich gesetzt: der Knopf der Vorseite ist aus der Shell-Ebene
  // geraeumt, wie nach jeder Weile an der Wand.
  await page.waitForFunction(() => !document.querySelector('#fab-main'), { timeout: 10000 });
  // Der Locator fragt den Knopf beim Klick neu ab (#3304): #fab-main geht schon
  // mit dem Lade-Render der Wand, der Daten-Render ersetzt #wall-exit danach.
  // `page.click` hielt das Handle aus der Abfrage, und fiel der Daten-Render
  // zwischen Abfrage und Klick, war es veraltet ("Node is either not clickable
  // or not an Element"). Der Ausstieg haengt am Container und wirkt mit jedem
  // der beiden Knoepfe.
  await page.locator('#wall-exit').click();
  const after = await fabOverCapsule(page);
  await page.close();
  assertFabDocked(after, 'nach dem Verlassen');
});

test('FAB: nach "erneut versuchen" steht er in der Shell-Ebene, mit Plus, neben der Kapsel (mobile, #1588)', async () => {
  const page = await openPage(harness, { device: 'mobile' });
  let failNext = true;
  page.__yuvomiRequestInterceptor = (req) => {
    if (!failNext || !/\/api\/v1\/dashboard(\?|$)/.test(req.url())) return false;
    failNext = false;
    req.respond({ status: 500, contentType: 'application/json', body: '{"error":"probe"}' });
    return true;
  };
  await gotoRoute(page, '/');
  await page.waitForSelector('#dashboard-retry');
  assert.equal(failNext, false, 'Reichweite: die Uebersicht hat die gescheiterte Anfrage gar nicht gestellt');
  await page.click('#dashboard-retry');
  await page.waitForSelector('#dashboard-widget-grid .widget-wrapper');
  const after = await fabOverCapsule(page);
  await page.close();
  assertFabDocked(after, 'nach erneut versuchen');
});
