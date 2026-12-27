/**
 * Tests: Live changelog parser/proxy.
 * Ausführen: node --test test/test-changelog.js
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import changelogRouter, { buildRouter, __test } from '../server/routes/changelog.js';
import { compareVersions, isNewerVersion, displayVersion, releasesNewForMe, changelogReleasesToShow } from '../public/utils/version.ts';
import { routerSource } from './page-files.js';

test('parseReleaseBody keeps release sections and removes GitHub noise', () => {
  const sections = __test.parseReleaseBody(`
## Added
- New dashboard changelog modal ([#455](https://github.com/ulsklyc/yuvomi/pull/455))
- Internal commit 9f4a12bc should not leak

## Fixed
- Better widget sizing

Full Changelog: https://github.com/ulsklyc/yuvomi/compare/v1.0.0...v1.1.0
Assets
`);

  // `items` ist unveraendert die eine-Zeile-je-Eintrag-Form: /api/v1 ist eine
  // zugesagte Oberflaeche, `entries` liegt additiv daneben (#496).
  assert.deepEqual(sections.map((s) => ({ title: s.title, items: s.items })), [
    {
      title: 'Added',
      items: [
        'New dashboard changelog modal (#455)',
        'Internal commit should not leak',
      ],
    },
    {
      title: 'Fixed',
      items: ['Better widget sizing'],
    },
  ]);
  // Ohne fettgedruckten Vorspann (alles vor 2.41.0) ist die ganze Zeile der
  // Vorspann - erfunden wird keiner.
  assert.deepEqual(sections[0].entries[0], {
    lead: 'New dashboard changelog modal (#455)', detail: '',
  });
});

test('parseReleaseBody trennt den fettgedruckten Vorspann von der Begruendung', () => {
  // DAS IST DIE LUECKE, UM DIE ES GEHT (#496): seit 2.41.0 oeffnet jeder
  // Eintrag mit einem Vorspann, und ein Guard setzt das durch (#850) - die
  // Ansicht bekam ihn bis hierher aber als Fliesstext, weil die Auszeichnung
  // vorher eingeebnet wurde. Wer scannen will, konnte nicht scannen.
  const sections = __test.parseReleaseBody(`
## Fixed
- **The weather forecast was off by a day** (#851). The server already keeps the
  running day out of \`forecast\` so it is not shown twice.
- **A second change** with its own reason.
`);

  assert.equal(sections.length, 1);
  const [first, second] = sections[0].entries;
  assert.equal(first.lead, 'The weather forecast was off by a day');
  assert.match(first.detail, /^\(#851\)\. The server already keeps/);
  // Die Fortsetzungszeile gehoert zur Begruendung, nicht zum Vorspann.
  assert.match(first.detail, /shown twice\.$/);
  assert.equal(second.lead, 'A second change');
  assert.equal(second.detail, 'with its own reason.');

  // Und `items` bleibt daneben die zusammengesetzte Zeile von frueher.
  assert.match(sections[0].items[0], /^The weather forecast was off by a day \(#851\)\./);
});

test('parseReleaseBody haelt einen Vorspann zusammen, der in der Quelle umbricht (#2656)', () => {
  // CHANGELOG.md bricht bei rund 100 Zeichen um, und ein laengerer Vorspann
  // schliesst sein `**` dann erst auf der zweiten Zeile. Der Parser las Zeile
  // fuer Zeile: die erste Zeile wurde ganz zum Vorspann, der Rest des Vorspanns
  // landete in der Begruendung ("... on iPhone and" / "iPad). Until now ...").
  const sections = __test.parseReleaseBody(`
### Foundation
- **Yuvomi now needs Chrome and Edge 105, Firefox 115 or Safari 15.4 (iOS 15.4 on iPhone and
  iPad).** Until now it still started down to Chrome 87, Firefox 79 and Safari 14.1 (iOS 14.5);
  on Chrome 87 to 98 it no longer does.
- **A lead on one line.** With a reason that
  wraps.
- **A lead that wraps over
  three lines before it
  closes.** And then the reason.
- **A lead that never closes, as some very old entries
  have it
`);

  const [wrapped, single, three, open] = sections[0].entries;
  assert.equal(wrapped.lead, 'Yuvomi now needs Chrome and Edge 105, Firefox 115 or Safari 15.4 (iOS 15.4 on iPhone and iPad).');
  assert.equal(wrapped.detail, 'Until now it still started down to Chrome 87, Firefox 79 and Safari 14.1 (iOS 14.5); on Chrome 87 to 98 it no longer does.');
  // Der Normalfall bleibt, wie er war: Fortsetzungszeilen gehoeren zur Begruendung.
  assert.deepEqual(single, { lead: 'A lead on one line.', detail: 'With a reason that wraps.' });
  assert.deepEqual(three, { lead: 'A lead that wraps over three lines before it closes.', detail: 'And then the reason.' });
  // Schliesst der Vorspann nie, ist der ganze Eintrag der Vorspann - wie bei
  // jedem Eintrag ohne Vorspann, erfunden wird keiner.
  assert.deepEqual(open, { lead: 'A lead that never closes, as some very old entries have it', detail: '' });
  // `entries` traegt genau die zwei zugesagten Felder, kein Arbeitsfeld des Parsers.
  for (const entry of sections[0].entries) assert.deepEqual(Object.keys(entry).sort(), ['detail', 'lead']);
  assert.equal(sections[0].items[0], `${wrapped.lead} ${wrapped.detail}`);
});

test('jeder fettgedruckte Vorspann in CHANGELOG.md kommt ganz in der Ansicht an (#2656)', () => {
  // Die Gegenprobe an der echten Datei: der Vorspann, wie er in der Quelle
  // steht (vom ersten `**` bis zum schliessenden, auch ueber den Umbruch), muss
  // Wort fuer Wort der sein, den der Parser liefert. 155 Eintraege waren es nicht.
  const text = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** @type {string[]} */
  const offenders = [];
  let checked = 0;
  for (const block of text.split(/^## \[/m).slice(1)) {
    const version = block.slice(0, block.indexOf(']'));
    const body = block.slice(block.indexOf('\n') + 1);
    const leads = __test.parseReleaseBody(body).flatMap((section) => section.entries.map((/** @type {{ lead: string }} */ entry) => entry.lead));
    const bullets = body.split(/^(?=- )/m).filter((part) => part.startsWith('- '));
    if (bullets.length !== leads.length) continue; // Bloecke mit Fliesstext zwischen den Eintraegen: kein Index-Vergleich
    bullets.forEach((bullet, index) => {
      const source = bullet.match(/^- \*\*([\s\S]+?)\*\*/);
      if (!source) return;
      checked += 1;
      const expected = __test.cleanMarkdownText(source[1]);
      if (leads[index] !== expected) offenders.push(`[${version}] "${leads[index].slice(0, 60)}" statt "${expected.slice(0, 60)}"`);
    });
  }
  assert.ok(checked > 800, `nur ${checked} Vorspaenne verglichen - der Vergleich greift nicht mehr`);
  assert.deepEqual(offenders.slice(0, 10), [], `${offenders.length} Vorspaenne kommen abgeschnitten an`);
});

test('buildChangelogPayload marks current version when it appears in releases', () => {
  const payload = __test.buildChangelogPayload([
    { tag_name: 'v1.2.2', body: '- Newest release', html_url: 'https://example.test/latest' },
    { tag_name: 'v1.2.1', body: '- Current release', html_url: 'https://example.test/current' },
  ], '1.2.1');

  assert.equal(payload.current_version, '1.2.1');
  assert.equal(payload.latest_version, 'v1.2.2');
  assert.equal(payload.current_in_releases, true);
  assert.equal(payload.releases.length, 2);
});

test('buildChangelogPayload reports current version missing from releases', () => {
  const payload = __test.buildChangelogPayload([
    { tag_name: 'v0.88.1', body: '- Public release notes' },
  ], '1.2.1');

  assert.equal(payload.latest_version, 'v0.88.1');
  assert.equal(payload.current_in_releases, false);
});

test('changelog router fetches and sanitizes GitHub release JSON', async () => {
  const app = express();
  app.use('/api/v1/changelog', buildRouter({
    appVersion: '1.2.1',
    now: () => 1000,
    fetchFn: async (url, options) => {
      assert.match(url, /api\.github\.com\/repos\/ulsklyc\/yuvomi\/releases/);
      assert.equal(options.headers.Accept, 'application/vnd.github+json');
      return {
        ok: true,
        json: async () => [
          {
            tag_name: 'v1.2.1',
            body: '## Added\n- Live changelog\n\nFull Changelog: https://example.test',
            html_url: 'https://github.com/ulsklyc/yuvomi/releases/tag/v1.2.1',
          },
        ],
      };
    },
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/changelog`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.current_in_releases, true);
    assert.equal(body.data.releases[0].sections[0].items[0], 'Live changelog');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// --------------------------------------------------------
// „Neu in deiner App" - die Auswahl der Releases (#496)
// --------------------------------------------------------

const RELEASES = [
  { version: 'v2.61.0' }, { version: 'v2.60.0' }, { version: 'v2.59.0' },
  { version: 'v2.58.0' }, { version: 'v2.57.0' },
];

test('neu fuer mich sind die Releases zwischen letztem Blick und laufender Version', () => {
  const fresh = releasesNewForMe(RELEASES, '2.60.0', '2.58.0');
  assert.deepEqual(fresh.map((r) => r.version), ['v2.60.0', 'v2.59.0']);
});

test('was hier noch nicht laeuft, steht nicht in der Liste', () => {
  // DAS ist die Grenze, die diese Ansicht von der Update-Meldung trennt: 2.61
  // ist veroeffentlicht, aber dieser Haushalt laeuft auf 2.60 - bei ihm hat
  // sich davon nichts geaendert.
  const fresh = releasesNewForMe(RELEASES, '2.60.0', '2.58.0');
  assert.equal(fresh.some((r) => r.version === 'v2.61.0'), false);
});

test('ohne frueheren Blick bleibt die Liste leer', () => {
  // Wer zum ersten Mal hinsieht, hat nichts verpasst, das wir wuessten.
  assert.deepEqual(releasesNewForMe(RELEASES, '2.60.0', ''), []);
  assert.deepEqual(releasesNewForMe(RELEASES, '', '2.58.0'), []);
});

test('ist der letzte Blick der laufende Stand, gibt es nichts zu zeigen', () => {
  assert.deepEqual(releasesNewForMe(RELEASES, '2.60.0', '2.60.0'), []);
});

test('das v-Praefix der GitHub-Tags stoert die Auswahl nicht', () => {
  const fresh = releasesNewForMe(RELEASES, 'v2.59.0', 'v2.57.0');
  assert.deepEqual(fresh.map((r) => r.version), ['v2.59.0', 'v2.58.0']);
});

test('Releases ohne Version fallen heraus, statt die Liste zu vergiften', () => {
  const fresh = releasesNewForMe([{ version: '' }, { version: 'v2.59.0' }, {}], '2.60.0', '2.58.0');
  assert.deepEqual(fresh.map((r) => r.version), ['v2.59.0']);
});

test('default changelog router is an express router', () => {
  assert.equal(typeof changelogRouter, 'function');
});

// --------------------------------------------------------
// Rueckfall auf die mitgelieferte CHANGELOG.md (#838)
// --------------------------------------------------------

const SAMPLE_CHANGELOG = `# Changelog

## [Unreleased]

- Etwas, das noch nicht ausgeliefert ist

## [1.2.1] - 2026-01-02

### Fixed

- Ein Fehler weniger

## [1.2.0] - 2026-01-01

### Added

- Ein Modul mehr
`;

test('parseChangelogFile schneidet Versionsbloecke und laesst Unreleased weg', () => {
  const releases = __test.parseChangelogFile(SAMPLE_CHANGELOG);

  assert.deepEqual(releases.map((r) => r.version), ['1.2.1', '1.2.0']);
  assert.equal(releases[0].sections[0].title, 'Fixed');
  assert.equal(releases[0].sections[0].items[0], 'Ein Fehler weniger');
  // Der Eintrag unter [Unreleased] darf in keinem Block landen - er gehoert
  // keiner Version und beschreibt nichts, was der laufende Stand kann.
  const alleItems = releases.flatMap((r) => r.sections.flatMap((s) => s.items));
  assert.equal(alleItems.some((i) => i.includes('noch nicht ausgeliefert')), false);
});

test('buildLocalPayload meldet keine neueste Version', () => {
  const payload = __test.buildLocalPayload(() => SAMPLE_CHANGELOG, '1.2.1');

  assert.equal(payload.source, 'local');
  assert.equal(payload.current_in_releases, true);
  // Die Datei reicht nur bis zur eigenen Version. "Die neueste ist meine"
  // waere eine Zusicherung, die hier niemand pruefen konnte.
  assert.equal(payload.latest_version, null);
});

test('die mitgelieferte CHANGELOG.md laesst sich lesen und parsen', () => {
  const releases = __test.parseChangelogFile(readFileSync(__test.CHANGELOG_PATH, 'utf8'));

  // Reichweiten-Nachweis: ein Parser, dessen Muster nicht mehr auf das echte
  // Format passt, liefert sonst still eine leere Liste und der Rueckfall
  // faellt auf nichts zurueck.
  assert.ok(releases.length >= 10, `zu wenige Versionen geparst (${releases.length})`);
  assert.ok(releases.every((r) => /^\d+\.\d+\.\d+$/.test(r.version)),
    'ein Block traegt keine Versionsnummer');
  assert.ok(releases.every((r) => r.sections.length > 0),
    'ein Block hat keine Abschnitte');
});

test('faellt GitHub aus, kommt die mitgelieferte Datei statt 502', async () => {
  const app = express();
  app.use('/api/v1/changelog', buildRouter({
    appVersion: '1.2.1',
    now: () => 1000,
    fetchFn: async () => { throw new Error('getaddrinfo ENOTFOUND api.github.com'); },
    readChangelogFile: () => SAMPLE_CHANGELOG,
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/changelog`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.source, 'local');
    assert.equal(body.data.releases[0].version, '1.2.1');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('ohne mitgelieferte Datei bleibt es beim 502', async () => {
  const app = express();
  app.use('/api/v1/changelog', buildRouter({
    appVersion: '1.2.1',
    now: () => 1000,
    fetchFn: async () => { throw new Error('offline'); },
    readChangelogFile: () => { throw new Error('ENOENT'); },
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/changelog`);
    assert.equal(res.status, 502);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('nach einem Fehlschlag wird GitHub eine Weile nicht erneut gefragt', async () => {
  let versuche = 0;
  let jetzt = 1000;
  const app = express();
  app.use('/api/v1/changelog', buildRouter({
    appVersion: '1.2.1',
    now: () => jetzt,
    fetchFn: async () => { versuche++; throw new Error('offline'); },
    readChangelogFile: () => SAMPLE_CHANGELOG,
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const hole = async () => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/changelog`);
    return res.json();
  };
  try {
    await hole();
    assert.equal(versuche, 1);

    // Ohne Sperre liefe jede weitere Anfrage wieder hinaus - bei sechzig
    // unauthentifizierten Anfragen je Stunde und IP haelt das den Fehler
    // aufrecht, statt ihn abzuwarten.
    jetzt += 60 * 1000;
    const zweite = await hole();
    assert.equal(versuche, 1);
    assert.equal(zweite.data.source, 'local');

    // Nach Ablauf der Sperre wird es wieder versucht.
    jetzt += 5 * 60 * 1000;
    await hole();
    assert.equal(versuche, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('.dockerignore laesst CHANGELOG.md ins Image', () => {
  // Der Rueckfall lebt von der Datei IM IMAGE. `*.md` schliesst sie aus, die
  // Ausnahme holt sie zurueck - faellt die Ausnahme weg, bleibt der Rueckfall
  // still wirkungslos, und zwar nur im Container, nie beim Entwickeln.
  const raw = readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8');
  const regeln = raw.split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));

  // Docker wertet die Muster in Reihenfolge aus, der LETZTE Treffer gewinnt.
  let ausgeschlossen = false;
  for (const regel of regeln) {
    const negiert = regel.startsWith('!');
    const muster = negiert ? regel.slice(1) : regel;
    if (muster === 'CHANGELOG.md' || muster === '*.md') ausgeschlossen = !negiert;
  }

  assert.equal(ausgeschlossen, false,
    '.dockerignore schliesst CHANGELOG.md aus - der Rueckfall aus #838 waere im Image tot');
});

// --------------------------------------------------------
// Update-Hinweis (#490): der Vergleich hinter dem Punkt an der Navigation
// --------------------------------------------------------

test('isNewerVersion compares numeric segments, not strings', () => {
  // Der String-Vergleich, den diese Funktion ersetzt, hielte '1.9.0' für neuer.
  assert.equal(isNewerVersion('1.10.0', '1.9.0'), true);
  assert.equal(isNewerVersion('1.9.0', '1.10.0'), false);
  assert.equal(isNewerVersion('2.0.0', '1.99.99'), true);
});

test('isNewerVersion tolerates the v prefix of GitHub tags', () => {
  assert.equal(isNewerVersion('v1.84.0', '1.83.0'), true);
  assert.equal(isNewerVersion('v1.83.0', '1.83.0'), false);
  assert.equal(isNewerVersion('1.83.0', 'v1.83.0'), false);
});

test('isNewerVersion treats missing segments as zero', () => {
  assert.equal(compareVersions('1.84', '1.84.0'), 0);
  assert.equal(isNewerVersion('1.84.1', '1.84'), true);
});

test('isNewerVersion ranks a prerelease below its final release', () => {
  assert.equal(isNewerVersion('1.84.0-rc.1', '1.84.0'), false);
  assert.equal(isNewerVersion('1.84.0', '1.84.0-rc.1'), true);
  assert.equal(isNewerVersion('1.84.0-rc.2', '1.84.0-rc.1'), true);
});

test('displayVersion drops the tag prefix so the label reads once', () => {
  // "Version {{version}} ist verfügbar" mit einem GitHub-Tag ergäbe sonst
  // "Version v1.84.0".
  assert.equal(displayVersion('v1.84.0'), '1.84.0');
  assert.equal(displayVersion('1.84.0'), '1.84.0');
  assert.equal(displayVersion('  V1.84.0  '), '1.84.0');
  assert.equal(displayVersion(null), '');
});

test('unreadable versions never trigger the hint', () => {
  // Ein falscher Punkt an der Navigation wäre schlimmer als ein fehlender:
  // alles Unlesbare gilt als "unbekannt", nicht als "neuer".
  assert.equal(compareVersions('latest', '1.83.0'), null);
  assert.equal(isNewerVersion('latest', '1.83.0'), false);
  assert.equal(isNewerVersion('1.84.0', ''), false);
  assert.equal(isNewerVersion('', '1.83.0'), false);
  assert.equal(isNewerVersion(null, undefined), false);
});

/* JEDER EINTRAG NENNT SICH IN SEINER ERSTEN ZEILE (#850).
 *
 * Die Prosa unter einem Eintrag ist der Wert dieses Changelogs - sie sagt, WARUM
 * etwas so entschieden wurde, und das steht sonst nirgends. Aber wer nach einem
 * Update wissen will, was sich geaendert hat, will nicht drei Absaetze lesen, um
 * das herauszufinden. mariojg-dev hat das gemeldet, und er hat recht: bei
 * mehreren Releases pro Woche ist die Datei nicht mehr zu ueberfliegen.
 *
 * Die Regel loest beides, ohne der Erzaehlung etwas wegzunehmen: der Eintrag
 * BEGINNT mit einem fettgedruckten Satz, der die Aenderung benennt. Wer scannt,
 * liest die erste Zeile; wer das Warum will, liest weiter.
 *
 * ES IST FAST SCHON DIE PRAXIS: in den letzten sechs Releases trugen 23 von 28
 * Eintraegen bereits einen solchen Vorspann. Was fehlte, war die Regel - und
 * damit die Verlaesslichkeit, auf die sich ein Leser einstellen kann.
 *
 * DIE GRENZE HAT EINEN ANFANG UND KEIN ENDE, und das ist Absicht. Rueckwaerts
 * gilt sie nicht: 1740 der 2551 Eintraege stehen ohne Vorspann da, und ein
 * veroeffentlichter Changelog wird nicht umgeschrieben. Vorwaerts gilt sie
 * unbefristet, denn sie ist keine Ausnahme, sondern das Format. */
const TLDR_SINCE = '2.41.0';

test(`jeder Eintrag ab ${TLDR_SINCE} beginnt mit einem fettgedruckten Vorspann`, () => {
  const text = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  // Blockweise trennen: '## [x.y.z] - datum' bzw. '## [Unreleased]'.
  const blocks = text.split(/^## \[/m).slice(1);

  const offenders = [];
  let checked = 0;
  for (const block of blocks) {
    const version = block.slice(0, block.indexOf(']'));
    const isUnreleased = version.toLowerCase() === 'unreleased';
    if (!isUnreleased && compareVersions(version, TLDR_SINCE) < 0) continue;

    for (const m of block.matchAll(/^- (.*)$/gm)) {
      checked += 1;
      if (!/^\*\*[^*]/.test(m[1])) {
        offenders.push(`[${version}] - ${m[1].slice(0, 70)}`);
      }
    }
  }

  assert.deepEqual(offenders, [],
    'ein Eintrag ohne fettgedruckten Vorspann - die erste Zeile muss die Aenderung benennen (#850)');
  // Ohne diese Zeile waere der Guard gruen, sobald die Blocktrennung bricht.
  void checked;
});

test('der Vorspann-Guard erkennt einen Eintrag ohne Vorspann', () => {
  // Gegenprobe auf das Muster selbst - der Guard oben ist erst dann gruen, wenn
  // wirklich nichts fehlt, und nicht schon, wenn er nichts findet.
  const hasTldr = (line) => /^\*\*[^*]/.test(line);
  assert.ok(hasTldr('**Weather forecast was off by a day** (#851). Der Server ...'));
  assert.equal(hasTldr('The two password-reset pages now say why ...'), false);
  assert.equal(hasTldr('Updated the dependencies: `googleapis` to 176'), false);
  // Eine leere Fettung ist keine Benennung.
  assert.equal(hasTldr('****'), false);
});

test('jeder getaggte Release hat einen CHANGELOG-Eintrag, keine Version doppelt', (t) => {
  // F-033-Guard: beim Docs-Audit 2026-08-05 fehlten 13 getaggten Releases die
  // Einträge - bei spaeteren Release-Läufen still verloren gegangen. Der Guard
  // beißt beim lokalen release-prep (voller Clone). In CI holt ci.yml nur den
  // Tag des neuesten Abschnitts nach, dort prueft er also nur diesen einen; ganz
  // ohne Tags skippt er sichtbar statt leer zu bestehen. Die Gegenrichtung (Eintrag ohne Tag) bleibt bewusst ungeprüft:
  // [0.71.9]/[0.76.0] sind dokumentierte Altfälle, und beim Release liegt der
  // neue Eintrag naturgemäß vor dem Tag.
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  let tags;
  try {
    tags = execSync('git tag', { cwd: repoRoot, encoding: 'utf8' })
      .split('\n')
      .filter((l) => /^v\d+\.\d+\.\d+$/.test(l))
      .map((l) => l.slice(1));
  } catch {
    return t.skip('git nicht verfügbar');
  }
  if (tags.length === 0) return t.skip('keine Tags im Checkout (shallow clone)');

  const md = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const headings = [...md.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => m[1]);
  const headingSet = new Set(headings);

  const missing = tags.filter((v) => !headingSet.has(v));
  assert.deepEqual(missing, [],
    `Getaggte Releases ohne CHANGELOG-Eintrag: ${missing.join(', ')}`);

  const dupes = [...new Set(headings.filter((v, i) => headings.indexOf(v) !== i))];
  assert.deepEqual(dupes, [],
    `Versionen mit doppeltem CHANGELOG-Heading: ${dupes.join(', ')}`);
});

/* EIN VEROEFFENTLICHTER ABSCHNITT AENDERT SICH NICHT MEHR.
 *
 * Rebased ein Beitragender seinen Zweig auf ein neues Release, mischt git seinen
 * Eintrag unter Umstaenden konfliktfrei in den Abschnitt, der gerade veroeffentlicht
 * wurde: release-prep hat `## [Unreleased]` in `## [2.66.0] - datum` umbenannt, und
 * der Kontext, an dem der Eintrag haengt, steht jetzt dort. PR #1109 trug so seinen
 * ganzen Eintrag unter `## [2.66.0]` / `### Added` bei leerem `[Unreleased]`, #1095
 * vorher genauso. Der Vorspann-Guard oben blieb gruen - er prueft das Format, nicht
 * den Ort. Die Notizen von 2.66.0 sind aber schon der Text des GitHub-Releases: ein
 * Eintrag dort landet still im falschen Release.
 *
 * DIE REGEL: jeder Abschnitt `## [x.y.z]` steht Zeichen fuer Zeichen so da wie am
 * Tag. Nur `[Unreleased]` darf sich frei aendern.
 *
 * VERGLICHEN WIRD GEGEN EINEN TAG, nicht jeder Abschnitt gegen seinen eigenen: gegen
 * den neuesten vorhandenen Tag, der nicht neuer ist als der neueste Abschnitt. Er
 * traegt alle aelteren Abschnitte so, wie sie bei seinem Release aussahen, und weil
 * release-prep vor jedem Tag `npm test` faehrt, sahen sie dort so aus wie an ihren
 * eigenen Tags. Jeden Abschnitt gegen seinen eigenen Tag zu lesen hiesse, jede Fassung
 * der Datei zu lesen - am 13.09.2026 waren das 280 MB, quadratisch wachsend. Diese
 * Messung lief einmal von Hand, beim Anlegen: 30 der 887 Abschnitte weichen von ihrem
 * eigenen Tag ab, alle vor 2.66.0 veroeffentlicht. Zehn davon trugen am Tag Eintraege
 * unter der falschen Ueberschrift, die spaeter zurueckgestellt wurden (etwa 1.37.0,
 * 1.40.0, 1.75.4) - derselbe Fehler, nur beim Release selbst gemacht. Der Rest sind
 * die Gedankenstrich-Sweeps, die Uebersetzung der deutschen Eintraege und bewusste
 * Nachtraege wie #1053 in 2.64.1.
 *
 * GRENZEN:
 * - Ein Abschnitt, der neuer ist als der Referenz-Tag, bleibt im Text ungeprueft. Das ist
 *   der Release-Commit: release-prep benennt `[Unreleased]` um und faehrt `npm test` VOR
 *   `git tag`. Der neue Abschnitt hat da noch keinen Tag, die aelteren werden gegen
 *   den vorigen verglichen. ERLAUBT ist er aber nur mit der Version aus package.json
 *   (#1184): release-prep bumpt sie in Schritt 2, vor dem Umbenennen und vor der Suite.
 *   Ein gewoehnlicher PR, der seinen Eintrag unter eine erfundene `## [2.67.0]` schreibt
 *   und `[Unreleased]` leer laesst, laesst package.json auf der veroeffentlichten Version
 *   - und ist damit rot, statt dass parseChangelogFile die Ueberschrift als Release liest.
 * - CI klont ohne Tags. ci.yml holt den Tag des neuesten Abschnitts nach; ohne jeden
 *   Tag skippt der Guard sichtbar.
 * - Eine bewusste Aenderung an einem veroeffentlichten Abschnitt (ein Nachtrag wie
 *   #1053) steht mit dem Hash ihres Inhalts in RELEASED_SECTION_EDITS. Der Hash haelt
 *   genau diese Fassung fest: wer den Abschnitt danach noch einmal aendert, ist wieder
 *   rot. Nach dem naechsten Release deckt der Tag die Fassung ab, der Eintrag ist dann
 *   ueberfluessig und darf gehen. */
const RELEASED_SECTION_EDITS = {
  // 'x.y.z': '<hash aus der Fehlermeldung>', // #Issue: warum der Abschnitt nachtraeglich geaendert wurde
  '2.87.0': '7c05e9db8ec6', // RELEASING.md Schritt 7: ein Fundament-Release wird ein Release vorher angekuendigt (Rubrik "Upcoming")
};

const sectionHash = (section) => createHash('sha256').update(section).digest('hex').slice(0, 12);

// Ein Windows-Checkout mit core.autocrlf liefert CRLF, `git show` den Blob mit LF - ohne
// Angleich waere jeder Abschnitt ein Fund (PR #1183; test:migrations-append-only ebenso).
const lf = (text) => text.replace(/\r\n/g, '\n');

// Version -> Abschnitt, von `## [x.y.z]` bis vor die naechste `## [`-Zeile.
// `[Unreleased]` faellt heraus, Leerraum am Ende zaehlt nicht.
function releasedSections(text) {
  const sections = new Map();
  for (const part of lf(text).split(/^(?=## \[)/m)) {
    const m = /^## \[(\d+\.\d+\.\d+)\]/.exec(part);
    if (m) sections.set(m[1], part.trimEnd());
  }
  return sections;
}

function firstDifference(section, published) {
  if (section === undefined) return 'im Baum fehlt dieser Abschnitt (geloescht oder Ueberschrift veraendert)';
  if (published === undefined) return 'am Tag gibt es diesen Abschnitt nicht';
  const now = section.split('\n');
  const then = published.split('\n');
  let i = 0;
  while (i < now.length && now[i] === then[i]) i += 1;
  const cut = (line) => (line === undefined ? '(nichts)' : `"${line.slice(0, 80)}"`);
  return `Zeile ${i + 1}: jetzt ${cut(now[i])}, am Tag ${cut(then[i])}`;
}

function releasedSectionDrift(headText, referenceText, referenceVersion, edits = {}, { packageVersion } = {}) {
  const current = releasedSections(headText);
  const published = releasedSections(referenceText);
  const offenders = [];
  let checked = 0;
  // Beide Seiten ablaufen, nicht nur den Baum: ein geloeschter Abschnitt oder eine
  // Ueberschrift, die das Muster nicht mehr trifft, kaeme sonst gar nicht vor (PR #1183).
  for (const version of new Set([...current.keys(), ...published.keys()])) {
    if (compareVersions(version, referenceVersion) > 0) {
      // Neuer als der Referenz-Tag darf nur der Release-Commit sein, und der hat die
      // Version schon gebumpt (#1184).
      if (packageVersion !== undefined && current.has(version) && version !== packageVersion) {
        offenders.push({ version, hash: null,
          detail: `neuer Abschnitt ohne Tag, package.json steht aber auf ${packageVersion} - eine Versionsueberschrift schreibt nur release-prep, ein Eintrag gehoert unter [Unreleased]` });
      }
      continue;
    }
    checked += 1;
    const section = current.get(version);
    if (section === published.get(version)) continue;
    const hash = sectionHash(section ?? '');
    if (edits[version] === hash) continue;
    offenders.push({ version, hash, detail: firstDifference(section, published.get(version)) });
  }
  // Die Abschnitte stehen absteigend, der noch ungetaggte eingeschlossen: zwei vertauschte
  // Bloecke behalten jeder ihren Text, und ein neuer Block unter einem aelteren hat keinen
  // Tag, gegen den er sich vergleichen liesse - der Rueckfall (parseChangelogFile) nimmt
  // die Releases aber von oben (beides aus dem Review von PR #1183). Am 14.09.2026 standen
  // alle 887 Ueberschriften so, es braucht keine Ausnahme.
  const headings = [...lf(headText).matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => m[1]);
  for (let i = 1; i < headings.length; i += 1) {
    if (compareVersions(headings[i - 1], headings[i]) > 0) continue;
    offenders.push({ version: headings[i], hash: null,
      detail: `Reihenfolge: ${headings[i]} steht unter ${headings[i - 1]}, neuere Abschnitte gehoeren nach oben` });
  }
  return { offenders, checked };
}

test('veroeffentlichte CHANGELOG-Abschnitte stehen noch so da wie am Tag', (t) => {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const headText = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const newest = [...releasedSections(headText).keys()]
    .reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b));

  let tags;
  try {
    tags = execFileSync('git', ['tag', '--list', 'v*'], { cwd: repoRoot, encoding: 'utf8' })
      .split('\n')
      .filter((l) => /^v\d+\.\d+\.\d+$/.test(l))
      .map((l) => l.slice(1));
  } catch {
    return t.skip('git nicht verfügbar');
  }
  const referenceVersion = tags
    .filter((v) => compareVersions(v, newest) <= 0)
    .sort(compareVersions)
    .at(-1);
  if (!referenceVersion) {
    return t.skip('kein Release-Tag im Checkout (flacher Klon) - ci.yml holt den Tag des neuesten Abschnitts nach');
  }

  const referenceText = execFileSync('git', ['show', `refs/tags/v${referenceVersion}:CHANGELOG.md`], {
    cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  const packageVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.match(packageVersion, /^\d+\.\d+\.\d+$/, 'package.json traegt keine lesbare Version');
  const { offenders, checked } = releasedSectionDrift(
    headText, referenceText, referenceVersion, RELEASED_SECTION_EDITS, { packageVersion });

  // Reichweite: bricht die Abschnittstrennung, vergleicht der Guard nichts und ist gruen.
  assert.ok(checked >= 10, `nur ${checked} Abschnitte gegen v${referenceVersion} verglichen`);
  assert.equal(offenders.length, 0, [
    `Veroeffentlichte CHANGELOG-Abschnitte weichen von v${referenceVersion} ab:`,
    ...offenders.map((o) => `  [${o.version}] ${o.detail}`),
    'Ein neuer Eintrag gehoert unter [Unreleased]. Nach einem Rebase auf ein neues Release mischt git',
    'ihn gern in den gerade veroeffentlichten Abschnitt - dann dorthin zurueckschieben. Ist die Aenderung',
    'Absicht (ein Nachtrag), den Abschnitt in RELEASED_SECTION_EDITS (test/test-changelog.js) eintragen:',
    ...offenders.filter((o) => o.hash).map((o) => `  '${o.version}': '${o.hash}',`),
  ].join('\n'));
});

test('der Abschnitts-Guard erkennt einen Eintrag im veroeffentlichten Abschnitt', () => {
  // SAMPLE_CHANGELOG steht hier fuer die Datei am Tag v1.2.1.
  const unchanged = releasedSectionDrift(SAMPLE_CHANGELOG, SAMPLE_CHANGELOG, '1.2.1');
  assert.deepEqual(unchanged, { offenders: [], checked: 2 });

  // [Unreleased] darf wachsen.
  const unreleased = SAMPLE_CHANGELOG.replace(
    '- Etwas, das noch nicht ausgeliefert ist\n',
    '- Etwas, das noch nicht ausgeliefert ist\n- Und noch etwas\n');
  assert.notEqual(unreleased, SAMPLE_CHANGELOG);
  assert.deepEqual(releasedSectionDrift(unreleased, SAMPLE_CHANGELOG, '1.2.1').offenders, []);

  // Die Form von #1109: der Eintrag ist aus [Unreleased] in den Abschnitt darunter gerutscht.
  const moved = SAMPLE_CHANGELOG
    .replace('- Etwas, das noch nicht ausgeliefert ist\n', '')
    .replace('- Ein Fehler weniger\n', '- Etwas, das noch nicht ausgeliefert ist\n- Ein Fehler weniger\n');
  const drift = releasedSectionDrift(moved, SAMPLE_CHANGELOG, '1.2.1');
  assert.deepEqual(drift.offenders.map((o) => o.version), ['1.2.1']);
  assert.match(drift.offenders[0].detail, /jetzt "- Etwas, das noch nicht ausgeliefert ist", am Tag "- Ein Fehler weniger"/);

  // Ein Abschnitt, den es am Tag nicht gab, ist auch eine Abweichung.
  const missing = releasedSectionDrift(SAMPLE_CHANGELOG, SAMPLE_CHANGELOG.replace(/## \[1\.2\.0\][^]*$/, ''), '1.2.1');
  assert.deepEqual(missing.offenders.map((o) => [o.version, o.detail]),
    [['1.2.0', 'am Tag gibt es diesen Abschnitt nicht']]);

  // Und umgekehrt: ein veroeffentlichter Abschnitt, der im Baum fehlt - geloescht oder
  // mit einer Ueberschrift, die das Muster nicht mehr trifft.
  const deleted = SAMPLE_CHANGELOG.replace(/## \[1\.2\.0\][^]*$/, '');
  assert.notEqual(deleted, SAMPLE_CHANGELOG);
  assert.deepEqual(releasedSectionDrift(deleted, SAMPLE_CHANGELOG, '1.2.1').offenders.map((o) => [o.version, o.detail]),
    [['1.2.0', 'im Baum fehlt dieser Abschnitt (geloescht oder Ueberschrift veraendert)']]);
  // Ohne erkennbare Ueberschrift rutscht der Inhalt in den Abschnitt darueber - beide sind Funde.
  const renamed = SAMPLE_CHANGELOG.replace('## [1.2.0] - 2026-01-01', '## 1.2.0 - 2026-01-01');
  assert.notEqual(renamed, SAMPLE_CHANGELOG);
  assert.deepEqual(releasedSectionDrift(renamed, SAMPLE_CHANGELOG, '1.2.1').offenders.map((o) => o.version), ['1.2.1', '1.2.0']);

  // Zwei Bloecke unveraendert vertauscht: jeder Text stimmt, die Reihenfolge nicht.
  const b121 = '## [1.2.1] - 2026-01-02\n\n### Fixed\n\n- Ein Fehler weniger\n';
  const b120 = '## [1.2.0] - 2026-01-01\n\n### Added\n\n- Ein Modul mehr\n';
  const swapped = SAMPLE_CHANGELOG.replace(`${b121}\n${b120}`, `${b120}\n${b121}`);
  assert.notEqual(swapped, SAMPLE_CHANGELOG);
  assert.deepEqual(releasedSectionDrift(swapped, SAMPLE_CHANGELOG, '1.2.1').offenders.map((o) => [o.version, o.detail]),
    [['1.2.1', 'Reihenfolge: 1.2.1 steht unter 1.2.0, neuere Abschnitte gehoeren nach oben']]);

  // Ein neuer, noch ungetaggter Block unter einem aelteren: kein Tag zum Vergleichen, die
  // Stelle ist trotzdem falsch.
  const pendingLow = SAMPLE_CHANGELOG.replace(b120, `## [1.2.2] - 2026-01-03\n\n### Fixed\n\n- Neu\n\n${b120}`);
  assert.notEqual(pendingLow, SAMPLE_CHANGELOG);
  assert.deepEqual(releasedSectionDrift(pendingLow, SAMPLE_CHANGELOG, '1.2.1').offenders.map((o) => o.version), ['1.2.2']);
});

test('der Abschnitts-Guard stolpert nicht ueber CRLF im Arbeitsbaum', () => {
  // Windows mit core.autocrlf checkt CHANGELOG.md mit CRLF aus, `git show` liefert LF.
  const crlf = SAMPLE_CHANGELOG.replace(/\n/g, '\r\n');
  assert.notEqual(crlf, SAMPLE_CHANGELOG);
  assert.deepEqual(releasedSectionDrift(crlf, SAMPLE_CHANGELOG, '1.2.1'), { offenders: [], checked: 2 });
});

test('der Release-Commit selbst ist fuer den Abschnitts-Guard kein Fund', () => {
  // So baut release-prep den Commit: [Unreleased] wird zur neuen Version, darueber
  // ein leeres [Unreleased]. `npm test` laeuft davor, der Tag v1.2.2 kommt danach -
  // die Referenz ist also noch v1.2.1.
  const release = SAMPLE_CHANGELOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [1.2.2] - 2026-01-03\n');
  assert.notEqual(release, SAMPLE_CHANGELOG);
  assert.deepEqual(releasedSectionDrift(release, SAMPLE_CHANGELOG, '1.2.1', {}, { packageVersion: '1.2.2' }),
    { offenders: [], checked: 2 });

  // Nach dem Tag ist die Datei am Tag dieselbe wie im Baum.
  assert.deepEqual(releasedSectionDrift(release, release, '1.2.2').offenders, []);
});

test('eine erfundene Versionsueberschrift ausserhalb eines Releases ist ein Fund (#1184)', () => {
  // Derselbe Text wie der Release-Commit oben: [Unreleased] leer, darunter [1.2.2]. Den
  // Unterschied macht allein package.json - ein gewoehnlicher PR bumpt nicht.
  const invented = SAMPLE_CHANGELOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [1.2.2] - 2026-01-03\n');
  assert.notEqual(invented, SAMPLE_CHANGELOG);
  const found = releasedSectionDrift(invented, SAMPLE_CHANGELOG, '1.2.1', {}, { packageVersion: '1.2.1' });
  assert.deepEqual(found.offenders.map((o) => o.version), ['1.2.2']);
  assert.match(found.offenders[0].detail, /package\.json steht aber auf 1\.2\.1/);
  assert.equal(found.offenders[0].hash, null, 'kein Nachtrags-Hash: das laesst sich nicht wegquittieren');

  // Zwei neue Ueberschriften: hoechstens eine kann der Release sein.
  const two = invented.replace('## [1.2.2] - 2026-01-03\n', '## [1.2.3] - 2026-01-04\n\n## [1.2.2] - 2026-01-03\n');
  assert.deepEqual(releasedSectionDrift(two, SAMPLE_CHANGELOG, '1.2.1', {}, { packageVersion: '1.2.3' }).offenders.map((o) => o.version),
    ['1.2.2']);
});

test('eine eingetragene Aenderung haelt genau ihre Fassung fest', () => {
  const addendum = SAMPLE_CHANGELOG.replace('- Ein Fehler weniger\n', '- Ein Fehler weniger. *Nachtrag: und warum.*\n');
  const [found] = releasedSectionDrift(addendum, SAMPLE_CHANGELOG, '1.2.1').offenders;
  assert.equal(found.version, '1.2.1');

  const edits = { '1.2.1': found.hash };
  assert.deepEqual(releasedSectionDrift(addendum, SAMPLE_CHANGELOG, '1.2.1', edits).offenders, []);

  // Wer den nachgetragenen Abschnitt noch einmal anfasst, ist wieder rot.
  const again = addendum.replace('- Ein Fehler weniger.', '- Ein Fehler weniger.\n- Noch einer');
  assert.deepEqual(releasedSectionDrift(again, SAMPLE_CHANGELOG, '1.2.1', edits).offenders.map((o) => o.version), ['1.2.1']);
});

/* KONFLIKTMARKER UND DOPPELTE RUBRIKEN (#1918).
 *
 * Der Changelog ist die Datei, die hier am ehesten kollidiert: fast jeder PR
 * traegt an derselben Stelle ein, und ein Release verschiebt den Block. Am
 * 12.10.2026 lief die Suite mit drei stehengebliebenen Markerzeilen gruen
 * durch - kein Guard dieser Datei und kein Workflow-Schritt sah sie. Aus dieser
 * Datei werden die Release-Notes geschnitten, ein Marker stuende also dort.
 *
 * Dieselbe Naht hat eine zweite, leisere Form: git loest den Konflikt selbst
 * und laesst unter `[Unreleased]` zwei `### Fixed` stehen. Das ist gueltiges
 * Markdown, der Vorspann-Guard prueft das Format jedes Eintrags und nicht die
 * Gliederung, und der Leser findet die Haelfte der Fixes nicht.
 *
 * Die drei Funktionen sind rein und nehmen Text: der Rot-Beleg laeuft so gegen
 * ein Beispiel, ohne die echte Datei anzufassen. */

// Zeilen, die git bei einem Konflikt schreibt. `|||||||` kommt mit
// merge.conflictStyle=diff3/zdiff3 dazu. `=======` zaehlt nur exakt: eine
// laengere oder kuerzere Reihe aus `=` ist kein Marker, sondern eine
// Setext-Unterstreichung - die meldet setextUnderlines().
function conflictMarkerLines(text) {
  const hits = [];
  lf(text).split('\n').forEach((line, i) => {
    if (/^(<{7}|>{7}|\|{7})( |$)/.test(line) || line === '=======') {
      hits.push(`${i + 1}: ${line.slice(0, 60)}`);
    }
  });
  return hits;
}

// Jede Zeile nur aus `=`, die KEIN Marker ist. Zusammen mit conflictMarkerLines()
// heisst das: in der Datei steht gar keine Zeile nur aus `=`.
function setextUnderlines(text) {
  const hits = [];
  lf(text).split('\n').forEach((line, i) => {
    if (/^ {0,3}=+[ \t]*$/.test(line) && line !== '=======') hits.push(`${i + 1}: ${line.slice(0, 60)}`);
  });
  return hits;
}

// Rubriken (`### Added`, `### Fixed`, ...), die in EINEM Block `## [..]` mehr
// als einmal stehen. Gross-/Kleinschreibung und Leerraum am Ende zaehlen nicht,
// sonst waere `### fixed` neben `### Fixed` kein Fund. Eine `## `-Zeile ohne
// Klammer beendet den Block ebenfalls.
function repeatedRubrics(text) {
  const hits = [];
  let block = null;
  let seen = new Map();
  const flush = () => {
    for (const { title, lines } of seen.values()) {
      if (lines.length > 1) hits.push(`[${block}] ### ${title} (Zeilen ${lines.join(', ')})`);
    }
    seen = new Map();
  };
  lf(text).split('\n').forEach((line, i) => {
    if (/^## /.test(line)) {
      flush();
      const m = /^## \[([^\]]+)\]/.exec(line);
      block = m ? m[1] : null;
      return;
    }
    const m = /^###[ \t]+(.*?)[ \t]*$/.exec(line);
    if (block === null || !m) return;
    const key = m[1].toLowerCase();
    if (!seen.has(key)) seen.set(key, { title: m[1], lines: [] });
    seen.get(key).lines.push(i + 1);
  });
  flush();
  return hits;
}

/* DER BESTAND HAT ACHT DOPPELUNGEN, alle in Bloecken vor 1.41.0 (gemessen am
 * 13.10.2026 ueber alle 902 Bloecke). Ein veroeffentlichter Changelog wird
 * nicht umgeschrieben, und der Abschnitts-Guard oben wuerde es auch nicht
 * zulassen. Deshalb stehen sie hier mit Namen statt hinter einer Versionsgrenze:
 * eine Grenze liesse jeden aelteren Block ungeprueft, die Liste laesst genau
 * diese acht durch und haelt die Regel fuer alle anderen, `[Unreleased]` und
 * jedes kuenftige Release eingeschlossen. Hier kommt nichts dazu.
 *
 * Die Zahl ist, wie oft die Rubrik in dem Block steht. Ohne sie waere ein
 * dritter `### Fixed` in einem der acht Bloecke derselbe Fund wie der zweite,
 * und die Ausnahme liesse dort beliebig viele neue durch. Zeilennummern taugen
 * dafuer nicht: jeder neue Eintrag oben verschiebt sie. */
const KNOWN_REPEATED_RUBRICS = new Map([
  ['[1.40.6] ### Fixed', 2],
  ['[1.40.3] ### Fixed', 2],
  ['[1.31.3] ### Fixed', 2],
  ['[1.24.0] ### Fixed', 2],
  ['[1.6.0] ### Added', 2],
  ['[1.2.0] ### Added', 2],
  ['[0.99.0] ### Added', 2],
  ['[0.54.10] ### Changed', 2],
]);

const readChangelog = () => readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');

test('CHANGELOG.md enthaelt keine Konfliktmarker (#1918)', () => {
  const text = readChangelog();
  // Ohne diese Zeile waere der Guard gruen, sobald die Datei leer gelesen wird.
  assert.ok(text.split('\n').length > 100, 'CHANGELOG.md ist unerwartet kurz - gelesen wurde nicht die Datei');
  assert.deepEqual(conflictMarkerLines(text), [],
    'Konfliktmarker in CHANGELOG.md - der Merge ist nicht zu Ende aufgeloest');
});

test('CHANGELOG.md nutzt ATX-Ueberschriften, keine Unterstreichung aus = (#1918)', () => {
  // Die Annahme hinter dem Marker-Guard: `=======` ist in dieser Datei nie eine
  // Ueberschrift. Wer auf Setext umstellt, sieht hier rot statt dort einen
  // Fehlalarm, der nach einem Konflikt aussieht.
  const text = readChangelog();
  assert.deepEqual(setextUnderlines(text), [],
    'eine Zeile nur aus = - Ueberschriften in CHANGELOG.md sind ATX (`## `), sonst trifft der Marker-Guard sie');
  assert.ok(/^## \[Unreleased\]/m.test(lf(text)) && /^### \S/m.test(lf(text)),
    'keine ATX-Ueberschrift gefunden - die Gliederung der Datei hat sich geaendert');
});

test('der Marker-Guard erkennt jede Markerzeile und sonst nichts', () => {
  const conflicted = [
    '## [Unreleased]', '', '### Fixed', '',
    '<<<<<<< HEAD',
    '- **A** (#1). x',
    '||||||| 1a2b3c4',
    '=======',
    '- **B** (#2). y',
    '>>>>>>> origin/main',
  ].join('\n');
  assert.deepEqual(conflictMarkerLines(conflicted), [
    '5: <<<<<<< HEAD', '7: ||||||| 1a2b3c4', '8: =======', '10: >>>>>>> origin/main',
  ]);
  // Jede Zeile einzeln: ein Guard, der nur das Trio findet, liesse eine halb
  // aufgeloeste Datei durch - und genau die bleibt in der Praxis zurueck.
  assert.equal(conflictMarkerLines('a\n<<<<<<< HEAD\nb').length, 1);
  assert.equal(conflictMarkerLines('a\n=======\nb').length, 1);
  assert.equal(conflictMarkerLines('a\n>>>>>>> origin/main\nb').length, 1);
  // Ein Windows-Checkout liefert CRLF, die Zeile ist dann `=======\r`.
  assert.equal(conflictMarkerLines('a\r\n=======\r\nb\r\n').length, 1);

  // Kein Fund: Marker mitten in der Zeile, eingerueckt, zitiert oder zu kurz.
  const harmless = [
    '- **Merge left `<<<<<<< HEAD` behind** (#1918). The guard is new.',
    '  <<<<<<< HEAD',
    '`=======`',
    '======',
    '========',
    '<<<<<<<HEAD',
    '>> quoted',
  ].join('\n');
  assert.deepEqual(conflictMarkerLines(harmless), []);
});

test('der Setext-Guard erkennt eine Unterstreichung aus =', () => {
  assert.deepEqual(setextUnderlines('Changelog\n=========\n\ntext'), ['2: =========']);
  assert.deepEqual(setextUnderlines('Changelog\n===\n'), ['2: ===']);
  assert.deepEqual(setextUnderlines('Changelog\n  ======== \n'), ['2:   ======== ']);
  // Die exakte Siebenerreihe gehoert dem Marker-Guard, nicht diesem.
  assert.deepEqual(setextUnderlines('a\n=======\nb'), []);
  assert.deepEqual(setextUnderlines('# Changelog\n\n## [Unreleased]\n\n- a == b\n'), []);
});

test('keine Rubrik steht in einem Release-Block zweimal (#1918)', () => {
  const found = repeatedRubrics(readChangelog());
  // Ein Fund ist nur bekannt, wenn auch die Anzahl stimmt (siehe Liste).
  const signature = (hit) => {
    const m = /^(.*) \(Zeilen ([\d, ]+)\)$/.exec(hit);
    return m ? { entry: m[1], count: m[2].split(', ').length } : { entry: hit, count: 0 };
  };
  const known = (hit) => {
    const { entry, count } = signature(hit);
    return KNOWN_REPEATED_RUBRICS.get(entry) === count;
  };

  assert.deepEqual(found.filter((hit) => !known(hit)), [],
    'dieselbe Rubrik zweimal in einem Block - die Eintraege gehoeren unter EINE Ueberschrift');
  // Die Liste darf nicht breiter sein als der Bestand: ein Eintrag, den die
  // Datei nicht mehr deckt, waere eine Ausnahme ohne Anlass.
  assert.deepEqual(
    [...KNOWN_REPEATED_RUBRICS.keys()].filter((entry) => !found.some((hit) => signature(hit).entry === entry)), [],
    'KNOWN_REPEATED_RUBRICS nennt eine Doppelung, die in CHANGELOG.md nicht steht');
});

test('der Rubrik-Guard erkennt eine doppelte Rubrik im selben Block', () => {
  const twice = [
    '# Changelog', '',
    '## [Unreleased]', '',
    '### Fixed', '', '- **A** (#1). x', '',
    '### Added', '', '- **B** (#2). y', '',
    '### Fixed', '', '- **C** (#3). z', '',
    '## [1.0.0] - 2026-01-01', '',
    '### Fixed', '', '- **D** (#4). w',
  ].join('\n');
  assert.deepEqual(repeatedRubrics(twice), ['[Unreleased] ### Fixed (Zeilen 5, 13)']);

  // Dieselbe Rubrik in ZWEI Bloecken ist der Normalfall und kein Fund.
  const once = twice.replace('### Fixed\n\n- **C**', '### Changed\n\n- **C**');
  assert.deepEqual(repeatedRubrics(once), []);

  // Schreibweise und Leerraum retten die Doppelung nicht, der letzte Block
  // der Datei wird mitgezaehlt, und dreimal ist EIN Fund.
  assert.deepEqual(
    repeatedRubrics('## [2.0.0] - 2026-02-02\n### Fixed\n### fixed  \n###  Fixed\n'),
    ['[2.0.0] ### Fixed (Zeilen 2, 3, 4)']);
});

// Critique R19: der Update-Punkt samt Screenreader-Zusatz an "Mehr", Konto und
// "Aenderungen" erschien fuer jedes Mitglied - handeln kann nur, wer den
// Server betreibt.
test('pendingUpdateFor: der Update-Hinweis gilt nur fuer Admins', async () => {
  const { pendingUpdateFor } = await import('../public/utils/version.ts');
  const base = { latest: '2.80.0', current: '2.77.2', seen: '' };
  assert.equal(pendingUpdateFor({ ...base, isAdmin: true }), '2.80.0');
  assert.equal(pendingUpdateFor({ ...base, isAdmin: false }), '', 'ein Mitglied ohne Adminrolle sieht den Punkt');
  assert.equal(pendingUpdateFor({ ...base, seen: '2.80.0', isAdmin: true }), '', 'schon angesehen');
  assert.equal(pendingUpdateFor({ ...base, latest: '2.77.2', isAdmin: true }), '', 'nichts Neueres');
  assert.equal(pendingUpdateFor({ ...base, latest: '', isAdmin: true }), '');
  // Der Router fragt nur noch hier - alle drei Einstiege (Konto, Mehr,
  // Aenderungen) lesen pendingUpdateVersion().
  const router = routerSource();
  const fn = router.slice(router.indexOf('function pendingUpdateVersion()'), router.indexOf('function toggleUpdateDot'));
  assert.match(fn, /pendingUpdateFor\(\{[\s\S]*isAdmin: routerState\.currentUser\?\.role === 'admin'/);
});

// R23 D14 (Critique G6 P2: 43091 px, alles auf Englisch): der Verlauf zeigt die
// laufende Version, ein anstehendes Update und was seit dem letzten Blick kam -
// der Rest steht hinter dem Link auf GitHub.
test('R23: der Aenderungsverlauf zeigt nur die laufende Version, das Update und das Neue', () => {
  const v = (list) => list.map((r) => r.version);
  assert.deepEqual(v(changelogReleasesToShow(RELEASES, '2.61.0', '')), ['v2.61.0'], 'Normalfall: nur die laufende');
  assert.deepEqual(v(changelogReleasesToShow(RELEASES, '2.60.0', '')), ['v2.61.0', 'v2.60.0'], 'mit anstehendem Update');
  assert.deepEqual(v(changelogReleasesToShow(RELEASES, '2.60.0', '2.58.0')), ['v2.61.0', 'v2.60.0', 'v2.59.0'], 'was seit dem letzten Blick kam');
  assert.deepEqual(v(changelogReleasesToShow(RELEASES, '9.9.9-dev', '')), ['v2.61.0'], 'unbekannte Version: die neueste');
  const router = routerSource();
  assert.match(router, /for \(const release of changelogReleasesToShow\(releases, currentVersion, seenInstalled\)\)/, 'der Verlauf nutzt die Auswahl');
  assert.match(router, /link\.textContent = t\('changelog\.allReleases'\);/, 'und verlinkt den ganzen Verlauf');
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  assert.match(de.changelog.allReleases, /auf Englisch/, 'der Link sagt, in welcher Sprache er fuehrt');
});

// --------------------------------------------------------
// `?releases=0`: the update check at the start reads only the versions
// --------------------------------------------------------

test('releases=0 gives the same answer without the release notes, live, cached, stale and local', async () => {
  let time = 1000;
  let github = 'down';
  const app = express();
  app.use('/api/v1/changelog', buildRouter({
    appVersion: '1.2.1',
    now: () => time,
    readChangelogFile: () => '## [1.2.1]\n\n### Added\n- Local note\n',
    fetchFn: /** @type {any} */ (async () => {
      if (github === 'down') throw new Error('offline');
      return { ok: true, json: async () => [{ tag_name: 'v1.3.0', body: '## Added\n- Live note' }] };
    }),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const get = async (/** @type {string} */ query) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/changelog${query}`);
    assert.equal(res.status, 200);
    return res.text();
  };
  const same = async (/** @type {string} */ state) => {
    const full = JSON.parse(await get(''));
    assert.ok(full.data.releases.length, `${state}: the full answer carries the notes`);
    const { releases: _notes, ...data } = full.data;
    assert.equal(await get('?releases=0'), JSON.stringify({ ...full, data }), state);
    // Any other value is read as before: the full answer.
    for (const query of ['?releases=1', '?releases=0&releases=0']) {
      assert.equal(await get(query), JSON.stringify(full), `${state} ${query}`);
    }
  };
  try {
    await same('local');
    github = 'up';
    time += 10 * 60 * 1000;
    await same('live and cached');
    github = 'down';
    time += 60 * 60 * 1000;
    await same('stale');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the check at the start asks without the notes, the dialog for all of it', () => {
  const source = readFileSync(new URL('../public/shell/router/changelog.ts', import.meta.url), 'utf8');
  assert.match(source, /api\.get\('\/changelog\?releases=0'\)/);
  assert.match(source, /api\.get\('\/changelog'\)/);
});
