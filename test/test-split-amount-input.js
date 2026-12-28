/**
 * Test: Betragseingabe der geteilten Ausgaben (#1607)
 * Zweck: Drei Befunde aus einem Durchlauf unter ko-KR/KRW.
 *        (1) `10.000` bei KRW ging als Zahl 10 durch die Rasterpruefung und als
 *            TEXT "10.000" an den Server, der englisch ablehnte. Geprueft wird
 *            jetzt die Schreibweise, und der Grund steht am Feld.
 *        (2) 0, negative und gruppierte Eingaben sperrten nur den Speichern-Knopf.
 *            Der Grund steht jetzt unter dem Betrag.
 *        (3) Die laufende Summe stand als `total.toFixed(2)` da, ohne Region und
 *            ohne Waehrung.
 *
 *        Gefahren werden die ECHTEN Wege: `validateSplitForm` ist der Lauscher des
 *        Formulars, und die Speicherwege laufen ueber `onSave` der Dialoge samt
 *        ihrem `submit`-Lauscher. Das DOM ist ein Nachbau aus Selektor -> Knoten;
 *        was gesendet wird, sieht `globalThis.__apiStub`, was am Feld gemeldet
 *        wird, `globalThis.__reportFieldError`.
 * Ausfuehren: npm run test:split-amount-input
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { litDocument, mountedMarkup } from './lit-markup.js';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
globalThis.localStorage = globalThis.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {} };

const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
const { __test: split } = await import('../public/pages/split-expenses/index.ts');

/** Ein Knoten: Wert, Attribute, Lauscher. Mehr braucht die Seite hier nicht. */
function knoten(extra = {}) {
  const lauscher = {};
  const attribute = {};
  return {
    value: '', hidden: false, disabled: false, textContent: '', placeholder: '', checked: true,
    addEventListener(typ, fn) { (lauscher[typ] ??= []).push(fn); },
    removeEventListener() {},
    setAttribute(name, wert) { attribute[name] = String(wert); },
    getAttribute(name) { return attribute[name] ?? null; },
    removeAttribute(name) { delete attribute[name]; },
    closest() { return null; },
    focus() {},
    async feuere(typ, ereignis = {}) {
      for (const fn of lauscher[typ] ?? []) await fn({ preventDefault() {}, target: this, ...ereignis });
    },
    ...extra,
  };
}

/**
 * Ein Ausgaben- oder Zahlungsformular als Selektor -> Knoten. `teilnehmer` sind
 * die angehakten Mitglieder mit ihrem Aufteilungswert.
 */
function formular({ amount = '', currency = 'EUR', method = 'equal', teilnehmer = { 1: '', 3: '' }, formId = '#split-expense-form' } = {}) {
  const felder = {
    '[name="amount"]': knoten({ value: amount }),
    '[name="currency"]': knoten({ value: currency }),
    '[name="split_method"]': knoten({ value: method }),
    '[name="payer_id"]': knoten({ value: '1' }),
    '[name="payee_id"]': knoten({ value: '3' }),
    '#split-method-hint': knoten(),
    '#split-amount-reason': knoten({ hidden: true }),
    '#split-save-expense': knoten(),
    '#split-settlement-same': knoten({ hidden: true }),
  };
  const haken = Object.keys(teilnehmer).map((id) => knoten({ value: id, closest: () => null }));
  const werte = Object.entries(teilnehmer).map(([id, wert]) => {
    const feld = knoten({ value: wert });
    felder[`[name="split_value_${id}"]`] = feld;
    return feld;
  });
  const panel = {
    querySelector(sel) {
      if (sel === formId) return panel;
      return felder[sel] ?? null;
    },
    querySelectorAll(sel) {
      if (sel === 'input[name="participants"]:checked' || sel === 'input[name="participants"]') return haken;
      if (sel === '.split-split-value') return werte;
      return [];
    },
    ...knoten(),
    // Was `new FormData(form)` liefern wuerde: die benannten Felder.
    formDaten: () => ({ amount: felder['[name="amount"]'].value, currency: felder['[name="currency"]'].value, title: 'Abendessen' }),
  };
  return { panel, felder };
}

globalThis.FormData = class {
  constructor(form) { this.daten = form.formDaten(); }
  [Symbol.iterator]() { return Object.entries(this.daten)[Symbol.iterator](); }
};

function unter(locale, fn) {
  const vorher = globalThis.__formatLocale;
  globalThis.__formatLocale = locale;
  const fertig = () => { if (vorher === undefined) delete globalThis.__formatLocale; else globalThis.__formatLocale = vorher; };
  let ergebnis;
  try { ergebnis = fn(); } catch (err) { fertig(); throw err; }
  if (ergebnis && typeof ergebnis.then === 'function') return ergebnis.finally(fertig);
  fertig();
  return ergebnis;
}

/**
 * Oeffnet einen Dialog, verdrahtet ihn mit `panel` und schickt das Formular ab.
 * Liefert, was gesendet und was am Feld gemeldet wurde.
 */
async function speichern(oeffnen, panel, {
  currency = 'EUR', vorAbsenden = () => {}, beimSchreiben = () => {},
  kandidaten = /** @type {import('../public/pages/split-expenses/types.ts').MemberCandidate[]} */ ([]),
} = {}) {
  const vorherState = { ...split.state };
  Object.assign(split.state, {
    activeGroupId: 2, activityGroupId: 2, groups: [{ id: 2, name: 'Reise', default_currency: currency }],
    groupMembers: [{ id: 1, user_id: 1, display_name: 'Alex' }, { id: 3, user_id: 3, display_name: 'Emma' }],
    balances: { simplified_debts: [] }, user: { id: 1 },
    meta: { currencies: ['EUR', 'KRW', 'JPY'], default_currency: currency, group_types: ['trip'] },
  });
  const gesendet = [];
  const gemeldet = [];
  let optionen = null;
  globalThis.__openModal = (opts) => { optionen = opts; };
  globalThis.__reportFieldError = (input, text) => { gemeldet.push({ input, text }); };
  // Nur das Schreiben zaehlt; das Nachladen danach darf ins Leere laufen.
  globalThis.__apiStub = {
    post: async (pfad, daten) => { gesendet.push({ pfad, daten }); beimSchreiben(); return { data: {} }; },
    put: async (pfad, daten) => { gesendet.push({ pfad, daten }); beimSchreiben(); return { data: {} }; },
    patch: async (pfad, daten) => { gesendet.push({ pfad, daten }); beimSchreiben(); return { data: {} }; },
    get: async (/** @type {string} */ pfad) => ({ data: pfad.endsWith('/member-candidates') ? kandidaten : [] }),
  };
  setPermissions({ admin: false, modules: { budget: 'write' }, widgets: {}, capabilities: {} });
  try {
    await oeffnen();
    assert.ok(optionen, 'der Dialog geht auf');
    optionen.onSave(panel);
    vorAbsenden();
    try { await panel.feuere('submit'); } catch { /* Neuzeichnen ohne Seitencontainer */ }
  } finally {
    clearPermissions();
    delete globalThis.__openModal;
    delete globalThis.__reportFieldError;
    delete globalThis.__apiStub;
    Object.assign(split.state, vorherState);
  }
  return { gesendet, gemeldet, optionen };
}

const neueAusgabe = () => split.openExpenseModal(null);

// A delayed group search can move the page while a dialog stays open (#3740).
const editGroup = () => split.openGroupModal(split.state.groups[0]);
const otherGroup = { id: 5, name: 'WG', default_currency: 'EUR' };
function switchGroup() {
  Object.assign(split.state, {
    groups: [otherGroup], activeGroupId: 5, activityGroupId: 5,
    groupMembers: [{ id: 1, user_id: 1, display_name: 'Alex' }],
  });
}

for (const { name, open, path, fields } of [
  { name: 'expense', open: () => split.openExpenseModal(null), path: 'expenses', fields: { payer_id: '1', title: 'Hotel' } },
  { name: 'settlement', open: split.openSettlementModal, path: 'settlements', fields: { payer_id: '1', payee_id: '3' } },
  { name: 'recurring', open: () => split.openRecurringModal(null), path: 'recurring', fields: { payer_id: '1', frequency: 'monthly', next_run_date: '2099-01-01' } },
  { name: 'member', open: split.openMemberModal, path: 'members', fields: { member_ref: 'user:4', role: 'guest' } },
  { name: 'guest', open: split.openGuestModal, path: 'guests', fields: { display_name: 'Sam' } },
]) {
  test(`#3740: ${name} saves to the group the dialog opened in`, async () => {
    const { panel } = formular({ amount: '12', formId: `#split-${name}-form` });
    const values = panel.formDaten();
    panel.formDaten = () => ({ ...values, ...fields });
    const { gesendet } = await speichern(open, panel, { vorAbsenden: switchGroup });
    assert.deepEqual(gesendet.map(({ pfad }) => pfad), [`/split-expenses/groups/2/${path}`]);
  });
}

test('#3740: editing a group keeps an existing admin and adds only the new member', async () => {
  const kandidaten = [
    { source: 'user', user_id: 3, display_name: 'Emma', in_group: true, group_role: 'admin' },
    { source: 'user', user_id: 4, display_name: 'Sam', in_group: false },
  ];
  const { panel } = formular({ formId: '#split-group-form' });
  const query = panel.querySelectorAll;
  panel.querySelectorAll = (sel) => sel === 'input[name="group_members"]:checked'
    ? kandidaten.map(({ user_id }) => knoten({ value: `user:${user_id}` })) : query(sel);
  const { gesendet } = await speichern(editGroup, panel, { kandidaten, vorAbsenden: switchGroup });
  assert.deepEqual(gesendet.map(({ pfad }) => pfad), ['/split-expenses/groups/2', '/split-expenses/groups/2/members']);
  assert.deepEqual(gesendet[1].daten, { user_id: 4, role: 'guest' });
});

test('#3740: a guest created from the member dialog joins the group of that dialog', async () => {
  const { panel } = formular({ formId: '#split-guest-form' });
  const values = panel.formDaten();
  panel.formDaten = () => ({ ...values, display_name: 'Sam' });
  const fromMemberDialog = async () => {
    const page = /** @type {{ __openModal: (opts: { onSave: (panel: unknown) => void }) => void }} */ (/** @type {unknown} */ (globalThis));
    const next = page.__openModal;
    let toGuest = () => {};
    page.__openModal = (opts) => opts.onSave({
      querySelector: (/** @type {string} */ sel) => sel === '#split-new-guest'
        ? { addEventListener: (/** @type {string} */ _type, /** @type {() => void} */ fn) => { toGuest = fn; } } : null,
    });
    try { await split.openMemberModal(); } finally { page.__openModal = next; }
    switchGroup();
    toGuest();
  };
  const { gesendet } = await speichern(fromMemberDialog, panel);
  assert.deepEqual(gesendet.map(({ pfad }) => pfad), ['/split-expenses/groups/2/guests']);
});

test('#3740: no dialog opens with stale members while the new group loads', async () => {
  const before = { ...split.state };
  Object.assign(split.state, {
    activeGroupId: 5, activityGroupId: 2, groups: [otherGroup],
    groupMembers: [{ id: 3, user_id: 3, display_name: 'Emma' }],
    meta: { currencies: ['EUR'], group_types: ['trip'] }, balances: { simplified_debts: [] },
  });
  setPermissions({ admin: false, modules: { budget: 'write' }, widgets: {}, capabilities: {} });
  const modal = /** @type {{__openModal?: (opts: {title: string}) => void}} */ (globalThis);
  /** @type {string[]} */
  const opened = [];
  modal.__openModal = (opts) => { opened.push(opts.title); };
  try {
    await editGroup();
    await split.openMemberModal();
    split.openGuestModal();
    split.openSettlementModal();
    split.openRecurringModal(null);
    split.openExpenseModal();
    assert.deepEqual(opened, []);
    // Loaded now, but the expense belongs to the group before: these are not its members.
    split.state.activityGroupId = 5;
    split.openExpenseModal({
      id: 7, group_id: 2, title: 'Hotel', amount: '12.00', currency: 'EUR', splits: [],
      expense_date: '2099-01-01', created_at: '2099-01-01T08:00:00Z',
    });
    assert.deepEqual(opened, []);
  } finally {
    clearPermissions();
    delete modal.__openModal;
    Object.assign(split.state, before);
  }
});

test('en-US keyboard commas reach the shared-expense API as exact decimal strings (#2170)', async () => {
  await unter('en-US', async () => {
    const { panel } = formular({ amount: '12,50', method: 'exact', teilnehmer: { 1: '6,20', 3: '6,30' } });
    const { gesendet, gemeldet } = await speichern(neueAusgabe, panel);
    assert.deepEqual(gemeldet, []);
    assert.equal(gesendet.length, 1);
    assert.equal(gesendet[0].daten.amount, '12.50');
    assert.deepEqual(gesendet[0].daten.splits, [{ user_id: 1, amount: '6.20' }, { user_id: 3, amount: '6.30' }]);
  });
});

test('Gegenprobe: ein gueltiger Betrag wird gesendet, in der Schreibweise des Servers', async () => {
  await unter('de', async () => {
    const { panel } = formular({ amount: '12,50' });
    const { gesendet, gemeldet } = await speichern(neueAusgabe, panel);
    assert.equal(gemeldet.length, 0);
    assert.equal(gesendet.length, 1, 'ohne diesen Positivfall misst der Nachbau nichts');
    assert.equal(gesendet[0].daten.amount, '12.50');
  });
  await unter('ko-KR', async () => {
    const { panel } = formular({ amount: '10000', currency: 'KRW' });
    const { gesendet } = await speichern(neueAusgabe, panel, { currency: 'KRW' });
    assert.equal(gesendet[0]?.daten.amount, '10000');
  });
});

test('P2b: Nachkommastellen, die die Waehrung nicht kennt, bleiben am Feld und gehen nicht an den Server', async () => {
  // ko-KR liest den Punkt als Dezimaltrenner: "10.000" ist die Zahl 10 und passt
  // als ZAHL ins Raster von KRW. Gesendet wird aber der Text.
  await unter('ko-KR', async () => {
    const { panel, felder } = formular({ amount: '10.000', currency: 'KRW' });
    const { gesendet, gemeldet } = await speichern(neueAusgabe, panel, { currency: 'KRW' });
    assert.deepEqual(gesendet, [], 'nichts geht an den Server');
    assert.equal(gemeldet.length, 1);
    assert.equal(gemeldet[0].input, felder['[name="amount"]']);
    assert.equal(gemeldet[0].text, 'common.amountPrecisionRequired{"currency":"KRW","step":"1"}');
  });
  // Unter de-DE dasselbe mit dem Komma.
  await unter('de-DE', async () => {
    const { panel } = formular({ amount: '10,000', currency: 'KRW' });
    const { gesendet, gemeldet } = await speichern(neueAusgabe, panel, { currency: 'KRW' });
    assert.deepEqual(gesendet, []);
    assert.match(gemeldet[0]?.text ?? '', /^common\.amountPrecisionRequired/);
  });
  // Auch bei einer Waehrung MIT Nachkommastellen: 12,500 EUR ist als Zahl 12,5.
  await unter('de-DE', async () => {
    const { panel } = formular({ amount: '12,500', currency: 'EUR' });
    const { gesendet, gemeldet } = await speichern(neueAusgabe, panel);
    assert.deepEqual(gesendet, []);
    // Die kleinste Einheit in der Schreibweise der Region (Critique R23): unter
    // de "0,01" wie der Platzhalter "0,00", nicht "0.01".
    assert.match(gemeldet[0]?.text ?? '', /^common\.amountPrecisionRequired\{"currency":"EUR","step":"0,01"\}/);
  });
});

test('P2b: die Genau-Betraege einer Aufteilung laufen durch dieselbe Pruefung', async () => {
  await unter('ko-KR', async () => {
    const { panel, felder } = formular({ amount: '20', currency: 'KRW', method: 'exact', teilnehmer: { 1: '10.000', 3: '10' } });
    const { gesendet, gemeldet } = await speichern(neueAusgabe, panel, { currency: 'KRW' });
    assert.deepEqual(gesendet, []);
    assert.equal(gemeldet[0]?.input, felder['[name="split_value_1"]']);
  });
});

test('P2b: eine Zahlung prueft den Betrag ebenfalls vor dem Senden', async () => {
  const zahlung = (amount) => formular({ amount, currency: 'KRW', formId: '#split-settlement-form' });
  await unter('ko-KR', async () => {
    const gut = await speichern(split.openSettlementModal, zahlung('10000').panel, { currency: 'KRW' });
    assert.equal(gut.gesendet[0]?.daten.amount, '10000', 'Positivfall');
    for (const [eingabe, grund] of [
      ['10.000', /^common\.amountPrecisionRequired/],
      ['10,000', /^common\.amountGrouped/],
      ['0', /^common\.amountNotPositive/],
      ['-5', /^common\.amountNotPositive/],
    ]) {
      const { gesendet, gemeldet } = await speichern(split.openSettlementModal, zahlung(eingabe).panel, { currency: 'KRW' });
      assert.deepEqual(gesendet, [], `"${eingabe}" geht nicht an den Server`);
      assert.match(gemeldet[0]?.text ?? '', grund, `"${eingabe}"`);
    }
  });
});

/** Der Grund unter dem Betrag, nachdem das Feld verlassen wurde. */
function grundNach(eingabe, currency = 'KRW') {
  const { panel, felder } = formular({ amount: eingabe, currency });
  const gueltig = split.validateSplitForm(/** @type {any} */ (panel), { reveal: true });
  const grund = felder['#split-amount-reason'];
  return { gueltig, gesperrt: felder['#split-save-expense'].disabled, text: grund.hidden ? '' : grund.textContent, felder, panel };
}

test('P2c / R24: 0, negativ und gruppiert halten das Absenden auf MIT Grund - der Primaerknopf bleibt bedienbar', () => {
  unter('ko-KR', () => {
    const ok = grundNach('10000');
    assert.equal(ok.gueltig, true);
    assert.notEqual(ok.gesperrt, true);
    assert.equal(ok.text, '', 'ein gueltiger Betrag traegt keinen Grund');

    for (const [eingabe, grund] of [
      ['0', /^common\.amountNotPositive$/],
      ['-5', /^common\.amountNotPositive$/],
      ['10,000', /^common\.amountGrouped\{"example":"1250"\}$/],
      ['abc', /^common\.amountInvalid\{"example":"1250"\}$/],
    ]) {
      const r = grundNach(eingabe);
      assert.equal(r.gueltig, false, `"${eingabe}" haelt auf`);
      assert.notEqual(r.gesperrt, true, `"${eingabe}" sperrt den Knopf nicht (R24, D4)`);
      assert.match(r.text, grund, `"${eingabe}" nennt den Grund`);
      assert.equal(r.felder['[name="amount"]'].getAttribute('aria-invalid'), 'true');
    }
  });
  // Die uebliche deutsche Schreibweise fuer zehntausend. Das Beispiel folgt
  // Region und Waehrung.
  unter('de-DE', () => {
    assert.match(grundNach('10.000', 'EUR').text, /^common\.amountGrouped\{"example":"1250,00"\}$/);
  });
});

test('P2c: der Grund erscheint erst nach dem Verlassen des Feldes und geht beim Korrigieren', () => {
  unter('ko-KR', () => {
    const { panel, felder } = formular({ amount: '0', currency: 'KRW' });
    const grund = felder['#split-amount-reason'];
    // Beim Tippen: "0" ist der Anfang von "0.5" - gesperrt, aber noch still.
    assert.equal(split.validateSplitForm(/** @type {any} */ (panel)), false);
    assert.notEqual(felder['#split-save-expense'].disabled, true, 'der Primaerknopf bleibt bedienbar (R24, D4)');
    assert.equal(grund.hidden, true, 'waehrend des Tippens kein Fehlertext');
    split.validateSplitForm(/** @type {any} */ (panel), { reveal: true });
    assert.equal(grund.hidden, false);
    // Steht er einmal da, folgt er der Eingabe ...
    felder['[name="amount"]'].value = '10,000';
    split.validateSplitForm(/** @type {any} */ (panel));
    assert.match(grund.textContent, /^common\.amountGrouped/);
    // ... und verschwindet mit dem Fehler.
    felder['[name="amount"]'].value = '10000';
    split.validateSplitForm(/** @type {any} */ (panel));
    assert.equal(grund.hidden, true);
    assert.equal(felder['[name="amount"]'].getAttribute('aria-invalid'), 'false');
  });
});

test('P2c / R24: das Absenden nennt den Grund unter dem Betrag, das Verlassen des Feldes ebenso', async () => {
  await unter('ko-KR', async () => {
    const { panel, felder } = formular({ amount: '10,000', currency: 'KRW' });
    const { gesendet, gemeldet } = await speichern(neueAusgabe, panel, { currency: 'KRW' });
    assert.deepEqual(gesendet, [], 'nichts geht an den Server');
    assert.equal(felder['#split-amount-reason'].hidden, false, 'der Tipp auf den Primaerknopf zeigt den Grund');
    assert.match(felder['#split-amount-reason'].textContent, /^common\.amountGrouped/);
    assert.equal(gemeldet.length, 0, 'kein zweiter Satz am selben Feld');
  });
  await unter('ko-KR', async () => {
    const { panel, felder } = formular({ amount: '10000', currency: 'KRW' });
    await speichern(neueAusgabe, panel, { currency: 'KRW' });
    felder['[name="amount"]'].value = '10,000';
    await felder['[name="amount"]'].feuere('change');
    assert.equal(felder['#split-amount-reason'].hidden, false);
    assert.match(felder['#split-amount-reason'].textContent, /^common\.amountGrouped/);
  });
});

test('P2c: das Markup traegt den Platz fuer den Grund', async () => {
  const { optionen } = await speichern(neueAusgabe, formular().panel);
  assert.match(mountedMarkup(optionen), /<input[^>]*name="amount"[^>]*aria-describedby="split-amount-reason"/);
  assert.match(mountedMarkup(optionen), /<p class="form-hint form-hint--danger" id="split-amount-reason" role="status" hidden><\/p>/);
});

test('P2d: die laufende Summe folgt Region und Waehrung', () => {
  const summe = (locale, opts) => unter(locale, () => {
    const { panel, felder } = formular(opts);
    split.validateSplitForm(/** @type {any} */ (panel));
    return felder['#split-method-hint'].textContent;
  });
  const total = (text) => JSON.parse(text.slice(text.indexOf('splitExpenses.splitCurrentTotal') + 'splitExpenses.splitCurrentTotal'.length)).total;

  // Genau-Betraege sind Geld in der Waehrung der Ausgabe.
  assert.equal(total(summe('de-DE', { amount: '100', method: 'exact', teilnehmer: { 1: '33', 3: '0,5' } })), '33,50 €');
  assert.equal(total(summe('ko-KR', { amount: '10000', currency: 'KRW', method: 'exact', teilnehmer: { 1: '3300', 3: '' } })), '₩3,300');
  // Prozente sind Prozente.
  assert.equal(total(summe('de-DE', { amount: '100', method: 'percentage', teilnehmer: { 1: '33', 3: '0,5' } })), '33,5 %');
  assert.equal(total(summe('en-US', { amount: '100', method: 'percentage', teilnehmer: { 1: '33', 3: '' } })), '33%');
});

test('P2d: die Summe der Standard-Aufteilung einer Gruppe ebenfalls', () => {
  unter('de-DE', () => {
    const hint = knoten();
    const zeilen = [knoten({ value: '33' }), knoten({ value: '0,5' })];
    const panel = {
      querySelector: (sel) => ({
        '[name="default_split_method"]': knoten({ value: 'percentage' }),
        '#split-default-hint': hint,
        '#split-save-group': knoten(),
      })[sel] ?? null,
      querySelectorAll: (sel) => (sel === '.split-default-value' ? zeilen : []),
    };
    split.updateGroupDefaults(/** @type {any} */ (panel));
    assert.equal(hint.textContent, 'splitExpenses.defaultSplitInvalid splitExpenses.splitCurrentTotal{"total":"33,5 %"}');
  });
});

test('Server-Fakten zu Genau-Anteilen: 0 und negativ lehnt er ab', async () => {
  // Daran haengt die Client-Regel darunter: sie darf nie nachsichtiger sein als
  // der Server. Ueber die Routen haelt das test:split-expenses-routes.
  const { buildSplits } = await import('../server/services/split-expenses.js');
  const genau = (a, b) => buildSplits({
    method: 'exact', amountMinor: 1000, currency: 'EUR', participants: [1, 3],
    splits: [{ user_id: 1, amount: a }, { user_id: 3, amount: b }],
  });
  assert.throws(() => genau('0', '10'), /split amount must be greater than zero/);
  assert.throws(() => genau('-5', '15'), /split amount must be greater than zero/);
  assert.deepEqual(genau('4', '6').map((r) => r.amount_minor), [400, 600]);
});

test('Genau-Anteile: negativ, 0 und leer bleiben am Feld, auch wenn die Summe stimmt', async () => {
  await unter('en-US', async () => {
    const gut = formular({ amount: '10', method: 'exact', teilnehmer: { 1: '4', 3: '6' } });
    const ok = await speichern(neueAusgabe, gut.panel);
    assert.equal(ok.gesendet.length, 1, 'Positivfall');
    assert.deepEqual(ok.gesendet[0].daten.splits, [{ user_id: 1, amount: '4' }, { user_id: 3, amount: '6' }]);

    for (const [a, b] of [['-5', '15'], ['0', '10'], ['', '10']]) {
      const { panel, felder } = formular({ amount: '10', method: 'exact', teilnehmer: { 1: a, 3: b } });
      const { gesendet, gemeldet } = await speichern(neueAusgabe, panel);
      assert.deepEqual(gesendet, [], `Anteil "${a}" geht nicht an den Server`);
      assert.equal(gemeldet[0]?.input, felder['[name="split_value_1"]'], `Anteil "${a}" am Feld`);
      assert.equal(gemeldet[0]?.text, 'common.amountNotPositive');
    }
  });
});

// Phase 4, Geteilte Ausgaben PR 3: loest den Text-Leser aus test-money-utils
// ab ("jeder Speicherweg verlangt einen Betrag", `required: true` an jedem
// Aufruf von rejectSplitAmount). `required` des Browsers nimmt ein Feld aus
// Leerzeichen an; der Speicherweg haelt es auf. Bei Ausgabe und Serie greift
// schon reportSplitProblem (keine Zahl > 0), bei der Zahlung und an einem
// Genau-Anteil, dessen Summe sonst aufgeht, erst `required` des Speicherwegs.
test('Jeder Speicherweg verlangt einen Betrag: leer oder nur Leerzeichen geht nicht an den Server', async () => {
  const serie = () => split.openRecurringModal(null);
  /** @type {[string, () => unknown, string][]} */
  const wege = [
    ['Ausgabe', neueAusgabe, '#split-expense-form'],
    ['Serie', serie, '#split-recurring-form'],
    ['Zahlung', split.openSettlementModal, '#split-settlement-form'],
  ];
  await unter('de', async () => {
    for (const [name, oeffnen, formId] of wege) {
      const gut = await speichern(oeffnen, formular({ amount: '12,50', formId }).panel);
      assert.deepEqual(gut.gemeldet, [], `${name}: Positivfall ohne Meldung`);
      for (const eingabe of ['', '   ']) {
        const { panel, felder } = formular({ amount: eingabe, formId });
        const { gesendet, gemeldet } = await speichern(oeffnen, panel);
        assert.deepEqual(gesendet, [], `${name}: "${eingabe}" geht nicht an den Server`);
        assert.equal(gemeldet.length, 1, `${name}: "${eingabe}" nennt einen Grund`);
        if (name === 'Zahlung') {
          assert.equal(gemeldet[0].input, felder['[name="amount"]'], `Zahlung: "${eingabe}" am Betrag`);
          assert.equal(gemeldet[0].text, 'common.amountNotPositive');
        }
      }
    }
    for (const [name, oeffnen, formId] of wege.slice(0, 2)) {
      for (const eingabe of ['', '  ']) {
        const { panel, felder } = formular({ amount: '10', method: 'exact', teilnehmer: { 1: eingabe, 3: '10' }, formId });
        const { gesendet, gemeldet } = await speichern(oeffnen, panel);
        assert.deepEqual(gesendet, [], `${name}: Anteil "${eingabe}" geht nicht an den Server`);
        assert.equal(gemeldet[0]?.input, /** @type {Record<string, unknown>} */ (felder)['[name="split_value_1"]'], `${name}: Anteil "${eingabe}" am Feld`);
        assert.equal(gemeldet[0]?.text, 'common.amountNotPositive');
      }
    }
  });
});

test('Bestandsschutz endet am Waehrungswechsel: 12.50 EUR, auf JPY umgestellt, bleibt am Feld', async () => {
  const bestand = (currency) => ({
    id: 5, title: 'Abendessen', amount: '12.50', currency, payer_id: 1, split_method: 'equal',
    splits: [{ user_id: 1, amount_minor: 625 }, { user_id: 3, amount_minor: 625 }], attachments: [],
  });
  await unter('en-US', async () => {
    // Unveraenderte Waehrung: der Altbetrag neben dem Raster bleibt speicherbar.
    const alt = await speichern(() => split.openExpenseModal(/** @type {any} */ (bestand('JPY'))), formular({ amount: '12.50', currency: 'JPY' }).panel, { currency: 'JPY' });
    assert.equal(alt.gesendet[0]?.daten.amount, '12.50', 'Positivfall');

    const { panel, felder } = formular({ amount: '12.50', currency: 'JPY' });
    const { gesendet, gemeldet } = await speichern(() => split.openExpenseModal(/** @type {any} */ (bestand('EUR'))), panel);
    assert.deepEqual(gesendet, []);
    assert.equal(gemeldet[0]?.input, felder['[name="amount"]']);
    assert.match(gemeldet[0]?.text ?? '', /^common\.amountPrecisionRequired\{"currency":"JPY"/);
  });
});

/**
 * Oeffnet einen Dialog und liefert sein Markup. `dabei` laeuft, solange der
 * Zustand der Seite steht - fuer Lauscher, die ihn beim Feuern lesen.
 */
async function geoeffnet(oeffnen, { currency = 'EUR', debts = [], panel = null, dabei = null } = {}) {
  const vorherState = { ...split.state };
  Object.assign(split.state, {
    activeGroupId: 2, activityGroupId: 2, groups: [{ id: 2, name: 'Reise', default_currency: currency }],
    groupMembers: [{ id: 1, display_name: 'Alex' }, { id: 3, display_name: 'Emma' }],
    balances: { simplified_debts: debts }, user: { id: 1 },
    meta: { currencies: ['EUR', 'KRW', 'JPY'], default_currency: currency },
  });
  let optionen = null;
  globalThis.__openModal = (opts) => { optionen = opts; };
  setPermissions({ admin: false, modules: { budget: 'write' }, widgets: {}, capabilities: {} });
  try {
    oeffnen();
    assert.ok(optionen, 'der Dialog geht auf');
    if (panel) optionen.onSave(panel);
    if (dabei) await dabei();
  } finally {
    clearPermissions();
    delete globalThis.__openModal;
    Object.assign(split.state, vorherState);
  }
  return mountedMarkup(optionen);
}

/** Der vorbelegte Wert eines Feldes im Markup. */
function vorbelegt(content, name) {
  // fake-dom schreibt ein leeres Attribut nackt (` value`).
  const treffer = content.match(new RegExp(`<input[^>]*name="${name}"[^>]*\\svalue(?:="([^"]*)")?[\\s>]`));
  assert.ok(treffer, `Feld ${name} steht im Markup`);
  return treffer[1] ?? '';
}

const bestandsAusgabe = (extra = {}) => ({
  id: 5, title: 'Abendessen', amount: '12.50', amount_minor: 1250, currency: 'EUR', payer_id: 1, split_method: 'equal',
  splits: [
    { user_id: 1, amount: '6.25', amount_minor: 625, currency: 'EUR' },
    { user_id: 3, amount: '6.25', amount_minor: 625, currency: 'EUR' },
  ],
  attachments: [], ...extra,
});

test('Bearbeiten belegt den Betrag in der Schreibweise der Region vor, nicht in der des Servers', async () => {
  // Der Server liefert "12.50". Das Feld daneben zeigt als Platzhalter "0,00" -
  // und stand trotzdem mit Punkt da.
  await unter('de', async () => {
    const content = await geoeffnet(() => split.openExpenseModal(/** @type {any} */ (bestandsAusgabe())));
    assert.match(content, /<input[^>]*name="amount"[^>]*placeholder="0,00"/, 'der Platzhalter macht die Schreibweise vor');
    assert.equal(vorbelegt(content, 'amount'), '12,50');
  });
  await unter('en-US', async () => {
    assert.equal(vorbelegt(await geoeffnet(() => split.openExpenseModal(/** @type {any} */ (bestandsAusgabe()))), 'amount'), '12.50');
  });
  await unter('fa', async () => {
    assert.equal(vorbelegt(await geoeffnet(() => split.openExpenseModal(/** @type {any} */ (bestandsAusgabe()))), 'amount'), '۱۲٫۵۰',
      'bis in die Ziffern, wie der Platzhalter');
  });
  await unter('de', async () => {
    const yen = bestandsAusgabe({ amount: '1300', amount_minor: 1300, currency: 'JPY' });
    assert.equal(vorbelegt(await geoeffnet(() => split.openExpenseModal(/** @type {any} */ (yen)), { currency: 'JPY' }), 'amount'), '1300');
  });
});

test('Hin- und Rueckweg: der vorbelegte Betrag geht unveraendert wieder an den Server', async () => {
  for (const locale of ['de', 'en-US', 'fa', 'fr']) {
    await unter(locale, async () => {
      const ausgabe = bestandsAusgabe();
      const feld = vorbelegt(await geoeffnet(() => split.openExpenseModal(/** @type {any} */ (ausgabe))), 'amount');
      // Genau dieser Text steht im Feld, wenn nur der Titel geaendert wird.
      const { gesendet, gemeldet } = await speichern(() => split.openExpenseModal(/** @type {any} */ (ausgabe)), formular({ amount: feld }).panel);
      assert.deepEqual(gemeldet, [], `${locale}: "${feld}" wird nicht abgewiesen`);
      assert.equal(gesendet[0]?.pfad, '/split-expenses/expenses/5');
      assert.equal(gesendet[0]?.daten.amount, '12.50', `${locale}: "${feld}"`);
    });
  }
});

test('Die Uebergabe aus dem Budget belegt den Betrag ebenfalls in der Schreibweise der Region vor', async () => {
  // budget.js reicht eine ZAHL herueber (12.5), keinen Text. Sie stand als "12.5"
  // im Feld - ohne die Stellen der Waehrung und mit dem falschen Trenner.
  await unter('de', async () => {
    const content = await geoeffnet(() => split.openExpenseModal(null, { title: 'Abendessen', amount: 12.5, currency: 'EUR' }));
    assert.equal(vorbelegt(content, 'amount'), '12,50');
  });
  // Ohne Vorbelegung bleibt das Feld leer und zeigt keine formatierte Null.
  await unter('de', async () => {
    assert.equal(vorbelegt(await geoeffnet(() => split.openExpenseModal(null)), 'amount'), '');
  });
});

test('Bearbeiten belegt auch die Genau-Betraege und Prozente in der Schreibweise der Region vor', async () => {
  await unter('de', async () => {
    const genau = await geoeffnet(() => split.openExpenseModal(/** @type {any} */ (bestandsAusgabe({ split_method: 'exact' }))));
    assert.equal(vorbelegt(genau, 'split_value_1'), '6,25');
    assert.equal(vorbelegt(genau, 'split_value_3'), '6,25');

    const drittel = bestandsAusgabe({
      amount: '10.00', amount_minor: 1000, split_method: 'percentage',
      splits: [
        { user_id: 1, amount: '3.33', amount_minor: 333, currency: 'EUR' },
        { user_id: 3, amount: '6.67', amount_minor: 667, currency: 'EUR' },
      ],
    });
    const prozent = await geoeffnet(() => split.openExpenseModal(/** @type {any} */ (drittel)));
    assert.equal(vorbelegt(prozent, 'split_value_1'), '33,3');
    assert.equal(vorbelegt(prozent, 'split_value_3'), '66,7');
    // Und die Formularpruefung liest sie wieder: die Summe ist 100.
    const { panel, felder } = formular({ amount: '10,00', method: 'percentage', teilnehmer: { 1: '33,3', 3: '66,7' } });
    assert.equal(split.validateSplitForm(/** @type {any} */ (panel)), true);
    assert.equal(felder['#split-save-expense'].disabled, false);
  });
});

test('Eine Zahlung belegt die offene Schuld in der Schreibweise der Region vor und zieht sie beim Zahlerwechsel nach', async () => {
  const debts = [
    { from_user_id: 1, to_user_id: 3, amount: '12.50', amount_minor: 1250, currency: 'EUR' },
    { from_user_id: 3, to_user_id: 1, amount: '7.00', amount_minor: 700, currency: 'EUR' },
  ];
  await unter('de', async () => {
    const { panel, felder } = formular({ amount: '12,50', formId: '#split-settlement-form' });
    const content = await geoeffnet(split.openSettlementModal, {
      debts, panel,
      dabei: async () => {
        // Der Betrag ist noch der vorbelegte, also unberuehrt: der Zahlerwechsel
        // uebernimmt die Schuld des neuen Zahlers.
        felder['[name="payer_id"]'].value = '3';
        await felder['[name="payer_id"]'].feuere('change');
      },
    });
    assert.equal(vorbelegt(content, 'amount'), '12,50');
    assert.equal(felder['[name="amount"]'].value, '7,00');
    assert.equal(felder['[name="payee_id"]'].value, '1');
  });
});

test('Hin- und Rueckweg am Rand des Zahlenraums: unveraendert speichern zieht keinen Cent ab', async () => {
  // 90071992547409.91 EUR sind 9007199254740991 Cent, der groesste Betrag, den der
  // Server annimmt. Als Gleitkomma ist das 90071992547409.9.
  const gross = bestandsAusgabe({ amount: '90071992547409.91', amount_minor: 9007199254740991 });
  for (const locale of ['de', 'en-US', 'fa']) {
    await unter(locale, async () => {
      const feld = vorbelegt(await geoeffnet(() => split.openExpenseModal(/** @type {any} */ (gross))), 'amount');
      const { gesendet, gemeldet } = await speichern(() => split.openExpenseModal(/** @type {any} */ (gross)), formular({ amount: feld }).panel);
      assert.deepEqual(gemeldet, [], `${locale}: "${feld}"`);
      assert.equal(gesendet[0]?.daten.amount, '90071992547409.91', `${locale}: "${feld}"`);
    });
  }
});

// --- #1997: eine spaete Erfolgsantwort schliesst nur ihren EIGENEN Dialog -----

// Kommt die Antwort erst, nachdem der Nutzer den Dialog geschlossen und einen
// anderen geoeffnet hat, darf das force-Schliessen nur den eigenen treffen. Ob
// der Slot noch denselben Dialog haelt, entscheidet closeModal({ context }) in
// components/modal/ (am echten Modul gemessen in test-modal-dead-time.js);
// hier zaehlt die Verdrahtung: jeder Speicherweg der Seite reicht den Kontext
// von VOR der Anfrage hinein, und den Fokus traegt er nur zurueck, wenn es sein
// Dialog war, der zuging. Gefahren wird je Weg der echte submit-Lauscher; die
// schreibende Anfrage wechselt den Kontext.
test('#1997: Erfolg nach Dialogwechsel - jeder Speicherweg schliesst nur mit dem Kontext von VOR der Anfrage', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  const WEGE = [
    ['Gruppe anlegen', () => split.openGroupModal(null), '#split-group-form'],
    ['Ausgabe anlegen', neueAusgabe, '#split-expense-form', { amount: '12,50' }],
    ['Zahlung erfassen', split.openSettlementModal, '#split-settlement-form', { amount: '12,50' }],
    ['Mitglied hinzufuegen', split.openMemberModal, '#split-member-form'],
    ['Gast anlegen', split.openGuestModal, '#split-guest-form'],
  ];
  for (const [name, oeffnen, formId, felder = {}] of WEGE) {
    for (const eigenerOffen of [true, false]) {
      let kontext = 'eigener-dialog';
      const geschlossen = [];
      let fokus = 0;
      globalThis.__modalContextId = () => kontext;
      globalThis.__isOwnModalOpen = (ctx) => eigenerOffen && ctx === 'eigener-dialog';
      globalThis.__closeModal = (opts) => { geschlossen.push(opts ?? {}); return true; };
      globalThis.__refocusAfterRender = () => { fokus += 1; };
      // Der Seitentraeger, in den nach dem Speichern gezeichnet wird: jede
      // Stelle ein leerer Knoten, damit das Neuzeichnen bis zum Fokus durchlaeuft.
      const leer = {
        hidden: false, removeAttribute() {}, setAttribute() {}, ownerDocument: litDocument, replaceChildren() {}, insertAdjacentHTML() {},
        querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
      };
      split.setContainerForTest(/** @type {any} */ ({ querySelector: () => leer, querySelectorAll: () => [], isConnected: true }));
      // Das Neuzeichnen sucht den FAB im Dokument und baut Leerzustaende als Knoten.
      const miniDomAbraeumen = installMiniDom();
      try {
        const { gesendet } = await speichern(oeffnen, formular({ formId, ...felder }).panel, {
          beimSchreiben: () => { if (!eigenerOffen) kontext = 'ein-anderer-dialog'; },
        });
        const label = `${name}${eigenerOffen ? '' : ', inzwischen ein anderer Dialog offen'}`;
        assert.equal(gesendet.length, 1, `${label}: der Weg schreibt (${JSON.stringify(gesendet)})`);
        assert.equal(geschlossen.length, 1, `${label}: genau ein Schliessen (${JSON.stringify(geschlossen)})`);
        assert.equal(geschlossen[0].force, true, `${label}: force wie bisher`);
        assert.equal(geschlossen[0].context, 'eigener-dialog',
          `${label}: geschlossen wird ohne den Kontext von vor der Anfrage - die spaete Antwort traefe den Dialog, der jetzt offen ist`);
        assert.equal(fokus, eigenerOffen ? 1 : 0,
          `${label}: den Fokus traegt nur zurueck, wessen Dialog eben zuging - sonst gehoert er dem anderen Dialog`);
      } finally {
        miniDomAbraeumen();
        split.setContainerForTest(/** @type {any} */ (null));
        delete globalThis.__modalContextId;
        delete globalThis.__isOwnModalOpen;
        delete globalThis.__closeModal;
        delete globalThis.__refocusAfterRender;
      }
    }
  }
});

/**
 * Exakte Anteile einer umgerechneten Ausgabe (Codex P2 an #2841): bleiben Betrag
 * und Waehrung beim Bearbeiten unveraendert, schickt der Dialog die gespeicherte
 * Umrechnung zurueck (keptConversion), und der Server rechnet die Anteile gegen
 * `converted_amount` in `converted_currency` (buildSplits). Die Pruefung des
 * Dialogs muss dieselbe Summe verlangen, sonst bestehen 6 + 4 bei
 * "10 USD -> 9 EUR" hier und scheitern dort mit 400. Aendert der Nutzer Betrag
 * oder Waehrung, faellt die Umrechnung weg, und es gilt wieder die Eingabe -
 * beim Tippen, nicht erst beim naechsten Oeffnen.
 */
// Die Helfer oben sind fuer die neue Ausgabe getypt; hier geht eine gespeicherte hinein.
const offen = /** @type {any} */ (split.openExpenseModal);
const oeffneMit = /** @type {any} */ (geoeffnet);
const formularAny = /** @type {(o: any) => any} */ (formular);
const umgerechnet = () => ({
  id: 7, title: 'Taxi', amount: '10.00', amount_minor: 1000, currency: 'USD',
  converted_amount: '9.00', converted_amount_minor: 900, converted_currency: 'EUR',
  exchange_snapshot: '{"rate":"0.9"}', payer_id: 1, split_method: 'exact',
  splits: [
    { user_id: 1, amount: '5.40', amount_minor: 540, currency: 'EUR' },
    { user_id: 3, amount: '3.60', amount_minor: 360, currency: 'EUR' },
  ],
  attachments: [],
});

test('Umgerechnete Ausgabe: exakte Anteile gelten in der umgerechneten Waehrung, wie beim Server', async () => {
  await unter('de', async () => {
    // Vorbelegt werden die gespeicherten Anteile - sie liegen in EUR.
    const content = await oeffneMit(() => offen(umgerechnet()), { currency: 'USD' });
    assert.equal(vorbelegt(content, 'split_value_1'), '5,40');
    assert.equal(vorbelegt(content, 'split_value_3'), '3,60');

    // Die Pruefung: 9 EUR gehen auf, 10 (der eingegebene Betrag) nicht.
    for (const [a, b, gueltig] of /** @type {Array<[string, string, boolean]>} */ ([['5,40', '3,60', true], ['6,00', '4,00', false]])) {
      const { panel, felder } = formularAny({ amount: '10,00', currency: 'USD', method: 'exact', teilnehmer: { 1: a, 3: b } });
      let ergebnis = null;
      await oeffneMit(() => offen(umgerechnet()), { currency: 'USD', panel, dabei: () => { ergebnis = split.validateSplitForm(panel); } });
      assert.equal(ergebnis, gueltig, `${a} + ${b}`);
      const hinweis = felder['#split-method-hint'].textContent;
      assert.match(hinweis, /splitExpenses\.exactSharesConverted\{"currency":"EUR","amount":"10,00\s?\$"\}/, 'der Hinweis nennt die Waehrung der Anteile');
      assert.match(hinweis, /splitCurrentTotal\{"total":"[^"]*€"\}/, 'die laufende Summe steht in EUR');
      assert.equal(felder['[name="split_value_1"]'].placeholder, '0,00');
    }

    // Absenden: was aufgeht, geht mit der Umrechnung an den Server; was nur
    // den eingegebenen Betrag trifft, bleibt am Feld.
    const gut = await speichern(() => offen(umgerechnet()),
      formularAny({ amount: '10,00', currency: 'USD', method: 'exact', teilnehmer: { 1: '5,40', 3: '3,60' } }).panel, { currency: 'USD' });
    assert.equal(gut.gesendet.length, 1, 'Positivfall');
    assert.equal(gut.gesendet[0].daten.converted_amount, '9.00');
    assert.equal(gut.gesendet[0].daten.converted_currency, 'EUR');
    assert.deepEqual(gut.gesendet[0].daten.splits, [{ user_id: 1, amount: '5.40' }, { user_id: 3, amount: '3.60' }]);
    const falsch = await speichern(() => offen(umgerechnet()),
      formularAny({ amount: '10,00', currency: 'USD', method: 'exact', teilnehmer: { 1: '6,00', 3: '4,00' } }).panel, { currency: 'USD' });
    assert.deepEqual(falsch.gesendet, [], '6 + 4 geht nicht an den Server');
  });
});

test('Umgerechnete Ausgabe: ein geaenderter Betrag oder eine andere Waehrung schaltet beim Tippen auf die Eingabe um', async () => {
  await unter('de', async () => {
    const { panel, felder } = formularAny({ amount: '10,00', currency: 'USD', method: 'exact', teilnehmer: { 1: '6,00', 3: '4,00' } });
    /** @type {any[]} */
    const schritte = [];
    await oeffneMit(() => offen(umgerechnet()), {
      currency: 'USD', panel,
      dabei: async () => {
        schritte.push(split.validateSplitForm(panel));
        // Waehrung gewechselt: die Umrechnung faellt weg, 10 EUR gelten.
        felder['[name="currency"]'].value = 'EUR';
        await felder['[name="currency"]'].feuere('change');
        schritte.push(felder['#split-method-hint'].textContent, split.validateSplitForm(panel));
        // Zurueck auf USD: die gespeicherte Umrechnung gilt wieder.
        felder['[name="currency"]'].value = 'USD';
        await felder['[name="currency"]'].feuere('change');
        schritte.push(felder['#split-method-hint'].textContent);
        // Betrag geaendert (Eingabe-Ereignis): 10,50 gilt, nicht 9.
        felder['[name="amount"]'].value = '10,50';
        felder['[name="split_value_1"]'].value = '6,50';
        await panel.feuere('input');
        schritte.push(felder['#split-method-hint'].textContent, split.validateSplitForm(panel));
      },
    });
    assert.equal(schritte[0], false, '6 + 4 gegen 9 EUR');
    assert.doesNotMatch(schritte[1], /exactSharesConverted/, 'EUR statt USD: ohne Umrechnung kein Hinweis');
    assert.equal(schritte[2], true, 'EUR statt USD: 6 + 4 gegen 10 EUR');
    assert.match(schritte[3], /exactSharesConverted/, 'wieder USD: die Umrechnung gilt');
    assert.doesNotMatch(schritte[4], /exactSharesConverted/, '10,50 USD: der Hinweis geht beim Tippen');
    assert.equal(schritte[5], true, '10,50 USD: 6,50 + 4 gegen die Eingabe');
  });
});

// Die Feldpruefung der Anteile laeuft in der Genauigkeit von converted_currency,
// nicht von currency: 1500 JPY -> 9,00 EUR, Anteile 4,50 + 4,50 sind gueltige
// EUR-Betraege, unter JPY (keine Nachkommastellen) waeren sie abgewiesen.
test('Umgerechnete Ausgabe: die Anteile pruefen die Nachkommastellen der umgerechneten Waehrung', async () => {
  const yen = () => ({
    ...umgerechnet(), amount: '1500', amount_minor: 1500, currency: 'JPY',
    splits: [
      { user_id: 1, amount: '4.50', amount_minor: 450, currency: 'EUR' },
      { user_id: 3, amount: '4.50', amount_minor: 450, currency: 'EUR' },
    ],
  });
  await unter('de', async () => {
    const { gesendet, gemeldet } = await speichern(() => offen(yen()),
      formularAny({ amount: '1500', currency: 'JPY', method: 'exact', teilnehmer: { 1: '4,50', 3: '4,50' } }).panel, { currency: 'JPY' });
    assert.deepEqual(gemeldet, [], 'kein Anteil am Feld abgewiesen');
    assert.equal(gesendet.length, 1, 'die Ausgabe geht an den Server');
    assert.deepEqual(gesendet[0].daten.splits, [{ user_id: 1, amount: '4.50' }, { user_id: 3, amount: '4.50' }]);
    assert.equal(gesendet[0].daten.converted_currency, 'EUR');
    // Gegenprobe: ohne Umrechnung (neue Ausgabe in JPY) gilt das Raster von JPY.
    const neu = await speichern(() => offen(null),
      formularAny({ amount: '9', currency: 'JPY', method: 'exact', teilnehmer: { 1: '4,50', 3: '4,50' } }).panel, { currency: 'JPY' });
    assert.deepEqual(neu.gesendet, []);
    assert.match(neu.gemeldet[0]?.text ?? '', /^common\.amountPrecisionRequired\{"currency":"JPY"/);
  });
});

// COP, HUF, IDR und IRR zeigt der CLDR ohne Nachkommastellen, der Server
// speichert sie mit zwei (CURRENCY_MINOR_UNITS in server/services/split-expenses.js).
// Eine Umrechnung nach HUF traegt deshalb Nachkommastellen ("3581.47"), und
// exakte Anteile muessen sie treffen koennen - mit der Genauigkeit, die der
// Server fuehrt, abgelesen am Dezimaltext `converted_amount`, nicht am CLDR.
test('Umgerechnete Ausgabe nach HUF: exakte Anteile pruefen die Stellen des Servers, nicht die des CLDR', async () => {
  const forint = () => ({
    ...umgerechnet(), converted_amount: '3581.47', converted_amount_minor: 358147, converted_currency: 'HUF',
    splits: [
      { user_id: 1, amount: '1790.74', amount_minor: 179074, currency: 'HUF' },
      { user_id: 3, amount: '1790.73', amount_minor: 179073, currency: 'HUF' },
    ],
  });
  await unter('de', async () => {
    const { gesendet, gemeldet } = await speichern(() => offen(forint()),
      formularAny({ amount: '10,00', currency: 'USD', method: 'exact', teilnehmer: { 1: '1790,74', 3: '1790,73' } }).panel, { currency: 'USD' });
    assert.deepEqual(gemeldet.map((m) => m.text), [], 'kein Anteil am Feld abgewiesen');
    assert.equal(gesendet.length, 1, 'die Ausgabe geht an den Server');
    assert.deepEqual(gesendet[0].daten.splits, [{ user_id: 1, amount: '1790.74' }, { user_id: 3, amount: '1790.73' }]);
    assert.equal(gesendet[0].daten.converted_amount, '3581.47');
    assert.equal(gesendet[0].daten.converted_currency, 'HUF');

    // Platzhalter aus derselben Quelle: zwei Stellen, nicht "0".
    const { panel, felder } = formularAny({ amount: '10,00', currency: 'USD', method: 'exact', teilnehmer: { 1: '1790,74', 3: '1790,73' } });
    await oeffneMit(() => offen(forint()), { currency: 'USD', panel, dabei: () => split.validateSplitForm(panel) });
    assert.equal(felder['[name="split_value_1"]'].placeholder, '0,00');
    // Die laufende Summe mit denselben Stellen: "3.581,47 HUF", nicht "3.581 HUF".
    const summe = (/** @type {string} */ text) => JSON.parse(text.slice(text.indexOf('splitExpenses.splitCurrentTotal') + 'splitExpenses.splitCurrentTotal'.length)).total.replace(/\s/g, ' ');
    assert.equal(summe(felder['#split-method-hint'].textContent), '3.581,47 HUF');

    // Gegenprobe: ohne Umrechnung zeigt die Summe HUF wie der CLDR, ohne Stellen.
    const ohne = formularAny({ amount: '3581', currency: 'HUF', method: 'exact', teilnehmer: { 1: '1790', 3: '1791' } });
    await oeffneMit(() => offen(null), { currency: 'HUF', panel: ohne.panel, dabei: () => split.validateSplitForm(ohne.panel) });
    assert.equal(summe(ohne.felder['#split-method-hint'].textContent), '3.581 HUF');

    // Mehr Stellen als der Server fuehrt bleiben am Feld, der Satz nennt 0,01.
    const zuGenau = await speichern(() => offen(forint()),
      formularAny({ amount: '10,00', currency: 'USD', method: 'exact', teilnehmer: { 1: '1790,745', 3: '1790,725' } }).panel, { currency: 'USD' });
    assert.deepEqual(zuGenau.gesendet, []);
    assert.match(zuGenau.gemeldet[0]?.text ?? '', /^common\.amountPrecisionRequired\{"currency":"HUF","step":"0,01"\}/);

    // Gegenprobe: eine neue HUF-Ausgabe folgt weiter dem Raster von HUF.
    const neu = await speichern(() => offen(null),
      formularAny({ amount: '3581,47', currency: 'HUF', method: 'exact', teilnehmer: { 1: '1790,74', 3: '1790,73' } }).panel, { currency: 'HUF' });
    assert.deepEqual(neu.gesendet, []);
    assert.match(neu.gemeldet[0]?.text ?? '', /^common\.amountPrecisionRequired\{"currency":"HUF"/);
  });
});

test('Umgerechnete Ausgabe: neue Ausgaben und andere Aufteilungen bleiben, wie sie waren', async () => {
  await unter('de', async () => {
    const neu = formularAny({ amount: '10,00', currency: 'USD', method: 'exact', teilnehmer: { 1: '6,00', 3: '4,00' } });
    let neuOk = null;
    await oeffneMit(() => offen(null), { currency: 'USD', panel: neu.panel, dabei: () => { neuOk = split.validateSplitForm(neu.panel); } });
    assert.equal(neuOk, true, 'neue Ausgabe: gegen die Eingabe');
    assert.doesNotMatch(neu.felder['#split-method-hint'].textContent, /exactSharesConverted/);
    const prozent = formularAny({ amount: '10,00', currency: 'USD', method: 'percentage', teilnehmer: { 1: '60', 3: '40' } });
    let prozentOk = null;
    await oeffneMit(() => offen(umgerechnet()), { currency: 'USD', panel: prozent.panel, dabei: () => { prozentOk = split.validateSplitForm(prozent.panel); } });
    assert.equal(prozentOk, true, 'Prozent bleibt');
    assert.doesNotMatch(prozent.felder['#split-method-hint'].textContent, /exactSharesConverted/);
  });
});

/** Speichert eine Zahlung ueber den echten Dialog; `vorgaben` beantwortet das Laden des Einnahme-Schritts (#2593).
 * `wechsel`: waehrend die Zahlung gespeichert wird, oeffnet jemand Gruppe 5;
 * `neuerDialog`: waehrend die Seite neu laedt, geht ein anderer Dialog auf.
 * @param {() => Promise<unknown>} vorgaben */
async function zahlungMitEinnahme(vorgaben, { wechsel = false, neuerDialog = false } = {}) {
  /** @type {any} */
  const welt = globalThis;
  const { splitHooks } = await import('../public/pages/split-expenses/state.ts');
  const vorher = { state: { ...split.state }, renderAll: splitHooks.renderAll };
  const { panel } = formular({ amount: '10', formId: '#split-settlement-form' });
  /** @type {any[]} */
  const dialoge = [];
  /** @type {any[]} */
  const toasts = [];
  Object.assign(split.state, {
    activeGroupId: 2, activityGroupId: 2, groups: [{ id: 2, name: 'Reise', default_currency: 'EUR' }],
    groupMembers: [{ id: 1, display_name: 'Alex' }, { id: 3, display_name: 'Emma' }],
    balances: { simplified_debts: [] }, user: { id: 1 },
    meta: { currencies: ['EUR'], default_currency: 'EUR', group_types: ['trip'] },
  });
  /** @type {string[]} */
  const ablauf = [];
  /** @type {string[]} */
  const pfade = [];
  splitHooks.renderAll = () => { ablauf.push('gezeichnet'); };
  welt.__refocusAfterRender = () => { ablauf.push('Fokus'); };
  welt.__openModal = (/** @type {any} */ opts) => { dialoge.push(opts); };
  const fensterVorher = welt.window;
  welt.window = { yuvomi: { showToast: (/** @type {any[]} */ ...args) => { toasts.push(args); } } };
  welt.__apiStub = {
    post: async () => {
      if (wechsel) Object.assign(split.state, { activeGroupId: 5, groupMembers: [] });
      return { data: { id: 7, payer_id: 1, payee_id: 3, amount: '10.00', currency: 'EUR' } };
    },
    get: async (/** @type {string} */ pfad) => {
      if (!pfad.includes('settlement-income-defaults')) {
        if (neuerDialog) welt.__modalContextId = () => 'neue-ausgabe';
        return { data: [] };
      }
      ablauf.push('Vorgaben');
      pfade.push(pfad);
      return vorgaben();
    },
  };
  setPermissions({ admin: false, modules: { budget: 'write' }, widgets: {}, capabilities: {} });
  /** @type {any} */
  let fehler = null;
  try {
    split.openSettlementModal();
    dialoge[0].onSave(panel);
    try { await panel.feuere('submit'); } catch (err) { fehler = err; }
  } finally {
    clearPermissions();
    delete welt.__openModal;
    delete welt.__modalContextId;
    delete welt.__refocusAfterRender;
    if (fensterVorher === undefined) delete welt.window; else welt.window = fensterVorher;
    delete welt.__apiStub;
    splitHooks.renderAll = vorher.renderAll;
    Object.assign(split.state, vorher.state);
  }
  return { fehler, toasts, ablauf, pfade, titel: dialoge.map((d) => d.title) };
}

test('Einnahme (#2593): laedt nur der zweite Schritt nicht, meldet die App die Zahlung als gespeichert', async () => {
  const { fehler, toasts, titel } = await zahlungMitEinnahme(async () => { throw Object.assign(new Error('Server'), { status: 500 }); });
  assert.equal(fehler, null, 'kein Fehler am globalen Handler: der meldete die gespeicherte Zahlung als gescheitert');
  assert.deepEqual(titel, ['splitExpenses.registerPayment']);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0][0], /^splitExpenses\.settlementIncomeLoadFailed/);
  assert.equal(toasts[0][1], 'warning');
});

test('Einnahme (#2593): laden die Vorgaben, folgt der zweite Schritt ohne Meldung', async () => {
  const { fehler, toasts, titel } = await zahlungMitEinnahme(async () => ({ data: {
    owner_id: 3, account_id: null, account_source: 'none', category: 'x', date: '2026-12-26', currency: 'EUR', owners: [{ id: 3, display_name: 'Emma' }], accounts: [], categories: [],
  } }));
  assert.equal(fehler, null);
  assert.deepEqual(titel, ['splitExpenses.registerPayment', 'splitExpenses.addSettlementIncomeTitle']);
  assert.deepEqual(toasts, []);
});

test('Einnahme (#2593): der zweite Schritt gehoert zur Gruppe der Zahlung, auch wenn inzwischen eine andere offen ist', async () => {
  const { pfade } = await zahlungMitEinnahme(async () => { throw Object.assign(new Error('Server'), { status: 500 }); }, { wechsel: true });
  assert.deepEqual(pfade, ['/split-expenses/groups/2/settlement-income-defaults?payee_id=3']);
});

test('Einnahme (#2593): der zweite Schritt verdraengt keinen Dialog, der inzwischen offen ist', async () => {
  const { fehler, pfade, titel } = await zahlungMitEinnahme(async () => ({ data: {
    owner_id: 3, account_id: null, account_source: 'none', category: 'x', date: '2026-12-26', currency: 'EUR', owners: [{ id: 3, display_name: 'Emma' }], accounts: [], categories: [],
  } }), { neuerDialog: true });
  assert.equal(fehler, null);
  assert.deepEqual(titel, ['splitExpenses.registerPayment'], 'openModal() schloesse den offenen Dialog samt Eingaben');
  assert.deepEqual(pfade, []);
});

test('Einnahme (#2593): nach einer Zahlung an einen Gast kommt der zweite Schritt nicht von allein', async () => {
  // Der Gast hat kein Budget: vorgeschlagen waere der Zahler selbst, also eine Einnahme aus einer Ausgabe.
  const { fehler, toasts, titel } = await zahlungMitEinnahme(async () => ({ data: {
    owner_id: 1, account_id: null, account_source: 'none', category: 'x', date: '2026-12-26', currency: 'EUR', owners: [{ id: 1, display_name: 'Alex' }], accounts: [], categories: [],
  } }));
  assert.equal(fehler, null);
  assert.deepEqual(titel, ['splitExpenses.registerPayment']);
  assert.deepEqual(toasts, []);
});

test('Einnahme (#2593): eine abgelaufene Sitzung bleibt bei der Anmeldung, ohne eigene Meldung', async () => {
  const { fehler, toasts } = await zahlungMitEinnahme(async () => { throw Object.assign(new Error('Anmeldung'), { status: 401 }); });
  assert.equal(fehler?.status, 401);
  assert.deepEqual(toasts, []);
});

test('Einnahme (#2593): der Fokus kommt nach dem Neuzeichnen zurueck, auch wenn der zweite Schritt ausbleibt', async () => {
  const { ablauf } = await zahlungMitEinnahme(async () => { throw Object.assign(new Error('Server'), { status: 500 }); });
  assert.deepEqual(ablauf, ['gezeichnet', 'Fokus', 'Vorgaben']);
});

test('Einnahme (#2593): aus der Aktivitaet geoeffnet ist nichts gespeichert, der Fehler bleibt der allgemeine', async () => {
  /** @type {any} */
  const welt = globalThis;
  const { openSettlementIncomeModal } = await import('../public/pages/split-expenses/dialogs/settlement-income.ts');
  const vorher = { gruppe: split.state.activeGroupId, geladen: split.state.activityGroupId, fenster: welt.window };
  /** @type {any[]} */
  const toasts = [];
  Object.assign(split.state, { activeGroupId: 2, activityGroupId: 2 });
  welt.window = { yuvomi: { showToast: (/** @type {any[]} */ ...args) => { toasts.push(args); } } };
  welt.__apiStub = { get: async () => { throw Object.assign(new Error('Server'), { status: 500 }); } };
  setPermissions({ admin: false, modules: { budget: 'write' }, widgets: {}, capabilities: {} });
  try {
    await assert.rejects(openSettlementIncomeModal(/** @type {any} */ ({ id: 7, payee_id: 3, amount: '10.00', currency: 'EUR' })), { status: 500 });
  } finally {
    clearPermissions();
    delete welt.__apiStub;
    if (vorher.fenster === undefined) delete welt.window; else welt.window = vorher.fenster;
    Object.assign(split.state, { activeGroupId: vorher.gruppe, activityGroupId: vorher.geladen });
  }
  assert.deepEqual(toasts, []);
});
