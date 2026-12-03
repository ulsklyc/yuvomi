/**
 * Modul: Guard - jede Personenliste aus `users` geht ueber das eine Praedikat (#1207, #1381)
 * Zweck: Eine `users`-Zeile ist nicht automatisch ein Haushaltsmitglied
 *        (docs/DECISIONS.md, Eintrag 4): wer die Frage in einer Liste selbst
 *        beantwortet, zeigt die Haushaltskraft, den Gast oder das Display-Konto
 *        (#913) dort, wo alle anderen Listen es verbergen - "inconsistently
 *        visible" statt verborgen (#1007).
 *
 *        Den Baum ueber server/ halten seit Phase 2 (F16) die Lint-Regeln
 *        PEOPLE-LIST und PEOPLE-LIST-ACTIVE (scripts/oxlint-rules/people-list.mjs,
 *        `npm run lint`): jede Personenliste ohne `householdMemberSql()` ist ein
 *        Befund. Die Stellen, die bewusst ALLE Zeilen sehen (Benutzerverwaltung,
 *        Anmeldung, Hintergrundjobs je Konto), stehen je Datei mit Zahl und Grund
 *        in lint-baseline-reasons.json (eine Allowlist: eine NEUE Stelle ist rot,
 *        bis jemand sie mit Grund eintraegt; eine zweite an einer erlaubten Datei
 *        hebt die Zahl). Das Schlagwort sagt, ob die Abfrage
 *        `activeAccountSql()` nennt (#1381): wer sie verliert oder gewinnt,
 *        wechselt den Schluessel und ist rot. Den Kopf der Regel-Datei lesen:
 *        was als Personenliste zaehlt, was als Praedikat, und was der Leser
 *        bewusst nicht sieht.
 *
 *        Diese Suite prueft den Leser selbst an Quelltext-Strings - jeder
 *        Selbsttest ist eine Weise, auf die sich eine Textpruefung taeuschen
 *        laesst -, die Regeln an einem Baum das Fixture
 *        test/fixtures/lint/people-list/ (test:lint-baseline), und den Deckel
 *        der Ausnahmen unten.
 * Ausfuehren: npm run test:household-member-guard
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unfilteredPeopleLists } from '../scripts/oxlint-rules/people-list.mjs';

// --------------------------------------------------------------------------
// Selbsttests: jede Weise, auf die ein Textguard sich taeuschen laesst.
// --------------------------------------------------------------------------

const ROUTE = 'server/routes/probe.js';
const IMPORT = "import { householdMemberSql } from '../services/household-members.js';\n";
const sites = (src, file = ROUTE) => unfilteredPeopleLists(src, file).map((f) => f.site);

test('self-test: an unfiltered list of people in a new route is red', () => {
  const src = `${IMPORT}router.get('/people', (req, res) => {
    const rows = db.get().prepare('SELECT id, display_name FROM users ORDER BY display_name').all();
    res.json({ data: rows });
  });`;
  assert.deepEqual(sites(src), ['GET /people']);
});

test('self-test: the predicate interpolated into the SQL is green', () => {
  const src = `${IMPORT}router.get('/people', (req, res) => {
    const rows = db.get().prepare(\`SELECT u.id FROM users u WHERE \${householdMemberSql('u')}\`).all();
  });`;
  assert.deepEqual(sites(src), []);
});

test('self-test: a comment naming the predicate does not make it green', () => {
  const src = `${IMPORT}router.get('/people', (req, res) => {
    // \${householdMemberSql('u')}
    /* householdMemberSql('u') */
    const rows = db.get().prepare(\`SELECT u.id FROM users u /* \${'x'} */ ORDER BY u.id\`).all();
  });`;
  assert.deepEqual(sites(src), ['GET /people']);
});

test('self-test: the predicate name as text inside the SQL does not make it green', () => {
  const src = `${IMPORT}router.get('/people', (req, res) => {
    const rows = db.get().prepare("SELECT u.id FROM users u WHERE householdMemberSql('u')").all();
  });`;
  assert.deepEqual(sites(src), ['GET /people']);
});

test('self-test: a same-named function that is not the imported predicate is red', () => {
  const src = `const householdMemberSql = () => '1 = 1';
  router.get('/people', (req, res) => {
    const rows = db.get().prepare(\`SELECT u.id FROM users u WHERE \${householdMemberSql('u')}\`).all();
  });`;
  assert.deepEqual(sites(src), ['GET /people']);
});

test('self-test: an import of the predicate that is never used is red', () => {
  const src = `${IMPORT}function listPeople() {
    return db.prepare('SELECT u.id FROM users u').all();
  }`;
  assert.deepEqual(sites(src), ['listPeople']);
});

test('self-test: a predicate held in a constant counts, an SQL held in a constant is read', () => {
  const green = `${IMPORT}const MEMBER = householdMemberSql('u');
  function listPeople() { return db.prepare(\`SELECT u.id FROM users u WHERE \${MEMBER}\`).all(); }`;
  assert.deepEqual(sites(green), []);
  const red = `const PEOPLE_SQL = \`SELECT id FROM users ORDER BY id\`;
  function listPeople() { return db.prepare(PEOPLE_SQL).all(); }`;
  assert.deepEqual(sites(red), ['listPeople']);
});

test('self-test: single rows, writes, joins and subqueries are not lists of people', () => {
  const src = `function lookups(id) {
    db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.prepare('SELECT t.*, u.display_name FROM tasks t LEFT JOIN users u ON u.id = t.created_by').all();
    db.prepare('SELECT * FROM tasks WHERE assigned_to IN (SELECT id FROM users)').all();
    db.prepare('SELECT * FROM users_archive').all();
  }`;
  assert.deepEqual(sites(src), []);
});

// Das Praedikat zaehlt nur dort, wo es die Liste auch filtert: in der WHERE-
// Klausel der obersten Ebene, per AND verbunden, auf dem Alias der users-
// Tabelle, die die Liste liest. Jeder Fall hier war mit der alten Pruefung
// ("kommt der Aufruf irgendwo im SQL vor?") gruen.
const MISPLACED = [
  ['a flag column in the SELECT list filters no one',
    "SELECT u.id, ${householdMemberSql('u')} AS is_member FROM users u ORDER BY u.id"],
  ['an OR beside the predicate lets everyone through',
    "SELECT u.id FROM users u WHERE ${householdMemberSql('u')} OR 1 = 1"],
  ['inside a parenthesised OR the predicate binds nothing',
    "SELECT u.id FROM users u WHERE (${householdMemberSql('u')} OR u.role = 'admin')"],
  ['a negated predicate lists exactly the others',
    "SELECT u.id FROM users u WHERE NOT ${householdMemberSql('u')}"],
  ['the predicate on another users alias filters the wrong table',
    "SELECT u.id FROM users u JOIN users v ON v.id = u.id WHERE ${householdMemberSql('v')}"],
  ['the predicate in a JOIN condition does not filter the list',
    "SELECT u.id FROM users u LEFT JOIN contacts c ON c.family_user_id = u.id AND ${householdMemberSql('u')}"],
  ['an alias the reader cannot see is not an alias it can check',
    'SELECT u.id FROM users u WHERE ${householdMemberSql(alias)}'],
  ['only the bare call counts, not an expression built around it',
    "SELECT u.id FROM users u WHERE ${householdMemberSql('u') + ' OR 1 = 1'}"],
];
for (const [name, sql] of MISPLACED) {
  test(`self-test: misplaced predicate is red - ${name}`, () => {
    // `sql` steht in normalen Anfuehrungszeichen, sein `${...}` ist Text - hier
    // eingesetzt wird es im erzeugten Quelltext zur ECHTEN Interpolation. Die
    // Gegenprobe steht darunter: dieselbe Stelle mit dem Praedikat am richtigen
    // Platz ist gruen, der Fall ist also nicht aus dem falschen Grund rot.
    const src = `${IMPORT}router.get('/users', (req, res) => {
      const alias = 'u';
      db.get().prepare(\`${sql}\`).all();
    });`;
    assert.deepEqual(sites(src), ['GET /users']);
    const placed = `${IMPORT}router.get('/users', (req, res) => {
      db.get().prepare(\`SELECT u.id FROM users u WHERE \${householdMemberSql('u')}\`).all();
    });`;
    assert.deepEqual(sites(placed), []);
  });
}

test('self-test: a well-placed predicate is green, whatever else the WHERE says', () => {
  const green = `${IMPORT}function listPeople() {
    return db.prepare(\`SELECT u.id FROM users AS u LEFT JOIN contacts c ON c.family_user_id = u.id
      WHERE (u.role = 'admin' OR u.role = 'member') AND \${householdMemberSql('u')}
      ORDER BY u.display_name\`).all();
  }`;
  assert.deepEqual(sites(green), [], 'an OR inside its own parentheses beside the predicate is fine');
  const bareTable = `${IMPORT}function listPeople() {
    return db.prepare(\`SELECT id FROM users WHERE \${householdMemberSql('users')} ORDER BY id\`).all();
  }`;
  assert.deepEqual(sites(bareTable), [], 'without an alias the table name is the alias');
});

const listOf = (sql) => `${IMPORT}function listPeople() {
  return db.prepare(\`${sql}\`).all();
}`;

// Jeder Fall ein eigener Test, damit jeder einzeln rot zu sehen ist. Die mit
// `filtered: true` beurteilte die Pruefung bis 0f0beac5 falsch als ROT (die
// Meldung behauptete, das Praedikat fehle), die mit `filtered: false` falsch
// als GRUEN. Die uebrigen stehen als Kontrolle daneben.
const READING_CASES = [
  ['parentheses around the predicate change nothing', true,
    "SELECT u.id FROM users u WHERE (${householdMemberSql('u')})"],
  ['double parentheses after an AND change nothing either', true,
    "SELECT u.id FROM users u WHERE u.role = 'member' AND ((${householdMemberSql('u')}))"],
  ['NOT in front of the parentheses still negates the predicate', false,
    "SELECT u.id FROM users u WHERE NOT (${householdMemberSql('u')})"],
  // Diese zwei waren auf 0f0beac5 richtig rot und auf 2880ac2d falsch gruen:
  // das Aufloesen der Klammern nahm die eines Funktionsaufrufs mit.
  ['NOT in front of a function call around the predicate still negates it', false,
    "SELECT u.id FROM users u WHERE NOT likely(${householdMemberSql('u')})"],
  ['AND NOT in front of a function call around the predicate still negates it', false,
    "SELECT u.id FROM users u WHERE u.role = 'member' AND NOT unlikely(${householdMemberSql('u')})"],
  ['an unfiltered UNION ALL arm behind a filtered WHERE still lists everyone', false,
    "SELECT u.id FROM users u WHERE ${householdMemberSql('u')} UNION ALL SELECT id FROM users"],
  ['an unfiltered EXCEPT arm is a list of its own too', false,
    "SELECT u.id FROM users u WHERE ${householdMemberSql('u')} EXCEPT SELECT id FROM users WHERE role = 'admin'"],
  ['an unfiltered INTERSECT arm is a list of its own too', false,
    "SELECT u.id FROM users u WHERE ${householdMemberSql('u')} INTERSECT SELECT id FROM users ORDER BY id"],
  ['a compound query with every users arm filtered is filtered', true,
    "SELECT u.id FROM users u WHERE ${householdMemberSql('u')} UNION SELECT v.id FROM users v WHERE ${householdMemberSql('v')}"],
  ['a compound arm that does not read FROM users is not a list of users', true,
    "SELECT u.id FROM users u WHERE ${householdMemberSql('u')} UNION ALL SELECT u.id FROM split_expense_guest_users g JOIN users u ON u.id = g.user_id"],
  ['-- inside an SQL string does not swallow the predicate behind it', true,
    "SELECT u.id FROM users u WHERE u.display_name <> '--' AND ${householdMemberSql('u')}"],
  ['-- inside an SQL string does not swallow the OR behind it', false,
    "SELECT u.id FROM users u WHERE ${householdMemberSql('u')} AND u.display_name = '--' OR 1 = 1"],
  ['a quote inside an SQL comment does not open a string', true,
    "SELECT u.id FROM users u -- it's the member list\n WHERE ${householdMemberSql('u')}"],
  ['a leading -- comment does not hide the SELECT', false,
    '-- every account, for the admin page\nSELECT id FROM users ORDER BY id'],
  ['an escaped newline in the template is whitespace between FROM and users', false,
    'SELECT id FROM\\nusers ORDER BY id'],
  ['a leading block comment does not hide the SELECT', false,
    '/* every account */ SELECT id FROM users ORDER BY id'],
];
for (const [name, filtered, sql] of READING_CASES) {
  test(`self-test: reading SQL - ${name}`, () => {
    assert.deepEqual(sites(listOf(sql)), filtered ? [] : ['listPeople'], sql);
  });
}

test('self-test: reading SQL - an escaped newline in a quoted string is whitespace too', () => {
  const src = `function listPeople() {
    return db.prepare('SELECT id FROM\\nusers ORDER BY id').all();
  }`;
  assert.deepEqual(sites(src), ['listPeople']);
});

test('self-test: reading SQL - a leading comment before an INSERT still marks a write', () => {
  const src = `function copy(ids) {
    const ins = db.prepare(\`-- copy the ids\nINSERT INTO t (user_id) SELECT id FROM users WHERE id = ?\`);
    for (const id of ids) ins.run(id);
  }`;
  assert.deepEqual(sites(src), []);
});

// Ein vertrauter Name, den die Datei selbst noch einmal bindet, kann etwas
// anderes sein als der Import - der Guard verfolgt keine Gueltigkeitsbereiche
// und nimmt ihn deshalb in dieser Datei nie als Praedikat.
const SHADOW_CASES = [
  ['a parameter named like the predicate', `${IMPORT}function listPeople(householdMemberSql) {
    return db.prepare(\`SELECT u.id FROM users u WHERE \${householdMemberSql('u')}\`).all();
  }`],
  ['a destructured parameter named like the predicate', `${IMPORT}function listPeople({ householdMemberSql }) {
    return db.prepare(\`SELECT u.id FROM users u WHERE \${householdMemberSql('u')}\`).all();
  }`],
  ['a local arrow function named like the predicate', `${IMPORT}function listPeople() {
    const householdMemberSql = () => '1 = 1';
    return db.prepare(\`SELECT u.id FROM users u WHERE \${householdMemberSql('u')}\`).all();
  }`],
  ['a function declaration named like the predicate', `${IMPORT}function householdMemberSql() { return '1 = 1'; }
  function listPeople() {
    return db.prepare(\`SELECT u.id FROM users u WHERE \${householdMemberSql('u')}\`).all();
  }`],
  ['a parameter named like a constant that holds the predicate', `${IMPORT}const MEMBER = householdMemberSql('u');
  function listPeople(MEMBER) {
    return db.prepare(\`SELECT u.id FROM users u WHERE \${MEMBER}\`).all();
  }`],
];
for (const [name, src] of SHADOW_CASES) {
  test(`self-test: shadowing - ${name} is not the predicate`, () => {
    assert.deepEqual(sites(src), ['listPeople']);
  });
}

test('self-test: a flag column added to GET /users keeps the list unfiltered', () => {
  // Der realistische Weg in die Falle: /auth/users rechnet schon `is_worker`
  // als Spalte. Kaeme das Praedikat dort als weitere Spalte dazu, traefe der
  // Allowlist-Eintrag nichts mehr und der Guard verlangte, ihn zu loeschen -
  // fuer eine Liste, die weiterhin jede Zeile zeigt.
  const src = `${IMPORT}router.get('/users', requireAuth, (req, res) => {
    const users = db.get().prepare(\`
      SELECT id, display_name,
             EXISTS(SELECT 1 FROM housekeeping_workers hw WHERE hw.user_id = users.id) AS is_worker,
             \${householdMemberSql('users')} AS is_member
      FROM users
      ORDER BY display_name
    \`).all();
  });`;
  assert.deepEqual(sites(src), ['GET /users']);
});

test('self-test: a constant name declared twice in a file does not count as the predicate', () => {
  const src = `${IMPORT}function listPeople() {
    const F = '1 = 1';
    return db.prepare(\`SELECT u.id FROM users u WHERE \${F}\`).all();
  }
  function other() {
    const F = householdMemberSql('u');
    return F;
  }`;
  assert.deepEqual(sites(src), ['listPeople']);
});

test('self-test: a statement kept for later is judged by how its variable is used', () => {
  const list = `function listPeople() {
    const stmt = db.get().prepare('SELECT id FROM users');
    return stmt.all();
  }`;
  assert.deepEqual(sites(list), ['listPeople']);
  const lookup = `function uniqueName(base) {
    const exists = db.get().prepare('SELECT 1 FROM users WHERE username = ?');
    while (exists.get(base)) base += '1';
    return base;
  }`;
  assert.deepEqual(sites(lookup), []);
  const unknown = `function passOn() { return { stmt: db.prepare('SELECT id FROM users') }; }`;
  assert.deepEqual(sites(unknown), ['passOn'], 'a statement whose use cannot be followed counts as a list');
});

test('self-test: INSERT ... SELECT FROM users writes, it lists no one', () => {
  const src = `function copy(entryId, ids) {
    const ins = db.get().prepare(\`INSERT OR IGNORE INTO t (entry_id, user_id) SELECT ?, id FROM users WHERE id = ?\`);
    for (const id of ids) ins.run(entryId, id);
  }`;
  assert.deepEqual(sites(src), []);
});

test('self-test: dead code is dead, and a regex with quotes does not derail the reader', () => {
  const src = `function listPeople() {
    // db.prepare('SELECT id FROM users').all();
    /* db.prepare('SELECT id FROM users').all(); */
    const re = /['\`"]/g;
    const half = total / 2; const other = /x'/.test(half);
    return db.prepare('SELECT id FROM users').all();
  }`;
  assert.deepEqual(sites(src), ['listPeople']);
  assert.equal(unfilteredPeopleLists(src, ROUTE).length, 1);
});

/**
 * DER DECKEL IST EINE RATSCHE, KEINE OBERGRENZE MIT SPIELRAUM. Er stand auf 15,
 * seit dieser Guard entstand, und wurde am 16.09.2026 fuer #1208 auf 16 gehoben
 * - fuer genau einen Eintrag: die Administratorenliste der Wandtabletts.
 *
 * Warum der Fall keine Aufweichung ist: diese Liste ist das GEGENSTUECK des
 * Praedikats, nicht eine Umgehung davon. Sie zeigt ausschliesslich die Konten,
 * die das Praedikat ausschliesst; durch das Praedikat gefiltert waere sie
 * dauerhaft leer. Eine Liste, die keinen einzigen Menschen zeigt, kann die
 * Gefahr nicht ausloesen, gegen die der Deckel gebaut ist (eine Ausnahmekarte,
 * die still zu einem zweiten Praedikat waechst).
 *
 * Am 06.10.2026 fuer #1464 auf 17 gehoben - fuer genau einen Eintrag:
 * `initialsRoster` in server/auth.js, die Namen, aus denen der Client gleiche
 * Initialen aufloest (Linda Johnson und Leo Johnson trugen beide "LJ").
 *
 * Warum der Fall keine Aufweichung ist: aus dieser Antwort wird niemand
 * gelistet, angeboten oder ausgewaehlt - der Client leitet je Namen zwei
 * Zeichen ab und zeigt sie nur dort, wo ein Datensatz die Person ohnehin
 * nennt. Aufs Praedikat kann sie nicht: das schliesst Ehemalige aus (#1381),
 * und fiele ein deaktiviertes Konto aus der Rechnung, aenderten sich die
 * Zeichen eines aktiven Mitglieds in dem Moment, in dem ein anderes geht.
 * Sie nennt dieselben Konten wie `GET /users` und geht an dieselben Leser;
 * ein Gast geteilter Ausgaben bekommt sie leer.
 *
 * Seit Phase 2 (F16) stehen die Ausnahmen als Schluessel je Datei in
 * lint-baseline.json, und der Deckel zaehlt Listen statt Eintraege: aus 17
 * Eintraegen wurden 18 Listen, weil `GET /users` zwei hat. Kein neuer Fall.
 *
 * Wer die naechste Zahl hebt, schreibt hier wieder hin, welcher Eintrag es war
 * und warum er keine Personenliste ist. Steht das nicht dabei, ist die Antwort
 * nein - dann gehoert die Liste auf das Praedikat.
 */
test('the listed exceptions stay short and every key names a reason', () => {
  const baseline = JSON.parse(readFileSync(new URL('../lint-baseline.json', import.meta.url), 'utf8'));
  const reasons = JSON.parse(readFileSync(new URL('../lint-baseline-reasons.json', import.meta.url), 'utf8'));
  const keys = Object.keys(baseline).filter((key) => /\toxlint\/no-restricted-syntax\/PEOPLE-LIST(-ACTIVE)?$/.test(key));
  const lists = keys.reduce((n, key) => n + baseline[key], 0);
  assert.ok(keys.length > 0, 'no PEOPLE-LIST key in lint-baseline.json - is the rule on?');
  assert.ok(lists <= 18, `${lists} unfiltered lists: a long allowlist is a second predicate - move lists onto the predicate instead`);
  for (const key of keys) assert.ok(reasons[key]?.length > 20, `${key} needs a reason`);
});
