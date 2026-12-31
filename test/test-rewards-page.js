/**
 * Tests: die Belohnungen als Programm - Kopf, Reiter, Kontext-FAB, Kartenaktion
 *        und was rewards.css an der gezeichneten Seite zusagt.
 * Module: public/pages/rewards/ (render() und seine Teile),
 *         public/styles/rewards.css (ueber die Kaskade am gezeichneten Baum)
 *
 * Die Faelle zeichnen die echte Seite (test/rewards-harness.js) und messen, was
 * dort steht und was ein Tipp auf einen Reiter am FAB aendert; was ein
 * Stylesheet zusagt, rechnet test/css-cascade.js am gezeichneten Element aus.
 * Bis Praemien PR 3 hielten test-rewards.js, test-rewards-ui.js und
 * test-dashboard-rewards.js dieselben Zusagen als Schreibweise des Quelltexts
 * (rewardsSource()) und der Regeln.
 *
 * Ausfuehren: npm run test:rewards-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withRewards } from './rewards-harness.js';
import { sheet, stylesheet, hasState, token, PHONE, DESKTOP } from './css-cascade.js';
import { answerConfirms, hooks } from './overview-harness/stage.js';
import { readFileSync } from './read-source.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

const css = sheet('rewards.css');

const EMMA = { id: 2, display_name: 'Emma', avatar_color: '#34C759', balance: 30 };
const LEO = { id: 3, display_name: 'Leo', avatar_color: '#FF9500', balance: 10 };
const KINO = { id: 7, name: 'Kinoabend', cost: 100, is_active: 1, remaining: null };
const WITH_KIDS = { overview: { me: 1, balances: [EMMA, LEO], catalog: [KINO] }, catalog: [KINO] };

/**
 * Das eine Element, das `selector` in der Seite trifft (Pflicht).
 * @param {FakeEl} root @param {string} selector
 * @returns {FakeEl}
 */
function one(root, selector) {
  const el = /** @type {FakeEl | null} */ (root.querySelector(selector));
  assert.ok(el, `Reichweite: ${selector} steht in der Seite`);
  return el;
}

/** @param {FakeEl} el @param {string} prop @param {object} [env] */
const value = (el, prop, env = DESKTOP) => css.value(/** @type {any} */ (el), prop, { env, state: new Map() });

// --------------------------------------------------------------------------
// Kopf und Reiter
// --------------------------------------------------------------------------

/* Critique R16 (2026-10-05): der Kopf folgte dem Reiter (`--wide` nur im
 * Katalog), die angedockte Pille sprang um 431px. Jetzt fuehrt die SEITE das
 * breite Mass, der Kopf bleibt in jedem Reiter `--narrow`, und ohne den
 * Aktions-Slot im Kopf dockt der Router (dockFabIntoToolbar) stumm nicht an. */
test('Kopf: die Seite fuehrt das breite Mass, der Kopf traegt den Aktions-Slot und schaltet je Reiter nicht um', async () => {
  await withRewards(WITH_KIDS, async (page) => {
    const root = one(page.container, '.rewards-page');
    for (const cls of ['app-page', 'app-page--dashboard', 'app-page--columns']) {
      assert.ok(root.classList.contains(cls), `die Seitenwurzel traegt ${cls}`);
    }
    assert.equal(root.dataset.composition, 'dashboard', 'die Seitenwurzel ist der Container der Spalten');
    const header = one(root, 'header.page-toolbar');
    assert.ok(header.classList.contains('page-toolbar--narrow'), '--narrow: der Kopf endet am Mass der Seite');
    assert.ok(header.classList.contains('rewards-toolbar'));
    const title = one(header, 'h1.page-toolbar__title#rewards-title');
    assert.ok(title.nextElementSibling?.classList.contains('page-toolbar__actions'),
      'der Aktions-Slot steht direkt hinter dem Titel - dort dockt die Kopf-Pille an');
    for (const tab of ['catalog', 'overview']) {
      await page.tap(`[data-tab-id="${tab}"]`);
      assert.equal(page.container.querySelector('.rewards-toolbar--wide'), null, `${tab}: kein Kopf-Modifier je Reiter`);
      assert.ok(header.classList.contains('page-toolbar--narrow'), `${tab}: der Kopf bleibt --narrow`);
    }
  });
});

/* Re-Kritik 2026-10-17 (R19) und R24 E8: zwei Reiter "Punkte" | "Praemien",
 * der Verlauf ist eine Ebene unter "Punkte" und hat die Adresse
 * /rewards/history (R24 S8-F1). */
test('Reiter: genau zwei, der erste liest rewards.tabPoints; /rewards/history beginnt im Verlauf unter "Punkte"', async () => {
  await withRewards(WITH_KIDS, async (page) => {
    const tabs = [...page.container.querySelectorAll('[role="tab"]')];
    assert.deepEqual(tabs.map((b) => b.dataset.tabId), ['overview', 'catalog'], 'die Leiste baut genau zwei Reiter, keinen "Verlauf"');
    assert.equal(one(tabs[0], '.sub-tab__label').textContent.trim(), 'rewards.tabPoints', 'der erste Reiter liest rewards.tabPoints');
    assert.equal(one(tabs[1], '.sub-tab__label').textContent.trim(), 'rewards.tabCatalog');
    assert.equal(typeof page.update, 'function', 'die Seite tauscht per Soft-Navigation (update)');
  });
  await withRewards({ ...WITH_KIDS, path: '/rewards/history' }, async (page) => {
    assert.equal(page.state.tab, 'ledger', 'Neuladen und Direktaufruf beginnen im Verlauf');
    assert.ok(page.container.querySelector('.rw-ledger-view'), 'der Verlauf ist gezeichnet');
    const tabs = [...page.container.querySelectorAll('[role="tab"]')];
    assert.deepEqual(tabs.map((b) => b.dataset.tabId), ['overview', 'catalog'], 'auch im Verlauf zwei Reiter');
    assert.equal(tabs[0].getAttribute('aria-selected'), 'true', 'im Verlauf bleibt "Punkte" aktiv');
  });
  await withRewards(WITH_KIDS, async (page) => {
    assert.equal(page.state.tab, 'overview', 'die Adresse /rewards beginnt auf "Punkte"');
  });
});

// --------------------------------------------------------------------------
// Der Kontext-FAB: Aktion und Nomen je Reiter
// --------------------------------------------------------------------------

/* Der Router dockt den FAB am Desktop nur beim Seitenaufbau und nur mit Nomen
 * (`data-dock-label`) an; ausgeblendet behaelt er es. Der Bonus steht auf
 * "Punkte" (mit Teilnehmenden) und im Verlauf (R23 S10), im Katalog "Praemie". */
test('FAB: Bonus auf "Punkte" mit Teilnehmenden und im Verlauf, "Praemie" im Katalog, sonst ausgeblendet mit Nomen', async () => {
  /** @param {FakeEl} fab */
  const shown = (fab) => ({ hidden: Boolean(fab.hidden), label: fab.getAttribute('aria-label'), dock: fab.dataset.dockLabel });
  await withRewards(WITH_KIDS, async (page) => {
    assert.deepEqual(shown(page.fab()), { hidden: false, label: 'rewards.grantBonus', dock: 'newLabel.rewardsBonus' }, 'Punkte mit Teilnehmenden: Bonus');
    await page.tap('[data-tab-id="catalog"]');
    assert.deepEqual(shown(page.fab()), { hidden: false, label: 'rewards.addReward', dock: 'newLabel.rewards' }, 'Katalog: Praemie anlegen');
  });
  await withRewards({ ...WITH_KIDS, path: '/rewards/history' }, async (page) => {
    assert.deepEqual(shown(page.fab()), { hidden: false, label: 'rewards.grantBonus', dock: 'newLabel.rewardsBonus' }, 'Verlauf: Bonus');
  });
  await withRewards({ overview: { me: 1, balances: [], catalog: [] } }, async (page) => {
    const fab = shown(page.fab());
    assert.equal(fab.hidden, true, 'ohne Teilnehmende gibt es niemandem einen Bonus');
    assert.equal(fab.dock, 'newLabel.rewards', 'ausgeblendet behaelt der FAB sein Nomen');
  });
  await withRewards({ ...WITH_KIDS, user: { id: 2, role: 'member' } }, async (page) => {
    assert.equal(shown(page.fab()).hidden, true, 'ein Kind bekommt auf "Punkte" keinen Bonus');
    assert.equal(shown(page.fab()).dock, 'newLabel.rewards');
    await page.tap('[data-tab-id="catalog"]');
    assert.equal(shown(page.fab()).hidden, true, 'und im Katalog keine neue Praemie');
    assert.equal(shown(page.fab()).dock, 'newLabel.rewards', 'auch dann mit Nomen');
  });
  await withRewards({ ...WITH_KIDS, access: 'read' }, async (page) => {
    assert.equal(shown(page.fab()).hidden, true, 'nur lesen: kein FAB');
    assert.equal(shown(page.fab()).dock, 'newLabel.rewards', 'nur lesen: das Nomen bleibt');
  });
  // Aus dem Bonus in einen Zweig ohne Aktion: das Nomen des Bonus bleibt stehen.
  await withRewards(WITH_KIDS, async (page) => {
    page.state.user = { id: 1, role: 'member' };
    await page.tap('[data-tab-id="catalog"]');
    assert.deepEqual(shown(page.fab()), { hidden: true, label: 'rewards.grantBonus', dock: 'newLabel.rewardsBonus' },
      'ausgeblendet behaelt der FAB das Nomen, das er gerade trug');
  });
});

test('Katalog: die Karte traegt "Bearbeiten" als .row-action mit dem Namen der Praemie, die Ueberschrift ist sr-only', async () => {
  await withRewards(WITH_KIDS, async (page) => {
    await page.tap('[data-tab-id="catalog"]');
    const card = one(page.container, '.rw-reward-card');
    const edit = one(card, '.row-action');
    assert.equal(edit.getAttribute('aria-label'), 'common.editNamed{"name":"Kinoabend"}', 'die Zeilenaktion nennt die Praemie');
    assert.equal(edit.dataset.edit, '7');
    assert.ok(edit.querySelector('[data-lucide="pencil"]'), 'mit dem Stift');
    const heading = one(page.container, '.rw-section--wide > h2');
    assert.ok(heading.classList.contains('sr-only'), 'R16: die Ueberschrift wiederholt den Reiter - sie bleibt in der Gliederung, steht aber nicht da');
    assert.equal(heading.textContent.trim(), 'rewards.tabCatalog');
  });
  await withRewards({ ...WITH_KIDS, user: { id: 2, role: 'member' } }, async (page) => {
    await page.tap('[data-tab-id="catalog"]');
    assert.equal(page.container.querySelector('.rw-reward-card .row-action'), null, 'ein Kind bearbeitet keine Praemie');
  });
});

// --------------------------------------------------------------------------
// Was rewards.css an der gezeichneten Seite zusagt
// --------------------------------------------------------------------------

test('Kaskade: jeder Abschnitt endet am Mass der Seite - auch das Katalograster', async () => {
  // Das Mass setzt layout.css an der Seitenwurzel (`.app-page--dashboard`), rewards.css liest es.
  const blatt = (/** @type {string} */ name) => readFileSync(new URL(`../public/styles/${name}`, import.meta.url), 'utf8');
  const beide = stylesheet('../public/styles/layout.css', `${blatt('layout.css')}\n${blatt('rewards.css')}`);
  const wide = token('--layout-wide');
  const measure = (/** @type {FakeEl} */ el) => beide.value(/** @type {any} */ (el), 'max-width', { env: DESKTOP, state: new Map() });
  await withRewards(WITH_KIDS, async (page) => {
    const sections = [...page.container.querySelectorAll('.rw-section')];
    assert.ok(sections.length > 0);
    for (const s of sections) assert.equal(measure(s), wide, 'Uebersicht: jeder Abschnitt endet am breiten Mass der Seite');
    await page.tap('[data-tab-id="catalog"]');
    assert.equal(measure(one(page.container, '.rw-section--wide')), wide, 'Katalog: das Raster endet am selben Mass');
  });
});

test('Kaskade: das Anfrage-Panel behaelt sein Innenpolster, seitlich nicht null', async () => {
  const redemptions = [{ id: 9, user_id: 2, user_name: 'Emma', reward_name: 'Eis', cost: 20, user_balance: 30, status: 'pending' }];
  await withRewards({ ...WITH_KIDS, redemptions }, async (page) => {
    const panel = one(page.container, '.rw-pending-panel');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const v = value(panel, `padding-${side}`);
      assert.ok(v && !/^0(px)?$/.test(v), `padding-${side}: ${v} - der Listen-Reset hebt das Polster des Panels nicht auf`);
    }
  });
});

/* Re-Critique 2026-09-28 (P5, A3 P2-5) und R16 (P1 mobil): mobil Person und
 * Punkte links, Einloesen als kompakte Kapsel rechts, die Leiste darunter; die
 * Praemie als kompakte Karte; die Anfrage mit Avatar in der Zeile; die
 * Uebersicht endet mit drei Buchungen. */
test('Kaskade mobil: Punktestand als Zeile mit Kapsel, Anfrage mit Avatar in der Zeile, drei letzte Buchungen', async () => {
  const redemptions = [{ id: 9, user_id: 2, user_name: 'Emma', reward_name: 'Eis', cost: 20, user_balance: 30, status: 'pending' }];
  const ledger = [1, 2, 3, 4, 5].map((n) => ({ id: n, type: 'earn', delta: n, reason: `R${n}`, user_name: 'Emma', created_at: '2026-09-20T08:00:00Z' }));
  await withRewards({ ...WITH_KIDS, redemptions, ledger, width: PHONE.viewport }, async (page) => {
    const standing = one(page.container, '.rw-standing');
    assert.equal(value(standing, 'grid-template-columns', PHONE), 'minmax(0, 1fr) auto', 'Person | Kapsel');
    assert.equal(value(standing, 'grid-template-areas', PHONE), '"id actions" "progress progress"');
    assert.equal(value(standing, 'grid-template-columns', DESKTOP) === 'minmax(0, 1fr) auto', false, 'nur mobil');
    const btn = one(standing, '.rw-standing__actions .btn');
    assert.notEqual(value(btn, 'flex-grow', PHONE), '1', 'keine volle Kapselbreite');
    assert.equal(value(one(standing, '.rw-standing__progress'), 'grid-area', PHONE), 'progress');
    const pending = one(page.container, '.rw-pending');
    assert.equal(value(pending, 'grid-template-columns', PHONE), 'auto minmax(0, 1fr)', 'Avatar und Titel in einer Zeile');
    assert.equal(value(one(pending, '.rw-pending__actions'), 'grid-column-start', PHONE), '2', 'die Knoepfe stehen unter dem Titel');
    const rows = [...page.container.querySelectorAll('.rw-recent .rw-ledger > li')];
    assert.equal(rows.length, 5, 'die Seitenspalte traegt alle geladenen Buchungen');
    // fake-dom kennt kein :nth-child: die Lage nennt der Fall als Zustand.
    const later = new Map(rows.slice(3).map((r) => [/** @type {any} */ (r), new Set(['nth-child'])]));
    const display = (/** @type {FakeEl} */ r, /** @type {object} */ env) => css.value(/** @type {any} */ (r), 'display', { env, state: hasState(later) });
    assert.equal(display(rows[3], PHONE), 'none', 'mobil steht ab der vierten Buchung nichts mehr');
    assert.notEqual(display(rows[2], PHONE), 'none', 'die dritte steht');
    assert.notEqual(display(rows[3], DESKTOP), 'none', 'am Desktop stehen alle');
    await page.tap('[data-tab-id="catalog"]');
    const card = one(page.container, '.rw-reward-card');
    assert.equal(value(card, 'display', PHONE), 'grid');
    assert.equal(value(card, 'grid-template-columns', PHONE), 'auto minmax(0, 1fr)', 'Zeichen und Text stehen nebeneinander');
    const foot = one(card, '.rw-reward-card__foot');
    assert.equal(value(foot, 'grid-column-start', PHONE), '1', 'Preis und Aktion ueber die ganze Breite');
    assert.equal(value(foot, 'grid-column-end', PHONE), '-1');
  });
});

/* R22 S9 (Critique 2026-10-22, a2): unter 48rem Kartenbreite stehen die
 * Knoepfe der eigenen Punktekarte unter Stand und Ziel. */
test('Kaskade: die eigene Punktekarte ist ihr eigener Container, unter 48rem ruecken die Knoepfe unter Stand und Ziel', async () => {
  await withRewards({ ...WITH_KIDS, user: { id: 2, role: 'member' }, overview: { me: 2, balances: [EMMA, LEO], catalog: [KINO] } }, async (page) => {
    const section = one(page.container, '.rw-section--own');
    assert.equal(value(section, 'container-name'), 'rw-own');
    assert.equal(value(section, 'container-type'), 'inline-size');
    const own = one(section, '.rw-own');
    const actions = one(own, '.rw-own__actions');
    const narrow = { ...DESKTOP, containers: { 'rw-own': 700 } };
    const wide = { ...DESKTOP, containers: { 'rw-own': 900 } };
    assert.equal(value(own, 'grid-template-columns', narrow), 'auto minmax(0, 1fr)', 'schmal: Zeichen | Stand und Ziel');
    assert.equal(value(actions, 'grid-column-start', narrow), '1');
    assert.equal(value(actions, 'grid-column-end', narrow), '-1', 'die Knoepfe nehmen die ganze Zeile');
    assert.notEqual(value(actions, 'grid-column-end', wide), '-1', 'breit stehen sie daneben');
  });
});

// --------------------------------------------------------------------------
// Verlauf und Entscheidungen
// --------------------------------------------------------------------------

/* EINE Personenzeile (Critique R24 G2-Quer-P2-1): der Verlauf filtert mit dem
 * Kanon-Chip aus personChipsHtml() - "Alle" als Text vorn, je Person Scheibe. */
test('Verlauf: die Personen filtern mit den Kanon-Chips aus personChipsHtml, "Alle" vorn als Text', async () => {
  await withRewards({ ...WITH_KIDS, path: '/rewards/history' }, async (page) => {
    const row = one(page.container, '[data-person-chips="ledger-member"]');
    assert.equal(row.getAttribute('role'), 'group');
    assert.equal(row.getAttribute('aria-label'), 'rewards.ledgerFilterLabel');
    assert.ok(row.classList.contains('page-chip-row') && row.classList.contains('rw-chips'), row.className);
    const chips = /** @type {FakeEl[]} */ ([...row.querySelectorAll('button')]);
    assert.deepEqual(chips.map((c) => c.getAttribute('data-value')), ['', '2', '3'], '"Alle" vorn, dann die Personen');
    assert.deepEqual(chips.map((c) => c.getAttribute('aria-pressed')), ['true', 'false', 'false'], 'ohne Filter steht "Alle"');
    assert.ok(chips.every((c) => c.classList.contains('filter-chip--sm')), 'jeder Chip ist der Kanon-Chip');
    assert.equal(chips[0].querySelector('.filter-chip__swatch'), null, '"Alle" ist Text, keine Scheibe');
    assert.ok(chips.slice(1).every((c) => c.querySelector('.filter-chip__swatch')), 'jede Person mit Scheibe');
  });
});

test('Anfrage und Buchung: das Datum der Anfrage, der Wunschtext an beiden', async () => {
  // Die Mitte des laufenden Jahres: `dateText` waehlt im laufenden Jahr Tag und
  // Monat, ausserhalb das volle Datum - der Fall haelt in beiden Formen. Der
  // Stempel ist ein nackter Tages-Key, keine Uhrzeit in UTC: ohne Haushaltszone
  // rechnet `dateText` mit den Gettern des Rechners, und ein Ostenrechner
  // (Pacific/Auckland, mit dem `test:date-format` laeuft) machte aus `12:00Z`
  // den naechsten Tag - der Fall waere je nach Zone der Maschine rot.
  const dayKey = `${new Date().getFullYear()}-06-08`;
  const redemptions = [{ id: 9, user_id: 2, user_name: 'Emma', reward_name: 'Eis', cost: 20, status: 'pending', note: 'Samstag', created_at: dayKey }];
  const ledger = [{ id: 4, user_id: 2, type: 'redeem', delta: -20, reason: 'Eis', note: 'Samstag', user_name: 'Emma', created_at: dayKey }];
  // Der Schluessel-Stub von `t()` setzt Platzhalter nicht ein und haengt die
  // Werte als JSON an (test/test-browser-loader.mjs) - dieselbe Messung wie der
  // Fall unten bei den Quittungen. Der Datums-Stub nennt den Key, damit die
  // Zeile ihr Datum nicht irgendwoher hat; `stage()` stellt das Global nach dem
  // Fall wieder ab (kein vorher gesetzter Name wird geloescht).
  const note = 'rewards.requestNote{"note":"Samstag"}';
  await withRewards({
    ...WITH_KIDS, redemptions, ledger,
    globals: { __formatDayMonth: (/** @type {string} */ v) => `DM:${v}` },
  }, async (page) => {
    const asked = one(page.container, '.rw-pending .rw-pending__meta');
    assert.ok(asked.textContent.includes(dayKey), `Anfrage: das Datum der Anfrage fehlt - ${asked.textContent}`);
    assert.ok(asked.textContent.includes(note), `Anfrage: der Wunschtext fehlt - ${asked.textContent}`);
    assert.equal(css.value(one(page.container, '.rw-recent .rw-ledger-row__icon'), 'background', { env: PHONE }), token('--color-fill-well'), 'die Mulde hinter dem Zeichen ist kein Loch (R19)');
    const booked = one(page.container, '.rw-recent .rw-ledger-row__meta');
    assert.ok(booked.textContent.includes(dayKey), `Verlauf: das Datum der Buchung fehlt - ${booked.textContent}`);
    assert.ok(booked.textContent.includes(note), `Verlauf: der Wunschtext der Anfrage fehlt - ${booked.textContent}`);
  });
});

test('Mitglied-Dialog: die Buchungen tragen Datum und Wunschtext, eine Buchung ohne Text bleibt ohne', async () => {
  const dayKey = `${new Date().getFullYear()}-06-08`;
  const ledger = [
    { id: 4, user_id: 2, type: 'redeem', delta: -20, reason: 'Eis', note: 'Samstag', user_name: 'Emma', created_at: dayKey },
    { id: 3, user_id: 2, type: 'bonus', delta: 5, reason: 'Geholfen', note: null, user_name: 'Emma', created_at: dayKey },
  ];
  await withRewards({
    ...WITH_KIDS, ledger,
    globals: { __formatDayMonth: (/** @type {string} */ v) => `DM:${v}` },
  }, async (page) => {
    /** @type {any[]} */
    const opened = [];
    // installGlobals() des Harness stellt den Haken nach dem Fall wieder her.
    hooks.__openModal = (/** @type {any} */ options) => { opened.push(options); };
    await page.tap('[data-member="2"]');
    assert.deepEqual(opened.map((o) => o.title), ['Emma'], 'der Tipp auf die Person oeffnet ihren Dialog');
    assert.ok(page.asked.some((/** @type {string} */ p) => p.startsWith('/rewards/ledger?user_id=2')), 'gefragt sind die Buchungen dieser Person');
    const body = /** @type {any} */ (page.doc.createElement('div'));
    opened[0].mount(body);
    const metas = [...body.querySelectorAll('.rw-ledger-row--compact .rw-ledger-row__meta')].map((el) => el.textContent.trim());
    assert.deepEqual(metas, [`DM:${dayKey} · rewards.requestNote{"note":"Samstag"}`, `DM:${dayKey}`]);
  });
});

/* EINE Rueckmeldung mit Rueckweg (Critique R23, D6): Freigeben und Ablehnen
 * fragen nicht nach; die Quittung nennt Praemie und Person, ihr Rueckgaengig
 * schickt `reopen` an dieselbe Anfrage. */
for (const [action, sentence] of [['fulfill', 'rewards.toastApprovedNamed'], ['reject', 'rewards.toastRejectedNamed']]) {
  test(`Entscheidung ${action}: keine Rueckfrage, Quittung mit Namen, Rueckgaengig schickt reopen`, async () => {
    const redemptions = [{ id: 9, user_id: 2, user_name: 'Emma', reward_name: 'Eis', cost: 20, user_balance: 30, status: 'pending' }];
    /** @type {unknown[][]} */
    const toasts = [];
    const confirms = answerConfirms(true);
    try {
      await withRewards({ ...WITH_KIDS, redemptions, yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => { toasts.push(args); return true; } } }, async (page) => {
        await page.tap(`[data-decide="${action}"][data-id="9"]`);
        assert.deepEqual(confirms.asked, [], 'keine Rueckfrage vor einer Entscheidung');
        assert.deepEqual(page.sent[0], { path: '/rewards/redemptions/9', body: { action } });
        const toast = toasts.find((args) => String(args[0]).startsWith(sentence));
        assert.ok(toast, `Quittung ${sentence}: ${JSON.stringify(toasts.map((args) => args[0]))}`);
        assert.equal(toast[0], `${sentence}{"reward":"Eis","name":"Emma"}`);
        assert.equal(typeof toast[3], 'function', 'die Quittung traegt Rueckgaengig');
        await /** @type {() => Promise<void>} */ (toast[3])();
        assert.deepEqual(page.sent.at(-1), { path: '/rewards/redemptions/9', body: { action: 'reopen' } });
      });
    } finally {
      delete hooks.__confirmModal;
    }
  });
}

// --------------------------------------------------------------------------
// A goal per child and a bar a child can count (#1359)
// --------------------------------------------------------------------------

const ICE = { id: 8, name: 'Ice cream', cost: 20, is_active: 1, remaining: null };
const ZOO = { id: 9, name: 'Zoo', cost: 30, is_active: 1, remaining: null };
const SOLD = { id: 10, name: 'Gone', cost: 25, is_active: 1, remaining: 0 };

/**
 * The child Emma's own page with `balance` points and the stored goal.
 * @param {number} balance @param {number | null} goalId
 * @param {import('./rewards-harness.js').RewardsRenderOptions} [extra]
 */
const emmaPage = (balance, goalId, extra = {}) => {
  const catalog = [ICE, ZOO, SOLD, KINO];
  return {
    user: { id: 2, role: 'member' },
    overview: { me: 2, balances: [{ ...EMMA, balance, goal_id: goalId }], catalog },
    catalog,
    ...extra,
  };
};

/** @param {FakeEl} root */
const tiles = (root) => ({
  total: root.querySelectorAll('.reward-tiles__tile').length,
  filled: root.querySelectorAll('.reward-tiles__tile--filled').length,
});

test('#1359: a chosen goal up to 30 points is one tile per point, one progressbar with one sentence', async () => {
  await withRewards(emmaPage(12, ZOO.id), (page) => {
    const card = one(page.container, '.rw-own');
    assert.deepEqual(tiles(card), { total: 30, filled: 12 });
    const bar = one(card, '[role="progressbar"]');
    assert.equal(bar.getAttribute('aria-valuemax'), '30');
    assert.equal(bar.getAttribute('aria-valuenow'), '12');
    assert.equal(bar.getAttribute('aria-valuetext'), 'rewards.remainingToReward{"points":"18","reward":"Zoo"}');
    assert.equal(bar.getAttribute('aria-label'), 'rewards.goalProgressLabel');
    assert.equal(card.querySelector('.rw-progress__fill'), null, 'tiles instead of the bar, not both');
  });
});

test('#1359: an affordable goal says so and is full; above 30 points the bar stays', async () => {
  await withRewards(emmaPage(45, ZOO.id), (page) => {
    const card = one(page.container, '.rw-own');
    assert.deepEqual(tiles(card), { total: 30, filled: 30 });
    assert.equal(one(card, '[role="progressbar"]').getAttribute('aria-valuetext'), 'rewards.goalReady{"reward":"Zoo"}');
  });
  await withRewards(emmaPage(25, KINO.id), (page) => {
    const card = one(page.container, '.rw-own');
    assert.equal(tiles(card).total, 0);
    assert.equal(one(card, '[role="progressbar"]').getAttribute('aria-valuenow'), '25');
    assert.ok(card.querySelector('.rw-progress__fill'));
  });
});

test('#1359: without a goal, with a sold-out or unknown one, the bar is today\'s; below zero there are no tiles', async () => {
  for (const goalId of [null, SOLD.id, 999]) {
    await withRewards(emmaPage(12, goalId), (page) => {
      const card = one(page.container, '.rw-own');
      assert.equal(tiles(card).total, 0, `goal ${goalId}`);
      assert.equal(one(card, '[role="progressbar"]').getAttribute('aria-valuetext'),
        'rewards.remainingToReward{"points":"8","reward":"Ice cream"}');
    });
  }
  await withRewards(emmaPage(-5, ZOO.id), (page) => {
    const card = one(page.container, '.rw-own');
    assert.equal(tiles(card).total, 0, '35 points are missing, 30 empty tiles would miscount');
    assert.equal(one(card, '[role="progressbar"]').getAttribute('aria-valuetext'), 'rewards.balanceBelowZero');
  });
});

test('#1359: the own card offers every reward that can be had and stores the choice', async () => {
  await withRewards(emmaPage(12, ZOO.id), async (page) => {
    const select = one(page.container, '.rw-own select[data-goal-for="2"]');
    const options = [...select.querySelectorAll('option')];
    assert.deepEqual(options.map((o) => o.getAttribute('value')), ['', '8', '9', '7'], 'the sold-out reward is not offered');
    assert.deepEqual(options.filter((o) => o.selected || o.hasAttribute('selected')).map((o) => o.getAttribute('value')), ['9']);
    for (const [value, catalog_id] of [['7', 7], ['', null]]) {
      const current = one(page.container, '.rw-own select[data-goal-for="2"]');
      current.value = String(value);
      current.dispatchEvent(/** @type {any} */ ({ type: 'change' }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(page.sent.at(-1), { path: '/rewards/participants/2/goal', body: { catalog_id } });
    }
  });
});

test('#1359: who may not change a goal gets no chooser', async () => {
  await withRewards(emmaPage(12, ZOO.id, { access: 'read' }), (page) => {
    assert.equal(page.container.querySelector('select[data-goal-for]'), null);
    assert.equal(tiles(one(page.container, '.rw-own')).total, 30, 'the tiles stay');
  });
});

test('#1359: the member dialog carries the chooser for a parent, not for a sibling', async () => {
  const offered = async (/** @type {import('./rewards-harness.js').RewardsRenderOptions} */ options, /** @type {number} */ memberId) => {
    let html = '';
    await withRewards(options, async (page) => {
      hooks.__openModal = (/** @type {any} */ opts) => {
        const body = page.doc.createElement('div');
        opts.mount(body);
        html = String(body.querySelector('select[data-goal-for]')?.getAttribute('data-goal-for') ?? '');
      };
      await page.tap(`.rw-standing__id[data-member="${memberId}"]`);
    });
    return html;
  };
  const parent = emmaPage(12, ZOO.id, { user: { id: 1, role: 'admin' } });
  /** @type {Record<string, unknown>} */ (parent.overview).me = 1;
  assert.equal(await offered(parent, 2), '2');
  const sibling = emmaPage(12, ZOO.id);
  /** @type {object[]} */ (/** @type {Record<string, unknown>} */ (sibling.overview).balances).push({ ...LEO, goal_id: null });
  assert.equal(await offered(sibling, 3), '');
});

/** Picks `value` in a chooser, as the browser does. @param {FakeEl} select @param {string} value */
const choose = (select, value) => {
  select.value = value;
  select.dispatchEvent(/** @type {any} */ ({ type: 'change' }));
};
const later = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

test('#1359: two quick choices are stored one after the other, the last one wins and keeps the focus', async () => {
  const options = emmaPage(12, null);
  const row = /** @type {any} */ (options.overview).balances[0];
  /** @type {(() => void)[]} */
  const open = [];
  let running = 0;
  await withRewards({
    ...options,
    put: async (_path, body) => {
      running += 1;
      assert.equal(running, 1, 'never two writes at once: the older one could arrive last');
      await new Promise((resolve) => { open.push(() => resolve(undefined)); });
      running -= 1;
      row.goal_id = body.catalog_id;
      return { data: {} };
    },
  }, async (page) => {
    const select = () => one(page.container, '.rw-own select[data-goal-for="2"]');
    select().focus();
    choose(select(), '8');
    choose(select(), '9');
    choose(select(), '7');
    await later();
    while (open.length) { open.shift()?.(); await later(); }
    assert.deepEqual(page.sent.map((s) => /** @type {any} */ (s.body).catalog_id), [8, 7], 'what was passed over is not stored');
    assert.equal(select().value, '7');
    assert.ok(page.doc.activeElement === select(), 'the focus is on the chooser of the redrawn card');
  });
});

test('#1359: the chooser in the dialog has its own label, and after a refusal it shows what is stored', async () => {
  const options = emmaPage(12, ZOO.id, { ledger: [] });
  await withRewards({
    ...options,
    put: async (_path, body) => {
      if (body.catalog_id === KINO.id) throw Object.assign(new Error('sold out'), { status: 409, data: { reason: 'out_of_stock' } });
      /** @type {any} */ (options.overview).balances[0].goal_id = body.catalog_id;
      return { data: {} };
    },
  }, async (page) => {
    /** @type {FakeEl | null} */
    let panel = null;
    hooks.__openModal = (/** @type {any} */ opts) => {
      panel = page.doc.createElement('div');
      page.doc.body.append(panel);
      opts.mount(panel);
      opts.onSave(panel);
    };
    await page.tap('.rw-own__history');
    const dialog = /** @type {FakeEl} */ (/** @type {unknown} */ (panel));
    const select = one(dialog, 'select[data-goal-for="2"]');
    const id = String(select.getAttribute('id'));
    assert.equal(one(dialog, 'label').getAttribute('for'), id);
    assert.equal(page.doc.querySelectorAll(`[id="${id}"]`).length, 1, 'the card behind the dialog has an id of its own');
    choose(select, '8');
    await later();
    assert.match(one(dialog, '.rw-detail-hint').textContent, /Ice cream/, 'the line above follows a stored choice');
    choose(select, '7');
    await later();
    assert.equal(select.value, '8', 'the refused choice does not stay in the field');
    choose(select, '7');
    choose(select, '9');
    await later();
    assert.deepEqual(/** @type {any} */ (page.sent.at(-1)).body, { catalog_id: 9 }, 'a refusal does not swallow the choice made meanwhile');
    assert.equal(select.value, '9');
    choose(select, '8');
    await later();
    assert.match(one(dialog, '.rw-detail-hint').textContent, /Ice cream/);
  });
});

test('#1359: the card and the dialog of one member show the same goal, whoever sent the choice', async () => {
  const options = emmaPage(12, ZOO.id, { ledger: [] });
  const row = /** @type {any} */ (options.overview).balances[0];
  /** @type {(() => void)[]} */
  const open = [];
  await withRewards({
    ...options,
    put: async (_path, body) => {
      await new Promise((resolve) => { open.push(() => resolve(undefined)); });
      if (body.catalog_id === KINO.id) throw Object.assign(new Error('sold out'), { status: 409, data: { reason: 'out_of_stock' } });
      row.goal_id = body.catalog_id;
      return { data: {} };
    },
  }, async (page) => {
    /** @type {FakeEl | null} */
    let panel = null;
    hooks.__openModal = (/** @type {any} */ opts) => {
      panel = page.doc.createElement('div');
      page.doc.body.append(panel);
      opts.mount(panel);
      opts.onSave(panel);
    };
    const answer = async () => { open.shift()?.(); await later(); };
    const card = () => one(page.container, '.rw-own select[data-goal-for="2"]');
    // The dialog opens while the choice made on the card is still on its way.
    choose(card(), '8');
    await page.tap('.rw-own__history');
    const dialog = /** @type {FakeEl} */ (/** @type {unknown} */ (panel));
    const field = one(dialog, 'select[data-goal-for="2"]');
    const hint = () => one(dialog, '.rw-detail-hint').textContent;
    await answer();
    assert.equal(field.value, '8', 'the dialog follows the choice of the card');
    assert.match(hint(), /Ice cream/);

    // A choice in the dialog, sent by the run the card started.
    choose(card(), '9');
    choose(field, '8');
    await answer();
    await answer();
    assert.deepEqual([card().value, field.value], ['8', '8']);
    assert.match(hint(), /Ice cream/);

    // The same, refused: both fields go back to what is stored.
    choose(card(), '9');
    choose(field, '7');
    await answer();
    await answer();
    assert.deepEqual([card().value, field.value], ['9', '9']);
    assert.match(hint(), /Zoo/);
  });
});

// Intl shows HUF without decimals, ISO and the server keep two: 12,34 Ft is a valid amount, and the
// message names the server's smallest step. The sentence is the shared one (utils/amount-field.ts).
test('a money amount is refused with the shared sentence, in the steps the server counts', async () => {
  const { readMoneyAmount } = await import('../public/pages/rewards/money/format.ts');
  const account = /** @type {any} */ ({ currency: 'HUF', minor_unit: 2 });
  const read = (/** @type {string} */ value) => {
    const attrs = new Map();
    const input = /** @type {any} */ ({ value, setAttribute: (/** @type {string} */ k, /** @type {string} */ v) => attrs.set(k, v), removeAttribute: (/** @type {string} */ k) => attrs.delete(k) });
    const error = /** @type {any} */ ({ textContent: '', hidden: true });
    return [readMoneyAmount(input, error, account), error.hidden ? '' : error.textContent, attrs.get('aria-invalid') ?? null];
  };
  const g = /** @type {any} */ (globalThis);
  const before = g.__tDict;
  g.__tDict = { 'common.amountPrecisionRequired': '{{currency}} step {{step}}', 'common.amountGrouped': 'grouped' };
  try {
    assert.deepEqual(read('12,34'), ['12.34', '', null]);
    assert.deepEqual(read('12,345'), [null, 'HUF step 0,01', 'true']);
    assert.deepEqual(read('1.200'), [null, 'grouped', 'true']);
  } finally { g.__tDict = before; }
});

test('#1775: das Teilnehmer-Blatt speichert jeden Haken sofort und fragt beim Schliessen nicht', async () => {
  await withRewards({ participants: [{ ...EMMA, id: 2, enabled: 1 }, { ...LEO, id: 3, enabled: 0 }] }, async (page) => {
    /** @type {any[]} */
    const opened = [];
    const before = hooks.__openModal;
    hooks.__openModal = (/** @type {any} */ config) => { opened.push(config); };
    try {
      const { openParticipantsModal } = await import('../public/pages/rewards/dialogs/participants.ts');
      await openParticipantsModal();
      assert.equal(opened[0]?.dirtyGuard, false, 'nichts zu verwerfen, also keine Rueckfrage');
      const panel = /** @type {any} */ (page.doc.createElement('div'));
      page.doc.body.appendChild(panel);
      opened[0].mount(panel);
      opened[0].onSave(panel);
      const toggle = panel.querySelector('[data-participant="3"]');
      toggle.checked = true;
      toggle.dispatchEvent(/** @type {any} */ ({ type: 'change' }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(page.sent.at(-1), { path: '/rewards/participants/3', body: { enabled: true } });
    } finally { hooks.__openModal = before; }
  });
});

test('#1503: der Einloese-Dialog sperrt, was nicht reicht, nennt die fehlenden Punkte und waehlt, was reicht', async () => {
  const EIS = { id: 8, name: 'Eis', cost: 20, is_active: 1, remaining: null };
  await withRewards({ overview: { me: 1, balances: [EMMA, LEO], catalog: [KINO, EIS] }, catalog: [KINO, EIS] }, async (page) => {
    /** @type {any[]} */
    const opened = [];
    const before = hooks.__openModal;
    hooks.__openModal = (/** @type {any} */ config) => { opened.push(config); };
    try {
      await page.tap('.rw-redeem-open');
      assert.equal(opened.length, 1, 'ein Dialog');
      const panel = /** @type {any} */ (page.doc.createElement('div'));
      page.doc.body.appendChild(panel);
      opened[0].mount(panel);
      // `selectedOptions` kennt der Baum nicht: die gewaehlte Zeile wie im Browser.
      const select = panel.querySelector('#rw-redeem-item');
      Object.defineProperty(select, 'selectedOptions', { get: () => select.options.filter((/** @type {any} */ o) => o.value === select.value) });
      opened[0].onSave(panel);
      const options = [...panel.querySelectorAll('#rw-redeem-item option')];
      const state = () => options.map((o) => [o.disabled, o.getAttribute('label')?.replace(/\s+/g, ' ') ?? null]);
      assert.deepEqual(state(), [
        [true, 'Kinoabend - 100 rewards.pointsUnit (rewards.pointsToGo{"points":"70 rewards.pointsUnit"})'],
        [false, null],
      ], 'Emma mit 30 Punkten');
      assert.equal(options[1].selected || options[1].hasAttribute('selected'), true, 'vorgewaehlt ist, was reicht');
      const member = panel.querySelector('#rw-redeem-member');
      member.value = '3';
      member.dispatchEvent(/** @type {any} */ ({ type: 'change', bubbles: true }));
      assert.equal(options[1].disabled, true, 'Leo mit 10 Punkten: auch das Eis reicht nicht');
      assert.match(options[1].getAttribute('label'), /pointsToGo\{"points":"10\s/);
    } finally {
      hooks.__openModal = before;
    }
  });
});
