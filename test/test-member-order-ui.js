/**
 * Test: Haushaltsreihenfolge in den Familien-Einstellungen (#1644), Oberflaeche
 * Zweck: Laedt die echte Seite (public/settings/pages/admin-family.ts) ueber
 *        den Browser-Loader und prueft, WER einen Griff bekommt und wie ein
 *        Schritt die Folge aendert:
 *          - Griffe nur fuer einen Administrator, nur an Haushaltsmitgliedern
 *            (Personal, Gaeste, Ehemalige stehen in der Liste, aber nicht in
 *            der Reihenfolge), und nicht bei einem einzelnen Mitglied;
 *          - wer nicht ordnen darf, sieht dieselbe Reihenfolge ohne Griff
 *            (Nur-lesen-Regel: Zustand bleibt, Handlung entfaellt);
 *          - der Griff ist ein Knopf mit Namen und ohne das DOM-Attribut
 *            `draggable`, das SortableJS die Geste nimmt;
 *          - die Liste steht in der Haushaltsreihenfolge, Ehemalige am Ende,
 *            ein lokal angehaengtes neues Mitglied im Alphabet der Unplatzierten.
 *
 *        Dazu (R20): der Hinweis auf die Kinder-Startrechte in Anlege- und
 *        Einladungsformular derselben Seite.
 *
 *        NICHT hier: das Ziehen und die Pfeiltasten selbst. Beides braucht ein
 *        DOM, das Zeilen umhaengt; gefahren wurde es im Browser (PR-Text).
 * Ausfuehren: npm run test:member-order
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis.window ?? {};

const { __test: family } = await import('../public/settings/pages/admin-family.ts');

const ADMIN = { id: 1, role: 'admin' };
const MEMBER = { id: 2, role: 'member' };

function person(id, name, extra = {}) {
  return {
    id, username: `u${id}`, display_name: name, role: 'member', family_role: 'other', avatar_color: '#123456',
    sort_order: null, is_household_member: true, is_worker: false, deactivated_at: null, ...extra,
  };
}

const USERS = [
  person(1, 'Mara', { role: 'admin', sort_order: 2 }),
  person(2, 'Zoe', { sort_order: 1 }),
  person(3, 'Anna'),
  person(4, 'Carla Putzhilfe', { is_household_member: false, is_worker: true }),
  person(5, 'Gustav Gast', { is_household_member: false, access_scope: 'split_guest' }),
  person(6, 'Dora', { is_household_member: false, deactivated_at: '2026-10-01T10:00:00Z' }),
];

function fakeList() {
  return {
    html: '',
    dataset: {},
    replaceChildren() { this.html = ''; },
    insertAdjacentHTML(_position, markup) { this.html += markup; },
    appendChild() {},
    // Die Mehr-Menues der Zeilen (#2152) haengen sich an die Liste.
    addEventListener() {},
  };
}

function render(users, currentUser) {
  const list = fakeList();
  const hint = { hidden: true };
  const container = { querySelector: (sel) => ({ '#members-list': list, '#members-order-hint': hint }[sel] ?? null) };
  family.renderMemberList(/** @type {any} */ (container), users, currentUser.id, currentUser);
  return { list, hint };
}

const rowIds = (html) => [...html.matchAll(/<li class="settings-member[^"]*" data-id="(\d+)"/g)].map((m) => Number(m[1]));
const handleIds = (html) => [...html.matchAll(/data-member-handle="(\d+)"/g)].map((m) => Number(m[1]));

test('an admin gets a handle on every household member, and on nobody else', () => {
  assert.deepEqual(family.orderableIds(USERS, ADMIN), [1, 2, 3]);
  const { list, hint } = render(USERS, ADMIN);
  assert.deepEqual(handleIds(list.html), [2, 1, 3], 'Griffe in der Haushaltsreihenfolge, nicht an Personal, Gast, Ehemaliger');
  assert.equal(hint.hidden, false, 'der Hinweis zur Reihenfolge steht da');
  // Zeilen ohne Position halten den Platz des Griffs frei - als leere Flaeche, nicht als Knopf.
  assert.equal((list.html.match(/settings-member__drag--none" aria-hidden="true"/g) ?? []).length, 3);
  assert.equal((list.html.match(/<button[^>]*settings-member__drag/g) ?? []).length, 3, 'drei Knoepfe, nicht sechs');
});

test('the list stands in the household order: placed, unplaced by name, former accounts last', () => {
  const { list } = render(USERS, ADMIN);
  assert.deepEqual(rowIds(list.html), [2, 1, 3, 4, 5, 6]);
});

test('someone who may not reorder sees the same order without a handle', () => {
  assert.deepEqual(family.orderableIds(USERS, MEMBER), []);
  const { list, hint } = render(USERS, MEMBER);
  assert.deepEqual(rowIds(list.html), [2, 1, 3, 4, 5, 6], 'dieselbe Reihenfolge');
  assert.deepEqual(handleIds(list.html), [], 'kein Griff');
  assert.doesNotMatch(list.html, /settings-member--orderable|settings-member__drag/, 'auch kein freigehaltener Platz');
  assert.equal(hint.hidden, true);
});

test('a single household member has no order to set', () => {
  const alone = [USERS[0], USERS[3], USERS[5]];
  assert.deepEqual(family.orderableIds(alone, ADMIN), []);
  assert.deepEqual(handleIds(render(alone, ADMIN).list.html), []);
});

test('the handle is a named button and never carries the draggable attribute', () => {
  const html = family.memberHtml(person(3, 'Anna <b>'), 1, { orderable: true });
  assert.match(html, /<button type="button" class="row-action settings-member__drag" data-member-handle="3"/);
  assert.match(html, /aria-label="[^"]*Anna &lt;b&gt;[^"]*"/, 'der Name steht escaped in der Beschriftung');
  assert.match(html, /class="settings-member settings-member--orderable"/);
  assert.doesNotMatch(html, /\bdraggable\b/, 'das DOM-Attribut bricht SortableJS');
  assert.doesNotMatch(family.memberHtml(person(3, 'Anna'), 1), /settings-member__drag|settings-member--orderable/);
});

test('a member added locally lands in the alphabet of the unplaced, not at the end', () => {
  const users = [...USERS, person(7, 'Aaron')];
  assert.deepEqual(family.orderedMembers(users).map((u) => u.id), [2, 1, 7, 3, 4, 5, 6]);
});

test('movedOrder: one step up or down, and the same array back at an edge', () => {
  const ids = [5, 6, 7];
  assert.deepEqual(family.movedOrder(ids, 6, -1), [6, 5, 7]);
  assert.deepEqual(family.movedOrder(ids, 6, 1), [5, 7, 6]);
  assert.equal(family.movedOrder(ids, 5, -1), ids, 'oben geht es nicht weiter');
  assert.equal(family.movedOrder(ids, 7, 1), ids, 'unten auch nicht');
  assert.equal(family.movedOrder(ids, 99, 1), ids);
  assert.deepEqual(ids, [5, 6, 7], 'die Eingabe bleibt unveraendert');
});

test('timetable: patterns, overrides and extra shifts are grouped in the household order, not by user id', async () => {
  const { scheduleDoor: schedule } = await import('./schedule-door.js');
  const state = schedule.scheduleState();
  const saved = state.users;
  // Person 9 steht im Haushalt vor Person 2.
  state.users = [{ id: 9, display_name: 'Zoe', sort_order: 1 }, { id: 2, display_name: 'Anna', sort_order: 2 }];
  try {
    const patterns = [{ id: 1, user_id: 2, valid_from: '2026-02-01' }, { id: 2, user_id: 9, valid_from: '2026-03-01' }, { id: 3, user_id: 9, valid_from: '2026-01-01' }];
    assert.deepEqual(schedule.patternsInMemberOrder(patterns).map((p) => p.id), [2, 3, 1], 'Zoe zuerst, je Person in Serverfolge');
    const overrides = [
      { id: 1, user_id: 2, date_key: '2026-10-05', shift_type_id: 1 },
      { id: 2, user_id: 9, date_key: '2026-10-07', shift_type_id: 1 },
    ];
    assert.deepEqual(schedule.overrideGroups(overrides).map((g) => Number(g.user_id)), [9, 2]);
  } finally {
    state.users = saved;
  }
});

test('wiring: drag and arrow keys share one persistence path, and the route takes the full list', () => {
  const source = readFileSync(path.join(ROOT, 'public/settings/pages/admin-family.ts'), 'utf8');
  assert.match(source, /onEnd: \(evt\) => persistMemberOrder\(container, currentUser, users, evt\?\.item\)/);
  assert.match(source, /persistMemberOrder\(ctx\.container, ctx\.currentUser, ctx\.users, row\)/);
  assert.match(source, /api\.patch\('\/family\/members\/reorder', \{ order \}\)/);
  assert.match(source, /draggable: '\.settings-member--orderable'/);
});

// R20 (Kinder-Standards): wer ein Kind anlegt oder einlaedt, liest dabei, mit
// welchen Rechten es startet. Der Hinweis steht nur bei der Rolle Kind, und nur
// dann beschreibt er das Feld (ein per aria-describedby verwiesener Text wird
// auch versteckt vorgelesen).
test('R20: Anlegen und Einladen nennen die Kinder-Startrechte genau bei der Rolle Kind', () => {
  for (const [html, selectId, hintId] of [
    [family.addMemberFormHtml(), 'new-family-role', 'new-member-child-hint'],
    [family.addInviteFormHtml(), 'invite-family-role', 'invite-child-hint'],
  ]) {
    assert.match(html, new RegExp(`<p class="form-hint" id="${hintId}" hidden>settings\\.childStartHint</p>`), `${hintId}: der Hinweis steht im Formular`);
    const attrs = {};
    const select = {
      value: 'other',
      listeners: [],
      addEventListener(type, fn) { if (type === 'change') this.listeners.push(fn); },
      setAttribute(name, value) { attrs[name] = value; },
      removeAttribute(name) { delete attrs[name]; },
    };
    const hint = { id: hintId, hidden: true };
    const panel = { querySelector: (sel) => (sel === `#${selectId}` ? select : sel === `#${hintId}` ? hint : null) };
    family.bindChildStartHint(/** @type {any} */ (panel), selectId, hintId);
    assert.equal(hint.hidden, true, 'Erwachsene: kein Hinweis');
    assert.equal(attrs['aria-describedby'], undefined);
    select.value = 'child';
    select.listeners.forEach((fn) => fn());
    assert.equal(hint.hidden, false, 'Kind: der Hinweis erscheint');
    assert.equal(attrs['aria-describedby'], hintId, 'und beschreibt das Feld');
    select.value = 'parent';
    select.listeners.forEach((fn) => fn());
    assert.equal(hint.hidden, true);
    assert.equal(attrs['aria-describedby'], undefined, 'der Verweis geht mit dem Hinweis');
  }
});

// -------------------------------------------------------------------------
// #1997: eine spaete Erfolgsantwort schliesst nur ihren EIGENEN Dialog
// -------------------------------------------------------------------------

// Kommt die Antwort erst, nachdem der Nutzer den Dialog geschlossen und einen
// anderen geoeffnet hat, darf das force-Schliessen nur den eigenen treffen. Ob
// der Slot noch denselben Dialog haelt, entscheidet closeModal({ context }) in
// components/modal.js (am echten Modul gemessen in test-modal-dead-time.js);
// hier zaehlt die Verdrahtung: beide Speichern-Wege der Familienseite reichen
// den Kontext von VOR der Anfrage hinein. Gefahren wird je Weg der echte
// Submit-Handler an einem Attrappen-Panel; die Anfrage wechselt den Kontext.

/** Oeffnet einen Dialog ueber den Modal-Stub; liefert den Submit des Formulars `formSel`. */
async function familyDialog(oeffne, formSel, werte = {}) {
  let opts = null;
  globalThis.__openModal = (o) => { opts = o; };
  try { await oeffne(); } finally { delete globalThis.__openModal; }
  assert.ok(opts, 'der Dialog wurde geoeffnet');
  const handlers = {};
  const els = {};
  const el = (sel) => {
    if (!els[sel]) {
      els[sel] = {
        value: '', checked: false, hidden: false, disabled: false, required: false, textContent: '', dataset: {}, style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        setAttribute() {}, removeAttribute() {}, getAttribute: () => null,
        addEventListener(type, fn) { handlers[`${sel}:${type}`] = fn; },
        querySelector: (inner) => el(inner), querySelectorAll: () => [], focus() {},
        replaceChildren() {}, insertAdjacentHTML() {}, appendChild() {},
        ...werte[sel],
      };
    }
    return els[sel];
  };
  opts.onSave({ querySelector: el, querySelectorAll: () => [], addEventListener() {} });
  return () => handlers[`${formSel}:submit`]({ preventDefault() {} });
}

test('#1997: Erfolg nach Dialogwechsel - Mitglied anlegen und bearbeiten schliessen nur mit dem Kontext von VOR der Anfrage', async () => {
  const { auth } = await import('/api.js');
  const vorher = { createUser: auth.createUser, updateUser: auth.updateUser, window: globalThis.window };
  const toasts = [];
  globalThis.window = { ...vorher.window, yuvomi: { showToast: (text, kind) => toasts.push([text, kind]) } };
  const container = { querySelector: () => null, querySelectorAll: () => [] };
  const users = [person(1, 'Mara', { role: 'admin' }), person(2, 'Zoe')];
  const NEU = {
    '#new-username': { value: 'zoe' }, '#new-display-name': { value: 'Zoe' }, '#new-member-password': { value: 'geheim-genug' },
    '#new-avatar-color': { value: '#123456' }, '#new-family-role': { value: 'other' },
  };
  const BEARBEITET = {
    '#edit-member-username': { value: 'u2' }, '#edit-member-display-name': { value: 'Zoe' },
    '#edit-member-avatar-color': { value: '#123456' }, '#edit-member-family-role': { value: 'other' },
  };
  const WEGE = [
    ['Mitglied anlegen', () => familyDialog(() => family.openAddMemberModal(/** @type {any} */ (container), users[0], [...users]), '#add-member-form', NEU)],
    ['Mitglied bearbeiten', () => familyDialog(() => family.openEditMemberModal(users[1], users[0], [...users], /** @type {any} */ (container)), '#edit-member-form', BEARBEITET)],
  ];
  try {
    for (const [name, vorbereiten] of WEGE) {
      let kontext = 'eigener-dialog';
      const geschlossen = [];
      const geschrieben = [];
      globalThis.__apiStub = { get: async () => ({ data: {} }) };
      const ausloesen = await vorbereiten();
      toasts.length = 0;
      globalThis.__modalContextId = () => kontext;
      globalThis.__closeModal = (opts) => { geschlossen.push(opts); };
      const schreibe = (verb) => async () => {
        geschrieben.push(verb);
        kontext = 'ein-anderer-dialog';
        return { user: person(2, 'Zoe') };
      };
      auth.createUser = schreibe('createUser');
      auth.updateUser = schreibe('updateUser');
      try {
        await ausloesen();
        assert.equal(geschrieben.length, 1, `${name}: der Weg schreibt`);
        assert.equal(toasts.some(([, art]) => art === 'danger'), false, `${name}: der Erfolg ist kein Fehler (${JSON.stringify(toasts)})`);
        assert.equal(geschlossen.length, 1, `${name}: genau ein Schliessen (${JSON.stringify(geschlossen)})`);
        assert.equal(geschlossen[0].force, true, `${name}: force wie bisher`);
        assert.equal(geschlossen[0].context, 'eigener-dialog',
          `${name}: geschlossen wird ohne den Kontext von vor der Anfrage - die spaete Antwort traefe den Dialog, der jetzt offen ist`);
      } finally {
        delete globalThis.__modalContextId;
        delete globalThis.__closeModal;
        delete globalThis.__apiStub;
      }
    }
  } finally {
    auth.createUser = vorher.createUser;
    auth.updateUser = vorher.updateUser;
    globalThis.window = vorher.window;
  }
});

// R24 (Critique G6 P2-1): die Einladung nach dem Erstellen. Der Fuss blieb
// [Abbrechen][Einladung erstellen] - ein zweiter Klick legte eine zweite
// Einladung an -, ein Erfolgs-Toast lag ueber dem Label "Einladungslink", der
// Erstfokus stand auf dem optionalen Benutzernamen, und eine Einladung ohne
// Namen trug ihre Rolle als Titel, groesser als jeder Mitgliedsname.
test('R24: Einladen - Name zuerst, nach dem Erstellen [Fertig][Link kopieren], kein Toast', () => {
  const html = family.addInviteFormHtml();
  const ids = [...html.matchAll(/id="(invite-[\w-]+)"/g)].map((m) => m[1]);
  assert.ok(ids.indexOf('invite-display-name') < ids.indexOf('invite-username'), 'der Anzeigename steht vor dem optionalen Benutzernamen');
  assert.ok(ids.indexOf('invite-family-role') < ids.indexOf('invite-username'), 'die Rolle steht vor dem optionalen Benutzernamen');
  const foot = html.slice(html.indexOf('modal-panel__footer'));
  assert.match(foot, /<button type="button" class="btn btn--secondary" id="invite-done" hidden>settings\.invites\.done<\/button>/);
  assert.match(foot, /<button type="button" class="btn btn--primary" id="invite-link-copy" hidden>/, 'Link kopieren ist der Primaerknopf des Fusses');
  assert.ok(foot.indexOf('invite-done') < foot.indexOf('invite-link-copy'), '[Fertig] vor [Link kopieren]');
  assert.equal((html.match(/id="invite-link-copy"/g) || []).length, 1, 'genau ein Kopieren-Knopf');

  const source = readFileSync(path.join(ROOT, 'public/settings/pages/admin-family.ts'), 'utf8');
  const submit = source.slice(source.indexOf("form.addEventListener('submit'", source.indexOf('function openInviteModal(')), source.indexOf("panel.querySelector('#invite-done')"));
  assert.match(submit, /form\.hidden = true;/, 'das Formular tritt nach dem Erstellen ab');
  assert.match(submit, /#cancel-add-invite, \.modal-panel__footer \[type=submit\]'\)\) el\.hidden = true/);
  assert.match(submit, /#invite-done, #invite-link-copy'\)\) el\.hidden = false/);
  assert.doesNotMatch(submit, /showToast/, 'kein Toast im offenen Dialog');
  assert.match(source, /panel\.querySelector\('#invite-done'\)\?\.addEventListener\('click', \(\) => closeModal\(\)\)/);

  const untitled = family.inviteHtml({ id: 9, family_role: 'grandparent', expires_at: '2026-11-04T10:00:00Z' });
  assert.match(untitled, /<span class="settings-member__name">settings\.invites\.untitled<\/span>/, 'ohne Namen: "Offene Einladung" als Titel');
  assert.match(untitled, /<span class="settings-member__meta">[^<]*familyRole[^<]*<\/span>/, 'die Rolle steht in der Metazeile');
});
